// WebRTC in a profile without a proxy, on a real engine, through the app's own launcher.
//
// The unit tests prove the address is looked up and the two switches are built and gated. This proves what
// only a browser can: with them a page's RTCPeerConnection gathers a host and a server-reflexive candidate
// from a public STUN server, and the server-reflexive address is the one the page's HTTP requests come from;
// with the lookup switched off (CLEARCOTE_GEOIP=0, the launch as it was before) it gathers no
// server-reflexive candidate. On an engine without the switch nothing is sent.
//
// Headless, so no window opens; the page is reached over the launcher's own automation port.
// Opt-in, on a connection WITHOUT a system-wide proxy:
//   CLEARCOTE_E2E=1 CLEARCOTE_BINARY=<r54+ chrome.exe> [CLEARCOTE_BINARY_OLD=<older chrome.exe>] \
//   npx vitest run tests/webrtcdirect.live.e2e.test.ts
// The licence key comes from CLEARCOTE_LICENSE_KEY or ~/.clearcote/license.key, as in the app.
// E2E_OUTCOMES=<file> writes the measured rows there. No address is written anywhere: a row says
// "matches" or "differs".

import { describe, it, expect, afterAll, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Browser } from "playwright-core";
import type { Profile } from "../electron/types";

function hasKey(): boolean {
  if (process.env.CLEARCOTE_LICENSE_KEY?.trim()) return true;
  try {
    return fs.readFileSync(path.join(os.homedir(), ".clearcote", "license.key"), "utf8").trim() !== "";
  } catch {
    return false;
  }
}
const NEW = process.env.CLEARCOTE_BINARY ?? "";
const OLD = process.env.CLEARCOTE_BINARY_OLD ?? "";
const READY = process.env.CLEARCOTE_E2E === "1" && !!NEW && fs.existsSync(NEW) && hasKey();
const SEED = process.env.CLEARCOTE_RTC_SEED || "4242";
const STUN = process.env.CLEARCOTE_RTC_STUN || "stun:stun.l.google.com:19302";
/** A page that answers with the address its request came from, as plain text. */
const ECHO_PAGE = "https://api.ipify.org/";

// Created only when the suite runs: this file is imported (and skipped) on every `npm test`.
const ROOT = READY ? fs.mkdtempSync(path.join(os.tmpdir(), "ccpm-rtc-")) : path.join(os.tmpdir(), "ccpm-rtc-unused");
vi.mock("electron", () => ({ app: { getPath: () => ROOT } }));

// Every candidate the page gathers within 10 s, as { type, address }.
const GATHER = `(async () => {
  const pc = new RTCPeerConnection({ iceServers: [{ urls: ${JSON.stringify(STUN)} }] });
  const out = [];
  const done = new Promise((resolve) => {
    pc.onicecandidate = (e) => {
      if (!e.candidate) return resolve();
      const c = e.candidate;
      out.push({ type: c.type || (/ typ (\\w+)/.exec(c.candidate) || [])[1] || "", address: c.address || c.candidate.split(" ")[4] || "" });
    };
    setTimeout(resolve, 10000);
  });
  pc.createDataChannel("x");
  await pc.setLocalDescription(await pc.createOffer());
  await done;
  pc.close();
  return out;
})()`;

interface Row {
  engine: string;
  lookup: "on" | "off";
  /** Whether the browser's own command line carries each switch (read from chrome://version). */
  webrtcIpSent: boolean;
  directStunSent: boolean;
  /** The --webrtc-ip on the command line against the address the page's HTTP request came from. */
  webrtcIpVsHttp: "matches" | "differs" | "not sent";
  host: number;
  srflx: number;
  /** A server-reflexive address against the address the page's HTTP request came from. */
  srflxVsHttp: "matches" | "differs" | "none";
  /** Whether the launch warned that the address could not be looked up. */
  addressWarning: boolean;
}
const rows: Row[] = [];

/** Launch a proxy-less profile through the app's own launcher, headless; gather candidates; shut down. */
async function measure(bin: string, engine: string, lookup: "on" | "off"): Promise<Row> {
  process.env.CLEARCOTE_BINARY = bin; // the launcher's explicit-binary path
  if (lookup === "off") process.env.CLEARCOTE_GEOIP = "0";
  else delete process.env.CLEARCOTE_GEOIP;
  const { launch, stop } = await import("../electron/launcher");
  const { chromium } = await import("playwright-core");
  const id = `rtc-${engine}-${lookup}`;
  const userDataDir = path.join(ROOT, id);
  const profile = { id, name: id, fingerprint: SEED, userDataDir, extraArgs: ["--headless=new"], createdAt: "", updatedAt: "" } as Profile;

  const r = await launch(profile, undefined, { automation: true });
  let browser: Browser | undefined;
  try {
    expect(r.ok, `${id}: ${r.error}`).toBe(true);
    expect(r.cdp, `${id}: no automation port`).toBeTruthy();
    browser = await chromium.connectOverCDP(r.cdp!);
    const page = await browser.contexts()[0].newPage();
    await page.goto("chrome://version/", { waitUntil: "load", timeout: 60000 });
    const commandLine = String(await page.evaluate(`document.getElementById("command_line").textContent`)).split(/\s+/);
    const sentIp = commandLine.find((a) => a.startsWith("--webrtc-ip="))?.slice("--webrtc-ip=".length);
    await page.goto(ECHO_PAGE, { waitUntil: "load", timeout: 60000 });
    const http = String(await page.evaluate(`document.body.innerText`)).trim();
    expect(http, `${id}: the echo page gave no address`).toMatch(/^[0-9a-f.:]+$/i);
    const found = (await page.evaluate(GATHER)) as { type: string; address: string }[];
    const srflx = found.filter((c) => c.type === "srflx");
    const row: Row = {
      engine,
      lookup,
      webrtcIpSent: sentIp !== undefined,
      directStunSent: commandLine.includes("--webrtc-direct-stun"),
      webrtcIpVsHttp: sentIp === undefined ? "not sent" : sentIp === http ? "matches" : "differs",
      host: found.filter((c) => c.type === "host").length,
      srflx: srflx.length,
      srflxVsHttp: srflx.length === 0 ? "none" : srflx.some((c) => c.address === http) ? "matches" : "differs",
      addressWarning: (r.warnings ?? []).some((w) => /public address could not be looked up/.test(w)),
    };
    rows.push(row);
    return row;
  } finally {
    try { await browser?.close(); } catch { /* already gone */ }
    try { await stop(id); } catch { /* already gone */ }
    delete process.env.CLEARCOTE_GEOIP;
    await new Promise((res) => setTimeout(res, 800));
    fs.rmSync(userDataDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 500 });
  }
}

describe.skipIf(!READY)("WebRTC without a proxy on a real engine", () => {
  afterAll(() => {
    if (process.env.E2E_OUTCOMES) fs.writeFileSync(process.env.E2E_OUTCOMES, rows.map((r) => JSON.stringify(r)).join("\n") + "\n");
    fs.rmSync(ROOT, { recursive: true, force: true, maxRetries: 10, retryDelay: 500 });
  });

  it("a profile without a proxy: both switches, a host and a server-reflexive candidate, at the HTTP address", async () => {
    const r = await measure(NEW, "new", "on");
    expect(r.webrtcIpSent).toBe(true);
    expect(r.directStunSent).toBe(true);
    expect(r.webrtcIpVsHttp).toBe("matches");
    expect(r.host).toBeGreaterThan(0);
    expect(r.srflx).toBeGreaterThan(0);
    expect(r.srflxVsHttp).toBe("matches");
    expect(r.addressWarning).toBe(false);
  }, 180000);

  it("the lookup switched off (the launch as it was): no switch, no server-reflexive candidate", async () => {
    const r = await measure(NEW, "new", "off");
    expect(r.webrtcIpSent).toBe(false);
    expect(r.directStunSent).toBe(false);
    expect(r.srflx).toBe(0);
  }, 180000);

  it.skipIf(!OLD || !fs.existsSync(OLD))("an engine without the switch: nothing is sent and nothing is warned about", async () => {
    const r = await measure(OLD, "old", "on");
    expect(r.webrtcIpSent).toBe(false);
    expect(r.directStunSent).toBe(false);
    expect(r.addressWarning).toBe(false);
  }, 180000);
});

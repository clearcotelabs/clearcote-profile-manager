// "Use real GPU" on a real engine, through the app's own launcher: what a page and a worker read.
//
// The unit tests prove which switch is sent. This proves that a ticked profile shows this computer's card WITH its
// threads and memory, that a profile which had the box on before keeps the persona's, and that nothing else moves.
//
// Headless, so no window opens, and the page is served from this computer. Opt-in:
//   CLEARCOTE_E2E=1 CLEARCOTE_BINARY=<chrome.exe> npx vitest run tests/realgpu.e2e.test.ts
// The licence key comes from CLEARCOTE_LICENSE_KEY or ~/.clearcote/license.key, as in the app.
// E2E_OUTCOMES=<file> writes the measured rows there; E2E_SEEDS=a,b,c picks the seeds.

import { describe, it, expect, afterAll, beforeAll, vi } from "vitest";
import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import type { Browser } from "playwright-core";
import type { Profile } from "../electron/types";
import { hostHardware } from "../electron/hosthardware";

const BIN = process.env.CLEARCOTE_BINARY ?? "";
const KEY = !!process.env.CLEARCOTE_LICENSE_KEY?.trim() || fs.existsSync(path.join(os.homedir(), ".clearcote", "license.key"));
const READY = process.env.CLEARCOTE_E2E === "1" && !!BIN && fs.existsSync(BIN) && KEY;
const SEEDS = (process.env.E2E_SEEDS ?? "pmg01,pmg02,pmg03,pmg04").split(",");

// Created only when the suite runs: this file is imported (and skipped) on every `npm test`.
const ROOT = READY ? fs.mkdtempSync(path.join(os.tmpdir(), "ccpm-gpu-")) : path.join(os.tmpdir(), "ccpm-gpu-unused");
vi.mock("electron", () => ({ app: { getPath: () => ROOT } }));

const READ = `(async () => {
  const gl = document.createElement("canvas").getContext("webgl");
  const e = gl && gl.getExtension("WEBGL_debug_renderer_info");
  const w = new Worker(URL.createObjectURL(new Blob(["postMessage([navigator.hardwareConcurrency, navigator.deviceMemory])"])));
  const worker = await new Promise((ok) => { w.onmessage = (m) => ok(m.data); });
  return { gpu: e ? gl.getParameter(e.UNMASKED_RENDERER_WEBGL) : null,
    page: [navigator.hardwareConcurrency, navigator.deviceMemory], worker,
    rest: { screen: [screen.width, screen.height, screen.availWidth, screen.availHeight], dpr: devicePixelRatio,
      touch: navigator.maxTouchPoints, ua: navigator.userAgent, languages: navigator.languages,
      timezone: Intl.DateTimeFormat().resolvedOptions().timeZone } };
})()`;

interface Seen { gpu: string | null; page: number[]; worker: number[]; rest: Record<string, unknown> }
const rows: Record<string, unknown>[] = [];
let server: http.Server;

async function see(name: string, seed: string, extra: Partial<Profile>): Promise<Seen> {
  process.env.CLEARCOTE_BINARY = BIN; // the launcher's explicit-binary path
  const { launch, stop } = await import("../electron/launcher");
  const { chromium } = await import("playwright-core");
  const id = `gpu-${seed}-${name}`;
  const userDataDir = path.join(ROOT, id);
  const profile = {
    id, name: id, fingerprint: seed, personaSchema: 9, noisePerProfile: true,
    userDataDir, extraArgs: ["--headless=new"], createdAt: "", updatedAt: "", ...extra,
  } as Profile;
  const r = await launch(profile, undefined, { automation: true });
  let browser: Browser | undefined;
  try {
    expect(r.ok, `${id}: ${r.error}`).toBe(true);
    expect(r.cdp, `${id}: no automation port (${(r.warnings ?? []).join(" | ")})`).toBeTruthy();
    browser = await chromium.connectOverCDP(r.cdp!);
    const page = await browser.contexts()[0].newPage();
    await page.goto(`http://localhost:${(server.address() as AddressInfo).port}/`, { waitUntil: "load" });
    const seen = (await page.evaluate(READ)) as Seen;
    rows.push({ seed, name, warnings: r.warnings, ...seen });
    return seen;
  } finally {
    try { await browser?.close(); } catch { /* already gone */ }
    try { await stop(id); } catch { /* already gone */ }
    await new Promise((res) => setTimeout(res, 800));
    fs.rmSync(userDataDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 500 });
  }
}

describe.skipIf(!READY)("Use real GPU on a real engine", () => {
  beforeAll(async () => {
    server = http.createServer((_q, s) => s.setHeader("content-type", "text/html").end("<!doctype html><title>t</title>"));
    await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
  });
  afterAll(() => {
    server?.close();
    if (process.env.E2E_OUTCOMES) fs.writeFileSync(process.env.E2E_OUTCOMES, rows.map((r) => JSON.stringify(r)).join("\n") + "\n");
    fs.rmSync(ROOT, { recursive: true, force: true, maxRetries: 10, retryDelay: 500 });
  });

  const mine = [hostHardware().hardwareConcurrency, hostHardware().deviceMemory];
  for (const seed of SEEDS) {
    it(`${seed}: the card comes with this computer's threads and memory, and nothing else moves`, async () => {
      const real = await see("real", seed, { fingerprint: "" }); // this computer as it is
      const persona = await see("persona", seed, {});
      const before = await see("before", seed, { disableGpuFingerprint: true }); // ticked before 0.54
      const ticked = await see("ticked", seed, { disableGpuFingerprint: true, realGpuHardware: true });
      const typed = await see("typed", seed, { disableGpuFingerprint: true, realGpuHardware: true, hardwareConcurrency: 8 });
      expect(real.page, "Chrome's own values are what we work out").toEqual(mine);
      expect(before.page, "an older profile keeps its machine").toEqual(persona.page);
      expect(ticked.gpu).toBe(real.gpu);
      expect(ticked.page).toEqual(real.page);
      expect(ticked.rest).toEqual(before.rest);
      expect(typed.page).toEqual([8, mine[1]]);
      for (const s of [real, persona, before, ticked, typed]) expect(s.worker).toEqual(s.page);
    }, 240000);
  }
});

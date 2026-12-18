// The CPU-threads cap on a real engine, through the app's own launcher: what a page and a worker read.
//
// The unit tests prove which switch is sent. This proves that a new profile whose persona drew more threads than this
// computer has shows this computer's count, in a page and in a worker, that nothing else in the profile moves, that a
// profile whose persona fits is untouched, and that a saved profile and a count the user set keep theirs.
//
// Headless, so no window opens, and the page is served from this computer. Opt-in:
//   CLEARCOTE_E2E=1 CLEARCOTE_BINARY=<chrome.exe> npx vitest run tests/threadscap.e2e.test.ts
// The licence key comes from CLEARCOTE_LICENSE_KEY or ~/.clearcote/license.key, as in the app.
// E2E_OUTCOMES=<file> writes the measured rows there; E2E_SEEDS=a,b,c picks the seeds. The default seeds drew 32, 32,
// 32 and 4 threads as Windows personas on an NVIDIA computer (gen-156-s9b, 2026-12-18).

import { describe, it, expect, afterAll, beforeAll, vi } from "vitest";
import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import type { Browser } from "playwright-core";
import type { Profile } from "../electron/types";
import { hostHardware } from "../electron/hosthardware";
import { threadsCap } from "../electron/persona";

const BIN = process.env.CLEARCOTE_BINARY ?? "";
const KEY = !!process.env.CLEARCOTE_LICENSE_KEY?.trim() || fs.existsSync(path.join(os.homedir(), ".clearcote", "license.key"));
const READY = process.env.CLEARCOTE_E2E === "1" && !!BIN && fs.existsSync(BIN) && KEY;
const SEEDS = (process.env.E2E_SEEDS ?? "pmc27,pmc33,pmc40,pmc11").split(",");

// Created only when the suite runs: this file is imported (and skipped) on every `npm test`.
const ROOT = READY ? fs.mkdtempSync(path.join(os.tmpdir(), "ccpm-threads-")) : path.join(os.tmpdir(), "ccpm-threads-unused");
vi.mock("electron", () => ({ app: { getPath: () => ROOT } }));

const READ = `(async () => {
  const gl = document.createElement("canvas").getContext("webgl");
  const e = gl && gl.getExtension("WEBGL_debug_renderer_info");
  const w = new Worker(URL.createObjectURL(new Blob(["postMessage(navigator.hardwareConcurrency)"])));
  const worker = await new Promise((ok) => { w.onmessage = (m) => ok(m.data); });
  return { threads: navigator.hardwareConcurrency, worker,
    rest: { gpu: e ? gl.getParameter(e.UNMASKED_RENDERER_WEBGL) : null, memory: navigator.deviceMemory,
      screen: [screen.width, screen.height, screen.availWidth, screen.availHeight], dpr: devicePixelRatio,
      touch: navigator.maxTouchPoints, ua: navigator.userAgent, languages: navigator.languages,
      timezone: Intl.DateTimeFormat().resolvedOptions().timeZone } };
})()`;

interface Seen { threads: number; worker: number; rest: Record<string, unknown> }
const rows: Record<string, unknown>[] = [];
let server: http.Server;

async function see(name: string, seed: string, extra: Partial<Profile>): Promise<Seen> {
  process.env.CLEARCOTE_BINARY = BIN; // the launcher's explicit-binary path
  const { launch, stop } = await import("../electron/launcher");
  const { chromium } = await import("playwright-core");
  const id = `thr-${seed}-${name}`;
  const userDataDir = path.join(ROOT, id);
  const profile = {
    id, name: id, fingerprint: seed, platform: "windows", personaSchema: 9, noisePerProfile: true,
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

describe.skipIf(!READY)("the CPU-threads cap on a real engine", () => {
  beforeAll(async () => {
    server = http.createServer((_q, s) => s.setHeader("content-type", "text/html").end("<!doctype html><title>t</title>"));
    await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
  });
  afterAll(() => {
    server?.close();
    if (process.env.E2E_OUTCOMES) fs.writeFileSync(process.env.E2E_OUTCOMES, rows.map((r) => JSON.stringify(r)).join("\n") + "\n");
    fs.rmSync(ROOT, { recursive: true, force: true, maxRetries: 10, retryDelay: 500 });
  });

  const cap = threadsCap(hostHardware().hardwareConcurrency)!;
  for (const seed of SEEDS) {
    it(`${seed}: never more threads than this computer has, and nothing else moves`, async () => {
      const saved = await see("saved", seed, {}); // a profile made before the cap: the persona's own count
      const fresh = await see("new", seed, { hostThreadsCap: true });
      const again = await see("new-again", seed, { hostThreadsCap: true }); // the remembered draw: one fetch
      const typed = await see("typed", seed, { hostThreadsCap: true, hardwareConcurrency: 32 });
      expect(fresh.threads, `persona ${saved.threads}, this computer ${cap}`).toBe(Math.min(saved.threads, cap));
      expect(again.threads).toBe(fresh.threads);
      expect(fresh.rest).toEqual(saved.rest);
      expect(again.rest).toEqual(saved.rest);
      expect(typed.threads, "a count the user set stays").toBe(32);
      for (const s of [saved, fresh, again, typed]) expect(s.worker).toBe(s.threads);
    }, 240000);
  }
});

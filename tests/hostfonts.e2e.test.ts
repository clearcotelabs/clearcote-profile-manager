// The Microsoft fonts a page can use, on a real engine, through the app's own launcher (SC 363).
//
// The unit tests prove which switch is sent. This proves what a page sees, for a few seeds: a saved profile keeps the
// font set its seed drew, one made with 0.52 keeps the first list, a new one shows every font of the list this computer
// has, the same on each launch, and
// nothing else a page reads about the machine moves.
//
// Headless, so no window opens. Windows only (elsewhere the fonts are stand-ins and nothing is sent). Opt-in:
//   CLEARCOTE_E2E=1 CLEARCOTE_BINARY=<chrome.exe> npx vitest run tests/hostfonts.e2e.test.ts
// The licence key comes from CLEARCOTE_LICENSE_KEY or ~/.clearcote/license.key, as in the app.
// E2E_OUTCOMES=<file> writes the measured rows there; E2E_SEEDS=a,b,c picks the seeds.

import { describe, it, expect, afterAll, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Browser } from "playwright-core";
import type { Profile } from "../electron/types";
import { windowsFontList } from "../electron/hostfonts";

function hasKey(): boolean {
  if (process.env.CLEARCOTE_LICENSE_KEY?.trim()) return true;
  try {
    return fs.readFileSync(path.join(os.homedir(), ".clearcote", "license.key"), "utf8").trim() !== "";
  } catch {
    return false;
  }
}
const BIN = process.env.CLEARCOTE_BINARY ?? "";
const READY = process.platform === "win32" && process.env.CLEARCOTE_E2E === "1" && !!BIN && fs.existsSync(BIN) && hasKey();
const SEEDS = (process.env.E2E_SEEDS ?? "pmf01,pmf02,pmf03,pmf04").split(",");

// Created only when the suite runs: this file is imported (and skipped) on every `npm test`.
const ROOT = READY ? fs.mkdtempSync(path.join(os.tmpdir(), "ccpm-fonts-")) : path.join(os.tmpdir(), "ccpm-fonts-unused");
vi.mock("electron", () => ({ app: { getPath: () => ROOT } }));

const READ = `(async (names) => {
  const fonts = [];
  for (const n of names) {
    try { await new FontFace("p", 'local("' + n + '")').load(); fonts.push(n); } catch { /* not there */ }
  }
  const gl = document.createElement("canvas").getContext("webgl");
  const e = gl && gl.getExtension("WEBGL_debug_renderer_info");
  return { fonts, machine: {
    gpu: e ? gl.getParameter(e.UNMASKED_RENDERER_WEBGL) : null, cores: navigator.hardwareConcurrency,
    memory: navigator.deviceMemory, screen: [screen.width, screen.height, screen.availWidth, screen.availHeight],
    dpr: devicePixelRatio, touch: navigator.maxTouchPoints, ua: navigator.userAgent, languages: navigator.languages,
    timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
  } };
})`;

interface Seen { fonts: string[]; machine: Record<string, unknown> }
const rows: Record<string, unknown>[] = [];

async function see(name: string, seed: string, extra: Partial<Profile>, keep = false): Promise<Seen> {
  process.env.CLEARCOTE_BINARY = BIN; // the launcher's explicit-binary path
  const { launch, stop } = await import("../electron/launcher");
  const { chromium } = await import("playwright-core");
  const id = `fonts-${seed}-${name}`;
  const userDataDir = path.join(ROOT, id);
  const profile = {
    id, name: id, fingerprint: seed, platform: "windows", personaSchema: 9, noPersonaTouch: true, noisePerProfile: true,
    userDataDir, extraArgs: ["--headless=new"], createdAt: "", updatedAt: "", ...extra,
  } as Profile;
  const r = await launch(profile, undefined, { automation: true });
  let browser: Browser | undefined;
  try {
    expect(r.ok, `${id}: ${r.error}`).toBe(true);
    expect(r.cdp, `${id}: no automation port (${(r.warnings ?? []).join(" | ")})`).toBeTruthy();
    browser = await chromium.connectOverCDP(r.cdp!);
    const page = await browser.contexts()[0].newPage();
    await page.goto("https://example.com/", { waitUntil: "load", timeout: 60000 });
    const seen = (await page.evaluate(`${READ}(${JSON.stringify(windowsFontList())})`)) as Seen;
    rows.push({ seed, name, count: seen.fonts.length, warnings: r.warnings, ...seen });
    return seen;
  } finally {
    try { await browser?.close(); } catch { /* already gone */ }
    try { await stop(id); } catch { /* already gone */ }
    await new Promise((res) => setTimeout(res, 800));
    if (!keep) fs.rmSync(userDataDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 500 });
  }
}

describe.skipIf(!READY)("the fonts a page sees on a real engine", () => {
  afterAll(() => {
    if (process.env.E2E_OUTCOMES) fs.writeFileSync(process.env.E2E_OUTCOMES, rows.map((r) => JSON.stringify(r)).join("\n") + "\n");
    fs.rmSync(ROOT, { recursive: true, force: true, maxRetries: 10, retryDelay: 500 });
  });

  const news: string[][] = [];
  for (const seed of SEEDS) {
    it(`${seed}: a saved profile keeps its set, a 0.52 one the first list, a new one shows this computer's`, async () => {
      const before = await see("saved", seed, {});
      const first = await see("first", seed, { hostFonts: true }); // made with 0.52
      const after = await see("new", seed, { hostFonts: true, hostFontsFull: true }, true);
      const again = await see("new", seed, { hostFonts: true, hostFontsFull: true });
      const known = new Set(windowsFontList(undefined, false));
      expect(first.fonts).toEqual(after.fonts.filter((f) => known.has(f)));
      expect(after.fonts.length).toBeGreaterThan(first.fonts.length);
      news.push(after.fonts);
      expect(after.fonts).toEqual(expect.arrayContaining(before.fonts)); // nothing a page saw is gone
      expect(again.fonts).toEqual(after.fonts);
      expect(after.machine).toEqual(before.machine); // only the fonts move
    }, 240000);
  }

  it("every new profile on this computer shows the same set", () => {
    expect(news).toHaveLength(SEEDS.length);
    for (const f of news) expect(f).toEqual(news[0]);
  });
});

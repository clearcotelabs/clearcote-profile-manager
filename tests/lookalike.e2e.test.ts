// The look-alike check on a real engine, through the app's own launcher and its profile store.
//
// Four profiles whose seeds draw the same computer (gen-156-s9b, Windows persona, NVIDIA host, 2026-12-21). The first
// keeps it. The second is new and has never been started: it gets another seed, and the page then reads another
// computer. The third has been started before: it keeps its seed and its machine, and the launch only says so. The
// fourth was made before the check: untouched and silent.
//
// Headless, page served from this computer. Opt-in:
//   CLEARCOTE_E2E=1 CLEARCOTE_BINARY=<chrome.exe> npx vitest run tests/lookalike.e2e.test.ts
// E2E_SEEDS=a,b,c,d picks four seeds that draw one machine on this computer; E2E_OUTCOMES=<file> writes the rows.

import { describe, it, expect, afterAll, beforeAll, vi } from "vitest";
import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import type { Browser } from "playwright-core";
import type { Profile } from "../electron/types";
import { cardName } from "../electron/lookalike";

const BIN = process.env.CLEARCOTE_BINARY ?? "";
const KEY = !!process.env.CLEARCOTE_LICENSE_KEY?.trim() || fs.existsSync(path.join(os.homedir(), ".clearcote", "license.key"));
const READY = process.env.CLEARCOTE_E2E === "1" && !!BIN && fs.existsSync(BIN) && KEY;
const SEEDS = (process.env.E2E_SEEDS ?? "c3b9th8vr4k3,xa6jqh4zlsji,epeufkzvisqw,rwwk7w8ma6xq").split(",");

const ROOT = READY ? fs.mkdtempSync(path.join(os.tmpdir(), "ccpm-look-e2e-")) : path.join(os.tmpdir(), "ccpm-look-unused");
vi.mock("electron", () => ({ app: { getPath: () => ROOT } }));

const READ = `(() => {
  const gl = document.createElement("canvas").getContext("webgl");
  const e = gl && gl.getExtension("WEBGL_debug_renderer_info");
  return { gpu: e ? gl.getParameter(e.UNMASKED_RENDERER_WEBGL) : "", threads: navigator.hardwareConcurrency,
    memory: navigator.deviceMemory, w: screen.width, h: screen.height };
})()`;
interface Seen { gpu: string; threads: number; memory: number; w: number; h: number }
/** What the page reads, in the launcher's own form. The page caps memory at 8, so memory is compared apart. */
const seenKey = (s: Seen) => `${cardName(s.gpu)}|${s.w}x${s.h}|${s.threads}`;
const rows: Record<string, unknown>[] = [];
let server: http.Server;

async function start(id: string, seed: string, extra: Partial<Profile>) {
  process.env.CLEARCOTE_BINARY = BIN;
  const { launch, stop } = await import("../electron/launcher");
  const { saveProfile, getProfile } = await import("../electron/profiles");
  const { chromium } = await import("playwright-core");
  const userDataDir = path.join(ROOT, "data", id);
  saveProfile({
    id, name: `Profile ${id}`, fingerprint: seed, platform: "windows", personaSchema: 9, noisePerProfile: true, hostThreadsCap: true,
    userDataDir, extraArgs: ["--headless=new"], createdAt: "", updatedAt: "", ...extra,
  } as Profile);
  const r = await launch(getProfile(id)!, undefined, { automation: true });
  let browser: Browser | undefined;
  try {
    expect(r.ok, `${id}: ${r.error}`).toBe(true);
    browser = await chromium.connectOverCDP(r.cdp!);
    const page = await browser.contexts()[0].newPage();
    await page.goto(`http://localhost:${(server.address() as AddressInfo).port}/`, { waitUntil: "load" });
    const seen = (await page.evaluate(READ)) as Seen;
    const saved = getProfile(id)!;
    rows.push({ id, seedBefore: seed, seedAfter: saved.fingerprint, machine: saved.machine, warnings: r.warnings, seen });
    return { seen, saved, warnings: r.warnings ?? [] };
  } finally {
    try { await browser?.close(); } catch { /* already gone */ }
    try { await stop(id); } catch { /* already gone */ }
    await new Promise((res) => setTimeout(res, 800));
  }
}

describe.skipIf(!READY)("the look-alike check on a real engine", () => {
  beforeAll(async () => {
    server = http.createServer((_q, s) => s.setHeader("content-type", "text/html").end("<!doctype html><title>t</title>"));
    await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
  });
  afterAll(() => {
    server?.close();
    if (process.env.E2E_OUTCOMES) fs.writeFileSync(process.env.E2E_OUTCOMES, rows.map((r) => JSON.stringify(r)).join("\n") + "\n");
    fs.rmSync(ROOT, { recursive: true, force: true, maxRetries: 10, retryDelay: 500 });
  });

  it("a new profile never starts as the same computer as another profile here", async () => {
    const note = (w: string[]) => w.filter((x) => x.includes("same computer"));
    const a = await start("a", SEEDS[0], { avoidLookalike: true });
    expect(note(a.warnings)).toEqual([]);
    expect(a.saved.fingerprint).toBe(SEEDS[0]);
    expect(a.saved.machine, "the machine is kept on the profile").toBeTruthy();
    expect(a.saved.machine!.startsWith(seenKey(a.seen)), `${a.saved.machine} vs page ${seenKey(a.seen)}`).toBe(true);

    const b = await start("b", SEEDS[1], { avoidLookalike: true }); // new, never started: another seed
    expect(b.saved.fingerprint).not.toBe(SEEDS[1]);
    expect(b.saved.fingerprint).toMatch(/^[0-9a-f]{12}$/);
    expect(b.saved.machine).not.toBe(a.saved.machine);
    expect(b.saved.machine!.startsWith(seenKey(b.seen)), `${b.saved.machine} vs page ${seenKey(b.seen)}`).toBe(true);
    expect(note(b.warnings).join(" ")).toContain("new seed");
    expect(note(b.warnings).join(" ")).toContain('"Profile a"');

    const c = await start("c", SEEDS[2], { avoidLookalike: true, lastLaunchedAt: "2026-12-01T00:00:00.000Z" }); // started before
    expect(c.saved.fingerprint).toBe(SEEDS[2]);
    expect(c.saved.machine).toBe(a.saved.machine);
    expect(seenKey(c.seen)).toBe(seenKey(a.seen));
    expect(note(c.warnings).join(" ")).toContain('"Profile a"');
    expect(note(c.warnings).join(" ")).not.toContain("new seed");

    const d = await start("d", SEEDS[3], {}); // made before the check
    expect(d.saved.fingerprint).toBe(SEEDS[3]);
    expect(d.saved.machine).toBe(a.saved.machine);
    expect(note(d.warnings)).toEqual([]);

    const b2 = await start("b", b.saved.fingerprint!, { avoidLookalike: true, lastLaunchedAt: b.saved.lastLaunchedAt, machine: b.saved.machine }); // its second start
    expect(b2.saved.fingerprint).toBe(b.saved.fingerprint);
    expect(seenKey(b2.seen)).toBe(seenKey(b.seen));
    expect(note(b2.warnings)).toEqual([]);
  }, 600000);
});

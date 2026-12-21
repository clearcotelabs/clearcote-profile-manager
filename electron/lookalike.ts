// Two profiles that look like the same computer.
//
// A site that sees two profiles on one IP address tells them apart by the machine: graphics card, screen, CPU
// threads and memory. Measured 2026-12-21 on fingerprint.com, r77, new profiles one after the other through one proxy
// exit: 14 of 17 profiles equal to the first on those four got its visitor ID; with this check, 0 of 20 did. Real
// computers have such twins too, so the place to keep one person's profiles apart is that person's own list: a new
// profile that would be the same machine as one already here gets another seed before its first start.
//
// The app learns a profile's machine when it fetches the persona for a launch, so the check runs there
// (electron/launcher.ts) and the machine is kept on the profile (`machine`) for the next comparison.

import { randomBytes } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { Profile } from "./types";

/** How many other seeds a first start tries before it keeps a twin and says so. */
export const MAX_RESEEDS = 4;

const SWITCH = /^--([a-z0-9-]+)=(.*)$/;

function switches(args: readonly string[]): Map<string, string> {
  const m = new Map<string, string>();
  for (const a of args) {
    const x = SWITCH.exec(a);
    if (x) m.set(x[1], x[2]);
  }
  return m;
}

/** The card's model out of an ANGLE renderer string, without the device id and the backend, lower case. */
export function cardName(renderer: string): string {
  const inner = /^ANGLE \([^,]+,\s*(.+?)(?:,\s*[^,]*)?\)$/.exec(renderer.trim());
  const s = (inner ? inner[1] : renderer).replace(/\s*\(0x[0-9a-f]+\)/i, "").replace(/\s+Direct3D.*$/i, "");
  return s.replace(/\s+/g, " ").trim().toLowerCase();
}

/**
 * The machine a launch shows: card, screen, CPU threads, memory. The persona token says what the seed drew; a value
 * the launch sets itself (a GPU, a thread count, memory, a screen size on the command line) is what the page reads,
 * so it wins. null when the token has no persona (an engine before r51, a capture without one).
 */
export function machineKey(token: string | undefined | null, args: readonly string[]): string | null {
  if (!token) return null;
  let p: Record<string, unknown> | undefined;
  try {
    p = (JSON.parse(Buffer.from(token.split(".")[0], "base64url").toString("utf8")) as { p?: { persona?: Record<string, unknown> } })?.p?.persona;
  } catch {
    return null;
  }
  if (!p || typeof p.webgl_renderer !== "string" || !p.webgl_renderer) return null;
  const sw = switches(args);
  const num = (flag: string, v: unknown) => {
    const s = sw.get(flag);
    const n = s !== undefined && s !== "" ? Number(s) : typeof v === "number" ? v : NaN;
    return Number.isFinite(n) ? n : null;
  };
  const card = cardName(sw.get("fingerprint-gpu-renderer") || p.webgl_renderer);
  const w = num("fingerprint-screen-width", p.screen_width);
  const h = num("fingerprint-screen-height", p.screen_height);
  const threads = num("fingerprint-hardware-concurrency", p.hardware_concurrency);
  const memory = num("fingerprint-device-memory", p.device_memory_gb);
  if (!card || w === null || h === null || threads === null || memory === null) return null;
  return `${card}|${w}x${h}|${threads}|${memory}`;
}

/** The first other profile recorded with this machine, or undefined. */
export function findLookalike(key: string | null, selfId: string, others: readonly Pick<Profile, "id" | "name" | "machine">[]): Pick<Profile, "id" | "name"> | undefined {
  if (!key) return undefined;
  return others.find((o) => o.id !== selfId && o.machine === key);
}

/**
 * May this profile get another seed? Only a profile made with the check (`avoidLookalike`), that has never been
 * started, with a seed of its own: not a captured device, not light stealth, not "off". A started profile is an
 * identity its sites already know, and is never changed.
 */
export function mayReseed(p: Pick<Profile, "avoidLookalike" | "lastLaunchedAt" | "fingerprint" | "fingerprintProfile" | "lightStealth">, hasBrowserData: boolean): boolean {
  const seed = String(p.fingerprint ?? "").trim();
  return p.avoidLookalike === true && !p.lastLaunchedAt && !hasBrowserData && !p.fingerprintProfile && !p.lightStealth &&
    !!seed && seed.toLowerCase() !== "off";
}

/** Has a browser ever run in this data folder? The launcher writes a few settings files before every start, so the
 *  test is a file only a running browser makes: its history or its cookies. */
export function hasBrowserData(userDataDir: string): boolean {
  return ["Default/History", "Default/Network/Cookies", "Default/Cookies"].some((f) => {
    try { return fs.existsSync(path.join(userDataDir, f)); } catch { return false; }
  });
}

/** A seed like the editor's own (12 hex characters). */
export function freshSeed(): string {
  return randomBytes(6).toString("hex");
}

/** `args` with the seed switch replaced. */
export function withSeed(args: readonly string[], seed: string): string[] {
  return args.map((a) => (a.startsWith("--fingerprint=") ? `--fingerprint=${seed}` : a));
}

/** What the user is told after a first start changed the seed, or kept a twin after MAX_RESEEDS tries. */
export function lookalikeNote(twin: string, reseeded: boolean): string {
  return reseeded
    ? `This profile got a new seed before its first start: it would have shown the same computer as "${twin}" (graphics card, screen, CPU threads and memory), and a site that sees both on one IP address tends to count them as one visitor.`
    : `This profile shows the same computer as "${twin}" (graphics card, screen, CPU threads and memory). A site that sees both on one IP address tends to count them as one visitor: use a different proxy for each, or change the seed of one.`;
}

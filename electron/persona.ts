// Server-side personas (engine r51+): fetch the signed persona token for a launch and hand it to the engine.
//
// From r51 the engine derives no persona of its own. The launcher asks the persona service for one -- with the run
// token it just leased, the persona switches it is about to launch with (the *selector*) and the one fact of this
// machine the generator needs (the host GPU vendor) -- and passes the signed answer to the browser in
// CLEARCOTE_PERSONA_TOKEN, next to CLEARCOTE_RUN_TOKEN. Every launch gets one, persona or not: a selector without a
// seed yields the persona the engine computed for seed 0 up to r50. The engine checks the token's signature and
// that it was issued to this licence and lease for exactly these switches on this machine; it refuses to start
// without one. Engines before r51 ignore the variable, so this module does nothing for them.
//
// A captured profile (--fingerprint-profile) no longer rides on the command line: its exact JSON text goes to the
// service, which hashes it and names the hash in the token's selector; the launch carries
// --fingerprint-profile-sha256=<hash> so the engine can bind the two.
//
// Same contract as the SDKs (sdk/node/src/persona.ts, sdk/python/clearcote/_persona.py); the selector list mirrors
// the engine's and the service's: a switch added to one must be added to the others.
import { assertClockFor } from "./clockcheck"; // a clock far off: say so instead of "no valid license lease"
import { spawnSyncBrowser } from "./winlaunch"; // the probe survives the Windows SxS/AV race like the launch
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { gunzipSync, gzipSync } from "node:zlib";

export const TOKEN_ENV = "CLEARCOTE_PERSONA_TOKEN";
export const TOKEN_GZ_ENV = "CLEARCOTE_PERSONA_TOKEN_GZ";
export const API_ENV = "CLEARCOTE_PERSONA_API"; // comma-separated base URLs; tests and self-hosting
export const MARKER_SWITCH = "cc-persona-host-facts"; // only an r51+ engine implements it
export const DEFAULT_HOSTS = ["https://persona.clearcotelabs.com", "https://persona-us.clearcotelabs.com"];
// Over this many bytes the token goes gzip + base64 in TOKEN_GZ_ENV (a Windows environment variable holds at most
// 32,767 characters; a macOS persona lists 180 voices).
export const ENV_INLINE_LIMIT = 30000;
const REQUEST_TIMEOUT_MS = 8000;
const SKEW_SEC = 60;

export const SELECTOR_SWITCHES: ReadonlySet<string> = new Set([
  "fingerprint", "fingerprint-platform", "fingerprint-brand", "fingerprint-brand-version",
  "fingerprint-schema", "fingerprint-gpu-vendor", "fingerprint-gpu-renderer", "fingerprint-gpu-draw",
  "fingerprint-gpu-backend-real", "fingerprint-hardware-concurrency", "fingerprint-device-pixel-ratio",
  "fingerprint-color-scheme", "fingerprint-reduced-motion", "fingerprint-webauthn", "fingerprint-bluetooth",
  "fingerprint-webgpu-vendor", "fingerprint-webgpu-architecture", "disable-gpu-string-spoof",
  "disable-gpu-fingerprint", "disable-fingerprint-voices", "canvas-bridge-url", "fingerprint-profile-id",
  "fingerprint-profile-sha256",
]);
// The switches the engine's host-GPU-vendor detection reads; the host-facts run carries exactly these.
const HOST_FACT_SWITCHES: ReadonlySet<string> = new Set([
  "headless", "disable-gpu", "enable-gpu", "use-gl", "use-angle", "use-adapter-luid", "canvas-bridge-url",
  "fingerprint-gpu-host-vendor",
]);
const PROFILE_SWITCH = "fingerprint-profile";
const PROFILE_SHA_SWITCH = "fingerprint-profile-sha256";

export type Env = NodeJS.ProcessEnv;
export type Selector = Record<string, string>;
export type HostFacts = { gpu_vendor: string };
export type Probe = (bin: string, name: string) => boolean;
export type FactsRunner = (cmd: string[], env: Env) => string;
export type Fetcher = (runToken: string, sel: Selector, host: HostFacts, profileJson: string | null) => Promise<{ token: string; exp: number }>;
/** What a lease must offer here; the app's LeaseSession does. */
export interface LeaseLike { readonly token: string; readonly leaseId?: string | null }

export class PersonaServiceError extends Error {
  constructor(message: string) { super(message); this.name = "PersonaServiceError"; }
}

const tokens = new Map<string, { token: string; exp: number }>();
const facts = new Map<string, HostFacts>();
const probes = new Map<string, boolean>();
/** Selector + host -> the CPU threads the generator drew for it, so a capped profile's later launches fetch once. */
const draws = new Map<string, number>();

/** The switch that sets a profile's CPU threads; with it on a launch, the engine shows its value and not the persona's. */
export const THREADS_SWITCH = "fingerprint-hardware-concurrency";
/** The lowest thread count the generator draws. A profile is not capped below it: a 2-thread server would otherwise
 *  make every new profile say 2, a count no generated profile has. */
export const MIN_THREADS_CAP = 4;

/**
 * What a new profile's CPU threads are capped at on a computer with `hostThreads` threads: that count, and never
 * below MIN_THREADS_CAP. Unknown (the CPU list cannot be read) leaves the persona's value.
 *
 * Why a cap: a profile that says fewer threads than the computer has is limited to that many by the engine, so a
 * page that times parallel work measures what it reads. One that says MORE still measures the computer: r77 on a
 * 24-thread CPU, a profile saying 32 ran 20 times faster on 32 workers than on one, like one saying 24 (19 times),
 * and a checker that compares the two says so. Of 300 new Windows profiles, 22 % drew more than 16 threads and 7 %
 * more than 28 (2026-12-18).
 */
export function threadsCap(hostThreads: number | undefined): number | undefined {
  return typeof hostThreads === "number" && Number.isInteger(hostThreads) && hostThreads > 0
    ? Math.max(hostThreads, MIN_THREADS_CAP) : undefined;
}

function parseSwitch(arg: string): [string, string] | null {
  if (!arg.startsWith("--") || arg.length === 2) return null;
  const eq = arg.indexOf("=");
  const name = eq < 0 ? arg.slice(2) : arg.slice(2, eq);
  return name ? [name, eq < 0 ? "" : arg.slice(eq + 1)] : null;
}

/**
 * Whether the engine binary implements the command-line switch `name`. Chromium switch names are NUL-terminated
 * C-string literals in the binary, so a NUL-delimited search cannot collide with other text. On Windows the switches
 * live in chrome.dll next to the launcher; elsewhere in the executable. Cached per (path, size, mtime). Any failure
 * answers false, so an unreadable binary is treated as an engine before r51.
 */
export function engineSupportsSwitch(bin: string, name: string): boolean {
  try {
    let file = bin;
    if (process.platform === "win32") {
      const dll = path.join(path.dirname(bin), "chrome.dll");
      if (fs.existsSync(dll)) file = dll;
    }
    const st = fs.statSync(file);
    const key = `${file}|${name}|${st.size}|${Math.floor(st.mtimeMs)}`;
    const hit = probes.get(key);
    if (hit !== undefined) return hit;
    const needle = Buffer.from(`\0${name}\0`, "latin1");
    const fd = fs.openSync(file, "r");
    let found = false;
    try {
      const chunk = Buffer.alloc(8 * 1024 * 1024);
      let tail = Buffer.alloc(0);
      let pos = 0;
      while (!found) {
        const n = fs.readSync(fd, chunk, 0, chunk.length, pos);
        if (n <= 0) break;
        const window = Buffer.concat([tail, chunk.subarray(0, n)]);
        if (window.indexOf(needle) >= 0) found = true;
        tail = Buffer.from(window.subarray(Math.max(0, window.length - needle.length)));
        pos += n;
      }
    } finally {
      fs.closeSync(fd);
    }
    probes.set(key, found);
    return found;
  } catch {
    return false;
  }
}

/** Whether `bin` is an r51+ engine, which starts only with a persona token. */
export function engineWantsPersonaToken(bin: string, supports: Probe = engineSupportsSwitch): boolean {
  return !!bin && supports(bin, MARKER_SWITCH);
}

/**
 * The selector the generator reads from `args` (last value wins, as Chromium keeps the last copy), the captured
 * profile's exact JSON text when --fingerprint-profile is present, and `args` with that switch removed and
 * --fingerprint-profile-sha256 added in its place.
 */
export function selectorFromArgs(args: readonly string[]): { sel: Selector; profileJson: string | null; args: string[] } {
  const sel: Selector = {};
  let profileJson: string | null = null;
  let out: string[] = [];
  for (const arg of args) {
    const s = parseSwitch(arg);
    if (s && s[0] === PROFILE_SWITCH) {
      let raw = Buffer.from(s[1], "base64");
      try { raw = gunzipSync(raw); } catch { /* an uncompressed profile */ }
      profileJson = raw.toString("utf8");
      continue;
    }
    if (s && SELECTOR_SWITCHES.has(s[0])) sel[s[0]] = s[0] === "canvas-bridge-url" ? "1" : s[1];
    out.push(arg);
  }
  if (profileJson !== null) {
    delete sel[PROFILE_SHA_SWITCH];
    out = out.filter((a) => parseSwitch(a)?.[0] !== PROFILE_SHA_SWITCH);
    const sha = createHash("sha256").update(profileJson, "utf8").digest("hex");
    sel[PROFILE_SHA_SWITCH] = sha;
    out.push(`--${PROFILE_SHA_SWITCH}=${sha}`);
  }
  return { sel, profileJson, args: out };
}

/**
 * Run the probe and return its stdout, or throw saying why there is none. The engine prints a refusal (no lease,
 * a FREE token without its file, the clock set back) on stderr only, and a binary that could not start has no
 * output at all: reading stdout alone turned every one of those into "Unexpected end of JSON input".
 */
export function describeProbe(r: { stdout?: string | null; stderr?: string | null; status: number | null; signal?: string | null; error?: Error }): string {
  const stdout = r.stdout ?? "";
  if (!r.error && r.status === 0 && stdout.trim()) return stdout;
  const said = (r.stderr ?? "").trim().split(/\r?\n/).filter(Boolean).pop()?.replace(/^\[clearcote\]\s*/, "");
  let why: string;
  if ((r.error as NodeJS.ErrnoException | undefined)?.code === "ETIMEDOUT") why = "it did not answer within 30 s";
  else if (r.error) why = `it could not be started: ${r.error.message}`;
  else if (r.signal) why = `it was stopped by ${r.signal}`;
  else if (r.status !== 0) why = `it exited with code ${r.status}`;
  else why = "it exited without output";
  throw new Error(said ? `${why}: ${said.slice(0, 300)}` : why);
}

function defaultRunner(cmd: string[], env: Env): string {
  return describeProbe(spawnSyncBrowser(cmd[0], cmd.slice(1), { env, encoding: "utf8", timeout: 30000, windowsHide: true }));
}

function factsKey(bin: string, args: readonly string[]): { key: string; relevant: string[] } {
  const relevant = args.filter((a) => { const s = parseSwitch(a); return !!s && HOST_FACT_SWITCHES.has(s[0]); }).sort();
  try {
    const st = fs.statSync(bin);
    return { key: JSON.stringify([path.resolve(bin), st.size, Math.floor(st.mtimeMs / 1000), relevant]), relevant };
  } catch {
    return { key: JSON.stringify([bin, 0, 0, relevant]), relevant };
  }
}

/**
 * The facts of this machine the generator needs, as the engine itself reports them for a launch with these
 * switches: `chrome --cc-persona-host-facts` prints {"gpu_vendor": ...} and exits. Cached per (binary, the switches
 * that influence the answer) for the life of this process only.
 *
 * Up to 0.42.0 the answer was also kept on disk (%LOCALAPPDATA%\.clearcote\persona-host-facts.json) and never
 * checked again. The vendor is that of the adapter Windows lists first, which changes with a driver install or a
 * Remote Desktop session; a saved "none" on a machine that now renders on NVIDIA then failed every launch with
 * "generated for another host GPU vendor" (CR-ZQJ4SX). The probe takes about 0.1 s, so each process asks once.
 * An old file is neither read nor removed.
 */
export function hostFacts(bin: string, args: readonly string[], runToken: string, runner: FactsRunner = defaultRunner, env: Env = process.env): HostFacts {
  const { key, relevant } = factsKey(bin, args);
  const hit = facts.get(key);
  if (hit) return { ...hit };
  const probeEnv: Env = { ...env, CLEARCOTE_RUN_TOKEN: runToken }; // the probe runs after the licence gate, like every launch
  delete probeEnv[TOKEN_ENV];
  delete probeEnv[TOKEN_GZ_ENV];
  let out: HostFacts;
  try {
    const text = runner([bin, `--${MARKER_SWITCH}`, ...relevant], probeEnv);
    const lines = text.trim().split(/\r?\n/);
    const parsed = JSON.parse(lines[lines.length - 1]) as { gpu_vendor?: unknown };
    if (typeof parsed.gpu_vendor !== "string") throw new Error("no gpu_vendor");
    out = { gpu_vendor: parsed.gpu_vendor };
  } catch (e) {
    throw new PersonaServiceError(`the engine did not report its host facts (${(e as Error).message})`);
  }
  facts.set(key, out);
  return { ...out };
}

// The engine's refusal when the persona was generated for another GPU vendor than the one it renders on
// (pro-r51-02 Bind): "generated for another host GPU vendor (<token's>, this machine: <engine's>)". The second value
// is exactly what the probe reports ("none" for no hardware GPU), so it can stand in for a new probe.
const STALE_VENDOR = /generated for another host GPU vendor \(([^,()]*), this machine: ([A-Za-z0-9_.-]+)\)/;

/** `{ was, now }` (the token's vendor, this machine's) when `text` holds the engine refusing a persona generated
 *  for another host GPU vendor, else null. */
export function staleHostVendor(text: string | null | undefined): { was: string; now: string } | null {
  const m = STALE_VENDOR.exec(text ?? "");
  return m ? { was: m[1], now: m[2] } : null;
}

/**
 * After a launch the engine refused for "another host GPU vendor": take the vendor the engine named as this
 * machine's for (`bin`, `args`) -- no new probe -- so the next {@link preparePersonaLaunch} with these args fetches a
 * persona for it (the token cache key includes the host facts). `args` are the launch args as they were BEFORE
 * preparePersonaLaunch (a captured profile still on them). Returns false, and changes nothing, when `text` is
 * anything else.
 */
export function healStaleHostVendor(bin: string, args: readonly string[], text: string | null | undefined,
  log: (line: string) => void = (l) => console.warn(l)): boolean {
  const stale = staleHostVendor(text);
  if (!stale) return false;
  // The key preparePersonaLaunch looks up: hostFacts() is asked with the args after selectorFromArgs.
  facts.set(factsKey(bin, selectorFromArgs(args).args).key, { gpu_vendor: stale.now });
  log(`[persona] the GPU this machine renders on changed (${stale.was || "?"} -> ${stale.now}); fetching a persona for it and launching once more`);
  return true;
}

export function personaHosts(env: Env = process.env): string[] {
  const raw = (env[API_ENV] ?? "").trim();
  if (raw) return raw.split(",").map((h) => h.trim().replace(/\/+$/, "")).filter(Boolean);
  return DEFAULT_HOSTS;
}

/** POST the request to the first persona host that answers. */
export async function fetchPersonaToken(runToken: string, sel: Selector, host: HostFacts, profileJson: string | null = null, hosts: string[] = personaHosts(), timeoutMs = REQUEST_TIMEOUT_MS): Promise<{ token: string; exp: number }> {
  const body = JSON.stringify(profileJson === null ? { token: runToken, sel, host } : { token: runToken, sel, host, profile_json: profileJson });
  const failures: string[] = [];
  for (const base of hosts) {
    let res: Response;
    let text = "";
    try {
      res = await fetch(`${base}/v1/persona`, {
        method: "POST", body, signal: AbortSignal.timeout(timeoutMs),
        headers: { "content-type": "application/json", "user-agent": "clearcote-profile-manager" },
      });
      text = await res.text();
    } catch (e) {
      failures.push(`${base}: ${(e as Error).message}`);
      continue;
    }
    let answer: { persona_token?: unknown; exp?: unknown; error?: unknown } = {};
    try { answer = JSON.parse(text); } catch { /* not JSON */ }
    if (res.ok && typeof answer.persona_token === "string") return { token: answer.persona_token, exp: Number(answer.exp ?? 0) };
    const reason = typeof answer.error === "string" ? answer.error : `HTTP ${res.status}`;
    if (res.status >= 400 && res.status < 500) throw new PersonaServiceError(`the persona service refused this launch: ${reason}`);
    failures.push(`${base}: ${reason}`);
  }
  throw new PersonaServiceError(`no persona service answered (${failures.join("; ")}). The engine cannot start without a persona; check outbound HTTPS to persona.clearcotelabs.com.`);
}

/** A valid persona token for this lease + selector + host, from the cache or the service. */
export async function personaTokenFor(lease: LeaseLike, sel: Selector, host: HostFacts, profileJson: string | null, fetch: Fetcher = fetchPersonaToken): Promise<string> {
  const key = createHash("sha256").update(JSON.stringify([lease.leaseId ?? null, Object.fromEntries(Object.entries(sel).sort()), host])).digest("hex");
  const now = Date.now() / 1000;
  const hit = tokens.get(key);
  if (hit && hit.exp > now + SKEW_SEC) return hit.token;
  const got = await fetch(lease.token, sel, host, profileJson);
  tokens.set(key, got);
  return got.token;
}

/** `env` with the token the way the engine reads it (gzip + base64 when long). */
export function injectPersonaToken(env: Env, token: string): Env {
  const out: Env = { ...env };
  delete out[TOKEN_ENV];
  delete out[TOKEN_GZ_ENV];
  if (token.length > ENV_INLINE_LIMIT) out[TOKEN_GZ_ENV] = gzipSync(Buffer.from(token, "ascii"), { level: 9 }).toString("base64");
  else out[TOKEN_ENV] = token;
  return out;
}

// ── GPU vendor guard (the SDK's persona.ts warnGpuHostMismatch) ─────────────────────────────────────────────────
//
// Sites can send a seed, run seeded arithmetic on the GPU and compare what the computing GPU's class (its vendor and
// graphics backend, e.g. NVIDIA on Direct3D 11) returns with the WebGL renderer the page declares. A persona that names
// another vendor than the GPU that really computes, or a graphics card's name over a software renderer (SwiftShader /
// WARP on Remote Desktop, a VM or a VPS), is caught by that check whatever the strings say. After the persona token is
// fetched, the GPU it declares (the token's payload is the generator's own output) is compared with the vendor the
// engine reports for this machine at this launch; a mismatch becomes a launch warning. CLEARCOTE_NO_GPU_HOST_CHECK=1
// in the app's environment silences it.

export const GPU_CHECK_ENV = "CLEARCOTE_NO_GPU_HOST_CHECK";
const GPU_CHECK_SKIP_SWITCHES: ReadonlySet<string> = new Set([
  "canvas-bridge-url", "use-adapter-luid", "disable-gpu-string-spoof", "disable-gpu-fingerprint", "fingerprint-passthrough",
]);
const MAKER_NAMES: Record<string, string> = { nvidia: "NVIDIA", intel: "Intel", amd: "AMD", apple: "Apple", qualcomm: "Qualcomm", arm: "ARM" };
const HOST_VENDOR_NAMES: Record<string, string> = { nvidia: "NVIDIA", intel: "Intel", amd: "AMD" };

/** The GPU maker a WebGL vendor or renderer string names (the SDK's fingerprint.ts gpuMaker), or null. */
export function gpuMaker(s: string): string | null {
  const m = /^ANGLE \(([^,]+),/.exec(s) ?? /^Google Inc\. \((.+)\)$/.exec(s.trim());
  const t = (m ? m[1] : s).trim().toLowerCase();
  if (t === "google inc." || t === "webkit") return null;
  if (t.includes("nvidia")) return "nvidia";
  if (/\bamd\b|advanced micro|\bati\b|radeon/.test(t)) return "amd";
  if (t.includes("intel")) return "intel";
  if (t.includes("apple")) return "apple";
  if (/qualcomm|adreno/.test(t)) return "qualcomm";
  if (/\barm\b|mali/.test(t)) return "arm";
  if (t.includes("microsoft")) return "microsoft";
  if (/google|swiftshader/.test(t)) return "google";
  return null;
}

/** The WebGL vendor and renderer a persona token declares (its payload `p` is the generator's codec JSON), or null. */
export function personaGpuFromToken(token: string): { vendor: string; renderer: string } | null {
  try {
    const payload = JSON.parse(Buffer.from(token.split(".")[0], "base64url").toString("utf8")) as
      { p?: { persona?: { webgl_vendor?: unknown; webgl_renderer?: unknown } } };
    const p = payload?.p?.persona;
    if (!p || typeof p.webgl_renderer !== "string" || !p.webgl_renderer) return null;
    return { vendor: typeof p.webgl_vendor === "string" ? p.webgl_vendor : "", renderer: p.webgl_renderer };
  } catch {
    return null;
  }
}

/** The CPU threads a persona token declares (what the generator drew; a threads switch on the launch does not change it), or null. */
export function personaThreadsFromToken(token: string): number | null {
  try {
    const payload = JSON.parse(Buffer.from(token.split(".")[0], "base64url").toString("utf8")) as
      { p?: { persona?: { hardware_concurrency?: unknown } } };
    const n = payload?.p?.persona?.hardware_concurrency;
    return typeof n === "number" && Number.isInteger(n) && n > 0 ? n : null;
  } catch {
    return null;
  }
}

/** Where the persona's GPU comes from: the profile's GPU fields, an imported device, or the engine's own pick. */
export function gpuSource(sel: Selector, profileJson: string | null): "options" | "profile" | "engine" {
  if (sel["fingerprint-gpu-vendor"] !== undefined || sel["fingerprint-gpu-renderer"] !== undefined) return "options";
  if (sel["fingerprint-profile-id"] !== undefined) return "profile";
  if (profileJson !== null) {
    try {
      const dbg = (JSON.parse(profileJson) as { webgl?: { webgl1?: { debug?: Record<string, unknown> } } })?.webgl?.webgl1?.debug;
      if (dbg && (typeof dbg.UNMASKED_VENDOR_WEBGL === "string" || typeof dbg.UNMASKED_RENDERER_WEBGL === "string")) return "profile";
    } catch { /* not JSON: the engine refuses it anyway */ }
  }
  return "engine";
}

/**
 * The launch warning when the GPU a persona declares is not the one this machine renders on, or null. `host.gpu_vendor`
 * is the engine's answer for this launch ("nvidia", "intel", "amd", or "none" = no hardware adapter WebGL renders on).
 */
export function gpuHostMismatch(persona: { vendor: string; renderer: string } | null, host: HostFacts, args: readonly string[],
  source: "options" | "profile" | "engine"): string | null {
  if (!persona) return null;
  if (args.some((a) => { const s = parseSwitch(a); return !!s && GPU_CHECK_SKIP_SWITCHES.has(s[0]); })) return null;
  const maker = gpuMaker(persona.renderer) ?? gpuMaker(persona.vendor);
  if (!maker || !MAKER_NAMES[maker]) return null;  // a software or unknown renderer claims no card
  const hv = String(host.gpu_vendor ?? "").toLowerCase();
  const claim = `${MAKER_NAMES[maker]} GPU (${persona.renderer})`;
  const from = source === "options" ? "The GPU vendor / renderer fields declare" : source === "profile" ? "The device profile declares" : "The persona declares";
  if (hv === "none") {
    return `${from} a ${claim}, but this computer renders WebGL in software (no NVIDIA, Intel or AMD graphics card: ` +
      "Remote Desktop, a VM or a VPS). Sites that run GPU arithmetic see a software renderer under a graphics card's name. " +
      "Run this profile on a computer with a graphics card, or turn GPU string spoofing off to show the real renderer.";
  }
  if (!HOST_VENDOR_NAMES[hv] || hv === maker) return null;
  const fix = source === "options"
    ? "Clear the GPU vendor and renderer fields, or pick a GPU model of this computer's maker."
    : source === "profile"
      ? "Use a device profile captured on a computer with the same GPU maker as this one."
      : "Pick a GPU model of this computer's maker in the profile.";
  return `${from} a ${claim}, but this computer renders on ${HOST_VENDOR_NAMES[hv]}. Sites that send a seed and run GPU ` +
    `arithmetic compare the card that computes with the declared graphics card, and report the graphics as spoofed. ${fix}`;
}

export interface PersonaLaunch {
  /** The launch args, with a captured profile replaced by its hash. */
  args: string[];
  /** `base` with the persona token added (or `base` itself when this engine needs none). */
  env(base: Env | undefined): Env | undefined;
  /** The persona's GPU is not this computer's (gpuHostMismatch): a launch warning. */
  gpuWarning?: string;
  /** The persona drew more CPU threads than `maxThreads`: the launch shows `to` instead of `from`. */
  cappedThreads?: { from: number; to: number };
  /** The persona token of this launch (absent when this engine needs none): what electron/lookalike.ts reads. */
  token?: string;
}

/**
 * Prepare a launch of `bin`: on an r51+ engine with a lease, fetch the persona token; `env()` then adds it to the
 * launch environment. Otherwise the args come back unchanged and `env()` is the identity.
 *
 * `maxThreads` (threadsCap of this computer, for a profile made with the cap): when the persona drew more CPU threads
 * and the launch sets none itself, the launch gets `--fingerprint-hardware-concurrency=<maxThreads>` and a token for
 * that selector. Nothing else in the persona changes with that switch (12 of 12 seeds, gen-156-s9b). The first launch
 * of such a profile fetches twice; the draw is remembered for the rest of this run.
 */
export async function preparePersonaLaunch(bin: string, args: readonly string[], lease: LeaseLike | null | undefined,
  deps: { supports?: Probe; runner?: FactsRunner; fetch?: Fetcher; env?: Env; now?: () => number; maxThreads?: number } = {}): Promise<PersonaLaunch> {
  if (!lease?.token || !engineWantsPersonaToken(bin, deps.supports)) return { args: [...args], env: (b) => b };
  // A clock far off makes the engine refuse the token whatever the key: say so before the probe fails on it.
  assertClockFor(lease.token, "licence token", deps.now?.());
  const parsed = selectorFromArgs(args);
  const { profileJson } = parsed;
  let { sel, args: out } = parsed;
  const host = hostFacts(bin, out, lease.token, deps.runner, deps.env);
  const cap = deps.maxThreads;
  const canCap = cap !== undefined && Number.isInteger(cap) && cap > 0 && !(THREADS_SWITCH in sel);
  const drawKey = canCap ? createHash("sha256").update(JSON.stringify([Object.fromEntries(Object.entries(sel).sort()), host, profileJson])).digest("hex") : "";
  let cappedThreads: { from: number; to: number } | undefined;
  const capFrom = (from: number) => {
    out = [...out, `--${THREADS_SWITCH}=${cap}`];
    sel = { ...sel, [THREADS_SWITCH]: String(cap) };
    cappedThreads = { from, to: cap as number };
  };
  const known = canCap ? draws.get(drawKey) : undefined;
  if (known !== undefined && known > (cap as number)) capFrom(known);
  let token = await personaTokenFor(lease, sel, host, profileJson, deps.fetch);
  if (canCap && !cappedThreads) {
    const drawn = personaThreadsFromToken(token);
    if (drawn !== null) {
      draws.set(drawKey, drawn);
      if (drawn > (cap as number)) {
        capFrom(drawn);
        token = await personaTokenFor(lease, sel, host, profileJson, deps.fetch); // the engine wants a token for exactly these switches
      }
    }
  }
  assertClockFor(token, "persona token", deps.now?.());
  const off = /^(1|true|yes|on)$/i.test(String((deps.env ?? process.env)[GPU_CHECK_ENV] ?? process.env[GPU_CHECK_ENV] ?? "").trim());
  const gpuWarning = off ? null : gpuHostMismatch(personaGpuFromToken(token), host, out, gpuSource(sel, profileJson));
  return {
    args: out, env: (b) => injectPersonaToken(b ?? { ...process.env }, token), token,
    ...(gpuWarning ? { gpuWarning } : {}), ...(cappedThreads ? { cappedThreads } : {}),
  };
}

export function clearPersonaCaches(): void {
  tokens.clear();
  facts.clear();
  draws.clear();
  probes.clear();
}

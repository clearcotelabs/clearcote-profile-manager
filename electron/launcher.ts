import { type ChildProcess } from "node:child_process";
import type { Readable, Writable } from "node:stream";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { PROFILES_DIR, FINGERPRINTS_DIR, ROOT, readSettings, writeSettings } from "./store";
import { captureForEngine } from "./angledeviceid";
import { listProfiles, markLaunched, recordGeo, recordMachine } from "./profiles";
import { MAX_RESEEDS, findLookalike, freshSeed, hasBrowserData, lookalikeNote, machineKey, mayReseed, withSeed } from "./lookalike";
import { webrtcIpFollowsProxy } from "./proxyargs";
import { Tail, DATA_FOLDER_IN_USE, type ExitFacts } from "./exitreason";
import { dataFolderInUse } from "./profilelock";
import { stopGracefully, type StopOutcome } from "./procstop";
import { parseProxy, proxyProblem, startRelay, needsRelay, proxyArgs, socks5AuthSupportWarning, socks5UdpSupportWarning, type Relay } from "./proxy";
import { geoCheck } from "./geo";
import * as firefox from "./firefox";
import { hostGpuCached } from "./hostgpu";
import { pinUdpSession, relayProxyByIp, type UdpVerdict } from "./proxycheck";
import { resolveLicenseKey, acquireLease, withRunToken, planFromToken, type LeaseSession } from "./license";
import { engineSupportsSwitch, healStaleHostVendor, preparePersonaLaunch, staleHostVendor, threadsCap } from "./persona";  // r51+: server-side personas (the signed persona token)
import { proEnsureBinary, freeEnsureBinary } from "./proBinary";
import { ProManifestError } from "./proManifest";
import { fetchCatalog, resolveVersion } from "./catalog";
import { defaultBrowserArgs, fingerprintArgs, gateNoiseSwitches, hostTimezone, macosKeychainArgs, mergeFeatureFlags, proxyEgressArgs, QUIC_RELAY_SWITCH, startUrlArg, type FpInput } from "./fpargs";
import { clearPending, injectCookies, readPending, watchCookies } from "./cookiejar";
import type { TeamBegin, TeamRun } from "./team/sync";
import type { ImportedCookie } from "./migrate";
import { withShaderDialect, shaderDialectWarning } from "./shaderdialect";
import { seedWidevine, unseedWidevine, widevineArgs, claimsChromeBrand, widevineDecision, CDM_HOST_VERIFY_SYMBOL, WIDEVINE_HELD_BACK_NOTE } from "./widevine";
import { applyRealComputer } from "./realcomputer";
import { hostHardware } from "./hosthardware";
import { applyDirectStun, directStunArgs, DIRECT_STUN_SWITCH } from "./directstun";
import { extensionsForLaunch, withExtensionArgs } from "./extensions";
import { seedAutofillPrefs } from "./autofillpref";
import { seedSearchSuggestPref } from "./suggestpref";
import {
  crlsetArgsWarning,
  crlsetEnabled,
  holdUntilLive,
  releaseHeldTab,
  resolveCrlset,
  seedCrlset,
  HOLD_URL,
  PIPE_SWITCH,
  PipeCdp,
  ProbeServer,
  WAIT_TIMEOUT_MS,
} from "./crlset";
import { spawnBrowser } from "./winlaunch";
import { engineMajorFromExe } from "./enginemajor";
import { softwareGlArgsHere } from "./softgl";
import { clearActivePort, debugPortArgs, endpointFor, waitForActivePort } from "./devtools";
import { linuxFontEnv, linuxLocaleEnv } from "./linuxfonts";
import { bundleExecutable } from "./macos";
import type { Settings, DownloadProgress } from "./types";
import type { Profile, LaunchResult } from "./types";

/**
 * Resolve the browser binary for a launch + report its tier.
 * Precedence (mirrors the SDK): explicit Settings/CLEARCOTE_BINARY path → the profile's
 * `browserVersion` via the public catalog (FREE → GitHub, PRO → /download/pro?version=) →
 * a sibling dev-build (offline fallback, only when no specific version was pinned).
 * The tier tells the caller whether to take a PRO concurrency lease (FREE builds have no gate).
 */
export async function resolveBrowserBinary(
  p: Profile,
  s: Settings,
  onProgress?: (pct: number, seenMB: number, totalMB: number, version: string) => void,
): Promise<{ path: string; tier: "free" | "pro" | "explicit"; major?: number }> {
  const explicit = explicitBinary(s);
  // An explicit binary's major is read from the files beside it (engineMajorFromExe). When they do not
  // say, it stays undefined: the version-gated switches stay off and the warnings below stay quiet.
  if (explicit) return { path: explicit, tier: "explicit", major: engineMajorFromExe(explicit) };

  try {
    return await ensureBuild(p.browserVersion, s, onProgress);
  } catch (e) {
    // A build whose signed release manifest did not verify is refused, not replaced by another binary.
    if (e instanceof ProManifestError) throw e;
    // Offline / catalog-unreachable: fall back to a sibling dev-build ONLY when no specific
    // version was requested — a pinned version must resolve against the catalog or fail loudly.
    const w = (p.browserVersion ?? "").trim().toLowerCase();
    const wantsSpecific = w !== "" && w !== "latest" && w !== "auto";
    if (!wantsSpecific) {
      const sibling = resolveBinary();
      if (sibling) return { path: sibling, tier: "explicit", major: engineMajorFromExe(sibling) };
    }
    throw e;
  }
}

/**
 * The binary named in Settings or CLEARCOTE_BINARY, when it exists — a macOS `.app` bundle resolved
 * to the executable inside it, since a bundle folder cannot be spawned.
 */
export function explicitBinary(s: Pick<Settings, "binaryPath">, env: NodeJS.ProcessEnv = process.env): string | undefined {
  const found = [s.binaryPath, env.CLEARCOTE_BINARY].find((c): c is string => !!c && fs.existsSync(c));
  return found ? bundleExecutable(found) : undefined;
}

/**
 * Make sure the build a version selection resolves to is downloaded and verified; return its path.
 * Used by every launch, and by Settings → Storage "Download now" so the first launch is not a
 * 250 MB wait. Downloads of the same build share one transfer (see proBinary.ts).
 */
export async function ensureBuild(
  browserVersion: string | undefined,
  s: Settings,
  onProgress?: (pct: number, seenMB: number, totalMB: number, version: string) => void,
): Promise<{ path: string; tier: "free" | "pro"; major: number; version: string }> {
  const licenseKey = resolveLicenseKey(s.licenseKey);
  {
    const cat = await fetchCatalog(s.licenseApiBase);
    const r = resolveVersion(cat, browserVersion, !!licenseKey);
    // Only fires when a download actually happens (cached builds resolve instantly, no progress).
    const prog = onProgress
      ? (pct: number, seenMB: number, totalMB: number) => onProgress(pct, seenMB, totalMB, r.version)
      : undefined;
    // Send the SELECTOR, not the bare version: a revision pin ("150.0.7871.114-r9") must survive
    // the round-trip or /download/pro silently serves the current pin instead of the build asked for.
    const path =
      r.tier === "pro"
        ? await proEnsureBinary(licenseKey, s.licenseApiBase, r.selector, prog)
        : await freeEnsureBinary(r, prog);
    return { path, tier: r.tier, major: r.major, version: r.version };
  }
}

/** Keep the plan the lease reported, so the header can name it without asking the server. */
function rememberPlan(lease: LeaseSession | null): void {
  // An offline-grace lease carries a cached token, which says nothing new about the plan.
  const plan = lease && lease.leaseId !== "cached" ? planFromToken(lease.token) : undefined;
  if (!plan) return;
  try {
    const cur = readSettings();
    if (cur.lastPlan !== plan) writeSettings({ ...cur, lastPlan: plan });
  } catch {
    /* bookkeeping only — never fail a launch over it */
  }
}

const running = new Map<string, ChildProcess>();
const relays = new Map<string, Relay>();
const leases = new Map<string, LeaseSession>();
/** The binary each running browser was launched from — a build in use is never pruned. */
const runningBins = new Map<string, string>();
/** The local DevTools endpoint of each browser launched with automation (electron/devtools.ts). */
const endpoints = new Map<string, string>();
/** Reads a running browser's cookies, for a profile whose logins a team shares. */
const jars = new Map<string, ReturnType<typeof watchCookies>>();
let teamBegin: ((id: string, anyway: boolean) => Promise<TeamBegin>) | undefined;
/** Ask a team before every launch, whoever starts it (the window, a task): electron/team/sync.ts begin(). */
export function setTeamBegin(fn: typeof teamBegin): void {
  teamBegin = fn;
}
/** Profiles whose browser THIS app is stopping, so their exit is not reported as unexpected. */
const stopping = new Set<string>();
let quitting = false;
/** Profiles whose browser the engine refused for a stale host GPU vendor, being launched once more (CR-ZQJ4SX). */
const healing = new Map<string, Promise<LaunchResult>>();

/**
 * Launch `id` once more after the engine refused its persona as "generated for another host GPU vendor"
 * (persona.healStaleHostVendor has already taken the vendor the engine named). The refused launch's licence slot
 * is checked in first, so a one-browser plan has it free for the retry. Only when the retry cannot start is `ev`,
 * the refused browser's exit, reported; a retry that starts and is refused again reports its own exit.
 */
function retryLaunch(id: string, lease: LeaseSession | null, relaunch: () => Promise<LaunchResult>, ev: ExitEvent): Promise<LaunchResult> {
  const retry = (async (): Promise<LaunchResult> => {
    await lease?.stop().catch(() => {});
    if (quitting) return { ok: false, error: "The app is quitting." };
    return relaunch();
  })().catch((e): LaunchResult => ({ ok: false, error: String(e) }));
  healing.set(id, retry);
  void retry.then((r) => {
    if (healing.get(id) === retry) healing.delete(id);
    if (r.ok) return;
    console.warn(`[persona] the launch once more for the GPU this machine renders on failed: ${r.error ?? "unknown error"}`);
    if (!quitting) browserEvents.emit("exited", ev);
  });
  return retry;
}

/** A readable stream that has not ended yet (false for anything that cannot say). */
function streamOpen(s: Readable | null | undefined): boolean {
  return !!s && typeof s.readableEnded === "boolean" && !s.readableEnded && !s.destroyed;
}

/** Resolves when `s` ends or closes, or after `ms` at the latest. */
function streamEnded(s: Readable, ms: number): Promise<void> {
  return new Promise((resolve) => {
    const t = setTimeout(resolve, ms);
    const done = () => { clearTimeout(t); resolve(); };
    s.once("end", done);
    s.once("close", done);
  });
}

/**
 * Events for the main window. "exited" fires when a browser stops without the app asking —
 * closed from its own window, crashed, ended from Task Manager, or stopped by the licence
 * watchdog — with the facts electron/exitreason.ts classifies.
 */
export const browserEvents = new EventEmitter();
export interface ExitEvent extends ExitFacts {
  id: string;
}

/** Set while the app quits: browsers it closes on the way out are not "unexpected". */
export function setQuitting(v: boolean): void {
  quitting = v;
}

export function runningBinaries(): string[] {
  return [...runningBins.values()];
}

/** The sibling dev-build layout for a host: `win-x64/chrome.exe`, `linux-x64/chrome`, or the macOS
 *  bundle `macos-arm64/Chromium.app/Contents/MacOS/Chromium`. */
export function devBuildLayout(platform: NodeJS.Platform | string = process.platform): [string, string] {
  if (platform === "win32") return ["win-x64", "chrome.exe"];
  if (platform === "darwin") return ["macos-arm64", path.join("Chromium.app", "Contents", "MacOS", "Chromium")];
  return ["linux-x64", "chrome"];
}

/**
 * Resolve the Clearcote browser path (Phase 1: explicit/env/sibling-dev-build).
 * Order: Settings.binaryPath → CLEARCOTE_BINARY → a sibling dev build for THIS host
 * (`../win-x64/chrome.exe` on Windows, `../linux-x64/chrome` on Linux, `../macos-arm64/Chromium.app`
 * on macOS). A macOS `.app` resolves to the executable inside it.
 * TODO Phase 3: fall back to the clearcote SDK's executablePath() (auto-download + SHA-256 verify).
 */
export function resolveBinary(): string | null {
  const s = readSettings();
  // Only the host's own layout is probed: a Windows chrome.exe sitting next to a Linux checkout is
  // not runnable here, and silently "finding" it would fail later as a confusing spawn error.
  const [dir, exe] = devBuildLayout();
  const candidates = [
    s.binaryPath,
    process.env.CLEARCOTE_BINARY,
    path.resolve(process.cwd(), "..", dir, exe), // clearcoat/<plat>-x64 dev build
    path.resolve(process.cwd(), dir, exe),
  ].filter((c): c is string => !!c);
  for (const c of candidates) {
    try {
      if (fs.existsSync(c)) return bundleExecutable(c);
    } catch {
      /* ignore */
    }
  }
  return null;
}

/** Absolute path of a profile's captured-fingerprint file (a bare filename lives in the shared
 *  fingerprints dir). */
function fingerprintPath(ref: string): string {
  return path.isAbsolute(ref) ? ref : path.join(FINGERPRINTS_DIR, ref);
}

/** The host OS as the persona platform default, so an unset platform stays coherent with the
 *  binary actually running (a Windows build claiming linux is an immediate contradiction). */
function hostPlatform(): "windows" | "linux" | "macos" {
  if (process.platform === "linux") return "linux";
  if (process.platform === "darwin") return "macos";
  return "windows";
}

/** Best-effort: recover the donor machine's navigator.languages from a captured profile, so an
 *  imported identity keeps its own language order instead of falling back to en-US,en. */
function profileAcceptLanguage(ref: string): string | undefined {
  try {
    const obj = JSON.parse(fs.readFileSync(fingerprintPath(ref), "utf8")) as Record<string, any>;
    const langs = obj?.navigator?.languages;
    if (Array.isArray(langs) && langs.length) return langs.map(String).join(",");
  } catch {
    /* unreadable / not a profile — fall through to the default */
  }
  return undefined;
}

/** The captured profile's own thread count and memory, for a launch without a seed (see FpArgsOptions). */
function profileHardware(ref: string): { hardwareConcurrency?: number; deviceMemory?: number } {
  try {
    const obj = JSON.parse(fs.readFileSync(fingerprintPath(ref), "utf8")) as Record<string, unknown>;
    const pos = (v: unknown) => (typeof v === "number" && Number.isFinite(v) && v > 0 ? v : undefined);
    const hc = pos(obj?.hardware_concurrency);
    return { hardwareConcurrency: hc !== undefined && Number.isInteger(hc) ? hc : undefined, deviceMemory: pos(obj?.device_memory) };
  } catch {
    return {};
  }
}

/**
 * Whether this launch's UDP really leaves from the proxy's exit: Relay UDP on, a socks5:// proxy, and the session's
 * first UDP association not refused (relayUdpAfterPin turns the relay off for this launch then).
 */
export function udpRelayed(p: Pick<Profile, "proxy" | "socks5Udp">, udp?: { udp: UdpVerdict }): boolean {
  return !!p.socks5Udp && /^socks5h?:\/\//i.test(String(p.proxy ?? "").trim()) && udp?.udp !== "refused";
}

/** The launch warning for a WebRTC IP the user typed, behind a proxy that carries no UDP. */
export function webrtcIpBehindProxyWarning(ip: string): string {
  return `WebRTC reports ${ip} (the WebRTC IP field), but this proxy carries no UDP (Relay UDP is off or refused), so no ` +
    "packet ever leaves from that address and sites that run their own STUN servers can prove it fake. Clear the field " +
    "behind a proxy (WebRTC then gathers no candidates, as Chrome does behind a proxy), or turn Relay UDP on with a " +
    "socks5 proxy that carries UDP.";
}

/**
 * Fill any UNSET timezone / acceptLanguage / location / webrtcIp from the proxy's exit-IP geo, and
 * refresh a WebRTC IP that came from an earlier lookup.
 *
 * The WebRTC IP only while UDP really leaves from the exit (`relayed`, see udpRelayed). Without the relay no UDP
 * leaves from the proxy's exit, so --webrtc-ip there makes the engine report a server-reflexive candidate at an
 * address no packet came from, and sites that run their own STUN servers prove it made up (measured 2026-11-23: a
 * spoof verdict with the exit filled in, none with the field empty, where the browser gathers no candidates behind
 * the proxy exactly as Chrome does under disable_non_proxied_udp). So without the relay a WebRTC IP the app looked up
 * is left out of this launch (the saved profile keeps it), none is filled, and one the user typed is kept with a
 * warning.
 *
 * This is what the `geoip` toggle promises, and until now nothing performed it: the flag was saved
 * on the profile and shown as a chip, but no code path ever read it, so a profile with geoip on and
 * no explicit `location` launched with no --fingerprint-location at all and the Geolocation API
 * returned the host's real position. Explicit values always win — geoip fills gaps, it never
 * overrides a choice the user made.
 *
 * A WebRTC IP the app itself resolved is not such a choice. "Resolve from proxy" writes the exit it
 * found into `webrtcIp`, and the engine reports exactly that address as the WebRTC public IP
 * (--webrtc-ip wins over any real STUN answer, "Relay UDP" on or off). Residential sticky sessions
 * move to another exit every few minutes, so by launch time that snapshot was stale: HTTP left from
 * the proxy's new address while WebRTC still named the old one — CR-LYJSFW, measured 2026-10-24 with
 * the customer's own proxies. So while `webrtcIp` still equals the last exit the app looked up
 * ({@link webrtcIpFollowsProxy}), every launch looks the exit up again and replaces it, whatever
 * the geoip toggle says; the new value is saved so the next launch recognises it again. An address
 * the user typed (anything else) is left alone.
 *
 * Best-effort: a proxy that cannot be reached returns the profile unchanged plus a warning, because
 * failing to enrich is not a reason to refuse a launch the user asked for.
 */
export async function applyGeoip(p: Profile, relayed: boolean = udpRelayed(p)): Promise<{ profile: Profile; warning?: string; refreshedWebrtcIp?: string }> {
  if (!p.proxy) return { profile: p };
  const unset = (v: unknown) => v === undefined || v === null || v === "";
  if (relayed || unset(p.webrtcIp)) return fillFromExit(p, relayed);
  // No relay: an address the app looked up is left out of this launch; one the user typed is kept, with a warning.
  if (webrtcIpFollowsProxy(p)) return fillFromExit({ ...p, webrtcIp: undefined }, false);
  const out = await fillFromExit(p, false);
  const typed = webrtcIpBehindProxyWarning(String(p.webrtcIp).trim());
  return { ...out, warning: out.warning ? `${out.warning} ${typed}` : typed };
}

async function fillFromExit(p: Profile, relayed: boolean): Promise<{ profile: Profile; warning?: string; refreshedWebrtcIp?: string }> {
  const unset = (v: unknown) => v === undefined || v === null || v === "";
  const follows = relayed && webrtcIpFollowsProxy(p);
  const gaps = !!p.geoip && (unset(p.timezone) || unset(p.acceptLanguage) || unset(p.location) || (relayed && unset(p.webrtcIp)));
  // Nothing to fill and nothing to refresh — skip the network round-trip entirely.
  if (!gaps && !follows) return { profile: p };
  const geo = await geoCheck(p);
  if (!geo.ok) {
    return {
      profile: p,
      warning: gaps
        ? `geoip is on but the proxy's exit region could not be resolved (${geo.error}). Launching with the profile's own timezone / language / location.`
        : `The proxy's exit could not be looked up (${geo.error}), so WebRTC reports ${p.webrtcIp} from the last lookup, which may no longer be where the proxy exits.`,
    };
  }
  const enriched: Profile = { ...p };
  if (gaps) {
    if (unset(enriched.timezone) && geo.timezone) enriched.timezone = geo.timezone;
    if (unset(enriched.acceptLanguage) && geo.acceptLanguage) enriched.acceptLanguage = geo.acceptLanguage;
    if (unset(enriched.location) && geo.lat != null && geo.lon != null) enriched.location = `${geo.lat},${geo.lon}`;
    // Coherent WebRTC, with the relay: report the proxy's egress IP rather than letting WebRTC contradict HTTP.
    if (relayed && unset(enriched.webrtcIp) && geo.ip) enriched.webrtcIp = geo.ip;
  }
  let refreshedWebrtcIp: string | undefined;
  if (follows && geo.ip && geo.ip !== p.webrtcIp) {
    enriched.webrtcIp = geo.ip;
    refreshedWebrtcIp = geo.ip;
  }
  // Keep what we learned, so the card can show where this profile's traffic exits — and the
  // refreshed WebRTC IP with it, so it still matches the lookup next time.
  recordGeo(p.id, geo, p.proxy, undefined, follows && geo.ip ? { webrtcIp: geo.ip } : undefined);
  return { profile: enriched, ...(refreshedWebrtcIp ? { refreshedWebrtcIp } : {}) };
}

/**
 * Everything a launch does to the proxy session before the browser starts, in this order:
 *   1. Relay UDP on → the session's first UDP association (pinUdpSession). Residential vendors move a
 *      sticky session to one of their UDP-capable exits at the first association and leave it there
 *      (CR-LYJSFW, measured), so this has to happen before step 2 or the address resolved is not the
 *      one the browser ends up on. Its verdict is the launch message's UDP line — the app used to
 *      run a whole Check after the launch for that, which moved the session under the running browser.
 *   2. applyGeoip on the session as it now is.
 */
export async function prepareProxySession(
  p: Profile,
): Promise<{ profile: Profile; warnings: string[]; udp?: { udp: UdpVerdict; detail?: string } }> {
  const warnings: string[] = [];
  const pinned = proxyProblem(p.proxy) ? null : await pinUdpSession(p);
  const geo = await applyGeoip(p, udpRelayed(p, pinned ?? undefined));
  if (geo.warning) warnings.push(geo.warning);
  return { profile: geo.profile, warnings, ...(pinned ? { udp: pinned } : {}) };
}

/**
 * Relay UDP on, and the session's first association (pinUdpSession) was REFUSED by the proxy: launch this
 * time with Relay UDP off, and say so. A relay through a proxy that refuses UDP closes every UDP socket at
 * once (WebRTC reports an error and no public address, HTTP/3 never starts); with it off the browser behaves
 * exactly as it does with the toggle off. Anything short of a clear refusal keeps the relay on. The saved
 * profile is not changed.
 */
export function relayUdpAfterPin(
  p: Profile,
  udp: { udp: UdpVerdict; detail?: string } | undefined,
): { profile: Profile; warning?: string } {
  if (!p.socks5Udp || udp?.udp !== "refused") return { profile: p };
  return {
    profile: { ...p, socks5Udp: false },
    warning: `Relay UDP is off for this launch: the proxy refused UDP${udp.detail ? ` (${udp.detail.replace(/\.$/, "")})` : ""}. ` +
      "WebRTC and HTTP/3 work as with Relay UDP off. Use a proxy plan that carries UDP to relay it.",
  };
}

/**
 * The real launch command line. The fingerprint switches come from the shared builder
 * (electron/fpargs.ts) so this path and the renderer's preview can never drift; only the bits that
 * genuinely differ live here — reading + gzipping the captured profile, the resolved user-data-dir,
 * and raw extraArgs. Proxy is added in launch() (it may need a local auth-injecting relay).
 */
export function buildArgs(p: Profile, userDataDir: string, engineMajor?: number): string[] {
  const a = fingerprintArgs(p as FpInput, {
    hostPlatform: hostPlatform(),
    engineMajor,
    hostTimezone: p.proxy?.trim() ? undefined : hostTimezone(),
    profileAcceptLanguage: p.fingerprintProfile ? profileAcceptLanguage(p.fingerprintProfile) : undefined,
    profileHardware: p.fingerprintProfile ? profileHardware(p.fingerprintProfile) : undefined,
    hostHardware: p.realGpuHardware ? hostHardware() : undefined,
    // gzip+base64 exactly as the SDK does — it keeps a ~40 KB capture inside Chromium's
    // command-line length limit, and the engine gunzips + parses it.
    encodeProfile: (ref) => {
      try {
        // An old capture's renderer lacks the device id Chromium 156 prints: add it (angledeviceid.ts).
        return zlib.gzipSync(captureForEngine(fs.readFileSync(fingerprintPath(ref))), { level: 9 }).toString("base64");
      } catch {
        return null; // missing/unreadable profile — launch with just the seed
      }
    },
    encodeHostFonts: (json) => zlib.gzipSync(json, { level: 9 }).toString("base64"),
  });
  // No "make this your default browser" dialog on a profile's second start (Chromium 158+).
  a.push(...defaultBrowserArgs(p.extraArgs));
  a.push(`--user-data-dir=${userDataDir}`);
  // macOS: no "Chromium Safe Storage" keychain prompt on every launch of the unsigned build.
  a.push(...macosKeychainArgs(process.platform, p.extraArgs));
  if (p.extraArgs?.length) a.push(...p.extraArgs);
  // The start page goes LAST: Chromium opens every non-switch argument as a URL. startUrlArg only
  // ever returns an http(s) URL, so a value can never smuggle in a switch.
  const url = startUrlArg(p.startUrl);
  if (url) a.push(url);
  return a;
}

export interface LaunchOptions {
  /** Open a local DevTools endpoint (electron/devtools.ts), as the Jet synchronizer needs. The
   *  "Allow automation" setting turns it on for every launch. */
  automation?: boolean;
  /** How long to wait for the browser to report its DevTools port (tests shorten it). */
  portWaitMs?: number;
  /** Launch a team's profile although a teammate has it open, or its newest logins are not here yet. */
  teamAnyway?: boolean;
}

/** How long a failed pipe wait waits for the process exit that follows a closed pipe (measured: 2-190 ms). */
export const EXIT_AFTER_PIPE_MS = 1000;

/** True once the browser process has exited, waiting up to `ms` for it. */
export function exitedWithin(child: ChildProcess, ms: number): Promise<boolean> {
  if (child.exitCode != null || child.signalCode != null) return Promise.resolve(true);
  return new Promise((resolve) => {
    const done = (v: boolean) => {
      clearTimeout(timer);
      child.off("exit", onExit);
      resolve(v);
    };
    const onExit = () => done(true);
    const timer = setTimeout(() => done(false), ms);
    child.once("exit", onExit);
  });
}

export async function launch(
  p: Profile,
  onDownload?: (ev: DownloadProgress) => void,
  opts: LaunchOptions = {},
): Promise<LaunchResult> {
  if (running.has(p.id) || healing.has(p.id)) {
    return { ok: false, error: "This profile is already running." };
  }
  return launchOnce(p, onDownload, opts, false);
}

/**
 * The launch itself. `healed`: this is the one retry after the engine refused the persona as "generated for another
 * host GPU vendor" (CR-ZQJ4SX; see the browser's exit handler below), so a second refusal is reported as it is.
 */
async function launchOnce(
  p: Profile,
  onDownload: ((ev: DownloadProgress) => void) | undefined,
  opts: LaunchOptions,
  healed: boolean,
): Promise<LaunchResult> {
  // Not while another browser has the folder: the team's logins are about to be put in it.
  if (!teamBegin || running.has(p.id) || dataFolderInUse(p.userDataDir || path.join(PROFILES_DIR, p.id, "userdata"))) {
    return startBrowser(p, onDownload, opts, healed);
  }
  // The retry runs inside the launch it repeats.
  if (!healed && beginning.has(p.id)) return { ok: false, error: "This profile is already running." };
  beginning.add(p.id);
  let run: TeamRun | undefined;
  try {
    const begun = await teamBegin(p.id, !!opts.teamAnyway || healed);
    if (!begun.ok) return { ok: false, error: begun.error, code: begun.code };
    run = begun.run;
    const r = await startBrowser(run?.profile ?? p, onDownload, opts, healed, run);
    if (!r.ok) run?.ended(null);
    return r;
  } catch (e) {
    run?.ended(null);
    return { ok: false, error: String((e as Error)?.message || e) };
  } finally {
    beginning.delete(p.id);
  }
}
/** Launches that wait for the team's folder. */
const beginning = new Set<string>();

async function startBrowser(
  p: Profile,
  onDownload: ((ev: DownloadProgress) => void) | undefined,
  opts: LaunchOptions,
  healed: boolean,
  team?: TeamRun,
): Promise<LaunchResult> {
  const asGiven = p; // a retry starts from the profile as it was handed in, not the one this launch enriched
  if (running.has(p.id)) {
    return { ok: false, error: "This profile is already running." };
  }
  // Open in a browser this app did not start (the SDK, Jet, an earlier copy of the app): a second browser would
  // hand over to that one and exit at once (electron/profilelock.ts).
  if (dataFolderInUse(p.userDataDir || path.join(PROFILES_DIR, p.id, "userdata"))) {
    return {
      ok: false,
      error: "This profile's data folder is already open in another browser window. Close that window, then launch again.",
      code: DATA_FOLDER_IN_USE,
    };
  }
  // A proxy that is filled in but unreadable must never mean "launch without one": that would
  // open the browser on this PC's own IP while the profile says it uses a proxy.
  const unreadable = proxyProblem(p.proxy);
  if (unreadable) return { ok: false, error: unreadable };

  const dataDir = p.userDataDir || path.join(PROFILES_DIR, p.id, "userdata");
  if (firefox.isFirefox(p)) return startFirefox(p, dataDir, onDownload, opts, team);
  if (firefox.hasFirefoxProfile(dataDir)) return { ok: false, error: "This profile's data belongs to Firefox. Set its browser back to Firefox, or make a new profile." };

  // Resolve the binary + its tier from the profile's browserVersion (explicit path wins).
  // A configured license key unlocks PRO builds; the gated PRO engine also needs a
  // floating-concurrency lease whose run-token is injected as CLEARCOTE_RUN_TOKEN. A FREE
  // build (e.g. version="149") has no gate — it needs no lease/slot, even for a licensed user.
  const s = readSettings();
  const licenseKey = resolveLicenseKey(s.licenseKey);

  let bin: string;
  let tier: "free" | "pro" | "explicit";
  let major: number | undefined;
  try {
    const resolved = await resolveBrowserBinary(
      p,
      s,
      onDownload
        ? (pct, seenMB, totalMB, version) => onDownload({ id: p.id, version, pct, seenMB, totalMB })
        : undefined,
    );
    bin = resolved.path;
    tier = resolved.tier;
    major = resolved.major;
  } catch (e) {
    return { ok: false, error: `Could not obtain the browser: ${String((e as Error)?.message || e)}` };
  }

  // Non-fatal problems worth telling the user about, surfaced on the result rather than thrown:
  // each describes an option that will silently do nothing, which is the worst way to find out.
  const warnings: string[] = [...(team?.warnings ?? [])];
  const proxy = parseProxy(p.proxy);
  const socksWarning = socks5AuthSupportWarning(proxy, major);
  if (socksWarning) warnings.push(socksWarning);
  const udpWarning = socks5UdpSupportWarning(proxy, p.socks5Udp, major);
  if (udpWarning) warnings.push(udpWarning);
  let env: NodeJS.ProcessEnv | undefined;
  try {
    env = withShaderDialect(p.shaderDialect, undefined);
  } catch (e) {
    // An invalid dialect is a typo in saved config; refuse rather than launch a browser that
    // quietly reports the honest dialect while the profile claims otherwise.
    return { ok: false, error: String((e as Error)?.message || e) };
  }
  const dialectWarning = shaderDialectWarning(p.shaderDialect, major);
  if (dialectWarning) warnings.push(dialectWarning);

  // A profile claiming the Google Chrome brand with no CDM contradicts itself: Google's branded
  // build ships Widevine on both desktop platforms, so a browser asserting that brand, implementing
  // EME, and then rejecting com.widevine.alpha describes a browser Google does not ship. Say it
  // once here rather than leaving it to be discovered from a site that scores it.
  // Widevine Auto / On / Off (electron/widevine.ts): Auto holds the CDM back on a Windows/macOS host while
  // the engine sends its licence request with a clear client id (before r63). Decided once, here, from the
  // binary itself; the seeding below follows it.
  const wv = widevineDecision(p.widevine, () => engineSupportsSwitch(bin, CDM_HOST_VERIFY_SYMBOL));
  if (wv.heldBack) warnings.push(WIDEVINE_HELD_BACK_NOTE);
  if (!wv.seed && !wv.heldBack && claimsChromeBrand(p.brand)) {
    warnings.push(
      'This profile reports the "Google Chrome" brand but has no Widevine CDM, which Google\'s build always ships — a mismatch a page can read directly. Enable Widevine (DRM) on the profile, or set its brand to something other than Chrome.',
    );
  }

  // With Relay UDP on, the session's first UDP association, then geoip (unset timezone / language /
  // location / WebRTC IP from the proxy's exit region, and a resolved WebRTC IP refreshed). Done
  // BEFORE buildArgs so the enriched values reach the switches.
  // "This computer" (opt-in): this computer's screen / touch / display language, before geoip so geoip only fills what
  // is still empty (electron/realcomputer.ts). With a proxy and geoip on, the exit keeps deciding the languages.
  const real = await applyRealComputer(p);
  if (real.warning) warnings.push(real.warning);
  p = real.profile;

  const session = await prepareProxySession(p);
  warnings.push(...session.warnings);
  const udpRelay = relayUdpAfterPin(session.profile, session.udp);
  if (udpRelay.warning) warnings.push(udpRelay.warning);
  p = udpRelay.profile;

  // No proxy on the profile: this computer's own public address as the WebRTC IP, sent by real STUN on an engine
  // with --webrtc-direct-stun (r54+), as the SDK does for a launch without a proxy (electron/directstun.ts). For
  // this launch only; the saved profile is not changed. A failed lookup launches as before, and says so.
  const direct = await applyDirectStun(p, () => engineSupportsSwitch(bin, DIRECT_STUN_SWITCH));
  if (direct.warning) warnings.push(direct.warning);
  p = direct.profile;

  // Acquire the concurrency lease BEFORE launching (so an over-limit / revoked license fails
  // fast and never spawns a browser the gate would just refuse) — but ONLY for a gated launch:
  // a resolved PRO build, or an explicit user-supplied binary paired with a license key.
  const wantLease = !!licenseKey && (tier === "pro" || tier === "explicit");
  let lease: LeaseSession | null = null;
  if (wantLease) {
    try {
      lease = await acquireLease({ licenseKey, licenseApiBase: s.licenseApiBase });
    } catch (e) {
      // The code (CONCURRENCY_LIMIT_EXCEEDED, LICENSE_REVOKED…) is what lets the UI say what to do
      // about it, rather than showing the sentence and leaving the reader to guess.
      return { ok: false, error: String((e as Error)?.message || e), code: (e as { code?: string })?.code };
    }
    rememberPlan(lease);
  }

  const userDataDir = p.userDataDir || path.join(PROFILES_DIR, p.id, "userdata");
  let relay: Relay | null = null;
  let probe: ProbeServer | undefined;
  try {
    fs.mkdirSync(userDataDir, { recursive: true });
    // Address-bar suggestions on in a profile that never started, as Chrome has it (electron/suggestpref.ts).
    // First, because it only acts while the profile has no Preferences file.
    seedSearchSuggestPref(userDataDir);
    // Autofill on where the profile has no setting yet, as Chrome has it (electron/autofillpref.ts).
    seedAutofillPrefs(userDataDir);
    // Chrome's revocation list (electron/crlset.ts): seeded into the profile, then the first tab is held on
    // about:blank until it is live, so the start page is never fetched while revoked certificates still pass.
    // Best-effort, like Widevine: a launch without it is told why, never refused.
    if (crlsetEnabled(s)) {
      const blocked = crlsetArgsWarning(p.extraArgs);
      if (blocked) warnings.push(blocked);
      else {
        try {
          seedCrlset(userDataDir, await resolveCrlset());
          probe = await ProbeServer.start();
        } catch (e) {
          warnings.push(
            `Could not install Chrome's certificate revocation list (${String((e as Error)?.message || e)}). Launching without it — certificates Chrome has revoked are still accepted.`,
          );
        }
      }
    }
    // Imported cookies (electron/cookiejar.ts) go in over the same DevTools pipe, before the first page loads,
    // so a launch that has some holds its first tab too.
    const cookies = readPending(p.id);
    const hold = !!probe || cookies.length > 0 || !!team?.watch;
    const startUrl = startUrlArg(p.startUrl);
    const args = hold ? [...buildArgs({ ...p, startUrl: undefined }, userDataDir, major), PIPE_SWITCH, HOLD_URL] : buildArgs(p, userDataDir, major);
    const automation = !!(opts.automation || s.automation);
    if (automation) {
      clearActivePort(userDataDir);
      args.push(...debugPortArgs(p.extraArgs));
    }
    // Widevine: seed the CDM into this profile before the browser reads it. Downloaded once into a
    // shared cache and copied in, so only the first opt-in launch pays for it. A failure here is
    // non-fatal — DRM and the brand row stay as they were, and the user is told why.
    if (wv.seed) {
      try {
        await seedWidevine(userDataDir);
        args.push(...widevineArgs(args));
      } catch (e) {
        warnings.push(
          `Widevine is enabled but the CDM could not be installed (${String((e as Error)?.message || e)}). Launching without it — DRM playback will fail.`,
        );
      }
    } else {
      // Off, or Auto held back: a CDM seeded by an earlier launch must go, or the engine loads it again.
      unseedWidevine(userDataDir);
    }
    // Proxy: an authenticated http/https proxy is reached via a local relay that injects the
    // credentials (Chromium ignores inline user:pass@), so the browser only ever sees 127.0.0.1.
    // An authenticated SOCKS5 proxy goes straight to the engine, which does RFC 1929 itself via
    // --socks5-credentials. Credential-less proxies need neither.
    if (proxy && needsRelay(proxy)) {
      relay = await startRelay(proxy);
      relays.set(p.id, relay);
      args.push(...proxyArgs(proxy, { relayUrl: relay.url, transparentProxy: p.transparentProxy }));
    } else {
      // Relay UDP: a proxy given by host name goes to the browser as the IP address the engine relays through.
      const relayed = await relayProxyByIp(proxy, p.socks5Udp);
      if (relayed.warning) warnings.push(relayed.warning);
      args.push(...proxyArgs(relayed.proxy, { socks5Udp: p.socks5Udp, transparentProxy: p.transparentProxy }));
    }
    // PRO r54+: with Relay UDP on a socks5 proxy, HTTP/3 goes through the relay too, so QUIC stays on.
    const quicRelay = !!proxy && !!p.socks5Udp && proxy.scheme.startsWith("socks5") && engineSupportsSwitch(bin, QUIC_RELAY_SWITCH);
    args.push(...proxyEgressArgs(!!proxy, p.extraArgs, quicRelay));
    // Real STUN without a proxy: only next to the address looked up above, and never next to a proxy switch.
    args.push(...directStunArgs(args, direct.ownIp));
    // Linux without a graphics card: WebGL and WebGPU in software, where there was none (electron/softgl.ts).
    // In front: the start page stays last.
    args.unshift(...(await softwareGlArgsHere(args, (name) => engineSupportsSwitch(bin, name))));
    // One --enable-features and one --disable-features: Chromium keeps only the last of each.
    let argv = mergeFeatureFlags(args);
    // r57 noise style: dropped on an older engine, which already behaves the way they would ask for.
    // r60 noise per profile: dropped on an older engine too, but said, since it would stay per site.
    const noiseGate = gateNoiseSwitches(argv, (name) => engineSupportsSwitch(bin, name));
    argv = noiseGate.argv;
    warnings.push(...noiseGate.warnings);
    // Extensions (electron/extensions.ts): the profile's, from the copies kept on this computer, in one
    // --load-extension. One that is missing or cannot be updated is said, never a refused launch.
    if (p.extensions?.length) {
      const ext = await extensionsForLaunch(ROOT, p.extensions);
      warnings.push(...ext.warnings);
      argv = withExtensionArgs(argv, ext.dirs);
    }
    // Linux: the browser's own font bundle (FONTCONFIG_FILE) and the UI locale from --lang (LANGUAGE),
    // as the SDK sets them. Without the first, a Linux launch rendered with the host's fonts.
    const linuxEnv = { ...linuxFontEnv(bin, (m) => warnings.push(m)), ...linuxLocaleEnv(argv) };
    if (Object.keys(linuxEnv).length) env = { ...(env ?? process.env), ...linuxEnv };
    // Inject the leased run-token so the PRO engine gate admits the launch, preserving any
    // shader-dialect variable already folded in above. The token is also mirrored into a file this
    // launch owns: a supporting engine re-reads it and stops a running FREE browser once the token
    // stops advancing (revoked / checked in / over the limit), and refuses a free launch without it.
    let releaseTokenFile: (() => void) | undefined;
    let personaArgs: string[] | null = null;
    let launchMachine: string | null = null; // what this launch shows (electron/lookalike.ts), kept on the profile
    let lookalikeSeed: string | undefined; // the seed a first start got instead of a twin's
    if (lease) {
      const bound = lease.bindLaunch();
      releaseTokenFile = bound.release;
      env = withRunToken(lease.token, env ?? process.env, bound.path);
      // r51+ engines need the signed persona token (persona.ts); older engines come back unchanged. The host-facts
      // probe gets this launch's env, token FILE included: the engine refuses a FREE token without the file, so a
      // probe given only CLEARCOTE_RUN_TOKEN died and every free launch failed before its persona was fetched (0.27.0).
      personaArgs = argv; // before the persona step moves a captured profile off them: what a heal keys on
      // A profile made with the cap (hostThreadsCap) never shows more CPU threads than this computer has. A captured
      // device keeps its own count: it is that device's, picked by the user.
      const maxThreads = p.hostThreadsCap && !p.fingerprintProfile ? threadsCap(hostHardware().hardwareConcurrency) : undefined;
      let personaLaunch = await preparePersonaLaunch(bin, argv, lease, { env, maxThreads });
      // Not the same computer as another profile here (electron/lookalike.ts). The machine is known only now. A new
      // profile that has never been started gets another seed instead of a twin's machine; any other profile is only
      // told. Not on the retry of a refused launch, and not for a team's profile: its seed is the team's.
      let machine = machineKey(personaLaunch.token, personaLaunch.args);
      if (machine && !healed) {
        const others = listProfiles();
        let twin = findLookalike(machine, p.id, others);
        if (twin) {
          const first = twin;
          const saved = others.find((o) => o.id === p.id);
          let seed: string | undefined;
          if (!team && saved && mayReseed(saved, hasBrowserData(userDataDir))) {
            for (let i = 0; twin && i < MAX_RESEEDS; i++) {
              seed = freshSeed();
              argv = withSeed(argv, seed);
              personaLaunch = await preparePersonaLaunch(bin, argv, lease, { env, maxThreads });
              machine = machineKey(personaLaunch.token, personaLaunch.args);
              twin = findLookalike(machine, p.id, others);
            }
            personaArgs = argv;
          }
          if (seed) {
            lookalikeSeed = seed;
            console.log(`[lookalike] ${p.id}: new seed before the first start (same computer as ${first.id})`);
          }
          if (seed && !twin) warnings.push(lookalikeNote(first.name || first.id, true));
          else if (twin && (seed || saved?.avoidLookalike)) warnings.push(lookalikeNote(twin.name || twin.id, false));
        }
      }
      launchMachine = machine;
      if (personaLaunch.gpuWarning) warnings.push(personaLaunch.gpuWarning);
      if (personaLaunch.cappedThreads) console.log(`[persona] CPU threads ${personaLaunch.cappedThreads.from} -> ${personaLaunch.cappedThreads.to}: not more than this computer has`);
      argv = personaLaunch.args;
      env = personaLaunch.env(env);
    }
    // spawnBrowser survives the Windows first-launch SxS/AV race ("spawn UNKNOWN") on a
    // freshly-extracted chrome.exe: warm + back off + retry, then recover from a fresh copy.
    //
    // stdio: nothing read from stdout, and stderr drained into a small tail. Both used to be
    // unread pipes (Node's default): a browser that logged enough filled the pipe and FROZE on its
    // next write. The tail is also how an exit is explained — the licence watchdog exits with
    // code 0, like a normal close, and only its stderr line tells them apart.
    //
    // fds 3 and 4 are the DevTools pipe of a launch that holds its first tab (revocation list, imported cookies).
    const child = await spawnBrowser(bin, argv, {
      detached: false,
      env,
      stdio: hold ? ["ignore", "ignore", "pipe", "pipe", "pipe"] : ["ignore", "ignore", "pipe"],
    });
    const tail = new Tail();
    child.stderr?.on("data", (d: Buffer) => tail.push(d));
    const startedAt = Date.now();
    running.set(p.id, child);
    runningBins.set(p.id, bin);
    markLaunched(p.id); // lastLaunchedAt only, on the profile as saved now — see profiles.ts
    if (launchMachine || lookalikeSeed) recordMachine(p.id, launchMachine, lookalikeSeed);
    if (lease) leases.set(p.id, lease);
    let heal: Promise<LaunchResult> | undefined; // set when this browser was refused for a stale host GPU vendor
    let deciding: Promise<void> | undefined; // set while its exit waits for the rest of stderr
    let cleaned = false;
    const cleanup = () => {
      if (cleaned) return;
      cleaned = true;
      running.delete(p.id);
      runningBins.delete(p.id);
      endpoints.delete(p.id);
      relays.get(p.id)?.stop();
      relays.delete(p.id);
      releaseTokenFile?.(); // remove this launch's run-token file
      void leases.get(p.id)?.stop(); // release the concurrency slot
      leases.delete(p.id);
    };
    child.on("exit", (code, signal) => {
      // Read before cleanup() drops the lease.
      const refusal = leases.get(p.id)?.refusal;
      const jar = jars.get(p.id);
      jar?.stop();
      jars.delete(p.id);
      team?.ended(jar?.last() ?? null);
      const asked = stopping.has(p.id) || quitting;
      cleanup();
      if (asked) return;
      const ranForMs = Date.now() - startedAt;
      const report = () => {
        const ev: ExitEvent = { id: p.id, code, signal, stderrTail: tail.text(), leaseRefusal: refusal, ranForMs };
        // CR-ZQJ4SX: the engine refused the persona as "generated for another host GPU vendor" -- the GPU this
        // machine renders on is not the one the persona was fetched for (a driver install, a Remote Desktop
        // session). Take the vendor the engine named, fetch a persona for it and launch once more; only if that
        // retry cannot start is this exit reported. A refusal of the retry itself is reported as it is.
        if (canHeal && healStaleHostVendor(bin, personaArgs!, ev.stderrTail)) {
          // The retry keeps the seed a first start got instead of a twin's (electron/lookalike.ts): it is the one saved.
          heal = retryLaunch(p.id, lease, () => launchOnce(lookalikeSeed ? { ...asGiven, fingerprint: lookalikeSeed } : asGiven, undefined, opts, true), ev);
          return;
        }
        browserEvents.emit("exited", ev);
      };
      // "exit" can come before the last of stderr has been read: where a heal is possible and the refusal is not in
      // the tail yet, wait (briefly) for stderr to end before deciding.
      const canHeal = !healed && !!personaArgs;
      if (canHeal && !staleHostVendor(tail.text()) && streamOpen(child.stderr)) {
        deciding = streamEnded(child.stderr!, 500).then(report);
      } else {
        report();
      }
    });
    child.on("error", cleanup);
    const cdp = hold ? new PipeCdp(child.stdio[3] as Writable, child.stdio[4] as Readable) : null;
    if (cdp && team?.watch) {
      try {
        if (team.cookies) {
          // In place of what is here, not on top of it: signed out there is signed out here.
          await cdp.send("Storage.clearCookies");
          const { refused } = await injectCookies(cdp, team.cookies as unknown as ImportedCookie[]);
          if (refused) warnings.push(`The browser refused ${refused} of the team's ${team.cookies.length} cookies for this profile.`);
        }
        team.ready();
        jars.set(p.id, watchCookies(cdp));
      } catch (e) {
        warnings.push(`The team's logins could not be put in (${String((e as Error)?.message || e)}). They will be tried again at the next launch.`);
      }
    } else team?.ready();
    if (cdp && cookies.length) {
      try {
        const { set, refused } = await injectCookies(cdp, cookies);
        clearPending(p.id);
        if (refused) {
          warnings.push(
            `${set} imported cookie${set === 1 ? "" : "s"} added; the browser refused ${refused} (malformed or not allowed for its site).`,
          );
        }
      } catch (e) {
        // Kept for the next launch: the browser closed before they were all in.
        warnings.push(`The imported cookies could not be added (${String((e as Error)?.message || e)}). They will be tried again at the next launch.`);
      }
    }
    if (cdp && !probe) {
      await releaseHeldTab(cdp, startUrl ? { url: startUrl } : { newTab: true }).catch(() => {});
    }
    if (cdp && probe) {
      try {
        // "left": the user navigated or closed the held tab during the wait — their choice, not a failure.
        const outcome = await holdUntilLive(cdp, probe, startUrl ? { url: startUrl } : { newTab: true });
        if (outcome === "timeout") {
          warnings.push(
            `Chrome's certificate revocation list was not confirmed active within ${WAIT_TIMEOUT_MS / 1000} s, so the start page opened without waiting for it. It still applies once the browser has finished starting.`,
          );
        }
      } catch (e) {
        // The browser closed during the wait, or it never opened the tab to hold. A browser that exited is not
        // a revocation-list problem: its exit card says why it stopped. Node reports the pipe closing BEFORE the
        // process exit (2-190 ms later, measured 2026-11-28), so `running` alone still said "running" here and
        // every early exit (a crash, a closed window, a hand-over to a window that had the folder) was reported
        // as this wait failing.
        if (!(await exitedWithin(child, EXIT_AFTER_PIPE_MS)) && running.get(p.id) === child) {
          warnings.push(`The wait for Chrome's certificate revocation list failed (${String((e as Error)?.message || e)}).`);
        }
      } finally {
        probe.close();
      }
    }
    let endpoint: string | undefined;
    if (automation) {
      const port = await waitForActivePort(userDataDir, { alive: () => running.get(p.id) === child, timeoutMs: opts.portWaitMs });
      if (port) {
        endpoint = endpointFor(port);
        if (running.get(p.id) === child) endpoints.set(p.id, endpoint);
      } else if (running.get(p.id) === child) {
        warnings.push("The browser did not open its local automation port, so tasks cannot run in this window. Close it and launch it again.");
      }
    }
    // The browser was refused for a stale host GPU vendor while this launch was still waiting on it (the first-tab
    // hold, the automation port): what the caller needs is the retry's browser, its pid and endpoint.
    await deciding;
    if (heal) return await heal;
    return {
      ok: true,
      pid: child.pid,
      ...(endpoint ? { cdp: endpoint } : {}),
      pro: !!lease,
      warnings: warnings.length ? warnings : undefined,
      ...(session.udp ? { udp: session.udp.udp, udpDetail: session.udp.detail } : {}),
    };
  } catch (e) {
    probe?.close();
    relay?.stop();
    relays.delete(p.id);
    void lease?.stop(); // don't hold a slot for a launch that failed
    return { ok: false, error: String(e) };
  }
}

/** Profiles running the Firefox-based browser: they are closed in another way (electron/firefox.ts). */
const firefoxRunning = new Set<string>();

/** Launch the Firefox-based browser (Pro, Windows). Everything that differs from Chrome is in electron/firefox.ts. */
async function startFirefox(
  p: Profile,
  dataDir: string,
  onDownload: ((ev: DownloadProgress) => void) | undefined,
  opts: LaunchOptions,
  team?: TeamRun,
): Promise<LaunchResult> {
  if (process.platform !== "win32") return { ok: false, error: "Firefox profiles run on Windows only for now." };
  if (opts.automation) return { ok: false, error: "Tasks run in Chromium profiles only. This profile uses Firefox." };
  const s = readSettings();
  const licenseKey = resolveLicenseKey(s.licenseKey);
  if (!licenseKey) return { ok: false, error: "Firefox is part of Clearcote Pro. Add your Pro licence key in Settings.", code: "FIREFOX_NEEDS_PRO" };
  const proxy = parseProxy(p.proxy);
  const unusable = firefox.firefoxProxyProblem(proxy);
  if (unusable) return { ok: false, error: unusable };
  if (!firefox.hasFirefoxProfile(dataDir) && firefox.hasChromeProfile(dataDir)) {
    return { ok: false, error: "This profile already has Chromium data, which Firefox cannot use. Make a new profile for Firefox." };
  }
  const warnings = [...(team?.warnings ?? []), ...firefox.firefoxIgnores(p, readPending(p.id).length, !!s.automation)];
  if (team?.watch) warnings.push("The team's logins are not shared in Firefox profiles yet: this one keeps its own on each computer.");

  let lease: LeaseSession | null = null;
  let relay: Relay | null = null;
  try {
    const bin = await firefox.firefoxBinary(licenseKey, s.licenseApiBase, (pct, seenMB, totalMB) =>
      onDownload?.({ id: p.id, version: "Firefox", pct, seenMB, totalMB }));
    const version = firefox.firefoxVersion(bin);

    // Clock, language and place follow the proxy's exit. Behind a proxy an unknown exit stops the launch: this
    // computer's own clock next to another country's address is the first thing a site compares.
    let { timezone, acceptLanguage, location } = p;
    if (proxy && (!timezone || !acceptLanguage || !location)) {
      const geo = await geoCheck(p);
      if (!geo.ok && !timezone) return { ok: false, error: `The proxy's location could not be looked up (${geo.error}). Check the proxy, or set a timezone on the profile.` };
      if (geo.ok) {
        timezone ||= geo.timezone;
        acceptLanguage ||= geo.acceptLanguage;
        if (!location && geo.lat != null && geo.lon != null) location = `${geo.lat},${geo.lon}`;
        recordGeo(p.id, geo, p.proxy);
      }
    }
    const lang = firefox.splitLanguage(acceptLanguage);

    const kept = firefox.readMarker(dataDir);
    const seed = firefox.seedText(p.fingerprint);
    const same = kept?.seed === seed ? kept : null; // another seed on the profile is another computer, as in Chromium
    const vendor = same?.gpu ?? (await hostGpuCached()).vendor;
    const gpu = vendor === "unknown" ? "none" : vendor;

    lease = await acquireLease({ licenseKey, licenseApiBase: s.licenseApiBase });
    if (!lease) return { ok: false, error: "No licence seat for this launch." };
    rememberPlan(lease);
    const persona = await firefox.fetchFirefoxPersona({
      token: lease.token, seed, version, gpu, lang: `${lang.language}-${lang.region}`, ...(same ? { pool: same.pool } : {}),
    });

    fs.mkdirSync(dataDir, { recursive: true });
    if (!same) firefox.writeMarker(dataDir, { v: 1, seed, pool: persona.pool, gpu });
    if (proxy && needsRelay(proxy)) relay = await startRelay(proxy);
    const at = relay ? new URL(relay.url) : null;
    fs.writeFileSync(path.join(dataDir, "user.js"), firefox.userJs(firefox.launchPrefs({
      persona: persona.prefs,
      proxy,
      place: firefox.splitLocation(location),
      ...(at ? { relay: { host: at.hostname, port: Number(at.port) } } : {}),
    })));
    const env = firefox.firefoxEnv({
      ...persona.config,
      "locale:language": lang.language,
      "locale:region": lang.region,
      ...(lang.all ? { "locale:all": lang.all } : {}),
      ...(timezone ? { timezone } : {}),
      showcursor: false, // the browser draws a red marker at the mouse unless told not to
    });

    const child = await spawnBrowser(bin, firefox.firefoxArgs(dataDir, startUrlArg(p.startUrl) ?? undefined), {
      detached: false, env, stdio: ["ignore", "ignore", "pipe"],
    });
    const tail = new Tail();
    child.stderr?.on("data", (d: Buffer) => tail.push(d));
    const startedAt = Date.now();
    running.set(p.id, child);
    firefoxRunning.add(p.id);
    runningBins.set(p.id, bin);
    leases.set(p.id, lease);
    if (relay) relays.set(p.id, relay);
    markLaunched(p.id);
    let cleaned = false;
    const cleanup = () => {
      if (cleaned) return;
      cleaned = true;
      running.delete(p.id);
      firefoxRunning.delete(p.id);
      runningBins.delete(p.id);
      relays.get(p.id)?.stop();
      relays.delete(p.id);
      void leases.get(p.id)?.stop();
      leases.delete(p.id);
      team?.ended(null);
    };
    child.on("exit", (code, signal) => {
      const leaseRefusal = leases.get(p.id)?.refusal;
      const asked = stopping.has(p.id) || quitting;
      cleanup();
      if (!asked) browserEvents.emit("exited", { id: p.id, code, signal, stderrTail: tail.text(), leaseRefusal, ranForMs: Date.now() - startedAt });
    });
    child.on("error", cleanup);
    team?.ready();
    return { ok: true, pid: child.pid, pro: true, warnings: warnings.length ? warnings : undefined };
  } catch (e) {
    relay?.stop();
    relays.delete(p.id);
    void lease?.stop();
    return { ok: false, error: String((e as Error)?.message || e), code: (e as { code?: string })?.code };
  }
}

/**
 * Close a profile's browser the way its own window would, force it only if it will not go, and
 * resolve once the process has exited AND its licence slot has been checked back in — so a caller
 * can launch another profile straight after on a one-browser plan.
 */
export async function stop(id: string, opts: { timeoutMs?: number } = {}): Promise<StopOutcome> {
  // A browser being launched once more for a stale host GPU vendor: stop the retry's browser once it is there.
  await healing.get(id);
  const c = running.get(id);
  const lease = leases.get(id);
  if (!c) {
    await lease?.stop();
    return "gone";
  }
  stopping.add(id);
  try {
    // The last look at its cookies; a browser that hangs is not waited for.
    await Promise.race([jars.get(id)?.read(), new Promise((r) => setTimeout(r, 1500).unref())]);
    const outcome = firefoxRunning.has(id)
      ? await stopGracefully(c, { timeoutMs: opts.timeoutMs, requestClose: firefox.closeFirefox, forceClose: firefox.killFirefox })
      : await stopGracefully(c, { timeoutMs: opts.timeoutMs });
    await lease?.stop(); // the exit handler started the check-in; this waits for it
    return outcome;
  } finally {
    stopping.delete(id);
  }
}

/** Stop every running browser (quitting the app). */
export async function stopAll(opts: { timeoutMs?: number } = {}): Promise<void> {
  await Promise.all(listRunning().map((id) => stop(id, opts)));
}

/** The local DevTools endpoint of a running profile, when it was launched with automation. */
export function cdpEndpoint(id: string): string | undefined {
  return running.has(id) ? endpoints.get(id) : undefined;
}

/** Running browsers, and those being launched once more for a stale host GPU vendor (still "running" to the app). */
export function listRunning(): string[] {
  return [...new Set([...running.keys(), ...healing.keys()])];
}

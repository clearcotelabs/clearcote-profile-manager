// The Firefox-based Clearcote for a profile (Pro, Windows). Everything Chrome's launch does with switches is done here
// with settings the browser reads at start: the fingerprint comes from Clearcote's service as JSON in the environment,
// the proxy and the position as preferences in the profile's user.js. The launch itself is in launcher.ts.
//
// The fingerprint is never made up here. Without an answer from the service the browser is not started.

import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { Profile } from "./types";
import { LANG_BY_CC } from "./geo";
import { apiBase, licenseUserAgent } from "./license";
import { personaHosts, PersonaServiceError } from "./persona";
import { ensureFromMeta, type ProProgress } from "./proBinary";
import { verifyProManifest, type ProManifestMeta } from "./proManifest";
import type { ParsedProxy } from "./proxyargs";

export const FIREFOX_PRODUCT = "clearcote-firefox";
export const FIREFOX_BINARY_ENV = "CLEARCOTE_FIREFOX_BINARY"; // a build on this computer, for development
/** In the data folder: which fingerprint its cookies belong to. The Python SDK reads and writes the same file. */
export const MARKER = "clearcote-firefox.json";
const CONFIG_ENV = "CLEARCOTE_CONFIG_";

export const isFirefox = (p: Pick<Profile, "browser">): boolean => p.browser === "firefox";

// ---- the browser ----

/** The installed Firefox build, downloaded and checked first when needed. Its signature is checked on every launch. */
export async function firefoxBinary(key: string, licenseApiBase?: string, onProgress?: ProProgress): Promise<string> {
  const own = process.env[FIREFOX_BINARY_ENV];
  if (own) {
    if (!fs.existsSync(own)) throw new Error(`There is no Firefox build at ${own}.`);
    return own;
  }
  const res = await fetch(`${apiBase(licenseApiBase)}/api/v1/download/firefox?platform=windows`, {
    headers: { authorization: `Bearer ${key}`, "user-agent": licenseUserAgent() },
  });
  const meta = (await res.json().catch(() => ({}))) as ProManifestMeta & { url?: string; asset?: string; error?: string };
  if (!res.ok) throw new Error(meta.error || `The Firefox build lookup failed (HTTP ${res.status}).`);
  const signed = verifyProManifest(meta, "windows", null, null, FIREFOX_PRODUCT);
  if (!meta.url) throw new Error("The download answer names no file.");
  return ensureFromMeta(
    {
      tag: `firefox-${signed.version}-${signed.revision}`,
      asset: path.basename(String(meta.asset || "clearcote-firefox.zip")),
      binary: String(meta.binary),
      url: meta.url,
      sha256: String(meta.sha256),
      size: Number(meta.size),
      inner: signed.binaries,
    },
    onProgress,
  );
}

/** "162.0" of the build at `exe`, from the application.ini next to it. */
export function firefoxVersion(exe: string): string {
  const ini = path.join(path.dirname(exe), "application.ini");
  const v = fs.existsSync(ini) ? /^Version=(\d+\.\d+)/m.exec(fs.readFileSync(ini, "utf8"))?.[1] : undefined;
  if (!v) throw new Error(`${exe} is not a Clearcote Firefox build.`);
  return v;
}

// ---- the saved fingerprint ----

export interface Marker {
  v: 1;
  seed: string;
  pool: string;
  gpu: string;
}

/** The text the service gets for a seed: as it is when it can be, else a hash of it (as the SDK does). */
export const seedText = (s: string): string =>
  /^[\x21-\x7e]{1,128}$/.test(s) ? s : createHash("sha256").update(s, "utf8").digest("hex");

/** True when a Chrome-based browser has used this folder. */
export const hasChromeProfile = (dir: string): boolean =>
  fs.existsSync(path.join(dir, "Local State")) || fs.existsSync(path.join(dir, "Default"));

export const hasFirefoxProfile = (dir: string): boolean => fs.existsSync(path.join(dir, MARKER));

/** What the folder remembers; null when new. Throws when the file is damaged: a new fingerprint on old cookies is
 *  what a profile is there to prevent. */
export function readMarker(dir: string): Marker | null {
  let raw: string;
  try {
    raw = fs.readFileSync(path.join(dir, MARKER), "utf8");
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw e;
  }
  try {
    const m = JSON.parse(raw) as Marker;
    if (typeof m.seed === "string" && m.seed && typeof m.pool === "string") return { ...m, gpu: String(m.gpu || "none") };
  } catch {
    /* said below */
  }
  throw new Error(`${path.join(dir, MARKER)} is damaged, so this profile's fingerprint is not known. Put the file back, or make a new profile.`);
}

export function writeMarker(dir: string, m: Marker): void {
  const file = path.join(dir, MARKER);
  fs.writeFileSync(`${file}.new`, JSON.stringify(m));
  fs.renameSync(`${file}.new`, file);
}

// ---- language, place, proxy ----

/** The first tag decides the browser's own language, and it needs a region: "de" is de-DE. */
export function splitLanguage(accept?: string): { language: string; region: string; all?: string } {
  const tags = (accept || "en-US").split(",").map((t) => t.split(";")[0].trim()).filter(Boolean);
  const m = /^([A-Za-z]{2,3})(?:-([A-Za-z]{2}))?$/.exec(tags[0] ?? "");
  if (!m) throw new Error(`The language "${accept}" cannot be used with Firefox. Write it like de-DE.`);
  const language = m[1].toLowerCase();
  const known = ["en-US", ...Object.values(LANG_BY_CC)].map((l) => l.split(",")[0]).find((l) => l.startsWith(`${language}-`));
  const region = m[2]?.toUpperCase() ?? known?.split("-")[1];
  if (!region) {
    throw new Error(`The language "${accept}" needs a region with Firefox, like de-DE.`);
  }
  return { language, region, ...(tags.length > 1 ? { all: tags.join(", ") } : {}) };
}

export function splitLocation(s?: string): { lat: number; lng: number } | undefined {
  const [lat, lng] = (s ?? "").split(",").map((x) => (x.trim() ? Number(x) : NaN));
  return Math.abs(lat) <= 90 && Math.abs(lng) <= 180 ? { lat, lng } : undefined;
}

/** Why Firefox cannot use this proxy, or null. */
export function firefoxProxyProblem(p: ParsedProxy | null): string | null {
  if (!p) return null;
  if (p.scheme.startsWith("socks")) {
    return p.username ? "Firefox cannot log in to a SOCKS proxy. Use your provider's HTTP proxy address for this profile." : null;
  }
  return p.scheme === "http" ? null : `Firefox profiles do not support ${p.scheme}:// proxies. Use your provider's HTTP proxy address.`;
}

type Pref = string | number | boolean;

/**
 * The preferences of one launch. Each is written every time, also when it is the default: the browser keeps what an
 * earlier launch set, so a proxy that was taken off the profile would otherwise stay.
 */
export function launchPrefs(o: {
  persona: Record<string, Pref>;
  proxy: ParsedProxy | null;
  /** The local relay that logs in to the proxy. */
  relay?: { host: string; port: number };
  place?: { lat: number; lng: number };
}): Record<string, Pref> {
  const { proxy, place } = o;
  const socks = !!proxy?.scheme.startsWith("socks");
  const via = o.relay ?? (proxy ? { host: proxy.host, port: Number(proxy.port) } : undefined);
  return {
    ...o.persona,
    "network.proxy.type": proxy ? 1 : 5, // 5: this computer's own setting, as the Chrome build has it
    "network.proxy.http": via && !socks ? via.host : "",
    "network.proxy.http_port": via && !socks ? via.port : 0,
    "network.proxy.ssl": via && !socks ? via.host : "",
    "network.proxy.ssl_port": via && !socks ? via.port : 0,
    "network.proxy.socks": via && socks ? via.host : "",
    "network.proxy.socks_port": via && socks ? via.port : 0,
    "network.proxy.socks_version": proxy?.scheme.startsWith("socks4") ? 4 : 5,
    "network.proxy.socks_remote_dns": true,
    // Never the computer's own line when the proxy does not answer.
    "network.proxy.failover_direct": false,
    // Not "proxy_only_if_behind_proxy": that looks at the page's own address, and an empty frame a site makes has none,
    // so WebRTC in it told the site this computer's real address (found with a real launch, 2027-01-02).
    "media.peerconnection.ice.proxy_only": !!proxy,
    // A site that is allowed to ask gets the place the profile says, never this computer's: Windows' location service
    // stays off behind a proxy. Without a known place there, sites cannot ask at all.
    "geo.provider.ms-windows-location": !proxy && !place,
    "geo.provider.network.url": place
      ? `data:application/json,${encodeURIComponent(JSON.stringify({ location: place, accuracy: 5000 }))}`
      : "",
    "geo.enabled": !proxy || !!place,
    "browser.shell.checkDefaultBrowser": false,
  };
}

export const userJs = (prefs: Record<string, Pref>): string =>
  "// Written by the Clearcote Profile Manager at every launch.\n" +
  Object.entries(prefs).map(([k, v]) => `user_pref(${JSON.stringify(k)}, ${JSON.stringify(v)});\n`).join("");

// ---- the fingerprint ----

export interface FirefoxPersona {
  config: Record<string, unknown>;
  prefs: Record<string, Pref>;
  pool: string;
}

export async function fetchFirefoxPersona(
  ask: { token: string; seed: string; version: string; lang: string; gpu: string; pool?: string },
  hosts: string[] = personaHosts(),
  timeoutMs = 20000,
): Promise<FirefoxPersona> {
  const failures: string[] = [];
  for (const base of hosts) {
    let status = 0;
    let a: Partial<FirefoxPersona> & { error?: unknown } = {};
    try {
      const res = await fetch(`${base}/v1/firefox/persona`, {
        method: "POST",
        body: JSON.stringify({ ...ask, os: "windows" }),
        signal: AbortSignal.timeout(timeoutMs),
        headers: { "content-type": "application/json", "user-agent": licenseUserAgent() },
      });
      status = res.status;
      a = (await res.json()) as typeof a;
    } catch (e) {
      failures.push(`${base}: ${status ? `HTTP ${status}` : (e as Error).message}`);
      continue;
    }
    const ua = String(a.config?.["navigator.userAgent"] ?? "");
    if (status === 200 && ua.includes(`Firefox/${ask.version.split(".")[0]}.`) && a.prefs && typeof a.pool === "string") {
      return a as FirefoxPersona;
    }
    if (status >= 400 && status < 500 && a.error) throw new PersonaServiceError(`the fingerprint service refused this launch: ${String(a.error)}`);
    failures.push(`${base}: ${status === 200 ? "an unusable answer" : `HTTP ${status}`}`);
  }
  throw new PersonaServiceError(`no fingerprint service answered (${failures.join("; ")}). Firefox is not started without a fingerprint.`);
}

/** The environment of the browser: the settings as JSON in numbered pieces (Windows limits one variable), no secrets. */
export function firefoxEnv(config: Record<string, unknown>, base: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const env = {} as NodeJS.ProcessEnv;
  for (const [k, v] of Object.entries(base)) if (!/^(CLEARCOTE_|ELECTRON_|MOZ_)/i.test(k)) env[k] = v;
  // ASCII only, so a piece never ends inside a character.
  const text = JSON.stringify(config).replace(/[\u0080-\uffff]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`);
  for (let i = 0; i * 2047 < text.length; i++) env[`${CONFIG_ENV}${i + 1}`] = text.slice(i * 2047, (i + 1) * 2047);
  return env;
}

/** -wait-for-browser: the program that is started hands over to a second one and would exit; with it, it stays as long
 *  as the browser does, so the app sees the real end. */
export function firefoxArgs(dataDir: string, startUrl?: string): string[] {
  return ["-profile", dataDir, "-no-remote", "-wait-for-browser", ...(startUrl ? ["-url", startUrl] : [])];
}

/** Settings of the profile that the Firefox build does not have, in words for the launch message. */
export function firefoxIgnores(p: Profile, cookies: number, automation: boolean): string[] {
  const no: string[] = [];
  if (p.extensions?.length) no.push("extensions");
  if (p.extraArgs?.length) no.push("extra flags");
  if (p.fingerprintProfile) no.push("the captured fingerprint");
  if (p.platform && p.platform !== "windows") no.push("another operating system than Windows");
  if (p.screenWidth || p.screenHeight || p.hardwareConcurrency || p.deviceMemory || p.gpuRenderer || p.gpuVendor || p.realComputer) {
    no.push("your own screen, processor or graphics values");
  }
  if (p.webrtcIp && !p.proxy) no.push("the WebRTC address");
  if (cookies) no.push("imported cookies (they are kept)");
  if (automation) no.push("automation");
  return no.length ? [`Not available in Firefox profiles yet, so left out: ${no.join(", ")}.`] : [];
}

// ---- closing ----

const run = (cmd: string, args: string[]) =>
  new Promise<string>((resolve) => {
    let out = "";
    const c = spawn(cmd, args, { windowsHide: true, stdio: ["ignore", "pipe", "ignore"] });
    c.stdout.on("data", (d) => (out += d));
    c.on("error", () => resolve(""));
    c.on("exit", () => resolve(out));
  });

/** Ask the browser behind the started program to close, as its ✕ does. The started program itself has no window. */
export async function closeFirefox(pid: number): Promise<void> {
  const out = await run("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", `(Get-CimInstance Win32_Process -Filter 'ParentProcessId=${pid}').ProcessId`]);
  for (const id of out.match(/\d+/g) ?? []) await run("taskkill", ["/PID", id]);
}

/** End it with everything it started. */
export const killFirefox = (pid: number): Promise<string> => run("taskkill", ["/PID", String(pid), "/T", "/F"]);

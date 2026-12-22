// The single source of truth for mapping a saved profile to Clearcote Chromium switches.
//
// This module is a direct port of the clearcote Node SDK's `fingerprintArgs`
// (sdk/node/src/fingerprint.ts). The profile manager does NOT depend on the SDK — it spawns
// chrome.exe itself — so this file is where SDK parity is maintained by hand. When the SDK gains
// a switch, it is added here and nowhere else.
//
// Two callers consume it:
//   - electron/launcher.ts  — the real launch (encodes the captured profile, keeps secrets)
//   - src/types/profile.ts  — the renderer's read-only command-line PREVIEW (redacts secrets)
// They used to be two hand-maintained copies that silently drifted; the preview was the only one
// under test while the launcher was the one that actually launched. Keeping one builder with an
// options seam is what makes the launch path testable.
//
// Deliberately PURE: no `node:` imports, no fs, no process. That is what lets the Electron main
// process (CommonJS, rootDir electron/) and the Next renderer bundle both import it. Anything
// needing the filesystem (reading + gzipping a captured profile) is injected via `encodeProfile`.

import { hostFontsJson, showsHostFonts } from "./hostfonts";

// ---------------------------------------------------------------------------
// sha256 (FIPS 180-4), pure TS.
//
// Needed for the lightStealth seed->row mapping, which must produce the SAME row as the Node and
// Python SDKs for a given seed (they use a full sha256 digest as a big integer mod N). node:crypto
// is unavailable in the renderer, and SubtleCrypto is async, so a small synchronous implementation
// is the only way both callers can agree. tests/fpargs.test.ts pins it against node:crypto.
// ---------------------------------------------------------------------------

const K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

const rotr = (x: number, n: number) => (x >>> n) | (x << (32 - n));

/** sha256 of a string's UTF-8 bytes, as lowercase hex. */
export function sha256Hex(message: string): string {
  const bytes = new TextEncoder().encode(message);
  // Pad to a multiple of 64 bytes: 0x80, zeros, then the bit-length as a 64-bit big-endian int.
  const bitLen = bytes.length * 8;
  const padded = new Uint8Array((((bytes.length + 8) >> 6) + 1) << 6);
  padded.set(bytes);
  padded[bytes.length] = 0x80;
  const view = new DataView(padded.buffer);
  // Lengths here are far below 2^32 bits, so the high word is always 0.
  view.setUint32(padded.length - 4, bitLen >>> 0, false);
  view.setUint32(padded.length - 8, Math.floor(bitLen / 0x100000000), false);

  const h = new Uint32Array([
    0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
  ]);
  const w = new Uint32Array(64);

  for (let off = 0; off < padded.length; off += 64) {
    for (let i = 0; i < 16; i++) w[i] = view.getUint32(off + i * 4, false);
    for (let i = 16; i < 64; i++) {
      const s0 = rotr(w[i - 15], 7) ^ rotr(w[i - 15], 18) ^ (w[i - 15] >>> 3);
      const s1 = rotr(w[i - 2], 17) ^ rotr(w[i - 2], 19) ^ (w[i - 2] >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
    }
    let [a, b, c, d, e, f, g, hh] = h;
    for (let i = 0; i < 64; i++) {
      const S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
      const ch = (e & f) ^ (~e & g);
      const t1 = (hh + S1 + ch + K[i] + w[i]) >>> 0;
      const S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const t2 = (S0 + maj) >>> 0;
      hh = g; g = f; f = e;
      e = (d + t1) >>> 0;
      d = c; c = b; b = a;
      a = (t1 + t2) >>> 0;
    }
    h[0] = (h[0] + a) >>> 0; h[1] = (h[1] + b) >>> 0; h[2] = (h[2] + c) >>> 0; h[3] = (h[3] + d) >>> 0;
    h[4] = (h[4] + e) >>> 0; h[5] = (h[5] + f) >>> 0; h[6] = (h[6] + g) >>> 0; h[7] = (h[7] + hh) >>> 0;
  }
  let out = "";
  for (let i = 0; i < 8; i++) out += h[i].toString(16).padStart(8, "0");
  return out;
}

// ---------------------------------------------------------------------------
// lightStealth
// ---------------------------------------------------------------------------

// Coherent Windows-plausible desktop/laptop metadata bundles, indexed by a hash of the seed:
// [screen_w, screen_h, avail_w, avail_h, dpr, color_depth, device_memory_gb, hw_concurrency].
// lightStealth uses ONLY dpr/color_depth/device_memory/hw_concurrency from each row (screen stays
// real — a faked screen is a reliable block trigger). The screen columns are retained so an
// explicit opt-in screen spoof can reuse a coherent row. Mirrors the SDK table exactly.
const LIGHT_STEALTH_PROFILES: readonly (readonly [number, number, number, number, number, number, number, number])[] = [
  [1920, 1080, 1920, 1040, 1.0, 24, 8, 8],
  [1920, 1080, 1920, 1040, 1.0, 24, 16, 12],
  [1920, 1080, 1920, 1040, 1.0, 24, 16, 16],
  [2560, 1440, 2560, 1400, 1.0, 24, 16, 16],
  [2560, 1440, 2560, 1400, 1.5, 24, 16, 12],
  [1536, 864, 1536, 824, 1.25, 24, 8, 8],
  [1536, 864, 1536, 824, 1.25, 24, 16, 12],
  [1366, 768, 1366, 728, 1.0, 24, 8, 4],
  [1366, 768, 1366, 728, 1.0, 24, 4, 4],
  [1440, 900, 1440, 860, 1.0, 24, 8, 8],
  [1600, 900, 1600, 860, 1.0, 24, 8, 8],
  [1680, 1050, 1680, 1010, 1.0, 24, 8, 8],
  [1920, 1200, 1920, 1160, 1.0, 24, 16, 12],
  [3840, 2160, 3840, 2120, 1.0, 24, 32, 16],
];

export interface LightStealthValues {
  devicePixelRatio: number;
  colorDepth: number;
  deviceMemory: number;
  hardwareConcurrency: number;
  maxTouchPoints: number;
  brand: string;
}

/**
 * Deterministic, coherent metadata bundle for lightStealth, applied via the NATIVE override
 * switches only (never `--fingerprint`). Spoofs ONLY the axes that survive strict anti-bot checks.
 * Deliberately does NOT spoof screen/avail dimensions. The seed->row mapping matches both SDKs
 * (full sha256 digest as a big integer mod N).
 */
export function lightStealthValues(seed?: string | number): LightStealthValues {
  const key = seed === undefined || seed === null || String(seed) === "" ? "clearcote-light-stealth" : String(seed);
  const idx = Number(BigInt("0x" + sha256Hex(key)) % BigInt(LIGHT_STEALTH_PROFILES.length));
  const row = LIGHT_STEALTH_PROFILES[idx];
  return {
    devicePixelRatio: row[4],
    colorDepth: row[5],
    deviceMemory: row[6],
    hardwareConcurrency: row[7],
    maxTouchPoints: 0,
    brand: "chrome",
  };
}

// ---------------------------------------------------------------------------
// Accept-Language / locale / TLS helpers
// ---------------------------------------------------------------------------

/** Normalize an Accept-Language value for Chromium's `--accept-lang`: a plain comma-separated tag
 *  list with NO `;q=` weights or spaces. A `;` in the switch value trips a DCHECK and CRASHES the
 *  renderer, so this is a correctness guard, not cosmetics. */
export function cleanAcceptLanguage(v: string): string {
  return String(v)
    .split(",")
    .map((t) => t.split(";")[0].trim())
    .filter(Boolean)
    .join(",");
}

const LOCALE_TZ: Record<string, string> = {
  "en-US": "America/New_York", "en-CA": "America/Toronto", "en-GB": "Europe/London",
  "en-AU": "Australia/Sydney", "en-NZ": "Pacific/Auckland", "en-IE": "Europe/Dublin",
  "de-DE": "Europe/Berlin", "de-AT": "Europe/Vienna", "fr-FR": "Europe/Paris",
  "es-ES": "Europe/Madrid", "es-MX": "America/Mexico_City", "it-IT": "Europe/Rome",
  "nl-NL": "Europe/Amsterdam", "pt-BR": "America/Sao_Paulo", "pt-PT": "Europe/Lisbon",
  "pl-PL": "Europe/Warsaw", "sv-SE": "Europe/Stockholm", "ja-JP": "Asia/Tokyo",
  "ko-KR": "Asia/Seoul", "zh-CN": "Asia/Shanghai", "zh-TW": "Asia/Taipei",
  "ru-RU": "Europe/Moscow", "tr-TR": "Europe/Istanbul", "ar-SA": "Asia/Riyadh",
  "hi-IN": "Asia/Kolkata", "id-ID": "Asia/Jakarta",
  "cs-CZ": "Europe/Prague", "sk-SK": "Europe/Bratislava", "hu-HU": "Europe/Budapest", "ro-RO": "Europe/Bucharest",
  "bg-BG": "Europe/Sofia", "el-GR": "Europe/Athens", "et-EE": "Europe/Tallinn", "lv-LV": "Europe/Riga",
  "lt-LT": "Europe/Vilnius", "sl-SI": "Europe/Ljubljana",
};

/** A plausible IANA timezone for a primary Accept-Language tag, so the persona's timezone is
 *  coherent with its locale rather than leaking the host's (often UTC on servers/VMs). */
export function defaultTimezone(primaryLang: string): string | undefined {
  if (!primaryLang) return undefined;
  const tag = primaryLang.trim();
  if (LOCALE_TZ[tag]) return LOCALE_TZ[tag];
  const lang = tag.split("-")[0].toLowerCase();
  for (const [key, tz] of Object.entries(LOCALE_TZ)) {
    if (key.toLowerCase().startsWith(lang + "-")) return tz;
  }
  return "America/New_York";
}

/** This computer's IANA timezone as the running process sees it, or undefined when it is not a usable name. */
export function hostTimezone(): string | undefined {
  try {
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
    return typeof tz === "string" && /^[A-Za-z0-9_+-]+(\/[A-Za-z0-9_+-]+)*$/.test(tz) ? tz : undefined;
  } catch {
    return undefined;
  }
}

/** Resolve `tlsProfile` to the concrete `--fingerprint-tls-profile` value the ENGINE accepts, or
 *  null (no switch → native TLS). The engine ignores the "match-persona"/"auto" abstraction, so it
 *  must be turned into `chrome-<brandVersion major>` here — else the switch is a silent no-op. */
export function resolveTls(tlsProfile?: string | number, brandVersion?: string): string | null {
  const v = String(tlsProfile ?? "").trim().toLowerCase();
  if (v === "native" || v === "off") return null;
  if (/^chrome-\d+$/.test(v)) return v;
  if (/^\d+$/.test(v)) return `chrome-${v}`;
  // "" | "match-persona" | "auto" → follow the persona's claimed Chrome major
  const head = (brandVersion ?? "").trim().split(".")[0];
  return /^\d+$/.test(head) ? `chrome-${head}` : null;
}

// ---------------------------------------------------------------------------
// Captured-profile screen guard
// ---------------------------------------------------------------------------

/** Minimum captured-profile screen that can plausibly contain a real browser window.
 *  A window needs its viewport plus chrome (~110px of tab strip + toolbar) to fit inside
 *  `screen`, and `availHeight` is smaller still. Profiles captured on smaller displays produce
 *  geometry no real machine can (window taller than the screen it sits on), which is exactly the
 *  kind of internal contradiction coherence checks look for. */
/**
 * The start page as a command-line argument, or null. Chromium opens any non-switch argument as a
 * URL, so the value is only ever passed through as a parsed http(s) URL: "--disable-web-security"
 * or "file:///C:/…" in the field must never become a switch or a local-file open. A bare host
 * ("example.com") gets https:// added, which is what people mean when they type one.
 */
export function startUrlArg(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const v = raw.trim();
  if (!v || v.startsWith("-")) return null;
  const withScheme = /^[a-z][a-z0-9+.-]*:/i.test(v) ? v : `https://${v}`;
  try {
    const u = new URL(withScheme);
    if (u.protocol !== "http:" && u.protocol !== "https:") return null;
    if (!u.hostname) return null;
    return u.toString();
  } catch {
    return null;
  }
}

export const MIN_PROFILE_SCREEN_WIDTH = 1280;
export const MIN_PROFILE_SCREEN_HEIGHT = 890;

/** Returns a human-readable warning when a captured profile's screen is too small to hold a real
 *  window, or null when it is fine. Pure so both the import path and the UI can call it. */
export function screenGuardWarning(width?: number, height?: number): string | null {
  if (!width || !height) return null;
  if (width >= MIN_PROFILE_SCREEN_WIDTH && height >= MIN_PROFILE_SCREEN_HEIGHT) return null;
  return (
    `This profile was captured on a ${width}x${height} display, below the ${MIN_PROFILE_SCREEN_WIDTH}x${MIN_PROFILE_SCREEN_HEIGHT} ` +
    `needed to contain a normal browser window. The window would be larger than the screen it claims ` +
    `to be on — an impossible geometry that coherence checks flag. Prefer a larger capture, or set an ` +
    `explicit smaller window size.`
  );
}

/** The same guard applied to a curated-index screen label ("1920x1080"), so the library picker can
 *  warn before downloading a capture. Tolerant of a missing/odd label — unknown means no warning. */
export function screenWarningFromLabel(label?: string): string | null {
  const [w, h] = String(label ?? "").split("x").map((n) => Number(n) || 0);
  return screenGuardWarning(w, h);
}

// ---------------------------------------------------------------------------
// The builder
// ---------------------------------------------------------------------------

/** The fingerprint-relevant subset of a saved Profile. Structural, so both the electron-side
 *  `Profile` and the renderer-side `Profile` satisfy it without either importing the other. */
export interface FpInput {
  fingerprint: string;
  platform?: string;
  platformVersion?: string;
  brand?: string;
  brandVersion?: string;
  tlsProfile?: string;
  gpuVendor?: string;
  gpuRenderer?: string;
  hardwareConcurrency?: number;
  deviceMemory?: number;
  screenWidth?: number;
  screenHeight?: number;
  availWidth?: number;
  availHeight?: number;
  colorDepth?: number;
  devicePixelRatio?: number;
  noPersonaTouch?: boolean;
  hostFonts?: boolean;
  hostFontsFull?: boolean;
  maxTouchPoints?: number;
  lightStealth?: boolean;
  timezone?: string;
  acceptLanguage?: string;
  location?: string;
  webrtcIp?: string;
  webrtcMdns?: "on" | "off";
  disableGpuFingerprint?: boolean;
  /** "Use real GPU" ticked since 0.54: threads and memory from this computer (electron/hosthardware.ts). */
  realGpuHardware?: boolean;
  fingerprintNoise?: boolean;
  gpuStringSpoof?: boolean;
  canvasNoise?: boolean;
  webglNoise?: boolean;
  bluetooth?: "on" | "off";
  flatAreaNoise?: boolean;
  webglReadMargin?: boolean;
  noisePerProfile?: boolean;
  personaSchema?: number;
  storageQuota?: number;
  canvasBridgeUrl?: string;
  canvasBridgeAuth?: string;
  canvasBridgeMode?: "off" | "all" | "allow" | "deny";
  canvasBridgeAllow?: string[];
  canvasBridgeDeny?: string[];
  canvasBridgeFallback?: "block" | "local";
  fingerprintProfile?: string;
  portableProfile?: boolean;
  encryptionKey?: string;
  blockThirdPartyCookies?: boolean;
  extraArgs?: string[];
}

export interface FpArgsOptions {
  /** This computer's own IANA timezone ({@link hostTimezone}). The caller passes it only for a profile WITHOUT a
   *  proxy: its traffic leaves from this computer's connection, so an unset timezone must be this computer's.
   *  Deriving it from the language gave every proxy-less en-US profile America/New_York wherever it ran, which
   *  detectors read as a VPN ("timezone mismatch", CR-LYJSFW 2026-11-19). An explicit timezone still wins. */
  hostTimezone?: string;
  /** Host OS, used to default `--fingerprint-platform` so the persona is coherent with the binary
   *  actually running. The launcher passes the real one; callers that cannot know it get "windows". */
  hostPlatform?: "windows" | "linux" | "macos";
  /** The engine's Chromium major, when the caller knows it: the launcher from the catalog or the binary's own files,
   *  the preview from the editor's version sources (src/lib/engineBuild.ts engineMajor). Switches that follow a
   *  Chrome version, such as {@link chromeSeedEnableArgs}, are sent only when it is known. */
  engineMajor?: number;
  /** Turn `fingerprintProfile` (a filename or path) into the `--fingerprint-profile` VALUE.
   *  Return null to omit the switch. The launcher reads + gzip+base64-encodes the file; the
   *  renderer preview returns a short placeholder. Omitted entirely => no switch. */
  encodeProfile?: (ref: string) => string | null;
  /** Turn the font list of a new Windows profile (electron/hostfonts.ts) into the `--fingerprint-profile` VALUE, as
   *  encodeProfile does for a captured file. Omitted => no switch. */
  encodeHostFonts?: (json: string) => string;
  /** Redact secrets (canvas-bridge credentials, cookie encryption key) for display. */
  redactSecrets?: boolean;
  /** Best-effort Accept-Language recovered from the captured profile's navigator.languages, used
   *  when the profile itself sets none — so an imported identity keeps the donor's language order. */
  profileAcceptLanguage?: string;
  /** The captured profile's own thread count and memory (top-level hardware_concurrency / device_memory). Sent as
   *  switches when the launch has no seed (light stealth): the engine applies a persona's hardware values only with
   *  a --fingerprint seed, so without these the real machine's showed next to the device's GPU (measured 2026-10-31
   *  with r54; the SDK does the same, profileHardware in sdk/node/src/fingerprint.ts). */
  profileHardware?: { hardwareConcurrency?: number; deviceMemory?: number };
  /** This computer's CPU threads and memory (electron/hosthardware.ts), for a profile that shows its real graphics
   *  card. The preview gets them from the main process with the card; unknown leaves the persona's. */
  hostHardware?: { hardwareConcurrency?: number; deviceMemory?: number };
}

const unset = (v: unknown) => v === undefined || v === null || v === "";
const inExtra = (p: Pick<FpInput, "extraArgs">, flag: string) => (p.extraArgs ?? []).some((a) => a.startsWith(`--${flag}=`));

/** The threads and memory fields nobody set: not on the profile and not as a switch in Extra flags. */
export function openHardware(p: Pick<FpInput, "hardwareConcurrency" | "deviceMemory" | "extraArgs">): ("hardwareConcurrency" | "deviceMemory")[] {
  const out: ("hardwareConcurrency" | "deviceMemory")[] = [];
  if (unset(p.hardwareConcurrency) && !inExtra(p, "fingerprint-hardware-concurrency")) out.push("hardwareConcurrency");
  if (unset(p.deviceMemory) && !inExtra(p, "fingerprint-device-memory")) out.push("deviceMemory");
  return out;
}

/**
 * Whether a profile shows this computer's graphics card while something else (a seed, a captured device, Light stealth)
 * would supply the threads and memory. Without any of those, and in pass-through (`fingerprint: "off"`), the engine
 * shows this computer's already; an Android persona has a phone's.
 */
export function realCardWithPersona(
  p: Partial<Pick<FpInput, "disableGpuFingerprint" | "fingerprint" | "fingerprintProfile" | "lightStealth" | "platform">>,
): boolean {
  return !!p.disableGpuFingerprint &&
    String(p.fingerprint ?? "").trim().toLowerCase() !== "off" &&
    !!(p.fingerprint || p.fingerprintProfile || p.lightStealth) &&
    String(p.platform ?? "").toLowerCase() !== "android";
}

/** Platforms whose stable Chrome ships Web Bluetooth (the SDK's WEB_BLUETOOTH_PLATFORMS). */
export const WEB_BLUETOOTH_PLATFORMS = ["windows", "macos", "mac", "android", "chromeos"];

/**
 * Chromium honours only the LAST --enable-features / --disable-features on its command line — they
 * do not add up — so the defaults here and a user's own extraArgs would silently cancel each other
 * (an extra `--disable-features=X` dropped WebBluetooth's or mDNS's switch). Collapse each into one
 * switch, de-duplicated, at the position of its first occurrence so a trailing start URL stays last.
 * The same holds for --enable-blink-features / --disable-blink-features. Mirrors the SDK's mergeFeatureFlags.
 */
export function mergeFeatureFlags(args: string[]): string[] {
  const prefixes = ["--enable-features=", "--disable-features=", "--enable-blink-features=", "--disable-blink-features="];
  const names = new Map<string, string[]>(); // prefix -> feature names, first occurrence order
  const out: string[] = [];
  for (const a of args) {
    const prefix = prefixes.find((k) => a.startsWith(k));
    if (!prefix) {
      out.push(a);
      continue;
    }
    if (!names.has(prefix)) {
      names.set(prefix, []);
      out.push(prefix); // the merged switch goes here, filled in below
    }
    names.get(prefix)!.push(...a.slice(prefix.length).split(",").map((s) => s.trim()).filter(Boolean));
  }
  return out.flatMap((a) => {
    const list = names.get(a);
    if (!list) return [a];
    return list.length ? [`${a}${[...new Set(list)].join(",")}`] : [];
  });
}

/** PRO r54+: the engine carries HTTP/3 through the SOCKS5 UDP relay; this switch turns that off. */
export const QUIC_RELAY_SWITCH = "disable-socks5-udp-quic";
/** The r57 noise style switches. The launcher drops each one the engine does not carry: an engine
 *  before r57 already noises flat areas and has no read margin, so dropping them changes nothing. */
export const NOISE_STYLE_SWITCHES = ["fingerprint-noise-flat-areas", "fingerprint-webgl-no-read-margin"] as const;
/** r60: one canvas/WebGL noise seed per profile instead of per site. Dropped on an older engine like
 *  the noise style switches, but WITH a warning: that engine would quietly keep per-site noise, the
 *  opposite of what the profile asks for. */
export const NOISE_PER_PROFILE_SWITCH = "fingerprint-noise-per-profile";
export const NOISE_PER_PROFILE_WARNING =
  "Noise per profile needs engine r60 or newer; this engine ignores it, so it was not applied and the noise stays per site.";
/** r70: WebGL readback noise off on its own (canvas 2D noise stays). Dropped on an older engine WITH a
 *  warning: that engine would quietly keep the WebGL noise. */
export const WEBGL_NOISE_OFF_SWITCH = "disable-webgl-noise";
export const WEBGL_NOISE_OFF_WARNING =
  "WebGL noise off needs engine r70 or newer; this engine ignores it, so it was not applied and WebGL readback keeps its noise.";
/** What navigator.bluetooth.getAvailability() answers, set per profile (`=on` / `=off`). A Pro engine switch:
 *  dropped on an engine without it WITH a warning, because that engine would quietly keep the persona's answer. */
export const BLUETOOTH_SWITCH = "fingerprint-bluetooth";
export const BLUETOOTH_WARNING =
  "The Bluetooth setting needs a Pro engine; this engine ignores it, so it was not applied and the persona decides what a page reads.";
/** The switches that are dropped with a warning on an engine without them (the two noise ones, and Bluetooth). */
const WARNED_NOISE_SWITCHES: Record<string, string> = {
  [NOISE_PER_PROFILE_SWITCH]: NOISE_PER_PROFILE_WARNING,
  [WEBGL_NOISE_OFF_SWITCH]: WEBGL_NOISE_OFF_WARNING,
  [BLUETOOTH_SWITCH]: BLUETOOTH_WARNING,
};

/**
 * Drop the version-dependent noise switches the engine that will run does not carry (`supports` is
 * the engine probe). The r57 noise style switches go quietly; noise per profile goes with
 * {@link NOISE_PER_PROFILE_WARNING}, WebGL noise off (r70) with {@link WEBGL_NOISE_OFF_WARNING}.
 */
export function gateNoiseSwitches(argv: string[], supports: (name: string) => boolean): { argv: string[]; warnings: string[] } {
  const warnings: string[] = [];
  const out = argv.filter((a) => {
    const name = a.slice(2).split("=")[0];
    if ((NOISE_STYLE_SWITCHES as readonly string[]).includes(name)) return supports(name);
    const warning = Object.prototype.hasOwnProperty.call(WARNED_NOISE_SWITCHES, name) ? WARNED_NOISE_SWITCHES[name] : undefined;
    if (warning === undefined) return true;
    if (supports(name)) return true;
    if (!warnings.includes(warning)) warnings.push(warning);
    return false;
  });
  return { argv: out, warnings };
}

/**
 * Switches that keep traffic from leaving AROUND a proxy, as the SDK sends them whenever one is set:
 *   --disable-quic: a SOCKS5 / HTTP proxy carries only TCP, so real proxied Chrome never speaks
 *     HTTP/3; without this the browser would try QUIC over UDP straight from the host.
 *   --webrtc-ip-handling-policy=disable_non_proxied_udp: --webrtc-ip only rewrites the candidates a
 *     page sees; a TURN relay with iceTransportPolicy "relay" still sends UDP from the host's own
 *     address. --socks5-udp composes with it (the association is made under the policy).
 * A policy the user set in extraArgs wins, and none is added twice.
 * `quicRelay` (PRO r54+, Relay UDP on with a socks5 proxy, an engine with --disable-socks5-udp-quic): the
 * engine carries HTTP/3 through the proxy's UDP relay, so QUIC stays on; the proxy resolves each site.
 */
export function proxyEgressArgs(hasProxy: boolean, extraArgs: string[] = [], quicRelay = false): string[] {
  if (!hasProxy) return [];
  const out = quicRelay ? [] : ["--disable-quic"];
  const own = extraArgs.some(
    (a) => a.startsWith("--webrtc-ip-handling-policy") || a.startsWith("--force-webrtc-ip-handling-policy"),
  );
  if (!own) out.push("--webrtc-ip-handling-policy=disable_non_proxied_udp");
  return out.filter((a) => !extraArgs.includes(a));
}

/**
 * Features Google turns OFF in Chrome from its servers (the variations seed), which a build that never
 * fetches a seed keeps ON. Genuine Chrome has them only in the first session of a new profile. Measured
 * 2026-11-21 on genuine Chrome 157.0.8103.79: after the seed (studies TopicsDeprecation,
 * AttributionReportingDeprecation, FencedFramesDeprecation) Chrome enumerates 26 fewer web names
 * (document.browsingTopics, attributionSrc, window.fence, HTMLFencedFrameElement, ...); with this list off,
 * r61 equals that Chrome name for name. The SDK's CHROME_SEED_DISABLED_FEATURES.
 */
export const CHROME_SEED_DISABLED_FEATURES = [
  "BrowsingTopics", "ConversionMeasurement", "FencedFrames", "FencedFramesAPIChanges",
  "FencedFramesAutomaticBeaconCredentials", "FencedFramesCrossOriginAutomaticBeaconData",
  "FencedFramesCrossOriginEventReporting", "FencedFramesLocalUnpartitionedDataAccess",
  "FencedFramesReportEventHeaderChanges", "FencedFramesSrcPermissionsPolicy",
];

/** `--disable-features` for {@link CHROME_SEED_DISABLED_FEATURES}. A feature the profile's own extra flags
 *  turn on (`--enable-features=BrowsingTopics`) is left out, so that flag decides. */
export function chromeSeedArgs(extraArgs: string[] = []): string[] {
  const wanted = new Set<string>();
  for (const a of extraArgs) {
    if (a.startsWith("--enable-features=")) for (const f of a.slice(18).split(",")) wanted.add(f.split(/[:<]/)[0]);
  }
  const off = CHROME_SEED_DISABLED_FEATURES.filter((f) => !wanted.has(f));
  return off.length ? [`--disable-features=${off.join(",")}`] : [];
}

/**
 * Web features Google's servers switch ON in Chrome after its first session, which a build that never fetches a
 * seed keeps off. Measured 2026-12-10 (SC 358) on genuine Chrome 159.0.8154.59 on Windows: a brand-new profile has
 * 71 navigator properties and no navigator.globalPrivacyControl; after the seed and a restart, 7 of 7 profiles had 72
 * and globalPrivacyControl === false. r73 with this switch equalled that Chrome name for name (navigator 72, window
 * 1242, Document 250, permissions-policy features 79), with no warning bar. On Chrome 158 only part of real Chrome had
 * it, and macOS / Linux Chrome are not measured yet, so it goes out for 159+ and a Windows claim only.
 * The SDK's CHROME_SEED_ENABLED_BLINK_FEATURES.
 */
export const CHROME_SEED_ENABLED_BLINK_FEATURES = ["GlobalPrivacyControl"] as const;
export const CHROME_SEED_ENABLED_MIN_MAJOR = 159;
export const CHROME_SEED_ENABLED_PLATFORMS = ["windows"];

/** `--enable-blink-features` for {@link CHROME_SEED_ENABLED_BLINK_FEATURES}: only with a known engine of 159 or newer
 *  and a claimed platform measured for it. A feature the profile's extra flags already name, in
 *  `--enable-blink-features` or `--disable-blink-features`, is left to them. */
export function chromeSeedEnableArgs(engineMajor: number | undefined, platform: string, extraArgs: string[] = []): string[] {
  if (!engineMajor || engineMajor < CHROME_SEED_ENABLED_MIN_MAJOR) return [];
  if (!CHROME_SEED_ENABLED_PLATFORMS.includes(platform.toLowerCase())) return [];
  const named = new Set<string>();
  for (const a of extraArgs) {
    const m = /^--(?:enable|disable)-blink-features=(.*)$/.exec(a);
    if (m) for (const f of m[1].split(",")) named.add(f.trim());
  }
  const on = CHROME_SEED_ENABLED_BLINK_FEATURES.filter((f) => !named.has(f));
  return on.length ? [`--enable-blink-features=${on.join(",")}`] : [];
}

export const NO_DEFAULT_BROWSER_CHECK_SWITCH = "--no-default-browser-check";

/**
 * `--no-default-browser-check` on every profile launch. From Chromium 158 a profile's second start opens a
 * window-sized "make this your default browser" dialog (the default-browser prompt surfaces went on by default;
 * 157 had none). A profile is never meant to become the computer's default browser, and the SDK's launches already
 * carry this switch. Measured on r62: the dialog (chrome://default-browser-modal) opens without the switch and
 * never with it; r61 never shows it. Nothing when extraArgs already has it.
 */
export function defaultBrowserArgs(extraArgs: string[] = []): string[] {
  return extraArgs.includes(NO_DEFAULT_BROWSER_CHECK_SWITCH) ? [] : [NO_DEFAULT_BROWSER_CHECK_SWITCH];
}

/**
 * FedCM (the browser's own "Sign in with ..." prompt) back on, as in stock Chrome. The de-Googled base
 * the engine is built on switches the `FedCm` feature off, so a page's passive
 * `navigator.credentials.get({identity})` fetched nothing from the identity provider and logged "FedCM
 * was disabled in flags." Page JavaScript cannot tell (same rejection as a dismissed prompt), but the
 * provider's server can: stock Chrome fetches /.well-known/web-identity, the config, the accounts and the
 * client metadata, the engine fetched none of them, on every profile and every site. Measured on r68:
 * with this switch the same four requests go out and the account chooser opens, as in Chrome 158.
 * Nothing when the profile's own extra flags switch the feature off (`--disable-features=FedCm`): the
 * profile's switch wins. Measured on r68, that switch makes the call reject at once with
 * NotSupportedError ("FedCM is not supported."), which no stock Chrome does, so it is not a way to
 * look like a Chrome whose user blocked "Third-party sign-in".
 */
export const FEDCM_FEATURE = "FedCm";
export function fedcmArgs(extraArgs: string[] = []): string[] {
  const off = extraArgs.some(
    (a) => a.startsWith("--disable-features=") && a.slice("--disable-features=".length).split(",").some((f) => f.trim() === FEDCM_FEATURE),
  );
  return off ? [] : [`--enable-features=${FEDCM_FEATURE}`];
}

export const MOCK_KEYCHAIN_SWITCH = "--use-mock-keychain";

/**
 * `--use-mock-keychain` on macOS, as the SDK sends it: the macOS build is unsigned, so Chromium asks
 * for the "Chromium Safe Storage" keychain item on every launch. Denying is harmless, but a prompt per
 * launch is not something anyone wants. Nothing elsewhere, and nothing when extraArgs already has it.
 */
export function macosKeychainArgs(platform: NodeJS.Platform | string = process.platform, extraArgs: string[] = []): string[] {
  if (platform !== "darwin" || extraArgs.includes(MOCK_KEYCHAIN_SWITCH)) return [];
  return [MOCK_KEYCHAIN_SWITCH];
}

/**
 * Build the Clearcote fingerprint switches for a profile, mirroring the SDK's `fingerprintArgs`.
 * Does NOT emit --proxy-server, --user-data-dir, or extraArgs — those differ between the real
 * launch (relay, resolved dir) and the preview, so the callers append them.
 */
export function fingerprintArgs(input: FpInput, opts: FpArgsOptions = {}): string[] {
  const args: string[] = [];
  const p: FpInput = { ...input }; // never mutate the caller's profile

  if (p.realGpuHardware && opts.hostHardware && realCardWithPersona(p)) {
    // "Use real GPU": the card is this computer's, so its threads and memory are too. First, so they win over a
    // captured device's and Light stealth's; a value the profile sets still wins over them.
    for (const k of openHardware(p)) p[k] = opts.hostHardware[k];
  }
  if (p.fingerprintProfile && opts.profileHardware && (p.lightStealth || !p.fingerprint)) {
    // A device with no seed: its own threads and memory, before the light-stealth preset so they win over it.
    p.hardwareConcurrency ??= opts.profileHardware.hardwareConcurrency;
    p.deviceMemory ??= opts.profileHardware.deviceMemory;
  }
  if (p.lightStealth) {
    // Fill in the coherent metadata bundle via native override switches. An explicit field on the
    // profile wins over the preset. CRITICAL: never emit --fingerprint, so the persona machinery /
    // farbling never engages; each value then takes the C++ flag > real path.
    const preset = lightStealthValues(p.fingerprint) as unknown as Record<string, unknown>;
    for (const [k, v] of Object.entries(preset)) {
      const cur = (p as unknown as Record<string, unknown>)[k];
      if (cur === undefined || cur === null || cur === "") (p as unknown as Record<string, unknown>)[k] = v;
    }
    p.fingerprint = "";
  }

  const set = (flag: string, value: unknown) => {
    if (value !== undefined && value !== null && value !== "") args.push(`--${flag}=${value}`);
  };

  set("fingerprint", p.fingerprint);
  // Default the persona platform to the HOST OS so it stays coherent with the binary running it.
  set("fingerprint-platform", p.platform ?? opts.hostPlatform ?? "windows");
  set("fingerprint-platform-version", p.platformVersion);
  // Clearcote presents as Google Chrome (its UA says "Chrome/<v>"); default the UA-CH brand to
  // "chrome" so navigator.userAgentData advertises "Google Chrome", not bare "Chromium" — a
  // UA/UA-CH mismatch some detectors flag.
  set("fingerprint-brand", p.brand ?? "chrome");
  set("fingerprint-brand-version", p.brandVersion);
  set("fingerprint-gpu-vendor", p.gpuVendor);
  set("fingerprint-gpu-renderer", p.gpuRenderer);
  set("fingerprint-hardware-concurrency", p.hardwareConcurrency);

  // Native metadata overrides (flag > persona > real). Read directly by the getters — no
  // --fingerprint persona machinery — so they are safe to spoof individually or via lightStealth.
  // Each is emitted EXACTLY ONCE: a command line carrying the same switch twice is a shape no real
  // browser produces, and the engine exposes its command line over CDP, so a duplicate is a free
  // tell. `set` compares strictly against undefined/null/"", so a numeric 0 is emitted rather than
  // dropped — that matters for maxTouchPoints, where 0 is a real value (a non-touch desktop).
  set("fingerprint-device-memory", p.deviceMemory);
  set("fingerprint-screen-width", p.screenWidth);
  set("fingerprint-screen-height", p.screenHeight);
  set("fingerprint-avail-width", p.availWidth);
  set("fingerprint-avail-height", p.availHeight);
  set("fingerprint-color-depth", p.colorDepth);
  set("fingerprint-device-pixel-ratio", p.devicePixelRatio);
  // A new Windows profile with nothing else set for touch gets 0 (see noPersonaTouch). "This computer" has already
  // filled maxTouchPoints when it was asked for, and a value in Extra flags is the user's.
  const touchUnset = p.maxTouchPoints === undefined || p.maxTouchPoints === null || (p.maxTouchPoints as unknown) === "";
  const touchInExtra = (p.extraArgs ?? []).some((a) => a.startsWith("--fingerprint-max-touch-points="));
  const noTouch = touchUnset && !touchInExtra && p.noPersonaTouch === true && !!p.fingerprint &&
    String(p.fingerprint).trim().toLowerCase() !== "off" &&
    String(p.platform ?? opts.hostPlatform ?? "windows").toLowerCase() === "windows";
  set("fingerprint-max-touch-points", noTouch ? 0 : p.maxTouchPoints);

  set("fingerprint-location", p.location);
  set("fingerprint-storage-quota", p.storageQuota);
  set("timezone", p.timezone);

  // Always send a coherent Accept-Language. Without --accept-lang Chromium falls back to the
  // build/OS locale, which can leak a language mismatching the proxy's country/timezone.
  const acceptLanguage = p.acceptLanguage || opts.profileAcceptLanguage || "en-US,en";
  const cleanLang = cleanAcceptLanguage(String(acceptLanguage));
  args.push(`--accept-lang=${cleanLang}`);
  // Pin the UI/ICU locale to the PRIMARY tag too, so Intl.DateTimeFormat / NumberFormat / Collator
  // (main thread AND workers) resolve to the same locale as navigator.language. Without --lang,
  // Chromium falls back to the build/OS locale — a locale-incoherence tell auditors flag.
  const primaryLang = cleanLang.split(",")[0];
  if (primaryLang) args.push(`--lang=${primaryLang}`);
  // No timezone set: a profile without a proxy gets this computer's own (opts.hostTimezone, see there); behind a
  // proxy it is one coherent with the persona locale, so a UTC host doesn't show while navigator.language says
  // e.g. en-US (geoip, when on, has already filled in the proxy exit's timezone before this runs).
  if (!p.timezone) {
    const tz = opts.hostTimezone || defaultTimezone(primaryLang);
    if (tz) args.push(`--timezone=${tz}`);
  }

  set("webrtc-ip", p.webrtcIp);
  // Only "off" is meaningful — mDNS concealment ON is both the Chromium default and real Chrome's
  // behaviour, so there is nothing to emit for "on". This uses Chromium's OWN feature flag: the
  // responder is created behind kWebRtcHideLocalIpsWithMdns, so disabling the feature means no
  // responder is built and host candidates are signalled as raw IPs.
  if (p.webrtcMdns === "off") args.push("--disable-features=WebRtcHideLocalIpsWithMdns");

  // Web Bluetooth follows the CLAIMED platform, as the SDK does: stable Chrome ships
  // navigator.bluetooth on Windows, macOS, Android and ChromeOS, never on Linux. Left to the build's
  // own default, a Linux binary with a Windows persona lacks it and a Windows binary with a Linux
  // persona has it — either way the real OS shows through.
  const claimed = String(p.platform ?? opts.hostPlatform ?? "windows").toLowerCase();
  const bluetooth = WEB_BLUETOOTH_PLATFORMS.includes(claimed);
  // The browser's own sign-in prompt, on as in stock Chrome (the base build switches it off). It
  // shares the one --enable-features with Web Bluetooth: every switch goes out once.
  const enable = [...(bluetooth ? ["WebBluetooth"] : []), ...(fedcmArgs(p.extraArgs).length ? [FEDCM_FEATURE] : [])];
  if (enable.length) args.push(`--enable-features=${enable.join(",")}`);
  if (!bluetooth) args.push("--disable-features=WebBluetooth");
  // The per-profile answer of navigator.bluetooth.getAvailability(). Only where the claimed platform has Web
  // Bluetooth at all: on a Linux persona there is no navigator.bluetooth to answer. Gated on the engine in the
  // launcher, with a warning (gateNoiseSwitches).
  if (bluetooth && (p.bluetooth === "on" || p.bluetooth === "off")) args.push(`--${BLUETOOTH_SWITCH}=${p.bluetooth}`);
  // What Google's servers switch off in every Chrome after its first session.
  args.push(...chromeSeedArgs(p.extraArgs));
  // ... and what they switch on (Chrome 159+, Windows claim): navigator.globalPrivacyControl.
  args.push(...chromeSeedEnableArgs(opts.engineMajor, claimed, p.extraArgs));

  if (p.disableGpuFingerprint) args.push("--disable-gpu-fingerprint");
  if (p.fingerprintNoise === false) args.push("--disable-fingerprint-noise");
  // The two NARROW halves of the switches above, for when the broad one costs too much coherence.
  // Both are `false`-triggered like fingerprintNoise, and both are inert before 150 r12.
  //   gpuStringSpoof:false  reports the real WebGL vendor/renderer and nothing else — the GPU-string
  //     half of --disable-gpu-fingerprint, for a host that rasterises in software.
  //   canvasNoise:false     unfarbles 2D canvas readback only, leaving WebGL noised (audio is never noised).
  if (p.gpuStringSpoof === false) args.push("--disable-gpu-string-spoof");
  if (p.canvasNoise === false) args.push("--disable-canvas-noise");
  // r70, as the SDK's webglNoise: false unfarbles WebGL readback only (readPixels, a WebGL canvas's exports, a
  // WebGL canvas copied into a 2D canvas); canvas 2D keeps its noise. Gated on the engine in the launcher, with a
  // warning (gateNoiseSwitches): an older engine would quietly keep the WebGL noise.
  if (p.webglNoise === false) args.push(`--${WEBGL_NOISE_OFF_SWITCH}`);
  // r57 noise style, as the SDK's flatAreaNoise / webglReadMargin. flatAreaNoise:true brings back the
  // r56 readback noise (flat areas noised too); webglReadMargin:false skips the extra one-pixel margin
  // read of a partial WebGL readPixels. Gated on the engine in the launcher (NOISE_STYLE_SWITCHES).
  if (p.flatAreaNoise === true) args.push("--fingerprint-noise-flat-areas");
  if (p.webglReadMargin === false) args.push("--fingerprint-webgl-no-read-margin");
  // r60, as the SDK's noisePerProfile: one canvas/WebGL noise seed per profile instead of per site
  // (eTLD+1), so every site sees the same result. No effect with the noise off. Gated on the engine
  // in the launcher, with a warning (gateNoiseSwitches).
  if (p.noisePerProfile === true) args.push(`--${NOISE_PER_PROFILE_SWITCH}`);
  // Persona schema, as the SDK's personaSchema: 10 for a new profile (9 for one made by 0.49 to 0.56, 8 by 0.42.9 to 0.48.x), nothing for a
  // saved profile without the key (the persona service's default, 7, so its machine never changes). A
  // --fingerprint-schema the user put in Extra flags wins and is not doubled. Only engines that take their persona from
  // the service (156 r51+) draw it; an older one derives its own identity, as before.
  if (Number.isInteger(p.personaSchema) && (p.personaSchema as number) >= 1 && (p.personaSchema as number) <= 10 &&
      !p.extraArgs?.some((a) => a.startsWith("--fingerprint-schema=")))
    args.push(`--fingerprint-schema=${p.personaSchema}`);

  // Third-party cookies are allowed, as in stock Chrome, unless the profile blocks them. The engine
  // made allowing its own default in 154 r36; 152 r22 to r35 blocked by default (the de-Googled
  // base) and allow only with --allow-third-party-cookies, so that switch is sent whenever the
  // profile does not block, which gives every build the same behaviour. Exactly one of the two.
  args.push(p.blockThirdPartyCookies ? "--block-third-party-cookies" : "--allow-third-party-cookies");

  if (p.fingerprintProfile && opts.encodeProfile) {
    const encoded = opts.encodeProfile(p.fingerprintProfile);
    if (encoded) args.push(`--fingerprint-profile=${encoded}`);
  } else if (opts.encodeHostFonts && showsHostFonts(p, opts.hostPlatform)) {
    args.push(`--fingerprint-profile=${opts.encodeHostFonts(hostFontsJson(p.platformVersion, p.hostFontsFull === true))}`);
  }

  // Canvas bridge: forward canvas/WebGL readbacks to a remote real-GPU host. Enabling it requires
  // --no-sandbox — the bridge opens its socket from the renderer process, which the sandbox blocks.
  if (p.canvasBridgeUrl) {
    args.push(`--canvas-bridge-url=${p.canvasBridgeUrl}`);
    if (p.canvasBridgeAuth)
      args.push(`--canvas-bridge-auth=${opts.redactSecrets ? "********" : p.canvasBridgeAuth}`);
    if (p.canvasBridgeMode) args.push(`--canvas-bridge-mode=${p.canvasBridgeMode}`);
    if (p.canvasBridgeAllow?.length) args.push(`--canvas-bridge-allow=${p.canvasBridgeAllow.join(",")}`);
    if (p.canvasBridgeDeny?.length) args.push(`--canvas-bridge-deny=${p.canvasBridgeDeny.join(",")}`);
    if (p.canvasBridgeFallback) args.push(`--canvas-bridge-fallback=${p.canvasBridgeFallback}`);
    if (!args.includes("--no-sandbox")) args.push("--no-sandbox");
  }

  // Portable profile (engine 151 r14+). Everything in a user-data-dir already survives a copy to
  // another machine EXCEPT cookies: they are sealed with a key the OS keychain/DPAPI holds for the
  // machine that created them, so the jar decrypts to nothing elsewhere and every session is lost.
  //   --portable-profile        keeps that key inside the profile folder, so the folder travels
  //                             whole. The cookie DB is then effectively unencrypted at rest.
  //   --profile-encryption-key  supplies the key yourself, so no secret is written to disk at all.
  // The explicit key wins when both are set — it is the strictly stronger option, and emitting both
  // would leave the weaker one looking effective. Mirrors the SDK's portableArgs().
  if (p.encryptionKey) {
    args.push(`--profile-encryption-key=${opts.redactSecrets ? "********" : p.encryptionKey}`);
  } else if (p.portableProfile) {
    args.push("--portable-profile");
  }

  const tls = resolveTls(p.tlsProfile, p.brandVersion);
  if (tls) args.push(`--fingerprint-tls-profile=${tls}`);

  // Android = mobile persona: give it a phone viewport. A later extraArgs --window-size wins
  // (Chromium takes the last occurrence).
  if (p.platform === "android" && !p.extraArgs?.some((x) => x.startsWith("--window-size")))
    args.push("--window-size=412,915");

  return args;
}

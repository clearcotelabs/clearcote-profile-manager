// The Clearcote Profile data model — the source of truth for a saved identity.
// One profile is persisted as profiles/<id>.json; its browser storage lives in
// profiles/<id>/userdata/. See PLAN.md and profiles/example.profile.json.

import { fingerprintArgs, hostTimezone, mergeFeatureFlags, proxyEgressArgs, resolveTls, startUrlArg, type FpArgsOptions, type FpInput } from "../../electron/fpargs";
// The PURE proxy module, not ./proxy — that one pulls in node:net for the relay and would break
// the renderer bundle. Same split, and same reason, as electron/fpargs.ts.
import { parseProxy, proxyArgs } from "../../electron/proxyargs";
import { SHADER_DIALECT_ENV } from "../../electron/shaderdialect";
import type { CloudOptions } from "../../electron/cloudbody";

export type { CloudOptions };

export {
  screenGuardWarning,
  screenWarningFromLabel,
  MIN_PROFILE_SCREEN_WIDTH,
  MIN_PROFILE_SCREEN_HEIGHT,
} from "../../electron/fpargs";

export type Platform = "windows" | "linux" | "macos" | "android";
export type Brand = "Chrome" | "Edge" | "Opera" | "Vivaldi";
/** TLS network persona — how the ClientHello follows the persona's claimed Chrome version.
 *  "match-persona" (default) follows brandVersion; "native"/"off" keeps the build's native TLS;
 *  "chrome-<major>" pins it. */
export type TlsProfile = "match-persona" | "native" | "off" | (string & {});

/** Where a profile's traffic exited, as last measured. */
export interface LastGeo {
  ip?: string;
  country?: string;
  countryCode?: string;
  city?: string;
  /** ISO time of the lookup. */
  at: string;
  /** "scheme host:port" of the proxy it was measured through. */
  proxy: string;
}

/** A saved Clearcote browser identity. */
export interface Profile {
  /** Stable id / slug; also names the on-disk folder profiles/<id>/. */
  id: string;
  /** Human label shown in the UI. */
  name: string;
  notes?: string;
  tags?: string[];
  /** Optional grouping/folder label. */
  group?: string;

  // ---- Clearcote identity (maps to engine switches) ----
  /** --fingerprint seed (int or string). Drives the coherent persona. Same seed ⇒ same identity. */
  fingerprint: string;
  /** Which browser opens this profile: unset or "chrome" is the Chromium-based one, "firefox" the one based on Firefox
   *  (Pro, Windows; electron/firefox.ts). Chosen once: cookies and fingerprint of one mean nothing to the other. */
  browser?: "chrome" | "firefox";
  /** Browser build to launch: "latest" (default — newest of your tier: Pro→150, free→149), a
   *  major ("150" / "149"), an exact version, or a REVISION-pinned PRO rebuild
   *  ("150.0.7871.114-r10", or just "r10" for the newest PRO build at that revision).
   *  PRO builds need a license key. Resolved against the public /api/v1/versions catalog; an
   *  explicit binary in Settings always wins.
   *
   *  Pin a revision when you need reproducible runs: "latest" and a bare major both track the
   *  current PRO pin, which moves when a rebuild ships. */
  browserVersion?: string;
  /** --fingerprint-platform. "android" is a best-effort MOBILE persona (mobile UA/UA-CH, touch,
   *  mobile viewport, portrait, no PDF plugin, Mali/Adreno GPU); the launcher also sets a phone
   *  window size for it. */
  platform?: Platform;
  /** --fingerprint-platform-version (UA-CH high-entropy OS version). */
  platformVersion?: string;
  /** --fingerprint-brand */
  brand?: Brand;
  /** --fingerprint-brand-version */
  brandVersion?: string;
  /** --fingerprint-tls-profile: keep the TLS ClientHello coherent with the persona's claimed
   *  Chrome version. Unset = "match-persona" (follows brandVersion). "native"/"off" = build's
   *  native TLS; "chrome-<major>" pins it. Chromium-core (Chrome/Edge/Brave/Opera share the TLS). */
  tlsProfile?: TlsProfile;
  /** --fingerprint-gpu-vendor (advanced; the persona already picks a coherent GPU). */
  gpuVendor?: string;
  /** --fingerprint-gpu-renderer */
  gpuRenderer?: string;
  /** --fingerprint-hardware-concurrency */
  hardwareConcurrency?: number;

  // ---- native metadata overrides (flag > persona > real; read directly by the getters, with no
  // --fingerprint persona machinery, so they are safe to spoof individually) ----
  /** --fingerprint-device-memory: navigator.deviceMemory in GB (spec-clamps to 8). */
  deviceMemory?: number;
  /** --fingerprint-screen-width. Spoofing screen dimensions is a reliable block trigger on strict
   *  anti-bots (a faked screen can't be reconciled with the real render surface) — opt-in only,
   *  and deliberately NOT part of lightStealth. */
  screenWidth?: number;
  /** --fingerprint-screen-height (see the caveat on screenWidth). */
  screenHeight?: number;
  /** --fingerprint-avail-width (see the caveat on screenWidth). */
  availWidth?: number;
  /** --fingerprint-avail-height (see the caveat on screenWidth). */
  availHeight?: number;
  /** --fingerprint-color-depth (e.g. 24). */
  colorDepth?: number;
  /** --fingerprint-device-pixel-ratio (e.g. 1, 1.25, 1.5). */
  devicePixelRatio?: number;
  /** --fingerprint-max-touch-points (0 on a mouse-only desktop — 0 is a real value, not "unset"). */
  maxTouchPoints?: number;
  /** "This computer": show this computer's screen ("screen"), or its screen, touch points and display language
   *  ("all"), instead of the persona's generated values. For one identity per real desktop; unset = generated.
   *  Read from the operating system at launch (electron/realcomputer.ts); values the profile sets itself win, and the
   *  languages follow the proxy's exit when the profile has a proxy with geoip on. */
  realComputer?: "screen" | "all";
  /** Light-stealth preset: a coherent, seed-derived bundle of the metadata axes that SURVIVE strict
   *  anti-bot checks, applied via the native override switches only — and emitting NO --fingerprint,
   *  so the persona machinery / farbling never engages. Rendering, TLS and the real Chrome version
   *  stay untouched. Screen dimensions are deliberately not spoofed. An explicit field wins. */
  lightStealth?: boolean;

  /** --timezone (IANA, e.g. "America/New_York"). Unset: without a proxy this computer's own timezone; with a proxy
   *  one coherent with the locale (or the proxy exit's, with geoip on). */
  timezone?: string;
  /** --accept-lang (e.g. "en-US,en"): navigator.languages + Accept-Language header. */
  acceptLanguage?: string;
  /** --fingerprint-location ("lat,lng"). */
  location?: string;
  /** --webrtc-ip: WebRTC reports this IP (fabricated srflx; no STUN leak). */
  webrtcIp?: string;
  /** WebRTC host-candidate mDNS concealment. Real Chrome hides local host candidates behind an
   *  `<uuid>.local` name, and so does Clearcote by default — so only "off" emits anything
   *  (Chromium's own kWebRtcHideLocalIpsWithMdns flag). "off" re-exposes the LAN IP to every page;
   *  set it only when you need routable raw host candidates. */
  webrtcMdns?: "on" | "off";
  /** When true (and a proxy is set), resolve the proxy exit IP and auto-fill any unset
   *  timezone / acceptLanguage / location / webrtcIp via the SDK's resolveGeo(). */
  geoip?: boolean;

  // ---- advanced stealth ----
  /** --disable-gpu-fingerprint: report the host's REAL GPU/WebGL instead of a spoofed one. The
   *  most coherent option when the persona/profile GPU can't match the host's actual render. */
  disableGpuFingerprint?: boolean;
  /** With disableGpuFingerprint: CPU threads and memory are this computer's own (electron/hosthardware.ts) unless the
   *  profile sets them, so they fit the card it shows. Set by ticking "Use real GPU" since 0.54; a profile that had the
   *  box on before keeps its persona's values, so its machine never changes under it. */
  realGpuHardware?: boolean;
  /** A profile made since 0.54: it never shows more CPU threads than this computer has. When its persona drew more and
   *  the profile sets none itself, the launch shows this computer's count (never below 4; electron/persona.ts
   *  threadsCap), because a page that times parallel work measures the computer, not the claim. A saved profile without
   *  it keeps its persona's count, so its machine never changes under it. Not for a captured device. */
  hostThreadsCap?: boolean;
  /** A profile made since 0.55: before its FIRST start, when its persona is the same computer (graphics card, screen,
   *  CPU threads, memory) as another profile here, it gets another seed, because a site that sees two such profiles on
   *  one IP address tends to count them as one visitor (electron/lookalike.ts). A started profile is never changed. */
  avoidLookalike?: boolean;
  /** The computer this profile showed at its last start: "card|WxH|threads|memory" (electron/lookalike.ts machineKey).
   *  Written by the launcher only; what a new profile is compared with. */
  machine?: string;
  /** Per-eTLD+1 farbling noise (canvas + WebGL; audio and client rects never get noise). Default ON. Set false to emit
   *  --disable-fingerprint-noise — natural, unperturbed surfaces that read as untampered to strict
   *  ML detectors (pair with a captured profile). Identity spoofs (UA/screen/GPU/persona) stay on. */
  fingerprintNoise?: boolean;
  /** `false` → `--disable-gpu-string-spoof`. Reports the machine's REAL WebGL
   *  UNMASKED_VENDOR/RENDERER and changes nothing else: the limit table, extension list,
   *  precision formats and readPixels farble all stay on the persona. The GPU-string half of
   *  `disableGpuFingerprint`, for hosts that rasterise in software. `navigator.gpu` still follows
   *  the wide flag, so WebGPU keeps describing the persona. Inert before 150 r12. */
  gpuStringSpoof?: boolean;
  /** `false` → `--disable-canvas-noise`. Unfarbles 2D canvas readback (`getImageData`, and
   *  `toDataURL` of a 2D canvas) ONLY — WebGL `readPixels` and every other farbled surface stay
   *  noised, unlike `fingerprintNoise: false` which is the process-wide off switch. Inert before
   *  150 r12. */
  canvasNoise?: boolean;
  /** `"on"` / `"off"` → `--fingerprint-bluetooth=`: what `navigator.bluetooth.getAvailability()` answers.
   *  Unset, the persona decides. A Pro engine switch; another engine ignores it and the launch says so. */
  bluetooth?: "on" | "off";
  /** r70: `false` → `--disable-webgl-noise`. Unfarbles WebGL readback (`readPixels`, a WebGL canvas's
   *  exports, a WebGL canvas copied into a 2D canvas) ONLY; canvas 2D keeps its noise. The other half of
   *  `canvasNoise: false`. An engine before r70 ignores it; the launch says so. */
  webglNoise?: boolean;
  /** r57 noise style: true = --fingerprint-noise-flat-areas (flat areas noised too, as before r57). */
  flatAreaNoise?: boolean;
  /** false = --fingerprint-webgl-no-read-margin (no extra margin read for a partial WebGL readPixels). */
  webglReadMargin?: boolean;
  /** New Windows profiles (0.50+): no touch screen unless "Touch points" or "This computer" says otherwise, sent as
   *  --fingerprint-max-touch-points=0. r73 gives a touch persona 10 touch points but never a touch event, which a page
   *  can tell (9 of 9, SC 358). A saved profile without it keeps its persona's touch, so nothing changes under it. */
  noPersonaTouch?: boolean;
  /** New Windows profiles (0.52+): on a Windows computer the page sees the Windows and Office fonts it really has
   *  (electron/hostfonts.ts), not a set drawn with the seed. A saved profile without it keeps its fonts. */
  hostFonts?: boolean;
  /** With hostFonts, for profiles made after 0.52: the longer font list (FULL_FONTS in electron/hostfonts.ts). A profile made
   *  with 0.52 has hostFonts alone and keeps the first list. */
  hostFontsFull?: boolean;
  /** r60: true = --fingerprint-noise-per-profile (one canvas/WebGL noise seed per profile, not per site). */
  noisePerProfile?: boolean;
  /** Persona schema (--fingerprint-schema, as the SDK's personaSchema): 10 for a profile made since 0.57 (schema 9 with
   * more NVIDIA graphics cards and the real share of screens without a taskbar); 9 for one made by 0.49 to 0.56 (the machine
   * model re-weighted on real Windows, macOS and Linux traffic, persona service gen-156-s9b+); 8 for one made by 0.42.9
   * to 0.48.x (Windows re-weight, gen-156-s8b+); missing = the service default (7). A saved profile keeps what it has,
   * so its screen, memory and touch never change. A --fingerprint-schema in Extra flags wins. */
  personaSchema?: number;
  /** --fingerprint-storage-quota in MEGABYTES (navigator.storage.estimate().quota). A tiny value
   *  reads as incognito / a test machine; set a realistic on-disk value (e.g. 250000 ≈ 244 GB). */
  storageQuota?: number;

  // ---- canvas bridge (advanced; needs a real-GPU bridge host) ----
  /** --canvas-bridge-url: forward canvas/WebGL rendering to a remote real-GPU host
   *  ("ws://host:port/path") so the pixel readback matches the claimed GPU. Unset = render locally. */
  canvasBridgeUrl?: string;
  /** --canvas-bridge-auth: bridge HTTP Basic credentials, "user:secret". */
  canvasBridgeAuth?: string;
  /** --canvas-bridge-mode: per-origin policy. Every bridged readback is a network round-trip on
   *  the renderer thread (itself a timing signal), so restrict bridging to the origins that
   *  actually score canvas coherence. */
  canvasBridgeMode?: "off" | "all" | "allow" | "deny";
  /** --canvas-bridge-allow: eTLD+1 list bridged when mode="allow". */
  canvasBridgeAllow?: string[];
  /** --canvas-bridge-deny: eTLD+1 list NOT bridged when mode="deny". */
  canvasBridgeDeny?: string[];
  /** --canvas-bridge-fallback: cold cache-miss behaviour — "block" (default) stalls for the
   *  bridge, "local" never stalls and renders locally. */
  canvasBridgeFallback?: "block" | "local";

  // ---- captured fingerprint (clearcote-profiles) ----
  /** Filename (in the app's fingerprints dir) or absolute path of a captured real-machine
   *  profile to load via --fingerprint-profile. Its fields override the seed-derived persona;
   *  absent fields fall back to the --fingerprint seed. Import one or pick from the library. */
  fingerprintProfile?: string;
  /** Cached summary of the captured profile, for display in the UI. */
  fingerprintProfileMeta?: FingerprintMeta;

  // ---- portable profile (engine 151 r14+) ----
  /** --portable-profile: keep the cookie encryption key INSIDE the profile folder so it can be
   *  copied to another machine with sessions intact. Everything else in a user-data-dir already
   *  moves by copying the folder; cookies do not, because they are sealed with a key the OS holds
   *  for the machine that created them. Trade-off: the cookie DB is then effectively unencrypted
   *  at rest. Ignored when `encryptionKey` is set. */
  portableProfile?: boolean;
  /** --profile-encryption-key: supply the cookie key yourself so NO key material is written to
   *  disk. The stronger form of `portableProfile` — it wins when both are set. */
  encryptionKey?: string;

  // ---- Widevine / EME ----
  /** Fetch Google's Widevine CDM and seed it into this profile. Clearcote is fully open source, so
   *  it compiles the EME plumbing but cannot bundle Google's proprietary CDM — while every profile
   *  claims the "Google Chrome" brand by default, and Google's build always ships the CDM. A
   *  browser asserting that brand and then rejecting `com.widevine.alpha` contradicts itself in one
   *  property lookup. Opting in downloads the CDM once from Google's own component server (the same
   *  place real Chrome gets it), verifies its SHA-256, and shares it across profiles.
   *  Auto / On / Off since 0.42.5 (src/lib/widevineSetting.ts): "auto" and the old `true` are Auto,
   *  "on" always seeds; "off", a missing value and the old `false` never do (the old checkbox stored
   *  nothing when unticked). Auto stays off on a Windows/macOS
   *  host while the engine sends the licence request with a clear client id (builds before r63). */
  widevine?: boolean | "auto" | "on" | "off";

  // ---- shader dialect (engine 151 r15+) ----
  /** CLEARCOTE_SHADER_DIALECT (an env var, not a switch — the code lives in the GPU process).
   *  "hlsl" re-translates shaders for getTranslatedShaderSource() so a Windows persona on a LINUX
   *  host does not answer with the Vulkan backend's SPIR-V while advertising a Direct3D11
   *  renderer. Off by default; rendering is unaffected either way, and it is a no-op on a Windows
   *  host. */
  shaderDialect?: "hlsl";

  // ---- network ----
  /** --socks5-udp: relay WebRTC's UDP through the SOCKS5 proxy rather than letting it go direct.
   *  Off by default. Only meaningful for a socks5:// proxy, and most residential vendors refuse
   *  the UDP command — when they do, the browser falls back to its normal behaviour. */
  socks5Udp?: boolean;
  /** --transparent-proxy (engine 152 r22+): through a proxy, send `Connection` instead of
   *  `Proxy-Connection` on plain-HTTP requests and report proxied connection timing like a reused
   *  connection. Only meaningful with a proxy, so it is emitted only when one is set. */
  transparentProxy?: boolean;
  /** Block third-party cookies. Off by default: third-party cookies are allowed, as stock Chrome
   *  allows them. On emits --block-third-party-cookies (engine 154 r36+, where allowing is also the
   *  engine's own default); off emits --allow-third-party-cookies, which 152 r22 to r35 need because
   *  their de-Googled base blocked by default. */
  blockThirdPartyCookies?: boolean;
  /** Proxy as a single string: "scheme://user:pass@host:port" (auth optional), e.g.
   *  "http://user:pass@host:8080" or "socks5://user:pass@host:1080". Authenticated http/https go
   *  through a local auth-injecting relay; authenticated SOCKS5 is authenticated by the engine
   *  itself via --socks5-credentials (151 r14+ — stock Chromium cannot do it at all). */
  proxy?: string;

  // ---- launch ----
  /** Extra raw chrome flags appended verbatim. */
  extraArgs?: string[];

  // ---- bookkeeping ----
  createdAt: string; // ISO 8601
  updatedAt: string; // ISO 8601
  lastLaunchedAt?: string; // ISO 8601
  /** A page the browser opens at launch (http/https only — see fpargs.ts startUrlArg). */
  startUrl?: string;
  /** The proxy's exit location as last looked up, for the card. `proxy` is the proxy it was
   *  measured for (scheme host:port, no credentials): a changed proxy makes it stale. */
  lastGeo?: LastGeo;
  /** Resolved persistent user-data-dir (default: profiles/<id>/userdata). */
  userDataDir?: string;
  /** Running this profile on Clearcote's servers instead of this PC: where its traffic leaves, whether
   *  its cookies are kept between cloud sessions, a traffic cap. See electron/cloudbody.ts. */
  cloud?: CloudOptions;
  /** Values a task run on this profile fills in: a goal saying "Log in as {{email}}" types this
   *  profile's `email`. A secret one is never shown, logged, exported or sent to Jet's model; it is
   *  typed only (electron/jetslots.ts). */
  vars?: ProfileVar[];
  /** The account's 2FA secret (base32, or an otpauth:// link): its code shows live on the profile, and a task types
   *  the code of the moment through {{otp}} (electron/totp.ts). Secret: left out of exports unless asked for. */
  totp?: string;
  /** In a team: false keeps this profile's cookies and site data on each computer (electron/team/logins.ts). */
  teamLogins?: boolean;
  /** Extension IDs to load, from the copies kept under Extensions (electron/extensions.ts). */
  extensions?: string[];
}

/** Summary of a captured fingerprint profile, cached on the Profile for display. */
export interface FingerprintMeta {
  label?: string;
  renderer?: string;
  cores?: number;
  memory?: number;
  screen?: string;
  screenWidth?: number;
  screenHeight?: number;
  /** Set when the captured display is too small to contain a real browser window — the window
   *  would be larger than the screen it claims to sit on, which no real machine can produce.
   *  Computed by screenGuardWarning() (re-exported above). */
  screenWarning?: string;
  source?: "file" | "library";
}

/** Normalize a profile's proxy to a single string (accepts the legacy {server,username,password}
 *  object so old saved profiles still display/edit). Pure — usable in the renderer. */
export function proxyString(p: unknown): string {
  if (!p) return "";
  if (typeof p === "string") return p;
  const o = p as { server?: string; username?: string; password?: string };
  if (!o.server) return "";
  try {
    const u = new URL(/:\/\//.test(o.server) ? o.server : `http://${o.server}`);
    if (o.username) u.username = o.username;
    if (o.password) u.password = o.password;
    return u.toString();
  } catch {
    return o.server || "";
  }
}

/** A proxy string with the password removed (for export / display). Pure. */
export function redactProxyString(p: unknown): string {
  const s = proxyString(p);
  if (!s) return "";
  try {
    const u = new URL(/:\/\//.test(s) ? s : `http://${s}`);
    u.password = "";
    return u.toString();
  } catch {
    return s;
  }
}

/** Resolve `tlsProfile` to the concrete `--fingerprint-tls-profile` value the ENGINE accepts,
 *  or null (emit no switch → native TLS). Thin wrapper over the shared resolver so callers can
 *  keep passing a whole Profile. */
export function resolveTlsProfile(p: Profile): string | null {
  return resolveTls(p.tlsProfile, p.brandVersion);
}

/**
 * The chrome.exe command line a profile WOULD produce, for display in the UI.
 *
 * The fingerprint switches come from the same shared builder the real launcher uses
 * (electron/fpargs.ts), so what the user sees here is what actually gets spawned. Only the
 * deliberately-different bits are local: secrets are redacted, and the captured fingerprint
 * profile shows a human-readable placeholder instead of ~50 KB of gzip+base64.
 *
 * Two things the preview cannot know and the launcher can: the real host OS (used to default
 * `--fingerprint-platform`) and the donor languages inside a captured profile. Both are cosmetic
 * here; the launcher supplies the real values.
 */
export function profileToArgs(p: Profile, opts: Pick<FpArgsOptions, "engineMajor" | "hostPlatform" | "hostHardware"> = {}): string[] {
  const args = fingerprintArgs(p as FpInput, {
    redactSecrets: true,
    // The engine major the editor resolved (src/lib/engineBuild.ts engineMajor), for the switches that follow a
    // Chrome version. Unknown leaves them out, as the launch does.
    engineMajor: opts.engineMajor,
    hostPlatform: opts.hostPlatform,
    hostHardware: opts.hostHardware,
    // Without a proxy the launcher sends this computer's timezone; the preview runs on the same computer.
    hostTimezone: p.proxy?.trim() ? undefined : hostTimezone(),
    encodeProfile: (ref) => `<gzip+base64 of ${p.fingerprintProfileMeta?.label || ref}>`,
    encodeHostFonts: () => "<gzip+base64 of the Windows and Office font list>",
  });
  // Same builder the launcher uses, so the preview shows the real credential handling: an
  // authenticated SOCKS5 proxy gets its --socks5-credentials switch here too (password masked),
  // instead of the preview quietly implying the credentials go nowhere.
  args.push(...proxyArgs(parseProxy(p.proxy), { redactSecrets: true, socks5Udp: p.socks5Udp, transparentProxy: p.transparentProxy }));
  if (p.userDataDir) args.push(`--user-data-dir=${p.userDataDir}`);
  args.push(...proxyEgressArgs(!!parseProxy(p.proxy), p.extraArgs));
  if (p.extraArgs?.length) args.push(...p.extraArgs);
  // Last, exactly as the launcher does (electron/launcher.ts buildArgs).
  const url = startUrlArg(p.startUrl);
  if (url) args.push(url);
  return mergeFeatureFlags(args);
}

/** Environment variables the launch sets, for display beside the command line. Not switches: the
 *  shader dialect is read by the GPU process, which never receives the fingerprint switches. */
export function profileToEnv(p: Profile): Record<string, string> {
  return p.shaderDialect ? { [SHADER_DIALECT_ENV]: p.shaderDialect } : {};
}

/** One named value for task runs (see Profile.vars). */
export interface ProfileVar {
  key: string;
  value: string;
  secret?: boolean;
}

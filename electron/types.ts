// Electron-side types. Kept self-contained (decoupled from the renderer's
// src/types/profile.ts) so the electron build has no cross-rootDir imports.
// The two shapes are intentionally identical — see PLAN.md.
import type { UdpVerdict } from "./proxycheck";

import type { CloudOptions } from "./cloudbody";

export interface Profile {
  id: string;
  name: string;
  notes?: string;
  tags?: string[];
  group?: string;
  fingerprint: string;
  /** Browser build to launch: "latest" (default — newest of your tier: Pro→150, free→149),
   *  a major ("150" / "149"), an exact version ("150.0.7871.114"), or a REVISION-pinned PRO build
   *  ("150.0.7871.114-r10", or just "r10"). PRO builds need a license key; resolved against the
   *  public /api/v1/versions catalog. Explicit binaries in Settings win.
   *
   *  Pin a revision for reproducible runs: "latest" and a bare major both follow the current PRO
   *  pin, which moves under you when a rebuild ships. */
  browserVersion?: string;
  /** "firefox": the Firefox-based browser (electron/firefox.ts). */
  browser?: "chrome" | "firefox";
  platform?: string;
  platformVersion?: string;
  brand?: string;
  brandVersion?: string;
  /** --fingerprint-tls-profile: "match-persona" (default, follows brandVersion) | "native" |
   *  "chrome-<major>". Resolved to a concrete chrome-<major> in the launcher (the engine ignores
   *  the "match-persona" abstraction). */
  tlsProfile?: string;
  gpuVendor?: string;
  gpuRenderer?: string;
  hardwareConcurrency?: number;

  // ---- native metadata overrides (flag > persona > real; safe to spoof individually) ----
  /** --fingerprint-device-memory: navigator.deviceMemory in GB (spec-clamps to 8). */
  deviceMemory?: number;
  /** --fingerprint-screen-width. NOTE: spoofing screen dimensions is a reliable block trigger on
   *  strict anti-bots (a faked screen can't be reconciled with the real render surface), so it is
   *  opt-in and NOT part of lightStealth. Best when the host's real display matches. */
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
  /** --fingerprint-max-touch-points (0 on a mouse-only desktop; 0 is a real value, not "unset"). */
  maxTouchPoints?: number;
  /** "This computer": show this computer's screen ("screen"), or its screen, touch points and display language
   *  ("all"), instead of the persona's generated values. For one identity per real desktop; unset = generated.
   *  Read from the operating system at launch (electron/realcomputer.ts); values the profile sets itself win, and the
   *  languages follow the proxy's exit when the profile has a proxy with geoip on. */
  realComputer?: "screen" | "all";
  /** Light-stealth preset: spoof a coherent, seed-derived bundle of the metadata axes that survive
   *  strict anti-bot checks (hardwareConcurrency, deviceMemory, colorDepth, devicePixelRatio,
   *  maxTouchPoints) via the NATIVE override switches only — and deliberately emit NO --fingerprint,
   *  so the persona machinery / farbling never engages. Rendering, TLS and the real Chrome version
   *  are untouched. An explicit field wins over the preset. */
  lightStealth?: boolean;

  timezone?: string;
  acceptLanguage?: string;
  location?: string;
  webrtcIp?: string;
  /** WebRTC host-candidate mDNS concealment. Real Chrome hides local host candidates behind an
   *  `<uuid>.local` name; that is the default here too, so only "off" emits anything (Chromium's
   *  own kWebRtcHideLocalIpsWithMdns feature flag). "off" re-exposes the LAN IP to every page. */
  webrtcMdns?: "on" | "off";
  geoip?: boolean;
  /** --disable-gpu-fingerprint: report the host's real GPU instead of a spoofed one. */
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
  /** Per-eTLD+1 farbling noise; default on. false → --disable-fingerprint-noise. */
  fingerprintNoise?: boolean;
  /** false → --disable-gpu-string-spoof: report the REAL WebGL vendor/renderer and change nothing
   *  else. The GPU-string half of disableGpuFingerprint, for a host that rasterises in software.
   *  Note navigator.gpu still follows the wide flag. Inert before 150 r12. */
  gpuStringSpoof?: boolean;
  /** false → --disable-canvas-noise: unfarble 2D canvas readback (getImageData, toDataURL) only,
   *  leaving WebGL readPixels and every other surface noised. Inert before 150 r12. */
  canvasNoise?: boolean;
  /** "on" / "off" → --fingerprint-bluetooth: what navigator.bluetooth.getAvailability() answers. Unset = the persona decides. */
  bluetooth?: "on" | "off";
  /** r70: false → --disable-webgl-noise: unfarble WebGL readback only, canvas 2D stays noised. */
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
  /** --fingerprint-storage-quota in MB (navigator.storage.estimate().quota). */
  storageQuota?: number;
  /** --canvas-bridge-url: forward canvas/WebGL to a remote real-GPU host (ws://host:port/path). */
  canvasBridgeUrl?: string;
  /** --canvas-bridge-auth: bridge HTTP Basic credentials, "user:secret". */
  canvasBridgeAuth?: string;
  /** --canvas-bridge-mode: per-origin policy. Restrict bridging to the origins where canvas
   *  coherence is actually scored — every bridged readback is a network round-trip on the
   *  renderer thread, which is itself a timing signal. */
  canvasBridgeMode?: "off" | "all" | "allow" | "deny";
  /** --canvas-bridge-allow: eTLD+1 list bridged when mode="allow". */
  canvasBridgeAllow?: string[];
  /** --canvas-bridge-deny: eTLD+1 list NOT bridged when mode="deny". */
  canvasBridgeDeny?: string[];
  /** --canvas-bridge-fallback: cold cache-miss behaviour. "block" (default) stalls for the
   *  bridge; "local" never stalls and renders locally instead. */
  canvasBridgeFallback?: "block" | "local";
  /** Filename (in the fingerprints dir) or absolute path of a captured clearcote-profile to load
   *  via --fingerprint-profile. When set, its fields override the seed-derived persona. */
  fingerprintProfile?: string;
  /** Cached summary of the captured profile, for display. */
  fingerprintProfileMeta?: FingerprintMeta;
  /** Keep the cookie encryption key WITH the profile so the folder is portable between machines
   *  (--portable-profile). Cookies are otherwise sealed with an OS-held, machine-bound key, so a
   *  copied profile loses every session. The cookie DB is then effectively unencrypted at rest.
   *  Needs engine 151 r14+. Ignored when `encryptionKey` is set. */
  portableProfile?: boolean;
  /** --profile-encryption-key: supply the cookie encryption key yourself, so no key material is
   *  written to disk at all. The stronger form of `portableProfile`; wins when both are set. */
  encryptionKey?: string;
  /** Fetch Google's Widevine CDM and seed it into this profile, so EME/DRM works and the browser
   *  stops contradicting its own "Google Chrome" brand (Google's build ships the CDM; this
   *  open-source one cannot bundle it). Downloaded once from Google's component server, SHA-256
   *  verified, then shared by every profile that opts in.
   *  Auto / On / Off since 0.42.5: "auto" and the old `true` are Auto (on unless the engine sends
   *  the licence request with a clear client id on a Windows/macOS host, i.e. before r63), "on" always
   *  seeds, "off", a missing value and the old `false` never do (the old checkbox stored nothing when unticked). See electron/widevine.ts widevineSetting/widevineDecision. */
  widevine?: boolean | "auto" | "on" | "off";
  /** CLEARCOTE_SHADER_DIALECT: re-translate shaders to HLSL for getTranslatedShaderSource() so a
   *  Windows persona on a LINUX host does not answer with the Vulkan backend's SPIR-V while
   *  claiming a Direct3D11 renderer. Off unless asked for; needs engine 151 r15+. */
  shaderDialect?: "hlsl";
  /** Relay WebRTC's UDP through the SOCKS5 proxy too, instead of letting it go direct
   *  (--socks5-udp). Off by default, and only meaningful for a socks5:// proxy. Most residential
   *  vendors REFUSE the UDP command, in which case the browser falls back silently — so this is
   *  worth enabling only against a proxy you know relays UDP. */
  socks5Udp?: boolean;
  /** --transparent-proxy (152 r22+): hide the proxy from request headers and connection timing.
   *  Emitted only when the profile has a proxy. */
  transparentProxy?: boolean;
  /** Block third-party cookies (--block-third-party-cookies, 154 r36+). Off by default: they are
   *  allowed, as stock Chrome allows them (--allow-third-party-cookies for 152 r22 to r35). */
  blockThirdPartyCookies?: boolean;
  /** Proxy as a single string: "scheme://user:pass@host:port" (auth optional), e.g.
   *  "http://user:pass@host:8080" or "socks5://user:pass@host:1080". Authenticated http/https
   *  proxies are served to the browser via a local auth-injecting relay; authenticated SOCKS5 goes
   *  to the engine's own --socks5-credentials (151 r14+). See electron/proxy.ts. */
  proxy?: string;
  extraArgs?: string[];
  createdAt: string;
  updatedAt: string;
  lastLaunchedAt?: string;
  /** A page the browser opens at launch (http/https only — see fpargs.ts startUrlArg). */
  startUrl?: string;
  /** The proxy's exit location as last looked up, for the card. `proxy` is the proxy it was
   *  measured for (scheme host:port, no credentials): a changed proxy makes it stale. */
  lastGeo?: LastGeo;
  userDataDir?: string;
  /** In a team: false keeps this profile's cookies and site data on each computer; anything else shares them
   *  with it (electron/team/logins.ts). Without a team it means nothing. */
  teamLogins?: boolean;
  /** Running this profile on Clearcote's servers instead of this PC (electron/cloudbody.ts). */
  cloud?: CloudOptions;
  /** Values a task run on this profile fills in: a goal saying "Log in as {{email}}" types this
   *  profile's `email`. A secret one is never shown, logged, exported or sent to Jet's model; it is
   *  typed only (electron/jetslots.ts). */
  vars?: ProfileVar[];
  /** The account's 2FA secret (base32, or an otpauth:// link): its code shows live on the profile, and a task types
   *  the code of the moment through {{otp}} (electron/totp.ts). Secret: left out of exports unless asked for. */
  totp?: string;
  /** Extension IDs to load, from the copies kept under Extensions (electron/extensions.ts). */
  extensions?: string[];
}

export interface FingerprintMeta {
  label?: string;
  renderer?: string;
  cores?: number;
  memory?: number;
  screen?: string;
  screenWidth?: number;
  screenHeight?: number;
  /** Set when the captured display is too small to contain a real browser window — the window
   *  would be larger than the screen it claims to sit on, an impossible geometry. See
   *  screenGuardWarning() in electron/fpargs.ts. */
  screenWarning?: string;
  source?: "file" | "library";
}

export interface FpImportResult {
  ok: boolean;
  file?: string;
  meta?: FingerprintMeta;
  error?: string;
}

export interface LibraryProfile {
  name: string;
  downloadUrl: string;
  /** Set when the indexed screen size is below the guard floor — lets the picker warn (or filter)
   *  BEFORE downloading a capture that would produce impossible window geometry. */
  /** hardwareConcurrency and deviceMemory (GB) the capture reports, from the index. */
  cores?: number;
  memory?: number;
  screenWarning?: string;
  /** From the curated clearcote-profiles index.json (when available) — pick one whose GPU vendor
   *  matches your host so the imported GPU stays coherent with the host's real render. */
  gpuVendor?: string;
  gpuFamily?: string;
  renderer?: string;
  screen?: string;
  /** From the full device library (electron/fullLibrary.ts), kept on this computer, not the curated samples. */
  full?: boolean;
  /** Set on a higher-risk capture (electron/vinyzu.ts riskOf): no graphics card, a virtual machine, old graphics. */
  risk?: "no-gpu" | "vm" | "unusual" | "old-gpu" | "likely-vm";
  /** The virtual machine a "vm" capture ran in. */
  vm?: "vmware" | "virtualbox" | "parallels" | "other";
}

export interface FpListResult {
  ok: boolean;
  profiles?: LibraryProfile[];
  error?: string;
}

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

export interface Settings {
  binaryPath?: string;
  theme?: "dark" | "light";
  /** PRO license key (`cc_lic_...`). When set, launches use the license-gated PRO
   *  browser (auto-downloaded) + check out a floating-concurrency slot. Empty =
   *  free mode (no backend contact, free binary). */
  licenseKey?: string;
  /** Override the license backend base URL (default clearcotelabs.com). */
  licenseApiBase?: string;
  /** Check GitHub for a newer release of THIS app every time it starts, and suggest upgrading. On
   *  unless turned off: a user sitting on an old build has no other way to learn a fix shipped, and
   *  the engine already updates itself while the app that drives it cannot. It contacts
   *  api.github.com, which the Settings copy says out loud rather than leaving it invisible. */
  updateCheck?: boolean;
  /** ISO timestamp of the last check, so a restart does not re-check. */
  lastUpdateCheck?: string;
  /** No longer read: a per-version skip was replaced by suggesting on every start, with the
   *  Settings switch (updateCheck) as the remembered opt-out. Kept so older settings files parse. */
  skippedVersion?: string;
  /** The plan the licence service last reported for licenseKey ("free", "pro"…). Owned by the main
   *  process — written on a lease or a licence check, cleared when the key changes — so the header
   *  can name the plan without a network round-trip. */
  lastPlan?: string;
  /** Closing the window while browsers run: ask, keep running in the tray, or close them and quit. */
  closeBehavior?: "ask" | "tray" | "quit";
  /** Remove cached builds nothing needs once a newer one is downloaded. On unless turned off. */
  autoPruneBuilds?: boolean;
  /** Seed Chrome's certificate revocation list (CRLSet) into every profile and hold the first tab until it is
   *  live (electron/crlset.ts). On unless turned off: the engine never receives one by itself, so without it
   *  certificates Chrome has revoked are still accepted. Fetched from update.googleapis.com every 6 h. */
  crlset?: boolean;
  /** Window size/position at last close, restored on start when it is still on a screen. */
  window?: { x: number; y: number; width: number; height: number; maximized?: boolean };
  /** The account's API key (`cc_live_...`) for running profiles in the cloud. Separate from the licence
   *  key: the licence runs browsers on this PC, the API key pays for browsers on Clearcote's servers.
   *  Sent only to the cloud API, only when a cloud session is started, checked or followed. */
  cloudApiKey?: string;
  /** Override the cloud API address (default https://www.clearcotelabs.com; CLEARCOTE_API_URL wins). */
  cloudApiBase?: string;
  /** Profile templates — owned by the renderer (src/lib/templates.ts), stored here as given. */
  templates?: Record<string, unknown>[];
  /** Open a local DevTools endpoint on every launch, so the SDK, Playwright or Jet can drive the window
   *  (electron/devtools.ts). Off unless turned on: while a profile runs, any program on this PC can use it.
   *  Running a task on profiles turns it on for those launches only. */
  automation?: boolean;
  /** How to start Jet for "Run a task": a command line, e.g. `clearcote-jet` or
   *  `C:\Python312\python.exe -m clearcote_jet.cli`. Empty = `clearcote-jet` from PATH. */
  jetCommand?: string;
  /** Key for Jet's decision model (TYPESAFE_API_KEY). Only needed to learn a task; replays use no model. */
  jetApiKey?: string;
  /** Run-a-task defaults: how many profiles at once, and the random wait between starts (seconds). */
  syncConcurrency?: number;
  syncStaggerSec?: [number, number];
}

export interface LaunchResult {
  ok: boolean;
  pid?: number;
  error?: string;
  /** Machine-readable reason, when the failing layer gave one (e.g. CONCURRENCY_LIMIT_EXCEEDED). */
  code?: string;
  /** True when this launch used the PRO (license-gated) binary + a leased run-token. */
  pro?: boolean;
  /** Non-fatal problems with an otherwise successful launch — an option that will silently do
   *  nothing (a switch the resolved build predates), or geoip failing to resolve. */
  warnings?: string[];
  /** Relay UDP on: whether the session's first UDP association, made before the launch, got
   *  through. The launch message reports it, so nothing has to test UDP again afterwards. */
  udp?: UdpVerdict;
  udpDetail?: string;
  /** Launched with automation: the local DevTools endpoint (http://127.0.0.1:<port>). */
  cdp?: string;
}

/** Streamed to the renderer while a launch downloads the browser build (first use of a version).
 *  `id` is the profile being launched; `pct` 0–100; sizes in MB. Not emitted for a cached build. */
export interface DownloadProgress {
  id: string;
  version: string;
  pct: number;
  seenMB: number;
  totalMB: number;
}

export interface LicenseStatus {
  ok: boolean;
  plan?: string;
  used?: number;
  limit?: number;
  error?: string;
  code?: string;
}

export interface GeoResult {
  ok: boolean;
  ip?: string;
  country?: string;
  countryCode?: string;
  timezone?: string;
  lat?: number;
  lon?: number;
  acceptLanguage?: string;
  error?: string;
}

export interface ExportResult {
  ok: boolean;
  path?: string;
  count?: number;
}

export interface ImportResult {
  ok: boolean;
  count?: number;
  /** Imported under a new id because theirs was unusable or already taken (never overwritten). */
  renamed?: number;
  error?: string;
}

/** One named value for task runs (see Profile.vars). */
export interface ProfileVar {
  key: string;
  value: string;
  secret?: boolean;
}

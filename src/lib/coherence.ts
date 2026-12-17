// Coherence rules — the contradictions a page can read off a profile.
//
// WHY THIS EXISTS. The app already knew about several of these and mentioned each one beside its
// own field, where you saw it only if you happened to scroll there. That left the question this
// product exists to answer — is this identity self-consistent? — with no single place that answers
// it. Collecting them here turns scattered footnotes into a checkable list, and lets the editor
// deep-link from an issue to the field that caused it.
//
// A rule earns its place by being TRUE, decidable from the profile alone, and actionable. Anything
// needing a network round-trip (does the timezone match the proxy's real exit?) belongs to the geo
// resolve button, not here — a rule that cannot decide would cry wolf on every profile.
//
// PURE: no React, no `node:` imports. The editor renders these live; tests exercise them directly.

import { isAuthenticatedSocks, parseProxy } from "../../electron/proxyargs";
import { openHardware, realCardWithPersona } from "../../electron/fpargs";
import { webglNoiseStandsAlone } from "./engineBuild";
import { claimedVendor, VENDOR_LABEL, type HostGpuVendor } from "./gpuPicker";
import { t, tx } from "./i18n";
import { autoHeldBack, widevineSetting } from "./widevineSetting";

export type Severity = "error" | "warn";

export interface Issue {
  /** Stable id, so a rule can be suppressed or tested by name. */
  id: string;
  severity: Severity;
  /** The field key to navigate to. Must exist in src/lib/fields.ts. */
  field: string;
  /** One sentence, in the user's terms, naming the contradiction. */
  message: string;
  /** What to do about it. */
  fix: string;
}

export interface CoherenceContext {
  /** Resolved browser major for the profile's selected version, when known. Undefined for an
   *  explicit binary or an unresolved catalog — version-gated rules then stay quiet rather than
   *  guessing, exactly as the launcher does. */
  major?: number;
  /** The OS actually running the binary. */
  hostPlatform?: "windows" | "linux" | "macos";
  /** Warning text from the captured profile's screen guard, when the import flagged one. */
  capturedScreenWarning?: string;
  /** The maker of the GPU driving this machine's display (electron/hostgpu.ts). "unknown" or
   *  absent keeps the cross-vendor rule quiet rather than guessing. */
  hostGpuVendor?: HostGpuVendor;
  /** PRO rebuild the profile launches ("r36" -> 36), when known (src/lib/engineBuild.ts). The
   *  major cannot tell 154 r35 from 154 r36. */
  revision?: number;
  /** Tier of the build the profile launches, when known: "free" is the open build. */
  tier?: "free" | "pro";
  /** This machine's display in CSS pixels, as a browser with no screen override reports it. */
  hostScreen?: { width: number; height: number; availWidth?: number; availHeight?: number; devicePixelRatio?: number };
}

/** Engine major that implements --socks5-credentials and --portable-profile (r14) and the shader
 *  dialect (r15). Kept here so the rules read declaratively; mirrors electron/proxyargs.ts. */
export const MIN_MAJOR_151 = 151;

/** Engine major that carries --allow-third-party-cookies and --transparent-proxy (152 r22, patch 989).
 *  --block-third-party-cookies arrived in 154 r36, where allowing became the default. */
export const MIN_MAJOR_152 = 152;

/** PRO rebuild from which a typed screen reaches the CSS media queries as well as screen.*: 154 r36
 *  resolves both from one place (pro-r36-screen-flag-css-device) and stops Windows headless from
 *  rescaling the screen by the pixel ratio a second time (pro-r36-win-headless-dpr-screen-info).
 *  The open build never got either. */
export const MIN_REVISION_SCREEN_CSS = 36;
/** The major r36 shipped on. Every build of an older major predates the fix. */
export const MIN_MAJOR_SCREEN_CSS = 154;

/** True when the build this profile launches reports a typed screen to the CSS media queries too,
 *  false when it reports it to screen.* only, undefined when the build cannot be told. */
export function typedScreenReachesCss(ctx: CoherenceContext): boolean | undefined {
  if (ctx.tier === "free") return false;
  if (ctx.revision !== undefined) return ctx.revision >= MIN_REVISION_SCREEN_CSS;
  if (ctx.major !== undefined && ctx.major < MIN_MAJOR_SCREEN_CSS) return false;
  return undefined;
}

const SCREEN_FIELDS = [
  ["screenWidth", "width"],
  ["screenHeight", "height"],
  ["availWidth", "availWidth"],
  ["availHeight", "availHeight"],
] as const;

/** True when the typed screen fields are this machine's display. A field left empty takes the
 *  real display only with nothing else supplying a screen: a seed or capture fills it from the
 *  persona, and Light stealth rescales the real one by its own pixel ratio, so with either of
 *  those all four have to be typed. */
function typedScreenIsHost(
  profile: Record<string, unknown>,
  host: CoherenceContext["hostScreen"],
  emptyIsHost: boolean,
): boolean {
  if (!host) return false;
  return SCREEN_FIELDS.every(([key, hostKey]) =>
    isSet(profile[key]) ? Number(profile[key]) === host[hostKey] : emptyIsHost,
  );
}

/** MEASURED on 151 r16, so no rule guards it: the engine enforces Chromium's own deviceMemory
 *  rules itself. Asked for 1 it reports 2, for 6 it reports 4, and for 64 or 128 it reports 32 --
 *  power-of-two quantization plus the desktop [2, 32] clamp (Android [1, 8]). A value outside the
 *  range is corrected rather than leaked, so flagging one here would tell the user a profile is
 *  broken when the browser handles it. The editor still offers a closed list, to save anyone the
 *  confusion of typing 64 and reading 32. */

const isSet = (v: unknown): boolean =>
  v !== undefined && v !== null && v !== "" && v !== false && !(Array.isArray(v) && v.length === 0);

/** True when this profile claims the Google Chrome brand — including by leaving it unset, since
 *  the launcher defaults the brand to Chrome. */
function claimsChrome(brand: unknown): boolean {
  const b = String(brand ?? "Chrome").trim().toLowerCase();
  return b === "chrome" || b === "google chrome";
}

/**
 * Every contradiction on this profile, worst first.
 *
 * `profile` is loose on purpose: the editor passes its in-progress draft, which may hold partial
 * values mid-edit, and tests pass fragments.
 */
export function coherenceIssues(
  profile: Record<string, unknown>,
  ctx: CoherenceContext = {},
): Issue[] {
  const out: Issue[] = [];
  const proxy = parseProxy(profile.proxy);

  // ── The Google Chrome brand commits you to Google's CDM ────────────────────
  // Google's branded build ships Widevine on both desktop platforms, so a browser asserting that
  // brand, implementing EME, and then rejecting com.widevine.alpha describes a browser Google does
  // not make. One property lookup, no reference data needed.
  // Widevine is Auto / On / Off (src/lib/widevineSetting.ts). Off is the contradiction above. Auto on a
  // Windows/macOS host with a build before r63 is held back on purpose: that build's CDM sends its licence
  // request with a clear client id, which a page can read too; r63 encrypts it and Auto turns DRM on again.
  const wvSetting = widevineSetting(profile.widevine);
  if (claimsChrome(profile.brand) && wvSetting === "off") {
    out.push({
      id: "chrome-brand-without-widevine",
      severity: "error",
      field: "widevine",
      message:
        t('This profile reports the "Google Chrome" brand but seeds no Widevine CDM, which Google\'s build always ships.'),
      fix: t("Enable Widevine (DRM) in Session, or set the brand to Chromium — which is what this build honestly is."),
    });
  }
  if (wvSetting === "auto" && autoHeldBack(ctx) === true) {
    out.push({
      id: "widevine-auto-held-back",
      severity: "warn",
      field: "widevine",
      message: t("Widevine (DRM) stays off with this browser build: it sends the DRM licence request with a clear client id, which pages can read on Windows and macOS."),
      fix: t("Nothing to do: builds from r63 encrypt it, as Chrome does, and Auto turns DRM on again. Choose On if a site needs DRM now."),
    });
  }

  // ── An authenticated SOCKS5 proxy needs the engine that can authenticate ───
  // Stock Chromium cannot do RFC 1929 at all; the engine gained it in 151 r14. On an older build
  // the credentials cannot be carried and every connection is refused, which looks like a bad proxy.
  if (proxy && isAuthenticatedSocks(proxy) && ctx.major !== undefined && ctx.major < MIN_MAJOR_151) {
    out.push({
      id: "socks5-auth-needs-151",
      severity: "error",
      field: "browserVersion",
      message: t("An authenticated SOCKS5 proxy needs Clearcote {need} (r14+); build {major} cannot authenticate to one and will fail to load pages.", { need: MIN_MAJOR_151, major: String(ctx.major) }),
      fix: t("Set the browser version to {need}, or use an http/https proxy instead.", { need: MIN_MAJOR_151 }),
    });
  }

  // ── A proxy moves the IP, not the position ────────────────────────────────
  if (proxy && !profile.geoip && !isSet(profile.location)) {
    out.push({
      id: "proxy-without-geolocation",
      severity: "warn",
      field: "geoip",
      message:
        t("A proxy is set but no geolocation is — the Geolocation API will report this machine's real position, not the proxy's region."),
      fix: t("Turn on geoip to fill it from the proxy's exit region at launch, or set a geolocation by hand."),
    });
  }

  // ── A hand-typed screen ───────────────────────────────────────────────────
  // Before 154 r36 (measured on r35, CR-RBBFHS, CR-KUDD3V): with a seed or a captured fingerprint,
  // screen.width takes the typed value but the CSS media queries (device-width/height) keep the
  // persona's screen, so a page reads two different screens whenever the typed size differs from
  // the one the seed drew. Matching this PC's monitor does not help. Light stealth fails the same
  // way through its pixel ratio, which rescales the CSS screen. r36 reports the typed size to both
  // (SESSION-CONTEXT/186: those cases FAIL on r35, PASS on r36), so there, as with none of the three
  // on any build, the remaining risk is a screen that is not this machine's, and typing this
  // machine's own display is fine. With the build unknown the pre-r36 warning stays, said as one:
  // its advice, leave the fields empty, is right on both sides.
  const screenSpoofed = isSet(profile.screenWidth) || isSet(profile.screenHeight);
  const screenSource = profile.lightStealth
    ? tx("Light stealth")
    : isSet(profile.fingerprintProfile)
      ? tx("the captured fingerprint")
      : isSet(profile.fingerprint)
        ? tx("the seed")
        : null;
  const reachesCss = typedScreenReachesCss(ctx);
  if (screenSpoofed && screenSource && reachesCss !== true) {
    const source = t(screenSource);
    const fix =
      screenSource === "Light stealth"
        ? t("Leave the four screen fields empty: Light stealth keeps the real screen, which is coherent.")
        : t("Leave the four screen fields empty: the seed or capture supplies a screen that agrees with itself. For a particular size, try other seeds.");
    out.push({
      id: "screen-spoofed-by-hand",
      severity: "warn",
      field: "screenWidth",
      message:
        reachesCss === false
          ? t("A typed screen size can disagree with the screen CSS media queries report while {source} is active, so a page reads two different screens. Typing your own monitor's size does not avoid it.", { source })
          : t("On builds before {major} r{revision}, a typed screen size can disagree with the screen CSS media queries report while {source} is active, so a page reads two different screens. Typing your own monitor's size does not avoid it.", { major: MIN_MAJOR_SCREEN_CSS, revision: MIN_REVISION_SCREEN_CSS, source }),
      fix:
        reachesCss === false && ctx.tier !== "free"
          ? t("{fix} {major} r{revision} and newer report the typed size to both.", { fix, major: MIN_MAJOR_SCREEN_CSS, revision: MIN_REVISION_SCREEN_CSS })
          : fix,
    });
  } else if (screenSpoofed && !typedScreenIsHost(profile, ctx.hostScreen, screenSource === null)) {
    out.push({
      id: "screen-spoofed-by-hand",
      severity: "warn",
      field: "screenWidth",
      message:
        t("Screen dimensions are spoofed by hand. A faked screen cannot be reconciled with the real window and render surface, which strict anti-bots check."),
      fix:
        screenSource === null
          ? t("Set it only when it matches this host's real display, or leave it empty so the real screen is reported.")
          : screenSource === "Light stealth"
            ? t("Type all four to match this host's real display, or leave them empty so Light stealth reports the real screen.")
            : t("Type all four to match this host's real display, or leave them empty so {source} supplies the screen.", { source: t(screenSource) }),
    });
  }

  // ── A typed screen whose pixel ratio still comes from the persona ─────────
  // The screen switches leave devicePixelRatio to the seed, capture or Light stealth row, so a typed
  // 1920 × 1080 can come out at a laptop persona's 1.25: a 2400 × 1350 panel no monitor ships, which
  // the audit flags (measured on r54, 2026-10-29). With none of the three the real ratio is reported
  // next to the real screen, which fits.
  if (screenSpoofed && screenSource && !isSet(profile.devicePixelRatio)) {
    out.push({
      id: "screen-without-pixel-ratio",
      severity: "warn",
      field: "devicePixelRatio",
      message: t("The screen size is typed but the pixel ratio is not, so {source} still picks it. A typed screen at another display's ratio describes a panel no monitor has.", { source: t(screenSource) }),
      fix: t("Set Pixel ratio as well (“Use this display” fills both from this display), or empty the screen fields."),
    });
  }

  // ── Transparent proxy describes how the browser talks to a proxy ──────────
  if (profile.transparentProxy && !proxy) {
    out.push({
      id: "transparent-proxy-without-proxy",
      severity: "warn",
      field: "transparentProxy",
      message: t("Transparent proxy is on but this profile has no proxy, so the setting does nothing."),
      fix: t("Add a proxy, or turn Transparent proxy off."),
    });
  }

  // ── A switch the engine gained in 152 r22 ─────────────────────────────────
  // Older builds ignore it, so the profile would claim a behaviour it does not get. The revision
  // inside 152 cannot be told from the major alone; this catches the wrong-major case, as the other
  // version rules here do. (Third-party cookies have no rule: allowing them is not something the
  // profile asks for any more, and a build that cannot allow them blocks, as it always did.)
  if (ctx.major !== undefined && ctx.major < MIN_MAJOR_152) {
    if (profile.transparentProxy && proxy) {
      out.push({
        id: "transparent-proxy-needs-152",
        severity: "warn",
        field: "transparentProxy",
        message: t("Transparent proxy needs Clearcote {need} (r22+); build {major} ignores it.", { need: MIN_MAJOR_152, major: String(ctx.major) }),
        fix: t("Set the browser version to {need} or newer.", { need: MIN_MAJOR_152 }),
      });
    }
  }

  // ── A capture taken on a display too small to hold a browser window ───────
  if (ctx.capturedScreenWarning) {
    out.push({
      id: "captured-screen-too-small",
      severity: "warn",
      field: "fingerprintProfile",
      message:
        t("This capture was taken on a display too small to contain a normal browser window, so the window would be larger than the screen it claims to sit on."),
      fix: t("Pick a capture from a larger display, or set an explicit smaller window size."),
    });
  }

  // ── The bridge renders elsewhere; the real-GPU switch reports here ────────
  if (isSet(profile.canvasBridgeUrl) && profile.disableGpuFingerprint) {
    out.push({
      id: "bridge-vs-real-gpu",
      severity: "warn",
      field: "disableGpuFingerprint",
      message:
        t("The canvas bridge and the real-GPU switch are both on: pixels come from the remote host while the GPU strings come from this one, so they describe different machines."),
      fix: t("Turn off the real GPU when bridging, so the reported GPU and the rendered pixels agree."),
    });
  }

  // ── A GPU claim from another maker than the real card ────────────────────
  // The strings say which card; the driver says what it can do (limits, extensions, precision),
  // and the driver is the real one. A claim from another maker is falsifiable in a few WebGL
  // calls. Quiet when the host is unknown, when nothing is claimed, and under "use real GPU",
  // where the strings are not applied at all.
  const host = ctx.hostGpuVendor;
  const claimed = profile.disableGpuFingerprint ? null : claimedVendor(profile);
  if (claimed && host && host !== "unknown" && claimed !== host) {
    out.push({
      id: "gpu-claim-cross-vendor",
      severity: "warn",
      field: "gpuModel",
      message:
        t("GPU claim does not match this machine's GPU maker; driver limits follow the real GPU, so a cross-vendor claim is falsifiable."),
      fix: t("Pick a model from the {vendor} group — this machine's GPU maker — or leave the GPU model on the persona default.", { vendor: VENDOR_LABEL[host] }),
    });
  }

  // ── This computer's card with a drawn machine around it ───────────────────
  // "Use real GPU" ticked before 0.54 left the threads and memory to the persona, which drew them for another card
  // (a customer: an RTX 4070 next to 4 threads and 8 GB). Such a profile keeps them, so the editor says it once here.
  if (realCardWithPersona(profile) && !profile.realGpuHardware && !isSet(profile.canvasBridgeUrl) && openHardware(profile).length) {
    out.push({
      id: "real-gpu-persona-hardware",
      severity: "warn",
      field: "disableGpuFingerprint",
      message: t("This profile shows this computer's graphics card, but the CPU cores and memory were drawn for another card and may not fit it."),
      fix: t("Untick and tick “Use real GPU” to use this computer's cores and memory, or set them under Hardware. Sites where this profile is signed in will then see different hardware."),
    });
  }

  // ── A narrow switch under a broad one that already covers it ──────────────
  // Not wrong, just pointless: the wide switch already reports the real GPU, so asking for the
  // string half as well says nothing extra and reads as a setting that did not take.
  if (profile.disableGpuFingerprint && profile.gpuStringSpoof === false) {
    out.push({
      id: "gpu-strings-under-real-gpu",
      severity: "warn",
      field: "gpuStringSpoof",
      message:
        t("Turning off “Spoof GPU strings” is redundant here — “use real GPU” already reports the real vendor and renderer, along with everything else."),
      fix: t("Turn off the wide switch if you only wanted the strings, or leave this one on."),
    });
  }
  if (profile.fingerprintNoise === false && profile.canvasNoise === false) {
    out.push({
      id: "canvas-noise-under-noise-off",
      severity: "warn",
      field: "canvasNoise",
      message: t("Noise is already off, so switching canvas 2D noise off as well changes nothing."),
      fix: t("Turn Noise back on if you only wanted the 2D canvas without noise."),
    });
  }
  // Canvas 2D noise off with WebGL noise on: before r76 one way to read a WebGL picture keeps noise and another has none
  // (src/lib/engineBuild.ts). The editor turns both off together on those builds; this catches a saved profile.
  if (!webglNoiseStandsAlone(ctx) && profile.fingerprintNoise !== false && profile.canvasNoise === false && profile.webglNoise !== false) {
    out.push({
      id: "canvas-noise-off-webgl-on",
      severity: "warn",
      field: "webglNoise",
      message: t("Canvas 2D noise is off but WebGL noise is on, so a WebGL picture read one way has noise and read another way has none. A page can compare the two."),
      fix: t("Turn WebGL noise off too, or turn Canvas 2D noise back on."),
    });
  }
  if (profile.fingerprintNoise === false && profile.webglNoise === false) {
    out.push({
      id: "webgl-noise-under-noise-off",
      severity: "warn",
      field: "webglNoise",
      message: t("Noise is already off, so switching WebGL noise off as well changes nothing."),
      fix: t("Turn Noise back on if you only wanted WebGL without noise."),
    });
  }

  // ── Options that will silently do nothing ─────────────────────────────────
  if ((profile.bluetooth === "on" || profile.bluetooth === "off") && String(profile.platform ?? "").toLowerCase() === "linux") {
    out.push({
      id: "bluetooth-on-linux",
      severity: "warn",
      field: "bluetooth",
      message: t("The Bluetooth setting has no effect on a Linux profile: Chrome on Linux has no Web Bluetooth, so a page has nothing to ask."),
      fix: t("Set it back to the persona default."),
    });
  }
  if (profile.shaderDialect && ctx.hostPlatform === "windows") {
    out.push({
      id: "shader-dialect-on-windows",
      severity: "warn",
      field: "shaderDialect",
      message:
        t("The HLSL shader dialect has no effect on a Windows host — ANGLE's D3D11 backend already reports HLSL."),
      fix: t("Leave it off here. It is for running a Windows persona on a Linux host."),
    });
  } else if (profile.shaderDialect && ctx.major !== undefined && ctx.major < MIN_MAJOR_151) {
    out.push({
      id: "shader-dialect-needs-151",
      severity: "warn",
      field: "shaderDialect",
      message: t("The HLSL shader dialect needs Clearcote {need} (r15+); build {major} ignores it.", { need: MIN_MAJOR_151, major: String(ctx.major) }),
      fix: t("Set the browser version to {need}.", { need: MIN_MAJOR_151 }),
    });
  }

  if (profile.portableProfile && ctx.major !== undefined && ctx.major < MIN_MAJOR_151) {
    out.push({
      id: "portable-profile-needs-151",
      severity: "warn",
      field: "portableProfile",
      message: t("A portable profile needs Clearcote {need} (r14+); build {major} ignores it, so cookies stay machine-bound.", { need: MIN_MAJOR_151, major: String(ctx.major) }),
      fix: t("Set the browser version to {need}.", { need: MIN_MAJOR_151 }),
    });
  }

  // ── UDP relaying only means something for a SOCKS5 proxy ─────────────────
  // Two silent no-ops worth naming. On an http/https proxy the switch does nothing at all; and
  // even on socks5, most residential vendors refuse the UDP command, in which case the browser
  // falls back with nothing to see. The second is not decidable from the profile, so it is stated
  // as a caveat rather than asserted as a fault.
  if (profile.socks5Udp && !/^socks5/i.test(String(profile.proxy ?? ""))) {
    out.push({
      id: "udp-relay-without-socks5",
      severity: "warn",
      field: "socks5Udp",
      message:
        t("UDP relaying is on but this profile has no SOCKS5 proxy, so the setting does nothing — an http/https proxy cannot carry UDP."),
      fix: t("Use a socks5:// proxy, or turn UDP relaying off so the profile does not claim something it is not doing."),
    });
  }

  // ── Light stealth deliberately emits no persona ───────────────────────────
  // A captured profile is loaded through --fingerprint-profile, which still applies, but the seed
  // persona it is meant to refine is gone. Two identity sources, one switched off.
  if (profile.lightStealth && isSet(profile.fingerprintProfile)) {
    out.push({
      id: "light-stealth-with-capture",
      severity: "warn",
      field: "lightStealth",
      message:
        t("Light stealth emits no persona, but a captured fingerprint is also set — the capture's values apply while the persona they were meant to refine does not."),
      fix: t("Use one or the other: light stealth for a narrow metadata-only surface, or a captured profile for a full identity."),
    });
  }

  // ── A mobile persona with a desktop screen ────────────────────────────────
  if (String(profile.platform) === "android" && isSet(profile.maxTouchPoints) && Number(profile.maxTouchPoints) === 0) {
    out.push({
      id: "android-without-touch",
      severity: "warn",
      field: "maxTouchPoints",
      message: t("The platform is Android but touch points are set to 0 — a phone with no touchscreen."),
      fix: t("Leave touch points unset so the mobile persona supplies them, or set a realistic value such as 5."),
    });
  }

  // ── macOS ─────────────────────────────────────────────────────────────────
  // On a Mac the browser draws text with the Mac's own fonts whatever the persona claims, so another
  // OS's persona reports a font list and text metrics no real machine of that OS has. A capture taken
  // on that OS supplies its fonts and metrics, as in the SDK's platform-host-fonts rule. An unset
  // platform launches as the host's own (the launcher's default), which is coherent.
  const claimedPlatform = isSet(profile.platform) ? String(profile.platform) : undefined;
  if (ctx.hostPlatform === "macos" && claimedPlatform && claimedPlatform !== "macos" && !isSet(profile.fingerprintProfile)) {
    out.push({
      id: "persona-platform-on-mac",
      severity: "warn",
      field: "platform",
      message: t("This is a Mac, so the browser's fonts and text measurements are macOS's own, but the persona claims {platform} — a mismatch any font check reads.", { platform: claimedPlatform }),
      fix: t("Set Platform to macos on a Mac, or import a fingerprint captured on {platform}.", { platform: claimedPlatform }),
    });
  }
  // The GPU model table has Windows (Direct3D) and Linux (OpenGL) strings only. A macOS persona with
  // a Direct3D renderer describes a Mac that does not exist: macOS draws through Metal.
  const renderer = String(profile.gpuRenderer ?? "").toLowerCase();
  if (claimedPlatform === "macos" && !profile.disableGpuFingerprint && /direct3d|\bd3d/.test(renderer)) {
    out.push({
      id: "gpu-direct3d-on-macos",
      severity: "warn",
      field: "gpuModel",
      message: t("The persona is macOS but its GPU renderer is a Direct3D string — macOS draws through Metal, never Direct3D."),
      fix: t("Set the GPU model back to Persona default, or enter a Metal renderer under Custom…."),
    });
  }

  // Errors first, then warnings; stable within each band so the list does not reshuffle as you type.
  return [...out.filter((i) => i.severity === "error"), ...out.filter((i) => i.severity === "warn")];
}

/**
 * Should adding a proxy switch geoip on for the user?
 *
 * True only on the TRANSITION where a profile first gains a proxy while geoip is off and no
 * location was set by hand. Deliberately not "is this profile currently incoherent" — that is the
 * `proxy-without-geolocation` rule's job, and answering it here would flip the toggle back on every
 * time someone deliberately turned it off, which is a fight the user should win.
 *
 * The two mechanisms are complementary: this one corrects new intent as it is expressed, the rule
 * warns about state that already exists (a saved profile from before the default changed, or a
 * deliberate choice worth a second look). Silently rewriting a stored profile on open is neither.
 */
export function shouldAutoEnableGeoip(
  profile: { proxy?: unknown; geoip?: unknown; location?: unknown },
  nextProxy: string | undefined,
): boolean {
  const gained = !profile.proxy && !!nextProxy;
  return gained && !profile.geoip && !isSet(profile.location);
}

/** Convenience for the header chip. */
export function coherenceSummary(issues: Issue[]): { errors: number; warnings: number; ok: boolean } {
  const errors = issues.filter((i) => i.severity === "error").length;
  return { errors, warnings: issues.length - errors, ok: issues.length === 0 };
}

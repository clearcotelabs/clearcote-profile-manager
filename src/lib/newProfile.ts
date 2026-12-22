// What a profile made with "New profile" starts with. Kept out of app/page.tsx so the defaults are
// testable: each one exists because a customer found the profile wrong without it.

import type { Platform, Profile } from "@/types/profile";

/** `platform` is the persona's OS: Windows unless the caller says otherwise — the app passes
 *  "macos" on a Mac (src/lib/host.ts defaultPersonaPlatform). */
export function newProfile(seed: string, now: string, platform: Platform = "windows"): Profile {
  return {
    id: "",
    name: "",
    fingerprint: seed,
    platform,
    // geoip ON. It only does anything once a proxy is set, and when one IS set, matching the
    // persona's timezone/language/position to the proxy's exit region is what everyone wants — the
    // off-by-default version shipped a profile that looked configured while the Geolocation API
    // quietly kept reporting the real position, which is exactly how a customer found it.
    geoip: true,
    // Widevine Auto (src/lib/widevineSetting.ts): on, as the Chrome brand needs (CR-KUDD3V), except on a
    // Windows/macOS host while the engine sends the licence request with a clear client id (builds before
    // r63), where the launcher holds it back and says so. Stored as "auto": a missing value means Off.
    widevine: "auto",
    // Noise per profile ON for a new profile (0.42.8): one canvas/WebGL result on every site, as one real
    // computer gives, instead of a different one per site, which a widget embedded on many sites can compare.
    // A saved profile keeps what it has (missing = per site), so its canvas never changes under it.
    noisePerProfile: true,
    // Persona schema 10 for a new profile (since 0.57; 9 from 0.49, 8 from 0.42.9): schema 9 with more NVIDIA graphics
    // cards in the shares real Windows computers show, and no taskbar on about 3 % instead of 11 %. 9 is the machine model re-weighted on real Windows,
    // macOS and Linux traffic (threads, memory, screens, GPU mix, audio rates, macOS versions). A saved profile keeps
    // what it has (9, 8, or missing = 7), so its machine never changes.
    personaSchema: 10,
    // No touch screen on a new Windows profile (0.50): r73 gives a touch persona 10 touch points but no touch events,
    // which a page can tell (9 of 9 touch profiles, SC 358, 2026-12-10); 6 of 300 new profiles drew touch. Sent as
    // 0 touch points at launch unless "Touch points" or "This computer" says otherwise. A saved profile keeps its touch.
    // Its fonts are the Windows and Office fonts this computer has (electron/hostfonts.ts): the seed's own set could
    // leave some of them out (SC 363). A saved profile keeps its fonts.
    ...(platform === "windows" ? { noPersonaTouch: true, hostFonts: true, hostFontsFull: true } : {}),
    // Never more CPU threads than this computer has (0.54): a page that times parallel work measures the computer, so
    // a profile saying 32 on a 24-thread CPU reads as 32 with the speed of 24 (electron/persona.ts threadsCap). Of 300
    // new Windows profiles, 22 % drew more than 16 threads. A saved profile keeps its count.
    hostThreadsCap: true,
    // Not the same computer as another profile here (0.55): checked at the first start, when the persona is known
    // (electron/lookalike.ts). A saved profile is never reseeded.
    avoidLookalike: true,
    createdAt: now,
    updatedAt: now,
  };
}

/** A copy of another profile's settings under a new seed, with an empty data folder (Duplicate, a template): a new
 *  identity, so it shows this computer's fonts like any new Windows profile, also when its source is older than that,
 *  and with "Use real GPU" on this computer's cores and memory (withCheck in src/lib/fields.ts). Like any new profile
 *  it never shows more CPU threads than this computer has (hostThreadsCap). */
export function withNewFonts<
  T extends { platform?: Platform; hostFonts?: boolean; hostFontsFull?: boolean; disableGpuFingerprint?: boolean; realGpuHardware?: boolean; hostThreadsCap?: boolean; avoidLookalike?: boolean },
>(p: T): T {
  const q = { ...(p.disableGpuFingerprint ? { ...p, realGpuHardware: true } : p), hostThreadsCap: true, avoidLookalike: true };
  return (q.platform ?? "windows") === "windows" ? { ...q, hostFonts: true, hostFontsFull: true } : q;
}

// Which browser opens a profile: the Chromium-based Clearcote, or the one based on Firefox (Pro, Windows).

import type { Profile } from "@/types/profile";

export type BrowserKind = "chrome" | "firefox";

export const browserKind = (p: Pick<Profile, "browser">): BrowserKind => (p.browser === "firefox" ? "firefox" : "chrome");

/** The settings a Firefox profile has. The rest are switches of the Chromium build, so the editor does not show them. */
const FIREFOX_KEYS = new Set([
  "name", "proxy", "fingerprint", "tags", "group", "notes", "vars", "totp", "timezone", "acceptLanguage", "location", "startUrl", "userDataDir",
]);

export const fitsBrowser = (kind: BrowserKind, key: string): boolean => kind === "chrome" || FIREFOX_KEYS.has(key);

/** Cookies and fingerprint of one browser mean nothing to the other, so the choice is fixed once it has run. */
export const browserFixed = (p: Pick<Profile, "lastLaunchedAt">): boolean => !!p.lastLaunchedAt;

/** The profile with another browser. Firefox shows a Windows computer and takes no captured fingerprint. */
export function withBrowser(p: Profile, kind: BrowserKind): Profile {
  if (kind === "chrome") return { ...p, browser: undefined };
  return { ...p, browser: "firefox", platform: "windows", fingerprintProfile: undefined, fingerprintProfileMeta: undefined };
}

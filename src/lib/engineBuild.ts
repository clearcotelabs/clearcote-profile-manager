// Which engine build a profile launches, as far as the editor can tell without launching it.
//
// Some coherence rules hold only before an engine fix (a typed screen that the CSS media queries
// ignored, fixed in 154 r36), and a bare major cannot say which side of it a build is on. The
// editor has three best-effort sources: the profile's own version selection, the PRO revisions the
// licence can download (electron/catalog.ts fetchProRevisions; the download route lists the current
// build first), and what "Latest" resolves to for this licence (electron/launchTarget.ts). What it
// cannot pin down stays undefined, so a rule can tell "an older build" from "don't know".
//
// Mirrors electron/catalog.ts resolveVersion and the route's selector order. PURE: the editor and
// the tests call it directly.

export interface EngineBuild {
  /** PRO rebuild number ("154.0.8037.57-r36" -> 36), when known. */
  revision?: number;
  /** "free" is the open build, which never carries the PRO-only fixes. */
  tier?: "free" | "pro";
}

export interface EngineBuildSources {
  /** listRevisions(): published PRO selectors, the current build first. "(preview)" marks a
   *  preview-channel build, which a stable selection never resolves to. [] without a licence key,
   *  on the free plan (the route refuses to list) or offline. */
  revisions?: readonly string[];
  /** listVersions(): the public catalog for this OS. */
  versions?: readonly { major: number; version: string; tier: "free" | "pro" }[];
  /** launchTarget(): "custom" means an explicit binary runs whatever the profile asks for. Its major is what
   *  "Latest" resolves to for this licence (managed), or the explicit binary's own (custom), when known. */
  target?: { mode: string; licensed?: boolean; major?: number } | null;
}

/** PRO rebuild from which every way to read a WebGL picture follows the WebGL noise box alone. Measured on 3 seeds with
 *  Canvas 2D noise off and WebGL noise on: r73 disagrees through drawImage and createImageBitmap, r74 still through
 *  createImageBitmap, r76 nowhere (2026-12-17). */
export const MIN_REVISION_WEBGL_NOISE_ALONE = 76;

/** True when Canvas 2D noise can be off with WebGL noise on without a page seeing two versions of one WebGL picture. False
 *  also when the build cannot be told: the caller then keeps the two together, which is right on every build. */
export function webglNoiseStandsAlone(build: EngineBuild): boolean {
  return build.tier !== "free" && (build.revision ?? 0) >= MIN_REVISION_WEBGL_NOISE_ALONE;
}

interface ListedRevision {
  version: string;
  major: number;
  revision: number;
}

/** "154.0.8037.57-r36" -> its parts; null for a preview build or anything else. */
export function parseRevisionSelector(sel: string): ListedRevision | null {
  const m = /^((\d+)(?:\.\d+)*)-r(\d+)$/.exec(sel.trim().toLowerCase());
  return m ? { version: m[1], major: Number(m[2]), revision: Number(m[3]) } : null;
}

export function engineBuild(browserVersion: string | undefined, src: EngineBuildSources = {}): EngineBuild {
  // An explicit binary wins for every profile (electron/launcher.ts), so its build is unknowable.
  if (src.target?.mode === "custom") return {};

  const raw = (browserVersion ?? "").trim().toLowerCase();
  const listed = (src.revisions ?? []).map(parseRevisionSelector).filter((r): r is ListedRevision => r !== null);

  // A revision pin names its build: "154.0.8037.57-r36", or a bare "r36".
  const pin = /^(?:.*-)?r(\d+)$/.exec(raw);
  if (pin) return { revision: Number(pin[1]), tier: "pro" };

  if (raw === "" || raw === "latest" || raw === "auto") {
    // Only a licence lists revisions, and a licensed "Latest" is the route's current build.
    if (listed.length) return { revision: listed[0].revision, tier: "pro" };
    // No key at all: "Latest" is the newest open build.
    if (src.target?.mode === "managed" && src.target.licensed === false) return { tier: "free" };
    return {};
  }

  // A major or an exact version follows the newest revision of it, which the route lists first.
  const isMajor = /^\d+$/.test(raw);
  const rev = listed.find((r) => (isMajor ? String(r.major) === raw : r.version === raw));
  if (rev) return { revision: rev.revision, tier: "pro" };
  const cat = src.versions?.find((v) => (isMajor ? String(v.major) === raw : v.version.toLowerCase() === raw));
  return cat ? { tier: cat.tier } : {};
}

/**
 * The Chromium major a launch of this profile runs, as far as the editor can tell, so the argument preview shows the
 * version-gated switches the launch sends (electron/fpargs.ts chromeSeedEnableArgs). Mirrors the launcher: an
 * explicit binary wins with the major read from its files (electron/enginemajor.ts); otherwise the selection
 * resolves like electron/catalog.ts resolveVersion. Undefined when the editor cannot know: an explicit binary whose
 * files name no version, "Latest" while the catalog is unreachable (the launch may then fall back to a dev build),
 * or a bare revision pin with no catalog. The preview then leaves those switches out, as the launch does when it
 * cannot tell either.
 */
export function engineMajor(browserVersion: string | undefined, src: EngineBuildSources = {}): number | undefined {
  const positive = (n: number | undefined) => (n && n > 0 ? n : undefined);
  if (src.target?.mode === "custom") return positive(src.target.major);

  const raw = (browserVersion ?? "").trim().toLowerCase();
  const rev = /^(?:(.*)-)?r\d+$/.exec(raw);
  const w = rev ? (rev[1] ?? "") : raw;

  if (w === "" || w === "latest" || w === "auto") {
    // A bare revision pin is the newest PRO build at that revision.
    if (rev) {
      const pro = (src.versions ?? []).filter((v) => v.tier === "pro").map((v) => v.major);
      if (pro.length) return Math.max(...pro);
      const listed = (src.revisions ?? []).map(parseRevisionSelector).find((r) => r !== null);
      return listed?.major;
    }
    return src.target?.mode === "managed" ? positive(src.target.major) : undefined;
  }

  // A major ("159") or an exact version ("159.0.8154.59") names its own major.
  const m = /^(\d+)(?:\.\d+)*$/.exec(w);
  return m ? positive(Number(m[1])) : undefined;
}

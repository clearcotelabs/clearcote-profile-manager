// The engine major where the catalog does not give one: a binary picked by path (electron/enginemajor.ts, the SDK's
// engineMajorFromExe) and the editor's argument preview (src/lib/engineBuild.ts engineMajor). Both feed the
// version-gated switches, of which gpc (--enable-blink-features=GlobalPrivacyControl, 159+, Windows claim) is one, so
// the preview shows what the launch sends.

import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { engineMajorFromExe } from "../electron/enginemajor";
import { engineMajor } from "../src/lib/engineBuild";
import { profileToArgs, type Profile } from "../src/types/profile";

const ROOT = fs.mkdtempSync(path.join(os.tmpdir(), "ccpm-enginemajor-"));
vi.mock("electron", () => ({ app: { getPath: () => ROOT } }));

const GPC = "--enable-blink-features=GlobalPrivacyControl";

/** A folder holding chrome.exe and the given neighbours (a name ending in "/" is a folder). */
function binIn(name: string, neighbours: string[]): string {
  const dir = path.join(ROOT, name);
  fs.mkdirSync(dir, { recursive: true });
  const bin = path.join(dir, "chrome.exe");
  fs.writeFileSync(bin, "");
  for (const n of neighbours) {
    if (n.endsWith("/")) fs.mkdirSync(path.join(dir, n), { recursive: true });
    else fs.writeFileSync(path.join(dir, n), "");
  }
  return bin;
}

afterAll(() => {
  try {
    fs.rmSync(ROOT, { recursive: true, force: true });
  } catch {
    /* best-effort */
  }
});

describe("engineMajorFromExe", () => {
  it("reads <version>.manifest next to chrome.exe, as a Clearcote Windows build has", () => {
    expect(engineMajorFromExe(binIn("manifest", ["159.0.8154.59.manifest", "chrome.dll"]))).toBe(159);
  });
  it("reads a <version> folder, as Chrome itself keeps", () => {
    expect(engineMajorFromExe(binIn("folder", ["158.0.8127.36/", "locales/"]))).toBe(158);
  });
  it("takes the highest when an older version was left beside the new one", () => {
    expect(engineMajorFromExe(binIn("two", ["158.0.8127.36/", "159.0.8154.59/"]))).toBe(159);
  });
  it("falls back to a pro-<version> cache folder in the path", () => {
    const bin = binIn(path.join("cache", "pro-159.0.8154.59-r73", "win-x64"), []);
    expect(engineMajorFromExe(bin)).toBe(159);
    // The folder need not exist for the path rule.
    expect(engineMajorFromExe("/nowhere/cache/pro-158.0.8127.36/chrome")).toBe(158);
  });
  it("stays undefined when nothing names a version", () => {
    expect(engineMajorFromExe(binIn("plain", ["chrome.dll", "1.2.manifest", "locales/"]))).toBeUndefined();
    expect(engineMajorFromExe("/nowhere/v0.1.0-pre.26/chrome")).toBeUndefined();
    expect(engineMajorFromExe(undefined)).toBeUndefined();
    expect(engineMajorFromExe("")).toBeUndefined();
  });
});

describe("resolveBrowserBinary: an explicit binary carries its own major", () => {
  let launcher: typeof import("../electron/launcher");
  beforeAll(async () => {
    delete process.env.CLEARCOTE_BINARY;
    launcher = await import("../electron/launcher");
  });
  it("159 from its manifest, and the launch then sends gpc for a Windows claim", async () => {
    const bin = binIn("explicit-159", ["159.0.8154.59.manifest"]);
    const r = await launcher.resolveBrowserBinary({ id: "p", name: "p" } as never, { binaryPath: bin } as never);
    expect(r).toEqual({ path: bin, tier: "explicit", major: 159 });
    const args = launcher.buildArgs({ id: "p", name: "p", fingerprint: "s1", platform: "windows" } as never, "C:/udd", r.major);
    expect(args).toContain(GPC);
  });
  it("undefined when it names none, and then no gpc", async () => {
    const bin = binIn("explicit-unknown", []);
    const r = await launcher.resolveBrowserBinary({ id: "p", name: "p" } as never, { binaryPath: bin } as never);
    expect(r).toEqual({ path: bin, tier: "explicit", major: undefined });
    const args = launcher.buildArgs({ id: "p", name: "p", fingerprint: "s1", platform: "windows" } as never, "C:/udd", r.major);
    expect(args.some((a) => a.includes("GlobalPrivacyControl"))).toBe(false);
  });
});

describe("engineMajor (the editor's argument preview)", () => {
  const versions = [
    { major: 149, version: "149.0.7827.114", tier: "free" as const },
    { major: 159, version: "159.0.8154.59", tier: "pro" as const },
    { major: 158, version: "158.0.8127.36", tier: "pro" as const },
  ];
  const revisions = ["159.0.8154.59-r73", "158.0.8127.36-r68"];

  it("an explicit binary wins for every selection, with the major read from its files", () => {
    expect(engineMajor("158", { target: { mode: "custom", major: 159 } })).toBe(159);
    expect(engineMajor("latest", { target: { mode: "custom", major: 159 } })).toBe(159);
  });
  it("an explicit binary whose files name no version is unknown, whatever the profile asks for", () => {
    expect(engineMajor("159", { target: { mode: "custom" } })).toBeUndefined();
  });
  it("Latest is what the launch target resolved for this licence", () => {
    for (const v of [undefined, "", "latest", "Auto"]) {
      expect(engineMajor(v, { target: { mode: "managed", licensed: true, major: 159 } })).toBe(159);
    }
  });
  it("Latest offline or before the target is known stays unknown (the launch may fall back to a dev build)", () => {
    expect(engineMajor("latest", { target: { mode: "offline", licensed: true } })).toBeUndefined();
    expect(engineMajor("latest", { target: null })).toBeUndefined();
    expect(engineMajor("latest")).toBeUndefined();
  });
  it("a major, an exact version or a revision pin names its own major", () => {
    expect(engineMajor("159")).toBe(159);
    expect(engineMajor("158.0.8127.36")).toBe(158);
    expect(engineMajor("159.0.8154.59-r73")).toBe(159);
  });
  it("a bare revision pin is the newest PRO build", () => {
    expect(engineMajor("r73", { versions })).toBe(159);
    expect(engineMajor("r73", { revisions })).toBe(159);
    expect(engineMajor("r73")).toBeUndefined();
  });
  it("anything else stays unknown", () => {
    expect(engineMajor("nightly")).toBeUndefined();
  });
});

describe("profileToArgs shows the gpc switch the launch sends", () => {
  const base = { id: "p1", name: "p1", fingerprint: "s1", platform: "windows", createdAt: "", updatedAt: "" } as unknown as Profile;
  it("with a known 159 engine and a Windows claim", () => {
    expect(profileToArgs(base, { engineMajor: 159 })).toContain(GPC);
  });
  it("not for 158, an unknown engine, or a claim not measured yet", () => {
    expect(profileToArgs(base, { engineMajor: 158 }).some((a) => a.includes("GlobalPrivacyControl"))).toBe(false);
    expect(profileToArgs(base).some((a) => a.includes("GlobalPrivacyControl"))).toBe(false);
    expect(profileToArgs({ ...base, platform: "macos" } as Profile, { engineMajor: 159 }).some((a) => a.includes("GlobalPrivacyControl"))).toBe(false);
  });
  it("the same gpc switch as the launcher for the same engine", async () => {
    const { buildArgs } = await import("../electron/launcher");
    const gpc = (a: string[]) => a.filter((x) => x.includes("GlobalPrivacyControl"));
    for (const major of [158, 159, undefined]) {
      expect(gpc(profileToArgs(base, { engineMajor: major }))).toEqual(gpc(buildArgs(base as never, "C:/udd", major)));
    }
  });
});

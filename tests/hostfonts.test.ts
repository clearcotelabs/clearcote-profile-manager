// A new Windows profile shows the Windows and Office fonts its computer has (SC 363, 2026-12-15): the seed's own font
// set could leave some of them out. A saved profile without the marker keeps its fonts, and so does anything that brings a font set of its own.
import { gunzipSync } from "node:zlib";
import { describe, expect, it, vi } from "vitest";
import { hostFontsJson, showsHostFonts, windowsFontList, FULL_FONTS, FULL_WINDOWS11_FONTS, WINDOWS11_FACES, WINDOWS_FONTS } from "../electron/hostfonts";
import { fingerprintArgs, type FpInput } from "../electron/fpargs";
import { selectorFromArgs } from "../electron/persona";
import { profileToArgs, type Profile } from "../src/types/profile";
import { newProfile, withNewFonts } from "../src/lib/newProfile";
import { profilesFromProxyList } from "../src/lib/bulkCreate";
import { applyTemplate, profileFromTemplate, templateFromProfile } from "../src/lib/templates";
import { localOnlySettings } from "../electron/cloudbody";

vi.mock("electron", () => ({ app: { getPath: () => "", getVersion: () => "0", isPackaged: false }, shell: {}, dialog: {} }));

const SWITCH = "--fingerprint-profile=";
const NOW = "2026-12-16T00:00:00Z";
const saved: Profile = { id: "t", name: "t", fingerprint: "seed-1", platform: "windows", createdAt: "", updatedAt: "" };
const sent = (p: Partial<Profile>, hostPlatform?: "windows" | "linux" | "macos") =>
  fingerprintArgs({ ...saved, ...p } as FpInput, { hostPlatform, encodeHostFonts: (j) => j, encodeProfile: (r) => `file:${r}` })
    .filter((a) => a.startsWith(SWITCH)).map((a) => a.slice(SWITCH.length));

describe("which profiles get this computer's fonts", () => {
  it("new Windows profiles: made in the editor or from a proxy list", () => {
    expect(newProfile("s", NOW)).toMatchObject({ hostFonts: true, hostFontsFull: true });
    expect(newProfile("s", NOW, "macos").hostFonts).toBeUndefined();
    const list = (platform?: "linux") => profilesFromProxyList("h1.example:1", { namePattern: "P {n}", geoip: true, platform }).profiles[0];
    expect(list()).toMatchObject({ hostFonts: true, hostFontsFull: true });
    expect(list("linux").hostFonts).toBeUndefined();
  });

  it("a copy or a template of an older profile, which is a new identity", () => {
    expect(withNewFonts(saved)).toMatchObject({ hostFonts: true, hostFontsFull: true });
    expect(withNewFonts({ ...saved, hostFonts: true }).hostFontsFull).toBe(true); // a copy of a 0.52 profile
    expect(withNewFonts({ ...saved, platform: undefined }).hostFonts).toBe(true);
    expect(withNewFonts({ ...saved, platform: "macos" }).hostFonts).toBeUndefined();
    expect(saved.hostFonts).toBeUndefined(); // the source itself is untouched
    const tpl = templateFromProfile(saved, { name: "T", proxy: "ask", gpu: "keep" }, NOW, "tpl-1");
    expect(tpl.base.hostFonts).toBeUndefined();
    expect(profileFromTemplate(tpl, { seed: "s2", now: NOW, number: 1 }).hostFonts).toBe(true);
    expect(applyTemplate(newProfile("s3", NOW), tpl).hostFonts).toBe(true);
    const mac = templateFromProfile({ ...saved, platform: "macos" }, { name: "M", proxy: "ask", gpu: "keep" }, NOW, "tpl-2");
    expect(profileFromTemplate(mac, { seed: "s2", now: NOW, number: 1 }).hostFonts).toBeUndefined();
  });
});

describe("the switch", () => {
  it("carries the font list and nothing else, once", () => {
    const full = { hostFonts: true, hostFontsFull: true };
    for (const p of [full, { ...full, platform: undefined }]) {
      const out = sent(p);
      expect(out).toHaveLength(1);
      expect(JSON.parse(out[0])).toEqual({ fonts: { detected: [...WINDOWS_FONTS, ...WINDOWS11_FACES, ...FULL_FONTS, ...FULL_WINDOWS11_FONTS] } });
    }
    expect(JSON.parse(sent({ ...full, platformVersion: "10.0.0" })[0]).fonts.detected).toEqual([...WINDOWS_FONTS, ...FULL_FONTS]);
  });

  it("keeps the first list for a profile made with 0.52, whose fonts must not change", () => {
    expect(JSON.parse(sent({ hostFonts: true })[0])).toEqual({ fonts: { detected: [...WINDOWS_FONTS, ...WINDOWS11_FACES] } });
    expect(JSON.parse(sent({ hostFonts: true, platformVersion: "10.0.0" })[0]).fonts.detected).toEqual([...WINDOWS_FONTS]);
    expect(sent({ hostFontsFull: true })).toEqual([]); // the second marker alone is nothing
  });

  it("leaves a saved profile, another platform or computer, and a profile with its own fonts alone", () => {
    expect(sent({})).toEqual([]);
    expect(sent({ hostFonts: false })).toEqual([]);
    for (const platform of ["macos", "linux", "android"] as const) expect(sent({ hostFonts: true, platform })).toEqual([]);
    expect(sent({ hostFonts: true }, "linux")).toEqual([]);
    expect(sent({ hostFonts: true }, "macos")).toEqual([]);
    expect(sent({ hostFonts: true, fingerprint: "" })).toEqual([]);
    expect(sent({ hostFonts: true, fingerprint: "off" })).toEqual([]);
    expect(sent({ hostFonts: true, lightStealth: true })).toEqual([]);
    expect(sent({ hostFonts: true, fingerprintProfile: "a.json" })).toEqual(["file:a.json"]);
    expect(sent({ hostFonts: true, extraArgs: [`${SWITCH}x`] })).toEqual([]); // the launcher adds the user's own
  });

  it("shows in the launch command as words, only where it is sent", () => {
    const shown = (p: Partial<Profile>, hostPlatform?: "macos") => profileToArgs({ ...saved, ...p }, { hostPlatform }).filter((a) => a.startsWith(SWITCH));
    expect(shown({ hostFonts: true })).toEqual([`${SWITCH}<gzip+base64 of the Windows and Office font list>`]);
    expect(shown({ hostFonts: true }, "macos")).toEqual([]);
    expect(shown({})).toEqual([]);
  });

  it("the launcher sends it the way the engine and the persona service read it", async () => {
    const { buildArgs } = await import("../electron/launcher");
    const args = buildArgs({ ...saved, hostFonts: true, hostFontsFull: true } as never, "C:/data");
    const value = args.filter((a) => a.startsWith(SWITCH));
    if (process.platform !== "win32") return expect(value).toEqual([]);
    expect(value).toHaveLength(1);
    expect(gunzipSync(Buffer.from(value[0].slice(SWITCH.length), "base64")).toString("utf8")).toBe(hostFontsJson());
    expect(value[0].length).toBeLessThan(4000); // rides on the command line of an engine before r51
    const s = selectorFromArgs(args);
    expect(s.profileJson).toBe(hostFontsJson());
    expect(s.sel["fingerprint-profile-sha256"]).toMatch(/^[0-9a-f]{64}$/);
    expect(s.args.some((a) => a.startsWith(SWITCH))).toBe(false);
  });
});

describe("the font list", () => {
  it("has no doubles and adds the Windows 11 fonts only to a Windows 11 claim", () => {
    expect(new Set(WINDOWS_FONTS.map((f) => f.toLowerCase())).size).toBe(WINDOWS_FONTS.length);
    expect(WINDOWS_FONTS).toHaveLength(224);
    for (const v of [undefined, "", "13.0.0", "19.0.0"]) expect(windowsFontList(v)).toHaveLength(242);
    for (const v of ["10.0.0", "0.3.0", "x"]) expect(windowsFontList(v)).toHaveLength(228);
    expect(windowsFontList(undefined, false)).toHaveLength(228);
    expect(windowsFontList("10.0.0", false)).toHaveLength(224);
    expect(new Set(windowsFontList().map((f) => f.toLowerCase())).size).toBe(242);
    expect(windowsFontList()).not.toContain("Segoe UI Variable"); // genuine Chrome on Windows 11 reports it missing
  });
});

it("is named as not used in the cloud, where the fonts are the cloud's", () => {
  expect(localOnlySettings({ ...saved, hostFonts: true } as never)).toEqual(["This computer's fonts"]);
  expect(localOnlySettings(saved as never)).toEqual([]);
  expect(showsHostFonts({ hostFonts: true, fingerprint: "s" })).toBe(true);
});

// What Google's servers switch off in every Chrome after its first session (Topics, Attribution Reporting,
// Fenced Frames) is switched off on every profile launch too, in ONE --disable-features switch.
import { describe, expect, it } from "vitest";
import { CHROME_SEED_DISABLED_FEATURES, chromeSeedArgs, chromeSeedEnableArgs, fingerprintArgs, mergeFeatureFlags, type FpInput } from "../electron/fpargs";

const ALL = "BrowsingTopics,ConversionMeasurement,FencedFrames,FencedFramesAPIChanges,FencedFramesAutomaticBeaconCredentials,FencedFramesCrossOriginAutomaticBeaconData,FencedFramesCrossOriginEventReporting,FencedFramesLocalUnpartitionedDataAccess,FencedFramesReportEventHeaderChanges,FencedFramesSrcPermissionsPolicy";
const disabled = (args: string[]) => args.filter((a) => a.startsWith("--disable-features="));

describe("chromeSeedArgs", () => {
  it("is the list measured on genuine Chrome, the SDK's own", () => {
    expect(CHROME_SEED_DISABLED_FEATURES.join(",")).toBe(ALL);
    expect(chromeSeedArgs()).toEqual([`--disable-features=${ALL}`]);
    expect(chromeSeedArgs(["--disable-features=Foo", "--lang=fi"])).toEqual([`--disable-features=${ALL}`]);
  });
  it("leaves out a feature the profile's extra flags turn on", () => {
    expect(chromeSeedArgs(["--enable-features=BrowsingTopics,Other"])[0]).toBe(`--disable-features=${ALL.replace("BrowsingTopics,", "")}`);
    expect(chromeSeedArgs(["--enable-features=FencedFrames:implementation_type/mparch"])[0]).toBe(`--disable-features=${ALL.replace(",FencedFrames,", ",")}`);
    expect(chromeSeedArgs([`--enable-features=${ALL}`])).toEqual([]);
  });
});

describe("a profile launch", () => {
  const launchArgs = (p: Partial<FpInput>) => mergeFeatureFlags([...fingerprintArgs({ fingerprint: "s1", ...p } as FpInput, { hostPlatform: "windows" }), ...(p.extraArgs ?? [])]);
  it("carries the list in one switch, on Windows and Linux personas", () => {
    for (const platform of ["windows", "linux"] as const) {
      const off = disabled(launchArgs({ platform }));
      expect(off).toHaveLength(1);
      expect(off[0]).toContain(ALL);
    }
  });
  it("keeps the profile's own disabled features next to it", () => {
    const off = disabled(launchArgs({ extraArgs: ["--disable-features=Foo"], webrtcMdns: "off" } as Partial<FpInput>));
    expect(off).toHaveLength(1);
    for (const f of ["Foo", "WebRtcHideLocalIpsWithMdns", "BrowsingTopics", "FencedFramesSrcPermissionsPolicy"]) expect(off[0]).toContain(f);
  });
  it("lets the profile turn one back on", () => {
    const args = launchArgs({ extraArgs: ["--enable-features=BrowsingTopics"] });
    expect(disabled(args)[0]).not.toContain("BrowsingTopics");
    expect(disabled(args)[0]).toContain("ConversionMeasurement");
    expect(args.find((a) => a.startsWith("--enable-features="))).toContain("BrowsingTopics");
  });
});

// What the seed switches ON in Chrome 159 (SC 358, 2026-12-10): navigator.globalPrivacyControl, 7 of 7 used profiles.
describe("chromeSeedEnableArgs (gpc)", () => {
  const GPC = "--enable-blink-features=GlobalPrivacyControl";
  it("goes out for a known engine of 159 or newer with a Windows claim", () => {
    expect(chromeSeedEnableArgs(159, "windows")).toEqual([GPC]);
    expect(chromeSeedEnableArgs(160, "Windows")).toEqual([GPC]);
  });
  it("stays off for 158 and older, an unknown engine, and claims not measured yet", () => {
    expect(chromeSeedEnableArgs(158, "windows")).toEqual([]);
    expect(chromeSeedEnableArgs(undefined, "windows")).toEqual([]);
    for (const p of ["macos", "linux", "android"]) expect(chromeSeedEnableArgs(159, p)).toEqual([]);
  });
  it("leaves it to the profile's extra flags when they name it, either way", () => {
    expect(chromeSeedEnableArgs(159, "windows", ["--enable-blink-features=GlobalPrivacyControl"])).toEqual([]);
    expect(chromeSeedEnableArgs(159, "windows", ["--disable-blink-features=Foo, GlobalPrivacyControl"])).toEqual([]);
    expect(chromeSeedEnableArgs(159, "windows", ["--enable-blink-features=Foo"])).toEqual([GPC]);
  });
  it("is sent once per launch, merged with the profile's own blink features", () => {
    const launch = (major: number | undefined, extra: string[] = []) =>
      mergeFeatureFlags([...fingerprintArgs({ fingerprint: "s1", platform: "windows", extraArgs: extra } as FpInput, { hostPlatform: "windows", engineMajor: major }), ...extra]);
    expect(launch(159).filter((a) => a.startsWith("--enable-blink-features="))).toEqual([GPC]);
    expect(launch(158).some((a) => a.includes("GlobalPrivacyControl"))).toBe(false);
    expect(launch(undefined).some((a) => a.includes("GlobalPrivacyControl"))).toBe(false);
    expect(launch(159, ["--enable-blink-features=Foo"]).filter((a) => a.startsWith("--enable-blink-features="))).toEqual(["--enable-blink-features=GlobalPrivacyControl,Foo"]);
    const userOff = launch(159, ["--disable-blink-features=GlobalPrivacyControl"]);
    expect(userOff.some((a) => a.startsWith("--enable-blink-features="))).toBe(false);
    expect(userOff).toContain("--disable-blink-features=GlobalPrivacyControl");
  });
});

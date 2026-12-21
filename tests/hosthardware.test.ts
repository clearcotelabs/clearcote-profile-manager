// "Use real GPU" shows this computer's graphics card; since 0.54 its CPU threads and memory come with it. Before, the
// persona's stayed, drawn for another card: a customer's RTX 4070 showed next to 4 threads and 8 GB.
import { describe, expect, it, vi } from "vitest";
import { fingerprintArgs, type FpInput } from "../electron/fpargs";
import { chromeDeviceMemory, hostHardware } from "../electron/hosthardware";
import { buildArgs } from "../electron/launcher";
import { coherenceIssues } from "../src/lib/coherence";
import { withCheck } from "../src/lib/fields";
import { withNewFonts } from "../src/lib/newProfile";
import { profileToArgs, type Profile } from "../src/types/profile";

vi.mock("electron", () => ({ app: { getPath: () => "", getVersion: () => "0", isPackaged: false }, shell: {}, dialog: {} }));

const GB = 1024 ** 3;
const HOST = { hardwareConcurrency: 24, deviceMemory: 32 };
const ticked = { disableGpuFingerprint: true, realGpuHardware: true };
const hw = (args: string[]) => args.filter((a) => /^--fingerprint-(hardware-concurrency|device-memory)=/.test(a)).map((a) => a.split("=")[1]);
const sent = (p: Partial<FpInput>, host: object | null = HOST) =>
  hw(fingerprintArgs({ fingerprint: "s1", platform: "windows", ...p } as FpInput, { hostPlatform: "windows", hostHardware: host ?? undefined }));

describe("this computer's threads and memory", () => {
  it("rounds memory as Chrome does: nearest power of two, 2 to 32", () => {
    expect([1, 3, 6, 7.8, 12, 15.9, 24, 31.39, 48, 64, 128].map((g) => chromeDeviceMemory(g * GB))).toEqual([2, 2, 4, 8, 8, 16, 16, 32, 32, 32, 32]);
    expect(chromeDeviceMemory(0)).toBeUndefined();
  });
  it("leaves out what cannot be read", () => {
    expect(hostHardware(0, 16 * GB)).toEqual({ hardwareConcurrency: undefined, deviceMemory: 16 });
    expect(hostHardware().hardwareConcurrency).toBeGreaterThan(0);
  });
});

describe("Use real GPU brings them to the launch", () => {
  it("sends both when the box was ticked and nothing else sets them", () => expect(sent(ticked)).toEqual(["24", "32"]));
  it("keeps a profile that had the box on before, and one without the box, as they are", () => {
    expect(sent({ disableGpuFingerprint: true })).toEqual([]);
    expect(sent({ realGpuHardware: true })).toEqual([]);
    expect(sent({})).toEqual([]);
  });
  it("lets a value on the profile or in Extra flags win, each by itself", () => {
    expect(sent({ ...ticked, hardwareConcurrency: 8 })).toEqual(["8", "32"]);
    expect(sent({ ...ticked, deviceMemory: 16 })).toEqual(["24", "16"]);
    expect(sent({ ...ticked, extraArgs: ["--fingerprint-hardware-concurrency=6"] })).toEqual(["32"]);
  });
  it("wins over a captured device and Light stealth, whose values belong to another card", () => {
    const opts = { hostHardware: HOST, profileHardware: { hardwareConcurrency: 4, deviceMemory: 8 } };
    expect(hw(fingerprintArgs({ fingerprint: "", fingerprintProfile: "x.json", ...ticked } as FpInput, opts))).toEqual(["24", "32"]);
    expect(sent({ ...ticked, lightStealth: true })).toEqual(["24", "32"]);
  });
  it("adds nothing in pass-through, without a persona, for Android, or when this computer's are unknown", () => {
    expect(sent({ ...ticked, fingerprint: "off" })).toEqual([]);
    expect(sent({ ...ticked, fingerprint: "" })).toEqual([]);
    expect(sent({ ...ticked, platform: "android" } as never)).toEqual([]);
    expect(sent(ticked, null)).toEqual([]);
    expect(sent(ticked, { hardwareConcurrency: undefined, deviceMemory: 32 })).toEqual(["32"]);
  });
  it("the real launch and the preview send the same", () => {
    const p = { id: "p", name: "p", fingerprint: "s1", platform: "windows", ...ticked } as Profile;
    const mine = hostHardware();
    const want = [String(mine.hardwareConcurrency), String(mine.deviceMemory)];
    expect(hw(buildArgs(p as never, "C:/data"))).toEqual(want);
    expect(hw(profileToArgs(p, { hostHardware: mine }))).toEqual(want);
  });
});

describe("Use real GPU in the editor", () => {
  it("ticking the box asks for them and unticking takes it back", () => {
    const on = withCheck<Record<string, unknown>>({ fingerprint: "s" }, "disableGpuFingerprint", true);
    expect(on).toEqual({ fingerprint: "s", ...ticked });
    expect(withCheck(on, "disableGpuFingerprint", undefined)).toEqual({ fingerprint: "s", disableGpuFingerprint: undefined });
  });
  it("a copy of an older profile with the box on is a new identity, so it gets them", () => {
    expect(withNewFonts({ platform: "macos" as const, disableGpuFingerprint: true })).toEqual({ platform: "macos", ...ticked, hostThreadsCap: true, avoidLookalike: true }); // and the threads cap of any new profile
    expect(withNewFonts<{ platform?: "windows"; realGpuHardware?: boolean }>({ platform: "windows" }).realGpuHardware).toBeUndefined();
  });
  it("says it once on a saved profile that still has the persona's", () => {
    const ids = (p: Record<string, unknown>) => coherenceIssues({ fingerprint: "s", disableGpuFingerprint: true, ...p }).map((i) => i.id);
    expect(ids({})).toContain("real-gpu-persona-hardware");
    expect(ids({ hardwareConcurrency: 16 })).toContain("real-gpu-persona-hardware");
    for (const p of [{ realGpuHardware: true }, { hardwareConcurrency: 16, deviceMemory: 32 }, { fingerprint: "off" }, { fingerprint: "" }, { disableGpuFingerprint: false }])
      expect(ids(p), JSON.stringify(p)).not.toContain("real-gpu-persona-hardware");
  });
});

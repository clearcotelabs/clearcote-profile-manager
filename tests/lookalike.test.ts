// A new profile is not the same computer as another profile here (electron/lookalike.ts).
// Measured 2026-12-21, fingerprint.com, r77, two new profiles through one proxy exit: 14 of 20 pairs equal on card,
// screen, CPU threads and memory got one visitor ID, 3 of 26 unlike pairs did.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { MAX_RESEEDS, cardName, findLookalike, freshSeed, hasBrowserData, lookalikeNote, machineKey, mayReseed, withSeed } from "../electron/lookalike";
import { newProfile, withNewFonts } from "../src/lib/newProfile";
import { profilesFromProxyList } from "../src/lib/bulkCreate";

const R4060 = "ANGLE (NVIDIA, NVIDIA GeForce RTX 4060 (0x00002882) Direct3D11 vs_5_0 ps_5_0, D3D11)";
function token(persona: Record<string, unknown> | null): string {
  const now = Math.floor(Date.now() / 1000);
  const payload = { v: 1, iat: now, exp: now + 3600, p: persona ? { codec: 1, persona } : {} };
  return `${Buffer.from(JSON.stringify(payload)).toString("base64url")}.c2ln`;
}
const P = { webgl_renderer: R4060, screen_width: 1920, screen_height: 1080, avail_screen_height: 1032, hardware_concurrency: 12, device_memory_gb: 16 };

describe("cardName", () => {
  it("is the model without the device id and the backend", () => {
    expect(cardName(R4060)).toBe("nvidia geforce rtx 4060");
    expect(cardName("ANGLE (Intel, Intel(R) UHD Graphics 770 (0x0000A780) Direct3D11 vs_5_0 ps_5_0, D3D11)")).toBe("intel(r) uhd graphics 770");
    expect(cardName("ANGLE (NVIDIA Corporation, NVIDIA GeForce RTX 4060/PCIe/SSE2, OpenGL 4.5.0)")).toBe("nvidia geforce rtx 4060/pcie/sse2");
    expect(cardName("NVIDIA GeForce RTX 4060")).toBe("nvidia geforce rtx 4060");
  });
  it("is the same for two device ids of one model", () => {
    expect(cardName(R4060.replace("2882", "2803"))).toBe(cardName(R4060));
  });
});

describe("machineKey", () => {
  it("is card, screen, threads and memory of the persona", () => {
    expect(machineKey(token(P), ["--fingerprint=abc"])).toBe("nvidia geforce rtx 4060|1920x1080|12|16");
  });
  it("does not move with the taskbar, the fonts or the seed", () => {
    const a = machineKey(token({ ...P, avail_screen_height: 1080, windows_font_tier: 2, persona_seed: "1" }), ["--fingerprint=a"]);
    expect(a).toBe(machineKey(token(P), ["--fingerprint=b"]));
  });
  it("takes what the launch sets itself over what the seed drew", () => {
    const args = ["--fingerprint=abc", "--fingerprint-hardware-concurrency=24", "--fingerprint-device-memory=8",
      "--fingerprint-screen-width=2560", "--fingerprint-screen-height=1440", "--fingerprint-gpu-renderer=ANGLE (NVIDIA, NVIDIA GeForce RTX 3070 (0x00002484) Direct3D11 vs_5_0 ps_5_0, D3D11)"];
    expect(machineKey(token({ ...P, hardware_concurrency: 32 }), args)).toBe("nvidia geforce rtx 3070|2560x1440|24|8");
  });
  it("differs when any of the four differs", () => {
    const base = machineKey(token(P), []);
    for (const d of [{ hardware_concurrency: 16 }, { device_memory_gb: 32 }, { screen_width: 2560, screen_height: 1440 }, { webgl_renderer: R4060.replace("4060", "4070") }])
      expect(machineKey(token({ ...P, ...d }), [])).not.toBe(base);
  });
  it("is nothing without a persona", () => {
    expect(machineKey(undefined, [])).toBeNull();
    expect(machineKey("", [])).toBeNull();
    expect(machineKey("not-a-token", [])).toBeNull();
    expect(machineKey(token(null), [])).toBeNull();
    expect(machineKey(token({ ...P, webgl_renderer: "" }), [])).toBeNull();
    expect(machineKey(token({ ...P, device_memory_gb: undefined }), [])).toBeNull();
  });
});

describe("findLookalike", () => {
  const others = [{ id: "a", name: "Shop 1", machine: "x|1920x1080|12|16" }, { id: "b", name: "Shop 2", machine: "y|1920x1080|8|8" }, { id: "c", name: "Old" }];
  it("finds another profile with the same machine", () => {
    expect(findLookalike("x|1920x1080|12|16", "new", others)?.id).toBe("a");
  });
  it("never finds the profile itself, one without a record, or anything for no key", () => {
    expect(findLookalike("x|1920x1080|12|16", "a", others)).toBeUndefined();
    expect(findLookalike("z|1920x1080|12|16", "new", others)).toBeUndefined();
    expect(findLookalike(null, "new", others)).toBeUndefined();
  });
});

describe("mayReseed", () => {
  const fresh = { avoidLookalike: true, fingerprint: "a1b2c3d4e5f6" };
  it("allows a new profile that has never been started", () => {
    expect(mayReseed(fresh, false)).toBe(true);
  });
  it("never changes a started profile or one with browser data", () => {
    expect(mayReseed({ ...fresh, lastLaunchedAt: "2026-12-21T00:00:00.000Z" }, false)).toBe(false);
    expect(mayReseed(fresh, true)).toBe(false);
  });
  it("never changes a profile made before the check", () => {
    expect(mayReseed({ fingerprint: "a1b2c3d4e5f6" }, false)).toBe(false);
  });
  it("leaves a captured device, light stealth and a profile without a seed alone", () => {
    expect(mayReseed({ ...fresh, fingerprintProfile: "C:/x.json" }, false)).toBe(false);
    expect(mayReseed({ ...fresh, lightStealth: true }, false)).toBe(false);
    expect(mayReseed({ ...fresh, fingerprint: "off" }, false)).toBe(false);
    expect(mayReseed({ ...fresh, fingerprint: "" }, false)).toBe(false);
  });
});

describe("hasBrowserData", () => {
  let dir: string;
  beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), "ccpm-look-")); });
  afterEach(() => { fs.rmSync(dir, { recursive: true, force: true }); });
  it("is false for a missing folder and for one that holds only what the launcher writes", () => {
    expect(hasBrowserData(path.join(dir, "none"))).toBe(false);
    fs.mkdirSync(path.join(dir, "Default"));
    fs.writeFileSync(path.join(dir, "Default", "Preferences"), "{}");
    fs.writeFileSync(path.join(dir, "Local State"), "{}");
    expect(hasBrowserData(dir)).toBe(false);
  });
  it("is true once a browser left its history or cookies", () => {
    fs.mkdirSync(path.join(dir, "Default", "Network"), { recursive: true });
    fs.writeFileSync(path.join(dir, "Default", "Network", "Cookies"), "");
    expect(hasBrowserData(dir)).toBe(true);
  });
});

describe("seeds", () => {
  it("freshSeed is 12 hex characters and new each time", () => {
    const a = freshSeed(), b = freshSeed();
    expect(a).toMatch(/^[0-9a-f]{12}$/);
    expect(a).not.toBe(b);
  });
  it("withSeed replaces only the seed switch", () => {
    expect(withSeed(["--fingerprint=old", "--fingerprint-platform=windows", "--x"], "new")).toEqual(["--fingerprint=new", "--fingerprint-platform=windows", "--x"]);
  });
  it("a first start tries a few seeds, not forever", () => {
    expect(MAX_RESEEDS).toBeGreaterThanOrEqual(2);
    expect(MAX_RESEEDS).toBeLessThanOrEqual(8);
  });
});

describe("lookalikeNote", () => {
  it("names the other profile and says what happened", () => {
    expect(lookalikeNote("Shop 1", true)).toContain('"Shop 1"');
    expect(lookalikeNote("Shop 1", true)).toContain("new seed");
    expect(lookalikeNote("Shop 1", false)).toContain("same computer");
    expect(lookalikeNote("Shop 1", false)).not.toContain("new seed");
  });
});

describe("new profiles carry the check", () => {
  it("from the editor, a duplicate and a proxy list", () => {
    expect(newProfile("a1b2c3d4e5f6", "t", "windows").avoidLookalike).toBe(true);
    expect(newProfile("a1b2c3d4e5f6", "t", "macos").avoidLookalike).toBe(true);
    expect(withNewFonts({ platform: "windows" as const }).avoidLookalike).toBe(true);
    const made = profilesFromProxyList("h1.example:1", { namePattern: "P {n}", geoip: true });
    expect(made.profiles[0]?.avoidLookalike).toBe(true);
  });
});

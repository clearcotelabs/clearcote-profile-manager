// Canvas 2D noise off with WebGL noise on: a WebGL picture read through a canvas export has no noise while the same
// picture read with readPixels keeps it, 36 to 40 bytes apart (3 of 3 seeds, r73, SC 358, 2026-12-10). With both off
// the two reads are equal. The editor turns WebGL noise off with Canvas 2D noise; a saved profile gets a warning.
import { describe, expect, it } from "vitest";
import { withCheck } from "../src/lib/fields";
import { coherenceIssues } from "../src/lib/coherence";

const ids = (p: Record<string, unknown>) => coherenceIssues({ fingerprint: "s", ...p } as never).map((i) => i.id);

describe("Canvas 2D noise off takes WebGL noise with it", () => {
  it("turns WebGL noise off when Canvas 2D noise goes off", () => {
    expect(withCheck({ fingerprint: "s" }, "canvasNoise", false)).toEqual({ fingerprint: "s", canvasNoise: false, webglNoise: false });
  });
  it("leaves everything else as it is", () => {
    expect(withCheck({ canvasNoise: false, webglNoise: false }, "canvasNoise", true)).toEqual({ canvasNoise: true, webglNoise: false });
    expect(withCheck({ canvasNoise: false, webglNoise: false }, "webglNoise", true)).toEqual({ canvasNoise: false, webglNoise: true });
    expect(withCheck({}, "webglNoise", false)).toEqual({ webglNoise: false });
    expect(withCheck({ geoip: true }, "geoip", undefined)).toEqual({ geoip: undefined });
  });
  it("warns on a saved profile with only Canvas 2D noise off", () => {
    expect(ids({ canvasNoise: false })).toContain("canvas-noise-off-webgl-on");
    expect(ids({ canvasNoise: false, webglNoise: true })).toContain("canvas-noise-off-webgl-on");
    expect(ids({ canvasNoise: false, webglNoise: false })).not.toContain("canvas-noise-off-webgl-on");
    expect(ids({ canvasNoise: false, fingerprintNoise: false })).not.toContain("canvas-noise-off-webgl-on");
    expect(ids({})).not.toContain("canvas-noise-off-webgl-on");
  });
});

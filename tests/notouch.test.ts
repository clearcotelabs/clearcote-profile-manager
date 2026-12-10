// New Windows profiles get no touch screen until the engine sends touch events (SC 358, 2026-12-10): r73 gave a
// touch persona 10 touch points but no touch event, 9 of 9, and ShardX flags it every time. Setting "Touch points"
// to 0 removed the flag. A saved profile without the marker keeps its persona's touch.
import { describe, expect, it } from "vitest";
import { profileToArgs, type Profile } from "../src/types/profile";
import { newProfile } from "../src/lib/newProfile";
import { profilesFromProxyList } from "../src/lib/bulkCreate";

const base: Profile = { id: "t", name: "t", fingerprint: "seed-1", createdAt: "", updatedAt: "" };
const touch = (p: Partial<Profile>) => profileToArgs({ ...base, ...p }).filter((a) => a.startsWith("--fingerprint-max-touch-points="));

describe("no touch on a new Windows profile", () => {
  it("is set on new Windows profiles only", () => {
    expect(newProfile("s", "2026-12-10T00:00:00Z").noPersonaTouch).toBe(true);
    expect(newProfile("s", "2026-12-10T00:00:00Z", "macos").noPersonaTouch).toBeUndefined();
    expect(profilesFromProxyList("h1.example:1", { namePattern: "P {n}", geoip: true }).profiles[0].noPersonaTouch).toBe(true);
    expect(profilesFromProxyList("h1.example:1", { namePattern: "P {n}", geoip: true, platform: "linux" }).profiles[0].noPersonaTouch).toBeUndefined();
  });

  it("sends 0 touch points for it, once", () => {
    expect(touch({ noPersonaTouch: true })).toEqual(["--fingerprint-max-touch-points=0"]);
    expect(touch({ noPersonaTouch: true, platform: "windows" })).toEqual(["--fingerprint-max-touch-points=0"]);
  });

  it("leaves a saved profile, another platform, a set value and Extra flags alone", () => {
    expect(touch({})).toEqual([]); // a saved profile: the persona decides, as before
    expect(touch({ noPersonaTouch: true, platform: "android" })).toEqual([]);
    expect(touch({ noPersonaTouch: true, platform: "macos" })).toEqual([]);
    expect(touch({ noPersonaTouch: true, maxTouchPoints: 5 })).toEqual(["--fingerprint-max-touch-points=5"]);
    expect(touch({ noPersonaTouch: true, extraArgs: ["--fingerprint-max-touch-points=10"] })).toEqual(["--fingerprint-max-touch-points=10"]);
    expect(touch({ noPersonaTouch: true, fingerprint: "" })).toEqual([]);
  });
});

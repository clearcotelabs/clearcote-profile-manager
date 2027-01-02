import { expect, it } from "vitest";
import { browserFixed, browserKind, fitsBrowser, withBrowser } from "./browserKind";
import { newProfile } from "./newProfile";
import { profileErrors } from "./workspace";

it("a Firefox profile is a Windows computer without a captured fingerprint, and can go back before its first launch", () => {
  const p = { ...newProfile("1", "", "macos"), fingerprintProfile: "x.json" };
  const f = withBrowser(p, "firefox");
  expect(f).toMatchObject({ browser: "firefox", platform: "windows", fingerprintProfile: undefined, fingerprint: "1" });
  expect(browserKind(withBrowser(f, "chrome"))).toBe("chrome");
  expect(browserFixed(f)).toBe(false);
  expect(browserFixed({ lastLaunchedAt: "2027-01-02" })).toBe(true);
});

it("has no errors about settings Firefox does not have", () => {
  const bad = { ...newProfile("1", ""), name: "n", screenWidth: 100, screenHeight: 100, gpuVendor: "x" };
  expect(profileErrors({ ...bad, browser: "firefox" }).every((i) => fitsBrowser("firefox", i.field))).toBe(true);
});

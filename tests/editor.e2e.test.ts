// End-to-end for the category-rail editor, driven in a real browser.
//
// The renderer falls back to an in-memory mock of the Electron bridge when window.clearcote is
// absent (src/lib/ipc.ts), so the whole editor runs against `next dev` with no desktop app. That
// makes the UI itself testable — which matters here because everything worth checking is
// behavioural: does the rail navigate, does the badge count what you set, does a coherence issue
// deep-link to the field that caused it. None of that is provable from a unit test of the schema.
//
// Opt-in — needs a dev server and a Chromium for playwright-core (which bundles none):
//
//   npm run next:dev -- -p 3100                     # in another shell
//   CLEARCOTE_UI_E2E=1 \
//   CLEARCOTE_UI_BROWSER="/path/to/chrome" \
//   npx vitest run tests/editor.e2e.test.ts
//
// CLEARCOTE_UI_URL overrides the origin (default http://localhost:3100).

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import type { Browser, Page } from "playwright-core";

const READY = process.env.CLEARCOTE_UI_E2E === "1";
const ORIGIN = process.env.CLEARCOTE_UI_URL || "http://localhost:3100";

describe.skipIf(!READY)("editor UI — the category rail in a real browser", () => {
  let browser: Browser;
  let page: Page;

  const rail = (name: string) => page.locator("nav button", { hasText: name }).first();
  const chip = () => page.locator("button").filter({ hasText: /coherent|issue/ }).first();

  // vitest's `expect` is Chai-based and has none of Playwright's auto-retrying matchers, so the
  // waiting here is explicit. Every assertion below is about state React has yet to re-render, so
  // they poll rather than judging a single snapshot.
  const settle = () => page.waitForTimeout(140);
  const textOf = async (sel: string) => ((await page.locator(sel).first().textContent()) || "").trim();
  const count = (sel: string) => page.locator(sel).count();
  const isVisible = async (sel: string) =>
    (await count(sel)) > 0 && (await page.locator(sel).first().isVisible());

  /** Poll until `read()` matches, so a re-render in flight is never read as a failure. */
  async function until(read: () => Promise<string>, re: RegExp, what: string, ms = 8000) {
    const deadline = Date.now() + ms;
    let last = "";
    while (Date.now() < deadline) {
      last = await read();
      if (re.test(last)) return last;
      await page.waitForTimeout(80);
    }
    throw new Error(`${what}: expected /${re.source}/, last saw ${JSON.stringify(last.slice(0, 160))}`);
  }
  const untilRail = (name: string, re: RegExp) =>
    until(async () => ((await rail(name).textContent()) || "").trim(), re, `rail "${name}"`);
  const untilChip = (re: RegExp) =>
    until(async () => ((await chip().textContent()) || "").trim(), re, "coherence chip");
  const untilHeading = (re: RegExp) => until(() => textOf("h3"), re, "panel heading");

  beforeAll(async () => {
    const { chromium } = await import("playwright-core");
    // playwright-core ships no browser of its own. Point CLEARCOTE_UI_BROWSER at any Chromium.
    const executablePath = process.env.CLEARCOTE_UI_BROWSER || undefined;
    browser = await chromium.launch({ headless: true, executablePath, args: ["--no-sandbox"] });
    page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
    // These cases use the category rail; Simple (the default since 0.23) has its own suite.
    await page.addInitScript(() => localStorage.setItem("clearcote.editor.mode", "all"));
    await page.addInitScript(() =>
      localStorage.setItem("clearcote.mock.gpu", JSON.stringify({ vendor: "nvidia", name: "NVIDIA GeForce RTX 4070", deviceId: 0x2786, kind: "gpu", hardware: { hardwareConcurrency: 24, deviceMemory: 32 } })),
    );
    // A renderer exception means the editor is broken even when the DOM still looks right.
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(e.message));
    await page.goto(ORIGIN, { waitUntil: "domcontentloaded" });
    // Clicking before React has hydrated does nothing — wait for the page to say it is live.
    await page.waitForSelector('main[data-ready="1"]', { timeout: 60000 });
    await page.getByRole("button", { name: "+ New profile" }).click();
    await page.waitForSelector('[data-field="name"]');
    if (errors.length) throw new Error(`renderer threw: ${errors.join(" | ")}`);
  }, 120000);

  afterAll(async () => {
    await browser?.close();
  }, 20000);

  it("opens on Identity with all seven categories in the rail", async () => {
    const labels = await page.locator("nav button").allTextContents();
    expect(labels.map((l) => l.replace(/[0-9▲]/g, "").trim())).toEqual([
      "Identity",
      "Browser",
      "Hardware",
      "Network",
      "Rendering",
      "Session",
      "Cloud",
    ]);
    expect(await textOf("h3")).toBe("Identity");
  }, 20000);

  it("shows one panel at a time — a Hardware field is not in the DOM while Identity is open", async () => {
    // The whole point of the rail: the other 40 fields are not there to be scrolled past.
    expect(await isVisible('[data-field="name"]')).toBe(true);
    expect(await count('[data-field="gpuModel"]')).toBe(0);
  }, 20000);

  it("navigates to another category", async () => {
    await rail("Hardware").click();
    await untilHeading(/^Hardware$/);
    expect(await isVisible('[data-field="gpuModel"]')).toBe(true);
    expect(await count('[data-field="name"]')).toBe(0);
    await rail("Identity").click();
    await untilHeading(/^Identity$/);
  }, 20000);

  it("groups the risky screen row into its own sub-panel", async () => {
    await rail("Hardware").click();
    await untilHeading(/^Hardware$/);
    expect(await page.getByText("Screen dimensions", { exact: false }).count()).toBeGreaterThan(0);
    await rail("Identity").click();
    await untilHeading(/^Identity$/);
  }, 20000);

  it("badges count what you set, and a defaulted value does not count", async () => {
    // A fresh profile has a seed (Identity), a platform (Browser) and geoip (Network) — geoip is
    // ON by default, and a default the user did not choose still counts here because it is written
    // onto the profile rather than inferred at launch. Brand, which IS inferred, does not count:
    // Browser reads 1, not 2. Hardware has nothing set at all.
    await untilRail("Identity", /Identity\s*1$/);
    await untilRail("Browser", /Browser\s*1$/);
    await untilRail("Network", /Network\s*1$/);
    await untilRail("Hardware", /^Hardware$/);
  }, 20000);

  it("the badge increments when a field is filled in, and clears when emptied", async () => {
    await rail("Network").click();
    await untilHeading(/Network/);
    // Starts at 1 because geoip is on by default, so the increment is 1 -> 2 -> 1.
    await untilRail("Network", /Network\s*1$/);
    await page.locator('[data-field="timezone"] input').fill("Asia/Tokyo");
    await untilRail("Network", /Network\s*2$/);
    await page.locator('[data-field="timezone"] input').fill("");
    await untilRail("Network", /Network\s*1$/);
    await rail("Identity").click();
    await untilHeading(/^Identity$/);
  }, 20000);

  it("search finds a setting in another category by its engine switch name", async () => {
    // Pinned to Identity first: clearing the search returns to the CURRENT category, so inheriting
    // one from an earlier test would make this pass or fail on test order.
    await rail("Identity").click();
    await untilHeading(/^Identity$/);
    await page.getByPlaceholder("Find a setting…").fill("socks5");
    await untilHeading(/match/);
    expect(await isVisible('[data-field="proxy"]')).toBe(true);
    await page.getByPlaceholder("Find a setting…").fill("");
    await untilHeading(/^Identity$/);
  }, 20000);

  it("search reaches a field by a word only its explanation uses", async () => {
    await rail("Identity").click();
    await untilHeading(/^Identity$/);
    await page.getByPlaceholder("Find a setting…").fill("cdm");
    await untilHeading(/match/);
    expect(await isVisible('[data-field="widevine"]')).toBe(true);
    await page.getByPlaceholder("Find a setting…").fill("");
    await untilHeading(/^Identity$/);
  }, 20000);

  it("a brand-new profile opens coherent, with Widevine on Auto", async () => {
    // 0.16.0: new profiles default to Widevine, because brand unset means Chrome and Google's build
    // always ships the CDM. Before that, every fresh profile opened with this one issue. Since 0.42.5 the
    // default is Auto, which is not a choice, so the Session badge counts nothing.
    await untilChip(/coherent/);
    await untilRail("Session", /Session$/);
  }, 20000);

  it("reports the Widevine contradiction once Widevine is switched off", async () => {
    // The audit row a real customer hit: brand unset means Chrome, and there is no CDM.
    await rail("Session").click();
    await untilHeading(/^Session & data$/);
    expect(await page.locator('[data-field="widevine"] select').inputValue()).toBe("auto"); // the new-profile default
    await page.locator('[data-field="widevine"] select').selectOption("off");
    await untilChip(/1 issue/);
    // Leave the section, so the deep-link below has to navigate back to it.
    await rail("Identity").click();
    await untilHeading(/^Identity$/);
    await chip().click();
    await settle();
    expect(await page.getByText(/reports the "Google Chrome" brand/).count()).toBeGreaterThan(0);
  }, 20000);

  it("an issue deep-links to the field that caused it", async () => {
    await page.getByRole("button", { name: /Fix/ }).first().click();
    await untilHeading(/^Session & data$/);
    expect(await isVisible('[data-field="widevine"] select')).toBe(true);
    // The editor focuses the field from a timer after the section switch, so poll rather than read
    // once: the heading can change a frame before focus moves.
    await until(
      async () =>
        String(
          await page.evaluate(() => {
            const el = document.querySelector('[data-field="widevine"]');
            return !!el && el.contains(document.activeElement);
          }),
        ),
      /^true$/,
      "the blamed field should be focused",
    );
  }, 20000);

  it("fixing it clears the issue and updates the badge", async () => {
    await page.locator('[data-field="widevine"] select').selectOption("on");
    await untilChip(/coherent/);
    await untilRail("Session", /Session\s*1$/); // On is a choice
  }, 20000);

  it("a new contradiction appears as soon as it is created, and goes when undone", async () => {
    // The canvas bridge alongside the real-GPU switch is a real disagreement: pixels come from the
    // remote host while the GPU strings come from this one.
    await rail("Rendering").click();
    await untilHeading(/^Rendering$/);
    await page.locator('[data-field="canvasBridgeUrl"] input').fill("ws://bridge:8443/render");
    await page.locator('[data-field="disableGpuFingerprint"] input[type=checkbox]').check();
    await untilChip(/issue/);
    await page.locator('[data-field="disableGpuFingerprint"] input[type=checkbox]').uncheck();
    await untilChip(/coherent/);
  }, 20000);

  it("the canvas-bridge sub-options only appear once there is a bridge to configure", async () => {
    await rail("Rendering").click();
    await untilHeading(/^Rendering$/);
    expect(await isVisible('[data-field="canvasBridgeMode"]')).toBe(true);
    await page.locator('[data-field="canvasBridgeUrl"] input').fill("");
    await settle();
    expect(await count('[data-field="canvasBridgeMode"]')).toBe(0);
  }, 20000);

  it("the launch preview follows you across categories and redacts secrets", async () => {
    await rail("Session").click();
    await untilHeading(/^Session & data$/);
    await page.locator('[data-field="encryptionKey"] input').fill("super-secret-key");
    await page.getByRole("button", { name: /Launch command/ }).click();
    await until(() => textOf("pre"), /profile-encryption-key/, "preview");
    const shown = await textOf("pre");
    expect(shown).toContain("--profile-encryption-key=********");
    expect(shown).not.toContain("super-secret-key");
    // Still there from another category — the preview is feedback, not a setting.
    await rail("Identity").click();
    // The program is named as the host OS has it (chrome.exe, chrome, Chromium) — see macos.e2e.
    await until(() => textOf("pre"), /chrome\.exe|Chromium|\bchrome\b/, "preview after switching category");
  }, 20000);

  it("the shader dialect shows as an env var, not a switch", async () => {
    await rail("Rendering").click();
    await untilHeading(/^Rendering$/);
    await page.locator('[data-field="shaderDialect"] input[type=checkbox]').check();
    await until(() => textOf("pre"), /CLEARCOTE_SHADER_DIALECT=hlsl/, "env in preview");
    await page.locator('[data-field="shaderDialect"] input[type=checkbox]').uncheck();
  }, 20000);

  it("noise per profile is on for a new profile (0.42.8), and unticking it takes its switch out of the preview", async () => {
    await rail("Rendering").click();
    await untilHeading(/^Rendering$/);
    const box = page.locator('[data-field="noisePerProfile"] input[type=checkbox]');
    expect(await box.isChecked(), "on for a new profile").toBe(true);
    await until(() => textOf("pre"), /--fingerprint-noise-per-profile/, "the switch in the preview");
    await box.uncheck();
    await until(() => textOf("pre"), /^(?![\s\S]*--fingerprint-noise-per-profile)/, "the switch gone from the preview");
    await box.check();
    await until(() => textOf("pre"), /--fingerprint-noise-per-profile/, "the switch back in the preview");
  }, 20000);

  it("WebGL noise (0.44.0) is ticked by default, sits after Canvas 2D noise, and unticking it puts its switch in the preview", async () => {
    await rail("Rendering").click();
    await untilHeading(/^Rendering$/);
    const box = page.locator('[data-field="webglNoise"] input[type=checkbox]');
    expect(await box.isChecked(), "on by default").toBe(true);
    expect(await textOf("pre")).not.toContain("--disable-webgl-noise");
    const order = await page.locator("[data-field]").evaluateAll((els) => els.map((e) => e.getAttribute("data-field")));
    expect(order.indexOf("webglNoise")).toBe(order.indexOf("canvasNoise") + 1);
    await box.uncheck();
    await until(() => textOf("pre"), /--disable-webgl-noise/, "the switch in the preview");
    expect(await textOf("pre")).not.toContain("--disable-canvas-noise");
    if (process.env.CLEARCOTE_UI_SHOT) await page.locator('[data-field="webglNoise"]').screenshot({ path: process.env.CLEARCOTE_UI_SHOT });
    await box.check();
    await until(() => textOf("pre"), /^(?![\s\S]*--disable-webgl-noise)/, "the switch gone from the preview");
  }, 20000);

  it("Rendering (0.45.0): card, then noise, and the two expert options folded until opened", async () => {
    await rail("Rendering").click();
    await untilHeading(/^Rendering$/);
    const groups = await page.locator("[data-field-group]").evaluateAll((els) => els.map((e) => [e.getAttribute("data-field-group"), e.getAttribute("data-group-open")]));
    expect(groups.slice(0, 4)).toEqual([["Graphics card", "1"], ["Advanced graphics card", "0"], ["Noise", "1"], ["Advanced noise", "0"]]);
    expect(await page.locator('[data-field="gpuStringSpoof"]').count(), "folded away").toBe(0);
    expect(await page.locator('[data-field="flatAreaNoise"]').count(), "folded away").toBe(0);
    expect(await page.locator('[data-field="webglReadMargin"]').count(), "folded away").toBe(0);
    const order = await page.locator("[data-field]").evaluateAll((els) => els.map((e) => e.getAttribute("data-field")));
    expect(order.slice(0, 5)).toEqual(["disableGpuFingerprint", "fingerprintNoise", "canvasNoise", "webglNoise", "noisePerProfile"]);
    const toggle = page.locator('[data-group-toggle="Advanced noise"]');
    expect(await toggle.getAttribute("aria-expanded")).toBe("false");
    await toggle.click();
    await until(async () => String(await page.locator('[data-field="flatAreaNoise"]').count()), /^1$/, "the fold open");
    expect(await toggle.getAttribute("aria-expanded")).toBe("true");
    // A setting that is set keeps its group open: the fold never hides a choice that was made.
    await page.locator('[data-field="flatAreaNoise"] input[type=checkbox]').check();
    await until(() => textOf("pre"), /--fingerprint-noise-flat-areas/, "the switch in the preview");
    expect(await toggle.isDisabled(), "cannot fold over a set option").toBe(true);
    if (process.env.CLEARCOTE_UI_SHOT_RENDERING) await page.screenshot({ path: process.env.CLEARCOTE_UI_SHOT_RENDERING });
    await page.locator('[data-field="flatAreaNoise"] input[type=checkbox]').uncheck();
    await until(() => textOf("pre"), /^(?![\s\S]*--fingerprint-noise-flat-areas)/, "the switch gone from the preview");
    await toggle.click();
    await until(async () => String(await page.locator('[data-field="flatAreaNoise"]').count()), /^0$/, "folded again");
  }, 20000);

  it("Noise off greys out the two noise boxes and keeps their values; Spoof GPU strings opens its fold when off", async () => {
    await rail("Rendering").click();
    await untilHeading(/^Rendering$/);
    const master = page.locator('[data-field="fingerprintNoise"] input[type=checkbox]');
    const canvas = page.locator('[data-field="canvasNoise"] input[type=checkbox]');
    const webgl = page.locator('[data-field="webglNoise"] input[type=checkbox]');
    expect(await canvas.isDisabled()).toBe(false);
    expect(await textOf('[data-field="canvasNoise"]')).toContain("turning it off turns WebGL noise off too");
    expect(await textOf('[data-field="webglNoise"]')).toContain("Only WebGL.");
    // Canvas 2D noise off takes WebGL noise with it (one WebGL read path kept noise otherwise, SC 358); back on
    // leaves WebGL as it is.
    await canvas.uncheck();
    await until(() => textOf("pre"), /--disable-canvas-noise[\s\S]*--disable-webgl-noise|--disable-webgl-noise[\s\S]*--disable-canvas-noise/, "both noise switches in the preview");
    expect(await webgl.isChecked(), "WebGL noise followed").toBe(false);
    await canvas.check();
    await until(() => textOf("pre"), /^(?![\s\S]*--disable-canvas-noise)/, "the canvas switch gone");
    expect(await webgl.isChecked(), "WebGL noise left off").toBe(false);
    await webgl.check();
    await webgl.uncheck();
    await master.uncheck();
    await until(() => textOf("pre"), /--disable-fingerprint-noise/, "the master switch in the preview");
    expect(await canvas.isDisabled(), "canvas greyed").toBe(true);
    expect(await webgl.isDisabled(), "webgl greyed").toBe(true);
    expect(await canvas.isChecked(), "value kept").toBe(true);
    expect(await webgl.isChecked(), "value kept").toBe(false);
    expect(await textOf('[data-field="canvasNoise"]')).toContain("Noise is off above, so this box changes nothing.");
    expect(await textOf('[data-field="canvasNoise"]')).not.toContain("turning it off turns WebGL noise off too");
    if (process.env.CLEARCOTE_UI_SHOT_NOISE_OFF) await page.screenshot({ path: process.env.CLEARCOTE_UI_SHOT_NOISE_OFF });
    await master.check();
    await until(() => textOf("pre"), /^(?![\s\S]*--disable-fingerprint-noise)/, "the master switch gone");
    expect(await canvas.isDisabled()).toBe(false);
    expect(await webgl.isChecked(), "value back").toBe(false);
    await webgl.check();
    // The folded card option: opened by hand, and held open while it is off.
    const toggle = page.locator('[data-group-toggle="Advanced graphics card"]');
    await toggle.click();
    const spoof = page.locator('[data-field="gpuStringSpoof"] input[type=checkbox]');
    expect(await spoof.isChecked(), "on by default").toBe(true);
    await spoof.uncheck();
    await until(() => textOf("pre"), /--disable-gpu-string-spoof/, "the switch in the preview");
    expect(await toggle.isDisabled(), "cannot fold over a set option").toBe(true);
    await spoof.check();
    await until(() => textOf("pre"), /^(?![\s\S]*--disable-gpu-string-spoof)/, "the switch gone");
    // With "Use real GPU" on, the narrow box is greyed out and says why; its value is kept.
    const real = page.locator('[data-field="disableGpuFingerprint"] input[type=checkbox]');
    await real.check();
    await until(async () => String(await spoof.isDisabled()), /^true$/, "greyed under Use real GPU");
    expect(await textOf('[data-field="gpuStringSpoof"]')).toContain("“Use real GPU” is on above");
    expect(await spoof.isChecked(), "value kept").toBe(true);
    await real.uncheck();
    await until(async () => String(await spoof.isDisabled()), /^false$/, "live again");
    await toggle.click();
    await until(async () => String(await page.locator('[data-field="gpuStringSpoof"]').count()), /^0$/, "folded again");
  }, 30000);

  it("Use real GPU (0.54.0) brings this computer's cores and memory, which a value under Hardware overrides", async () => {
    await rail("Rendering").click();
    await untilHeading(/^Rendering$/);
    const real = page.locator('[data-field="disableGpuFingerprint"] input[type=checkbox]');
    await real.check();
    await until(() => textOf("pre"), /--fingerprint-hardware-concurrency=24[\s\S]*--fingerprint-device-memory=32/, "this computer's values in the preview");
    await untilChip(/coherent/);
    if (process.env.CLEARCOTE_UI_SHOT_REALGPU) await page.screenshot({ path: process.env.CLEARCOTE_UI_SHOT_REALGPU });
    await rail("Hardware").click();
    await untilHeading(/^Hardware$/);
    const cores = page.locator('[data-field="hardwareConcurrency"] select');
    await cores.selectOption("16");
    await until(() => textOf("pre"), /--fingerprint-hardware-concurrency=16[\s\S]*--fingerprint-device-memory=32/, "the chosen cores, this computer's memory");
    if (process.env.CLEARCOTE_UI_SHOT_REALGPU) await page.screenshot({ path: process.env.CLEARCOTE_UI_SHOT_REALGPU.replace(".png", "-hardware.png") });
    await cores.selectOption("");
    await rail("Rendering").click();
    await untilHeading(/^Rendering$/);
    await real.uncheck();
    await until(() => textOf("pre"), /^(?![\s\S]*--fingerprint-(hardware-concurrency|device-memory)=)/, "both gone with the box");
  }, 30000);

  it("Bluetooth (0.45.0) sits in Hardware, sends nothing by default and its switch when chosen", async () => {
    await rail("Hardware").click();
    await untilHeading(/^Hardware$/);
    const select = page.locator('[data-field="bluetooth"] select');
    expect(await select.inputValue()).toBe("");
    expect(await textOf("pre")).not.toContain("--fingerprint-bluetooth");
    await select.selectOption("off");
    await until(() => textOf("pre"), /--fingerprint-bluetooth=off/, "the switch in the preview");
    await select.selectOption("");
    await until(() => textOf("pre"), /^(?![\s\S]*--fingerprint-bluetooth)/, "the switch gone from the preview");
  }, 20000);

  it("Save is reachable without scrolling, and gated on the seed", async () => {
    const save = page.getByRole("button", { name: "Save profile" });
    expect(await save.isVisible()).toBe(true);
    expect(await save.isEnabled()).toBe(true);
    await rail("Identity").click();
    await untilHeading(/^Identity$/);
    await page.locator('[data-field="fingerprint"] input').fill("");
    await settle();
    expect(await save.isEnabled(), "save must be disabled without a seed").toBe(false);
    await page.locator('[data-field="fingerprint"] input').fill("seed-restored");
    await settle();
    expect(await save.isEnabled()).toBe(true);
  }, 20000);

  it("saves, and the profile appears in the list", async () => {
    await rail("Identity").click();
    await untilHeading(/^Identity$/);
    await page.locator('[data-field="name"] input').fill("E2E rail profile");
    await page.getByRole("button", { name: "Save profile" }).click();
    await until(
      async () => (await page.locator("body").textContent()) || "",
      /E2E rail profile/,
      "saved profile in the list",
    );
  }, 20000);
});

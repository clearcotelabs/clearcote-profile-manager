// electron/suggestpref.ts — address-bar suggestions go on only in a profile that has never started.

import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { seedSearchSuggestPref } from "../electron/suggestpref";
import { seedAutofillPrefs } from "../electron/autofillpref";

let dir: string;
const file = () => path.join(dir, "Default", "Preferences");
const prefs = () => JSON.parse(fs.readFileSync(file(), "utf8"));
const write = (v: unknown) => {
  fs.mkdirSync(path.join(dir, "Default"), { recursive: true });
  fs.writeFileSync(file(), typeof v === "string" ? v : JSON.stringify(v));
};
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "ccpm-suggest-"));
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

describe("seedSearchSuggestPref", () => {
  it("a profile that never started gets suggestions on", () => {
    expect(seedSearchSuggestPref(dir)).toBe(true);
    expect(prefs()).toEqual({ search: { suggest_enabled: true } });
  });
  it("a profile that already ran is left alone, with or without the key", () => {
    write({ browser: { x: 1 } });
    expect(seedSearchSuggestPref(dir)).toBe(false);
    expect(prefs()).toEqual({ browser: { x: 1 } });
    write({ search: { suggest_enabled: false } });
    expect(seedSearchSuggestPref(dir)).toBe(false);
    expect(prefs().search.suggest_enabled).toBe(false);
    write("{not json");
    expect(seedSearchSuggestPref(dir)).toBe(false);
    expect(fs.readFileSync(file(), "utf8")).toBe("{not json");
  });
  it("runs before the autofill seed, and both end up in one file", () => {
    expect(seedSearchSuggestPref(dir)).toBe(true);
    expect(seedAutofillPrefs(dir)).toEqual(["profile_enabled", "credit_card_enabled"]);
    expect(prefs()).toEqual({ search: { suggest_enabled: true }, autofill: { profile_enabled: true, credit_card_enabled: true } });
    // The other way round the profile no longer counts as new.
    fs.rmSync(file());
    seedAutofillPrefs(dir);
    expect(seedSearchSuggestPref(dir)).toBe(false);
  });
});

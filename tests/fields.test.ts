// The field schema is the editor's contract: every editable setting appears exactly once, in a
// category that exists, and the badge logic answers "what did I set?" rather than "what differs
// from the default". These tests are the guard against the failure mode the schema exists to
// prevent — a new engine switch being added to the Profile type and quietly never rendered.

import { describe, it, expect } from "vitest";
import {
  CATEGORIES,
  FIELDS,
  countSet,
  fieldByKey,
  fieldsIn,
  isFieldSet,
  searchFields,
  selectOptions,
  type FieldDef,
} from "../src/lib/fields";

const keys = FIELDS.map((f) => f.key);

describe("schema integrity", () => {
  it("every field lands in a category that exists", () => {
    const ids = new Set(CATEGORIES.map((c) => c.id));
    const orphans = FIELDS.filter((f) => !ids.has(f.cat)).map((f) => f.key);
    expect(orphans).toEqual([]);
  });

  it("no field is declared twice", () => {
    expect(keys.filter((k, i) => keys.indexOf(k) !== i)).toEqual([]);
  });

  it("every category holds at least one field", () => {
    for (const c of CATEGORIES) expect(fieldsIn(c.id).length, `${c.id} is empty`).toBeGreaterThan(0);
  });

  it("every field has a label, and checkboxes explain themselves", () => {
    for (const f of FIELDS) {
      expect(f.label, f.key).toBeTruthy();
      if (f.type === "check") expect(f.desc, `${f.key} has no description`).toBeTruthy();
    }
  });

  it("every select offers options, and its default option is one of them", () => {
    for (const f of FIELDS.filter((x) => x.type === "select")) {
      expect(f.options?.length, `${f.key} has no options`).toBeGreaterThan(0);
      if (f.defaultOption !== undefined) {
        expect(f.options!.map((o) => o.value), `${f.key} default is not an option`).toContain(f.defaultOption);
      }
    }
  });

  it("every custom field names a renderer", () => {
    for (const f of FIELDS.filter((x) => x.type === "custom")) {
      expect(f.custom, `${f.key} is custom but names no renderer`).toBeTruthy();
    }
  });

  it("grouped fields are contiguous, so a group renders as one panel", () => {
    // renderFields() walks the list and closes a group as soon as the next field differs; a split
    // group would silently render as two panels with the same heading.
    const seen = new Set<string>();
    let prev: string | undefined;
    for (const f of FIELDS) {
      if (f.group && f.group !== prev) {
        expect(seen.has(f.group), `${f.group} is split across the list`).toBe(false);
        seen.add(f.group);
      }
      prev = f.group;
    }
  });

  it("only the first member of a group carries the note", () => {
    const byGroup = new Map<string, FieldDef[]>();
    for (const f of FIELDS.filter((x) => x.group)) {
      byGroup.set(f.group!, [...(byGroup.get(f.group!) ?? []), f]);
    }
    for (const [g, members] of byGroup) {
      const withNote = members.filter((m) => m.groupNote);
      expect(withNote.length, `${g} has ${withNote.length} notes`).toBeLessThanOrEqual(1);
      if (withNote.length) expect(withNote[0]).toBe(members[0]);
    }
  });
});

describe("coverage of the Profile type", () => {
  // The whole point of the schema: a setting that exists on a profile but not here is invisible in
  // the UI. This list is the deliberate exclusion set — bookkeeping the editor must never expose.
  const NOT_EDITABLE = [
    "id",
    "createdAt",
    "updatedAt",
    "lastLaunchedAt",
    "fingerprintProfileMeta", // cached display data for fingerprintProfile
  ];

  it("covers every engine switch this session added", () => {
    for (const k of ["portableProfile", "encryptionKey", "shaderDialect", "widevine"]) {
      expect(keys, `${k} is not reachable in the editor`).toContain(k);
    }
  });

  it("covers the settings the old flat editor exposed", () => {
    const old = [
      "name", "fingerprint", "fingerprintProfile", "browserVersion", "platform", "brand", "tlsProfile",
      "timezone", "acceptLanguage", "webrtcIp", "hardwareConcurrency", "geoip", "proxy",
      "fingerprintNoise", "disableGpuFingerprint", "lightStealth", "storageQuota", "webrtcMdns",
      "deviceMemory", "colorDepth", "devicePixelRatio", "maxTouchPoints",
      "screenWidth", "screenHeight", "availWidth", "availHeight",
      "platformVersion", "brandVersion", "gpuVendor", "gpuRenderer",
      "canvasBridgeUrl", "canvasBridgeAuth", "canvasBridgeMode", "canvasBridgeFallback",
      "canvasBridgeAllow", "canvasBridgeDeny", "tags", "group", "notes",
    ];
    for (const k of old) expect(keys, `${k} was dropped in the rewrite`).toContain(k);
  });

  it("does not expose bookkeeping fields", () => {
    for (const k of NOT_EDITABLE) expect(keys, `${k} should not be editable`).not.toContain(k);
  });

  it("the GPU model picker is a view over the two stored strings — no new profile key", () => {
    // The picker binds to no key of its own: it reads and writes gpuVendor + gpuRenderer, which
    // must still be there (a legacy profile's hand-typed strings are shown through it as Custom).
    expect(keys).toContain("gpuModel");
    expect(fieldByKey("gpuModel")?.reads).toEqual(["gpuVendor", "gpuRenderer"]);
    expect(fieldByKey("gpuVendor")?.hostedBy).toBe("gpuModel");
    expect(fieldByKey("gpuRenderer")?.hostedBy).toBe("gpuModel");
  });
});

describe("hosted fields and views", () => {
  it("every hostedBy names a custom field in the same category", () => {
    for (const f of FIELDS.filter((x) => x.hostedBy)) {
      const host = fieldByKey(f.hostedBy!);
      expect(host, `${f.key} is hosted by unknown ${f.hostedBy}`).toBeDefined();
      expect(host!.type, `${f.key}'s host must be a bespoke control`).toBe("custom");
      expect(host!.cat, `${f.key} must share its host's category`).toBe(f.cat);
      expect(host!.hostedBy, "a host cannot itself be hosted").toBeUndefined();
    }
  });

  it("every `reads` names fields that exist and that are hosted by the reader", () => {
    for (const f of FIELDS.filter((x) => x.reads)) {
      for (const k of f.reads!) {
        expect(fieldByKey(k), `${f.key} reads unknown ${k}`).toBeDefined();
        expect(fieldByKey(k)!.hostedBy, `${k} should be hosted by ${f.key}`).toBe(f.key);
      }
    }
  });

  it("a view never adds to the badge; the keys it presents count under their own names", () => {
    const p = { gpuVendor: "v", gpuRenderer: "r" };
    expect(isFieldSet(p, fieldByKey("gpuModel")!)).toBe(true);
    expect(countSet(p, "hardware")).toBe(2);
  });
});

describe("isFieldSet — 'what did I set', not 'what differs from default'", () => {
  const f = (key: string) => fieldByKey(key)!;

  it("an untouched profile has nothing set", () => {
    const blank = { name: "", fingerprint: "" };
    for (const c of CATEGORIES) expect(countSet(blank, c.id), c.id).toBe(0);
  });

  it("a default brand does not count as set", () => {
    // Brand defaults to Chrome and platform to the host. The user did not choose those, so counting
    // them would make every fresh profile look customised and the badge would answer nothing.
    expect(isFieldSet({}, f("brand"))).toBe(false);
    expect(isFieldSet({ brand: "Edge" }, f("brand"))).toBe(true);
  });

  it("empty string, null and false all read as unset", () => {
    expect(isFieldSet({ timezone: "" }, f("timezone"))).toBe(false);
    expect(isFieldSet({ timezone: null }, f("timezone"))).toBe(false);
    expect(isFieldSet({ shaderDialect: false }, f("shaderDialect"))).toBe(false);
  });

  it("Widevine (a select that replaced a checkbox): Auto is unset, On and Off are choices", () => {
    expect(isFieldSet({ widevine: "auto" }, f("widevine"))).toBe(false); // the default
    expect(isFieldSet({ widevine: true }, f("widevine"))).toBe(false); // the old checkbox's default = Auto
    expect(isFieldSet({ widevine: false }, f("widevine"))).toBe(true); // the old checkbox unticked = Off
    expect(isFieldSet({ widevine: "on" }, f("widevine"))).toBe(true);
    expect(isFieldSet({ widevine: "off" }, f("widevine"))).toBe(true);
    expect(f("widevine").options?.map((o) => o.value)).toEqual(["auto", "on", "off"]);
    expect(f("widevine").defaultOption).toBeUndefined(); // stores the literal, so a missing value can stay Off
  });

  it("a numeric 0 counts — a non-touch desktop is a real choice", () => {
    expect(isFieldSet({ maxTouchPoints: 0 }, f("maxTouchPoints"))).toBe(true);
  });

  it("an empty array does not count", () => {
    expect(isFieldSet({ tags: [] }, f("tags"))).toBe(false);
    expect(isFieldSet({ tags: ["us"] }, f("tags"))).toBe(true);
  });

  it("a default-on checkbox counts only when switched OFF", () => {
    // Farbling noise is on unless disabled, so `true` is the default and only `false` is a choice.
    expect(isFieldSet({}, f("fingerprintNoise"))).toBe(false);
    expect(isFieldSet({ fingerprintNoise: true }, f("fingerprintNoise"))).toBe(false);
    expect(isFieldSet({ fingerprintNoise: false }, f("fingerprintNoise"))).toBe(true);
  });

  it("counts per category", () => {
    const p = { proxy: "socks5://h:1", geoip: true, timezone: "Asia/Tokyo" };
    expect(countSet(p, "network")).toBe(3);
    expect(countSet(p, "hardware")).toBe(0);
  });
});

describe("search", () => {
  it("is empty for an empty query, so the panel falls back to the category", () => {
    expect(searchFields("")).toEqual([]);
    expect(searchFields("   ")).toEqual([]);
  });

  it("finds a field by its engine switch name", () => {
    expect(searchFields("socks5").map((f) => f.key)).toContain("proxy");
    expect(searchFields("--fingerprint-location").map((f) => f.key)).toContain("location");
    expect(searchFields("CLEARCOTE_SHADER_DIALECT").map((f) => f.key)).toContain("shaderDialect");
  });

  it("finds a field by a word only its explanation uses", () => {
    expect(searchFields("cdm").map((f) => f.key)).toContain("widevine");
    expect(searchFields("taskbar").map((f) => f.key)).toContain("availWidth");
  });

  it("is case-insensitive and matches the key itself", () => {
    expect(searchFields("WIDEVINE").map((f) => f.key)).toContain("widevine");
    expect(searchFields("canvasBridgeMode").map((f) => f.key)).toContain("canvasBridgeMode");
  });

  it("returns nothing for a term no field mentions", () => {
    expect(searchFields("zzzzz-nothing")).toEqual([]);
  });
});

describe("the Cloud section", () => {
  it("exists, holds the one cloud block, and is found by searching", () => {
    expect(CATEGORIES.map((c) => c.id)).toContain("cloud");
    expect(fieldsIn("cloud").map((f) => f.key)).toEqual(["cloud"]);
    expect(fieldByKey("cloud")).toMatchObject({ type: "custom", custom: "cloud", full: true });
    for (const q of ["cloud", "hosted"]) expect(searchFields(q).map((f) => f.key), q).toContain("cloud");
  });

  it("counts as set only when one of its options is", () => {
    const f = fieldByKey("cloud")!;
    expect(isFieldSet({}, f)).toBe(false);
    expect(isFieldSet({ cloud: {} }, f)).toBe(false);
    expect(isFieldSet({ cloud: { country: undefined } }, f)).toBe(false);
    expect(isFieldSet({ cloud: { country: "us" } }, f)).toBe(true);
    expect(isFieldSet({ cloud: { keepCookies: false } }, f)).toBe(true);
    expect(countSet({ cloud: { exit: "managed", adblock: true } }, "cloud")).toBe(1);
  });
});

describe("Persona schema 9 for new profiles, left alone on saved ones", () => {
  // 2026-12-22: schema 10 = schema 9 + more NVIDIA cards and the real taskbar share.
  // 2026-12-10: the persona service's schema 9 (gen-156-s9b) is the machine model re-weighted on real Windows, macOS
  // and Linux traffic. A saved profile keeps its schema (9 from 0.49 to 0.56; 8 from 0.42.9 to 0.48.x; missing = the service default, 7),
  // so its screen, memory and touch never change.
  it("a new profile (editor, bulk create) has 10; a saved profile keeps its schema", async () => {
    const { newProfile } = await import("../src/lib/newProfile");
    const fresh = newProfile("seed", "2026-11-23T00:00:00Z") as unknown as Record<string, unknown>;
    expect(fresh.personaSchema).toBe(10);
    const { profilesFromProxyList } = await import("../src/lib/bulkCreate");
    const bulk = profilesFromProxyList("h1.example:1", { namePattern: "P {n}", geoip: true }).profiles;
    expect(bulk.map((p) => p.personaSchema)).toEqual([10]);
  });
});

describe("Noise per profile: on for new profiles, left alone on saved ones", () => {
  // Decided 2026-11-22 (SESSION-CONTEXT 317): one noise per profile for NEW profiles, as one real computer gives
  // one canvas everywhere; per-site noise lets a widget embedded on many sites see a different drawing on each.
  // A saved profile without the key keeps per-site noise, so its canvas never changes under it.
  it("a new profile (editor, bulk create) has it on; a saved profile without the key stays off", async () => {
    const { newProfile } = await import("../src/lib/newProfile");
    const fresh = newProfile("seed", "2026-11-22T00:00:00Z") as unknown as Record<string, unknown>;
    expect(fresh.noisePerProfile).toBe(true);
    const { profilesFromProxyList } = await import("../src/lib/bulkCreate");
    const bulk = profilesFromProxyList("h1.example:1", { namePattern: "P {n}", geoip: true }).profiles;
    expect(bulk.map((p) => p.noisePerProfile)).toEqual([true]);
    const f = fieldByKey("noisePerProfile")!;
    expect(f).toMatchObject({ cat: "rendering", type: "check" });
    expect(f.onValue).toBeUndefined(); // stores true when ticked
    expect(isFieldSet({}, f)).toBe(false);
    expect(isFieldSet({ noisePerProfile: false }, f)).toBe(false);
    expect(isFieldSet({ noisePerProfile: true }, f)).toBe(true);
  });

  it("is found by its switch name and sits with the other noise settings", () => {
    expect(searchFields("fingerprint-noise-per-profile").map((x) => x.key)).toContain("noisePerProfile");
    const rendering = fieldsIn("rendering").map((x) => x.key);
    expect(rendering.indexOf("noisePerProfile")).toBe(rendering.indexOf("webglNoise") + 1);
  });
});

describe("WebGL noise (r70): the other half of Canvas 2D noise", () => {
  it("is a default-on tick box in Rendering, right after Canvas 2D noise, found by its switch name", () => {
    const f = fieldByKey("webglNoise")!;
    expect(f).toMatchObject({ cat: "rendering", type: "check", defaultOn: true, onValue: true, offValue: false });
    const rendering = fieldsIn("rendering").map((x) => x.key);
    expect(rendering.indexOf("webglNoise")).toBe(rendering.indexOf("canvasNoise") + 1);
    expect(searchFields("disable-webgl-noise").map((x) => x.key)).toContain("webglNoise");
    expect(isFieldSet({}, f)).toBe(false);
    expect(isFieldSet({ webglNoise: true }, f)).toBe(false);
    expect(isFieldSet({ webglNoise: false }, f)).toBe(true);
  });

  it("says what it needs and never promises audio noise", () => {
    const f = fieldByKey("webglNoise")!;
    const text = [f.label, f.desc, f.hint, f.why].join(" ");
    expect(text).toContain("Needs engine r70");
    expect(text).toContain("canvas 2D");
    expect(text).not.toMatch(/audio/i);
  });
});

describe("Simple view: settings set outside the essentials", () => {
  it("counts what you chose, not what every new profile starts with", async () => {
    const { setOutsideEssentials, essentialFields, ESSENTIAL_KEYS } = await import("../src/lib/fields");
    const { newProfile } = await import("../src/lib/newProfile");
    const fresh = newProfile("seed", "2026-10-23T00:00:00Z") as unknown as Record<string, unknown>;
    expect(setOutsideEssentials(fresh)).toBe(0);
    expect(setOutsideEssentials({ ...fresh, deviceMemory: 8 })).toBe(1);
    expect(setOutsideEssentials({ ...fresh, deviceMemory: 8, timezone: "Europe/Amsterdam" })).toBe(2);
    expect(setOutsideEssentials({ ...fresh, screenWidth: 1920, name: "x", proxy: "http://h:1" })).toBe(0);
    expect(essentialFields().map((f) => f.key)).toEqual([...ESSENTIAL_KEYS]);
  });
});

describe("Rendering reads as three questions: which card, which noise, and (folded) how the noise is placed", () => {
  const rendering = fieldsIn("rendering");
  const groupOf = (k: string) => rendering.find((f) => f.key === k)?.group;

  it("orders the section card first, then noise, then the two expert options", () => {
    expect(rendering.map((f) => f.key).slice(0, 8)).toEqual([
      "disableGpuFingerprint",
      "gpuStringSpoof",
      "fingerprintNoise",
      "canvasNoise",
      "webglNoise",
      "noisePerProfile",
      "flatAreaNoise",
      "webglReadMargin",
    ]);
    expect(["disableGpuFingerprint", "gpuStringSpoof"].map(groupOf)).toEqual(["Graphics card", "Advanced graphics card"]);
    expect(["fingerprintNoise", "canvasNoise", "webglNoise", "noisePerProfile"].map(groupOf)).toEqual(["Noise", "Noise", "Noise", "Noise"]);
    expect(["flatAreaNoise", "webglReadMargin"].map(groupOf)).toEqual(["Advanced noise", "Advanced noise"]);
  });

  it("folds only the two expert groups, and each group's members are contiguous", () => {
    const folded = rendering.filter((f) => f.groupCollapsed).map((f) => f.group);
    expect(folded).toEqual(["Advanced graphics card", "Advanced noise"]);
    expect(FIELDS.filter((f) => f.groupCollapsed).map((f) => f.key)).toEqual(["gpuStringSpoof", "flatAreaNoise"]);
    const groups = rendering.map((f) => f.group ?? "");
    for (const g of new Set(groups.filter(Boolean))) {
      expect(groups.lastIndexOf(g) - groups.indexOf(g) + 1, g).toBe(groups.filter((x) => x === g).length);
    }
  });

  it("keeps every setting findable by the switch it sends", () => {
    for (const [sw, key] of [
      ["disable-fingerprint-noise", "fingerprintNoise"],
      ["farbling", "fingerprintNoise"],
      ["disable-gpu-fingerprint", "disableGpuFingerprint"],
      ["disable-gpu-string-spoof", "gpuStringSpoof"],
      ["fingerprint-noise-flat-areas", "flatAreaNoise"],
      ["fingerprint-webgl-no-read-margin", "webglReadMargin"],
    ]) {
      expect(searchFields(sw).map((f) => f.key), sw).toContain(key);
    }
  });

  it("never says audio is noised, and does not call the noise per-site", () => {
    for (const f of rendering) {
      const text = [f.label, f.desc, f.hint, f.why, f.groupNote].filter(Boolean).join(" ");
      expect(text, f.key).not.toMatch(/audio noised|and audio noised|leaves WebGL and audio/i);
    }
    const master = fieldByKey("fingerprintNoise")!;
    expect(master.label).toBe("Noise");
    expect([master.desc, master.hint, master.why].join(" ")).not.toMatch(/per-site/i);
    expect(fieldByKey("canvasNoise")!.hint).toBe("On builds before 159 r76, turning it off turns WebGL noise off too: with only this one off, one way of reading a WebGL picture keeps noise and the other has none, which a page can compare. Needs 150 r12 or newer.");
    expect(fieldByKey("disableGpuFingerprint")!.hint).toBe("CPU cores and memory are then this computer's too, unless you set them under Hardware. The noise stays as set under Noise.");
  });
});

describe("Noise follow-ups (0.46.0)", () => {
  it("the hint under each noise box is about that box, not the other one", () => {
    // 2026-12-10: Canvas 2D noise off takes WebGL noise with it (withCheck), and its hint says so first.
    expect(fieldByKey("canvasNoise")!.hint).toMatch(/^On builds before 159 r76, turning it off turns WebGL noise off too/);
    expect(fieldByKey("webglNoise")!.hint).toMatch(/^Only WebGL\./);
    expect(fieldByKey("canvasNoise")!.hint).not.toMatch(/leaves WebGL noised/);
    expect(fieldByKey("webglNoise")!.hint).not.toMatch(/leaves canvas 2D noised/);
  });

  it("greys out the two noise boxes only while the Noise switch is off", () => {
    for (const k of ["canvasNoise", "webglNoise"]) {
      const f = fieldByKey(k)!;
      expect(f.disabledWhen!({}), k + " absent = on").toBe(false);
      expect(f.disabledWhen!({ fingerprintNoise: true }), k).toBe(false);
      expect(f.disabledWhen!({ fingerprintNoise: false }), k).toBe(true);
      expect(f.disabledHint, k).toBe("Noise is off above, so this box changes nothing.");
    }
    expect(FIELDS.filter((f) => f.disabledWhen).map((f) => f.key)).toEqual(["gpuStringSpoof", "canvasNoise", "webglNoise"]);
  });

  it("greys out Spoof GPU strings only while Use real GPU is on", () => {
    const f = fieldByKey("gpuStringSpoof")!;
    expect(f.disabledWhen!({})).toBe(false);
    expect(f.disabledWhen!({ disableGpuFingerprint: false })).toBe(false);
    expect(f.disabledWhen!({ disableGpuFingerprint: true })).toBe(true);
    expect(f.disabledHint).toBe("“Use real GPU” is on above, so this box changes nothing.");
  });

  it("TLS profile offers no numbered engines, and still shows one a profile was saved with", () => {
    const f = fieldByKey("tlsProfile")!;
    expect(f.options!.map((o) => o.value)).toEqual(["", "native"]);
    expect(selectOptions(f, {}, "").map((o) => o.value)).toEqual(["", "native"]);
    expect(selectOptions(f, {}, "chrome-151").map((o) => o.value)).toEqual(["", "native", "chrome-151"]);
  });

  it("Spoof GPU strings sits alone in a folded group, still set when off", () => {
    const f = fieldByKey("gpuStringSpoof")!;
    expect(f).toMatchObject({ group: "Advanced graphics card", groupCollapsed: true, defaultOn: true });
    expect(FIELDS.filter((x) => x.group === "Graphics card").map((x) => x.key)).toEqual(["disableGpuFingerprint"]);
  });
});

describe("Bluetooth: what a page reads when it asks, per profile", () => {
  it("is a three-way choice in Hardware that counts as set only when chosen", () => {
    const f = fieldByKey("bluetooth")!;
    expect(f).toMatchObject({ cat: "hardware", type: "select", defaultOption: "" });
    expect(f.options!.map((o) => o.value)).toEqual(["", "on", "off"]);
    expect(isFieldSet({}, f)).toBe(false);
    expect(isFieldSet({ bluetooth: "off" }, f)).toBe(true);
    expect(isFieldSet({ bluetooth: "on" }, f)).toBe(true);
    expect(searchFields("fingerprint-bluetooth").map((x) => x.key)).toContain("bluetooth");
    expect([f.hint, f.why].join(" ")).toContain("Needs a Pro engine");
  });
});

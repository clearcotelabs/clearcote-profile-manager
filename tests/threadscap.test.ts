// A new profile never shows more CPU threads than this computer has (electron/persona.ts threadsCap, hostThreadsCap).
// A page that times parallel work measures the computer: r77 on a 24-thread CPU, a profile saying 32 ran 20 times
// faster on 32 workers than on one, like one saying 24. A profile saying fewer is limited to that many by the engine.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  MIN_THREADS_CAP, THREADS_SWITCH, TOKEN_ENV, clearPersonaCaches, personaThreadsFromToken, preparePersonaLaunch, threadsCap,
  type Selector,
} from "../electron/persona";
import { newProfile, withNewFonts } from "../src/lib/newProfile";
import { profilesFromProxyList } from "../src/lib/bulkCreate";

/** A persona token as the service signs it. The persona keeps what the generator DREW: a threads switch in the
 *  selector does not change it (12 of 12 seeds on gen-156-s9b, 2026-12-18), so `drawn` is the same with and without. */
function token(drawn: number | null, sel: Selector = {}): string {
  const now = Math.floor(Date.now() / 1000);
  const payload = { v: 1, iat: now, nbf: now - 30, exp: now + 3600, sel, p: drawn === null ? {} : { codec: 1, persona: { hardware_concurrency: drawn } } };
  return `${Buffer.from(JSON.stringify(payload)).toString("base64url")}.c2ln`;
}

describe("threadsCap", () => {
  it("is this computer's thread count", () => {
    expect(threadsCap(24)).toBe(24);
    expect(threadsCap(28)).toBe(28);
    expect(threadsCap(22)).toBe(22); // 6 P-cores with two threads + 10 others: a real count the generator never draws
  });
  it("is never below the lowest count the generator draws", () => {
    expect(MIN_THREADS_CAP).toBe(4);
    expect(threadsCap(2)).toBe(4);
    expect(threadsCap(1)).toBe(4);
    expect(threadsCap(4)).toBe(4);
  });
  it("is nothing when the CPU list cannot be read", () => {
    for (const v of [undefined, 0, -1, NaN, 7.5]) expect(threadsCap(v as number | undefined)).toBeUndefined();
  });
});

describe("personaThreadsFromToken", () => {
  it("reads what the generator drew; null for anything else", () => {
    expect(personaThreadsFromToken(token(32))).toBe(32);
    expect(personaThreadsFromToken(token(null))).toBeNull();
    expect(personaThreadsFromToken("tok-abc")).toBeNull();
  });
});

describe("preparePersonaLaunch with a threads cap", () => {
  let dir: string;
  let bin: string;
  let asked: Selector[];
  const lease = { token: "hdr.sig", leaseId: "L1" };
  const R51 = (_b: string | undefined, name: string) => name === "cc-persona-host-facts";
  const deps = (drawn: number | null, maxThreads?: number) => ({
    supports: R51, runner: () => `{"gpu_vendor":"nvidia"}\n`, maxThreads,
    fetch: async (_t: string, sel: Selector) => { asked.push(sel); return { token: token(drawn, sel), exp: Date.now() / 1000 + 3600 }; },
  });
  const selOf = (env: NodeJS.ProcessEnv | undefined) =>
    (JSON.parse(Buffer.from(String(env?.[TOKEN_ENV]).split(".")[0], "base64url").toString("utf8")) as { sel: Selector }).sel;
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "ccpm-threadscap-"));
    bin = path.join(dir, "chrome");
    fs.writeFileSync(bin, "x");
    asked = [];
    clearPersonaCaches();
  });
  afterEach(() => { clearPersonaCaches(); fs.rmSync(dir, { recursive: true, force: true }); });

  it("the persona drew 32 on a 24-thread computer: the launch says 24, with a token for exactly that", async () => {
    const r = await preparePersonaLaunch(bin, ["--fingerprint=a", "--fingerprint-schema=9"], lease, deps(32, 24));
    expect(r.args).toEqual(["--fingerprint=a", "--fingerprint-schema=9", `--${THREADS_SWITCH}=24`]);
    expect(r.cappedThreads).toEqual({ from: 32, to: 24 });
    expect(asked).toEqual([
      { fingerprint: "a", "fingerprint-schema": "9" },
      { fingerprint: "a", "fingerprint-schema": "9", [THREADS_SWITCH]: "24" },
    ]);
    expect(selOf(r.env({}))).toEqual({ fingerprint: "a", "fingerprint-schema": "9", [THREADS_SWITCH]: "24" });
  });

  it("the next launch of that profile asks once: the draw is remembered", async () => {
    await preparePersonaLaunch(bin, ["--fingerprint=a"], lease, deps(32, 24));
    asked = [];
    const again = await preparePersonaLaunch(bin, ["--fingerprint=a"], { token: "hdr2.sig", leaseId: "L2" }, deps(32, 24));
    expect(again.args).toEqual(["--fingerprint=a", `--${THREADS_SWITCH}=24`]);
    expect(again.cappedThreads).toEqual({ from: 32, to: 24 });
    expect(asked).toEqual([{ fingerprint: "a", [THREADS_SWITCH]: "24" }]);
  });

  it("at or below the computer's count nothing changes", async () => {
    for (const drawn of [4, 16, 24]) {
      clearPersonaCaches();
      asked = [];
      const r = await preparePersonaLaunch(bin, ["--fingerprint=b"], lease, deps(drawn, 24));
      expect(r.args).toEqual(["--fingerprint=b"]);
      expect(r.cappedThreads).toBeUndefined();
      expect(asked).toEqual([{ fingerprint: "b" }]);
    }
  });

  it("a remembered draw follows the computer it is launched on", async () => {
    await preparePersonaLaunch(bin, ["--fingerprint=c"], lease, deps(16, 24)); // fits a 24-thread computer
    const small = await preparePersonaLaunch(bin, ["--fingerprint=c"], lease, deps(16, 8));
    expect(small.args).toEqual(["--fingerprint=c", `--${THREADS_SWITCH}=8`]);
    expect(small.cappedThreads).toEqual({ from: 16, to: 8 });
  });

  it("a count the profile sets itself stays, also above the computer's", async () => {
    const r = await preparePersonaLaunch(bin, ["--fingerprint=d", `--${THREADS_SWITCH}=32`], lease, deps(12, 24));
    expect(r.args).toEqual(["--fingerprint=d", `--${THREADS_SWITCH}=32`]);
    expect(r.cappedThreads).toBeUndefined();
    expect(asked).toEqual([{ fingerprint: "d", [THREADS_SWITCH]: "32" }]);
  });

  it("no cap given (a saved profile, a captured device, an unreadable CPU list): the persona's count stays", async () => {
    const r = await preparePersonaLaunch(bin, ["--fingerprint=e"], lease, deps(32));
    expect(r.args).toEqual(["--fingerprint=e"]);
    expect(r.cappedThreads).toBeUndefined();
    expect(asked).toHaveLength(1);
  });

  it("a token that names no thread count is left alone", async () => {
    const r = await preparePersonaLaunch(bin, ["--fingerprint=f"], lease, deps(null, 24));
    expect(r.args).toEqual(["--fingerprint=f"]);
    expect(asked).toHaveLength(1);
  });
});

describe("which profiles carry the cap", () => {
  it("every new profile, on any platform", () => {
    expect(newProfile("s", "t").hostThreadsCap).toBe(true);
    expect(newProfile("s", "t", "macos").hostThreadsCap).toBe(true);
    expect(newProfile("s", "t", "linux").hostThreadsCap).toBe(true);
    expect(profilesFromProxyList("h1.example:1", { namePattern: "P {n}", geoip: true }).profiles[0].hostThreadsCap).toBe(true);
  });
  it("a duplicate or a profile from a template: a new identity, so it gets the cap too", () => {
    expect(withNewFonts({ platform: "windows" as const }).hostThreadsCap).toBe(true);
    expect(withNewFonts({ platform: "macos" as const }).hostThreadsCap).toBe(true);
  });
});

// electron/launcher.ts launch() — the bookkeeping around a launch, with the network, the download
// and the spawn stubbed. What it pins:
//   - a licence refusal carries its CODE to the UI (so the card can say what to do about it)
//   - a launch records lastLaunchedAt on the profile AS SAVED NOW, and leaves updatedAt alone —
//     the renderer used to save the copy it held at click time, clobbering edits made during a
//     long first download
//   - the plan a real lease reports is remembered for the header; an offline-grace lease is not

import "./helpers/linux-on-mac"; // pins the Windows/Linux behaviour; a Mac runner runs this suite as Linux
import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";

const ROOT = fs.mkdtempSync(path.join(os.tmpdir(), "ccpm-flow-"));
vi.mock("electron", () => ({ app: { getPath: () => ROOT } }));

// The download step is controllable, so a test can act while a "download" is in flight.
let downloadGate: Promise<void> = Promise.resolve();
vi.mock("../electron/catalog", async (orig) => {
  const real = await orig<typeof import("../electron/catalog")>();
  return {
    ...real,
    fetchCatalog: vi.fn(async () => ({
      schema: 1,
      builds: [
        {
          major: 153,
          version: "153.0.8010.36",
          tier: "pro",
          tag: "pro-153.0.8010.36",
          platforms: {
            windows: { archive: "zip", binary: "chrome.exe" },
            linux: { archive: "tar.xz", binary: "chrome" },
          },
        },
      ],
    })),
  };
});
vi.mock("../electron/proBinary", async (orig) => {
  const real = await orig<typeof import("../electron/proBinary")>();
  return {
    ...real,
    proEnsureBinary: vi.fn(async () => {
      await downloadGate;
      return path.join(ROOT, "fake-chrome.exe");
    }),
  };
});
const leaseMock = vi.fn();
vi.mock("../electron/license", async (orig) => {
  const real = await orig<typeof import("../electron/license")>();
  return { ...real, acquireLease: (...a: unknown[]) => leaseMock(...a) };
});
const spawnMock = vi.fn();
vi.mock("../electron/winlaunch", () => ({
  warmFiles: () => {},
  isWinLaunchRace: () => false,
  spawnBrowser: (...a: unknown[]) => spawnMock(...a),
}));
// Never a real taskkill against a fake pid: the polite close is played by the fake child.
const stopMock = vi.fn(async (child: EventEmitter & { exitCode: number | null }) => {
  child.exitCode = 0;
  child.emit("exit", 0, null);
  return "graceful" as const;
});
vi.mock("../electron/procstop", () => ({ stopGracefully: (c: never) => stopMock(c) }));
// The first-tab hold talks to a real browser over its pipe; tests/crlset.test.ts covers it.
const holdMock = vi.fn();
vi.mock("../electron/crlset", async (orig) => {
  const real = await orig<typeof import("../electron/crlset")>();
  return { ...real, holdUntilLive: (...a: unknown[]) => holdMock(...a) };
});

// Widevine: the CDM copy is recorded, never fetched (tests/widevine*.test.ts cover the real fetch and seeding).
const seedMock = vi.fn(async (_udd: string) => "cdm");
vi.mock("../electron/widevine", async (orig) => {
  const real = await orig<typeof import("../electron/widevine")>();
  return { ...real, seedWidevine: (udd: string) => seedMock(udd) };
});

// "This computer": the operating system is not asked; a fixed answer stands in (tests/realcomputer.test.ts covers the rules).
const hostFactsMock = vi.fn(async () => ({
  display: { width: 3440, height: 1440, availWidth: 3440, availHeight: 1392, devicePixelRatio: 1 }, touch: 2, language: "en-GB",
}));
vi.mock("../electron/realcomputer", async (orig) => {
  const real = await orig<typeof import("../electron/realcomputer")>();
  return { ...real, applyRealComputer: (p: never) => real.applyRealComputer(p, hostFactsMock) };
});

// The data-folder check (electron/profilelock.ts) reads a real lockfile; tests/profilelock.test.ts covers it.
const inUseMock = vi.fn((_dir: string) => false);
vi.mock("../electron/profilelock", () => ({ dataFolderInUse: (d: string) => inUseMock(d) }));

// The persona step (r51+): recorded, never run, so a fake binary is fine. What the launcher hands it is the point.
const personaMock = vi.fn(async (_bin: string, args: readonly string[], _lease: unknown, _deps?: { env?: NodeJS.ProcessEnv }) => ({
  args: [...args],
  env: (e: NodeJS.ProcessEnv | undefined) => e,
}));
vi.mock("../electron/persona", async (orig) => {
  const real = await orig<typeof import("../electron/persona")>();
  return { ...real, preparePersonaLaunch: (...a: Parameters<typeof personaMock>) => personaMock(...a) };
});

type L = typeof import("../electron/launcher");
type P = typeof import("../electron/profiles");
type S = typeof import("../electron/store");
let launcher: L;
let profiles: P;
let store: S;

const tokenFor = (plan: string) => `${Buffer.from(JSON.stringify({ plan, lic: "x" })).toString("base64url")}.sig`;
function lease(plan: string, leaseId = "L1") {
  return {
    token: tokenFor(plan),
    leaseId,
    bindLaunch: () => ({ path: path.join(ROOT, "run-token"), release: () => {} }),
    stop: async () => {},
  };
}
function fakeChild() {
  const c = new EventEmitter() as EventEmitter & { pid: number; kill: () => void; stderr: EventEmitter; exitCode: number | null };
  c.pid = 4242;
  c.exitCode = null;
  c.stderr = new EventEmitter();
  c.kill = () => c.emit("exit", 0);
  // What a pipe launch is given: fds 3 and 4 for DevTools.
  (c as unknown as { stdio: unknown[] }).stdio = [null, null, c.stderr, new PassThrough(), new PassThrough()];
  return c;
}

beforeAll(async () => {
  launcher = await import("../electron/launcher");
  profiles = await import("../electron/profiles");
  store = await import("../electron/store");
});
afterAll(() => {
  fs.rmSync(ROOT, { recursive: true, force: true });
});
beforeEach(() => {
  fs.rmSync(path.join(ROOT, "profiles"), { recursive: true, force: true });
  // The revocation-list hold has its own describe below; everything else pins the launch without it.
  store.writeSettings({ licenseKey: "cc_lic_test_key", crlset: false });
  downloadGate = Promise.resolve();
  leaseMock.mockReset();
  spawnMock.mockReset();
  spawnMock.mockImplementation(async () => fakeChild());
});
afterEach(() => {
  for (const id of launcher.listRunning()) launcher.stop(id);
});

const profile = (id: string, over: Record<string, unknown> = {}) =>
  profiles.saveProfile({ id, name: id, fingerprint: `seed-${id}`, createdAt: "", updatedAt: "", ...over } as never);

describe("launch() — licence refusals", () => {
  it("a concurrency refusal returns its code, spawns nothing, and records no launch", async () => {
    const { ConcurrencyLimitError } = await import("../electron/license");
    leaseMock.mockRejectedValue(new ConcurrencyLimitError("Concurrency limit reached (1/1 in use)."));
    const p = profile("busy");
    const r = await launcher.launch(p);
    expect(r).toMatchObject({ ok: false, code: "CONCURRENCY_LIMIT_EXCEEDED", error: "Concurrency limit reached (1/1 in use)." });
    expect(spawnMock).not.toHaveBeenCalled();
    expect(profiles.getProfile("busy")?.lastLaunchedAt).toBeUndefined();
  });

  it("an error with no code still reports the message (code undefined, not a crash)", async () => {
    leaseMock.mockRejectedValue(new Error("boom"));
    const r = await launcher.launch(profile("plain"));
    expect(r).toMatchObject({ ok: false, error: "boom" });
    expect(r.code).toBeUndefined();
  });
});

describe("launch() — a data folder another browser has open", () => {
  afterEach(() => inUseMock.mockReset().mockReturnValue(false));

  it("refuses with its code before the licence or the browser (no slot taken, no hand-over)", async () => {
    inUseMock.mockReturnValue(true);
    const r = await launcher.launch(profile("open-elsewhere"));
    expect(r).toMatchObject({ ok: false, code: "DATA_FOLDER_IN_USE" });
    expect(r.error).toMatch(/already open in another browser window/);
    expect(inUseMock).toHaveBeenCalledWith(path.join(ROOT, "profiles", "open-elsewhere", "userdata"));
    expect(leaseMock).not.toHaveBeenCalled();
    expect(spawnMock).not.toHaveBeenCalled();
    expect(profiles.getProfile("open-elsewhere")?.lastLaunchedAt).toBeUndefined();
  });

  it("checks the profile's own data folder when it has one", async () => {
    inUseMock.mockReturnValue(true);
    const own = path.join(ROOT, "elsewhere", "udd");
    await launcher.launch(profile("own-dir", { userDataDir: own }));
    expect(inUseMock).toHaveBeenCalledWith(own);
  });
});

describe("launch() — a proxy that cannot be read", () => {
  it("refuses before the licence or the browser, instead of launching on this PC's own IP", async () => {
    const r = await launcher.launch(profile("badproxy", { proxy: "relay.example.com:port:user:pw" }));
    expect(r.ok).toBe(false);
    expect(r.error).toMatch(/proxy address cannot be read/);
    expect(leaseMock).not.toHaveBeenCalled();
    expect(spawnMock).not.toHaveBeenCalled();
    expect(profiles.getProfile("badproxy")?.lastLaunchedAt).toBeUndefined();
  });

  it("a vendor colon form with a scheme launches through that proxy (the 10-23 report)", async () => {
    leaseMock.mockResolvedValue(lease("free"));
    const r = await launcher.launch(profile("colon", { proxy: "socks5://relay-eu.example.com:1080:plan-a-country-dk:pw" }));
    expect(r.ok).toBe(true);
    const args = spawnMock.mock.calls[0][1] as string[];
    expect(args).toContain("--proxy-server=socks5://relay-eu.example.com:1080");
    expect(args).toContain("--socks5-credentials=plan-a-country-dk:pw");
    expect(args).toContain("--disable-quic");
  });
});

describe("launch() — bookkeeping on success", () => {
  // 0.27.0 on r51: the host-facts probe got only CLEARCOTE_RUN_TOKEN, the engine refused the free token without its
  // file, and every free launch died before its persona was fetched. The persona step gets the launch's env.
  it("hands the persona step the launch env, run-token FILE included", async () => {
    leaseMock.mockResolvedValue(lease("free"));
    personaMock.mockClear();
    const r = await launcher.launch(profile("persona-env"));
    expect(r).toMatchObject({ ok: true });
    expect(personaMock).toHaveBeenCalledTimes(1);
    const env = personaMock.mock.calls[0][3]?.env ?? {};
    expect(env.CLEARCOTE_RUN_TOKEN_FILE).toBe(path.join(ROOT, "run-token"));
    expect(env.CLEARCOTE_RUN_TOKEN).toBe(tokenFor("free"));
  });

  it("records lastLaunchedAt and leaves updatedAt alone", async () => {
    leaseMock.mockResolvedValue(lease("free"));
    const saved = profile("ok");
    const before = Date.now();
    const r = await launcher.launch(saved);
    expect(r).toMatchObject({ ok: true, pid: 4242, pro: true });
    const disk = profiles.getProfile("ok")!;
    expect(Date.parse(disk.lastLaunchedAt!)).toBeGreaterThanOrEqual(before - 5);
    expect(disk.updatedAt).toBe(saved.updatedAt);
  });

  it("an edit saved DURING a long first download survives the launch", async () => {
    leaseMock.mockResolvedValue(lease("free"));
    let finishDownload!: () => void;
    downloadGate = new Promise<void>((res) => (finishDownload = res));
    const clicked = profile("dl", { name: "as clicked" }); // the copy the UI held at click time
    const launching = launcher.launch(clicked);
    await new Promise((r) => setTimeout(r, 20)); // …the download is running…
    profiles.saveProfile({ ...profiles.getProfile("dl")!, name: "edited during download" });
    finishDownload();
    expect((await launching).ok).toBe(true);
    const disk = profiles.getProfile("dl")!;
    expect(disk.name).toBe("edited during download");
    expect(disk.lastLaunchedAt).toBeTruthy();
  });

  it("remembers the plan the lease reports, for the header", async () => {
    leaseMock.mockResolvedValue(lease("free"));
    await launcher.launch(profile("plan"));
    expect(store.readSettings().lastPlan).toBe("free");
    expect(store.readSettings().licenseKey).toBe("cc_lic_test_key"); // nothing else touched
  });

  it("an offline-grace lease (cached token) says nothing new about the plan", async () => {
    store.writeSettings({ licenseKey: "cc_lic_test_key", lastPlan: "pro", crlset: false });
    leaseMock.mockResolvedValue(lease("free", "cached"));
    await launcher.launch(profile("offline"));
    expect(store.readSettings().lastPlan).toBe("pro");
  });

  it("a spawn failure is reported and records no launch", async () => {
    leaseMock.mockResolvedValue(lease("free"));
    spawnMock.mockRejectedValue(new Error("spawn C:\\x\\chrome.exe ENOENT"));
    const r = await launcher.launch(profile("nospawn"));
    expect(r.ok).toBe(false);
    expect(r.error).toMatch(/ENOENT/);
    expect(profiles.getProfile("nospawn")?.lastLaunchedAt).toBeUndefined();
  });
});

describe("launch() — noise switches the engine may not have", () => {
  // The launcher asks the binary itself (a switch name is a NUL-terminated literal in it), so the fake
  // binary here is a file that holds exactly the names a given engine would.
  const bin = path.join(ROOT, "fake-chrome.exe");
  const engine = (...names: string[]) => fs.writeFileSync(bin, Buffer.from(`engine\0${names.join("\0")}\0end${"-".repeat(names.length)}`, "latin1"));
  const NPP = "--fingerprint-noise-per-profile";
  afterEach(() => fs.rmSync(bin, { force: true }));

  it("r60 and later: noise per profile reaches the command line, without a warning", async () => {
    engine("fingerprint-noise-flat-areas", "fingerprint-webgl-no-read-margin", "fingerprint-noise-per-profile");
    leaseMock.mockResolvedValue(lease("pro"));
    const r = await launcher.launch(profile("npp-r60", { noisePerProfile: true, widevine: false, brand: "Edge" }));
    expect(r.ok).toBe(true);
    expect(spawnMock.mock.calls[0][1] as string[]).toContain(NPP);
    expect(r.warnings).toBeUndefined();
  });

  it("before r60: it is not sent, and the launch says the noise stays per site", async () => {
    engine("fingerprint-noise-flat-areas", "fingerprint-webgl-no-read-margin"); // r57 to r59
    leaseMock.mockResolvedValue(lease("pro"));
    const r = await launcher.launch(profile("npp-r59", { noisePerProfile: true, flatAreaNoise: true, widevine: false, brand: "Edge" }));
    expect(r.ok).toBe(true);
    const args = spawnMock.mock.calls[0][1] as string[];
    expect(args).not.toContain(NPP);
    expect(args).toContain("--fingerprint-noise-flat-areas"); // the r57 switch this engine does have stays
    expect(r.warnings).toEqual([
      "Noise per profile needs engine r60 or newer; this engine ignores it, so it was not applied and the noise stays per site.",
    ]);
  });

  it("r70 and later: WebGL noise off reaches the command line, without a warning", async () => {
    engine("fingerprint-noise-per-profile", "disable-webgl-noise");
    leaseMock.mockResolvedValue(lease("pro"));
    const r = await launcher.launch(profile("wgl-r70", { webglNoise: false, widevine: false, brand: "Edge" }));
    expect(r.ok).toBe(true);
    const args = spawnMock.mock.calls[0][1] as string[];
    expect(args).toContain("--disable-webgl-noise");
    expect(args).not.toContain("--disable-canvas-noise");
    expect(r.warnings).toBeUndefined();
  });

  it("before r70: WebGL noise off is not sent, and the launch says WebGL keeps its noise", async () => {
    engine("fingerprint-noise-flat-areas", "fingerprint-webgl-no-read-margin", "fingerprint-noise-per-profile"); // r60 to r69
    leaseMock.mockResolvedValue(lease("pro"));
    const r = await launcher.launch(profile("wgl-r69", { webglNoise: false, noisePerProfile: true, widevine: false, brand: "Edge" }));
    expect(r.ok).toBe(true);
    const args = spawnMock.mock.calls[0][1] as string[];
    expect(args).not.toContain("--disable-webgl-noise");
    expect(args).toContain(NPP); // the switch this engine does have stays
    expect(r.warnings).toEqual([
      "WebGL noise off needs engine r70 or newer; this engine ignores it, so it was not applied and WebGL readback keeps its noise.",
    ]);
  });

  it("WebGL noise on, the default: never sent and never warned about, on any engine", async () => {
    leaseMock.mockResolvedValue(lease("pro"));
    const r = await launcher.launch(profile("wgl-default", { webglNoise: true, widevine: false, brand: "Edge" }));
    expect(spawnMock.mock.calls[0][1] as string[]).not.toContain("--disable-webgl-noise");
    expect(r.warnings).toBeUndefined();
  });

  it("off, the default: never sent and never warned about, on any engine", async () => {
    leaseMock.mockResolvedValue(lease("pro"));
    engine("fingerprint-noise-per-profile");
    const on60 = await launcher.launch(profile("plain-r60", { widevine: false, brand: "Edge" }));
    expect(spawnMock.mock.calls[0][1] as string[]).not.toContain(NPP);
    expect(on60.warnings).toBeUndefined();
    fs.rmSync(bin, { force: true }); // an engine with none of the names (or one that cannot be read)
    const old = await launcher.launch(profile("plain-old", { noisePerProfile: false, widevine: false, brand: "Edge" }));
    expect(spawnMock.mock.calls[1][1] as string[]).not.toContain(NPP);
    expect(old.warnings).toBeUndefined();
  });
});

describe("launch() — WebRTC without a proxy (--webrtc-direct-stun)", () => {
  // The address lookup is stubbed (electron/directstun.ts ownIp); the engine is a file holding its switch names.
  const bin = path.join(ROOT, "fake-chrome.exe");
  const engine = (...names: string[]) => fs.writeFileSync(bin, Buffer.from(`engine\0${names.join("\0")}\0end-direct-stun`, "latin1"));
  const OWN = "203.0.113.7";
  const lookup = vi.fn();
  let directstun: typeof import("../electron/directstun");
  let realLookup: (typeof import("../electron/directstun"))["ownIp"]["lookup"];
  beforeAll(async () => {
    directstun = await import("../electron/directstun");
    realLookup = directstun.ownIp.lookup;
  });
  beforeEach(() => {
    directstun.resetOwnIpCache();
    lookup.mockReset();
    lookup.mockResolvedValue({ ok: true, ip: OWN });
    directstun.ownIp.lookup = lookup;
    leaseMock.mockResolvedValue(lease("pro"));
  });
  afterEach(() => {
    directstun.ownIp.lookup = realLookup;
    fs.rmSync(bin, { force: true });
  });
  const webrtc = (args: string[]) => args.filter((a) => a.startsWith("--webrtc-"));

  it("no proxy, engine r54 or later: this computer's address and real STUN, nothing saved on the profile", async () => {
    engine("fingerprint-noise-per-profile", "webrtc-direct-stun");
    const r = await launcher.launch(profile("rtc-direct", { widevine: false, brand: "Edge" }));
    expect(r.ok).toBe(true);
    expect(webrtc(spawnMock.mock.calls[0][1] as string[])).toEqual([`--webrtc-ip=${OWN}`, "--webrtc-direct-stun"]);
    expect(r.warnings).toBeUndefined();
    expect(lookup).toHaveBeenCalledTimes(1);
    expect(profiles.getProfile("rtc-direct")?.webrtcIp).toBeUndefined();
  });

  it("a proxy on the profile: the command line is as before, and nothing is looked up", async () => {
    engine("fingerprint-noise-per-profile", "webrtc-direct-stun");
    const r = await launcher.launch(profile("rtc-proxy", { proxy: "http://127.0.0.1:9", geoip: false, widevine: false, brand: "Edge" }));
    expect(r.ok).toBe(true);
    const args = spawnMock.mock.calls[0][1] as string[];
    expect(webrtc(args)).toEqual(["--webrtc-ip-handling-policy=disable_non_proxied_udp"]);
    expect(args.some((a) => a.startsWith("--proxy-server="))).toBe(true);
    expect(lookup).not.toHaveBeenCalled();
  });

  it("a WebRTC IP typed on the profile: kept, without real STUN", async () => {
    engine("fingerprint-noise-per-profile", "webrtc-direct-stun");
    await launcher.launch(profile("rtc-typed", { webrtcIp: "198.51.100.9", widevine: false, brand: "Edge" }));
    expect(webrtc(spawnMock.mock.calls[0][1] as string[])).toEqual(["--webrtc-ip=198.51.100.9"]);
    expect(lookup).not.toHaveBeenCalled();
  });

  it("the lookup fails: launched as before, with a warning", async () => {
    engine("fingerprint-noise-per-profile", "webrtc-direct-stun");
    lookup.mockResolvedValue({ ok: false, error: "timed out connecting to api.ipify.org:443" });
    const r = await launcher.launch(profile("rtc-fail", { widevine: false, brand: "Edge" }));
    expect(r.ok).toBe(true);
    expect(webrtc(spawnMock.mock.calls[0][1] as string[])).toEqual([]);
    expect(r.warnings).toEqual([directstun.ownAddressWarning("timed out connecting to api.ipify.org:443")]);
  });

  it("an engine before r54: launched as before, no lookup, no warning", async () => {
    engine("fingerprint-noise-per-profile");
    const r = await launcher.launch(profile("rtc-old", { widevine: false, brand: "Edge" }));
    expect(r.ok).toBe(true);
    expect(webrtc(spawnMock.mock.calls[0][1] as string[])).toEqual([]);
    expect(r.warnings).toBeUndefined();
    expect(lookup).not.toHaveBeenCalled();
  });

  it("a proxy in the extra flags: launched as before", async () => {
    engine("fingerprint-noise-per-profile", "webrtc-direct-stun");
    await launcher.launch(profile("rtc-extra", { extraArgs: ["--proxy-server=http://127.0.0.1:9"], widevine: false, brand: "Edge" }));
    expect(webrtc(spawnMock.mock.calls[0][1] as string[])).toEqual([]);
    expect(lookup).not.toHaveBeenCalled();
  });
});

describe("launch() — Widevine Auto / On / Off", () => {
  // Auto holds the CDM back on a Windows/macOS host when the engine lacks CDM host verification (before r63:
  // the licence request carries a clear client id). The launcher reads the binary for VerifyCdmHost_0.
  const bin = path.join(ROOT, "fake-chrome.exe");
  const engine = (...names: string[]) => fs.writeFileSync(bin, Buffer.from(`engine\0${names.join("\0")}\0end`, "latin1"));
  const winOrMac = process.platform === "win32" || process.platform === "darwin";
  const HELD = /Widevine \(DRM\) is on Auto and stays off/;
  beforeEach(() => seedMock.mockClear());
  afterEach(() => fs.rmSync(bin, { force: true }));

  it("Auto on an engine before r63: held back with one note on Windows/macOS, seeded on Linux", async () => {
    engine("widevine-cdm-path");
    leaseMock.mockResolvedValue(lease("pro"));
    const r = await launcher.launch(profile("wv-auto-62", { widevine: "auto", brand: "Chrome" }));
    expect(r.ok).toBe(true);
    const notes = (r.warnings ?? []).filter((w) => HELD.test(w));
    expect(notes).toHaveLength(winOrMac ? 1 : 0);
    expect(seedMock).toHaveBeenCalledTimes(winOrMac ? 0 : 1);
    // held back on purpose: the "Chrome brand without a CDM" warning stays quiet
    expect((r.warnings ?? []).join(" ")).not.toMatch(/has no Widevine CDM/);
  });

  it("Auto on an engine with host verification (r63+): seeded, no note", async () => {
    engine("widevine-cdm-path", "VerifyCdmHost_0");
    leaseMock.mockResolvedValue(lease("pro"));
    const r = await launcher.launch(profile("wv-auto-63", { widevine: "auto", brand: "Chrome" }));
    expect(r.ok).toBe(true);
    expect((r.warnings ?? []).some((w) => HELD.test(w))).toBe(false);
    expect(seedMock).toHaveBeenCalledTimes(1);
  });

  it("the old checkbox's true is Auto", async () => {
    engine("widevine-cdm-path");
    leaseMock.mockResolvedValue(lease("pro"));
    const r = await launcher.launch(profile("wv-legacy-true", { widevine: true, brand: "Chrome" }));
    expect((r.warnings ?? []).filter((w) => HELD.test(w))).toHaveLength(winOrMac ? 1 : 0);
  });

  it("On seeds with any engine; Off and a missing value never do, and the brand warning names it", async () => {
    engine("widevine-cdm-path");
    leaseMock.mockResolvedValue(lease("pro"));
    const on = await launcher.launch(profile("wv-on", { widevine: "on", brand: "Chrome" }));
    expect(on.ok).toBe(true);
    expect(seedMock).toHaveBeenCalledTimes(1);
    expect((on.warnings ?? []).some((w) => HELD.test(w))).toBe(false);
    for (const [id, widevine] of [["wv-off", "off"], ["wv-missing", undefined]] as const) {
      leaseMock.mockResolvedValue(lease("pro"));
      const r = await launcher.launch(profile(id, { ...(widevine ? { widevine } : {}), brand: "Chrome" }));
      expect(r.ok).toBe(true);
      expect((r.warnings ?? []).join(" ")).toMatch(/has no Widevine CDM/);
    }
    expect(seedMock).toHaveBeenCalledTimes(1);
  });
});

describe("launch() — \"This computer\"", () => {
  beforeEach(() => hostFactsMock.mockClear());

  it("'all' sends this computer's screen, touch points and language; the saved profile keeps only the setting", async () => {
    leaseMock.mockResolvedValue(lease("pro"));
    const r = await launcher.launch(profile("rc-all", { realComputer: "all", brand: "Edge", widevine: "off" }));
    expect(r.ok).toBe(true);
    const args = spawnMock.mock.calls[0][1] as string[];
    for (const a of ["--fingerprint-screen-width=3440", "--fingerprint-screen-height=1440", "--fingerprint-avail-width=3440",
      "--fingerprint-avail-height=1392", "--fingerprint-max-touch-points=2"]) expect(args).toContain(a);
    expect(args.some((a) => a.startsWith("--accept-lang=en-GB"))).toBe(true);
    const saved = profiles.getProfile("rc-all") as unknown as Record<string, unknown>;
    expect(saved.realComputer).toBe("all");
    expect(saved.screenWidth).toBeUndefined();
  });

  it("'screen' sends only the screen", async () => {
    leaseMock.mockResolvedValue(lease("pro"));
    await launcher.launch(profile("rc-screen", { realComputer: "screen", brand: "Edge", widevine: "off" }));
    const args = spawnMock.mock.calls[0][1] as string[];
    expect(args).toContain("--fingerprint-screen-width=3440");
    expect(args.some((a) => a.startsWith("--fingerprint-max-touch-points="))).toBe(false);
  });

  it("unset: the computer is not asked", async () => {
    leaseMock.mockResolvedValue(lease("pro"));
    await launcher.launch(profile("rc-none", { brand: "Edge", widevine: "off" }));
    expect(hostFactsMock).not.toHaveBeenCalled();
    expect((spawnMock.mock.calls[0][1] as string[]).some((a) => a.startsWith("--fingerprint-screen-width="))).toBe(false);
  });
});

describe("launch() — the browser's life after it starts", () => {
  const WATCHDOG = "[clearcote] licence: the run-token stopped refreshing (revoked, checked in, or over the concurrency limit); stopping.";

  it("stderr is drained into a tail and stdout ignored — never an unread pipe that can freeze the browser", async () => {
    leaseMock.mockResolvedValue(lease("free"));
    await launcher.launch(profile("pipes"));
    const opts = spawnMock.mock.calls[0][2] as { stdio: unknown };
    expect(opts.stdio).toEqual(["ignore", "ignore", "pipe"]);
  });

  it("a browser that stops on its own is reported, with its stderr tail and the lease's refusal", async () => {
    let child!: ReturnType<typeof fakeChild>;
    spawnMock.mockImplementation(async () => (child = fakeChild()));
    const refusing = { ...lease("free"), refusal: { status: 403, code: "LICENSE_REVOKED" } };
    leaseMock.mockResolvedValue(refusing);
    const events: unknown[] = [];
    const on = (ev: unknown) => events.push(ev);
    launcher.browserEvents.on("exited", on);
    try {
      await launcher.launch(profile("watched"));
      child.stderr.emit("data", Buffer.from("[1:2:INFO:x] starting\n" + WATCHDOG + "\n"));
      child.emit("exit", 0, null);
      expect(events).toHaveLength(1);
      expect(events[0]).toMatchObject({ id: "watched", code: 0, signal: null, leaseRefusal: { status: 403, code: "LICENSE_REVOKED" } });
      expect((events[0] as { stderrTail: string }).stderrTail).toContain(WATCHDOG);
      expect(launcher.listRunning()).not.toContain("watched");
    } finally {
      launcher.browserEvents.off("exited", on);
    }
  });

  it("stop() closes it politely, waits for the check-in, and is NOT reported as unexpected", async () => {
    let checkedIn = false;
    const l = {
      ...lease("free"),
      stop: vi.fn(async () => {
        await new Promise((r) => setTimeout(r, 30));
        checkedIn = true;
      }),
    };
    leaseMock.mockResolvedValue(l);
    const events: unknown[] = [];
    const on = (ev: unknown) => events.push(ev);
    launcher.browserEvents.on("exited", on);
    try {
      await launcher.launch(profile("polite"));
      expect(await launcher.stop("polite")).toBe("graceful");
      expect(stopMock).toHaveBeenCalled();
      expect(checkedIn).toBe(true); // resolved only after the slot was given back
      expect(events).toEqual([]);
      expect(launcher.listRunning()).not.toContain("polite");
      expect(launcher.runningBinaries()).toEqual([]);
    } finally {
      launcher.browserEvents.off("exited", on);
    }
  });

  it("while it runs, its binary is listed as in use (so the cache cleanup never removes it)", async () => {
    leaseMock.mockResolvedValue(lease("free"));
    await launcher.launch(profile("inuse"));
    expect(launcher.runningBinaries()).toEqual([path.join(ROOT, "fake-chrome.exe")]);
  });

  it("stop() on something not running is 'gone' and harmless", async () => {
    expect(await launcher.stop("never-launched")).toBe("gone");
  });
});

describe("launch() — Chrome's revocation list", () => {
  const crlsetFile = path.join(ROOT, "crl-set-fixture");
  beforeEach(() => {
    const header = Buffer.from(JSON.stringify({ ContentType: "CRLSet", Sequence: 10850 }));
    const len = Buffer.alloc(2);
    len.writeUInt16LE(header.length, 0);
    fs.writeFileSync(crlsetFile, Buffer.concat([len, header]));
    process.env.CLEARCOTE_CRLSET_FILE = crlsetFile; // never Google from a unit test
    store.writeSettings({ licenseKey: "cc_lic_test_key" }); // on by default
    leaseMock.mockResolvedValue(lease("pro"));
    holdMock.mockReset();
    holdMock.mockResolvedValue("live");
  });
  afterEach(() => {
    delete process.env.CLEARCOTE_CRLSET_FILE;
  });
  const argv = () => spawnMock.mock.calls[0][1] as string[];

  it("seeds the profile, holds the first tab on about:blank over a pipe, then hands it the start page", async () => {
    const r = await launcher.launch(profile("crl", { startUrl: "example.com" }));
    expect(r).toMatchObject({ ok: true });
    expect((r.warnings ?? []).join(" ")).not.toMatch(/revocation|component-update/);
    expect(argv()).toContain("--remote-debugging-pipe");
    expect(argv()).not.toContain("https://example.com/");
    expect(argv().filter((a) => !a.startsWith("--"))).toEqual(["about:blank"]);
    expect(spawnMock.mock.calls[0][2].stdio).toEqual(["ignore", "ignore", "pipe", "pipe", "pipe"]);
    expect(holdMock.mock.calls[0][2]).toEqual({ url: "https://example.com/" });
    const seeded = path.join(ROOT, "profiles", "crl", "userdata", "CertificateRevocation", "10850", "crl-set");
    expect(fs.existsSync(seeded)).toBe(true);
  });

  it("no start page: the held tab is released to the new-tab page", async () => {
    await launcher.launch(profile("crl-ntp"));
    expect(holdMock.mock.calls[0][2]).toEqual({ newTab: true });
  });

  it("a wait that gives up still launches, and says so", async () => {
    holdMock.mockResolvedValue("timeout");
    const r = await launcher.launch(profile("crl-slow", { startUrl: "example.com" }));
    expect(r.ok).toBe(true);
    expect(r.warnings?.join(" ")).toMatch(/not confirmed active/);
  });

  it("the user navigating or closing the held tab is not a warning", async () => {
    holdMock.mockResolvedValue("left");
    const r = await launcher.launch(profile("crl-left", { startUrl: "example.com" }));
    expect(r.ok).toBe(true);
    expect((r.warnings ?? []).join(" ")).not.toMatch(/revocation/);
  });

  // Reported 2026-11-27: "The wait for Chrome's certificate revocation list failed (the browser closed the DevTools
  // pipe)". The pipe closes before the process exit is reported, so a browser that crashed, was closed, or handed
  // over to a window that had its folder read as the wait failing.
  it("a browser that exits during the wait is not a revocation-list warning (its exit card says why)", async () => {
    let child!: ReturnType<typeof fakeChild>;
    spawnMock.mockImplementation(async () => (child = fakeChild()));
    holdMock.mockImplementation(async () => {
      setTimeout(() => {
        child.exitCode = 0;
        child.emit("exit", 0, null);
      }, 150); // the exit event trails the closed pipe
      throw new Error("the browser closed the DevTools pipe");
    });
    const r = await launcher.launch(profile("crl-exit", { startUrl: "example.com" }));
    expect(r.ok).toBe(true);
    expect((r.warnings ?? []).join(" ")).not.toMatch(/revocation/);
    expect(launcher.listRunning()).not.toContain("crl-exit");
  });

  it("a wait that fails while the browser keeps running is still a warning", async () => {
    holdMock.mockRejectedValue(new Error("the browser opened no about:blank tab to hold"));
    const r = await launcher.launch(profile("crl-fail", { startUrl: "example.com" }));
    expect(r.ok).toBe(true);
    expect(r.warnings?.join(" ")).toMatch(/The wait for Chrome's certificate revocation list failed \(the browser opened no about:blank tab to hold\)/);
  });

  it("turned off: no seed, no pipe, the start page on the command line", async () => {
    store.writeSettings({ licenseKey: "cc_lic_test_key", crlset: false });
    await launcher.launch(profile("crl-off", { startUrl: "example.com" }));
    expect(argv()).not.toContain("--remote-debugging-pipe");
    expect(argv().at(-1)).toBe("https://example.com/");
    expect(holdMock).not.toHaveBeenCalled();
    expect(fs.existsSync(path.join(ROOT, "profiles", "crl-off", "userdata", "CertificateRevocation"))).toBe(false);
  });

  it("a profile that disables the component updater is warned and not held", async () => {
    const r = await launcher.launch(profile("crl-dcu", { extraArgs: ["--disable-component-update"] }));
    expect(r.warnings?.join(" ")).toMatch(/--disable-component-update/);
    expect(argv()).not.toContain("--remote-debugging-pipe");
    expect(holdMock).not.toHaveBeenCalled();
  });

  it("no list to be had: launches without it, with a warning", async () => {
    fs.writeFileSync(crlsetFile, "not a crlset");
    const r = await launcher.launch(profile("crl-bad", { startUrl: "example.com" }));
    expect(r.ok).toBe(true);
    expect(r.warnings?.join(" ")).toMatch(/Could not install Chrome's certificate revocation list/);
    expect(argv().at(-1)).toBe("https://example.com/");
  });
});

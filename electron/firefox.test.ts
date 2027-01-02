import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import * as fx from "./firefox";
import { parseProxy } from "./proxyargs";
import { cloudSessionPlan } from "./cloudbody";

let dir: string;
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), "pm-fx-")); });
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

describe("the saved fingerprint", () => {
  it("is kept, and a damaged file is refused instead of replaced", () => {
    expect(fx.readMarker(dir)).toBeNull();
    const m = { v: 1 as const, seed: "a", pool: "p1", gpu: "nvidia" };
    fx.writeMarker(dir, m);
    expect(fx.readMarker(dir)).toEqual(m);
    fs.writeFileSync(path.join(dir, fx.MARKER), "{");
    expect(() => fx.readMarker(dir)).toThrow(/damaged/);
  });
  it("sends a seed the service takes", () => {
    expect(fx.seedText("abc-1")).toBe("abc-1");
    expect(fx.seedText("my seed")).toMatch(/^[0-9a-f]{64}$/);
  });
});

describe("language and place", () => {
  it("gives the first language a region", () => {
    expect(fx.splitLanguage("de")).toEqual({ language: "de", region: "DE" });
    expect(fx.splitLanguage("de-DE,de;q=0.9,en")).toEqual({ language: "de", region: "DE", all: "de-DE, de, en" });
    expect(fx.splitLanguage()).toEqual({ language: "en", region: "US" });
    expect(() => fx.splitLanguage("xx")).toThrow(/region/);
  });
  it("reads coordinates only when both are there", () => {
    expect(fx.splitLocation("52.1,4.3")).toEqual({ lat: 52.1, lng: 4.3 });
    for (const bad of [undefined, "", "52", "52,", "95,1"]) expect(fx.splitLocation(bad)).toBeUndefined();
  });
});

describe("proxy settings", () => {
  const http1 = parseProxy("http://u:p@proxy.example:8080")!;
  it("sends everything through the relay and never the login or a direct line", () => {
    const p = fx.launchPrefs({ persona: { a: 1 }, proxy: http1, relay: { host: "127.0.0.1", port: 5001 }, place: { lat: 1, lng: 2 } });
    expect(p).toMatchObject({
      a: 1, "network.proxy.type": 1, "network.proxy.http": "127.0.0.1", "network.proxy.ssl_port": 5001, "network.proxy.failover_direct": false,
      "media.peerconnection.ice.proxy_only": true, "geo.provider.ms-windows-location": false, "geo.enabled": true,
    });
    expect(fx.userJs(p)).not.toMatch(/proxy\.example|u:p/);
  });
  it("lets no site ask for the place when the proxy's place is unknown", () => {
    expect(fx.launchPrefs({ persona: {}, proxy: http1 })["geo.enabled"]).toBe(false);
  });
  it("clears an earlier proxy when it is taken off the profile", () => {
    const on = fx.launchPrefs({ persona: {}, proxy: http1 });
    const off = fx.launchPrefs({ persona: {}, proxy: null });
    expect(Object.keys(off)).toEqual(Object.keys(on));
    expect(off).toMatchObject({ "network.proxy.type": 5, "network.proxy.http": "", "media.peerconnection.ice.proxy_only": false });
  });
  it("resolves names at a SOCKS proxy, and refuses one with a login", () => {
    const s = parseProxy("socks5://h:1080")!;
    expect(fx.firefoxProxyProblem(s)).toBeNull();
    expect(fx.launchPrefs({ persona: {}, proxy: s })).toMatchObject({ "network.proxy.socks": "h", "network.proxy.socks_remote_dns": true, "network.proxy.http": "" });
    expect(fx.firefoxProxyProblem(parseProxy("socks5://u:p@h:1080"))).toMatch(/SOCKS/);
    expect(fx.firefoxProxyProblem(http1)).toBeNull();
  });
});

describe("the environment", () => {
  it("carries the settings in pieces, whole and without Clearcote's own variables", () => {
    const config = { text: "é".repeat(3000), n: 1 };
    const env = fx.firefoxEnv(config, { PATH: "x", CLEARCOTE_LICENSE_KEY: "secret", NODE_ENV: "test" });
    expect(env.PATH).toBe("x");
    expect(env.CLEARCOTE_LICENSE_KEY).toBeUndefined();
    const parts = Object.keys(env).filter((k) => k.startsWith("CLEARCOTE_CONFIG_"));
    expect(parts.every((k) => env[k]!.length <= 2047)).toBe(true);
    expect(JSON.parse(parts.map((_, i) => env[`CLEARCOTE_CONFIG_${i + 1}`]).join(""))).toEqual(config);
  });
});

describe("the fingerprint service", () => {
  const ask = { token: "t", seed: "s", version: "162.0", lang: "en-US", gpu: "nvidia" };
  const good = { config: { "navigator.userAgent": "Mozilla/5.0 Firefox/162.0" }, prefs: {}, pool: "p1" };
  const serve = async (status: number, body: unknown) => {
    const s = http.createServer((_q, r) => r.writeHead(status).end(JSON.stringify(body)));
    await new Promise<void>((ok) => s.listen(0, "127.0.0.1", ok));
    return { url: `http://127.0.0.1:${(s.address() as { port: number }).port}`, close: () => s.close() };
  };
  it("asks the next server when one is down, and stops at a refusal", async () => {
    const down = await serve(500, {}), ok = await serve(200, good), no = await serve(403, { error: "pro only" });
    expect((await fx.fetchFirefoxPersona(ask, [down.url, ok.url])).pool).toBe("p1");
    await expect(fx.fetchFirefoxPersona(ask, [no.url, ok.url])).rejects.toThrow(/pro only/);
    await expect(fx.fetchFirefoxPersona(ask, [down.url])).rejects.toThrow(/not started without/);
    for (const s of [down, ok, no]) s.close();
  });
  it("takes no fingerprint of another version", async () => {
    const s = await serve(200, { ...good, config: { "navigator.userAgent": "Firefox/161.0" } });
    await expect(fx.fetchFirefoxPersona(ask, [s.url])).rejects.toThrow(/unusable/);
    s.close();
  });
});

it("does not run in the cloud", () => {
  expect(cloudSessionPlan({ browser: "firefox", fingerprint: "1" } as never)).toMatchObject({ ok: false, field: "browser" });
});

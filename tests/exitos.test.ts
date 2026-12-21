// The exit's network packets against the profile's operating system ("Check proxy").
import { describe, expect, it } from "vitest";
import { exitOs, familyFromEcho, familyOfPlatform, familyOfSyn, tcpEchoUrl, TCP_ECHO_URL } from "../electron/exitos";
import { describeCheck, exitOsLine } from "../src/lib/proxyReport";
import type { ParsedProxy } from "../electron/proxyargs";

const px = { scheme: "http", host: "gw.example", port: 8080 } as ParsedProxy;
const echo = (order: string) => JSON.stringify({ tcpip: { tcp_syn: { option_order: order, ttl: 52 } } });
const WINDOWS = "mss,nop,wscale,nop,nop,sackOK";
const LINUX = "mss,sackOK,timestamp,nop,wscale";
const MAC = "mss,nop,wscale,nop,nop,timestamp,sackOK,eol";
const geo = { ok: true, ip: "81.2.3.4", country: "Netherlands", city: "Amsterdam" };

describe("familyOfSyn", () => {
  it("names the three families by their option order", () => {
    expect(familyOfSyn(WINDOWS)).toBe("windows");
    expect(familyOfSyn(LINUX)).toBe("linux");
    expect(familyOfSyn(MAC)).toBe("macos");
  });
  it("says nothing about an order it does not know", () => {
    expect(familyOfSyn("mss")).toBeNull();
    expect(familyOfSyn(undefined)).toBeNull();
    expect(familyOfSyn(WINDOWS + ",timestamp")).toBeNull();
  });
  it("reads the echo's answer, and survives one that is not JSON", () => {
    expect(familyFromEcho(echo(LINUX))).toBe("linux");
    expect(familyFromEcho("<html>blocked</html>")).toBeNull();
    expect(familyFromEcho("{}")).toBeNull();
  });
});

describe("familyOfPlatform", () => {
  it("maps a profile's platform", () => {
    expect(familyOfPlatform("windows")).toBe("windows");
    expect(familyOfPlatform("macos")).toBe("macos");
    expect(familyOfPlatform("linux")).toBe("linux");
    expect(familyOfPlatform("android")).toBe("linux");
  });
  it("falls back to this computer when the profile names none", () => {
    expect(familyOfPlatform(undefined, "win32")).toBe("windows");
    expect(familyOfPlatform("", "darwin")).toBe("macos");
    expect(familyOfPlatform(undefined, "linux")).toBe("linux");
  });
});

describe("exitOs", () => {
  it("reports a Linux exit under a Windows profile as a mismatch", async () => {
    expect(await exitOs(px, "windows", 1000, async () => echo(LINUX), {})).toEqual({ looks: "linux", claims: "windows", match: false });
  });
  it("reports a match", async () => {
    expect(await exitOs(px, "windows", 1000, async () => echo(WINDOWS), {})).toEqual({ looks: "windows", claims: "windows", match: true });
    expect(await exitOs(px, "android", 1000, async () => echo(LINUX), {})).toMatchObject({ match: true });
  });
  it("asks through the proxy it was given", async () => {
    const seen: unknown[] = [];
    await exitOs(px, "windows", 1000, async (url, p) => (seen.push(url, p), echo(LINUX)), {});
    expect(seen).toEqual([TCP_ECHO_URL, px]);
  });
  it("is silent when the echo fails, answers something else, or is switched off", async () => {
    expect(await exitOs(px, "windows", 1000, async () => { throw new Error("timeout"); }, {})).toBeNull();
    expect(await exitOs(px, "windows", 1000, async () => "nope", {})).toBeNull();
    let asked = false;
    expect(await exitOs(px, "windows", 1000, async () => ((asked = true), echo(LINUX)), { CLEARCOTE_TCP_ECHO_URL: "off" })).toBeNull();
    expect(asked).toBe(false);
    expect(await exitOs(null, "windows", 1000, async () => echo(LINUX), {})).toBeNull();
  });
  it("takes another echo from the environment", () => {
    expect(tcpEchoUrl({})).toBe(TCP_ECHO_URL);
    expect(tcpEchoUrl({ CLEARCOTE_TCP_ECHO_URL: "https://echo.example/api" })).toBe("https://echo.example/api");
    expect(tcpEchoUrl({ CLEARCOTE_TCP_ECHO_URL: "off" })).toBeNull();
  });
});

describe("the check's wording", () => {
  it("adds one warning line on a mismatch", () => {
    const d = describeCheck({ ok: true, ms: 500, geo, exitOs: { looks: "linux", claims: "windows", match: false } });
    expect(d.tone).toBe("warn");
    expect(d.lines).toHaveLength(2);
    expect(d.lines[1]).toContain("look like Linux/Android, while the profile reports Windows");
  });
  it("adds nothing on a match or when it could not tell", () => {
    expect(exitOsLine({ looks: "windows", claims: "windows", match: true })).toBeNull();
    expect(exitOsLine(undefined)).toBeNull();
    const d = describeCheck({ ok: true, ms: 500, geo, exitOs: { looks: "windows", claims: "windows", match: true } });
    expect(d.tone).toBe("ok");
    expect(d.lines).toHaveLength(1);
  });
});

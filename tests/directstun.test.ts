// electron/directstun.ts: WebRTC in a profile without a proxy, as the SDK gives it to a launch without one.
// What it pins: which profiles it applies to, that the address is looked up only then and only on an engine
// with the switch, that a failed lookup changes nothing and says so, and that --webrtc-direct-stun reaches a
// command line only next to exactly the looked-up address and never next to a proxy.

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import {
  applyDirectStun,
  directStunArgs,
  directStunWanted,
  ownAddressWarning,
  ownIp,
  resetOwnIpCache,
  DIRECT_STUN_SWITCH,
} from "../electron/directstun";
import type { Profile } from "../electron/types";

const OWN = "203.0.113.7";
const SWITCH = `--${DIRECT_STUN_SWITCH}`;
const profile = (over: Partial<Profile> = {}): Profile =>
  ({ id: "p", name: "p", fingerprint: "seed", createdAt: "", updatedAt: "", ...over }) as Profile;

const lookup = vi.fn();
const realLookup = ownIp.lookup;
const realNetwork = ownIp.network;
let network = "eth0|192.0.2.10";
beforeEach(() => {
  resetOwnIpCache();
  lookup.mockReset();
  lookup.mockResolvedValue({ ok: true, ip: OWN });
  network = "eth0|192.0.2.10";
  ownIp.lookup = lookup;
  ownIp.network = () => network;
});
afterEach(() => {
  ownIp.lookup = realLookup;
  ownIp.network = realNetwork;
  vi.useRealTimers();
});

describe("directStunWanted", () => {
  it("a profile without a proxy and without a WebRTC IP", () => {
    expect(directStunWanted(profile(), {})).toBe(true);
    expect(directStunWanted(profile({ proxy: "", webrtcIp: "  " }), {})).toBe(true);
    expect(directStunWanted(profile({ extraArgs: ["--headless=new", "--disable-quic"] }), {})).toBe(true);
  });

  it("never with a proxy on the profile, readable or not", () => {
    expect(directStunWanted(profile({ proxy: "socks5://u:p@gw.example.com:1080" }), {})).toBe(false);
    expect(directStunWanted(profile({ proxy: "http://127.0.0.1:8080" }), {})).toBe(false);
    expect(directStunWanted(profile({ proxy: "not a proxy" }), {})).toBe(false);
  });

  it("never with a WebRTC IP the user typed: it may name another place on purpose", () => {
    expect(directStunWanted(profile({ webrtcIp: "198.51.100.9" }), {})).toBe(false);
    expect(directStunWanted(profile({ webrtcIp: OWN }), {})).toBe(false);
  });

  it("never when the extra flags set a proxy or WebRTC's address themselves", () => {
    for (const flag of [
      "--proxy-server=http://127.0.0.1:8080",
      "--proxy-pac-url=http://x.example/p.pac",
      "--webrtc-ip=198.51.100.9",
      "--webrtc-ip-handling-policy=disable_non_proxied_udp",
      "--force-webrtc-ip-handling-policy=default_public_interface_only",
      SWITCH,
    ])
      expect(directStunWanted(profile({ extraArgs: [flag] }), {}), flag).toBe(false);
  });

  it("CLEARCOTE_GEOIP=0 skips it, as in the SDK", () => {
    for (const v of ["0", "false", "no", "OFF", " off "]) expect(directStunWanted(profile(), { CLEARCOTE_GEOIP: v }), v).toBe(false);
    for (const v of ["1", "true", ""]) expect(directStunWanted(profile(), { CLEARCOTE_GEOIP: v }), v).toBe(true);
  });
});

describe("applyDirectStun", () => {
  it("no proxy, an engine with the switch: the looked-up address for this launch, the given profile untouched", async () => {
    const p = profile();
    const r = await applyDirectStun(p, () => true, {});
    expect(r.profile.webrtcIp).toBe(OWN);
    expect(r.ownIp).toBe(OWN);
    expect(r.warning).toBeUndefined();
    expect(p.webrtcIp).toBeUndefined();
    expect(lookup).toHaveBeenCalledTimes(1);
  });

  it("an IPv6 answer is passed on as it is, like the SDK", async () => {
    lookup.mockResolvedValue({ ok: true, ip: "2001:db8::7" });
    const r = await applyDirectStun(profile(), () => true, {});
    expect(r.profile.webrtcIp).toBe("2001:db8::7");
    expect(directStunArgs(["--webrtc-ip=2001:db8::7"], r.ownIp)).toEqual([SWITCH]);
  });

  it("a proxy: unchanged, no lookup, the engine is not even asked", async () => {
    const supports = vi.fn(() => true);
    const p = profile({ proxy: "socks5://u:p@gw.example.com:1080" });
    const r = await applyDirectStun(p, supports, {});
    expect(r).toEqual({ profile: p });
    expect(r.profile).toBe(p);
    expect(lookup).not.toHaveBeenCalled();
    expect(supports).not.toHaveBeenCalled();
  });

  it("a typed WebRTC IP: unchanged, no lookup", async () => {
    const p = profile({ webrtcIp: "198.51.100.9" });
    expect(await applyDirectStun(p, () => true, {})).toEqual({ profile: p });
    expect(lookup).not.toHaveBeenCalled();
  });

  it("an engine without the switch: unchanged, no lookup, no warning", async () => {
    const p = profile();
    const r = await applyDirectStun(p, () => false, {});
    expect(r).toEqual({ profile: p });
    expect(lookup).not.toHaveBeenCalled();
  });

  it("a lookup that fails: unchanged, with a warning that names the reason", async () => {
    lookup.mockResolvedValue({ ok: false, error: "timed out connecting to api.ipify.org:443" });
    const p = profile();
    const r = await applyDirectStun(p, () => true, {});
    expect(r.profile).toBe(p);
    expect(r.ownIp).toBeUndefined();
    expect(r.warning).toBe(ownAddressWarning("timed out connecting to api.ipify.org:443"));
    expect(r.warning).toMatch(/could not be looked up \(timed out connecting to api\.ipify\.org:443\)/);
    expect(directStunArgs(["--user-data-dir=x"], r.ownIp)).toEqual([]);
  });

  it("a lookup that throws is a failed lookup, never a failed launch", async () => {
    lookup.mockRejectedValue(new Error("boom"));
    const r = await applyDirectStun(profile(), () => true, {});
    expect(r.ownIp).toBeUndefined();
    expect(r.warning).toMatch(/\(boom\)/);
  });

  it("a failed lookup is not remembered: the next launch asks again", async () => {
    lookup.mockResolvedValueOnce({ ok: false, error: "x" });
    await applyDirectStun(profile(), () => true, {});
    expect((await applyDirectStun(profile(), () => true, {})).ownIp).toBe(OWN);
    expect(lookup).toHaveBeenCalledTimes(2);
  });

  it("one lookup serves 10 minutes, then it is asked again", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-08T10:00:00Z"));
    await applyDirectStun(profile(), () => true, {});
    vi.setSystemTime(new Date("2026-12-08T10:09:59Z"));
    expect((await applyDirectStun(profile({ id: "q" }), () => true, {})).ownIp).toBe(OWN);
    expect(lookup).toHaveBeenCalledTimes(1);
    vi.setSystemTime(new Date("2026-12-08T10:10:01Z"));
    lookup.mockResolvedValue({ ok: true, ip: "203.0.113.99" });
    expect((await applyDirectStun(profile(), () => true, {})).ownIp).toBe("203.0.113.99");
    expect(lookup).toHaveBeenCalledTimes(2);
  });

  it("a changed network (a VPN switched on) is looked up again at once", async () => {
    await applyDirectStun(profile(), () => true, {});
    network = "eth0|192.0.2.10,tun0|10.8.0.2";
    lookup.mockResolvedValue({ ok: true, ip: "198.51.100.50" });
    expect((await applyDirectStun(profile(), () => true, {})).ownIp).toBe("198.51.100.50");
    expect(lookup).toHaveBeenCalledTimes(2);
  });
});

describe("directStunArgs", () => {
  const base = ["--user-data-dir=x", "--fingerprint=seed"];
  it("only next to exactly the looked-up address", () => {
    expect(directStunArgs([...base, `--webrtc-ip=${OWN}`], OWN)).toEqual([SWITCH]);
    expect(directStunArgs(base, OWN)).toEqual([]); // no address on the line
    expect(directStunArgs([...base, "--webrtc-ip=198.51.100.9"], OWN)).toEqual([]); // another address
    expect(directStunArgs([...base, `--webrtc-ip=${OWN}`, "--webrtc-ip=198.51.100.9"], OWN)).toEqual([]); // two: the last would win
    expect(directStunArgs([...base, `--webrtc-ip=${OWN}`], undefined)).toEqual([]); // nothing was looked up
  });

  it("never next to a proxy switch, and never twice", () => {
    expect(directStunArgs([...base, `--webrtc-ip=${OWN}`, "--proxy-server=socks5://127.0.0.1:1080"], OWN)).toEqual([]);
    expect(directStunArgs([...base, `--webrtc-ip=${OWN}`, "--proxy-pac-url=http://x.example/p.pac"], OWN)).toEqual([]);
    expect(directStunArgs([...base, `--webrtc-ip=${OWN}`, SWITCH], OWN)).toEqual([]);
  });
});

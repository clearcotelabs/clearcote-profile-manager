// WebRTC in a profile without a proxy, as the SDK gives it to a launch without one (sdk geoip.ts
// directStunEligible + applyGeoipMode "webrtc", launchopts.ts webrtcDirectStunArgs).
//
// A PRO engine drops all WebRTC UDP while a persona is active, unless the launcher says there is no proxy
// at all: --webrtc-direct-stun (engine r54+, pro-r54-06). With it, and this computer's own public address
// in --webrtc-ip, the browser sends real STUN binding requests, so a page gets a host and a
// server-reflexive candidate as in Chrome, and a site's own STUN server sees the request the candidate came
// from. Without it WebRTC gathered no candidates in every proxy-less profile.
//
// The rules, the SDK's:
//   - only when the profile has no proxy, and no --proxy-server / --proxy-pac-url in its extra flags (the
//     engine checks the same two on its own command line and ignores the switch next to them);
//   - only with the address the launch itself just looked up. A WebRTC IP typed on the profile may name
//     another place on purpose, and real STUN would contradict it: that profile launches as before;
//   - only on an engine that has the switch. An older one launches as before, with no lookup;
//   - a lookup that fails never stops the launch: no address, no switch, and a warning;
//   - CLEARCOTE_GEOIP=0 (false / no / off) skips the lookup, as it does in the SDK.
// Also left alone: a profile whose extra flags set --webrtc-ip or a WebRTC IP handling policy themselves.
//
// The address is used for this launch only and never saved on the profile: a saved one would read as typed
// at the next launch.

import os from "node:os";
import { ownPublicIp } from "./geo";
import type { Profile } from "./types";

export const DIRECT_STUN_SWITCH = "webrtc-direct-stun";
export const GEOIP_ENV = "CLEARCOTE_GEOIP";

/** This computer's own exit rarely moves; one lookup serves the app for 10 minutes (the SDK's rule). */
const CACHE_MS = 10 * 60_000;
let cached: { ip: string; at: number; net: string } | null = null;

/** Test seam: the lookup, and what tells one network setup from another. */
// The lookup is reached through a function, not read at import: a test that stubs ./geo without it still loads this file.
export const ownIp: { lookup: typeof ownPublicIp; network: () => string } = {
  lookup: (timeoutMs) => ownPublicIp(timeoutMs),
  network: networkSignature,
};

/** For tests. */
export function resetOwnIpCache(): void {
  cached = null;
}

/**
 * The addresses of this computer's network interfaces. The app runs for days, unlike a script: a VPN switched
 * on or another network joined changes this, and the cached address is then looked up again at once.
 */
function networkSignature(): string {
  try {
    const out: string[] = [];
    for (const [name, list] of Object.entries(os.networkInterfaces()))
      for (const a of list ?? []) if (!a.internal) out.push(`${name}|${a.address}`);
    return out.sort().join(",");
  } catch {
    return "";
  }
}

const unset = (v: unknown) => v === undefined || v === null || String(v).trim() === "";
const USER_OWNED = ["--proxy-server", "--proxy-pac-url", "--webrtc-ip", "--force-webrtc-ip-handling-policy", `--${DIRECT_STUN_SWITCH}`];

/** Whether a profile is one this applies to: no proxy, no WebRTC IP of its own, nothing in its extra flags that decides it. */
export function directStunWanted(
  p: Pick<Profile, "proxy" | "webrtcIp" | "extraArgs">,
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  if (!unset(p.proxy) || !unset(p.webrtcIp)) return false;
  // "--webrtc-ip" also matches --webrtc-ip-handling-policy: a policy the user chose stays the only word on WebRTC.
  if ((p.extraArgs ?? []).some((a) => USER_OWNED.some((s) => a.startsWith(s)))) return false;
  return !/^(0|false|no|off)$/i.test((env[GEOIP_ENV] ?? "").trim());
}

export function ownAddressWarning(error: string | undefined): string {
  return `This computer's public address could not be looked up (${error || "no answer"}), so WebRTC gathers no ` +
    "candidates in this launch (calls and WebRTC checks will not connect). Pages load as usual; launch again once the lookup works.";
}

/**
 * For a profile {@link directStunWanted} on an engine with the switch: this computer's own public address as the
 * launch's WebRTC IP (`ownIp` names it for {@link directStunArgs}). Anything else comes back unchanged.
 */
export async function applyDirectStun(
  p: Profile,
  supports: () => boolean,
  env: NodeJS.ProcessEnv = process.env,
): Promise<{ profile: Profile; ownIp?: string; warning?: string }> {
  if (!directStunWanted(p, env) || !supports()) return { profile: p };
  const net = ownIp.network();
  let ip = cached && cached.net === net && Date.now() - cached.at < CACHE_MS ? cached.ip : undefined;
  if (!ip) {
    let r: { ok: boolean; ip?: string; error?: string };
    try {
      r = await ownIp.lookup();
    } catch (e) {
      r = { ok: false, error: (e as Error)?.message || String(e) };
    }
    if (!r.ok || !r.ip) return { profile: p, warning: ownAddressWarning(r.error) };
    ip = r.ip;
    cached = { ip, at: Date.now(), net };
  }
  return { profile: { ...p, webrtcIp: ip }, ownIp: ip };
}

/**
 * `--webrtc-direct-stun` for the finished command line, or nothing: only when the line carries exactly the
 * address {@link applyDirectStun} looked up and no proxy (the SDK's directStunEligible + webrtcDirectStunArgs).
 */
export function directStunArgs(argv: readonly string[], ownIp: string | undefined): string[] {
  if (!ownIp) return [];
  if (argv.some((a) => a.startsWith("--proxy-server") || a.startsWith("--proxy-pac-url"))) return [];
  const webrtc = argv.filter((a) => a.startsWith("--webrtc-ip="));
  if (webrtc.length !== 1 || webrtc[0] !== `--webrtc-ip=${ownIp}`) return [];
  return argv.includes(`--${DIRECT_STUN_SWITCH}`) ? [] : [`--${DIRECT_STUN_SWITCH}`];
}

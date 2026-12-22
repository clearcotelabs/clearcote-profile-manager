// What kind of computer the proxy's exit looks like on the network, next to what the profile says it is.
//
// A site never sees this computer's TCP packets behind a proxy: it sees the ones the proxy's exit device
// sends. Every operating system builds the first packet of a connection (the SYN) its own way: the order
// of its options, whether it carries timestamps, the hop count it starts from. Some checkers compare that
// with the operating system the browser reports, and flag a Windows browser whose packets come from a
// Linux or Android device. Nothing in the browser can change it; only another exit can.
//
// So "Check proxy" asks a page that echoes the SYN it received, through the proxy, and names the family.
// It only reports. A lookup that fails or a packet it cannot place says nothing at all.

import { fetchText } from "./geo";
import type { ParsedProxy } from "./proxyargs";

export type OsFamily = "windows" | "linux" | "macos";

export interface ExitOs {
  /** What the exit's packets look like. */
  looks: OsFamily;
  /** What the profile reports to pages. */
  claims: OsFamily;
  match: boolean;
}

/** The page asked for the SYN it saw: our own echo (the cc-tcp-echo service), which answers
 *  {"os", "tcpip": {"tcp_syn": {"option_order", ...}}}. Set the variable to another echo with the same
 *  answer, or to "off". */
export const TCP_ECHO_URL = "https://tcp.clearcotelabs.com/";
export const TCP_ECHO_ENV = "CLEARCOTE_TCP_ECHO_URL";

export function tcpEchoUrl(env: NodeJS.ProcessEnv = process.env): string | null {
  const v = (env[TCP_ECHO_ENV] || "").trim();
  if (/^(off|0|false|no)$/i.test(v)) return null;
  return /^https?:\/\//i.test(v) ? v : TCP_ECHO_URL;
}

/** The family a SYN's option order belongs to, or null when it fits none of them. */
export function familyOfSyn(optionOrder: unknown): OsFamily | null {
  const o = String(optionOrder ?? "").toLowerCase().replace(/\s+/g, "");
  if (o === "mss,nop,wscale,nop,nop,sackok") return "windows";
  if (o.startsWith("mss,sackok,timestamp,nop,wscale")) return "linux";
  if (o.startsWith("mss,nop,wscale,nop,nop,timestamp,sackok")) return "macos";
  return null;
}

/** Reads the echo's JSON answer. */
export function familyFromEcho(body: string): OsFamily | null {
  try {
    const d = JSON.parse(body) as { tcpip?: { tcp_syn?: { option_order?: unknown } } };
    return familyOfSyn(d?.tcpip?.tcp_syn?.option_order);
  } catch {
    return null;
  }
}

/** The family a profile's platform belongs to. Android runs on the Linux network stack, iOS on Apple's. */
export function familyOfPlatform(platform: unknown, host: NodeJS.Platform | string = process.platform): OsFamily {
  const p = String(platform ?? "").toLowerCase() || (host === "win32" ? "windows" : host === "darwin" ? "macos" : String(host));
  if (p.startsWith("win")) return "windows";
  if (p.startsWith("mac") || p === "darwin" || p === "ios") return "macos";
  if (p === "linux" || p === "android" || p.startsWith("chrome")) return "linux";
  return "windows";
}

/** Asks the echo through `proxy`. Null when it cannot tell; never throws. */
export async function exitOs(
  proxy: ParsedProxy | null,
  platform: unknown,
  timeoutMs = 12000,
  fetcher?: (url: string, proxy: ParsedProxy | null, timeoutMs: number) => Promise<string>,
  env: NodeJS.ProcessEnv = process.env,
): Promise<ExitOs | null> {
  const url = tcpEchoUrl(env);
  if (!url || !proxy) return null;
  try {
    const looks = familyFromEcho(await (fetcher ?? fetchText)(url, proxy, timeoutMs));
    if (!looks) return null;
    const claims = familyOfPlatform(platform);
    return { looks, claims, match: looks === claims };
  } catch {
    return null;
  }
}

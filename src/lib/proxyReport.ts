// What a proxy check and a launch mean, in words. Pure, so the editor, the launch message and the
// tests share one wording.

import type { ProxyCheck, UdpVerdict } from "./ipc";
import type { LastGeo, Profile } from "@/types/profile";
import { webrtcIpFollowsProxy } from "../../electron/proxyargs";
import { t, tx } from "./i18n";

export type Tone = "ok" | "warn" | "bad";

/** "exits in Amsterdam, Netherlands (81.2.3.4)", or "exits at 81.2.3.4" when the place is not known. */
const exitsAt = (g: { country?: string; city?: string; ip?: string }) => {
  const place = [g.city, g.country].filter(Boolean).join(", ");
  return place ? t("exits in {place} ({ip})", { place, ip: g.ip ?? "?" }) : t("exits at {ip}", { ip: g.ip ?? t("an unknown address") });
};

/** One line on UDP: what the result means for "Relay UDP through the proxy" and for WebRTC. */
export function udpLine(v: UdpVerdict | undefined, detail?: string): { tone: Tone; text: string } | null {
  switch (v) {
    case "works":
      return { tone: "ok", text: t("UDP passes through this proxy, so “Relay UDP through the proxy” will work.") };
    case "refused":
      return {
        tone: "warn",
        text: t("UDP: this proxy refuses it. WebRTC stays blocked, which is safe; “Relay UDP through the proxy” does nothing here."),
      };
    case "no-reply":
      return { tone: "warn", text: t("UDP: the proxy accepted it, but nothing came back. Treat it as not working; WebRTC stays blocked (safe).") };
    case "not-socks":
      return { tone: "warn", text: t("UDP: an HTTP proxy cannot carry it. WebRTC stays blocked, which is safe.") };
    case "error":
      return { tone: "warn", text: detail ? t("UDP could not be tested: {detail}.", { detail: detail.replace(/\.$/, "") }) : t("UDP could not be tested.") };
    default:
      return null;
  }
}

/** What the browser will report over WebRTC when the proxy now exits at `exit`, given the profile's
 *  stored WebRTC IP. One line, or null when they agree (or nothing is stored). Residential sticky
 *  sessions move every few minutes; an address the app resolved is refreshed at launch, one the user
 *  typed is kept — and will disagree with HTTP. */
export function webrtcIpLine(stored: (Pick<Profile, "webrtcIp" | "lastGeo"> & Partial<Pick<Profile, "proxy" | "socks5Udp">>) | undefined, exit: string | undefined): { tone: Tone; text: string } | null {
  const ip = stored?.webrtcIp;
  if (!ip || !exit || ip === exit) return null;
  // Behind a proxy without Relay UDP a launch leaves a looked-up WebRTC IP out (electron/launcher.ts applyGeoip):
  // there is no address to keep in step with the exit.
  const relayed = !!stored?.socks5Udp && /^socks5h?:\/\//i.test(String(stored?.proxy ?? "").trim());
  if (webrtcIpFollowsProxy(stored) && stored?.proxy && !relayed) return null;
  if (webrtcIpFollowsProxy(stored)) {
    return { tone: "ok", text: t("The exit has moved since “Resolve from proxy” stored {ip} as the WebRTC IP. Each launch looks it up again, so the browser will report {exit}.", { ip, exit }) };
  }
  return {
    tone: "warn",
    text: t("WebRTC IP is set to {ip}, which is not this exit: pages will see HTTP from {exit} and WebRTC from {ip}. Clear the field, or click “Resolve from proxy”, to keep them together.", { ip, exit }),
  };
}

const OS_NAME = { windows: "Windows", linux: "Linux/Android", macos: "macOS/iOS" } as const;

/** One line on the exit's network packets: only when they look like another kind of computer than the
 *  profile reports. The proxy's exit device sends them, so only another exit changes it. */
export function exitOsLine(o: ProxyCheck["exitOs"]): { tone: Tone; text: string } | null {
  if (!o || o.match) return null;
  return {
    tone: "warn",
    text: t("This exit's network packets look like {exit}, while the profile reports {profile}. Some checkers flag that. The proxy's exit device sends them, so only another exit or proxy changes it.", {
      exit: OS_NAME[o.looks],
      profile: OS_NAME[o.claims],
    }),
  };
}

/** Check with Relay UDP off: why UDP was left alone. The editor offers "Test UDP" next to it. */
export const UDP_NOT_TESTED =
  tx("UDP not tested: with “Relay UDP through the proxy” off the browser sends none through this proxy, and a test can move a sticky session to another exit.");

/** The warning the editor shows before an explicit UDP test. */
export const UDP_TEST_WARNING =
  tx("Many residential proxies move a sticky session to another exit the first time UDP goes through it, and keep it there. Test anyway?");

/** Check found that UDP passes and Relay UDP is off: the editor offers to turn it on. Never switched
 *  on by itself — the test already moved the sticky session once, and the user decides whether
 *  HTTP/3 and WebRTC should go through this proxy. */
export function offersRelayUdp(c: ProxyCheck, p: Pick<Profile, "proxy" | "socks5Udp">): boolean {
  return !!c.ok && c.udp === "works" && !p.socks5Udp && /^socks5/i.test(String(p.proxy ?? "").trim());
}

/** Next to the offer: what turning Relay UDP on changes. */
export const RELAY_UDP_OFFER =
  tx("Turn it on to send WebRTC and HTTP/3 through this proxy too, as Chrome does without a proxy. The test already moved the session, so it should stay on this exit.");

/** The editor's "Check" result. `stored` is the profile being edited, for the WebRTC IP comparison. */
export function describeCheck(c: ProxyCheck, stored?: Pick<Profile, "webrtcIp" | "lastGeo"> & Partial<Pick<Profile, "proxy" | "socks5Udp">>): { tone: Tone; lines: string[] } {
  if (!c.ok || !c.geo?.ok) return { tone: "bad", lines: [t("Doesn't work: {reason}.", { reason: c.error || c.geo?.error || t("no answer through this proxy") }).replace(/\.\.$/, ".")] };
  const g = c.geo;
  const exit = exitsAt(g);
  const lines = [
    c.ms != null
      ? t("Works · {exit} · answered in {s} s", { exit, s: (c.ms / 1000).toFixed(1) })
      : t("Works · {exit}", { exit }),
  ];
  const u = udpLine(c.udp, c.udpDetail);
  if (u) lines.push(u.text);
  if (c.udpSkipped) lines.push(t(UDP_NOT_TESTED));
  if (c.moved) lines.push(t("The UDP test moved this session from {from} to {to}. It stays on {to} from now on.", { from: c.moved.from, to: c.moved.to }));
  const w = webrtcIpLine(stored, g.ip);
  if (w) lines.push(w.text);
  const os = exitOsLine(c.exitOs);
  if (os) lines.push(os.text);
  return { tone: w?.tone === "warn" || os ? "warn" : "ok", lines };
}

/** The message after a launch: where the profile exits, whether its region follows the proxy, and
 *  a typed WebRTC IP that does not match the exit. */
export function launchReport(p: Pick<Profile, "proxy" | "geoip" | "timezone" | "acceptLanguage" | "webrtcIp" | "lastGeo"> & Partial<Pick<Profile, "socks5Udp">>, name: string, last?: LastGeo): string {
  if (!p.proxy) return t("Launched “{name}” · no proxy: it uses this computer's own connection.", { name });
  const exit = last?.ip ? exitsAt(last) : t("through its proxy");
  const region =
    p.geoip !== false
      ? p.timezone && p.acceptLanguage
        ? t(" · time zone and language as you set them")
        : t(" · time zone and language follow the proxy")
      : "";
  const w = webrtcIpLine(p, last?.ip);
  const webrtc = w?.tone === "warn" ? t(" · WebRTC reports {ip}, not this exit", { ip: String(p.webrtcIp) }) : "";
  return t("Launched “{name}” · {exit}{region}{webrtc}.", { name, exit, region, webrtc });
}

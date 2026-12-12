// What of a profile the team shares, and what stays on each computer.
//
// Shared: everything that makes the identity, secrets included (proxy login, 2FA secret, task values, cookie
// key): the files are sealed, and without them a teammate could not use the profile. Stays here: where the
// browser data lives, when it was last launched, where the proxy last exited, and switches that run programs
// or touch files. A captured fingerprint travels as its own file, named by its content.
//
// Pure: pinned by tests/team.content.test.ts.

import crypto from "node:crypto";
import { refusedArgs } from "../riskyargs";
import { webrtcIpFollowsProxy } from "../proxyargs";
import type { Profile } from "../types";

/** A captured fingerprint, by content: the same capture can have another file name on another computer. */
export interface FpRef {
  sha256: string;
  name: string;
}

export interface SharedContent {
  profile: Record<string, unknown>;
  fp?: FpRef;
}

/** Never sent. */
const LOCAL_ONLY = ["userDataDir", "lastLaunchedAt", "updatedAt", "fingerprintProfile"] as const;
/** Sent, but a difference in them is not a change: a launch refreshes the first two by itself. */
const NOT_A_CHANGE = ["lastGeo", "createdAt", "id"] as const;

export const sha256 = (data: string | Buffer) => crypto.createHash("sha256").update(data).digest("hex");

/** JSON with sorted keys and without undefined, so equal content is an equal string. */
export function stable(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map((x) => stable(x === undefined ? null : x)).join(",")}]`;
  if (v && typeof v === "object") {
    const o = v as Record<string, unknown>;
    return `{${Object.keys(o).filter((k) => o[k] !== undefined).sort().map((k) => `${JSON.stringify(k)}:${stable(o[k])}`).join(",")}}`;
  }
  return JSON.stringify(v) ?? "null";
}

export function toShared(p: Profile, fp?: FpRef): SharedContent {
  const profile = JSON.parse(JSON.stringify(p)) as Record<string, unknown>;
  for (const k of LOCAL_ONLY) delete profile[k];
  const risky = refusedArgs(p.extraArgs);
  if (risky.length) profile.extraArgs = (p.extraArgs ?? []).filter((a) => !risky.includes(a));
  return fp ? { profile, fp } : { profile };
}

/** Equal hashes = nothing a teammate would call a change. */
export function contentHash(c: SharedContent): string {
  const p: Record<string, unknown> = { ...c.profile };
  // The proxy's last exit, written by the app at each launch, not by a person (launcher.ts).
  if (webrtcIpFollowsProxy(p as { webrtcIp?: string; lastGeo?: { ip?: string } })) delete p.webrtcIp;
  for (const k of NOT_A_CHANGE) delete p[k];
  // "No extra flags" is written as [] or not at all.
  for (const [k, v] of Object.entries(p)) if (Array.isArray(v) && v.length === 0) delete p[k];
  return sha256(stable({ p, fp: c.fp?.sha256 }));
}

const strings = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : undefined);

/**
 * The profile to save here for what a teammate shared. `local` is this computer's copy, whose own parts are
 * kept; `fpFile` is the captured fingerprint's file name here.
 */
export function fromShared(id: string, c: SharedContent, at: string, local: Profile | null, fpFile?: string): Profile {
  const p = { ...c.profile } as Record<string, unknown>;
  for (const k of LOCAL_ONLY) delete p[k];
  // Another version of the app (or a damaged file) must not put a shape in here the window cannot show.
  for (const k of ["tags", "extensions", "extraArgs", "canvasBridgeAllow", "canvasBridgeDeny"]) {
    if (p[k] === undefined) continue;
    const list = strings(p[k]);
    if (list) p[k] = list;
    else delete p[k];
  }
  if (p.vars !== undefined && !(Array.isArray(p.vars) && p.vars.every((v) => v && typeof v.key === "string" && typeof v.value === "string"))) delete p.vars;

  const theirs = (p.extraArgs as string[] | undefined) ?? [];
  const refused = refusedArgs(theirs);
  const args = [...theirs.filter((a) => !refused.includes(a)), ...refusedArgs(local?.extraArgs)];
  if (args.length) p.extraArgs = args;
  else delete p.extraArgs;

  // Same proxy: this computer's own last lookup is as good, and changes with every launch here.
  const sameProxy = local && stable(local.proxy) === stable(p.proxy);
  const follows = webrtcIpFollowsProxy(p as { webrtcIp?: string; lastGeo?: { ip?: string } });
  if (sameProxy && local.lastGeo) {
    p.lastGeo = local.lastGeo;
    if (follows) p.webrtcIp = local.lastGeo.ip ?? p.webrtcIp;
  }
  return {
    ...(p as unknown as Profile),
    id,
    name: typeof p.name === "string" ? p.name : id,
    fingerprint: String(p.fingerprint ?? ""),
    createdAt: local?.createdAt || (typeof p.createdAt === "string" ? p.createdAt : at),
    updatedAt: at,
    ...(fpFile ? { fingerprintProfile: fpFile } : {}),
    ...(local?.userDataDir ? { userDataDir: local.userDataDir } : {}),
    ...(local?.lastLaunchedAt ? { lastLaunchedAt: local.lastLaunchedAt } : {}),
  };
}

/** Fields whose value is never put on screen side by side. */
const SECRET = new Set(["encryptionKey", "totp", "canvasBridgeAuth", "vars"]);

export interface FieldDiff {
  field: string;
  /** One per version, in their order; null for a secret, where only "they differ" is said. */
  values: (string | null)[];
}

function show(field: string, v: unknown): string | null {
  if (v === undefined || v === null || v === "") return "";
  if (SECRET.has(field)) return null;
  if (field === "proxy") {
    const s = typeof v === "string" ? v : String((v as { server?: string }).server ?? "");
    return s.replace(/^([a-z0-9]+:\/\/)?[^@/]*@/i, "$1"); // never the login
  }
  const s = typeof v === "string" ? v : Array.isArray(v) && v.every((x) => typeof x !== "object") ? v.join(", ") : stable(v);
  return s.length > 120 ? `${s.slice(0, 117)}…` : s;
}

/** The fields in which these versions differ, for the "which one?" dialog. */
export function diffContents(versions: SharedContent[]): FieldDiff[] {
  const view = versions.map((c) => {
    const p: Record<string, unknown> = { ...c.profile };
    if (webrtcIpFollowsProxy(p as { webrtcIp?: string; lastGeo?: { ip?: string } })) delete p.webrtcIp;
    for (const k of NOT_A_CHANGE) delete p[k];
    for (const [k, v] of Object.entries(p)) if (Array.isArray(v) && !v.length) delete p[k];
    delete p.fingerprintProfileMeta;
    return { p, fp: c.fp };
  });
  const out: FieldDiff[] = [];
  for (const k of [...new Set(view.flatMap((v) => Object.keys(v.p)))].sort()) {
    if (new Set(view.map((v) => stable(v.p[k]))).size < 2) continue;
    const values = view.map((v) => show(k, v.p[k]));
    // Only the hidden part differs (a proxy's login), or what was cut off: say that, not the same text twice.
    out.push({ field: k, values: new Set(values).size > 1 ? values : values.map(() => null) });
  }
  if (new Set(view.map((v) => v.fp?.sha256 ?? "")).size > 1) out.push({ field: "fingerprintProfile", values: view.map((v) => v.fp?.name ?? "") });
  return out;
}

// What "signed in" is made of, and how it travels with a shared profile: cookies, localStorage, IndexedDB.
//
// The cookie database itself does not travel: its values are sealed with a key the computer keeps. So cookies
// are read from the running browser over the DevTools pipe the launch opens anyway (cookiejar.ts) and set the
// same way at the next launch, on any computer, system or build. The two storage folders are not sealed and
// are copied as files, only while no browser is running on them.
//
//   archive = gzip( "CCL1" | u32 length of the manifest | manifest JSON | the files back to back )
//
// An archive comes from a teammate, so everything in it is checked: a path can only land inside the two
// storage folders. Session cookies are left out, as Chrome drops them when it restarts.
//
// Pure apart from the two functions that read and write the folders. Pinned by tests/team.logins.test.ts.

import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { promisify } from "node:util";

const gzip = promisify(zlib.gzip);
const gunzip = promisify(zlib.gunzip);

const MAGIC = Buffer.from("CCL1");
/** The folders under Default/ that travel. IndexedDB goes last: it is what is left out when there is too much. */
export const ROOTS = ["Local Storage", "IndexedDB"] as const;
/** What the archive may take, unpacked. */
export const MAX_UNPACKED = 200 * 1024 * 1024;
const MAX_FILES = 20_000;
const MAX_COOKIES = 10_000;

export type Cookie = Record<string, unknown> & { name: string; value: string; domain: string };
export interface LoginFile {
  /** Under Default/, with "/". */
  p: string;
  data: Buffer;
}
export interface Logins {
  cookies: Cookie[];
  files: LoginFile[];
  /** The folders this one stands for: one that is not named was too big, and is left as it is on arrival. */
  roots: string[];
}

/** What Storage.setCookies accepts; the rest of what getCookies says is dropped. */
const FIELDS = ["name", "value", "domain", "path", "secure", "httpOnly", "sameSite", "expires", "priority", "sourceScheme", "sourcePort", "partitionKey"];

/** The cookies that outlive a restart of the browser, as Storage.setCookies takes them. */
export function lastingCookies(list: unknown, nowSec = Date.now() / 1000): Cookie[] {
  const out: Cookie[] = [];
  for (const c of Array.isArray(list) ? (list as Record<string, unknown>[]) : []) {
    if (!c || typeof c.name !== "string" || typeof c.value !== "string" || typeof c.domain !== "string") continue;
    if (c.session || !(typeof c.expires === "number" && c.expires > nowSec)) continue;
    const p: Record<string, unknown> = {};
    for (const k of FIELDS) if (c[k] !== undefined && c[k] !== null) p[k] = c[k];
    out.push(p as Cookie);
    if (out.length >= MAX_COOKIES) break;
  }
  return out;
}

/** The sites with the most cookies, for "which logins do you want to keep?". */
export function topSites(cookies: Cookie[], n = 6): string[] {
  const count = new Map<string, number>();
  for (const c of cookies) {
    const d = c.domain.replace(/^\./, "").replace(/^www\./, "");
    count.set(d, (count.get(d) ?? 0) + 1);
  }
  return [...count].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, n).map(([d]) => d);
}

export function safePath(p: unknown): p is string {
  if (typeof p !== "string" || !p || p.length > 400 || /[\\:\0]/.test(p)) return false;
  const parts = p.split("/");
  // Windows drops trailing dots and spaces from a name, so ".. " would climb out.
  if (parts.some((s) => !s || /^\.+$/.test(s.trim()) || /[. ]$/.test(s))) return false;
  return parts.length >= 2 && (ROOTS as readonly string[]).includes(parts[0]);
}

export async function packLogins(l: Logins): Promise<Buffer> {
  const manifest = Buffer.from(JSON.stringify({ v: 1, cookies: l.cookies, roots: l.roots, files: l.files.map((f) => ({ p: f.p, n: f.data.length })) }));
  const len = Buffer.alloc(4);
  len.writeUInt32BE(manifest.length);
  return gzip(Buffer.concat([MAGIC, len, manifest, ...l.files.map((f) => f.data)]), { level: 5 });
}

/** Throws on anything that is not a whole, sound archive. */
export async function unpackLogins(buf: Buffer): Promise<Logins> {
  const raw = await gunzip(buf, { maxOutputLength: MAX_UNPACKED + 64 * 1024 * 1024 });
  if (raw.length < 8 || !raw.subarray(0, 4).equals(MAGIC)) throw new Error("not a login archive");
  const end = 8 + raw.readUInt32BE(4);
  if (end > raw.length) throw new Error("truncated login archive");
  const m = JSON.parse(raw.subarray(8, end).toString("utf8")) as { v?: number; cookies?: unknown; roots?: unknown; files?: { p?: unknown; n?: unknown }[] };
  if (m?.v !== 1 || !Array.isArray(m.files) || !Array.isArray(m.cookies) || !Array.isArray(m.roots) || m.files.length > MAX_FILES) throw new Error("bad login archive");
  const roots = ROOTS.filter((r) => (m.roots as unknown[]).includes(r)) as string[];
  const files: LoginFile[] = [];
  let off = end;
  for (const f of m.files) {
    const n = f?.n;
    if (!safePath(f?.p) || !roots.includes(f.p.split("/")[0]) || typeof n !== "number" || !Number.isInteger(n) || n < 0 || off + n > raw.length) throw new Error("bad file in login archive");
    files.push({ p: f.p, data: raw.subarray(off, off + n) });
    off += n;
  }
  if (off !== raw.length) throw new Error("trailing data in login archive");
  return { cookies: lastingCookies(m.cookies), files, roots };
}

/** Read the storage folders of a browser that is not running. A folder that would be too much is left out whole. */
export async function readStorage(userDataDir: string, max = MAX_UNPACKED): Promise<{ files: LoginFile[]; roots: string[] }> {
  const base = path.join(userDataDir, "Default");
  const files: LoginFile[] = [];
  const roots: string[] = [];
  let total = 0;
  for (const root of ROOTS) {
    const found: { p: string; size: number }[] = [];
    const walk = async (rel: string): Promise<void> => {
      const entries = await fs.promises.readdir(path.join(base, ...rel.split("/")), { withFileTypes: true }).catch(() => []);
      for (const e of entries) {
        const p = `${rel}/${e.name}`;
        if (e.isDirectory()) await walk(p);
        // LOCK belongs to the running database; LOG is its diary, never read back.
        else if (e.isFile() && !/^(LOCK|LOG|LOG\.old)$/.test(e.name) && safePath(p)) found.push({ p, size: (await fs.promises.stat(path.join(base, ...p.split("/")))).size });
      }
    };
    await walk(root);
    const size = found.reduce((a, f) => a + f.size, 0);
    if (total + size > max || files.length + found.length > MAX_FILES) continue;
    total += size;
    roots.push(root);
    for (const f of found) files.push({ p: f.p, data: await fs.promises.readFile(path.join(base, ...f.p.split("/"))) });
  }
  return { files, roots };
}

/** Put a teammate's storage in place of what is here. Only while no browser runs on this folder. */
export async function writeStorage(userDataDir: string, l: Pick<Logins, "files" | "roots">): Promise<void> {
  const base = path.join(userDataDir, "Default");
  for (const root of ROOTS) if (l.roots.includes(root)) await fs.promises.rm(path.join(base, root), { recursive: true, force: true, maxRetries: 3 });
  for (const f of l.files) {
    if (!safePath(f.p)) continue;
    const dest = path.join(base, ...f.p.split("/"));
    await fs.promises.mkdir(path.dirname(dest), { recursive: true });
    await fs.promises.writeFile(dest, f.data);
  }
}

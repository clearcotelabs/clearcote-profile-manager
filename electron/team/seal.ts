// What makes a team folder unreadable to whoever stores it.
//
// The team key is 32 random bytes made on the creator's computer and passed on in the invite code. Each file
// is sealed on its own (AES-256-GCM) with a subkey for its kind, and the file's path inside the folder is
// authenticated with it: a file moved or renamed to pose as another one does not open.
//
//   file   = "CCT1" | nonce (12) | tag (16) | ciphertext of JSON
//   invite = "cct1." base64url( team id (8) | epoch (1) | key (32) | first 4 bytes of sha256 of those )
//
// No Electron and no file access here.

import crypto from "node:crypto";

const MAGIC = Buffer.from("CCT1");
const INVITE_PREFIX = "cct1.";
const HEAD = MAGIC.length + 12 + 16;

export interface TeamKey {
  /** 16 hex characters; also in the folder's team.json, so a code for another team is recognised. */
  teamId: string;
  epoch: number;
  key: Buffer;
}

export function newTeamKey(): TeamKey {
  return { teamId: crypto.randomBytes(8).toString("hex"), epoch: 1, key: crypto.randomBytes(32) };
}

/** A member is one install of the app: their own files in the folder carry this id. */
export const newMemberId = () => crypto.randomBytes(6).toString("hex");
export const isMemberId = (s: unknown): s is string => typeof s === "string" && /^[0-9a-f]{12}$/.test(s);

const check = (b: Buffer) => crypto.createHash("sha256").update(b).digest().subarray(0, 4);

export function encodeInvite(k: TeamKey): string {
  const body = Buffer.concat([Buffer.from(k.teamId, "hex"), Buffer.from([k.epoch]), k.key]);
  return INVITE_PREFIX + Buffer.concat([body, check(body)]).toString("base64url");
}

/** The key in an invite code, or null when it was cut short or mistyped. Spaces and line breaks are fine. */
export function decodeInvite(code: unknown): TeamKey | null {
  const s = String(code ?? "").replace(/\s+/g, "");
  if (!s.toLowerCase().startsWith(INVITE_PREFIX)) return null;
  const raw = Buffer.from(s.slice(INVITE_PREFIX.length), "base64url");
  if (raw.length !== 45) return null;
  const body = raw.subarray(0, 41);
  if (!check(body).equals(raw.subarray(41))) return null;
  return { teamId: body.subarray(0, 8).toString("hex"), epoch: body[8], key: Buffer.from(body.subarray(9)) };
}

export class Sealer {
  private readonly subkeys = new Map<string, Buffer>();
  constructor(private readonly team: TeamKey) {}

  private subkey(kind: string): Buffer {
    let k = this.subkeys.get(kind);
    if (!k) {
      k = Buffer.from(crypto.hkdfSync("sha256", this.team.key, Buffer.from(this.team.teamId, "hex"), `clearcote:team:v1:${kind}`, 32));
      this.subkeys.set(kind, k);
    }
    return k;
  }

  /** `path` is the file's path inside the epoch folder, with "/"; its first segment is the kind. */
  seal(path: string, value: unknown): Buffer {
    return this.sealBytes(path, Buffer.from(JSON.stringify(value), "utf8"));
  }

  sealBytes(path: string, data: Buffer): Buffer {
    const nonce = crypto.randomBytes(12);
    const c = crypto.createCipheriv("aes-256-gcm", this.subkey(path.split("/")[0]), nonce);
    c.setAAD(Buffer.from(path, "utf8"));
    const ct = Buffer.concat([c.update(data), c.final()]);
    return Buffer.concat([MAGIC, nonce, c.getAuthTag(), ct]);
  }

  /** The value, or undefined when it does not open: another key, another path, half synced. Never throws. */
  open(path: string, data: Buffer): unknown {
    const raw = this.openBytes(path, data);
    try {
      return raw && JSON.parse(raw.toString("utf8"));
    } catch {
      return undefined;
    }
  }

  openBytes(path: string, data: Buffer): Buffer | undefined {
    if (data.length < HEAD || !data.subarray(0, 4).equals(MAGIC)) return undefined;
    try {
      const d = crypto.createDecipheriv("aes-256-gcm", this.subkey(path.split("/")[0]), data.subarray(4, 16));
      d.setAAD(Buffer.from(path, "utf8"));
      d.setAuthTag(data.subarray(16, HEAD));
      return Buffer.concat([d.update(data.subarray(HEAD)), d.final()]);
    } catch {
      return undefined;
    }
  }

  /** A folder or file name that says nothing: profile ids are made from profile names. */
  opaque(kind: string, name: string): string {
    return crypto.createHmac("sha256", this.subkey(`name:${kind}`)).update(name).digest("hex").slice(0, 32);
  }
}

// This computer's side of a team: its profiles, its captured fingerprints, and what it remembers about the
// team (<ROOT>/team.json, the key in it sealed by the system's key store). See sync.ts.

import fs from "node:fs";
import path from "node:path";
import * as profiles from "../profiles";
import { FINGERPRINTS_DIR, ROOT, ensureDirs } from "../store";
import { summarizeFingerprint } from "../fpmeta";
import { sha256 } from "./content";
import { readStorage, writeStorage } from "./logins";
import type { LocalStore, TeamState } from "./sync";

const STATE_FILE = path.join(ROOT, "team.json");
const OUTBOX = path.join(ROOT, "team-outbox");
const boxFile = (id: string) => {
  if (!profiles.isSafeId(id)) throw new Error("Invalid profile id.");
  return path.join(OUTBOX, `${id}.bin`);
};
const dataDir = (id: string) => {
  const p = profiles.getProfile(id);
  if (!p) throw new Error("This profile is not here any more.");
  return profiles.userDataDirOf(p);
};

export function readTeamState(): TeamState | null {
  try {
    const s = JSON.parse(fs.readFileSync(STATE_FILE, "utf8")) as TeamState;
    return s?.v === 1 && typeof s.folder === "string" && typeof s.key === "string" && s.me?.id && s.items ? s : null;
  } catch {
    return null;
  }
}

export function writeTeamState(s: TeamState | null): void {
  if (!s) return fs.rmSync(STATE_FILE, { force: true });
  fs.mkdirSync(ROOT, { recursive: true });
  const tmp = `${STATE_FILE}.tmp`;
  const text = JSON.stringify(s, null, 2);
  // 0600: where there is no key store, this file holds the team key.
  fs.writeFileSync(tmp, text, { encoding: "utf8", mode: 0o600 });
  try {
    fs.renameSync(tmp, STATE_FILE);
  } catch {
    // Windows: something has the old one open for a moment.
    fs.writeFileSync(STATE_FILE, text, { encoding: "utf8", mode: 0o600 });
    fs.rmSync(tmp, { force: true });
  }
}

/** Is this profile on a team's list, as last saved here? For the helper, which does not sync itself. */
export function sharedWithTeam(id: string): boolean {
  const it = readTeamState()?.items[id];
  return !!it && !it.removing;
}

/** A fingerprint file is read for every comparison: once per version of the file is enough. */
const fpCache = new Map<string, { stamp: string; json: string }>();

function readFp(file: string): string | null {
  try {
    const st = fs.statSync(file);
    const stamp = `${st.mtimeMs}:${st.size}`;
    const hit = fpCache.get(file);
    if (hit?.stamp === stamp) return hit.json;
    const json = fs.readFileSync(file, "utf8");
    fpCache.set(file, { stamp, json });
    return json;
  } catch {
    return null;
  }
}

export const localStore: LocalStore = {
  ids: () => profiles.listProfiles().map((p) => p.id),
  get: (id) => profiles.getProfile(id),
  put: (p) => profiles.putProfile(p),
  trash: (id) => {
    profiles.purgeTrash();
    return profiles.trashProfile(id).ok;
  },
  hasData: (id) => {
    const p = profiles.getProfile(id);
    return !!p && (!!p.lastLaunchedAt || fs.existsSync(profiles.userDataDirOf(p)));
  },
  readFingerprint: (ref) => {
    const json = readFp(path.isAbsolute(ref) ? ref : path.join(FINGERPRINTS_DIR, ref));
    return json === null ? null : { name: path.basename(ref), json };
  },
  saveFingerprint: (name, json) => {
    if (!summarizeFingerprint(JSON.parse(json)).ok) throw new Error("The team's captured fingerprint is not one this app can use.");
    ensureDirs();
    const base = path.basename(name).replace(/\.json$/i, "").replace(/[^a-zA-Z0-9._-]/g, "_").replace(/^\.+/, "").slice(0, 80) || "fingerprint";
    // The name is taken by another capture here: other profiles use that one, so this gets its own name.
    for (const file of [`${base}.json`, `${base}-${sha256(json).slice(0, 8)}.json`]) {
      const dest = path.join(FINGERPRINTS_DIR, file);
      const there = readFp(dest);
      if (there === json) return file;
      if (there === null && !fs.existsSync(dest)) {
        fs.writeFileSync(dest, json, "utf8");
        return file;
      }
    }
    throw new Error("The captured fingerprint could not be saved.");
  },
  validId: profiles.isSafeId,
  hasSession: (id) => {
    const p = profiles.getProfile(id);
    return !!p && fs.existsSync(path.join(profiles.userDataDirOf(p), "Default"));
  },
  readStorage: async (id) => readStorage(dataDir(id)),
  writeStorage: async (id, l) => writeStorage(dataDir(id), l),
  outbox: {
    ids: () => {
      try {
        return fs.readdirSync(OUTBOX).filter((f) => f.endsWith(".bin")).map((f) => f.slice(0, -4));
      } catch {
        return [];
      }
    },
    read: (id) => {
      try {
        return fs.readFileSync(boxFile(id));
      } catch {
        return null;
      }
    },
    write: (id, data) => {
      fs.mkdirSync(OUTBOX, { recursive: true });
      // Whole or not at all: the app can be quitting.
      fs.writeFileSync(`${boxFile(id)}.tmp`, data, { mode: 0o600 });
      fs.renameSync(`${boxFile(id)}.tmp`, boxFile(id));
    },
    drop: (id) => fs.rmSync(boxFile(id), { force: true }),
  },
};

// One list of profiles for a team, through a folder the team already shares. No server of ours is involved:
// each computer reads and writes sealed files there (seal.ts), and the sync tool or network drive carries them.
// See docs/team-space.md.
//
// THE LOCAL COPY STAYS THE WORKING COPY. The app keeps reading and writing profiles/<id>.json as before and
// works with the folder offline. A pass compares three things per shared profile: the copy here, what it was
// when last in step (state.items), and the current version in the folder (revs.ts). Because a change here is
// found by comparing, it does not matter who wrote it: the editor, a bulk edit, the web version's helper.
//
//   changed here             -> written to the folder as a new revision, on top of what this computer had seen
//   one current version      -> saved here when it is newer
//   several current versions -> two people changed it without seeing each other: nothing is touched here, both
//                               stay, and the window asks which one to keep
//   deleted there            -> an edit made at the same time wins over a delete. Otherwise it goes from this
//                               list, except when it has been used here: then it stays as a personal profile,
//                               because its logins exist nowhere else.
//
// Files that have not arrived, or do not open, are "not there yet", never "deleted".
//
// LOGINS (logins.ts) follow the same rules in state/, one revision per closed browser, with their bytes beside
// it in blobs/. They are only read and written around a launch: begin() puts the team's newest in place and
// the browser's exit sends what it left. WHO HAS WHAT OPEN is one small file per member in presence/, a new
// one each minute while a browser runs. It asks before a second person opens a profile; it cannot forbid it,
// because the folder can be slow. What slips through shows up as two versions of the logins, never as a loss.
//
// A NEW INVITE CODE is a new key: what is current is sealed again under e<n+1>/, and the old folder goes.

import crypto from "node:crypto";
import { EventEmitter } from "node:events";
import { contentHash, diffContents, fromShared, sha256, toShared, type FieldDiff, type FpRef, type SharedContent } from "./content";
import { hasSeen, heads, mergeSeen, nextRev, parseRevFile, prunable, revFile, type Rev, type Seen } from "./revs";
import { decodeInvite, encodeInvite, isMemberId, newMemberId, newTeamKey, Sealer, type TeamKey } from "./seal";
import { lastingCookies, packLogins, topSites, unpackLogins, type Cookie, type LoginFile, type Logins } from "./logins";
import type { Space } from "./space";
import type { Profile } from "../types";

const FORMAT = "clearcote-team";
const VERSION = 1;
/** Superseded revisions kept per profile, of its settings and of its logins. */
const KEEP = 5;
const KEEP_LOGINS = 1;
/** A member says again what they have open this often, and is not believed any more after this long. */
const BEAT_MS = 60_000;
const STALE_MS = 4 * 60_000;
/** How long a launch waits for a folder that does not answer. */
const BEGIN_MS = 10_000;

/** This computer's side: its profiles and captured fingerprints (electron/team/local.ts). */
export interface LocalStore {
  ids(): string[];
  get(id: string): Profile | null;
  /** Save exactly this, updatedAt included. */
  put(p: Profile): void;
  /** To the trash, as Delete does. False when it could not go (its browser has the data open). */
  trash(id: string): boolean;
  /** Has its browser ever been opened here? */
  hasData(id: string): boolean;
  /** Is there browser data now? Not after "clear data": then the team's logins are put back. */
  hasSession(id: string): boolean;
  /** A captured fingerprint by the reference a profile holds (a file name here, or a path). */
  readFingerprint(ref: string): { name: string; json: string } | null;
  /** Keep a captured fingerprint under `name`, or another name when that one is taken by different content. */
  saveFingerprint(name: string, json: string): string;
  validId(id: unknown): id is string;
  /** The storage folders of a profile's browser, which is not running. */
  readStorage(id: string): Promise<{ files: LoginFile[]; roots: string[] }>;
  writeStorage(id: string, l: Pick<Logins, "files" | "roots">): Promise<void>;
  /** Login archives that wait to be sent, sealed. One per profile: the last one is the one that counts. */
  outbox: { ids(): string[]; read(id: string): Buffer | null; write(id: string, data: Buffer): void; drop(id: string): void };
}

export interface TeamItem {
  seen: Seen;
  /** contentHash of the copy here when it was last in step; "" = never sent. */
  hash: string;
  by?: string;
  at?: string;
  /** Deleted (or made personal) here; the folder has not been told yet. */
  removing?: boolean;
  logins?: {
    seen: Seen;
    /** The revision whose logins this computer's browser data holds. */
    have?: string;
    /** Another version was chosen for this profile and is not in place here yet. */
    behind?: boolean;
  };
}

/** What this computer remembers about its team (<ROOT>/team.json). */
export interface TeamState {
  v: 1;
  folder: string;
  name: string;
  teamId: string;
  epoch: number;
  /** The team key as the system's key store gave it back, or plain where there is none. */
  key: string;
  keyPlain?: boolean;
  me: { id: string; name: string };
  items: Record<string, TeamItem>;
  /** Profile id -> last closed on this computer. */
  used?: Record<string, string>;
}

export interface SecretBox {
  seal(plain: string): { data: string; plain: boolean };
  open(data: string, plain: boolean): string | null;
}

export interface TeamDeps {
  local: LocalStore;
  space(folder: string): Space;
  readState(): TeamState | null;
  writeState(s: TeamState | null): void;
  box: SecretBox;
  now?(): Date;
  pollMs?: number;
}

/** One revision as it is in the folder. */
interface Envelope extends Rev {
  v: 1;
  id: string;
  at: string;
  deleted?: boolean;
  content?: SharedContent;
}
interface Loaded extends Envelope {
  file: string;
  hash: string;
}

/** The logins a browser left when it closed. The archive itself is its own file. */
interface LoginEnvelope extends Rev {
  v: 1;
  id: string;
  at: string;
  blob: string;
  size: number;
  cookies: number;
  sites: string[];
}
interface LoginRev extends LoginEnvelope {
  file: string;
}

interface Presence {
  v: 1;
  by: { id: string; name: string };
  at: string;
  /** Profile id -> open since. */
  open: Record<string, string>;
  /** Profile id -> last closed. */
  used: Record<string, string>;
}

/** What a launch gets from the team, and what it tells back (electron/launcher.ts). */
export interface TeamRun {
  /** The profile as the team has it now. */
  profile: Profile;
  warnings: string[];
  /** Put these in place of every cookie, before the first page loads. Null: leave the cookies alone. */
  cookies: Cookie[] | null;
  /** Whether to keep reading the cookies while it runs. */
  watch: boolean;
  /** The cookies are in. */
  ready(): void;
  /** The browser is gone, or never came. `cookies`: the last ones read, null when there are none to send. */
  ended(cookies: unknown[] | null): void;
}
export type TeamBegin = { ok: true; run?: TeamRun } | { ok: false; code: "TEAM_IN_USE" | "TEAM_LOGINS_WAITING" | "TEAM_LOGINS_CHOOSE" | "TEAM_DESKTOP_ONLY"; error: string };

export interface ConflictVersion {
  key: string;
  by: string;
  mine: boolean;
  at: string;
}
export interface TeamConflict {
  id: string;
  name: string;
  /** "team": people changed it at the same time. "here": this computer had its own copy before the team's.
   *  "logins": it was open in two places, and each left its own logins. */
  kind: "team" | "here" | "logins";
  versions: ConflictVersion[];
  diff: FieldDiff[];
}

export type TeamProblem = "FP_MISSING" | "FP_WAITING" | "ID_TAKEN" | "FAILED";
export type TeamError =
  | "NOT_JOINED" | "ALREADY_JOINED" | "FOLDER_MISSING" | "FOLDER_UNUSABLE" | "HAS_TEAM" | "NO_TEAM" | "OTHER_TEAM"
  | "BAD_CODE" | "BAD_KEY" | "NEWER" | "KEY_LOST" | "CHANGED_AGAIN" | "REKEYED" | "NOT_SETTLED";

export interface TeamItemStatus {
  by?: string;
  at?: string;
  pending: boolean;
  /** Its logins travel too. */
  logins: boolean;
  /** Teammates who have it open now. */
  openBy?: string[];
  /** The last teammate who closed it, this computer's owner included. */
  used?: { by: string; at: string };
}

export type TeamStatus =
  | { joined: false }
  | {
      joined: true;
      name: string;
      folder: string;
      me: { id: string; name: string };
      members: { id: string; name: string; me: boolean }[];
      /** The folder could be read in the last pass. */
      online: boolean;
      error?: TeamError;
      lastSyncAt?: string;
      /** No system key store here: the key is in a file only protected by the account. */
      keyPlain: boolean;
      items: Record<string, TeamItemStatus>;
      conflicts: TeamConflict[];
      problems: { id: string; name: string; code: TeamProblem; detail?: string }[];
      /** Files that are there but do not open (yet). */
      unreadable: number;
    };

/** "overlap": a teammate has it open as well. "toobig": some site data was left out of what was sent. */
export type TeamEvent = { kind: "added" | "updated" | "removed" | "kept" | "overlap" | "toobig"; id: string; name: string; by: string };
export type TeamResult = { ok: true } | { ok: false; code: TeamError; error: string };

const MESSAGES: Record<TeamError, string> = {
  NOT_JOINED: "This computer is not in a team.",
  ALREADY_JOINED: "This computer is already in a team. Leave it first.",
  FOLDER_MISSING: "That folder does not exist.",
  FOLDER_UNUSABLE: "That folder could not be read or written.",
  HAS_TEAM: "There is already a team in that folder. Join it with its invite code.",
  NO_TEAM: "No team was found in that folder. If it was just shared with you, wait until it has synced.",
  OTHER_TEAM: "That folder belongs to another team than this invite code.",
  BAD_CODE: "That invite code is not complete.",
  BAD_KEY: "The invite code does not open this team.",
  NEWER: "This team was made by a newer version of the app. Update the app first.",
  KEY_LOST: "The team key could not be read on this computer. Leave the team and join again with the invite code.",
  REKEYED: "The team has a new invite code. Ask a teammate for it and enter it in Settings, Team.",
  NOT_SETTLED: "Some files of the team have not arrived yet. Wait until the folder has synced, then try again.",
  CHANGED_AGAIN: "It changed again in the meantime. Look at the versions once more.",
};
const fail = (code: TeamError): { ok: false; code: TeamError; error: string } => ({ ok: false, code, error: MESSAGES[code] });

const cleanName = (s: unknown, fallback: string) => String(s ?? "").replace(/\s+/g, " ").trim().slice(0, 60) || fallback;

/**
 * Events: "changed" (TeamStatus) when anything the window shows is different, "news" (TeamEvent[]) for what
 * teammates did to this computer's list.
 */
export class TeamSync extends EventEmitter {
  private state: TeamState | null;
  private sealer: Sealer | null = null;
  private space: Space | null = null;
  private stopWatch: (() => void) | null = null;
  private timer: NodeJS.Timeout | null = null;
  private soon: NodeJS.Timeout | null = null;
  /** Passes and requests run one after the other. */
  private queue: Promise<unknown> = Promise.resolve();
  /** Opened revisions. A file never changes, so once opened it is never read again. */
  private cache = new Map<string, Loaded>();
  private memberCache = new Map<string, { id: string; name: string }>();

  private online = false;
  private error: TeamError | undefined;
  private lastSyncAt: string | undefined;
  private conflicts: TeamConflict[] = [];
  private problems: { id: string; name: string; code: TeamProblem; detail?: string }[] = [];
  private unreadable = new Set<string>();
  private loginCache = new Map<string, LoginRev>();
  /** Every member's latest presence file, and when this computer's own clock first saw it. */
  private presence = new Map<string, Presence & { n: number; seenAt: number }>();
  /** Profile id -> open here since. */
  private open = new Map<string, string>();
  private beat = { n: 0, at: 0, said: "" };
  private overlapTold = new Set<string>();
  /** Logins being packed after a browser closed. */
  private packing = new Map<string, Promise<void>>();
  private news: TeamEvent[] = [];
  private lastSent = "";

  constructor(private readonly deps: TeamDeps) {
    super();
    this.state = deps.readState();
  }

  /** Pick up where this computer left off, and keep in step from now on. */
  start(): void {
    if (this.state) this.connect();
  }

  stop(): void {
    this.stopWatch?.();
    this.stopWatch = null;
    if (this.timer) clearInterval(this.timer);
    if (this.soon) clearTimeout(this.soon);
    this.timer = this.soon = null;
  }

  /** Something here may have changed: look soon. */
  touch(): void {
    if (!this.state || this.soon) return;
    this.soon = setTimeout(() => {
      this.soon = null;
      void this.sync();
    }, 400);
    this.soon.unref?.();
  }

  sync(): Promise<void> {
    return this.run(() => this.pass());
  }

  isShared(id: string): boolean {
    const it = this.state?.items[id];
    return !!it && !it.removing;
  }

  status(): TeamStatus {
    const s = this.state;
    if (!s) return { joined: false };
    const items: Record<string, TeamItemStatus> = {};
    for (const [id, it] of Object.entries(s.items)) {
      if (it.removing) continue;
      const openBy = this.openElsewhere(id);
      let used: { by: string; at: string } | undefined;
      for (const p of this.presence.values()) {
        const at = p.used?.[id];
        if (at && (!used || at > used.at)) used = { by: p.by.name, at };
      }
      items[id] = { by: it.by, at: it.at, pending: it.hash === "", logins: this.loginsOn(id), ...(openBy.length ? { openBy } : {}), ...(used ? { used } : {}) };
    }
    const members = [...this.memberCache.values()];
    if (!members.some((m) => m.id === s.me.id)) members.push(s.me);
    return {
      joined: true,
      name: s.name,
      folder: s.folder,
      me: s.me,
      members: members.map((m) => ({ ...m, me: m.id === s.me.id })).sort((a, b) => Number(b.me) - Number(a.me) || a.name.localeCompare(b.name)),
      online: this.online,
      error: this.error,
      lastSyncAt: this.lastSyncAt,
      keyPlain: !!s.keyPlain,
      items,
      conflicts: this.conflicts,
      problems: this.problems,
      unreadable: this.unreadable.size,
    };
  }

  // ── Create, join, leave ───────────────────────────────────────────────────

  create(folder: string, teamName: string, myName: string): Promise<TeamResult> {
    return this.run(async () => {
      if (this.state) return fail("ALREADY_JOINED");
      const found = await this.find(folder);
      if (typeof found === "string") return fail(found);
      if (found) return fail("HAS_TEAM");
      const team = newTeamKey();
      const name = cleanName(teamName, "Team");
      let used = folder;
      try {
        // A folder with other things in it gets one subfolder, not our files between theirs.
        if ((await this.deps.space(folder).list("")).some((n) => !n.startsWith(".") && n.toLowerCase() !== "desktop.ini")) used = `${folder.replace(/[\\/]+$/, "")}/${SUBFOLDER}`;
        const head = { format: FORMAT, v: VERSION, id: team.teamId, epoch: team.epoch, info: new Sealer(team).seal("team/info", { name }).toString("base64") };
        if (!(await this.deps.space(used).create("team.json", Buffer.from(JSON.stringify(head, null, 2))))) return fail("HAS_TEAM");
      } catch {
        return fail("FOLDER_UNUSABLE");
      }
      return this.enter(used, team, name, myName);
    });
  }

  join(folder: string, code: string, myName: string): Promise<TeamResult> {
    return this.run(async () => {
      if (this.state) return fail("ALREADY_JOINED");
      const team = decodeInvite(code);
      if (!team) return fail("BAD_CODE");
      const found = await this.find(folder);
      if (typeof found === "string") return fail(found);
      if (!found) return fail("NO_TEAM");
      if (found.head.id !== team.teamId) return fail("OTHER_TEAM");
      const info = new Sealer(team).open("team/info", Buffer.from(String(found.head.info ?? ""), "base64")) as { name?: string } | undefined;
      if (!info || found.head.epoch !== team.epoch) return fail("BAD_KEY");
      return this.enter(found.folder, team, cleanName(info.name, "Team"), myName);
    });
  }

  /** The code a teammate pastes to join. It holds the team key. */
  invite(): { ok: true; code: string } | { ok: false; code: TeamError; error: string } {
    const k = this.teamKey();
    return k ? { ok: true, code: encodeInvite(k) } : fail(this.state ? "KEY_LOST" : "NOT_JOINED");
  }

  /** Stop being in step. Every profile stays here as a personal one; the team keeps its own. */
  leave(): Promise<TeamResult> {
    return this.run(async () => {
      const s = this.state;
      if (!s) return fail("NOT_JOINED");
      this.stop();
      try {
        await this.space?.remove(`e${s.epoch}/members/${s.me.id}.bin`);
        await this.space?.remove(`e${s.epoch}/presence/${s.me.id}`);
      } catch {
        /* offline: the name stays on the others' list */
      }
      this.state = null;
      this.sealer = null;
      this.space = null;
      this.forget();
      for (const id of this.deps.local.outbox.ids()) this.deps.local.outbox.drop(id);
      this.conflicts = [];
      this.problems = [];
      this.error = undefined;
      this.online = false;
      this.deps.writeState(null);
      this.tell();
      return { ok: true };
    });
  }

  // ── What is shared ────────────────────────────────────────────────────────

  share(ids: string[]): Promise<TeamResult> {
    return this.run(async () => {
      const s = this.state;
      if (!s) return fail("NOT_JOINED");
      for (const id of ids) {
        if (!this.deps.local.validId(id) || !this.deps.local.get(id)) continue;
        if (s.items[id]) delete s.items[id].removing; // changed their mind before the folder was told
        else s.items[id] = { seen: {}, hash: "" };
      }
      this.save();
      await this.pass();
      return { ok: true };
    });
  }

  /**
   * Out of the team's list, for everyone. The copy here stays (Make personal) or has just been deleted
   * (Delete): this only tells the team.
   */
  unshare(ids: string[]): Promise<TeamResult> {
    // Marked before waiting for a turn: a pass under way would find the copy here gone and fetch it back.
    const s = this.state;
    for (const id of s ? ids : []) {
      const it = s!.items[id];
      if (!it) continue;
      if (it.hash === "" && Object.keys(it.seen).length === 0) delete s!.items[id]; // never got there
      else it.removing = true;
    }
    if (s) this.save();
    return this.run(async () => {
      if (!this.state) return fail("NOT_JOINED");
      await this.pass();
      return { ok: true };
    });
  }

  /** Settle a conflict with one of its versions; the others are superseded for everyone. */
  resolve(id: string, key: string): Promise<TeamResult> {
    return this.run(async () => {
      const s = this.state;
      if (!s) return fail("NOT_JOINED");
      if (!this.sealer || !this.space) return fail("KEY_LOST");
      const epoch = await this.headEpoch(this.space).catch(() => 0);
      if (epoch !== s.epoch) return fail(epoch > s.epoch ? "REKEYED" : "FOLDER_UNUSABLE");
      if (key.startsWith(LOGINS)) return this.resolveLogins(id, key.slice(LOGINS.length));
      const conflict = this.conflicts.find((c) => c.id === id && c.kind !== "logins");
      const all = await this.revisions(this.dirOf(id));
      const top = heads(all);
      const keys = top.filter((r) => !r.deleted).map((r) => r.file);
      // Exactly the versions that were on screen, or the choice was made without seeing one.
      const shown = (conflict?.versions ?? []).map((v) => v.key).filter((k) => k !== HERE);
      const chosen = top.find((r) => r.file === key);
      if (!conflict || keys.some((k) => !shown.includes(k)) || (key !== HERE && !chosen)) {
        await this.pass();
        return fail("CHANGED_AGAIN");
      }
      const seen = mergeSeen(s.items[id]?.seen ?? {}, ...all.map((r) => r.seen));
      const mine = this.readLocal(id);
      const content = key === HERE ? mine?.content : chosen?.content;
      if (!content) return fail("CHANGED_AGAIN");
      if (conflict.kind === "here" && key !== HERE) {
        // Nobody else has a question open: take the team's copy here, write nothing.
        if (!(await this.apply(id, content, chosen!.at, mine?.hash ?? null, { seen, by: chosen!.by.name, at: chosen!.at }))) return fail("CHANGED_AGAIN");
      } else {
        const env = await this.publish(id, content, seen);
        await this.apply(id, content, env.at, mine?.hash ?? null, { seen: env.seen, by: env.by.name, at: env.at });
      }
      this.save();
      await this.pass();
      return { ok: true };
    });
  }

  // ── The pass ──────────────────────────────────────────────────────────────

  private async pass(): Promise<void> {
    const s = this.state;
    if (!s) return;
    const news = this.news;
    this.news = [];
    const before = JSON.stringify(s.items);
    try {
      if (!this.space || !this.sealer) {
        this.online = false;
        this.error = "KEY_LOST";
        return;
      }
      const epoch = await this.headEpoch(this.space);
      // An unplugged drive or a sync tool that is off looks like an empty folder: never read that as "all deleted".
      if (epoch !== s.epoch) {
        this.online = false;
        this.error = epoch > s.epoch ? "REKEYED" : "FOLDER_MISSING";
        return;
      }
      this.online = true;
      this.error = undefined;
      this.unreadable.clear();
      this.problems = [];
      this.conflicts = [];
      await this.loadMembers();
      await this.sayOpen();
      await this.loadPresence();

      const dirs = new Map<string, string | null>(); // folder -> profile id, when known here
      for (const d of await this.space.list(`e${s.epoch}/profiles`)) if (/^[0-9a-f]{32}$/.test(d)) dirs.set(d, null);
      for (const id of Object.keys(s.items)) dirs.set(this.dirOf(id), id);
      for (const [dir, known] of dirs) {
        let id = known;
        try {
          const revs = await this.revisions(dir);
          id ??= revs[0]?.id ?? null;
          if (id) await this.one(id, revs, news);
          if (id) await this.logins(id, news);
        } catch (e) {
          this.problems.push({ id: id ?? dir, name: (id && this.deps.local.get(id)?.name) || id || dir, code: "FAILED", detail: String((e as Error)?.message || e) });
        }
      }
      this.lastSyncAt = this.now();
    } catch {
      this.online = false;
      this.error = "FOLDER_UNUSABLE";
    } finally {
      if (this.state === s && JSON.stringify(s.items) !== before) this.save();
      this.tell();
      if (news.length) this.emit("news", news);
    }
  }

  private async one(id: string, revs: Loaded[], news: TeamEvent[]): Promise<void> {
    const s = this.state!;
    const local = this.deps.local;
    let top = heads(revs);
    let it: TeamItem | undefined = s.items[id];

    if (it?.removing) {
      const { rev, seen } = nextRev(it.seen, s.me.id);
      await this.write(id, { rev, seen, deleted: true });
      delete s.items[id];
      for (const r of await this.loginRevs(id)) await this.dropLogins(id, r);
      return; // the next pass sees it as any other delete
    }

    const name = () => local.get(id)?.name || id;
    let here = this.readLocal(id);

    // In the folder, not linked to the copy here.
    if (!it || (it.hash === "" && top.some((r) => !r.deleted))) {
      const live = top.filter((r) => !r.deleted);
      if (!live.length) return;
      const seen = mergeSeen(...revs.map((r) => r.seen));
      if (!here) {
        if (local.get(id)) return; // here, but its fingerprint file is missing: said below once linked
        const r = newest(live);
        // With several current versions the newest is shown, and only what led to it counts as seen.
        if (await this.apply(id, r.content!, r.at, null, { seen: distinct(live).length > 1 ? r.seen : seen, by: r.by.name, at: r.at }))
          news.push({ kind: "added", id, name: name(), by: r.by.name });
        it = s.items[id];
        if (!it) return;
        here = this.readLocal(id);
      } else if (live.some((r) => r.hash === here!.hash) && distinct(live).length === 1) {
        const r = newest(live);
        this.link(id, { seen, hash: here.hash, by: r.by.name, at: r.at });
        return;
      } else if (String(here.content.profile.fingerprint ?? "") !== String(live[0].content!.profile.fingerprint ?? "")) {
        // Two different identities that happen to share an id.
        delete s.items[id];
        this.problems.push({ id, name: name(), code: "ID_TAKEN" });
        return;
      } else {
        // The same identity, handed over as a file before there was a team, and changed since on one side.
        delete s.items[id];
        this.conflicts.push(this.conflict(id, "here", distinct(live), here.content));
        return;
      }
    }

    // Changed here since it was last in step: the folder gets it first, so a clash shows up for everyone.
    if (here && here.hash !== it.hash) {
      const gone = top.filter((r) => r.deleted); // a change wins over a delete
      const env = await this.publish(id, here.content, mergeSeen(it.seen, ...gone.map((r) => r.seen)));
      it = this.link(id, { seen: env.seen, hash: here.hash, by: env.by.name, at: env.at });
      revs = await this.revisions(this.dirOf(id));
      top = heads(revs);
      await this.prune(id, revs);
    } else if (!here && local.get(id)) {
      this.problems.push({ id, name: name(), code: "FP_MISSING" });
      return;
    }
    if (!top.length) return; // nothing has arrived yet

    const live = distinct(top.filter((r) => !r.deleted));
    if (!live.length) {
      const by = newest(top).by.name;
      delete s.items[id];
      if (!here) return;
      const label = name();
      const kept = local.hasData(id) || !local.trash(id);
      news.push({ kind: kept ? "kept" : "removed", id, name: label, by });
      return;
    }
    if (live.length > 1) {
      this.conflicts.push(this.conflict(id, "team", live));
      return;
    }
    const r = live[0];
    const seen = mergeSeen(it.seen, ...top.map((x) => x.seen));
    const isNew = top.some((x) => !hasSeen(it!.seen, x));
    if (!isNew && here) return;
    if (here && r.hash === here.hash) {
      this.link(id, { seen, hash: here.hash, by: r.by.name, at: r.at });
      return;
    }
    const had = !!here;
    if (await this.apply(id, r.content!, r.at, here?.hash ?? null, { seen, by: r.by.name, at: r.at }))
      news.push({ kind: had ? "updated" : "added", id, name: name(), by: r.by.name });
  }

  /** Save the team's version here, unless the copy here changed since `expect` was read. */
  private async apply(id: string, c: SharedContent, at: string, expect: string | null, next: { seen: Seen; by: string; at: string }): Promise<boolean> {
    let file: string | undefined;
    if (c.fp) {
      const json = await this.fingerprint(c.fp);
      if (json === null) {
        this.problems.push({ id, name: String(c.profile.name ?? id), code: "FP_WAITING" });
        return false;
      }
      file = this.deps.local.saveFingerprint(c.fp.name, json);
    }
    // No await from here on: an edit saved in between would be overwritten.
    if (this.state!.items[id]?.removing || (this.readLocal(id)?.hash ?? null) !== expect) {
      this.touch();
      return false;
    }
    this.deps.local.put(fromShared(id, c, at, this.deps.local.get(id), file));
    this.link(id, { ...next, hash: this.readLocal(id)?.hash ?? "" });
    return true;
  }

  /** Remember where this profile is in step, keeping a delete that was asked for while we waited. */
  private link(id: string, it: TeamItem): TeamItem {
    const was = this.state!.items[id];
    if (was?.removing) it.removing = true;
    if (was?.logins) it.logins = was.logins;
    this.state!.items[id] = it;
    return it;
  }

  /** The copy here as it would be shared; null when there is none, or its captured fingerprint is missing. */
  private readLocal(id: string): { content: SharedContent; hash: string } | null {
    const p = this.deps.local.get(id);
    if (!p) return null;
    let fp: FpRef | undefined;
    if (p.fingerprintProfile) {
      const f = this.deps.local.readFingerprint(p.fingerprintProfile);
      if (!f) return null;
      fp = { sha256: sha256(f.json), name: f.name };
    }
    const content = toShared(p, fp);
    return { content, hash: contentHash(content) };
  }

  private async publish(id: string, content: SharedContent, seen: Seen): Promise<Envelope> {
    if (content.fp) {
      const file = this.fpFile(content.fp.sha256);
      if (!(await this.space!.read(this.path(file)))) {
        const ref = this.deps.local.get(id)?.fingerprintProfile;
        const f = ref ? this.deps.local.readFingerprint(ref) : null;
        if (f && sha256(f.json) === content.fp.sha256) await this.space!.create(this.path(file), this.sealer!.seal(file, { json: f.json }));
      }
    }
    return this.write(id, { ...nextRev(seen, this.state!.me.id), content });
  }

  private async write(id: string, x: { rev: number; seen: Seen; deleted?: boolean; content?: SharedContent }): Promise<Envelope> {
    const me = this.state!.me;
    let { rev, seen } = x;
    for (;;) {
      const env: Envelope = { v: 1, id, at: this.now(), by: me, rev, seen, ...(x.deleted ? { deleted: true } : { content: x.content }) };
      const file = `profiles/${this.dirOf(id)}/${revFile(rev, me.id)}`;
      if (await this.space!.create(this.path(file), this.sealer!.seal(file, env))) return env;
      // Written before a crash, remembered after it: this one builds on it.
      rev++;
      seen = { ...seen, [me.id]: rev };
    }
  }

  private async prune(id: string, revs: Loaded[]): Promise<void> {
    for (const r of prunable(revs, KEEP)) {
      await this.space!.remove(this.path(`profiles/${this.dirOf(id)}/${r.file}`)).catch(() => undefined);
    }
  }

  /** Every revision of a profile that has arrived and opens. */
  private async revisions(dir: string): Promise<Loaded[]> {
    const out: Loaded[] = [];
    for (const file of await this.space!.list(this.path(`profiles/${dir}`))) {
      const n = parseRevFile(file);
      if (!n) continue;
      const path = `profiles/${dir}/${file}`;
      let r = this.cache.get(path);
      if (!r) {
        const data = await this.space!.read(this.path(path));
        const e = data ? (this.sealer!.open(path, data) as Envelope | undefined) : undefined;
        if (!e || !this.sound(e, n, dir)) {
          this.unreadable.add(path);
          continue;
        }
        r = { ...e, file, hash: e.content ? contentHash(e.content) : "" };
        this.cache.set(path, r);
      }
      out.push(r);
    }
    return out;
  }

  private sound(e: Envelope, n: { rev: number; member: string }, dir: string): boolean {
    return (
      e.v === 1 &&
      this.deps.local.validId(e.id) &&
      this.dirOf(e.id) === dir &&
      soundRev(e, n) &&
      (e.deleted === true || (!!e.content?.profile && typeof e.content.profile === "object" && (!e.content.fp || (typeof e.content.fp.sha256 === "string" && typeof e.content.fp.name === "string"))))
    );
  }

  private async fingerprint(fp: FpRef): Promise<string | null> {
    const file = this.fpFile(fp.sha256);
    const data = await this.space!.read(this.path(file));
    const v = data ? (this.sealer!.open(file, data) as { json?: unknown } | undefined) : undefined;
    return typeof v?.json === "string" && sha256(v.json) === fp.sha256 ? v.json : null;
  }

  private async loadMembers(): Promise<void> {
    const names = (await this.space!.list(this.path("members"))).filter((n) => n.endsWith(".bin") && isMemberId(n.slice(0, -4)));
    for (const known of [...this.memberCache.keys()]) if (!names.includes(`${known}.bin`)) this.memberCache.delete(known);
    for (const n of names) {
      const id = n.slice(0, -4);
      if (this.memberCache.has(id)) continue;
      const data = await this.space!.read(this.path(`members/${n}`));
      const m = data ? (this.sealer!.open(`members/${n}`, data) as { name?: unknown } | undefined) : undefined;
      if (m) this.memberCache.set(id, { id, name: cleanName(m.name, id) });
    }
  }

  private conflict(id: string, kind: TeamConflict["kind"], live: Loaded[], here?: SharedContent): TeamConflict {
    const sorted = [...live].sort((a, b) => b.at.localeCompare(a.at));
    const me = this.state!.me;
    return {
      id,
      name: this.deps.local.get(id)?.name || String(sorted[0].content!.profile.name ?? id),
      kind,
      versions: [
        ...(here ? [{ key: HERE, by: me.name, mine: true, at: this.deps.local.get(id)?.updatedAt ?? "" }] : []),
        ...sorted.map((r) => ({ key: r.file, by: r.by.name, mine: r.by.id === me.id, at: r.at })),
      ],
      diff: diffContents([...(here ? [here] : []), ...sorted.map((r) => r.content!)]),
    };
  }

  // ── A browser that opens and closes ───────────────────────────────────────

  private loginsOn(id: string): boolean {
    return this.deps.local.get(id)?.teamLogins !== false;
  }

  /** Before a shared profile's browser starts. `anyway`: the person read why not, and wants to. */
  async begin(id: string, anyway = false): Promise<TeamBegin> {
    if (!this.isShared(id)) return { ok: true };
    await this.packing.get(id);
    let late: NodeJS.Timeout | undefined;
    // A network drive that went away can take a minute to say so: the launch goes on without it.
    await Promise.race([this.sync(), new Promise<void>((r) => void (late = setTimeout(r, BEGIN_MS)))]);
    clearTimeout(late);
    const s = this.state;
    const it = s?.items[id];
    const profile = this.deps.local.get(id);
    if (!s || !it || it.removing || !profile) return { ok: true };

    const others = this.openElsewhere(id);
    if (others.length && !anyway) return { ok: false, code: "TEAM_IN_USE", error: `${others.join(", ")} has this profile open.` };

    const on = this.loginsOn(id);
    const warnings: string[] = [];
    let cookies: Cookie[] | null = null;
    let got: LoginRev | null = null;
    if (on) {
      const waiting = { ok: false as const, code: "TEAM_LOGINS_WAITING" as const, error: "The newest logins of this profile have not arrived on this computer yet." };
      if (!this.online) {
        if (it.logins?.behind && !anyway) return waiting;
        warnings.push("The team folder is not there, so this browser has the logins from the last time it was used on this computer.");
      } else {
        try {
          const top = heads(await this.loginRevs(id));
          if (top.length > 1 && !anyway) return { ok: false, code: "TEAM_LOGINS_CHOOSE", error: "This profile was open in two places, and each left its own logins. Choose which ones to go on with." };
          const r = top.length === 1 ? top[0] : null;
          if (r && (!hasSeen(it.logins?.seen ?? {}, r) || it.logins?.behind || !this.deps.local.hasSession(id))) {
            const raw = await this.blob(r);
            if (raw) {
              const l = await unpackLogins(raw);
              await this.deps.local.writeStorage(id, l);
              cookies = l.cookies;
              got = r;
            } else if (!anyway) return waiting;
          }
        } catch (e) {
          if (!anyway) return { ...waiting, error: `${waiting.error} (${String((e as Error)?.message || e)})` };
        }
      }
    }

    this.open.set(id, this.now());
    void this.run(() => this.sayOpen().catch(() => undefined));
    let ready = !got;
    let started = false;
    let over = false;
    return {
      ok: true,
      run: {
        profile,
        warnings,
        cookies,
        watch: on,
        ready: () => {
          ready = started = true;
          const now = this.state?.items[id];
          if (!got || !now) return;
          now.logins = { seen: mergeSeen(now.logins?.seen ?? {}, got.seen), have: got.file };
          this.save();
        },
        ended: (list) => {
          if (over) return;
          over = true;
          this.open.delete(id);
          this.overlapTold.delete(id);
          this.beat.at = 0;
          // Half of a teammate's cookies is not a state to pass on: the next launch starts over.
          const work = (on && ready && list ? this.pack(id, lastingCookies(list, (this.deps.now?.() ?? new Date()).getTime() / 1000)) : Promise.resolve())
            .catch((e) => console.warn(`[team] the logins of ${id} could not be kept: ${String((e as Error)?.message || e)}`))
            .finally(() => {
              if (this.packing.get(id) === work) this.packing.delete(id);
            });
          this.packing.set(id, work);
          if (started) this.used(id);
          void work.then(() => this.sync());
        },
      },
    };
  }

  /** Logins of a closed browser are still being packed. */
  get busy(): boolean {
    return this.packing.size > 0;
  }

  /** Everything closed browsers left is in the folder, or kept here for when it is back. For quitting. */
  async settle(): Promise<void> {
    await Promise.all(this.packing.values());
    await this.sync();
  }

  private async pack(id: string, cookies: Cookie[]): Promise<void> {
    if (!this.isShared(id) || !this.sealer) return;
    const { files, roots } = await this.deps.local.readStorage(id);
    if (roots.length < 2) this.news.push({ kind: "toobig", id, name: this.deps.local.get(id)?.name || id, by: this.state!.me.name });
    const head = Buffer.from(JSON.stringify({ cookies: cookies.length, sites: topSites(cookies), at: this.now() }));
    const len = Buffer.alloc(4);
    len.writeUInt32BE(head.length);
    const body = await packLogins({ cookies, files, roots });
    // Sealed: these are logins, and until they are sent they lie on this disk.
    this.deps.local.outbox.write(id, this.sealer.sealBytes(`outbox/${this.dirOf(id)}`, Buffer.concat([len, head, body])));
  }

  /** Send what waits for this profile, keep only what is needed, and see whether two versions are left. */
  private async logins(id: string, news: TeamEvent[]): Promise<void> {
    const it = this.state!.items[id];
    const box = this.deps.local.outbox;
    if (!it) return box.drop(id);
    const others = this.openElsewhere(id);
    if (this.open.has(id) && others.length) {
      if (!this.overlapTold.has(id)) news.push({ kind: "overlap", id, name: this.deps.local.get(id)?.name || id, by: others.join(", ") });
      this.overlapTold.add(id);
    } else this.overlapTold.delete(id);
    if (!this.loginsOn(id)) return box.drop(id);

    const waiting = box.read(id);
    if (waiting) {
      const raw = this.sealer!.openBytes(`outbox/${this.dirOf(id)}`, waiting);
      if (raw) {
        const end = 4 + raw.readUInt32BE(0);
        const head = JSON.parse(raw.subarray(4, end).toString("utf8")) as { cookies: number; sites: string[]; at: string };
        const body = raw.subarray(end);
        const blob = await this.putBlob(body);
        const r = await this.writeLogins(id, it.logins?.seen ?? {}, { blob, size: body.length, cookies: head.cookies, sites: head.sites, at: head.at });
        it.logins = { seen: r.seen, have: r.file };
        this.save();
      }
      box.drop(id);
    }

    const revs = await this.loginRevs(id);
    if (waiting) for (const r of prunable(revs, KEEP_LOGINS)) await this.dropLogins(id, r);
    const top = heads(revs);
    if (top.length > 1) {
      const sorted = [...top].sort((a, b) => b.at.localeCompare(a.at));
      this.conflicts.push({
        id,
        name: this.deps.local.get(id)?.name || id,
        kind: "logins",
        versions: sorted.map((r) => ({ key: LOGINS + r.file, by: r.by.name, mine: r.by.id === this.state!.me.id, at: r.at })),
        diff: [
          { field: "logins.sites", values: sorted.map((r) => r.sites.join(", ")) },
          { field: "logins.cookies", values: sorted.map((r) => String(r.cookies)) },
        ],
      });
    }
  }

  private async resolveLogins(id: string, file: string): Promise<TeamResult> {
    const it = this.state!.items[id];
    const conflict = this.conflicts.find((c) => c.id === id && c.kind === "logins");
    const top = heads(await this.loginRevs(id));
    const chosen = top.find((r) => r.file === file);
    if (!it || !conflict || !chosen || top.some((r) => !conflict.versions.some((v) => v.key === LOGINS + r.file))) {
      await this.pass();
      return fail("CHANGED_AGAIN");
    }
    const { size, cookies, sites, at } = chosen;
    // A file of its own, not the chosen one's: who tidies up that revision may not know of this one yet.
    const raw = await this.blob(chosen);
    if (!raw) return fail("NOT_SETTLED");
    const blob = await this.putBlob(raw);
    const r = await this.writeLogins(id, mergeSeen(it.logins?.seen ?? {}, ...top.map((x) => x.seen)), { blob, size, cookies, sites, at });
    // What lies on this computer may be the other version: then the next launch puts the chosen one in place.
    it.logins = it.logins?.have === file ? { seen: r.seen, have: r.file } : { ...it.logins, seen: r.seen, behind: true };
    this.save();
    await this.pass();
    return { ok: true };
  }

  /** The bytes of a version of the logins; null when they have not arrived. */
  private async blob(r: LoginRev): Promise<Buffer | null> {
    const file = `blobs/${r.blob}.bin`;
    const data = await this.space!.read(this.path(file));
    return (data && this.sealer!.openBytes(file, data)) || null;
  }

  /** Every blob belongs to one revision, and goes with it. */
  private async putBlob(raw: Buffer): Promise<string> {
    const blob = newBlob();
    await this.space!.create(this.path(`blobs/${blob}.bin`), this.sealer!.sealBytes(`blobs/${blob}.bin`, raw));
    return blob;
  }

  private async writeLogins(id: string, onto: Seen, x: Pick<LoginEnvelope, "blob" | "size" | "cookies" | "sites" | "at">): Promise<LoginRev> {
    const me = this.state!.me;
    let { rev, seen } = nextRev(onto, me.id);
    for (;;) {
      const env: LoginEnvelope = { v: 1, id, by: me, rev, seen, ...x };
      const file = `state/${this.dirOf(id)}/${revFile(rev, me.id)}`;
      if (await this.space!.create(this.path(file), this.sealer!.seal(file, env))) return { ...env, file: revFile(rev, me.id) };
      rev++;
      seen = { ...seen, [me.id]: rev };
    }
  }

  private async loginRevs(id: string): Promise<LoginRev[]> {
    const dir = `state/${this.dirOf(id)}`;
    const out: LoginRev[] = [];
    for (const file of await this.space!.list(this.path(dir))) {
      const n = parseRevFile(file);
      if (!n) continue;
      let r = this.loginCache.get(`${dir}/${file}`);
      if (!r) {
        const data = await this.space!.read(this.path(`${dir}/${file}`));
        const e = data ? (this.sealer!.open(`${dir}/${file}`, data) as LoginEnvelope | undefined) : undefined;
        if (!e || e.v !== 1 || e.id !== id || !soundRev(e, n) || !/^[0-9a-f]{32}$/.test(e.blob) || !Array.isArray(e.sites)) {
          this.unreadable.add(`${dir}/${file}`);
          continue;
        }
        r = { ...e, sites: e.sites.map(String).slice(0, 10), cookies: Number(e.cookies) || 0, file };
        this.loginCache.set(`${dir}/${file}`, r);
      }
      out.push(r);
    }
    return out;
  }

  private async dropLogins(id: string, r: LoginRev): Promise<void> {
    await this.space!.remove(this.path(`state/${this.dirOf(id)}/${r.file}`)).catch(() => undefined);
    await this.space!.remove(this.path(`blobs/${r.blob}.bin`)).catch(() => undefined);
  }

  // ── Who has what open ─────────────────────────────────────────────────────

  private clock(): number {
    return (this.deps.now?.() ?? new Date()).getTime();
  }

  private openElsewhere(id: string): string[] {
    const out: string[] = [];
    for (const [member, p] of this.presence) {
      if (member !== this.state?.me.id && p.open?.[id] && this.clock() - p.seenAt < STALE_MS) out.push(p.by.name);
    }
    return out;
  }

  private used(id: string): void {
    const s = this.state;
    if (!s) return;
    s.used = { ...s.used, [id]: this.now() };
    this.save();
  }

  /** Tell the others what is open here: when it changed, and now and then while something is. */
  private async sayOpen(): Promise<void> {
    const s = this.state;
    if (!s || !this.space || !this.sealer || !this.online) return;
    const open = Object.fromEntries([...this.open].filter(([id]) => this.isShared(id)));
    const used = Object.fromEntries(Object.entries(s.used ?? {}).filter(([id]) => s.items[id]));
    const said = JSON.stringify([open, used]);
    const due = this.open.size > 0 && this.clock() - this.beat.at >= BEAT_MS;
    if (said === this.beat.said && !due) return;
    const dir = `presence/${s.me.id}`;
    const old = (await this.space.list(this.path(dir))).filter((f) => /^\d+\.bin$/.test(f));
    const n = Math.max(this.beat.n, 0, ...old.map((f) => parseInt(f, 10))) + 1;
    const p: Presence = { v: 1, by: s.me, at: this.now(), open, used };
    if (!(await this.space.create(this.path(`${dir}/${n}.bin`), this.sealer.seal(`${dir}/${n}.bin`, p)))) return;
    this.beat = { n, at: this.clock(), said };
    for (const f of old) await this.space.remove(this.path(`${dir}/${f}`)).catch(() => undefined);
  }

  private async loadPresence(): Promise<void> {
    const members = (await this.space!.list(this.path("presence"))).filter(isMemberId);
    for (const m of [...this.presence.keys()]) if (!members.includes(m)) this.presence.delete(m);
    for (const m of members) {
      const dir = `presence/${m}`;
      const n = Math.max(0, ...(await this.space!.list(this.path(dir))).filter((f) => /^\d+\.bin$/.test(f)).map((f) => parseInt(f, 10)));
      const known = this.presence.get(m);
      if (!n || (known && known.n >= n)) continue;
      const data = await this.space!.read(this.path(`${dir}/${n}.bin`));
      const p = data ? (this.sealer!.open(`${dir}/${n}.bin`, data) as Presence | undefined) : undefined;
      if (!p || p.v !== 1 || p.by?.id !== m || typeof p.by.name !== "string" || !p.open || !p.used) continue;
      // Two computers' clocks need not agree: how old it is counts from when it turned up here. Only for what
      // was there before this app started is its own time all there is.
      const age = known ? 0 : Math.max(0, this.clock() - Date.parse(p.at) || 0);
      this.presence.set(m, { ...p, n, seenAt: this.clock() - age });
    }
  }

  // ── A new invite code ─────────────────────────────────────────────────────

  /** A new key for everything that is current. Who has only the old code can read nothing that is written from now on. */
  renew(): Promise<TeamResult> {
    return this.run(async () => {
      if (!this.state) return fail("NOT_JOINED");
      await this.pass();
      const s = this.state;
      const space = this.space;
      if (this.error || !this.online || !space || !this.sealer) return fail(this.error ?? "FOLDER_UNUSABLE");
      if (this.unreadable.size) return fail("NOT_SETTLED");
      const was = `e${s.epoch}`;
      try {
        const top = await space.list("");
        const epoch = Math.max(s.epoch, ...top.map((n) => Number(/^e(\d+)$/.exec(n)?.[1] ?? /^team-(\d+)\.json$/.exec(n)?.[1] ?? 0))) + 1;
        if (epoch > 255) return fail("FOLDER_UNUSABLE");
        const team: TeamKey = { ...newTeamKey(), teamId: s.teamId, epoch };
        const next = new Sealer(team);
        const put = (file: string, data: Buffer) => space.create(`e${epoch}/${file}`, data);
        for (const dir of await space.list(`${was}/profiles`)) {
          const revs = await this.revisions(dir);
          for (const { file, hash: _hash, ...env } of heads(revs)) {
            const to = `profiles/${next.opaque("profile", env.id)}/${file}`;
            await put(to, next.seal(to, env));
            if (env.content?.fp) {
              const json = await this.fingerprint(env.content.fp);
              if (json === null) return fail("NOT_SETTLED");
              const fp = `fingerprints/${next.opaque("fingerprint", env.content.fp.sha256)}.bin`;
              await put(fp, next.seal(fp, { json }));
            }
          }
          if (!revs.length) continue;
          const id = revs[0].id;
          for (const { file, ...env } of heads(await this.loginRevs(id))) {
            const blob = `blobs/${env.blob}.bin`;
            const raw = await this.blob({ ...env, file });
            if (!raw) return fail("NOT_SETTLED");
            await put(blob, next.sealBytes(blob, raw));
            const to = `state/${next.opaque("profile", id)}/${file}`;
            await put(to, next.seal(to, env));
          }
        }
        if (this.unreadable.size) return fail("NOT_SETTLED");
        const mine = `members/${s.me.id}.bin`;
        await put(mine, next.seal(mine, { name: s.me.name, joinedAt: this.now() }));
        // Last: from here on this is the team, and the others are asked for the new code.
        const head = { format: FORMAT, v: VERSION, id: s.teamId, epoch, info: next.seal("team/info", { name: s.name }).toString("base64") };
        if (!(await space.create(`team-${epoch}.json`, Buffer.from(JSON.stringify(head, null, 2))))) return fail("CHANGED_AGAIN");
        this.take(team);
        await space.remove(was).catch(() => undefined);
        for (const n of top) if (n === "team.json" || /^team-\d+\.json$/.test(n)) await space.remove(n).catch(() => undefined);
      } catch {
        return fail("FOLDER_UNUSABLE");
      }
      await this.pass();
      return { ok: true };
    });
  }

  /** The new code of the team this computer is in. What changed here meanwhile is kept, and sent. */
  rejoin(code: string): Promise<TeamResult> {
    return this.run(async () => {
      const s = this.state;
      if (!s || !this.space) return fail("NOT_JOINED");
      const team = decodeInvite(code);
      if (!team) return fail("BAD_CODE");
      if (team.teamId !== s.teamId) return fail("OTHER_TEAM");
      const found = await this.find(s.folder);
      if (typeof found === "string") return fail(found);
      if (!found) return fail("FOLDER_MISSING");
      const next = new Sealer(team);
      if (found.head.epoch !== team.epoch || !next.open("team/info", Buffer.from(String(found.head.info ?? ""), "base64"))) return fail("BAD_KEY");
      const waiting = new Map<string, Buffer>();
      for (const id of this.deps.local.outbox.ids()) {
        const raw = this.sealer?.openBytes(`outbox/${this.dirOf(id)}`, this.deps.local.outbox.read(id) ?? Buffer.alloc(0));
        if (raw) waiting.set(id, raw);
      }
      this.take(team);
      for (const [id, raw] of waiting) this.deps.local.outbox.write(id, next.sealBytes(`outbox/${this.dirOf(id)}`, raw));
      try {
        const file = `members/${s.me.id}.bin`;
        await this.space.create(this.path(file), next.seal(file, { name: s.me.name, joinedAt: this.now() }));
        // Something this computer sent under the old key, too late to be carried over, is not in the new folder.
        for (const [id, it] of Object.entries(s.items)) {
          const there = mergeSeen(...(await this.revisions(this.dirOf(id))).map((r) => r.seen));
          if (it.hash && (it.seen[s.me.id] ?? 0) > (there[s.me.id] ?? 0)) it.hash = "resend";
        }
      } catch {
        /* the next pass says what is wrong with the folder */
      }
      this.save();
      await this.pass();
      return { ok: true };
    });
  }

  private take(team: TeamKey): void {
    const sealed = this.deps.box.seal(team.key.toString("hex"));
    const s = this.state!;
    s.epoch = team.epoch;
    s.key = sealed.data;
    if (sealed.plain) s.keyPlain = true;
    else delete s.keyPlain;
    this.sealer = new Sealer(team);
    this.forget();
    this.save();
  }

  /** The newest key the folder has been sealed with; 0 when the team is not there. */
  private async headEpoch(space: Space): Promise<number> {
    const names = (await space.list("")).filter((n) => /^team(-\d+)?\.json$/.test(n));
    return Math.max(0, ...names.map((n) => Number(/-(\d+)/.exec(n)?.[1] ?? 1)));
  }

  // ── Plumbing ──────────────────────────────────────────────────────────────

  private run<T>(fn: () => Promise<T>): Promise<T> {
    const r = this.queue.then(fn, fn);
    this.queue = r.catch(() => undefined);
    return r;
  }

  private teamKey(): TeamKey | null {
    const s = this.state;
    const hex = s ? this.deps.box.open(s.key, !!s.keyPlain) : null;
    return s && hex && /^[0-9a-f]{64}$/.test(hex) ? { teamId: s.teamId, epoch: s.epoch, key: Buffer.from(hex, "hex") } : null;
  }

  private connect(): void {
    const s = this.state!;
    const key = this.teamKey();
    this.sealer = key ? new Sealer(key) : null;
    this.space = this.deps.space(s.folder);
    this.stop();
    this.stopWatch = this.space.watch(() => this.touch());
    this.timer = setInterval(() => void this.sync(), this.deps.pollMs ?? 15_000);
    this.timer.unref?.();
    void this.sync();
  }

  private forget(): void {
    this.cache.clear();
    this.loginCache.clear();
    this.memberCache.clear();
    this.presence.clear();
    this.unreadable.clear();
    this.beat = { n: 0, at: 0, said: "" };
  }

  private async enter(folder: string, team: TeamKey, name: string, myName: string): Promise<TeamResult> {
    const me = { id: newMemberId(), name: cleanName(myName, "Me") };
    const sealed = this.deps.box.seal(team.key.toString("hex"));
    const file = `members/${me.id}.bin`;
    try {
      await this.deps.space(folder).create(`e${team.epoch}/${file}`, new Sealer(team).seal(file, { name: me.name, joinedAt: this.now() }));
    } catch {
      return fail("FOLDER_UNUSABLE"); // shared with this person read-only, usually
    }
    this.state = { v: 1, folder, name, teamId: team.teamId, epoch: team.epoch, key: sealed.data, ...(sealed.plain ? { keyPlain: true } : {}), me, items: {} };
    this.save();
    this.connect(); // queues the first pass behind this call
    return { ok: true };
  }

  /** The team in a folder or in our subfolder of it; null when there is none, or why it cannot be used. */
  private async find(folder: string): Promise<{ folder: string; head: { id: string; epoch: number; info?: unknown } } | TeamError | null> {
    if (!folder) return "FOLDER_MISSING";
    for (const f of [folder, `${folder.replace(/[\\/]+$/, "")}/${SUBFOLDER}`]) {
      let data: Buffer | null;
      try {
        const epoch = await this.headEpoch(this.deps.space(f));
        data = epoch ? await this.deps.space(f).read(epoch === 1 ? "team.json" : `team-${epoch}.json`) : null;
      } catch {
        return "FOLDER_UNUSABLE";
      }
      if (!data) continue;
      try {
        const h = JSON.parse(data.toString("utf8")) as { format?: string; v?: number; id?: string; epoch?: number; info?: unknown };
        if (h?.format !== FORMAT) continue;
        if (typeof h.v !== "number" || h.v > VERSION) return "NEWER";
        return { folder: f, head: { id: String(h.id), epoch: Number(h.epoch), info: h.info } };
      } catch {
        return "FOLDER_UNUSABLE";
      }
    }
    return null;
  }

  private dirOf(id: string): string {
    return this.sealer!.opaque("profile", id);
  }
  private fpFile(sha: string): string {
    return `fingerprints/${this.sealer!.opaque("fingerprint", sha)}.bin`;
  }
  private path(p: string): string {
    return `e${this.state!.epoch}/${p}`;
  }
  private now(): string {
    return (this.deps.now?.() ?? new Date()).toISOString();
  }
  private save(): void {
    this.deps.writeState(this.state);
  }
  private tell(): void {
    const s = this.status();
    const shown = JSON.stringify({ ...s, lastSyncAt: undefined });
    if (shown === this.lastSent) return;
    this.lastSent = shown;
    this.emit("changed", s);
  }
}

/** A conflict's version key for the copy on this computer. */
const HERE = "here";
/** Before the key of a version of the logins, whose file names can be the same as the settings' ones. */
const LOGINS = "logins:";
export const SUBFOLDER = "Clearcote team";

const newBlob = () => crypto.randomBytes(16).toString("hex");

/** A revision says the same as its file name, and has seen itself. */
const soundRev = (e: Rev & { at: unknown }, n: { rev: number; member: string }) =>
  e.rev === n.rev &&
  e.by?.id === n.member &&
  typeof e.by.name === "string" &&
  typeof e.at === "string" &&
  !!e.seen &&
  typeof e.seen === "object" &&
  Object.values(e.seen).every((v) => Number.isInteger(v)) &&
  e.seen[n.member] === n.rev;

const newest = <T extends { at: string; rev: number }>(list: T[]): T => list.reduce((a, b) => (b.rev > a.rev || (b.rev === a.rev && b.at > a.at) ? b : a));

/** Two people who made the same change have no conflict: one version per content. */
function distinct(live: Loaded[]): Loaded[] {
  const byHash = new Map<string, Loaded>();
  for (const r of live) byHash.set(r.hash, byHash.has(r.hash) ? newest([byHash.get(r.hash)!, r]) : r);
  return [...byHash.values()];
}

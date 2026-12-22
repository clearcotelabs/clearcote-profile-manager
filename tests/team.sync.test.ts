// electron/team/sync.ts — several computers in step through one folder. Every "computer" here is a real
// TeamSync with its own profiles in memory, over an in-memory folder that can hold files back, as a sync tool
// does: each computer sees its own writes at once and the others' only after deliver().

import { describe, it, expect, beforeEach } from "vitest";
import { TeamSync, type LocalStore, type TeamEvent, type TeamState, type TeamStatus } from "../electron/team/sync";
import { contentHash, diffContents, fromShared, sha256, toShared } from "../electron/team/content";
import type { LoginFile } from "../electron/team/logins";
import type { Space } from "../electron/team/space";
import type { Profile } from "../electron/types";

type Files = Map<string, Buffer>;

/** The cloud side of the shared folder, and each computer's copy of it. */
class Cloud {
  files: Files = new Map();
  removed = new Set<string>();
  copies: Files[] = [];
  unplugged = new Set<Files>();
  copy(): Files {
    const f: Files = new Map(this.files);
    this.copies.push(f);
    return f;
  }
  /** One computer's changes go up, then everyone's copy is brought up to date. */
  deliver() {
    for (const c of this.copies) for (const [k, v] of c) if (!this.removed.has(k)) this.files.set(k, v);
    for (const k of this.removed) this.files.delete(k);
    for (const c of this.copies) {
      c.clear();
      for (const [k, v] of this.files) c.set(k, v);
    }
  }
  space(copy: Files): (folder: string) => Space {
    return (folder) => {
      const pre = folder.replace(/^\/shared\/?/, "");
      const at = (p: string) => (pre ? `${pre}/${p}` : p);
      const gone = () => this.unplugged.has(copy);
      return {
        list: async (dir) => {
          if (gone()) return [];
          const p = at(dir) ? `${at(dir).replace(/\/$/, "")}/` : "";
          return [...new Set([...copy.keys()].filter((k) => k.startsWith(p)).map((k) => k.slice(p.length).split("/")[0]))];
        },
        read: async (f) => (gone() ? null : (copy.get(at(f)) ?? null)),
        create: async (f, data) => {
          if (gone()) throw new Error("offline");
          if (copy.has(at(f))) return false;
          copy.set(at(f), data);
          return true;
        },
        remove: async (f) => {
          for (const k of [...copy.keys()]) {
            if (k !== at(f) && !k.startsWith(`${at(f)}/`)) continue;
            copy.delete(k);
            this.removed.add(k);
          }
        },
        watch: () => () => undefined,
      };
    };
  }
}

let tick = 0;
class Computer {
  profiles = new Map<string, Profile>();
  fps = new Map<string, string>();
  data = new Set<string>();
  /** The site data of each profile's browser here. */
  storage = new Map<string, LoginFile[]>();
  box = new Map<string, Buffer>();
  skew = 0;
  trashed: string[] = [];
  state: TeamState | null = null;
  news: TeamEvent[] = [];
  team: TeamSync;
  constructor(
    cloud: Cloud,
    readonly copy: Files = cloud.copy(),
  ) {
    this.team = this.boot(cloud);
  }
  boot(cloud: Cloud): TeamSync {
    const local: LocalStore = {
      ids: () => [...this.profiles.keys()],
      get: (id) => structuredClone(this.profiles.get(id) ?? null),
      put: (p) => void this.profiles.set(p.id, JSON.parse(JSON.stringify(p))),
      trash: (id) => (this.trashed.push(id), this.profiles.delete(id)),
      hasData: (id) => this.data.has(id),
      readFingerprint: (ref) => (this.fps.has(ref) ? { name: ref, json: this.fps.get(ref)! } : null),
      saveFingerprint: (name, json) => {
        const free = !this.fps.has(name) || this.fps.get(name) === json;
        const n = free ? name : name.replace(".json", `-${sha256(json).slice(0, 8)}.json`);
        this.fps.set(n, json);
        return n;
      },
      validId: (id): id is string => typeof id === "string" && /^[\w-]+$/.test(id),
      hasSession: (id) => this.storage.has(id),
      readStorage: async (id) => ({ files: this.storage.get(id) ?? [], roots: ["Local Storage", "IndexedDB"] }),
      writeStorage: async (id, l) => void this.storage.set(id, l.files),
      outbox: {
        ids: () => [...this.box.keys()],
        read: (id) => this.box.get(id) ?? null,
        write: (id, d) => void this.box.set(id, d),
        drop: (id) => void this.box.delete(id),
      },
    };
    const t = new TeamSync({
      local,
      space: cloud.space(this.copy),
      readState: () => structuredClone(this.state),
      writeState: (s) => void (this.state = structuredClone(s)),
      box: { seal: (s) => ({ data: s, plain: true }), open: (s) => s },
      now: () => new Date(Date.UTC(2026, 11, 1) + ++tick * 1000 + this.skew),
      pollMs: 1e9,
    });
    t.on("news", (n: TeamEvent[]) => this.news.push(...n));
    return t;
  }
  add(id: string, over: Partial<Profile> = {}) {
    this.profiles.set(id, { id, name: id, fingerprint: `seed-${id}`, createdAt: "2026-01-01", updatedAt: "2026-01-01", ...over } as Profile);
  }
  edit(id: string, over: Partial<Profile>) {
    this.profiles.set(id, { ...this.profiles.get(id)!, ...over });
  }
  /** Launch, use, close: the browser signs in as `who` (or keeps what it has). */
  async use(id: string, who?: string, anyway = false) {
    const b = await this.launch(id, anyway);
    b.close(who);
    await this.team.settle();
    return b;
  }
  jar = new Map<string, string>();
  async launch(id: string, anyway = false) {
    const r = await this.team.begin(id, anyway);
    if (!r.ok) throw new Error(r.code);
    const run = r.run!;
    if (run.cookies) this.jar.set(id, String(run.cookies[0]?.value ?? ""));
    run.ready();
    const started = this.jar.get(id);
    return {
      started,
      run,
      close: (who = this.jar.get(id) ?? "") => {
        this.jar.set(id, who);
        this.data.add(id);
        this.storage.set(id, [{ p: "Local Storage/leveldb/1.log", data: Buffer.from(who) }]);
        run.ended(who ? [{ name: "sid", value: who, domain: ".site.example", path: "/", expires: 4e9, session: false }] : []);
      },
    };
  }
  get s() {
    return this.team.status() as Extract<TeamStatus, { joined: true }>;
  }
}

let cloud: Cloud;
let anna: Computer;
let bob: Computer;
/** Everyone looks, everything travels, twice: enough for any change to have settled. */
async function settle(...who: Computer[]) {
  for (let i = 0; i < 2; i++) {
    for (const c of who) await c.team.settle();
    cloud.deliver();
  }
  for (const c of who) await c.team.sync();
}
const code = (c: Computer) => (c.team.invite() as { code: string }).code;
async function joined(name: string) {
  const c = new Computer(cloud);
  expect(await c.team.join("/shared", code(anna), name)).toEqual({ ok: true });
  cloud.deliver();
  return c;
}

beforeEach(async () => {
  cloud = new Cloud();
  anna = new Computer(cloud);
  expect(await anna.team.create("/shared", "Shop", "Anna")).toEqual({ ok: true });
  cloud.deliver();
  bob = await joined("Bob");
});

describe("joining", () => {
  it("names the team and its members on both computers", async () => {
    await settle(anna, bob);
    expect(bob.s.name).toBe("Shop");
    expect(anna.s.members.map((m) => m.name)).toEqual(["Anna", "Bob"]);
    expect(bob.s.members.map((m) => m.name)).toEqual(["Bob", "Anna"]);
  });
  it("says what is wrong with a code or a folder", async () => {
    const c = new Computer(cloud);
    const good = code(anna);
    expect(await c.team.join("/shared", good.slice(0, -3), "C")).toMatchObject({ code: "BAD_CODE" });
    expect(await c.team.join("/shared", "hello", "C")).toMatchObject({ code: "BAD_CODE" });
    expect(await c.team.join("/elsewhere", good, "C")).toMatchObject({ code: "NO_TEAM" });
    const other = new Cloud();
    const dora = new Computer(other);
    await dora.team.create("/shared", "Else", "Dora");
    expect(await new Computer(cloud).team.join("/shared", code(dora), "D")).toMatchObject({ code: "OTHER_TEAM" });
    expect(await new Computer(new Cloud()).team.join("/shared", good, "E")).toMatchObject({ code: "NO_TEAM" });
    expect(await new Computer(cloud).team.create("/shared", "X", "F")).toMatchObject({ code: "HAS_TEAM" });
    expect(await bob.team.join("/shared", good, "Bob")).toMatchObject({ code: "ALREADY_JOINED" });
  });
  it("accepts a code broken over lines by a chat app", async () => {
    const c = code(anna);
    expect(await new Computer(cloud).team.join("/shared", `  ${c.slice(0, 20)}\n ${c.slice(20)} `, "C")).toEqual({ ok: true });
  });
  it("uses a subfolder when the folder has other things in it, and joining finds it", async () => {
    const cl = new Cloud();
    cl.files.set("holiday.jpg", Buffer.from("x"));
    const a = new Computer(cl);
    await a.team.create("/shared", "T", "A");
    expect(a.s.folder).toBe("/shared/Clearcote team");
    cl.deliver();
    expect(await new Computer(cl).team.join("/shared", code(a), "B")).toEqual({ ok: true });
    expect([...cl.files.keys()].filter((k) => !k.startsWith("Clearcote team/"))).toEqual(["holiday.jpg"]);
  });
});

describe("what the folder shows to whoever stores it", () => {
  it("no names, no proxies, no secrets: in contents or in file names", async () => {
    // Long names: a short one ("bob") turns up by chance in the base64 of a random key.
    cloud = new Cloud();
    anna = new Computer(cloud);
    expect(await anna.team.create("/shared", "Corner Bakery", "Annabelle")).toEqual({ ok: true });
    cloud.deliver();
    await joined("Bartholomew");
    anna.add("anna-bankaccount-x1", { name: "Anna Bankaccount", proxy: "http://user:hunter2@proxy.example:8080", totp: "JBSWY3DP" });
    await anna.team.share(["anna-bankaccount-x1"]);
    cloud.deliver();
    const all = [...cloud.files].map(([k, v]) => `${k}\n${v.toString("latin1")}`).join("\n").toLowerCase();
    for (const s of ["bankaccount", "hunter2", "proxy.example", "jbswy3dp", "corner", "bakery", "annabelle", "bartholomew"]) expect(all).not.toContain(s);
  });
  it("a file copied over another one does not open", async () => {
    anna.add("p1");
    anna.add("p2");
    await anna.team.share(["p1", "p2"]);
    cloud.deliver();
    const revs = [...cloud.files.keys()].filter((k) => k.includes("/profiles/"));
    cloud.files.set(revs[0], cloud.files.get(revs[1])!);
    for (const c of cloud.copies) c.set(revs[0], cloud.files.get(revs[1])!);
    await bob.team.sync();
    expect(bob.profiles.size).toBe(1);
    expect(bob.s.unreadable).toBe(1);
  });
});

describe("one list", () => {
  it("a shared profile arrives with its proxy login and secrets; edits go both ways", async () => {
    anna.add("p", { proxy: "http://u:pw@h:1", totp: "ABC", vars: [{ key: "pw", value: "s3", secret: true }], userDataDir: "C:/annas", lastLaunchedAt: "x" });
    await anna.team.share(["p"]);
    await settle(anna, bob);
    const b = bob.profiles.get("p")!;
    expect(b).toMatchObject({ proxy: "http://u:pw@h:1", totp: "ABC", vars: [{ key: "pw", value: "s3", secret: true }] });
    expect(b.userDataDir).toBeUndefined();
    expect(b.lastLaunchedAt).toBeUndefined();
    expect(bob.news).toMatchObject([{ kind: "added", id: "p", by: "Anna" }]);

    bob.edit("p", { name: "renamed", userDataDir: "D:/bobs" });
    await settle(anna, bob);
    expect(anna.profiles.get("p")).toMatchObject({ name: "renamed", userDataDir: "C:/annas", lastLaunchedAt: "x" });
    expect(anna.news).toMatchObject([{ kind: "updated", by: "Bob" }]);
    expect(anna.s.items.p.by).toBe("Bob");
  });
  it("personal profiles are never sent", async () => {
    anna.add("mine");
    await settle(anna, bob);
    expect(bob.profiles.size).toBe(0);
  });
  it("settles: with nothing changed, nothing more is written", async () => {
    anna.add("p", { tags: [], extraArgs: ["--no-sandbox", "--foo"], webrtcIp: "9.9.9.9", lastGeo: { ip: "9.9.9.9", at: "x", proxy: "http h:1" }, proxy: "http://h:1" });
    await anna.team.share(["p"]);
    await settle(anna, bob);
    const n = cloud.files.size;
    for (let i = 0; i < 4; i++) await settle(anna, bob);
    expect(cloud.files.size).toBe(n);
  });
  it("a launch (last launched, proxy exit, the WebRTC IP that follows it) is not a change", async () => {
    anna.add("p", { proxy: "http://h:1", geoip: true });
    await anna.team.share(["p"]);
    await settle(anna, bob);
    const n = cloud.files.size;
    bob.edit("p", { lastLaunchedAt: "now", webrtcIp: "1.2.3.4", lastGeo: { ip: "1.2.3.4", at: "now", proxy: "http h:1" } });
    anna.edit("p", { lastLaunchedAt: "now", webrtcIp: "5.6.7.8", lastGeo: { ip: "5.6.7.8", at: "now", proxy: "http h:1" } });
    await settle(anna, bob);
    expect(cloud.files.size).toBe(n);
    anna.edit("p", { notes: "hi" });
    await settle(anna, bob);
    expect(bob.profiles.get("p")).toMatchObject({ notes: "hi", webrtcIp: "1.2.3.4", lastGeo: { ip: "1.2.3.4" } });
  });
  it("works offline and catches up: a restart in between loses nothing", async () => {
    anna.add("p");
    await anna.team.share(["p"]);
    await settle(anna, bob);
    cloud.unplugged.add(bob.copy);
    bob.edit("p", { notes: "on the train" });
    await bob.team.sync();
    expect(bob.s).toMatchObject({ online: false, error: "FOLDER_MISSING" });
    expect(bob.profiles.has("p")).toBe(true);
    bob.team = bob.boot(cloud);
    bob.team.start();
    cloud.unplugged.clear();
    await settle(bob, anna);
    expect(anna.profiles.get("p")?.notes).toBe("on the train");
  });
  it("keeps only a few superseded revisions", async () => {
    anna.add("p");
    await anna.team.share(["p"]);
    for (let i = 0; i < 12; i++) {
      anna.edit("p", { notes: `n${i}` });
      await anna.team.sync();
    }
    cloud.deliver();
    expect([...cloud.files.keys()].filter((k) => k.includes("/profiles/")).length).toBe(6);
    await bob.team.sync();
    expect(bob.profiles.get("p")?.notes).toBe("n11");
  });
});

describe("two people change the same profile", () => {
  async function clash() {
    anna.add("p");
    await anna.team.share(["p"]);
    await settle(anna, bob);
    anna.edit("p", { notes: "anna's", proxy: "http://u:secret@a:1" });
    bob.edit("p", { notes: "bob's" });
    await settle(anna, bob);
  }
  it("nothing is lost, both are told, neither copy is touched", async () => {
    await clash();
    for (const c of [anna, bob]) {
      expect(c.s.conflicts).toHaveLength(1);
      expect(c.s.conflicts[0]).toMatchObject({ id: "p", kind: "team" });
      expect(c.s.conflicts[0].versions.map((v) => v.by).sort()).toEqual(["Anna", "Bob"]);
      expect(c.s.conflicts[0].diff.map((d) => d.field)).toEqual(["notes", "proxy"]);
    }
    expect(JSON.stringify(anna.s.conflicts)).not.toContain("secret");
    expect(anna.profiles.get("p")?.notes).toBe("anna's");
    expect(bob.profiles.get("p")?.notes).toBe("bob's");
  });
  it("proxies that differ only in their login are shown as different, without the login", () => {
    const v = (pw: string) => ({ profile: { name: "p", proxy: `http://u:${pw}@h:1` } });
    expect(diffContents([v("one"), v("two")])).toEqual([{ field: "proxy", values: [null, null] }]);
  });
  it("one choice settles it for everyone", async () => {
    await clash();
    const bobs = anna.s.conflicts[0].versions.find((v) => v.by === "Bob")!;
    expect(await anna.team.resolve("p", bobs.key)).toEqual({ ok: true });
    await settle(anna, bob);
    for (const c of [anna, bob]) {
      expect(c.s.conflicts).toEqual([]);
      expect(c.profiles.get("p")?.notes).toBe("bob's");
    }
  });
  it("a third computer that joins during it gets the newest and the question", async () => {
    await clash();
    const carl = await joined("Carl");
    await carl.team.sync();
    expect(carl.s.conflicts).toHaveLength(1);
    expect(carl.profiles.get("p")?.notes).toBe("bob's");
    await carl.team.resolve("p", carl.s.conflicts[0].versions.find((v) => v.by === "Anna")!.key);
    await settle(anna, bob, carl);
    for (const c of [anna, bob, carl]) expect(c.profiles.get("p")?.notes).toBe("anna's");
  });
  it("a choice made from an outdated question is refused", async () => {
    await clash();
    const key = anna.s.conflicts[0].versions.find((v) => v.by === "Anna")!.key;
    bob.edit("p", { notes: "bob's second" });
    await bob.team.sync();
    cloud.deliver();
    expect(await anna.team.resolve("p", key)).toMatchObject({ code: "CHANGED_AGAIN" });
    expect(anna.s.conflicts[0].diff.find((d) => d.field === "notes")?.values).toContain("bob's second");
  });
  it("someone who was offline for several revisions still clashes instead of losing", async () => {
    anna.add("p");
    await anna.team.share(["p"]);
    await settle(anna, bob);
    bob.edit("p", { notes: "offline" });
    for (const n of ["1", "2", "3"]) {
      anna.edit("p", { notes: n });
      await anna.team.sync();
    }
    await bob.team.sync(); // has not received any of them
    await settle(anna, bob);
    expect(anna.s.conflicts).toHaveLength(1);
    expect(bob.profiles.get("p")?.notes).toBe("offline");
  });
  it("the same change twice is no clash", async () => {
    anna.add("p");
    await anna.team.share(["p"]);
    await settle(anna, bob);
    anna.edit("p", { notes: "same" });
    bob.edit("p", { notes: "same" });
    await settle(anna, bob);
    expect(anna.s.conflicts).toEqual([]);
    expect(bob.s.conflicts).toEqual([]);
    anna.edit("p", { notes: "next" });
    await settle(anna, bob);
    expect(bob.profiles.get("p")?.notes).toBe("next");
  });
});

describe("a profile that was already on both computers", () => {
  it("unchanged: it is simply linked", async () => {
    anna.add("p", { notes: "n" });
    bob.add("p", { notes: "n" });
    await anna.team.share(["p"]);
    await settle(anna, bob);
    expect(bob.s.items.p).toBeTruthy();
    expect(bob.s.conflicts).toEqual([]);
  });
  it("changed: this computer is asked, the others are not", async () => {
    anna.add("p", { notes: "team" });
    bob.add("p", { notes: "mine" });
    await anna.team.share(["p"]);
    await settle(anna, bob);
    expect(anna.s.conflicts).toEqual([]);
    expect(bob.s.conflicts[0]).toMatchObject({ kind: "here", versions: [{ key: "here", mine: true }, { by: "Anna" }] });
    expect(bob.profiles.get("p")?.notes).toBe("mine");
    const files = cloud.files.size;
    await bob.team.resolve("p", bob.s.conflicts[0].versions[1].key);
    cloud.deliver();
    expect(cloud.files.size).toBe(files);
    expect(bob.profiles.get("p")?.notes).toBe("team");
    expect(bob.s.items.p).toBeTruthy();
  });
  it("keeping the copy here makes it the team's", async () => {
    anna.add("p", { notes: "team" });
    bob.add("p", { notes: "mine" });
    await anna.team.share(["p"]);
    await settle(anna, bob);
    await bob.team.resolve("p", "here");
    await settle(anna, bob);
    expect(anna.profiles.get("p")?.notes).toBe("mine");
    expect(anna.s.conflicts).toEqual([]);
  });
  it("another identity with the same id is left alone", async () => {
    anna.add("p");
    bob.add("p", { fingerprint: "different" });
    await anna.team.share(["p"]);
    await settle(anna, bob);
    expect(bob.profiles.get("p")?.fingerprint).toBe("different");
    expect(bob.s.problems).toMatchObject([{ id: "p", code: "ID_TAKEN" }]);
  });
});

describe("deleting and making personal", () => {
  beforeEach(async () => {
    anna.add("p");
    await anna.team.share(["p"]);
    await settle(anna, bob);
    bob.news = [];
  });
  it("Delete goes to everyone; a profile used there stays, as a personal one", async () => {
    const carl = await joined("Carl");
    await settle(carl);
    bob.data.add("p");
    anna.profiles.delete("p");
    await anna.team.unshare(["p"]);
    await settle(anna, bob, carl);
    expect(anna.profiles.has("p")).toBe(false);
    expect(carl.trashed).toEqual(["p"]);
    expect(bob.profiles.has("p")).toBe(true);
    expect(bob.s.items.p).toBeUndefined();
    expect(bob.news).toMatchObject([{ kind: "kept", by: "Anna" }]);
    bob.edit("p", { notes: "x" });
    await settle(anna, bob, carl);
    expect(anna.profiles.has("p")).toBe(false);
  });
  it("Make personal keeps it here", async () => {
    await anna.team.unshare(["p"]);
    await settle(anna, bob);
    expect(anna.profiles.has("p")).toBe(true);
    expect(anna.s.items.p).toBeUndefined();
    expect(bob.profiles.has("p")).toBe(false);
  });
  it("Undo, and sharing it again later, brings it back", async () => {
    await anna.team.unshare(["p"]);
    await settle(anna, bob);
    await anna.team.share(["p"]);
    await settle(anna, bob);
    expect(bob.profiles.has("p")).toBe(true);
    expect(anna.s.conflicts).toEqual([]);
  });
  it("an edit made at the same time wins over the delete", async () => {
    bob.edit("p", { notes: "still working on it" });
    await bob.team.sync();
    anna.profiles.delete("p");
    await anna.team.unshare(["p"]);
    await settle(anna, bob);
    expect(bob.profiles.get("p")?.notes).toBe("still working on it");
    expect(anna.profiles.get("p")?.notes).toBe("still working on it");
  });
  it("a delete asked for while a pass runs is not fetched back", async () => {
    const running = anna.team.sync();
    anna.profiles.delete("p");
    const gone = anna.team.unshare(["p"]);
    await running;
    await gone;
    expect(anna.profiles.has("p")).toBe(false);
  });
  it("deleted offline: the team hears of it later, and it does not come back meanwhile", async () => {
    cloud.unplugged.add(anna.copy);
    anna.profiles.delete("p");
    await anna.team.unshare(["p"]);
    expect(bob.profiles.has("p")).toBe(true);
    cloud.unplugged.clear();
    await settle(anna, bob);
    expect(anna.profiles.has("p")).toBe(false);
    expect(bob.profiles.has("p")).toBe(false);
  });
  it("files missing from the folder are never read as deleted", async () => {
    for (const k of [...bob.copy.keys()]) if (k.includes("/profiles/")) bob.copy.delete(k);
    await bob.team.sync();
    expect(bob.profiles.has("p")).toBe(true);
    expect(bob.trashed).toEqual([]);
  });
  it("leaving keeps every profile and forgets the key", async () => {
    await bob.team.leave();
    await settle(anna);
    expect(bob.profiles.has("p")).toBe(true);
    expect(bob.state).toBeNull();
    expect(bob.team.status()).toEqual({ joined: false });
    expect(anna.s.members.map((m) => m.name)).toEqual(["Anna"]);
  });
});

describe("logins", () => {
  beforeEach(async () => {
    anna.add("p");
    await anna.team.share(["p"]);
    await settle(anna, bob);
    anna.news = [];
    bob.news = [];
  });
  it("sign in on one computer, go on signed in on the other, and back", async () => {
    expect((await anna.use("p", "session-1")).started).toBeUndefined();
    cloud.deliver();
    const b = await bob.launch("p");
    expect(b.started).toBe("session-1");
    expect(bob.storage.get("p")?.[0].data.toString()).toBe("session-1");
    b.close("session-2");
    await bob.team.settle();
    cloud.deliver();
    expect((await anna.use("p")).started).toBe("session-2");
    await settle(anna, bob);
    expect(anna.s.conflicts).toEqual([]);
    expect(bob.s.conflicts).toEqual([]);
    expect(anna.s.items.p.used?.by).toBe("Anna");
  });
  it("the same computer again: its own cookies are not touched", async () => {
    await anna.use("p", "s1");
    const a = await anna.launch("p");
    expect(a.run.cookies).toBeNull();
    a.close();
  });
  it("cleared browser data gets the team's logins back", async () => {
    await anna.use("p", "s1");
    anna.storage.delete("p");
    expect((await anna.launch("p")).run.cookies?.[0].value).toBe("s1");
  });
  it("says who has it open, and opens anyway when asked", async () => {
    const a = await anna.launch("p");
    await settle(anna, bob);
    expect(bob.s.items.p.openBy).toEqual(["Anna"]);
    await expect(bob.launch("p")).rejects.toThrow("TEAM_IN_USE");
    const b = await bob.launch("p", true);
    await settle(anna, bob);
    expect(anna.news).toMatchObject([{ kind: "overlap", by: "Bob" }]);
    a.close("a");
    b.close("b");
    await settle(anna, bob);
    expect(bob.s.items.p.openBy).toBeUndefined();
    // Two versions of the logins: both kept, and the next launch waits for a choice.
    for (const c of [anna, bob]) expect(c.s.conflicts).toMatchObject([{ kind: "logins", id: "p" }]);
    await expect(anna.launch("p")).rejects.toThrow("TEAM_LOGINS_CHOOSE");
    const key = anna.s.conflicts[0].versions.find((v) => v.by === "Bob")!.key;
    expect(await anna.team.resolve("p", key)).toEqual({ ok: true });
    await settle(anna, bob);
    for (const c of [anna, bob]) {
      expect(c.s.conflicts).toEqual([]);
      const r = await c.launch("p", true);
      expect(r.started).toBe("b");
      r.close();
      await settle(anna, bob);
    }
  });
  it("a crashed computer stops counting as open after a few minutes", async () => {
    await anna.launch("p");
    await settle(anna, bob);
    await expect(bob.launch("p")).rejects.toThrow("TEAM_IN_USE");
    bob.skew = 5 * 60_000;
    (await bob.launch("p")).close();
  });
  it("a browser open for hours keeps counting", async () => {
    await anna.launch("p");
    for (let i = 0; i < 10; i++) {
      anna.skew += 61_000;
      bob.skew += 61_000;
      await settle(anna, bob);
    }
    expect(bob.s.items.p.openBy).toEqual(["Anna"]);
    expect([...cloud.files.keys()].filter((k) => k.includes("/presence/")).length).toBeLessThanOrEqual(2);
  });
  it("closed while the folder is away: kept, sealed, and sent when it is back, also after a restart", async () => {
    const a = await anna.launch("p");
    cloud.unplugged.add(anna.copy);
    a.close("offline-session");
    await anna.team.settle();
    expect(anna.box.size).toBe(1);
    expect(anna.box.get("p")!.toString("latin1")).not.toContain("offline-session");
    anna.team = anna.boot(cloud);
    anna.team.start();
    cloud.unplugged.clear();
    await settle(anna, bob);
    expect(anna.box.size).toBe(0);
    expect((await bob.launch("p", true)).started).toBe("offline-session");
  });
  it("logins that have not fully arrived hold the launch back", async () => {
    await anna.use("p", "s1");
    cloud.deliver();
    const blob = [...bob.copy.keys()].find((k) => k.includes("/blobs/"))!;
    const held = bob.copy.get(blob)!;
    bob.copy.delete(blob);
    await expect(bob.launch("p")).rejects.toThrow("TEAM_LOGINS_WAITING");
    bob.copy.set(blob, held);
    expect((await bob.launch("p")).started).toBe("s1");
  });
  it("a browser that stopped before the cookies were in sends nothing", async () => {
    await anna.use("p", "s1");
    cloud.deliver();
    const r = await bob.team.begin("p");
    if (!r.ok) throw new Error(r.code);
    r.run!.ended([]);
    await settle(anna, bob);
    expect((await anna.launch("p")).run.cookies).toBeNull();
    expect((await bob.launch("p", true)).started).toBe("s1");
  });
  it("kept on each computer when the profile says so", async () => {
    anna.edit("p", { teamLogins: false });
    await settle(anna, bob);
    await anna.use("p", "s1");
    await settle(anna, bob);
    expect([...cloud.files.keys()].filter((k) => k.includes("/blobs/"))).toEqual([]);
    expect((await bob.launch("p")).started).toBeUndefined();
    expect(bob.s.items.p.logins).toBe(false);
  });
  it("only the newest are kept, and they go with the profile", async () => {
    for (let i = 0; i < 6; i++) await anna.use("p", `s${i}`);
    cloud.deliver();
    const files = (dir: string) => [...cloud.files.keys()].filter((k) => k.includes(`/${dir}/`)).length;
    expect([files("state"), files("blobs")]).toEqual([2, 2]);
    anna.profiles.delete("p");
    await anna.team.unshare(["p"]);
    cloud.deliver();
    expect([files("state"), files("blobs")]).toEqual([0, 0]);
  });
  it("personal profiles are launched without a word to the team", async () => {
    anna.add("mine");
    expect(await anna.team.begin("mine")).toEqual({ ok: true });
  });
});

const SEEDS = Number(process.env.TEAM_SEEDS) || 20;
describe("a sync tool that delivers late, in any order", () => {
  it.each(Array.from({ length: SEEDS }, (_, i) => i + 1))("ends the same everywhere, logins included (order %i)", async (n) => {
    let seed = n * 7919;
    const rnd = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
    /** Some of what one copy has reaches another: additions and removals, in no order. */
    const trickle = () => {
      for (const from of cloud.copies) {
        for (const to of cloud.copies) {
          if (from === to) continue;
          for (const [k, v] of from) if (!to.has(k) && !gone.has(k) && rnd(3) === 0) to.set(k, v);
        }
      }
      for (const k of gone) for (const c of cloud.copies) if (rnd(2) === 0) c.delete(k);
    };
    const gone = new Set<string>();
    for (const c of [anna, bob]) {
      const drop = c.copy.delete.bind(c.copy);
      c.copy.delete = (k: string) => {
        gone.add(k);
        return drop(k);
      };
    }
    for (const id of ["a", "b"]) anna.add(id);
    await anna.team.share(["a", "b"]);
    const left: string[] = [];
    for (let i = 0; i < 120; i++) {
      const c = [anna, bob][rnd(2)];
      const id = ["a", "b"][rnd(2)];
      trickle();
      await c.team.sync();
      if (c.profiles.has(id)) {
        if (rnd(4) === 0) c.edit(id, { notes: `n${i}` });
        else {
          const r = await c.launch(id, true);
          r.close(`s${i}`);
          left.push(`s${i}`);
        }
      }
      await c.team.settle();
      const q = c.s.conflicts[0];
      if (q && rnd(2)) await c.team.resolve(q.id, q.versions[rnd(q.versions.length)].key);
    }
    for (let i = 0; i < 40; i++) {
      trickle();
      await anna.team.settle();
      await bob.team.settle();
    }
    const keys = (c: Computer) => c.s.conflicts.map((x) => [x.id, x.kind, x.versions.map((v) => v.key).filter((k) => k.startsWith("logins:")).sort()]).sort();
    expect(keys(anna)).toEqual(keys(bob));
    for (let i = 0; i < 6; i++) {
      for (const q of anna.s.conflicts) await anna.team.resolve(q.id, q.versions[0].key);
      for (let j = 0; j < 30; j++) trickle();
      await anna.team.settle();
      await bob.team.settle();
    }
    expect(anna.s.conflicts.concat(bob.s.conflicts)).toEqual([]);
    for (const id of ["a", "b"]) {
      expect(anna.profiles.get(id)?.notes).toBe(bob.profiles.get(id)?.notes);
      const [x, y] = [await anna.launch(id, true), await bob.launch(id, true)];
      expect(x.started).toBe(y.started);
      expect(left).toContain(x.started);
    }
  });
});

describe("a new invite code", () => {
  beforeEach(async () => {
    anna.fps.set("rtx.json", '{"a":1}');
    anna.add("p", { fingerprintProfile: "rtx.json", notes: "n" });
    anna.add("q");
    await anna.team.share(["p", "q"]);
    await anna.use("p", "s1");
    await settle(anna, bob);
  });
  it("keeps everything, locks the old code out, and lets the others go on with the new one", async () => {
    const old = code(anna);
    bob.edit("q", { notes: "made under the old code" });
    expect(await anna.team.renew()).toEqual({ ok: true });
    expect(code(anna)).not.toBe(old);
    cloud.deliver();
    expect([...cloud.files.keys()].some((k) => k.startsWith("e1/") || k === "team.json")).toBe(false);
    await bob.team.sync();
    expect(bob.s).toMatchObject({ online: false, error: "REKEYED" });
    expect(bob.profiles.size).toBe(2);
    const eve = new Computer(cloud);
    expect(await eve.team.join("/shared", old, "Eve")).toMatchObject({ code: "BAD_KEY" });
    expect(await bob.team.rejoin(old)).toMatchObject({ code: "BAD_KEY" });
    expect(await bob.team.rejoin(code(anna))).toEqual({ ok: true });
    await settle(anna, bob);
    expect(anna.profiles.get("q")?.notes).toBe("made under the old code");
    expect(anna.s.conflicts.concat(bob.s.conflicts)).toEqual([]);
    expect(anna.s.members.map((m) => m.name)).toEqual(["Anna", "Bob"]);
    expect((await bob.launch("p")).started).toBe("s1");
    const carl = await joined("Carl");
    await carl.team.sync();
    expect(carl.profiles.get("p")).toMatchObject({ notes: "n", fingerprintProfile: "rtx.json" });
  });
  it("a change sent under the old key too late to be carried over is sent again", async () => {
    // Bob's computer is behind: he writes into the old folder after Anna made the new one.
    cloud.copies.splice(cloud.copies.indexOf(bob.copy), 1);
    bob.edit("q", { notes: "late" });
    await anna.team.renew();
    cloud.deliver();
    await bob.team.sync();
    cloud.copies.push(bob.copy);
    cloud.deliver();
    await bob.team.rejoin(code(anna));
    await settle(anna, bob);
    expect(anna.profiles.get("q")?.notes).toBe("late");
  });
  it("refuses while something has not arrived", async () => {
    const some = [...anna.copy.keys()].find((k) => k.includes("/blobs/"))!;
    anna.copy.delete(some);
    expect(await anna.team.renew()).toMatchObject({ code: "NOT_SETTLED" });
    expect(anna.s.error).toBeUndefined();
  });
  it("works twice", async () => {
    await anna.team.renew();
    await anna.team.renew();
    cloud.deliver();
    expect(await bob.team.rejoin(code(anna))).toEqual({ ok: true });
    await settle(anna, bob);
    expect(bob.s.items.p).toBeTruthy();
  });
});

describe("captured fingerprints", () => {
  it("travel with the profile, by content", async () => {
    anna.fps.set("rtx.json", '{"a":1}');
    bob.fps.set("rtx.json", '{"other":true}'); // another capture that happens to have this name
    anna.add("p", { fingerprintProfile: "rtx.json" });
    await anna.team.share(["p"]);
    await settle(anna, bob);
    const ref = bob.profiles.get("p")!.fingerprintProfile!;
    expect(ref).not.toBe("rtx.json");
    expect(bob.fps.get(ref)).toBe('{"a":1}');
    const n = cloud.files.size;
    await settle(anna, bob);
    expect(cloud.files.size).toBe(n); // the other file name is no change
  });
  it("a capture that has not arrived holds its profile back, and says so", async () => {
    anna.fps.set("rtx.json", '{"a":1}');
    anna.add("p", { fingerprintProfile: "rtx.json" });
    await anna.team.share(["p"]);
    cloud.deliver();
    const fp = [...bob.copy.keys()].find((k) => k.includes("/fingerprints/"))!;
    const held = bob.copy.get(fp)!;
    bob.copy.delete(fp);
    await bob.team.sync();
    expect(bob.profiles.has("p")).toBe(false);
    expect(bob.s.problems).toMatchObject([{ code: "FP_WAITING" }]);
    bob.copy.set(fp, held);
    await bob.team.sync();
    expect(bob.profiles.has("p")).toBe(true);
    expect(bob.s.problems).toEqual([]);
  });
  it("a capture missing here stops nothing but this profile, and never overwrites the team's", async () => {
    anna.fps.set("rtx.json", '{"a":1}');
    anna.add("p", { fingerprintProfile: "rtx.json" });
    anna.add("q");
    await anna.team.share(["p", "q"]);
    await settle(anna, bob);
    anna.fps.clear();
    anna.edit("q", { notes: "x" });
    await settle(anna, bob);
    expect(anna.s.problems).toMatchObject([{ id: "p", code: "FP_MISSING" }]);
    expect(bob.profiles.get("p")?.fingerprintProfile).toBe("rtx.json");
    expect(bob.profiles.get("q")?.notes).toBe("x");
  });
});

describe("what a teammate cannot make this computer do", () => {
  it("switches that run programs or touch files neither leave nor arrive", () => {
    const p = { id: "p", name: "p", fingerprint: "s", createdAt: "", updatedAt: "", extraArgs: ["--mute-audio", "--renderer-cmd-prefix=calc.exe"] } as Profile;
    expect(toShared(p).profile.extraArgs).toEqual(["--mute-audio"]);
    const evil = { profile: { name: "p", fingerprint: "s", userDataDir: "C:/Windows", fingerprintProfile: "../../x", extraArgs: ["--gpu-launcher=calc", "--ok"] } };
    const mine = { ...p, extraArgs: ["--log-file=C:/mine.txt"] };
    const got = fromShared("p", evil, "t", mine);
    expect(got.extraArgs).toEqual(["--ok", "--log-file=C:/mine.txt"]);
    expect(got.userDataDir).toBeUndefined();
    expect(got.fingerprintProfile).toBeUndefined();
  });
  it("odd shapes are dropped, and saving what arrived gives the same hash back", () => {
    const got = fromShared("p", { profile: { name: 5, fingerprint: "s", tags: "x", vars: [1] } }, "t", null);
    expect(got).toMatchObject({ name: "p" });
    expect(got.tags).toBeUndefined();
    expect(got.vars).toBeUndefined();
    const p = { id: "p", name: "n", fingerprint: "s", tags: ["a"], createdAt: "", updatedAt: "" } as Profile;
    const c = toShared(p);
    expect(contentHash(toShared(fromShared("p", c, "t", null)))).toBe(contentHash(c));
  });
});

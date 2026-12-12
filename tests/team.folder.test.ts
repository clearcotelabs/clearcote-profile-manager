// The team folder on a real disk (electron/team/space.ts), the local side (team/local.ts), and Delete / Undo of
// a shared profile through the shared handlers. Real files in temp dirs.

import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { folderSpace } from "../electron/team/space";
import { heads, parseRevFile, prunable } from "../electron/team/revs";
import { decodeInvite, encodeInvite, newTeamKey } from "../electron/team/seal";

const ROOT = fs.mkdtempSync(path.join(os.tmpdir(), "ccpm-team-"));
vi.mock("electron", () => ({ app: { getPath: () => path.join(ROOT, "app") } }));
afterAll(() => fs.rmSync(ROOT, { recursive: true, force: true }));

describe("folderSpace", () => {
  it("creates once, never overwrites, leaves no half-written files", async () => {
    const s = folderSpace(path.join(ROOT, "space"));
    expect(await s.list("e1/profiles")).toEqual([]);
    expect(await s.read("team.json")).toBeNull();
    expect(await s.create("e1/profiles/a/1.bin", Buffer.from("one"))).toBe(true);
    expect(await s.create("e1/profiles/a/1.bin", Buffer.from("two"))).toBe(false);
    expect((await s.read("e1/profiles/a/1.bin"))?.toString()).toBe("one");
    expect(await s.list("e1/profiles/a")).toEqual(["1.bin"]);
    await s.remove("e1/profiles/a/1.bin");
    await s.remove("e1/profiles/a/1.bin");
    expect(await s.list("e1/profiles/a")).toEqual([]);
  });
  it("tells when a file arrives", async () => {
    const dir = path.join(ROOT, "watched");
    fs.mkdirSync(dir);
    let hits = 0;
    const stop = folderSpace(dir).watch(() => hits++);
    await new Promise((r) => setTimeout(r, 200));
    fs.writeFileSync(path.join(dir, "x"), "1");
    await vi.waitFor(() => expect(hits).toBeGreaterThan(0), 5000);
    stop();
  });
});

describe("revisions and invite codes", () => {
  it("ignores a sync tool's conflicted copies and half files", () => {
    expect(parseRevFile("3-0123456789ab.bin")).toEqual({ rev: 3, member: "0123456789ab" });
    for (const n of ["3-0123456789ab (Bob's conflicted copy).bin", "3-0123456789ab.bin.ab12.part", "team.json", "3-.bin"]) expect(parseRevFile(n)).toBeNull();
  });
  it("a superseded revision that reappears after pruning is still superseded", () => {
    const r = (rev: number, id: string, seen: Record<string, number>) => ({ rev, by: { id, name: id }, seen });
    const all = [r(1, "a", { a: 1 }), r(2, "b", { a: 1, b: 2 }), r(9, "a", { a: 9, b: 2 })];
    expect(heads(all)).toEqual([all[2]]);
    expect(heads([all[0], all[2]])).toEqual([all[2]]);
    expect(prunable(all, 1)).toEqual([all[0]]);
  });
  it("round-trips a code and refuses any one changed character", () => {
    const k = newTeamKey();
    const c = encodeInvite(k);
    expect(decodeInvite(c)).toEqual(k);
    for (let i = 5; i < c.length; i++) expect(decodeInvite(c.slice(0, i) + (c[i] === "A" ? "B" : "A") + c.slice(i + 1)), String(i)).toBeNull();
  });
});

describe("through the app's handlers", () => {
  type H = Record<string, (c: unknown, ...a: unknown[]) => unknown>;
  let h: H;
  let helper: H;
  let team: import("../electron/team/sync").TeamSync;
  const APP = path.join(ROOT, "app");
  const shared = path.join(ROOT, "shared");
  const ctx = { emit() {} };
  const revs = () => (fs.existsSync(shared) ? (fs.readdirSync(shared, { recursive: true }) as string[]).filter((f) => /profiles.+\.bin$/.test(f)).length : 0);
  beforeAll(async () => {
    fs.mkdirSync(shared);
    const { createHandlers } = await import("../electron/handlers");
    const { localStore, readTeamState, writeTeamState } = await import("../electron/team/local");
    const { TeamSync } = await import("../electron/team/sync");
    team = new TeamSync({ local: localStore, space: folderSpace, readState: readTeamState, writeState: writeTeamState, box: { seal: (s) => ({ data: s, plain: true }), open: (s) => s }, pollMs: 1e9 });
    const host = { cloud: () => ({ has: () => false }) as never, changed() {}, openViewer: () => false, openPath: async () => "", openExternal() {} };
    h = createHandlers({ ...host, team: () => team }) as H;
    helper = createHandlers(host) as H;
    expect(await team.create(shared, "T", "Me")).toEqual({ ok: true });
  });
  afterAll(() => team.stop());

  it("a saved edit reaches the folder by itself", async () => {
    await h["profiles:save"](ctx, { id: "p", name: "p", fingerprint: "s" });
    await team.share(["p"]);
    expect(revs()).toBe(1);
    await h["profiles:save"](ctx, { id: "p", name: "p2", fingerprint: "s" });
    await vi.waitFor(() => expect(revs()).toBe(2), 5000);
    expect(team.status()).toMatchObject({ keyPlain: true });
  });
  it("the helper refuses to delete a shared profile; the app deletes and undoes it for the team", async () => {
    expect(await helper["profiles:delete"](ctx, "p")).toMatchObject({ ok: false, error: expect.stringMatching(/shared with your team/) });
    const r = (await h["profiles:delete"](ctx, "p")) as { ok: boolean; trashId: string };
    expect(r.ok).toBe(true);
    await team.sync();
    expect(revs()).toBe(3);
    expect(fs.existsSync(path.join(APP, "profiles", "p.json"))).toBe(false);
    expect(await h["profiles:restore"](ctx, r.trashId)).toMatchObject({ ok: true });
    await team.sync();
    expect(team.isShared("p")).toBe(true);
    expect(revs()).toBe(4);
  });
  it("gives a capture its own file name when another one has it", async () => {
    const { localStore } = await import("../electron/team/local");
    const cap = (w: number) => JSON.stringify({ webgl: { renderer: "x" }, screen: { width: w, height: 1080 }, hardware: { cores: 8 } });
    const a = localStore.saveFingerprint("../../evil.json", cap(1920));
    expect(a).toBe("evil.json");
    expect(localStore.saveFingerprint("evil.json", cap(1920))).toBe("evil.json");
    const b = localStore.saveFingerprint("evil.json", cap(2560));
    expect(b).toMatch(/^evil-[0-9a-f]{8}\.json$/);
    expect(localStore.readFingerprint(b)?.json).toBe(cap(2560));
    expect(() => localStore.saveFingerprint("n.json", "{}")).toThrow();
  });
});

// electron/team/logins.ts: what travels when a profile's logins do, and what an archive cannot make this computer
// write. And electron/cookiejar.ts watchCookies, which reads the cookies of a running browser.

import { describe, it, expect, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
import { lastingCookies, packLogins, readStorage, safePath, topSites, unpackLogins, writeStorage } from "../electron/team/logins";

vi.mock("electron", () => ({ app: { getPath: () => path.join(os.tmpdir(), "ccpm-logins-none") } }));

const cookie = (name: string, over = {}) => ({ name, value: "v", domain: ".a.example", path: "/", expires: 2e9, session: false, size: 5, ...over });

describe("cookies", () => {
  it("keeps what outlives a restart, in the shape the browser takes back", () => {
    const got = lastingCookies([cookie("keep", { partitionKey: { topLevelSite: "https://x.example" } }), cookie("session", { session: true, expires: -1 }), cookie("old", { expires: 5 }), null, { name: 1 }], 1e9);
    expect(got).toEqual([{ name: "keep", value: "v", domain: ".a.example", path: "/", expires: 2e9, partitionKey: { topLevelSite: "https://x.example" } }]);
  });
  it("names the sites with the most of them", () => {
    expect(topSites([cookie("a"), cookie("b", { domain: "www.b.example" }), cookie("c", { domain: "b.example" })])).toEqual(["b.example", "a.example"]);
  });
});

describe("the archive", () => {
  it("round-trips, binary data included", async () => {
    const files = [{ p: "Local Storage/leveldb/1.ldb", data: Buffer.from([0, 255, 1]) }, { p: "IndexedDB/https_a_0.indexeddb.leveldb/CURRENT", data: Buffer.alloc(0) }];
    const l = await unpackLogins(await packLogins({ cookies: [cookie("k")], files, roots: ["Local Storage", "IndexedDB"] }));
    expect(l.files).toEqual(files);
    expect(l.cookies).toHaveLength(1);
  });
  it("only ever names files inside the two folders", () => {
    for (const p of ["Cookies", "Local Storage", "../x/y", "Local Storage/../Preferences", "Local Storage/.. /.. /x", "Local Storage/a./b", "Local Storage\\..\\x", "/Local Storage/x", "C:/x", "Local Storage/a:b", "Extensions/x/y", "", null]) {
      expect(safePath(p), String(p)).toBe(false);
    }
    expect(safePath("IndexedDB/https_x.example_0.indexeddb.leveldb/000003.log")).toBe(true);
  });
  it("refuses one that was made to write elsewhere, or is cut short", async () => {
    const forge = (files: unknown[], body = Buffer.alloc(0)) => {
      const m = Buffer.from(JSON.stringify({ v: 1, cookies: [], roots: ["Local Storage"], files }));
      const n = Buffer.alloc(4);
      n.writeUInt32BE(m.length);
      return zlib.gzipSync(Buffer.concat([Buffer.from("CCL1"), n, m, body]));
    };
    await expect(unpackLogins(forge([{ p: "Local Storage/../../x", n: 0 }]))).rejects.toThrow();
    await expect(unpackLogins(forge([{ p: "IndexedDB/a/b", n: 0 }]))).rejects.toThrow();
    await expect(unpackLogins(forge([{ p: "Local Storage/a", n: 9 }]))).rejects.toThrow();
    await expect(unpackLogins(forge([{ p: "Local Storage/a", n: -1 }]))).rejects.toThrow();
    await expect(unpackLogins(forge([], Buffer.from("more")))).rejects.toThrow();
    await expect(unpackLogins(Buffer.from("not gzip"))).rejects.toThrow();
  });
});

describe("the folders", () => {
  const dir = () => fs.mkdtempSync(path.join(os.tmpdir(), "ccpm-logins-"));
  const put = (d: string, p: string, s: string) => {
    fs.mkdirSync(path.dirname(path.join(d, "Default", p)), { recursive: true });
    fs.writeFileSync(path.join(d, "Default", p), s);
  };
  it("takes the place of what is here, and leaves everything else alone", async () => {
    const [a, b] = [dir(), dir()];
    put(a, "Local Storage/leveldb/1.log", "theirs");
    put(a, "Local Storage/leveldb/LOCK", "");
    put(a, "Preferences", "{}");
    put(b, "Local Storage/leveldb/9.log", "mine");
    put(b, "Preferences", "my prefs");
    const got = await readStorage(a);
    expect(got.files.map((f) => f.p)).toEqual(["Local Storage/leveldb/1.log"]);
    await writeStorage(b, got);
    expect(fs.readdirSync(path.join(b, "Default", "Local Storage", "leveldb"))).toEqual(["1.log"]);
    expect(fs.readFileSync(path.join(b, "Default", "Preferences"), "utf8")).toBe("my prefs");
    for (const d of [a, b]) fs.rmSync(d, { recursive: true, force: true });
  });
  it("a folder that is too big is left out whole, and left alone on arrival", async () => {
    const [a, b] = [dir(), dir()];
    put(a, "Local Storage/leveldb/1.log", "x");
    put(a, "IndexedDB/s/1.log", "x".repeat(100));
    put(b, "IndexedDB/s/1.log", "mine");
    const got = await readStorage(a, 50);
    expect(got.roots).toEqual(["Local Storage"]);
    await writeStorage(b, got);
    expect(fs.readFileSync(path.join(b, "Default", "IndexedDB", "s", "1.log"), "utf8")).toBe("mine");
    for (const d of [a, b]) fs.rmSync(d, { recursive: true, force: true });
  });
});

describe("watchCookies", () => {
  it("reads again when a tab changes, keeps the last reading when the browser goes", async () => {
    const { watchCookies } = await import("../electron/cookiejar");
    let jar: unknown[] = ["a"];
    let alive = true;
    const cdp = {
      onEvent: undefined as ((m: string, p: unknown) => void) | undefined,
      send: async (m: string) => {
        if (!alive) throw new Error("the browser closed the DevTools pipe");
        return (m === "Storage.getCookies" ? { cookies: jar } : {}) as never;
      },
    };
    const w = watchCookies(cdp as never, { everyMs: 1e6, settleMs: 5 });
    await vi.waitFor(() => expect(w.last()).toEqual(["a"]));
    jar = ["a", "signed in"];
    cdp.onEvent!("Target.targetInfoChanged", {});
    await vi.waitFor(() => expect(w.last()).toEqual(["a", "signed in"]));
    alive = false;
    cdp.onEvent!("Target.targetDestroyed", {});
    await new Promise((r) => setTimeout(r, 30));
    expect(w.last()).toEqual(["a", "signed in"]);
    w.stop();
  });
});

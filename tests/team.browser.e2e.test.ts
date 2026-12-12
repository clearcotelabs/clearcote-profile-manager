// A team's logins through REAL browsers: two desktop apps, one folder, and a site on this computer that signs a
// visitor in. It tells what each browser brought along: its cookie, its localStorage and its IndexedDB.
//
// Opt-in, after `npm run build`, with any Clearcote browser:
//
//   CLEARCOTE_APP_E2E=1 CLEARCOTE_TEAM_BINARY="/path/to/chrome" npx vitest run tests/team.browser.e2e.test.ts
//
// SHOTS=<dir> keeps pictures. Without CLEARCOTE_TEAM_KEEP_HOME=1 the apps get an empty home folder, so no saved licence key is used.

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import type { ElectronApplication, Page } from "playwright-core";

const BIN = process.env.CLEARCOTE_TEAM_BINARY || "";
const READY = process.env.CLEARCOTE_APP_E2E === "1" && !!BIN;
const APP_DIR = path.resolve(__dirname, "..");
const T = 240000;

type Report = { cookie: string; ls: string; idb: string };
type Launch = { ok: boolean; pid?: number; error?: string; code?: string; warnings?: string[] };

describe.skipIf(!READY)("a team's logins, in real browsers", () => {
  let ROOT = "";
  let shared = "";
  let site: http.Server;
  let url = "";
  const reports: Report[] = [];
  /** What the site signs a visitor in as. */
  let token = "";
  type Seat = { dir: string; app: ElectronApplication; win: Page };
  let anna: Seat;
  let bob: Seat;

  const page = () => `<!doctype html><title>site</title><script>
    const open = () => new Promise((ok, no) => { const r = indexedDB.open("app", 1);
      r.onupgradeneeded = () => r.result.createObjectStore("kv"); r.onsuccess = () => ok(r.result); r.onerror = no; });
    const tx = (db, mode, f) => new Promise((ok) => { const x = db.transaction("kv", mode); const q = f(x.objectStore("kv"));
      x.oncomplete = () => ok(q.result); });
    (async () => {
      const db = await open();
      const had = { cookie: (/sid=([^;]+)/.exec(document.cookie) || [])[1] || "", ls: localStorage.sid || "", idb: (await tx(db, "readonly", (s) => s.get("sid"))) || "" };
      const { token } = await (await fetch("/report", { method: "POST", body: JSON.stringify(had) })).json();
      if (token) {
        document.cookie = "sid=" + token + "; max-age=999999; path=/";
        document.cookie = "only_" + token + "=1; max-age=999999; path=/";
        document.cookie = "gone=1; path=/"; // a session cookie: not kept
        localStorage.sid = token;
        await tx(db, "readwrite", (s) => s.put(token, "sid"));
        await fetch("/done", { method: "POST" });
      }
      document.title = "signed in";
    })();
  </script>`;
  let done = 0;

  async function open(who: string): Promise<Seat> {
    const { _electron } = await import("playwright-core");
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const electronPath = require("electron") as unknown as string;
    const dir = path.join(ROOT, who);
    const env = { ...process.env } as Record<string, string>;
    for (const k of ["ELECTRON_DEV", "ELECTRON_RUN_AS_NODE", "CLEARCOTE_LICENSE_KEY"]) delete env[k];
    if (process.env.CLEARCOTE_TEAM_KEEP_HOME !== "1") env.USERPROFILE = env.HOME = path.join(ROOT, `${who}-home`);
    const app = await _electron.launch({ executablePath: electronPath, args: [APP_DIR, `--user-data-dir=${dir}`], env });
    const win = await app.firstWindow();
    await win.waitForSelector('main[data-ready="1"]', { timeout: 60000 });
    return { dir, app, win };
  }
  const call = <V,>(s: Seat, fn: string, ...args: unknown[]): Promise<V> =>
    s.win.evaluate(
      ([f, a]) => {
        let o = (window as unknown as { clearcote: Record<string, never> }).clearcote as unknown;
        for (const k of (f as string).split(".")) o = (o as Record<string, unknown>)[k];
        return (o as (...x: unknown[]) => Promise<never>)(...(a as unknown[]));
      },
      [fn, args] as const,
    ) as Promise<V>;
  type St = { online: boolean; conflicts: { kind: string; versions: { key: string; by: string }[]; diff: { field: string; values: string[] }[] }[]; items: Record<string, { openBy?: string[]; used?: { by: string } }> };
  const sync = (s: Seat) => call<St>(s, "team.sync");

  async function launch(s: Seat, opts?: { teamAnyway?: boolean }): Promise<Launch> {
    const p = await call(s, "profiles.get", "shop");
    return call<Launch>(s, "launch", p, opts);
  }
  /** Launch and wait for the page to say what it brought. */
  async function visit(s: Seat, signInAs = "", opts?: { teamAnyway?: boolean }): Promise<{ had: Report; r: Launch }> {
    token = signInAs;
    const n = reports.length;
    const d = done;
    const r = await launch(s, opts);
    expect(r, JSON.stringify(r)).toMatchObject({ ok: true });
    await expect.poll(() => reports.length, { timeout: 60000 }).toBeGreaterThan(n);
    if (signInAs) await expect.poll(() => done, { timeout: 20000 }).toBeGreaterThan(d);
    return { had: reports[n], r };
  }
  /** As a person does it: the window's own close button, which the app hears of only afterwards. */
  /** The version of the logins this computer has: a new one once what the browser left has been sent. */
  const have = (s: Seat) => JSON.parse(fs.readFileSync(path.join(s.dir, "team.json"), "utf8")).items.shop.logins?.have as string | undefined;
  async function closeWindow(s: Seat, pid: number) {
    const before = have(s);
    await new Promise((r) => setTimeout(r, 1500));
    if (process.platform === "win32") execFileSync("taskkill", ["/PID", String(pid)]);
    else process.kill(pid, "SIGTERM");
    await expect.poll(() => call<string[]>(s, "running"), { timeout: 30000 }).toEqual([]);
    await expect.poll(() => have(s), { timeout: 30000 }).not.toBe(before);
  }

  beforeAll(async () => {
    ROOT = fs.mkdtempSync(path.join(os.tmpdir(), "ccpm-team-browser-"));
    shared = path.join(ROOT, "shared");
    fs.mkdirSync(shared);
    site = http.createServer((req, res) => {
      let body = "";
      req.on("data", (d) => (body += d));
      req.on("end", () => {
        if (req.url === "/report") {
          reports.push(JSON.parse(body));
          res.setHeader("content-type", "application/json");
          res.end(JSON.stringify({ token }));
        } else if (req.url === "/done") {
          done++;
          res.end();
        } else if (req.url === "/") {
          res.setHeader("content-type", "text/html");
          res.end(page());
        } else res.writeHead(404).end();
      });
    });
    await new Promise<void>((r) => site.listen(0, "127.0.0.1", r));
    url = `http://127.0.0.1:${(site.address() as AddressInfo).port}/`;
    const now = new Date().toISOString();
    for (const who of ["anna", "bob"]) {
      fs.mkdirSync(path.join(ROOT, who, "profiles"), { recursive: true });
      fs.mkdirSync(path.join(ROOT, `${who}-home`));
      fs.writeFileSync(path.join(ROOT, who, "settings.json"), JSON.stringify({ locale: "en", binaryPath: BIN }));
    }
    fs.writeFileSync(path.join(ROOT, "anna", "profiles", "shop.json"), JSON.stringify({ id: "shop", name: "Shop", fingerprint: "12345", startUrl: url, createdAt: now, updatedAt: now }));
    anna = await open("anna");
    bob = await open("bob");
    expect(await call(anna, "team.create", shared, "T", "Anna")).toEqual({ ok: true });
    const { code } = await call<{ code: string }>(anna, "team.invite");
    expect(await call(bob, "team.join", shared, code, "Bob")).toEqual({ ok: true });
    expect(await call(anna, "team.share", ["shop"])).toEqual({ ok: true });
    await sync(bob);
  }, T);
  afterAll(async () => {
    await anna?.app.close().catch(() => {});
    await bob?.app.close().catch(() => {});
    site?.close();
    if (ROOT) fs.rmSync(ROOT, { recursive: true, force: true, maxRetries: 20, retryDelay: 300 });
  }, T);

  it("Anna signs in and closes the window; Bob is signed in: cookie, localStorage and IndexedDB", async () => {
    const a = await visit(anna, "first");
    expect(a.had).toEqual({ cookie: "", ls: "", idb: "" });
    await closeWindow(anna, a.r.pid!);
    await sync(bob);
    const b = await visit(bob, "second");
    expect(b.had).toEqual({ cookie: "first", ls: "first", idb: "first" });
    expect((b.r.warnings ?? []).filter((w) => /team/i.test(w))).toEqual([]);
  }, T);

  it("while Bob has it open, Anna is told, and is not let in by accident", async () => {
    await sync(bob);
    await expect.poll(async () => (await sync(anna)).items.shop.openBy, { timeout: 20000 }).toEqual(["Bob"]);
    expect(await launch(anna)).toMatchObject({ ok: false, code: "TEAM_IN_USE" });
    expect(await call(anna, "running")).toEqual([]);
  }, T);

  it("and back: Anna goes on where Bob left off, stopped from the app this time", async () => {
    const before = have(bob);
    await call(bob, "stop", "shop");
    await expect.poll(() => have(bob), { timeout: 30000 }).not.toBe(before);
    await expect.poll(async () => (await sync(anna)).items.shop.openBy, { timeout: 30000 }).toBeUndefined();
    const a = await visit(anna);
    expect(a.had).toEqual({ cookie: "second", ls: "second", idb: "second" });
    await closeWindow(anna, a.r.pid!);
  }, T);

  it("both at once: nothing is lost, and the choice decides for everyone", async () => {
    await sync(bob);
    const a = await visit(anna, "annas");
    await expect.poll(async () => (await sync(bob)).items.shop.openBy, { timeout: 20000 }).toEqual(["Anna"]);
    const b = await visit(bob, "bobs", { teamAnyway: true });
    await closeWindow(anna, a.r.pid!);
    await closeWindow(bob, b.r.pid!);
    await expect.poll(async () => (await sync(anna)).conflicts[0]?.kind, { timeout: 30000 }).toBe("logins");
    expect(await launch(anna)).toMatchObject({ ok: false, code: "TEAM_LOGINS_CHOOSE" });
    const c = (await sync(anna)).conflicts[0];
    expect(c.diff[0].values.join()).toContain("127.0.0.1");
    expect(await call(anna, "team.resolve", "shop", c.versions.find((v) => v.by === "Bob")!.key)).toEqual({ ok: true });
    const again = await visit(anna);
    expect(again.had).toEqual({ cookie: "bobs", ls: "bobs", idb: "bobs" });
    await closeWindow(anna, again.r.pid!);
  }, T);

  const shot = async (s: Seat, name: string) => {
    if (!process.env.SHOTS) return;
    fs.mkdirSync(process.env.SHOTS, { recursive: true });
    await s.win.waitForTimeout(400);
    await s.win.screenshot({ path: path.join(process.env.SHOTS, `${name}.png`) });
  };
  const card = (s: Seat) => s.win.locator('[data-card="shop"]');
  const launchButton = (s: Seat) => card(s).getByRole("button", { name: /^Launch/ }).first();

  it("the same in the window: who has it open, launch anyway, choose the logins", async () => {
    await sync(bob);
    const b = await visit(bob, "bob-ui");
    await sync(anna);
    await card(anna).locator('[data-team-chip="open"]').waitFor({ timeout: 20000 });
    await launchButton(anna).click();
    const anyway = card(anna).getByRole("button", { name: "Launch anyway" });
    await anyway.waitFor({ timeout: 20000 });
    await shot(anna, "10-in-use");
    token = "anna-ui";
    const d = done;
    // Bob hears of it while Anna's browser is still starting, and the message does not stay: the chip does.
    const told = bob.win.getByText(/Anna has “Shop” open too/).first().waitFor({ timeout: 40000 }).then(() => shot(bob, "11-overlap"));
    await anyway.click();
    await told;
    await expect.poll(() => done, { timeout: 60000 }).toBeGreaterThan(d);
    await sync(anna);
    await sync(bob);
    await card(bob).locator('[data-team-chip="open"]').waitFor({ timeout: 20000 });
    await closeWindow(bob, b.r.pid!);
    const before = have(anna);
    await call(anna, "stop", "shop");
    await expect.poll(() => have(anna), { timeout: 30000 }).not.toBe(before);
    await sync(anna);
    await launchButton(anna).click();
    await card(anna).getByRole("status").getByRole("button", { name: "Choose a version…" }).click({ timeout: 20000 });
    const q = anna.win.locator("[data-team-conflict]");
    await q.waitFor();
    await shot(anna, "12-choose-logins");
    const col = await q.locator("thead th").evaluateAll((ths) => ths.findIndex((th) => /^Bob/.test(th.textContent || "")));
    await q.getByRole("button", { name: "Keep this one" }).nth(col).click();
    await q.waitFor({ state: "detached", timeout: 20000 });
    expect(await card(anna).getByRole("status").getByRole("button", { name: "Choose a version…" }).count()).toBe(0);
    const a = await visit(anna);
    expect(a.had.cookie).toBe("bob-ui");
    await closeWindow(anna, a.r.pid!);
  }, T);

  it("a new invite code, made and entered in the window", async () => {
    const settings = async (s: Seat) => {
      await s.win.locator('button[aria-label="Settings"], button:has-text("Settings")').first().click();
      await s.win.getByRole("dialog").getByRole("button", { name: "Team", exact: true }).click();
    };
    const old = (await call<{ code: string }>(anna, "team.invite")).code;
    await settings(anna);
    await anna.win.getByRole("button", { name: "New invite code…" }).click();
    await shot(anna, "13-new-code");
    await anna.win.getByRole("button", { name: "Make a new code" }).click();
    await expect.poll(async () => (await call<{ code: string }>(anna, "team.invite")).code, { timeout: 30000 }).not.toBe(old);
    const { code } = await call<{ code: string }>(anna, "team.invite");
    await anna.win.getByText(code.slice(0, 20)).or(anna.win.locator(`input[value^="${code.slice(0, 20)}"]`)).first().waitFor({ timeout: 20000 });
    await shot(anna, "14-code-made");
    expect(fs.readdirSync(shared).sort()).toEqual(["e2", "team-2.json"]);
    await sync(bob);
    await settings(bob);
    const form = bob.win.locator("[data-team-rejoin]");
    await form.waitFor({ timeout: 20000 });
    await form.getByRole("textbox").fill(old);
    await form.getByRole("button", { name: "Continue" }).click();
    await form.getByRole("alert").waitFor({ timeout: 20000 });
    await shot(bob, "15-rejoin");
    await form.getByRole("textbox").fill(code);
    await form.getByRole("button", { name: "Continue" }).click();
    await form.waitFor({ state: "detached", timeout: 30000 });
    expect(await sync(bob)).toMatchObject({ online: true, conflicts: [] });
    for (const s of [anna, bob]) await s.win.keyboard.press("Escape");
    const b = await visit(bob);
    expect(b.had.cookie).toBe("bob-ui");
    await closeWindow(bob, b.r.pid!);
  }, T);

  it("quitting the app with the browser open still passes the logins on", async () => {
    await sync(anna);
    await visit(anna, "at-quit");
    await new Promise((r) => setTimeout(r, 1500));
    await anna.app.evaluate(({ app }) => app.quit()).catch(() => {});
    await anna.app.waitForEvent("close", { timeout: 60000 }).catch(() => {});
    await sync(bob);
    const b = await visit(bob);
    expect(b.had).toEqual({ cookie: "at-quit", ls: "at-quit", idb: "at-quit" });
    await call(bob, "stop", "shop");
  }, T);
});

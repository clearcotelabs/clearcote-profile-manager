// Two REAL desktop apps in one team, over one folder on this disk: what electron/team/sync.ts does in memory in
// team.sync.test.ts, here through the windows people use. Throwaway --user-data-dirs; no browser is launched.
//
// Opt-in, after `npm run build`:
//
//   CLEARCOTE_APP_E2E=1 npx vitest run tests/team.app.e2e.test.ts
//
// SHOTS=<dir> keeps pictures of the Team settings, the list and the question about two versions.

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { ElectronApplication, Page } from "playwright-core";

const READY = process.env.CLEARCOTE_APP_E2E === "1";
const SHOTS = process.env.SHOTS || "";
const APP_DIR = path.resolve(__dirname, "..");
const T = 120000;

describe.skipIf(!READY)("a team of two desktop apps", () => {
  let ROOT = "";
  let shared = "";
  type Seat = { dir: string; app: ElectronApplication; win: Page };
  let anna: Seat;
  let bob: Seat;
  let code = "";

  const file = (s: { dir: string }, id: string) => path.join(s.dir, "profiles", `${id}.json`);
  const read = (s: Seat, id: string) => {
    try {
      return JSON.parse(fs.readFileSync(file(s, id), "utf8")) as Record<string, unknown>;
    } catch {
      return null;
    }
  };
  async function open(dir: string): Promise<Seat> {
    const { _electron } = await import("playwright-core");
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const electronPath = require("electron") as unknown as string;
    const env = { ...process.env } as Record<string, string>;
    delete env.ELECTRON_DEV;
    delete env.ELECTRON_RUN_AS_NODE;
    delete env.CLEARCOTE_LICENSE_KEY;
    const app = await _electron.launch({ executablePath: electronPath, args: [APP_DIR, `--user-data-dir=${dir}`], env });
    const win = await app.firstWindow();
    await win.waitForSelector('main[data-ready="1"]', { timeout: 60000 });
    return { dir, app, win };
  }
  const shot = async (s: Seat, name: string) => {
    if (!SHOTS) return;
    await s.win.waitForTimeout(400); // the dialog's own fade
    await s.win.screenshot({ path: path.join(SHOTS, `${name}.png`) });
  };
  async function teamSettings(s: Seat) {
    await s.win.locator('button[aria-label="Settings"], button:has-text("Settings")').first().click();
    await s.win.getByRole("dialog").getByRole("button", { name: "Team", exact: true }).click();
  }
  const menu = async (s: Seat, id: string, entry: RegExp) => {
    await s.win.locator(`[data-card="${id}"]`).getByRole("button", { name: /more|actions/i }).first().click();
    await s.win.getByRole("menuitem", { name: entry }).click();
  };
  const save = (s: Seat, id: string, over: Record<string, unknown>) =>
    s.win.evaluate(
      async ([i, o]) => {
        const api = (window as unknown as { clearcote: { profiles: { get(id: string): Promise<object>; save(p: object): Promise<object> } } }).clearcote;
        await api.profiles.save({ ...(await api.profiles.get(i as string)), ...(o as object) });
      },
      [id, over] as const,
    );

  beforeAll(async () => {
    ROOT = fs.mkdtempSync(path.join(os.tmpdir(), "ccpm-team-e2e-"));
    shared = path.join(ROOT, "Shared drive");
    fs.mkdirSync(shared);
    if (SHOTS) fs.mkdirSync(SHOTS, { recursive: true });
    const now = new Date().toISOString();
    for (const who of ["anna", "bob"]) {
      fs.mkdirSync(path.join(ROOT, who, "profiles"), { recursive: true });
      fs.writeFileSync(path.join(ROOT, who, "settings.json"), JSON.stringify({ locale: "en", view: "grid" }));
    }
    const mine = { id: "shop-us", name: "Shop US", fingerprint: "11111", proxy: "http://u:hunter2@proxy.example:8080", createdAt: now, updatedAt: now };
    fs.writeFileSync(file({ dir: path.join(ROOT, "anna") }, "shop-us"), JSON.stringify(mine));
    fs.writeFileSync(file({ dir: path.join(ROOT, "anna") }, "private"), JSON.stringify({ ...mine, id: "private", name: "Only mine", fingerprint: "2222" }));
    anna = await open(path.join(ROOT, "anna"));
    bob = await open(path.join(ROOT, "bob"));
  }, T);
  afterAll(async () => {
    await anna?.app.close().catch(() => {});
    await bob?.app.close().catch(() => {});
    if (ROOT) fs.rmSync(ROOT, { recursive: true, force: true, maxRetries: 5 });
  }, T);

  it("one makes the team, the other joins with the code", async () => {
    await teamSettings(anna);
    await shot(anna, "1-create");
    await anna.win.getByLabel("Shared folder").fill(shared);
    await anna.win.getByLabel("Team name").fill("Web shop");
    await anna.win.getByLabel(/^Your name/).fill("Anna");
    await anna.win.getByRole("button", { name: "Create team" }).click();
    await anna.win.getByRole("button", { name: "Show invite code" }).click();
    code = await anna.win.getByLabel("Invite code").inputValue();
    expect(code).toMatch(/^cct1\./);
    await teamSettings(bob);
    await bob.win.getByRole("button", { name: "Join with a code" }).click();
    await bob.win.getByLabel("Shared folder").fill(shared);
    await bob.win.getByLabel("Invite code").fill(code.slice(0, -2));
    await bob.win.getByLabel(/^Your name/).fill("Bob");
    await bob.win.getByRole("button", { name: "Join team" }).click();
    await bob.win.getByRole("alert").filter({ hasText: "not complete" }).waitFor();
    await bob.win.getByLabel("Invite code").fill(code);
    await bob.win.getByRole("button", { name: "Join team" }).click();
    await bob.win.locator("[data-team-members]").filter({ hasText: "Anna" }).waitFor();
    await anna.win.locator("[data-team-members]").filter({ hasText: "Bob" }).waitFor({ timeout: 20000 });
    await shot(anna, "2-team");
    for (const s of [anna, bob]) await s.win.keyboard.press("Escape");
    // The key is sealed by the system here, not in the file as it is.
    const st = JSON.parse(fs.readFileSync(path.join(anna.dir, "team.json"), "utf8"));
    if (process.platform === "win32") expect(st.keyPlain).toBeUndefined();
  }, T);

  it("a shared profile shows up in the other window, and only that one", async () => {
    await menu(anna, "shop-us", /Share with the team/);
    await shot(anna, "2b-share");
    await anna.win.getByRole("button", { name: "Share", exact: true }).click();
    await bob.win.locator('[data-card="shop-us"] [data-team-chip="shared"]').waitFor({ timeout: 20000 });
    expect(read(bob, "shop-us")).toMatchObject({ proxy: "http://u:hunter2@proxy.example:8080", fingerprint: "11111" });
    expect(read(bob, "private")).toBeNull();
    await shot(bob, "3-list");
    const everything = (fs.readdirSync(shared, { recursive: true }) as string[])
      .map((f) => path.join(shared, f))
      .filter((f) => fs.statSync(f).isFile())
      .map((f) => f + fs.readFileSync(f, "latin1"))
      .join("\n");
    for (const s of ["hunter2", "Shop US", "shop-us", "Anna"]) expect(everything).not.toContain(s);
  }, T);

  it("an edit travels and says who made it", async () => {
    await save(bob, "shop-us", { notes: "from bob" });
    await anna.win.getByText("Bob changed “Shop US”.").last().waitFor({ timeout: 20000 });
    expect(read(anna, "shop-us")?.notes).toBe("from bob");
  }, T);

  it("two edits at once: both are kept until someone chooses in the window", async () => {
    // Bob's computer is off the folder for a moment: the whole folder is away for him while Anna edits.
    await bob.app.close();
    const p = read(bob, "shop-us")!;
    fs.writeFileSync(file(bob, "shop-us"), JSON.stringify({ ...p, notes: "bob's idea", proxy: "http://u:other@b.example:1" }));
    await save(anna, "shop-us", { notes: "anna's idea" });
    await expect.poll(() => JSON.parse(fs.readFileSync(path.join(anna.dir, "team.json"), "utf8")).items["shop-us"].by, { timeout: 20000 }).toBe("Anna");
    bob = await open(bob.dir);
    await anna.win.locator('[data-card="shop-us"] [data-team-chip="conflict"]').click({ timeout: 30000 });
    const q = anna.win.locator("[data-team-conflict]");
    await q.waitFor();
    expect(await q.innerText()).toContain("bob's idea");
    expect(await q.innerText()).not.toContain("other@");
    await shot(anna, "4-conflict");
    const col = await q.locator("thead th").evaluateAll((ths) => ths.findIndex((th) => /^Bob/.test(th.textContent || "")));
    await q.getByRole("button", { name: "Keep this one" }).nth(col).click();
    await expect.poll(() => read(anna, "shop-us")?.notes, { timeout: 20000 }).toBe("bob's idea");
    await bob.win.locator('[data-card="shop-us"] [data-team-chip="shared"]').waitFor({ timeout: 30000 });
    expect(read(bob, "shop-us")?.notes).toBe("bob's idea");
  }, T);

  it("a teammate's change under an open editor is not overwritten without asking", async () => {
    await bob.win.locator(`[data-card="shop-us"]`).getByRole("button", { name: "Edit" }).first().click();
    const name = bob.win.locator('[data-field="name"] input');
    await name.fill("Shop EU");
    await save(anna, "shop-us", { notes: "changed meanwhile" });
    await expect.poll(() => read(bob, "shop-us")?.notes, { timeout: 20000 }).toBe("changed meanwhile");
    await bob.win.getByRole("button", { name: /^Save/ }).last().click();
    await bob.win.getByText("This profile changed while you were editing").waitFor();
    await bob.win.getByRole("button", { name: "Keep editing" }).click();
    expect(read(bob, "shop-us")).toMatchObject({ name: "Shop US", notes: "changed meanwhile" });
    await bob.win.keyboard.press("Escape");
    await bob.win.getByRole("button", { name: "Discard" }).click();
  }, T);

  it("Delete takes it off everyone's list, and Undo brings it back", async () => {
    await menu(anna, "shop-us", /^Delete/);
    await anna.win.getByText("It is shared: it goes off the team's list for everyone.").waitFor();
    await anna.win.getByRole("button", { name: "Delete", exact: true }).click();
    await expect.poll(() => read(bob, "shop-us"), { timeout: 20000 }).toBeNull();
    await anna.win.getByRole("button", { name: "Undo" }).click();
    await expect.poll(() => read(bob, "shop-us")?.name, { timeout: 20000 }).toBe("Shop US");
  }, T);

  it("with the folder gone nothing is deleted, and the window says so", async () => {
    fs.renameSync(path.join(shared, "team.json"), path.join(ROOT, "team.json"));
    await bob.win.locator("[data-team-offline]").waitFor({ timeout: 30000 });
    expect(read(bob, "shop-us")).toBeTruthy();
    fs.renameSync(path.join(ROOT, "team.json"), path.join(shared, "team.json"));
    await bob.win.locator("[data-team-offline]").waitFor({ state: "detached", timeout: 30000 });
  }, T);
});

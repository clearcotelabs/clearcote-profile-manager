"use client";

// Settings → Team: make or join a team in a folder the team already shares (electron/team/sync.ts). The two
// things people get wrong are said here and not in a manual: the invite code opens everything the team shares,
// and browser logins do not travel.

import { useEffect, useId, useState } from "react";
import { api, type TeamResult, type TeamStatus } from "@/lib/ipc";
import { t, tx } from "@/lib/i18n";
import { relativeTime } from "@/lib/profileList";
import { useConfirm } from "./Confirm";
import { copyText } from "./TotpCode";

const field =
  "w-full min-w-0 rounded-lg bg-ink/70 border border-line px-3 py-2 text-sm text-fog placeholder-fog/30 outline-none focus:border-accent/60 focus:ring-1 focus:ring-accent/40";
const btn =
  "shrink-0 rounded-lg border border-line-strong px-3 py-1.5 text-xs font-medium text-fog/80 hover:bg-elevate transition disabled:opacity-40 disabled:hover:bg-transparent";
const primary = "shrink-0 rounded-lg bg-sheen px-3.5 py-1.5 text-xs font-semibold text-[#07080a] hover:opacity-95 disabled:opacity-40";
const card = "divide-y divide-line rounded-xl border border-line bg-ink/30";
const label = "block text-[11px] font-medium uppercase tracking-wide text-fog/45";

/** What the main process can answer (electron/team/sync.ts TeamError), in the reader's language. */
const ERRORS: Record<string, string> = {
  NOT_JOINED: tx("This computer is not in a team."),
  ALREADY_JOINED: tx("This computer is already in a team. Leave it first."),
  FOLDER_MISSING: tx("The team folder is not there. Check that its drive or sync app is running."),
  FOLDER_UNUSABLE: tx("The folder could not be read or written. Check that it is shared with you for editing."),
  HAS_TEAM: tx("There is already a team in that folder. Join it with its invite code."),
  NO_TEAM: tx("No team was found in that folder. If it was just shared with you, wait until it has synced."),
  OTHER_TEAM: tx("That folder belongs to another team than this invite code."),
  BAD_CODE: tx("That invite code is not complete. Copy all of it."),
  BAD_KEY: tx("The invite code does not open this team."),
  NEWER: tx("This team was made by a newer version of the app. Update the app first."),
  KEY_LOST: tx("The team key could not be read on this computer. Leave the team and join again with the invite code."),
  REKEYED: tx("The team has a new invite code. Ask a teammate for it, and enter it in the Team settings."),
  NOT_SETTLED: tx("Some files of the team have not arrived yet. Wait until the folder has synced, then try again."),
  CHANGED_AGAIN: tx("It changed again in the meantime. Look at the versions once more."),
};
export const teamError = (r: { code?: string; error?: string }): string =>
  r.code && ERRORS[r.code] ? t(ERRORS[r.code]) : r.error || t("Something went wrong.");

/** Why one profile is not in step (TeamProblem). */
const PROBLEMS: Record<string, string> = {
  FP_MISSING: tx("its captured fingerprint file is missing on this computer"),
  FP_WAITING: tx("its captured fingerprint has not arrived yet"),
  ID_TAKEN: tx("another profile here has the same id, so the team's one is not shown"),
  FAILED: tx("it could not be saved; it is tried again at every check"),
};

export default function TeamSection({ status }: { status: TeamStatus | null }) {
  if (!status) return null;
  return status.joined ? <Joined s={status} /> : <Start />;
}

function Start() {
  const team = api.team!;
  const ids = { folder: useId(), name: useId(), me: useId(), code: useId() };
  const [mode, setMode] = useState<"create" | "join">("create");
  const [folder, setFolder] = useState("");
  const [name, setName] = useState("");
  const [me, setMe] = useState("");
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const ready = !!folder && !!me.trim() && (mode === "create" ? !!name.trim() : !!code.trim());

  async function go() {
    setBusy(true);
    setError(null);
    try {
      const r: TeamResult = mode === "create" ? await team.create(folder, name, me) : await team.join(folder, code, me);
      if (!r.ok) setError(teamError(r));
    } finally {
      setBusy(false);
    }
  }

  return (
    <form
      className="space-y-4"
      data-team-start
      onSubmit={(e) => {
        e.preventDefault();
        if (ready && !busy) void go();
      }}
    >
      <p className="max-w-[62ch] text-xs leading-relaxed text-fog/60">
        {t("Use a folder your team already shares: Dropbox, OneDrive, Google Drive, Syncthing or a network drive. The app encrypts what it puts there, so the storage provider and Clearcote cannot read it.")}
      </p>
      <div className="inline-flex overflow-hidden rounded-lg border border-line" role="group" aria-label={t("Team")}>
        {(["create", "join"] as const).map((m) => (
          <button
            key={m}
            type="button"
            aria-pressed={mode === m}
            className={"px-3 py-1.5 text-xs font-medium transition " + (mode === m ? "bg-elevate text-fog" : "text-fog/55 hover:text-fog")}
            onClick={() => {
              setMode(m);
              setError(null);
            }}
          >
            {m === "create" ? t("Create a team") : t("Join with a code")}
          </button>
        ))}
      </div>
      <div className={card}>
        <div className="space-y-1.5 px-4 py-3.5">
          <label htmlFor={ids.folder} className={label}>
            {t("Shared folder")}
          </label>
          <div className="flex gap-2">
            <input id={ids.folder} className={field + " font-mono text-xs"} value={folder} onChange={(e) => setFolder(e.target.value)} spellCheck={false} />
            <button type="button" className={btn} onClick={async () => setFolder((await team.pickFolder()) ?? folder)}>
              {t("Choose…")}
            </button>
          </div>
        </div>
        {mode === "create" ? (
          <div className="space-y-1.5 px-4 py-3.5">
            <label htmlFor={ids.name} className={label}>
              {t("Team name")}
            </label>
            <input id={ids.name} className={field} value={name} maxLength={60} onChange={(e) => setName(e.target.value)} />
          </div>
        ) : (
          <div className="space-y-1.5 px-4 py-3.5">
            <label htmlFor={ids.code} className={label}>
              {t("Invite code")}
            </label>
            <input
              id={ids.code}
              className={field + " font-mono text-xs"}
              value={code}
              onChange={(e) => setCode(e.target.value)}
              placeholder="cct1.…"
              spellCheck={false}
              autoComplete="off"
            />
          </div>
        )}
        <div className="space-y-1.5 px-4 py-3.5">
          <label htmlFor={ids.me} className={label}>
            {t("Your name, as teammates see it")}
          </label>
          <input id={ids.me} className={field} value={me} maxLength={60} onChange={(e) => setMe(e.target.value)} />
        </div>
      </div>
      {error && <Failed text={error} />}
      <button type="submit" className={primary} disabled={!ready || busy}>
        {busy ? t("Working…") : mode === "create" ? t("Create team") : t("Join team")}
      </button>
    </form>
  );
}

function Failed({ text }: { text: string }) {
  return (
    <p role="alert" className="rounded-lg border border-danger/30 bg-danger/5 px-3 py-2 text-xs text-danger">
      {text}
    </p>
  );
}

/** Someone made a new invite code: this computer needs it to go on. */
function NewCode() {
  const id = useId();
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  return (
    <form
      data-team-rejoin
      className="space-y-2 rounded-xl border border-warn/30 bg-warn/5 p-4"
      onSubmit={async (e) => {
        e.preventDefault();
        setBusy(true);
        setError(null);
        const r = await api.team!.rejoin(code).finally(() => setBusy(false));
        if (!r.ok) setError(teamError(r));
      }}
    >
      <label htmlFor={id} className="block text-xs leading-relaxed text-warn">
        {t("The team has a new invite code. Enter it to go on; what you changed meanwhile is kept and sent.")}
      </label>
      <div className="flex gap-2">
        <input id={id} className={field + " font-mono text-xs"} value={code} onChange={(e) => setCode(e.target.value)} placeholder="cct1.…" spellCheck={false} autoComplete="off" />
        <button type="submit" className={primary} disabled={busy || !code.trim()}>
          {busy ? t("Working…") : t("Continue")}
        </button>
      </div>
      {error && <Failed text={error} />}
    </form>
  );
}

function Joined({ s }: { s: Extract<TeamStatus, { joined: true }> }) {
  const team = api.team!;
  const confirm = useConfirm();
  const [code, setCode] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const shared = Object.keys(s.items).length;
  // The checks go on without a "changed" event, so ask for the time of the last one while this is open.
  const [last, setLast] = useState(s.lastSyncAt);
  useEffect(() => {
    const look = () => void team.status().then((x) => x.joined && setLast(x.lastSyncAt));
    look();
    const iv = setInterval(look, 10_000);
    return () => clearInterval(iv);
  }, [team]);

  async function renew() {
    const ok = await confirm({
      title: t("Make a new invite code?"),
      body: t("For when someone leaves the team. First stop sharing the folder with them. The old code stops working, and everyone else enters the new one once. Also change the proxy logins and passwords that person has seen: a new code cannot take those back."),
      confirmLabel: t("Make a new code"),
    });
    if (!ok) return;
    setBusy(true);
    setError(null);
    try {
      const r = await team.renew();
      if (!r.ok) return setError(teamError(r));
      const c = await team.invite();
      setCode(c.ok && c.code ? c.code : null);
    } finally {
      setBusy(false);
    }
  }

  async function leave() {
    const ok = await confirm({
      title: t("Leave “{name}”?", { name: s.name }),
      body: t("Every shared profile stays on this computer as a personal one. The team keeps its own copies. To come back you need the invite code."),
      confirmLabel: t("Leave team"),
      tone: "danger",
    });
    if (!ok) return;
    const r = await team.leave();
    if (!r.ok) setError(teamError(r));
  }

  return (
    <div className="space-y-4" data-team-joined>
      {s.error === "REKEYED" ? (
        <NewCode />
      ) : (
        s.error && (
          <p role="alert" className="rounded-lg border border-warn/30 bg-warn/5 px-3 py-2 text-xs text-warn">
            {teamError({ code: s.error })}
          </p>
        )
      )}
      <div className={card}>
        <div className="flex flex-wrap items-center gap-3 px-4 py-3.5">
          <div className="min-w-0 flex-1">
            <div className="truncate text-[13px] font-medium text-fog">{s.name}</div>
            <div className="mt-0.5 text-xs text-fog/45">
              {shared === 1 ? t("1 shared profile") : t("{n} shared profiles", { n: shared })}
              {last ? ` · ${t("checked {when}", { when: relativeTime(last) ?? "" })}` : ""}
            </div>
          </div>
          <button
            className={btn}
            disabled={busy}
            onClick={async () => {
              setBusy(true);
              const x = await team.sync().finally(() => setBusy(false));
              if (x.joined) setLast(x.lastSyncAt);
            }}
          >
            {busy ? t("Checking…") : t("Check now")}
          </button>
        </div>
        <div className="flex flex-wrap items-center gap-3 px-4 py-3.5">
          <div className="min-w-0 flex-1">
            <div className={label}>{t("Shared folder")}</div>
            <div className="mt-1 break-all font-mono text-[11px] text-fog/60">{s.folder}</div>
          </div>
          <button className={btn} onClick={() => void team.openFolder()}>
            {t("Open folder")}
          </button>
        </div>
        <div className="px-4 py-3.5">
          <div className={label}>{t("Members")}</div>
          <ul className="mt-1.5 flex flex-wrap gap-1.5" data-team-members>
            {s.members.map((m) => (
              <li key={m.id} className="rounded-md bg-elevate px-2 py-0.5 text-xs text-fog/80">
                {m.me ? t("{name} (you)", { name: m.name }) : m.name}
              </li>
            ))}
          </ul>
        </div>
        <div className="px-4 py-3.5">
          <div className="text-[13px] font-medium text-fog">{t("Invite a teammate")}</div>
          <p className="mt-0.5 max-w-[62ch] text-xs leading-relaxed text-fog/45">
            {t("Share the folder with them, then send this code. They paste it under Join with a code.")}
          </p>
          {code === null ? (
            <button
              className={btn + " mt-3"}
              onClick={async () => {
                const r = await team.invite();
                if (r.ok && r.code) setCode(r.code);
                else setError(teamError(r));
              }}
            >
              {t("Show invite code")}
            </button>
          ) : (
            <>
              <div className="mt-3 flex gap-2">
                <input aria-label={t("Invite code")} readOnly value={code} onFocus={(e) => e.currentTarget.select()} className={field + " font-mono text-[11px]"} />
                <button
                  className={btn}
                  onClick={async () => {
                    setCopied(await copyText(code));
                    setTimeout(() => setCopied(false), 2000);
                  }}
                >
                  {copied ? t("Copied") : t("Copy")}
                </button>
              </div>
              <p className="mt-2 rounded-lg border border-warn/30 bg-warn/5 px-3 py-2 text-xs text-warn">
                {t("Anyone with this code and the folder can read every shared profile, with its logins, proxy and 2FA secret. Send it privately.")}
              </p>
            </>
          )}
        </div>
      </div>
      {s.problems.length > 0 && (
        <ul className="space-y-1 rounded-lg border border-warn/30 bg-warn/5 px-3 py-2 text-xs text-warn" data-team-problems>
          {s.problems.map((p) => (
            <li key={p.id + p.code} title={p.detail}>
              “{p.name}”: {t(PROBLEMS[p.code])}
            </li>
          ))}
        </ul>
      )}
      <p className="max-w-[62ch] text-xs leading-relaxed text-fog/45">
        {t("Shared: a profile's settings, with its proxy login, 2FA secret and task values, and its logins unless you leave them out. Not shared: history, extensions' data and the cache.")}
      </p>
      {s.keyPlain && (
        <p className="max-w-[62ch] text-xs leading-relaxed text-warn">
          {t("This computer has no system key store, so the team key is kept in a file only your account can read.")}
        </p>
      )}
      {s.unreadable > 0 && (
        <p className="max-w-[62ch] text-xs leading-relaxed text-warn">
          {t("Files in the folder that could not be opened yet: {n}. They are tried again at every check.", { n: s.unreadable })}
        </p>
      )}
      {error && <Failed text={error} />}
      <div className="flex flex-wrap gap-2">
        <button className={btn} disabled={busy || !s.online} onClick={() => void renew()}>
          {t("New invite code…")}
        </button>
        <button className={btn + " text-danger"} onClick={() => void leave()}>
          {t("Leave team…")}
        </button>
      </div>
    </div>
  );
}

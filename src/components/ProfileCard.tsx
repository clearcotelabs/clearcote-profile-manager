"use client";

// One profile in the list.
//
// What a card has to answer at a glance, for someone who launches a dozen of these a day: which one
// is this (two cards both named "test" used to differ only by seed), what will it launch (latest,
// or a pin — the thing that broke free launches), where does its traffic go, and did its last launch
// go wrong. A launch error stays ON THE CARD until dismissed, with the one action that fixes it;
// it used to be a 3.5-second toast of raw JSON at the bottom of the window.

import type { CloudSession, DownloadProgress } from "@/lib/ipc";
import { formatBytes, formatDuration, formatEur } from "../../electron/cloudtext";
import type { Profile } from "@/types/profile";
import { actionLabel, type LaunchNotice, type NoticeAction } from "@/lib/launchError";
import { displayName, geoLabel, pinRefusedOnFree, proxySummary, relativeTime, versionInfo } from "@/lib/profileList";
import TotpCode from "./TotpCode";
import Menu, { type MenuItem } from "./Menu";
import { LogoMark } from "./LogoMark";
import { browserKind } from "@/lib/browserKind";
import { t } from "@/lib/i18n";

export interface CardProps {
  profile: Profile;
  running: boolean;
  launching: boolean;
  /** This profile's download, while its first launch fetches a build. */
  download: DownloadProgress | null;
  notice?: LaunchNotice;
  /** What "latest" resolves to and the plan, when known — for the pin warning. */
  current?: { version?: string; major?: number; plan?: string };
  onLaunch: () => void;
  onStop: () => void;
  /** This profile's browser on Clearcote's servers, while it runs there. */
  cloud?: CloudSession;
  /** A cloud start is on its way (before the session exists). */
  cloudStarting: boolean;
  onCloudStart: () => void;
  onCloudStop: () => void;
  /** Bring its viewer window forward. */
  onCloudOpen: () => void;
  onEdit: (field?: string) => void;
  onDuplicate: () => void;
  /** Save this profile's settings as a template for new profiles. */
  onSaveTemplate: () => void;
  onDelete: () => void;
  onExport: () => void;
  /** On the team's list: who changed it last, and whether two versions wait for a choice. */
  team?: { by?: string; at?: string; pending: boolean; conflict: boolean; logins?: boolean; openBy?: string[]; used?: { by: string; at: string } };
  /** In a team. Absent otherwise, and then there is nothing to offer. */
  onShare?: () => void;
  onUnshare?: () => void;
  onResolve?: () => void;
  /** Share its logins with the team, or keep them on each computer. */
  onTeamLogins?: () => void;
  /** Add cookies from a file; they go in at the next launch. */
  onImportCookies: () => void;
  onOpenData: () => void;
  onDismissNotice: () => void;
  onNoticeAction: (a: NoticeAction) => void;
  onCopy: (text: string) => void;
  /** Arrow-key movement between cards is the page's job (it knows the grid). */
  onArrow: (key: string) => void;
  /** Multi-select. */
  selected: boolean;
  /** Any card is selected — checkboxes stay visible while picking. */
  selecting: boolean;
  onToggleSelect: (opts: { range: boolean }) => void;
  /** Click a tag to show only profiles with it. */
  onFilterTag: (tag: string) => void;
  onCheckGeo: () => void;
  onClearCache: () => void;
  /** Open the side panel with this profile's details. */
  onDetails?: () => void;
  /** Copy the profile's current 2FA code (only offered when it has a 2FA secret). */
  onCopyTotp?: () => void;
}

/** The ⋯ menu, shared by the card, the table row and the details panel so none of them drifts. */
export function profileMenuItems(props: CardProps): (MenuItem | "separator")[] {
  const { profile: p, running, launching, cloud, cloudStarting } = props;
  const inCloud = !!cloud;
  const busy = running || inCloud || cloudStarting;
  return [
    ...(inCloud
      ? [
          { label: t("Open cloud window"), onSelect: props.onCloudOpen },
          { label: t("Stop in the cloud"), onSelect: props.onCloudStop },
          { label: t("Edit"), onSelect: () => props.onEdit() },
          "separator" as const,
        ]
      : !running && !launching && !cloudStarting && browserKind(p) === "chrome"
        ? [{ label: t("Run in the cloud"), onSelect: props.onCloudStart }, "separator" as const]
        : []),
    { label: t("Duplicate"), onSelect: props.onDuplicate },
    { label: t("Save as template…"), onSelect: props.onSaveTemplate },
    ...(props.team?.conflict && props.onResolve
      ? [{ label: t("Choose a version…"), onSelect: props.onResolve }]
      : props.team && props.onUnshare
        ? [
            ...(props.onTeamLogins ? [{ label: props.team.logins ? t("Keep logins on each computer") : t("Share its logins too"), onSelect: props.onTeamLogins }] : []),
            { label: t("Make personal…"), onSelect: props.onUnshare },
          ]
        : !props.team && props.onShare
          ? [{ label: t("Share with the team…"), onSelect: props.onShare }]
          : []),
    { label: t("Export…"), onSelect: props.onExport },
    { label: t("Import cookies…"), onSelect: props.onImportCookies },
    { label: t("Open data folder"), onSelect: props.onOpenData },
    ...(p.proxy ? [{ label: t("Check proxy location"), onSelect: props.onCheckGeo }] : []),
    ...(p.totp && props.onCopyTotp ? [{ label: t("Copy 2FA code"), onSelect: props.onCopyTotp }] : []),
    {
      label: t("Clear cache (keeps logins)…"),
      onSelect: props.onClearCache,
      disabled: running,
      hint: running ? t("Stop it first — the browser has its cache open.") : undefined,
    },
    ...(props.onDetails ? [{ label: t("Details"), onSelect: props.onDetails }] : []),
    "separator",
    {
      label: t("Delete…"),
      onSelect: props.onDelete,
      danger: true,
      disabled: busy,
      hint: running ? t("Stop it first — its browser has the data open.") : busy ? t("Stop its cloud browser first.") : undefined,
      shortcut: "Del",
    },
  ];
}

type Tone = "plain" | "accent" | "iris" | "warn" | "fox";

const TONES: Record<Tone, string> = {
  plain: "bg-elevate text-fog/55",
  accent: "bg-accent/10 text-accent",
  iris: "bg-iris/10 text-iris",
  warn: "bg-warn/10 text-warn",
  fox: "bg-fox/15 font-semibold text-fox",
};

/** The purple logo on everything that opens in the Firefox-based browser. */
export function FirefoxMark({ className = "h-6 w-6" }: { className?: string }) {
  return (
    <span title={t("Opens in the Firefox-based browser")} className="shrink-0" data-firefox-mark>
      <LogoMark firefox className={className} />
    </span>
  );
}

function Chip({ children, tone = "plain", title }: { children: React.ReactNode; tone?: Tone; title?: string }) {
  return (
    <span title={title} className={`max-w-full truncate rounded-md px-1.5 py-0.5 text-[10px] ${TONES[tone]}`}>
      {children}
    </span>
  );
}

/** "team", with who changed it last; a button when two versions wait for a choice. */
export function TeamChip({ team, onResolve }: { team: NonNullable<CardProps["team"]>; onResolve?: () => void }) {
  if (team.conflict) {
    return (
      <button
        type="button"
        data-team-chip="conflict"
        className={`rounded-md px-1.5 py-0.5 text-[10px] font-medium hover:ring-1 hover:ring-warn/50 ${TONES.warn}`}
        onClick={(e) => {
          e.stopPropagation();
          onResolve?.();
        }}
        title={t("Two versions of it are waiting for a choice.")}
      >
        {t("Choose a version…")}
      </button>
    );
  }
  if (team.openBy?.length) {
    return (
      <span data-team-chip="open" className="inline-flex max-w-full">
        <Chip tone="warn" title={t("Open on a teammate's computer right now.")}>
          {t("{name} has it open", { name: team.openBy.join(", ") })}
        </Chip>
      </span>
    );
  }
  const when = relativeTime(team.at);
  return (
    <span data-team-chip="shared" className="inline-flex max-w-full">
      <Chip
        tone="iris"
        title={
          team.pending
            ? t("Not sent to the team folder yet.")
            : team.by && when
              ? t("Shared with the team. Last changed by {name}, {when}.", { name: team.by, when })
              : t("Shared with the team")
        }
      >
        {team.pending ? t("team · waiting") : t("team")}
      </Chip>
    </span>
  );
}

const btnGhost =
  "rounded-lg border border-line px-3 py-1.5 text-xs font-medium text-fog/80 hover:bg-elevate transition";

/** A small cloud, for the button and the badge. */
function CloudGlyph({ className = "h-3.5 w-3.5" }: { className?: string }) {
  return (
    <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.7" aria-hidden className={className}>
      <path d="M6 15.5h8.25a3.25 3.25 0 0 0 .52-6.46A4.75 4.75 0 0 0 5.6 8.3 3.6 3.6 0 0 0 6 15.5Z" strokeLinejoin="round" />
    </svg>
  );
}

export default function ProfileCard(props: CardProps) {
  const { profile: p, running, launching, download, notice, current, cloud, cloudStarting } = props;
  const fox = browserKind(p) === "firefox";
  const inCloud = !!cloud;
  /** Busy anywhere: on this PC or in the cloud. Deleting waits for both. */
  const busy = running || inCloud || cloudStarting;
  const name = displayName(p);
  const launched = relativeTime(p.lastLaunchedAt);
  const version = versionInfo(p.browserVersion);
  const pinWarn = !fox && current?.plan === "free" && pinRefusedOnFree(p.browserVersion, current);
  const proxy = proxySummary(p.proxy);
  const geo = geoLabel(p);
  const note = p.notes?.trim().split(/\r?\n/)[0];

  function onKeyDown(e: React.KeyboardEvent<HTMLElement>) {
    if (e.target !== e.currentTarget || e.ctrlKey || e.metaKey || e.altKey) return;
    if (e.key === "Enter") {
      e.preventDefault();
      if (inCloud) props.onCloudOpen();
      else if (!running && !launching && !cloudStarting) props.onLaunch();
    } else if (e.key === "e" || e.key === "E") {
      e.preventDefault();
      props.onEdit();
    } else if (e.key === "Delete") {
      e.preventDefault();
      if (!busy) props.onDelete();
    } else if (e.key.startsWith("Arrow")) {
      e.preventDefault();
      props.onArrow(e.key);
    } else if (e.key === " ") {
      e.preventDefault();
      props.onToggleSelect({ range: e.shiftKey });
    }
  }

  return (
    <article
      data-card={p.id}
      tabIndex={0}
      aria-label={(() => {
        const base = running
          ? t("{name} (running)", { name })
          : inCloud
            ? t("{name} (running in the cloud)", { name })
            : name;
        return props.selected ? t("{label} (selected)", { label: base }) : base;
      })()}
      onKeyDown={onKeyDown}
      className={
        // focus-within:z-20 — an open ⋯ menu holds focus, and without raising its card the NEXT card
        // (positioned, later in the DOM) painted over the menu's lower items.
        "group relative flex flex-col rounded-xl border bg-surface/80 p-4 shadow-card outline-none transition duration-200 focus-within:z-20 " +
        "focus-visible:border-accent/60 focus-visible:ring-2 focus-visible:ring-accent/40 " +
        (props.selected
          ? "border-accent/70 bg-accent/5"
          : running || inCloud
            ? "border-accent/40"
            : fox
              ? "border-fox/30 hover:-translate-y-0.5 hover:border-fox/60 hover:shadow-[0_10px_30px_-14px_rgba(139,61,255,0.5)]"
              : "border-line hover:-translate-y-0.5 hover:border-accent/40 hover:shadow-[0_10px_30px_-14px_rgba(56,224,214,0.35)]")
      }
    >
      <div className="flex items-start justify-between gap-2">
        <input
          type="checkbox"
          aria-label={t("Select {name}", { name })}
          checked={props.selected}
          onChange={() => {}}
          onClick={(e) => props.onToggleSelect({ range: e.shiftKey })}
          className={
            "mt-1 h-4 w-4 shrink-0 accent-brand transition-opacity " +
            (props.selecting || props.selected ? "opacity-100" : "opacity-0 focus:opacity-100 group-hover:opacity-100")
          }
        />
        {fox && <FirefoxMark className="mt-0.5 h-6 w-6 transition-transform duration-300 group-hover:rotate-[-8deg] group-hover:scale-110" />}
        <div className="min-w-0 flex-1">
          <div className="truncate font-medium" title={name}>
            {name}
          </div>
          <div className="mt-0.5 flex min-w-0 items-center gap-1.5 text-[11px] text-fog/40">
            <span
              className="shrink-0"
              title={p.lastLaunchedAt ? t("Last launched {when}", { when: new Date(p.lastLaunchedAt).toLocaleString() }) : undefined}
            >
              {launched ? t("Launched {when}", { when: launched }) : t("Never launched")}
            </span>
            <span aria-hidden className="text-fog/20">
              ·
            </span>
            <span className="truncate font-mono" title={t("Fingerprint seed {seed}", { seed: p.fingerprint })}>
              {p.fingerprint}
            </span>
          </div>
        </div>
        {running && (
          <span className="inline-flex shrink-0 items-center gap-1 rounded-full border border-accent/30 bg-accent/10 px-2 py-0.5 text-[10px] text-accent">
            <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-accent" /> {t("running")}
          </span>
        )}
        {inCloud && (
          <span
            data-cloud-badge
            className="inline-flex shrink-0 items-center gap-1 rounded-full border border-iris/30 bg-iris/10 px-2 py-0.5 text-[10px] text-iris"
            title={t("Running on Clearcote's servers")}
          >
            <CloudGlyph className="h-3 w-3" /> {cloud!.status === "running" ? t("cloud") : cloud!.status}
          </span>
        )}
      </div>

      <div className="mt-3 flex flex-wrap gap-1.5">
        {props.team && <TeamChip team={props.team} onResolve={props.onResolve} />}
        {fox ? (
          <Chip tone="fox">Firefox</Chip>
        ) : (
        <Chip
          tone={pinWarn ? "warn" : version.kind === "latest" ? "plain" : "iris"}
          title={
            pinWarn
              ? t("The free plan only runs the latest build, so this pin will be refused. Change it to Latest, or use a Pro key.")
              : version.kind === "latest"
                ? t("Launches the newest build for your licence.")
                : t("Launches this build rather than the latest.")
          }
        >
          {pinWarn ? "▲ " : ""}
          {t(version.label)}
        </Chip>
        )}
        {geo ? (
          <Chip tone="accent" title={t(geo.title)}>
            {geo.text}
          </Chip>
        ) : (
          proxy && <Chip title={t("Proxy (credentials hidden). Check proxy location in the ⋯ menu shows where it exits.")}>{proxy}</Chip>
        )}
        {p.platform && <Chip>{p.platform}</Chip>}
        {p.timezone && <Chip>{p.timezone}</Chip>}
        {p.geoip && !fox && (
          <Chip tone="accent" title={t("Timezone, language and location follow the proxy's exit region")}>
            geoip
          </Chip>
        )}
        {p.fingerprintProfile && (
          <Chip tone="accent" title={p.fingerprintProfileMeta?.label || t("Captured fingerprint")}>
            {t("captured fp")}
          </Chip>
        )}
        {p.fingerprintNoise === false && <Chip>{t("noise off")}</Chip>}
        {p.disableGpuFingerprint && <Chip>{t("real gpu")}</Chip>}
        {p.canvasBridgeUrl && <Chip tone="accent">{t("bridge")}</Chip>}
        {(p.tags || []).map((tag) => (
          <button
            key={tag}
            type="button"
            onClick={() => props.onFilterTag(tag)}
            title={t("Show only profiles tagged #{tag}", { tag })}
            className={`max-w-full truncate rounded-md px-1.5 py-0.5 text-[10px] hover:ring-1 hover:ring-accent/50 ${TONES.plain}`}
          >
            #{tag}
          </button>
        ))}
      </div>

      {p.totp && (
        <div className="mt-2 flex items-center gap-2 text-[11px] text-fog/45" data-card-totp>
          <span>{t("2FA")}</span>
          <TotpCode secret={p.totp} compact label={t("2FA code for {name}", { name: displayName(p) })} />
        </div>
      )}

      {note && (
        <p className="mt-2 truncate text-[11px] text-fog/45" title={p.notes}>
          {note}
        </p>
      )}

      {inCloud && (
        <p data-cloud-usage className="mt-3 truncate text-[11px] text-fog/55" title={t("Cloud session {sid}", { sid: cloud!.sid })}>
          <span className="text-iris">●</span> {cloud!.exit ?? t("cloud")} · {formatBytes(cloud!.bytes)} · {formatEur(cloud!.costEur)}
          {cloud!.seconds ? ` · ${formatDuration(cloud!.seconds)}` : ""}
        </p>
      )}

      <div className="mt-auto flex items-center gap-1.5 pt-4">
        {inCloud ? (
          <>
            <button
              className="flex-1 rounded-lg bg-brand px-3 py-1.5 text-xs font-semibold text-brand-ink hover:opacity-95 disabled:opacity-50"
              onClick={props.onCloudOpen}
              disabled={cloud!.status !== "running"}
            >
              {t("Open window")}
            </button>
            <button
              className="rounded-lg border border-line-strong px-3 py-1.5 text-xs font-semibold text-fog hover:bg-elevate disabled:opacity-50"
              onClick={props.onCloudStop}
              disabled={cloud!.status === "stopping"}
            >
              {cloud!.status === "stopping" ? t("Stopping…") : t("Stop")}
            </button>
          </>
        ) : cloudStarting ? (
          <div className="min-w-0 flex-1" role="status" aria-live="polite">
            <div className="rounded-lg bg-elevate px-3 py-1.5 text-center text-xs font-semibold text-fog/70">
              <span className="mr-1.5 inline-block h-1.5 w-1.5 animate-pulse rounded-full bg-iris align-middle" />
              {t("Starting in the cloud…")}
            </div>
          </div>
        ) : running ? (
          <button
            className="flex-1 rounded-lg border border-line-strong px-3 py-1.5 text-xs font-semibold text-fog hover:bg-elevate"
            onClick={props.onStop}
          >
            {t("Stop")}
          </button>
        ) : launching ? (
          <div className="min-w-0 flex-1" role="status" aria-live="polite">
            {download ? (
              <>
                <div className="flex items-center justify-between gap-2 text-[11px] font-medium text-fog/70">
                  <span className="truncate">{fox ? t("Downloading Firefox…") : t("Downloading build {n}…", { n: download.version.split(".")[0] })}</span>
                  <span className="shrink-0 tabular-nums">
                    {download.pct}% · {download.seenMB}/{download.totalMB} MB
                  </span>
                </div>
                <div className="mt-1 h-1.5 w-full overflow-hidden rounded-full bg-line">
                  <div
                    className="h-full rounded-full bg-brand transition-[width] duration-200"
                    style={{ width: `${download.pct}%` }}
                  />
                </div>
              </>
            ) : (
              <div className="rounded-lg bg-elevate px-3 py-1.5 text-center text-xs font-semibold text-fog/70">
                <span className="mr-1.5 inline-block h-1.5 w-1.5 animate-pulse rounded-full bg-accent align-middle" />
                {t("Launching…")}
              </div>
            )}
          </div>
        ) : (
          <>
            <button
              className={`flex-1 rounded-lg px-3 py-1.5 text-xs font-semibold hover:opacity-95 ${fox ? "bg-[#7c2df0] text-white" : "bg-brand text-brand-ink"}`}
              onClick={props.onLaunch}
            >
              {t("Launch")}
            </button>
            {!fox && <button
              className={`${btnGhost} inline-flex items-center gap-1.5`}
              onClick={props.onCloudStart}
              title={t("Run this profile on Clearcote's servers instead of this PC. Billed per GB of traffic.")}
              aria-label={t("Run {name} in the cloud", { name })}
            >
              <CloudGlyph /> {t("Cloud")}
            </button>}
          </>
        )}
        {!inCloud && (
          <button className={btnGhost} onClick={() => props.onEdit()}>
            {t("Edit")}
          </button>
        )}
        <Menu label={t("More actions for {name}", { name })} items={profileMenuItems(props)} />
      </div>

      {notice && (
        <div
          role={notice.tone === "error" ? "alert" : "status"}
          className={
            "mt-3 rounded-lg border px-3 py-2 text-xs " +
            (notice.tone === "error" ? "border-danger/30 bg-danger/5" : "border-warn/30 bg-warn/5")
          }
        >
          <div className="flex items-start gap-2">
            <span aria-hidden className={"mt-px " + (notice.tone === "error" ? "text-danger" : "text-warn")}>
              {notice.tone === "error" ? "●" : "▲"}
            </span>
            <div className="min-w-0 flex-1">
              <p className={"font-medium " + (notice.tone === "error" ? "text-danger" : "text-warn")}>{t(notice.title)}</p>
              {notice.lines.map((l, i) => (
                <p key={i} className="mt-1 break-words leading-relaxed text-fog/60">
                  {t(l)}
                </p>
              ))}
              {(notice.action || notice.raw) && (
                <div className="mt-2 flex flex-wrap gap-1.5">
                  {notice.action && (
                    <button
                      className="rounded-md border border-line-strong bg-surface px-2 py-1 text-[11px] font-medium text-fog/85 hover:bg-elevate"
                      onClick={() => props.onNoticeAction(notice.action!)}
                    >
                      {t(actionLabel(notice.action))}
                    </button>
                  )}
                  {notice.raw && (
                    <button
                      className="rounded-md px-2 py-1 text-[11px] text-fog/45 hover:bg-elevate hover:text-fog/80"
                      onClick={() => props.onCopy(notice.raw!)}
                    >
                      {t("Copy details")}
                    </button>
                  )}
                </div>
              )}
            </div>
            <button
              className="-mr-1 shrink-0 rounded px-1 text-fog/35 hover:text-fog"
              onClick={props.onDismissNotice}
              aria-label={t("Dismiss")}
            >
              ✕
            </button>
          </div>
        </div>
      )}
    </article>
  );
}

"use client";

// Two people changed a shared profile without seeing each other's change (electron/team/sync.ts). Nothing was
// overwritten; this asks which version goes on. Secrets are only said to differ, never shown.

import { useId, useState } from "react";
import Dialog, { DialogFooter, DialogHeader } from "./Dialog";
import { api, type TeamConflict } from "@/lib/ipc";
import { fieldByKey } from "@/lib/fields";
import { t } from "@/lib/i18n";
import { teamError } from "./TeamSection";

type Version = TeamConflict["versions"][number];

export default function TeamConflictDialog({ conflict, onDone, onClose }: { conflict: TeamConflict; onDone: (by: string) => void; onClose: () => void }) {
  const titleId = useId();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const who = (v: Version) => (v.key === "here" ? t("This computer") : v.mine ? t("{name} (you)", { name: v.by }) : v.by);
  const label = (key: string) => {
    if (key === "logins.sites") return t("Sites");
    if (key === "logins.cookies") return t("Cookies");
    if (key === "teamLogins") return t("Shares its logins");
    const l = fieldByKey(key)?.label;
    return l ? t(l) : key;
  };

  async function keep(v: Version) {
    setBusy(true);
    setError(null);
    const r = await api.team!.resolve(conflict.id, v.key).finally(() => setBusy(false));
    if (r.ok) onDone(who(v));
    else setError(teamError(r));
  }

  return (
    <Dialog onClose={onClose} labelledBy={titleId} variant="fit" layer="top" className="max-w-2xl">
      <DialogHeader id={titleId} title={conflict.kind === "logins" ? t("Which logins for “{name}”?", { name: conflict.name }) : t("Which version of “{name}”?", { name: conflict.name })} onClose={onClose} />
      <div className="overflow-y-auto px-5 py-4" data-team-conflict={conflict.id}>
        <p className="max-w-[62ch] text-sm leading-relaxed text-fog/60">
          {conflict.kind === "logins"
            ? t("It was open in two places at the same time, and each left its own logins. Choose the ones everyone goes on with.")
            : conflict.kind === "here"
            ? t("This computer already had this profile, and it differs from the team's. Choose which one to go on with.")
            : t("It was changed in two places at the same time. Choose the version everyone goes on with; the other one is replaced.")}
        </p>
        <div className="mt-4 overflow-x-auto rounded-xl border border-line">
          <table className="w-full text-left text-xs">
            <thead>
              <tr className="border-b border-line">
                <td className="px-3 py-2" />
                {conflict.versions.map((v) => (
                  <th key={v.key} scope="col" className="px-3 py-2 align-top font-medium text-fog">
                    <div>{who(v)}</div>
                    <div className="font-normal text-fog/40">{v.at ? new Date(v.at).toLocaleString() : ""}</div>
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {conflict.diff.map((d) => (
                <tr key={d.field} className="border-b border-line">
                  <th scope="row" className="whitespace-nowrap px-3 py-2 align-top font-normal text-fog/45">
                    {label(d.field)}
                  </th>
                  {d.values.map((x, i) => (
                    <td key={i} className="max-w-[18rem] break-words px-3 py-2 align-top text-fog/80">
                      {x === null ? <span className="text-fog/45">{t("different (secret)")}</span> : x || <span className="text-fog/30">{t("not set")}</span>}
                    </td>
                  ))}
                </tr>
              ))}
              <tr>
                <td className="px-3 py-2.5" />
                {conflict.versions.map((v) => (
                  <td key={v.key} className="px-3 py-2.5">
                    <button
                      className="rounded-lg border border-line-strong px-3 py-1.5 text-xs font-semibold text-fog hover:bg-elevate disabled:opacity-40"
                      disabled={busy}
                      onClick={() => void keep(v)}
                    >
                      {t("Keep this one")}
                    </button>
                  </td>
                ))}
              </tr>
            </tbody>
          </table>
        </div>
        {error && (
          <p role="alert" className="mt-3 rounded-lg border border-danger/30 bg-danger/5 px-3 py-2 text-xs text-danger">
            {error}
          </p>
        )}
      </div>
      <DialogFooter className="justify-end">
        <button className="rounded-lg border border-line-strong px-3.5 py-1.5 text-sm text-fog/80 hover:bg-elevate" onClick={onClose}>
          {t("Decide later")}
        </button>
      </DialogFooter>
    </Dialog>
  );
}

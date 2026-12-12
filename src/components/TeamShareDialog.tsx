"use client";

// "Share with the team": says what goes along, and lets the person leave the logins out.

import { useId, useState } from "react";
import Dialog, { DialogFooter } from "./Dialog";
import { t } from "@/lib/i18n";

export default function TeamShareDialog({ title, onShare, onClose }: { title: string; onShare: (logins: boolean) => void; onClose: () => void }) {
  const titleId = useId();
  const hintId = useId();
  const [logins, setLogins] = useState(true);
  return (
    <Dialog onClose={onClose} labelledBy={titleId} variant="fit" layer="top" className="max-w-md">
      <div className="px-5 pb-4 pt-5" data-team-share>
        <h2 id={titleId} className="text-base font-semibold">
          {title}
        </h2>
        <p className="mt-2 text-sm leading-relaxed text-fog/60">
          {t("Everyone in the team gets its settings, with the proxy login, 2FA secret and task values, and can change them.")}
        </p>
        <label className="mt-4 flex cursor-pointer items-start gap-3 rounded-xl border border-line bg-ink/40 p-3">
          <input type="checkbox" className="mt-0.5 h-4 w-4 accent-accent" checked={logins} onChange={(e) => setLogins(e.target.checked)} aria-describedby={hintId} />
          <span className="min-w-0">
            <span className="block text-sm font-medium text-fog">{t("Share its logins too")}</span>
            <span id={hintId} className="mt-0.5 block text-xs leading-relaxed text-fog/50">
              {t("Teammates are signed in where you are. Cookies and site data are sent each time its browser closes, for the first time after you use it next.")}
            </span>
          </span>
        </label>
      </div>
      <DialogFooter className="justify-end">
        <button className="rounded-lg border border-line-strong px-3.5 py-1.5 text-sm text-fog/80 hover:bg-elevate" onClick={onClose}>
          {t("Cancel")}
        </button>
        <button className="rounded-lg bg-sheen px-3.5 py-1.5 text-sm font-semibold text-[#07080a] hover:opacity-95" onClick={() => onShare(logins)}>
          {t("Share")}
        </button>
      </DialogFooter>
    </Dialog>
  );
}

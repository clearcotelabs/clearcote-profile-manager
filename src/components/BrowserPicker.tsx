"use client";

// Chromium or Firefox: two cards, and a Clyde that changes colour with the choice, as a chameleon does.

import { browserFixed, browserKind, withBrowser, type BrowserKind } from "@/lib/browserKind";
import { t } from "@/lib/i18n";
import type { Profile } from "@/types/profile";
import { LogoMark } from "./LogoMark";
import { Mascot } from "./Mascot";

const SPARKLES = [
  { left: "6%", top: "14%", delay: "0s" },
  { left: "88%", top: "8%", delay: "-1s" },
  { left: "80%", top: "70%", delay: "-2s" },
];

function Choice({ kind, on, disabled, onPick, children }: { kind: BrowserKind; on: boolean; disabled: boolean; onPick: () => void; children: React.ReactNode }) {
  const fox = kind === "firefox";
  return (
    <button
      type="button"
      role="radio"
      aria-checked={on}
      disabled={disabled}
      onClick={onPick}
      data-browser={kind}
      className={
        "group flex min-w-0 items-center gap-3 rounded-xl border-2 p-3 text-left transition duration-200 disabled:cursor-not-allowed " +
        (on
          ? fox
            ? "border-fox bg-fox/10"
            : "border-accent bg-accent/10"
          : "border-line bg-surface/60 disabled:opacity-50 " + (disabled ? "" : fox ? "hover:-translate-y-0.5 hover:border-fox/60" : "hover:-translate-y-0.5 hover:border-accent/60"))
      }
    >
      <LogoMark firefox={fox} className={"h-9 w-9 shrink-0 transition-transform duration-300 " + (on ? "rotate-[-6deg] scale-110" : "group-enabled:group-hover:rotate-6")} />
      <span className="min-w-0">{children}</span>
    </button>
  );
}

export default function BrowserPicker({ profile, windows, onChange }: { profile: Profile; windows: boolean; onChange: (p: Profile) => void }) {
  const kind = browserKind(profile);
  const fixed = browserFixed(profile);
  const pick = (k: BrowserKind) => k !== kind && onChange(withBrowser(profile, k));
  return (
    <section className="mb-4 flex items-center gap-4" data-browser-picker={kind}>
      <div className="relative hidden w-24 shrink-0 sm:block" aria-hidden="true">
        {/* The key starts the hop again on every change. */}
        <div key={kind} className="animate-hop">
          <Mascot firefox={kind === "firefox"} />
        </div>
        {kind === "firefox" &&
          SPARKLES.map((s) => (
            <span key={s.left} className="absolute h-2.5 w-2.5 animate-twinkle text-fox" style={{ left: s.left, top: s.top, animationDelay: s.delay }}>
              <svg viewBox="0 0 10 10" fill="currentColor"><path d="M5 0l1.3 3.7L10 5 6.3 6.3 5 10 3.7 6.3 0 5l3.7-1.3z" /></svg>
            </span>
          ))}
      </div>
      <div className="min-w-0 flex-1">
        <div className="grid gap-2 sm:grid-cols-2" role="radiogroup" aria-label={t("Browser")}>
          <Choice kind="chrome" on={kind === "chrome"} disabled={fixed} onPick={() => pick("chrome")}>
            <span className="block text-sm font-semibold">Chromium</span>
            <span className="block text-[11px] text-fog/50">{t("Every setting, and the cloud")}</span>
          </Choice>
          <Choice kind="firefox" on={kind === "firefox"} disabled={fixed || !windows} onPick={() => pick("firefox")}>
            <span className="flex items-center gap-1.5 text-sm font-semibold">
              Firefox
              <span className="rounded-full bg-[#7c2df0] px-1.5 py-px text-[9px] font-bold uppercase tracking-wide text-white">{t("Private test")}</span>
            </span>
            <span className="block text-[11px] text-fog/50">{windows ? t("Only starts with a key we enabled") : t("Windows only for now")}</span>
          </Choice>
        </div>
        {fixed && <p className="mt-1.5 text-[11px] text-fog/45">{t("Fixed after the first launch: one browser cannot read the other's cookies.")}</p>}
      </div>
    </section>
  );
}

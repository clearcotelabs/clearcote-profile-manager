// Clyde, the Clearcote chameleon (https://www.clearcotelabs.com/brand): one flat teal with an ink outline.
// The same drawing as the site's components/site/skin-clyde.tsx. Pure SVG + CSS so it renders anywhere; he bobs
// (animate-bob) and blinks (animate-blink).

import { t } from "@/lib/i18n";

const TEAL = "#12b9ad";
const PURPLE = "#a871ff"; // the Firefox-based browser
const INK = "#0d0f14";
const TAIL = "M86 150C44 158 32 122 58 112C74 106 86 118 78 128C72 135 60 132 64 122";

export function Mascot({ className = "h-auto w-full", animate = true, firefox = false }: { className?: string; animate?: boolean; firefox?: boolean }) {
  const body = firefox ? PURPLE : TEAL;
  const fb = { transformBox: "fill-box", transformOrigin: "center" } as const;
  return (
    <svg
      viewBox="22 42 192 150"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      className={className}
      role="img"
      aria-label={t("Clyde, the Clearcote chameleon")}
    >
      <g style={fb} className={animate ? "animate-bob" : undefined}>
        <path d={TAIL} stroke={INK} strokeWidth="20" strokeLinecap="round" />
        <path d={TAIL} stroke={body} strokeWidth="14" strokeLinecap="round" />
        <path d="M96 140v36a9 9 0 0 0 18 0v-36M150 140v36a9 9 0 0 0 18 0v-36" fill={body} stroke={INK} strokeWidth="3" strokeLinejoin="round" />
        <path d="M120 76l9-20 9 20zM138 78l8-15 8 15z" fill={body} stroke={INK} strokeWidth="2.5" strokeLinejoin="round" />
        <ellipse cx="116" cy="120" rx="62" ry="46" fill={body} stroke={INK} strokeWidth="3.4" />
        <circle cx="170" cy="104" r="34" fill={body} stroke={INK} strokeWidth="3.4" />
        <circle cx="201" cy="100" r="2.4" fill={INK} />
        <path d="M176 120q14 10 28-2" stroke={INK} strokeWidth="3" strokeLinecap="round" />
        <circle cx="168" cy="98" r="19" fill={body} stroke={INK} strokeWidth="3.2" />
        <g style={fb} className={animate ? "animate-blink" : undefined}>
          <circle cx="168" cy="98" r="12" fill="#ffffff" stroke={INK} strokeWidth="2" />
          <circle cx="171" cy="98" r="5.5" fill={INK} />
          <circle cx="173" cy="95.5" r="1.8" fill="#ffffff" />
        </g>
      </g>
    </svg>
  );
}

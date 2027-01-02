// The Clearcote mark — https://www.clearcotelabs.com/brand
// A flat teal squircle (ink outline) holding one white shape that reads as
// both a "C" and a chameleon (eye top, body curving left, tail curling bottom-right).
// Reused verbatim from the official site logo so branding stays consistent.

export function LogoMark({ className = "h-7 w-7", firefox = false }: { className?: string; firefox?: boolean }) {
  return (
    <svg viewBox="0 0 36 36" fill="none" className={className} aria-hidden="true">
      <rect x="3" y="3" width="30" height="30" rx="11" fill={firefox ? "#8b3dff" : "#12b9ad"} stroke="#0d0f14" strokeWidth="2.4" />
      <path
        d="M25 12.5 A 8 8 0 1 0 25 23.5 c 5.2 0 6.2 -4.2 1.4 -5.2"
        stroke="#ffffff"
        strokeWidth="4"
        strokeLinecap="round"
        fill="none"
      />
      <circle cx="25" cy="12.5" r="3.8" fill="#ffffff" stroke="#0d0f14" strokeWidth="1.6" />
      <circle cx="26" cy="12.5" r="1.8" fill="#0d0f14" />
    </svg>
  );
}

export function Wordmark({ className = "" }: { className?: string }) {
  return (
    <span className={`inline-flex items-center gap-2.5 ${className}`}>
      <LogoMark />
      <span className="font-display text-[17px] font-bold tracking-tight text-fog">
        Clearcote
      </span>
    </span>
  );
}

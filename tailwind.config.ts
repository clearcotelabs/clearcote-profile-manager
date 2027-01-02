import type { Config } from "tailwindcss";

// Clearcote brand tokens — https://www.clearcotelabs.com/brand
// Colors are driven by CSS variables (see app/globals.css) so the light/dark theme
// can swap them at runtime. Channel vars (--c-*) support Tailwind's /alpha modifiers.
const config: Config = {
  content: ["./app/**/*.{ts,tsx}", "./src/**/*.{ts,tsx}"],
  theme: {
    extend: {
      colors: {
        ink: "rgb(var(--c-ink) / <alpha-value>)", // page background
        surface: "rgb(var(--c-surface) / <alpha-value>)", // cards & raised panels
        panel: "rgb(var(--c-panel) / <alpha-value>)", // sidebar (a shade under the paper on light)
        fog: "rgb(var(--c-fg) / <alpha-value>)", // foreground text
        accent: "rgb(var(--c-accent) / <alpha-value>)", // teal for text and small marks
        sky: "rgb(var(--c-sky) / <alpha-value>)", // blue, only where it carries a meaning
        fox: "rgb(var(--c-fox) / <alpha-value>)", // purple: profiles of the Firefox-based browser
        iris: "rgb(var(--c-iris) / <alpha-value>)", // ink: marks that sit beside the accent (cloud, "you set this")
        // the logo's flat teal, for filled buttons and bars, and the ink on it: the same in both themes
        brand: { DEFAULT: "#12b9ad", ink: "#0d0f14" },
        // status — theme-aware (see app/globals.css), so they stay legible on the light theme
        ok: "rgb(var(--c-ok) / <alpha-value>)",
        warn: "rgb(var(--c-warn) / <alpha-value>)",
        danger: "rgb(var(--c-danger) / <alpha-value>)",
        // theme-aware overlays (alpha baked in; do NOT use /alpha modifiers on these)
        line: "var(--line)",
        "line-strong": "var(--line-strong)",
        elevate: "var(--elevate)",
        scrim: "var(--scrim)", // dialog backdrop: dark dim on dark, a soft veil on light
      },
      fontFamily: {
        sans: ["Inter", "Segoe UI", "ui-sans-serif", "system-ui", "sans-serif"],
        display: ["Space Grotesk", "Inter", "Segoe UI", "system-ui", "sans-serif"],
        mono: ["JetBrains Mono", "ui-monospace", "Consolas", "SFMono-Regular", "monospace"],
      },
      boxShadow: {
        card: "var(--card-shadow)", // soft lift on light, none on dark
      },
      keyframes: {
        bob: { "0%,100%": { transform: "translateY(0) rotate(-1deg)" }, "50%": { transform: "translateY(-7px) rotate(1deg)" } },
        hop: { "0%": { transform: "translateY(0) scale(1)" }, "35%": { transform: "translateY(-12px) scale(1.06,.96)" }, "70%": { transform: "translateY(0) scale(.97,1.04)" }, "100%": { transform: "none" } },
        blink: { "0%,92%,100%": { transform: "scaleY(1)" }, "96%": { transform: "scaleY(0.1)" } },
        float: { "0%,100%": { transform: "translateY(0)" }, "50%": { transform: "translateY(-9px)" } },
        "fade-up": { from: { opacity: "0", transform: "translateY(12px)" }, to: { opacity: "1", transform: "translateY(0)" } },
        twinkle: { "0%,100%": { opacity: "0.2", transform: "scale(0.7)" }, "50%": { opacity: "1", transform: "scale(1)" } },
      },
      animation: {
        bob: "bob 5s ease-in-out infinite",
        hop: "hop 0.45s ease-out",
        blink: "blink 5s ease-in-out infinite",
        float: "float 6s ease-in-out infinite",
        "fade-up": "fade-up 0.5s cubic-bezier(0.16,1,0.3,1) both",
        twinkle: "twinkle 3s ease-in-out infinite",
      },
    },
  },
  plugins: [],
};

export default config;

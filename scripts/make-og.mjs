// Makes public/og.png, the 1200×630 image link previews show (X/Twitter, LinkedIn, Slack, …):
// the headline beside a real screenshot of the web version's preview.
//
//   npm run web:build && npx serve out -l 8090      (any static server)
//   CHROME=/path/to/chrome node scripts/make-og.mjs http://localhost:8090/
//
// Headless only. Run it again when the app's look changes.

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const url = process.argv[2] || "http://localhost:8090/";
const executablePath = process.env.CHROME;
if (!executablePath) throw new Error("Set CHROME to a Chromium/Chrome binary.");

const logo = `<svg viewBox="0 0 36 36" width="64" height="64" fill="none"><rect x="3" y="3" width="30" height="30" rx="11" fill="#12b9ad" stroke="#0d0f14" stroke-width="2.4"/><path d="M25 12.5 A 8 8 0 1 0 25 23.5 c 5.2 0 6.2 -4.2 1.4 -5.2" stroke="#fff" stroke-width="4" stroke-linecap="round" fill="none"/><circle cx="25" cy="12.5" r="3.8" fill="#fff" stroke="#0d0f14" stroke-width="1.6"/><circle cx="26" cy="12.5" r="1.8" fill="#0d0f14"/></svg>`;

const card = (shot) => `<!doctype html><html><head><meta charset="utf-8">
<link href="https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700&family=Space+Grotesk:wght@700&display=swap" rel="stylesheet">
<style>
*{box-sizing:border-box;margin:0}
body{width:1200px;height:630px;overflow:hidden;background:#12b9ad;color:#0d0f14;font-family:Inter,sans-serif;position:relative}
.left{position:absolute;left:72px;top:72px;width:520px}
.brand{display:flex;align-items:center;gap:16px;font:700 28px "Space Grotesk",Inter,sans-serif;letter-spacing:-.025em}
h1{margin-top:44px;font:700 62px/1.0 "Space Grotesk",Inter,sans-serif;letter-spacing:-.045em}
p{margin-top:26px;font-size:25px;line-height:1.4}
.url{position:absolute;left:72px;bottom:64px;font-size:24px;font-weight:700}
.shot{position:absolute;left:640px;top:96px;width:720px;border-radius:18px;border:3px solid #0d0f14;overflow:hidden}
.shot img{display:block;width:100%}
</style></head><body>
<div class="left">
<div class="brand">${logo}<div>Clearcote Profile Manager</div></div>
<h1>Launch your browser profiles from the web</h1>
<p>Profiles stay on your computer. A small open-source helper starts the browser.</p>
</div>
<div class="url">app.clearcotelabs.com</div>
<div class="shot"><img src="data:image/png;base64,${shot.toString("base64")}"></div>
</body></html>`;

const browser = await chromium.launch({ executablePath, args: ["--no-sandbox"] });
try {
  const app = await browser.newPage({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2 });
  await app.goto(url, { waitUntil: "networkidle" });
  await app.getByText("Online shop — seller account").waitFor({ timeout: 20000 });
  // The app itself, below the preview bar and right of the sidebar.
  const shot = await app.screenshot({ clip: { x: 244, y: 72, width: 1140, height: 640 } });
  const page = await browser.newPage({ viewport: { width: 1200, height: 630 } });
  await page.setContent(card(shot), { waitUntil: "networkidle" });
  const out = path.join(ROOT, "public", "og.png");
  fs.writeFileSync(out, await page.screenshot({ type: "png" }));
  console.log(`wrote ${out}`);
} finally {
  await browser.close();
}

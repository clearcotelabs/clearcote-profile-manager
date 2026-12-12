// Chrome switches that run a program, or read and write wherever they like. A profile that arrives from
// somewhere else may not bring them: a web page through the helper (helper/policy.ts) is refused, and a
// teammate's profile (electron/team/content.ts) arrives without them.

/** A switch whose name says it runs something or takes a file or folder. */
const RISKY_NAME = /(cmd-prefix|launcher|subprocess|gdb|wrapper|-file|-dir|-path|^--user-data|^--profile-directory)/i;
const RISKY_EXACT = new Set([
  "--no-sandbox", "--remote-debugging-address", "--single-process", "--no-zygote", "--disable-setuid-sandbox",
  // DevTools on a port the page could then connect to (with --remote-allow-origins): full control of
  // the browser, file:// reads included. Extensions load code from a folder.
  "--remote-debugging-port", "--remote-debugging-pipe", "--remote-allow-origins", "--load-extension",
  "--disable-extensions-except",
  // Lets every site in that browser read every other site, and local files.
  "--disable-web-security", "--allow-file-access-from-files",
]);

/** The extraArgs someone else asked for that they may not set, or [] when all are fine. */
export function refusedArgs(args: unknown, alreadySet: string[] = []): string[] {
  if (args === undefined) return [];
  if (!Array.isArray(args)) return [String(args)];
  const out: string[] = [];
  for (const raw of args) {
    const a = String(raw);
    if (alreadySet.includes(a)) continue; // set on this computer: not the sender's doing
    if (!a.startsWith("--")) {
      // A bare argument opens as a page; only web addresses.
      if (!/^https?:\/\//i.test(a)) out.push(a);
      continue;
    }
    // Chromium on Windows lower-cases switch names, so --No-Sandbox is --no-sandbox.
    const name = a.split("=")[0].toLowerCase();
    if (RISKY_EXACT.has(name) || RISKY_NAME.test(name)) out.push(a);
  }
  return out;
}

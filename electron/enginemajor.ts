// The Chromium major of a browser binary, read from the files around it.
//
// A managed build's major comes from the catalog (electron/catalog.ts resolveVersion). A binary picked by path in
// Settings, CLEARCOTE_BINARY or a sibling dev build has none, so the switches that follow a Chrome version (such as
// fpargs chromeSeedEnableArgs) and the version warnings stayed off for it. Same rule as the SDK's
// engineMajorFromExe (sdk/node/src/launchopts.ts): a Windows build keeps `<version>.manifest`, or a `<version>`
// folder as Chrome does, next to chrome.exe; otherwise a cache folder named `pro-<version>` in the path. Anything
// else stays undefined, and a caller treats that as "don't know".

import fs from "node:fs";
import path from "node:path";

const VERSION_ENTRY = /^(\d{2,3})\.\d+\.\d+\.\d+(?:\.manifest)?$/;
const PRO_CACHE_DIR = /(?:^|[\\/])pro-(\d{2,3})\.\d+\.\d+\.\d+/;

export function engineMajorFromExe(exe: string | undefined | null): number | undefined {
  if (!exe) return undefined;
  try {
    // The highest one, so a folder that kept an older version beside the new one does not depend on listing order.
    let best: number | undefined;
    for (const n of fs.readdirSync(path.dirname(exe))) {
      const m = VERSION_ENTRY.exec(n);
      if (m && (best === undefined || Number(m[1]) > best)) best = Number(m[1]);
    }
    if (best !== undefined) return best;
  } catch {
    /* fall through to the path */
  }
  const m = PRO_CACHE_DIR.exec(exe);
  return m ? Number(m[1]) : undefined;
}

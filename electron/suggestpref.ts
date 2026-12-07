// Address-bar suggestions on for a new profile, as in Chrome. The engine ships "Improve search
// suggestions" off (search.suggest_enabled = false); Chrome ships it on. Measured on r70 (12-07): typing
// "reddit" in the address bar gives 0 suggestions with the engine's default and 13 with the pref on, the
// same 13 as Chrome 158. A website cannot see the difference; the search engine can, because a profile
// with it off never asks for suggestions.
//
// Only a profile that has never started gets it (no Default/Preferences yet). A profile that already
// ran keeps what it has: its owner may have left suggestions off on purpose, and the engine does not
// write its own default into the file, so "missing" there does not mean "never chosen".

import fs from "node:fs";
import path from "node:path";

/** Write search.suggest_enabled = true into a profile that has no Preferences file yet.
 *  Returns true when it wrote the file. Call it before anything else creates that file. */
export function seedSearchSuggestPref(userDataDir: string): boolean {
  const dir = path.join(userDataDir, "Default");
  const file = path.join(dir, "Preferences");
  if (fs.existsSync(file)) return false;
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(file, JSON.stringify({ search: { suggest_enabled: true } }), "utf8");
  return true;
}

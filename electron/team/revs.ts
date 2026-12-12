// Which version of a shared profile is the current one, when several people write without a server.
//
// Every save is a new file, `<rev>-<member>.bin`; nothing is ever rewritten. Each revision carries what its
// writer had seen: for every member, the highest of that member's revisions it builds on (a version vector).
// So a revision is superseded exactly when some other one has seen it. What nobody has superseded are the
// heads: one head is the current version; two are two people who changed the profile without seeing each
// other's change. Counting revisions alone would miss that: someone offline writes 6 while the others reach
// 7, and their change would silently lose.
//
// Pure: pinned by tests/team.revs.test.ts.

/** Member id -> that member's highest revision seen. */
export type Seen = Record<string, number>;

export interface Rev {
  rev: number;
  by: { id: string; name: string };
  seen: Seen;
}

const FILE = /^(\d{1,9})-([0-9a-f]{12})\.bin$/;

export const revFile = (rev: number, member: string) => `${rev}-${member}.bin`;

/** The revision a file name stands for, or null: a sync tool's "conflicted copy", a half-written file. */
export function parseRevFile(name: string): { rev: number; member: string } | null {
  const m = FILE.exec(name);
  return m ? { rev: Number(m[1]), member: m[2] } : null;
}

export function mergeSeen(...all: Seen[]): Seen {
  const out: Seen = {};
  for (const s of all) for (const [k, v] of Object.entries(s)) out[k] = Math.max(out[k] ?? 0, v);
  return out;
}

export const hasSeen = (seen: Seen, r: Pick<Rev, "rev" | "by">) => (seen[r.by.id] ?? 0) >= r.rev;

/** The revisions no other one has seen. */
export function heads<T extends Rev>(revs: T[]): T[] {
  return revs.filter((r) => !revs.some((o) => o !== r && hasSeen(o.seen, r) && !(o.by.id === r.by.id && o.rev === r.rev)));
}

/** The next revision for `member` on top of `seen`. */
export function nextRev(seen: Seen, member: string): { rev: number; seen: Seen } {
  const rev = Math.max(0, ...Object.values(seen)) + 1;
  return { rev, seen: { ...seen, [member]: rev } };
}

/** Superseded revisions that can go: all but the newest `keep` of them. Heads never go. */
export function prunable<T extends Rev>(revs: T[], keep: number): T[] {
  const top = new Set(heads(revs));
  return revs
    .filter((r) => !top.has(r))
    .sort((a, b) => b.rev - a.rev)
    .slice(keep);
}

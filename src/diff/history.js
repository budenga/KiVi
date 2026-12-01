// Part and net history: of the commits that changed a schematic or board
// file, which changed one reference or net. The file's own commit list
// (`git log -- <file>`, or the forge's /commits?path=) makes consecutive
// entries consecutive versions of the file, so each commit is compared with
// the next older one in the list and kept when its comparison reports the
// subject. Pure: reading a version and diffing two of them are passed in
// (`deps`), so this runs under gjs and in the tests with fixtures.

/**
 * @typedef {object} Subject
 * @property {"part"|"net"} kind
 * @property {string} name     a reference ("R12") or a net name
 * @property {"sch"|"pcb"} file  which kind of file the history walks
 */

/** A net name without the sheet path's leading "/" (KiCad shows "/USB.D+" on the board, "USB.D+" in labels). */
const bare = (s) => String(s ?? "").replace(/^\//, "");

/**
 * The changes of one comparison (a diffSchematic / diffPcb result's `changes`)
 * that concern the subject. Nets on the board are the routing and zones of
 * the net (vias carry no net in a diff line, so they are not matched).
 * @param {object[]} changes
 * @param {Subject} subject
 */
export function relevantChanges(changes, subject) {
  const out = [];
  for (const c of changes ?? []) {
    if (subject.kind === "part") {
      const ref = subject.name;
      if (c.type === (subject.file === "sch" ? "symbol" : "footprint") && c.label === ref) out.push(c);
      else if (subject.file === "sch" && c.type === "library symbol" && c.refs?.includes(ref)) out.push(c);
    } else if (subject.file === "sch") {
      if (c.type === "net" && bare(c.label) === bare(subject.name)) out.push(c);
    } else if ((c.type === "routing" || c.type === "zone" || c.type === "teardrops") && bare(c.label) === bare(subject.name)) out.push(c);
  }
  return out;
}

/**
 * Walk the file's versions from `from` (an index into `commits`, newest first)
 * and collect the commits that changed the subject, comparing at most
 * `maxPairs` versions per call (each costs one file read once, then it is
 * cached by the caller). The oldest known version is compared with nothing
 * (the file was added there) only when `exhausted`, else the caller must load
 * more commits first: `needMore`.
 *
 * @param {{sha: string}[]} commits  commits that changed the file, newest first
 * @param {number} from
 * @param {Subject} subject
 * @param {{read: (commit: object) => Promise<string|null>, diff: (before: string|null, after: string|null, kind: "sch"|"pcb", pair: {newer: object, older: object|null}) => Promise<object[]>|object[]}} deps
 * @param {{maxPairs?: number, exhausted?: boolean}} [opts]
 * @returns {Promise<{entries: {commit: object, older: object|null, changes: object[], added: boolean}[], next: number, examined: number, needMore: boolean, done: boolean}>}
 */
export async function historyPage(commits, from, subject, deps, { maxPairs = 10, exhausted = true } = {}) {
  const entries = [];
  let i = from, examined = 0;
  while (i < commits.length && examined < maxPairs) {
    const newer = commits[i];
    const older = commits[i + 1] ?? null;
    if (!older && !exhausted) return { entries, next: i, examined, needMore: true, done: false };
    const [after, before] = await Promise.all([deps.read(newer), older ? deps.read(older) : null]);
    const changes = relevantChanges(await deps.diff(before, after, subject.file, { newer, older }), subject);
    examined++;
    // A file deleted in this commit (after === null) still reports what the part did: gone.
    if (changes.length) entries.push({ commit: newer, older, changes, added: !older || before === null });
    i++;
  }
  return { entries, next: i, examined, needMore: false, done: i >= commits.length && exhausted };
}

/** Requests a page may use: one listing page, then up to `maxPairs` + 1 file reads (versions already read are free). */
export function budget(maxPairs, listed, uncachedReads) {
  return { listing: listed ? 0 : 1, reads: Math.min(uncachedReads, maxPairs + 1) };
}

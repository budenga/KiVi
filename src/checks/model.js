// ERC and DRC reports (kicad-cli's JSON) as plain violations, and the
// comparison of two reports: which violations are new in the head, which were
// fixed, which stay. DOM-free (gjs, workers, tests). tools/kivi_checks.py
// repeats the matching for the CI workflow; keep the two in step.

/** How far (mm) a violation may move and still be the same one. */
export const MOVE_TOLERANCE = 0.5;

/**
 * kicad-cli 10 writes the positions of ERC items 100 times too small (a symbol at 59.69 mm is reported at 0.5969
 * although the report says mm; DRC positions are right). Seen with 10.0.1 against the real files; the other
 * versions are unverified, so only KiCad 10 is scaled (tools/kivi_checks.py does the same).
 */
const ercPositionScale = (json) => (/^10\./.test(String(json.kicad_version ?? "")) ? 100 : 1);

const SEVERITY_RANK = { error: 0, warning: 1, exclusion: 2, ignore: 3 };

/**
 * Violations of an ERC (`kind: "erc"`, kicad-cli sch erc) or DRC (`"drc"`) JSON report.
 * Each is `{kind, severity, type, description, sheet, group, items: [{description, ref, net, x, y}]}`;
 * `group` says which list of the DRC report it came from (violations, unconnected_items,
 * schematic_parity). Excluded ("exclusion") violations are kept with that severity.
 * @param {object|string} report
 * @param {"erc"|"drc"} kind
 */
export function parseReport(report, kind) {
  const json = typeof report === "string" ? JSON.parse(report) : report;
  // Another KiCad version's report may have another shape: an empty list would look like a clean board.
  if (!json || typeof json !== "object" || !Array.isArray(kind === "erc" ? json.sheets : json.violations)) throw new Error(`Not a KiCad ${kind.toUpperCase()} report this KiVi understands`);
  const out = [];
  const scale = kind === "erc" ? ercPositionScale(json) : 1;
  const add = (v, sheet, group) => {
    out.push({
      kind,
      // KiCad 9+ keeps an excluded item's own severity and adds `excluded: true`; older reports say "exclusion".
      severity: v.excluded ? "exclusion" : (v.severity ?? "error"),
      type: v.type ?? "unknown",
      description: v.description ?? "",
      sheet,
      group,
      items: (v.items ?? []).map((it) => ({ description: it.description ?? "", ref: itemRef(it.description), net: itemNet(it.description), uuid: it.uuid ?? null, x: it.pos?.x == null ? null : it.pos.x * scale, y: it.pos?.y == null ? null : it.pos.y * scale })),
    });
  };
  if (kind === "erc") {
    for (const sh of json.sheets ?? []) for (const v of sh.violations ?? []) add(v, sh.path ?? "/", "violations");
  } else {
    for (const group of ["violations", "unconnected_items", "schematic_parity"]) for (const v of json[group] ?? []) add(v, null, group);
  }
  const sorted = out.sort((a, b) => (SEVERITY_RANK[a.severity] ?? 9) - (SEVERITY_RANK[b.severity] ?? 9) || a.type.localeCompare(b.type) || a.description.localeCompare(b.description));
  // Rules the project set to "ignore" aren't reported at all: a violation of one that vanishes is silenced, not fixed.
  sorted.ignored = new Set((json.ignored_checks ?? []).map((c) => c.key).filter(Boolean));
  return sorted;
}

/** The reference designator an item description names ("Pad 2 [GND] of JP1 on …", "Footprint P3", "Symbol R5 Pin 1"), or null. */
export function itemRef(description) {
  const d = description ?? "";
  const m = / of ([A-Za-z]+\d+[A-Za-z0-9_]*)\b/.exec(d) ?? /^(?:Footprint|Symbol|Pad \S+ of|Zone .* of) ?([A-Za-z]+\d+[A-Za-z0-9_]*)\b/.exec(d);
  return m ? m[1] : null;
}

/** The first net an item description names in brackets ("Pad 2 [/VCC] of …"), or null. */
export function itemNet(description) {
  const m = /\[([^\]]+)\]/.exec(description ?? "");
  return m ? m[1] : null;
}

/** What identifies a violation apart from where it is: its type, sheet and the sorted descriptions of its items. */
export function violationKey(v) {
  // Severity class is part of it: an exclusion that is removed (or a rule raised from ignore to error)
  // is a live violation again, and must not read as "unchanged". Violations without items are told apart by their text.
  return [v.kind, v.group, v.type, v.sheet ?? "", live(v) ? "live" : "silenced", ...v.items.map((i) => i.description).sort(), ...(v.items.length ? [] : [v.description])].join("\u0000");
}

/** Error and warning are live; an exclusion or an ignored rule is silenced. */
const live = (v) => v.severity === "error" || v.severity === "warning";

const near = (a, b) => a.x != null && b.x != null && Math.hypot(a.x - b.x, a.y - b.y) <= MOVE_TOLERANCE;

/**
 * @param {object[]} a  violations before (parseReport)
 * @param {object[]} b  violations after
 * @returns {{added: object[], fixed: object[], unchanged: object[], summary: {added: number, fixed: number, unchanged: number}}}
 *   `added`: in b only; `fixed`: in a only; `unchanged`: in both (as in b).
 *   Equal keys pair first; what is left pairs when type, sheet and the position of
 *   every item agree within MOVE_TOLERANCE (a renamed net or a part nudged aside).
 */
export function diffChecks(a, b) {
  const left = new Map(); // key → violations of a not yet paired
  for (const v of a) {
    const k = violationKey(v);
    if (!left.has(k)) left.set(k, []);
    left.get(k).push(v);
  }
  const unchanged = [];
  const added = [];
  const uuids = (v) => v.items.map((i) => i.uuid ?? "").sort().join();
  for (const v of b) {
    const list = left.get(violationKey(v));
    if (list?.length) {
      // Among look-alikes (several dangling vias…) the one on the same objects is the same violation.
      const i = list.findIndex((o) => uuids(o) && uuids(o) === uuids(v));
      list.splice(i >= 0 ? i : list.length - 1, 1);
      unchanged.push(v);
    } else added.push(v);
  }
  let fixed = [...left.values()].flat();
  // Second pass: same place, other words. Indexed by type and sheet, items sorted once.
  const bucket = (v) => [v.kind, v.group, v.type, v.sheet ?? "", live(v)].join("\u0000");
  const pool = new Map();
  for (const o of fixed) {
    o._items = [...o.items].sort(byPos);
    const k = bucket(o);
    if (!pool.has(k)) pool.set(k, []);
    pool.get(k).push(o);
  }
  const stillAdded = [];
  const paired = new Set();
  for (const v of added) {
    const cands = v.items.length ? pool.get(bucket(v)) : null;
    const q = [...v.items].sort(byPos);
    const o = cands?.find((c) => !paired.has(c) && same(c._items, q));
    if (o) {
      paired.add(o);
      unchanged.push(v);
    } else stillAdded.push(v);
  }
  fixed = fixed.filter((o) => !paired.has(o));
  for (const o of fixed) delete o._items;
  // A violation that is only silenced (an exclusion, an ignored rule) is not a new problem, and one that
  // stopped being reported while silenced isn't a fixed one.
  const newOnes = stillAdded.filter((v) => live(v));
  unchanged.push(...stillAdded.filter((v) => !live(v)));
  fixed = fixed.filter((o) => live(o) && !b.ignored?.has(o.type));
  return { added: newOnes.sort(order), fixed: fixed.sort(order), unchanged, summary: { added: newOnes.length, fixed: fixed.length, unchanged: unchanged.length } };
}

const byPos = (p, q) => (p.x ?? 0) - (q.x ?? 0) || (p.y ?? 0) - (q.y ?? 0);
const order = (x, y) => (SEVERITY_RANK[x.severity] ?? 9) - (SEVERITY_RANK[y.severity] ?? 9) || x.type.localeCompare(y.type) || x.description.localeCompare(y.description);

/** Every item of one violation sits near an item of the other (both sorted by position). */
function same(p, q) {
  return p.length > 0 && p.length === q.length && p.every((it, k) => near(it, q[k]));
}

/** Counts per severity, for the Checks view header: {error, warning, exclusion}. */
export function countBySeverity(violations) {
  const out = { error: 0, warning: 0, exclusion: 0 };
  for (const v of violations) out[v.severity] = (out[v.severity] ?? 0) + 1;
  return out;
}

/**
 * The summary KiVi's CI comment (docs/actions/kivi-checks.yml, tools/kivi_checks.py)
 * carries in its marker `<!-- kivi:{"v":1,"type":"checks",…} -->`: counts per check and
 * the new violations as pins `{kind, severity, type, description, x, y, ref?, net?, sheet?}`.
 * @returns {{erc?: object, drc?: object, pins: object[]}|null} null when the body has no such marker
 */
export function decodeChecksComment(body) {
  const m = /<!--\s*kivi:(\{[\s\S]*?\})\s*-->/.exec(String(body ?? ""));
  if (!m) return null;
  try {
    const j = JSON.parse(m[1]);
    if (j.type !== "checks") return null;
    return { erc: j.erc, drc: j.drc, pins: Array.isArray(j.pins) ? j.pins.filter((p) => typeof p.x === "number" && typeof p.y === "number") : [] };
  } catch {
    return null;
  }
}

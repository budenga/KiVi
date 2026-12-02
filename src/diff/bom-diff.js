// BOM diff: two lists of parts (src/bom/model.js) compared as BOM lines.
//
// A line is a part identity: the manufacturer part number when a part has one,
// else its value + footprint. Renumbering references (R5 → R9) therefore keeps
// the same part; adding, removing or moving references between lines shows as
// a quantity change with the references that came and went.
//
// Changes use the diff page's shape (`kind`, `type: "bom"`, `label`, `detail`,
// `fields`, `rows` for the table) plus `refs` (every reference involved, to
// find them in the schematic and board views) and `before` / `after` lines.

import { summarize } from "./sch-diff.js";
import { mpnOf, manufacturerOf, refCompare } from "../bom/model.js";

const norm = (s) => String(s ?? "").trim().toLowerCase();
const mpnKey = (p) => (mpnOf(p) ? `mpn:${norm(mpnOf(p))}` : null);
const vfKey = (p) => `vf:${String(p.value ?? "").trim()}|${norm(p.footprint)}`; // values are case-sensitive: 1M is not 1m
const sorted = (xs) => [...xs].sort(refCompare);
const uniq = (xs) => [...new Set(xs)];

/**
 * @param {object[]|null} partsA  parts before (null/[] if the project is new)
 * @param {object[]|null} partsB  parts after
 * @param {{excludedA?: Set<string>, excludedB?: Set<string>}} [opts]
 *   references that exist on a side but are left out of its BOM, so a part that
 *   moves in or out of the BOM reads as that and not as added or removed
 * @returns {{changes: object[], summary: object}}
 */
export function diffBom(partsA, partsB, opts = {}) {
  const A = lines(partsA ?? []);
  const B = lines(partsB ?? []);
  const pairs = [];
  const usedB = new Set();
  const unmatchedA = [];
  for (const a of A.values()) {
    const b = B.get(a.key);
    if (b) {
      pairs.push([a, b]);
      usedB.add(b);
    } else unmatchedA.push(a);
  }
  // A part that gained or lost its MPN keeps its value + footprint: same part, field changed.
  const leftB = [...B.values()].filter((b) => !usedB.has(b));
  const removedLines = [];
  const taken = new Set();
  for (const a of unmatchedA) {
    if (taken.has(a)) continue;
    const i = leftB.findIndex((b) => vfKey(b.members[0]) === vfKey(a.members[0]) && (!mpnKey(a.members[0]) || !mpnKey(b.members[0])));
    if (i < 0) {
      removedLines.push(a);
      continue;
    }
    // Several lines that differed only by MPN and now lost it all join the one line: take them together,
    // or the others would read as removed while their references sit in the line they joined.
    const same = unmatchedA.filter((o) => o !== a && !taken.has(o) && vfKey(o.members[0]) === vfKey(a.members[0]));
    for (const o of same) taken.add(o);
    pairs.push([same.length ? joinLines(a, ...same) : a, leftB.splice(i, 1)[0]]);
  }
  // The same references on both sides but another MPN (an alternate source): one part, its MPN changed.
  for (let i = removedLines.length - 1; i >= 0; i--) {
    const a = removedLines[i];
    const j = leftB.findIndex((b) => b.refs.join() === a.refs.join());
    if (j >= 0) {
      pairs.push([a, leftB.splice(j, 1)[0]]);
      removedLines.splice(i, 1);
    }
  }

  const byRefA = new Map((partsA ?? []).map((p) => [p.ref, p]));
  const byRefB = new Map((partsB ?? []).map((p) => [p.ref, p]));
  // A line whose references all exist on the other side too is a field change of parts that stayed
  // (one of two identical resistors got another MPN), not a part that came or went.
  const stayed = (l, other) => l.refs.every((r) => other.has(r));
  const keptRemoved = [];
  for (let i = removedLines.length - 1; i >= 0; i--) {
    if (stayed(removedLines[i], byRefB) && !opts.excludedB?.has(removedLines[i].refs[0])) keptRemoved.push(...removedLines.splice(i, 1)); // reported from the line it moved to
  }
  const changes = [];
  for (let i = leftB.length - 1; i >= 0; i--) {
    const b = leftB[i];
    if (!stayed(b, byRefA) || opts.excludedA?.has(b.refs[0])) continue;
    leftB.splice(i, 1);
    const rows = [], fields = [];
    for (const r of b.refs) {
      const x = byRefA.get(r), y = byRefB.get(r);
      for (const [name, get] of [["MPN", mpnOf], ["manufacturer", manufacturerOf], ["value", (p) => p.value], ["footprint", (p) => p.footprint]]) {
        if (norm(get(x)) !== norm(get(y)) || (name === "value" && get(x) !== get(y))) {
          rows.push([`${r} ${name}`, get(x) || "—", get(y) || "—"]);
          fields.push(`${r} ${name} ${get(x) || "—"} → ${get(y) || "—"}`);
        }
      }
    }
    if (!fields.length) continue;
    changes.push({ kind: "modified", type: "bom", label: lineLabel(b), detail: fields.join("; "), fields, rows, refs: b.refs, before: publicLine(lines(b.refs.map((r) => byRefA.get(r))).values().next().value), after: publicLine(b), qtyBefore: b.refs.length, qtyAfter: b.refs.length });
  }
  void keptRemoved;
  const ctx = { refsA: new Set((partsA ?? []).map((p) => p.ref)), refsB: new Set((partsB ?? []).map((p) => p.ref)), excludedA: opts.excludedA, excludedB: opts.excludedB };
  for (const [a, b] of pairs) {
    const c = compareLines(a, b, ctx);
    if (c) changes.push(c);
  }
  const excl = (set, refs) => set && refs.length && refs.every((r) => set.has(r));
  for (const a of removedLines) {
    const toExcluded = excl(opts.excludedB, a.refs);
    changes.push(
      toExcluded
        ? { kind: "modified", type: "bom", label: lineLabel(a), detail: "left out of the BOM", fields: ["excluded from BOM"], refs: a.refs, before: publicLine(a), rows: [["BOM", "included", "excluded"]], qtyBefore: a.refs.length, qtyAfter: 0 }
        : { kind: "removed", type: "bom", label: lineLabel(a), detail: `${a.refs.length} × ${describe(a)}${dnpNote(a)}`, refs: a.refs, before: publicLine(a), qtyBefore: a.refs.length, qtyAfter: 0 },
    );
  }
  for (const b of leftB) {
    const fromExcluded = excl(opts.excludedA, b.refs);
    changes.push(
      fromExcluded
        ? { kind: "modified", type: "bom", label: lineLabel(b), detail: "now in the BOM", fields: ["added to BOM"], refs: b.refs, after: publicLine(b), rows: [["BOM", "excluded", "included"]], qtyBefore: 0, qtyAfter: b.refs.length }
        : { kind: "added", type: "bom", label: lineLabel(b), detail: `${b.refs.length} × ${describe(b)}${dnpNote(b)}`, refs: b.refs, after: publicLine(b), qtyBefore: 0, qtyAfter: b.refs.length },
    );
  }
  changes.sort((x, y) => refCompare(x.refs[0] ?? "", y.refs[0] ?? ""));
  return { changes, summary: summarize(changes) };
}

/** Lines merged into one (their members and references together). */
function joinLines(first, ...rest) {
  const all = [first, ...rest];
  return { key: first.key, members: all.flatMap((l) => l.members), refs: sorted(all.flatMap((l) => l.refs)), dnpRefs: sorted(all.flatMap((l) => l.dnpRefs)) };
}

/** Parts grouped by identity: Map<key, {key, members, refs, dnpRefs}>. */
function lines(parts) {
  const out = new Map();
  for (const p of parts) {
    const key = mpnKey(p) ?? vfKey(p);
    if (!out.has(key)) out.set(key, { key, members: [], refs: [], dnpRefs: [] });
    const l = out.get(key);
    l.members.push(p);
    l.refs.push(p.ref);
    if (p.dnp) l.dnpRefs.push(p.ref);
  }
  for (const l of out.values()) {
    l.refs = sorted(l.refs);
    l.dnpRefs = sorted(l.dnpRefs);
  }
  return out;
}

const lineLabel = (l) => (l.refs.length > 3 ? `${l.refs.slice(0, 3).join(", ")}…` : l.refs.join(", "));
const describe = (l) => [l.members[0].value, mpnOf(l.members[0]), l.members[0].footprint].filter(Boolean).join(", ");
const dnpNote = (l) => (l.dnpRefs.length ? ` (${l.dnpRefs.length === l.refs.length ? "all" : l.dnpRefs.length} DNP)` : "");
const publicLine = (l) => ({ refs: l.refs, value: l.members[0].value, footprint: l.members[0].footprint, mpn: mpnOf(l.members[0]), manufacturer: manufacturerOf(l.members[0]), dnpRefs: l.dnpRefs });

/** The distinct values of one attribute across a line's parts, as one string. */
function valuesOf(l, get) {
  return uniq(l.members.map(get).filter((v) => v !== "")).sort().join(" / ");
}

function compareLines(a, b, ctx = {}) {
  const rows = [];
  const fields = [];
  const field = (name, x, y) => {
    if (x !== y) {
      rows.push([name, x || "—", y || "—"]);
      fields.push(`${name} ${x || "—"} → ${y || "—"}`);
    }
  };
  // Value and footprint per reference that is on both sides (a line can hold several values when it shares an MPN).
  const byRef = (l) => new Map(l.members.map((p) => [p.ref, p]));
  const pa = byRef(a), pb = byRef(b);
  for (const [r, y] of pb) {
    const x = pa.get(r);
    if (!x) continue;
    for (const [name, get] of [["value", (p) => p.value], ["footprint", (p) => p.footprint]]) {
      if (get(x) !== get(y)) {
        rows.push([`${r} ${name}`, get(x) || "—", get(y) || "—"]);
        fields.push(`${r} ${name} ${get(x) || "—"} → ${get(y) || "—"}`);
      }
    }
  }
  if (!pa.size || ![...pb.keys()].some((r) => pa.has(r))) {
    // No reference in common (renumbered): compare what the line is made of.
    field("value", valuesOf(a, (p) => p.value), valuesOf(b, (p) => p.value));
    field("footprint", valuesOf(a, (p) => p.footprint), valuesOf(b, (p) => p.footprint));
  }
  // Identity ignores case, so a differently capitalised MPN is the same part number.
  const sameMpn = norm(valuesOf(a, mpnOf)) === norm(valuesOf(b, mpnOf));
  field("MPN", valuesOf(a, mpnOf), sameMpn ? valuesOf(a, mpnOf) : valuesOf(b, mpnOf));
  field("manufacturer", valuesOf(a, manufacturerOf), valuesOf(b, manufacturerOf));

  const refsA = new Set(a.refs), refsB = new Set(b.refs);
  const refsAdded = sorted(b.refs.filter((r) => !refsA.has(r)));
  const refsRemoved = sorted(a.refs.filter((r) => !refsB.has(r)));
  const qtyA = a.refs.length, qtyB = b.refs.length;
  // A reference that left this line but is still on the other side (elsewhere) moved; it wasn't renamed.
  const moved = refsRemoved.some((r) => ctx.refsB?.has(r)) || refsAdded.some((r) => ctx.refsA?.has(r));
  if (qtyA !== qtyB) {
    rows.push(["quantity", String(qtyA), String(qtyB)]);
    fields.push(`quantity ${qtyA} → ${qtyB}`);
  }
  if (qtyA !== qtyB || moved) {
    if (refsAdded.length) rows.push(["references added", "", refsAdded.join(", ")]);
    if (refsRemoved.length) rows.push(["references removed", refsRemoved.join(", "), ""]);
    if (qtyA === qtyB) fields.push(`references moved between lines: ${[...refsRemoved, ...refsAdded].join(", ")}`);
  }
  const outOfBom = refsRemoved.filter((r) => ctx.excludedB?.has(r));
  const intoBom = refsAdded.filter((r) => ctx.excludedA?.has(r));
  if (outOfBom.length) fields.push(`${outOfBom.join(", ")} left out of the BOM`);
  if (intoBom.length) fields.push(`${intoBom.join(", ")} now in the BOM`);

  // DNP, by reference, so a renumbered part doesn't read as a change.
  const dnpA = new Set(a.dnpRefs), dnpB = new Set(b.dnpRefs);
  const nowDnp = sorted(b.dnpRefs.filter((r) => !dnpA.has(r) && refsA.has(r)));
  const noLongerDnp = sorted(a.dnpRefs.filter((r) => !dnpB.has(r) && refsB.has(r)));
  const dnpShift = a.dnpRefs.length !== b.dnpRefs.length && !nowDnp.length && !noLongerDnp.length;
  if (nowDnp.length) {
    rows.push(["DNP", "", `${nowDnp.join(", ")} now DNP`]);
    fields.push(`${nowDnp.join(", ")} now DNP`);
  }
  if (noLongerDnp.length) {
    rows.push(["DNP", `${noLongerDnp.join(", ")} was DNP`, ""]);
    fields.push(`${noLongerDnp.join(", ")} no longer DNP`);
  }
  if (dnpShift) {
    rows.push(["DNP", String(a.dnpRefs.length), String(b.dnpRefs.length)]);
    fields.push(`DNP count ${a.dnpRefs.length} → ${b.dnpRefs.length}`);
  }

  // Same quantity, other designators: annotation changed, the parts are the same.
  const renumbered = qtyA === qtyB && !moved && (refsAdded.length || refsRemoved.length);
  if (renumbered) {
    rows.push(["references", a.refs.join(", "), b.refs.join(", ")]);
    fields.push("references renumbered");
  }
  if (!fields.length) return null;
  const refs = uniq([...b.refs, ...refsRemoved]);
  return {
    kind: "modified",
    type: "bom",
    label: lineLabel(b.refs.length ? b : a),
    detail: fields.join("; "),
    fields,
    rows,
    refs: sorted(refs),
    refsAdded,
    refsRemoved,
    qtyBefore: qtyA,
    qtyAfter: qtyB,
    before: publicLine(a),
    after: publicLine(b),
  };
}

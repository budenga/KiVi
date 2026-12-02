// BOM model and BOM diff tests (gjs or Node: no DOM, no network).
//   gjs -m tests/bom.js        node tests/bom.js
import { readText, listDir, kicadDemos, finish } from "./compat.js";
import { findProjects, loadProject } from "../src/project.js";
import { projectParts, allParts, extraColumns, groupParts, bomCsv, csvCell, mpnOf } from "../src/bom/model.js";
import { diffBom } from "../src/diff/bom-diff.js";

let failures = 0;
const check = (cond, msg) => {
  print(`${cond ? "  ok  " : "  FAIL"} ${msg}`);
  if (!cond) failures++;
};

// ---- extraction on the demo projects ----
function walk(dir, out = []) {
  for (const e of listDir(dir)) {
    const p = `${dir}/${e.name}`;
    if (e.dir) {
      if (!e.name.endsWith("-backups")) walk(p, out);
    } else out.push(p);
  }
  return out;
}
const demos = ["pic_programmer", "cm5_minima", "ecc83", "complex_hierarchy"];
for (const name of demos) {
  const files = walk(kicadDemos(name));
  const source = { list: async () => files, readText: async (p) => readText(p) };
  for (const entry of findProjects(files)) {
    const project = await loadProject(source, { ...entry, pcb: entry.sch ? null : entry.pcb });
    const parts = projectParts(project);
    check(parts.length > 0, `${name}/${entry.name}: ${parts.length} parts`);
    check(new Set(parts.map((p) => p.ref)).size === parts.length, `${name}/${entry.name}: references are unique`);
    check(parts.every((p) => p.inBom) && allParts(project).length >= parts.length, `${name}/${entry.name}: excluded parts only in allParts`);
    const extra = extraColumns(parts);
    const rows = groupParts(parts, extra);
    check(rows.reduce((n, r) => n + r.refs.length, 0) === parts.length, `${name}/${entry.name}: grouping keeps every part (${rows.length} lines)`);
    check(bomCsv(rows, extra).split("\r\n").length === rows.length + 1, `${name}/${entry.name}: CSV has a line per BOM line`);
  }
}

// ---- diffBom ----
const part = (ref, value, footprint, extra = {}) => ({ ref, value, footprint, dnp: false, inBom: true, fields: {}, ...extra });
const kinds = (d) => d.changes.map((c) => `${c.kind}:${c.label}`).sort();

{
  const a = [part("R1", "10k", "R_0603"), part("R2", "10k", "R_0603"), part("C1", "100n", "C_0603")];
  check(diffBom(a, a).changes.length === 0, "same parts → no changes");
  check(diffBom([], a).changes.length === 2 && diffBom([], a).changes.every((c) => c.kind === "added"), "new project: every line added");

  // added / removed lines
  const b = [...a, part("U1", "LM358", "SOIC-8")];
  let d = diffBom(a, b);
  check(kinds(d).join() === "added:U1", `added line (${kinds(d)})`);
  d = diffBom(b, a);
  check(kinds(d).join() === "removed:U1", `removed line (${kinds(d)})`);

  // quantity change with refs added
  d = diffBom(a, [...a, part("R3", "10k", "R_0603"), part("R4", "10k", "R_0603")]);
  const q = d.changes[0];
  check(d.changes.length === 1 && q.qtyBefore === 2 && q.qtyAfter === 4 && q.refsAdded.join() === "R3,R4", "quantity 2 → 4 with R3, R4 added");
  check(q.refs.join() === "R1,R2,R3,R4", "refs include the new ones");

  // refs removed
  d = diffBom(a, [a[0], a[2]]);
  check(d.changes.length === 1 && d.changes[0].refsRemoved.join() === "R2" && d.changes[0].qtyAfter === 1, "R2 removed from its line");

  // refs renamed: same quantity, other designators → one 'renumbered' change, never added/removed
  d = diffBom(a, [part("R7", "10k", "R_0603"), part("R8", "10k", "R_0603"), a[2]]);
  check(d.changes.length === 1 && d.changes[0].kind === "modified" && d.changes[0].fields.includes("references renumbered"), "renumbered refs are the same part");

  // value change keeps identity only through MPN; without one it is remove + add
  d = diffBom([part("R1", "10k", "R_0603")], [part("R1", "22k", "R_0603")]);
  check(kinds(d).join() === "modified:R1" && d.changes[0].rows[0][0] === "R1 value", `value change of the same reference = one modified part (${kinds(d)})`);
  const withMpn = (v) => part("R1", v, "R_0603", { fields: { MPN: "RC0603FR-0710KL" } });
  d = diffBom([withMpn("10k")], [withMpn("10K 1%")]);
  check(d.changes.length === 1 && d.changes[0].kind === "modified" && d.changes[0].rows[0][0] === "R1 value", "value change with the same MPN = field changed");

  // MPN appears on one side only: same value + footprint → field change, not remove+add
  d = diffBom([part("R1", "10k", "R_0603")], [withMpn("10k")]);
  check(d.changes.length === 1 && d.changes[0].kind === "modified" && d.changes[0].rows.some((r) => r[0] === "MPN" && r[1] === "—"), "MPN added to an existing part");

  // MPN changes (value/footprint equal on both sides): treated as one part, MPN field changed
  d = diffBom([part("R1", "10k", "R_0603", { fields: { MPN: "AAA" } })], [part("R1", "10k", "R_0603", { fields: { MPN: "BBB" } })]);
  check(d.changes.length === 1 && d.changes[0].kind === "modified" && d.changes[0].rows[0][0] === "MPN", "same references, other MPN: MPN changed (alternate source)");

  // same MPN, other footprint, manufacturer
  d = diffBom([part("U1", "X", "FP_A", { fields: { MPN: "M1", Manufacturer: "Acme" } })], [part("U1", "X", "FP_B", { fields: { MPN: "m1", Manufacturer: "Beta" } })]);
  check(d.changes.length === 1 && d.changes[0].rows.map((r) => r[0]).join() === "U1 footprint,manufacturer", `footprint + manufacturer changed (${d.changes[0]?.rows.map((r) => r[0])})`);

  // DNP
  d = diffBom(a, [part("R1", "10k", "R_0603", { dnp: true }), a[1], a[2]]);
  check(d.changes.length === 1 && d.changes[0].fields[0] === "R1 now DNP", `DNP toggled (${d.changes[0]?.fields})`);
  d = diffBom([part("R1", "10k", "R_0603", { dnp: true }), a[1]], [a[0], a[1]]);
  check(d.changes.length === 1 && d.changes[0].fields[0] === "R1 no longer DNP", "DNP cleared");

  // refs moved between groups: R2 changes value, so it leaves one line and joins/creates another
  d = diffBom(a, [a[0], part("R2", "4k7", "R_0603"), a[2]]);
  check(kinds(d).join() === "modified:R1,modified:R2" && d.changes.some((c) => c.fields.some((f) => f === "R2 value 10k → 4k7")), `a part whose value changed is modified, not added (${kinds(d)})`);

  const mod = d.changes.find((c) => c.kind === "modified");
  check(mod && mod.qtyBefore === 2 && mod.qtyAfter === 1 && mod.refsRemoved.join() === "R2", "the old line lost R2");

  // One of two identical parts gets another MPN: the part stays (modified), nothing is added or removed
  const mp = (ref, mpn) => part(ref, "10k", "R_0603", { fields: mpn ? { MPN: mpn } : {} });
  d = diffBom([mp("R1", "AB1"), mp("R2", "AB1")], [mp("R1", "AB1"), mp("R2", "CD2")]);
  check(d.changes.every((c) => c.kind === "modified") && d.changes.some((c) => c.fields.some((f) => /^R2 MPN AB1 → CD2/.test(f))), `partial MPN change is a field change (${d.changes.map((c) => c.kind + ":" + c.fields)})`);
  // Two lines that differed by MPN both lose it: one line, no removals
  d = diffBom([mp("R1", "AB1"), mp("R2", "CD2")], [mp("R1", null), mp("R2", null)]);
  check(d.changes.length === 1 && d.changes[0].kind === "modified" && !d.changes.some((c) => c.kind === "removed"), `both MPNs dropped: one modified line (${d.changes.map((c) => c.kind + ":" + c.refs)})`);
  // Unannotated and duplicate references are kept apart
  const un = (ref, value, uuid) => ({ uuid, libId: "Device:R", properties: [{ name: "Reference", value: ref }, { name: "Value", value }, { name: "Footprint", value: "R_0603" }], instances: [{ path: "/p", reference: ref }], dnp: false, inBom: true });
  const proj = { pages: [{ path: "/p", sch: { symbols: [un("R?", "10k", "a"), un("R?", "10k", "b"), un("R?", "1k", "c"), un("R5", "10k", "d"), un("R5", "4.7k", "e")], libSymbols: new Map() } }] };
  check(allParts(proj).length === 5, `unannotated and duplicated references are not merged (${allParts(proj).length})`);

  // excluded from / added to BOM
  d = diffBom(a, [a[0], a[1]], { excludedB: new Set(["C1"]) });
  check(d.changes.length === 1 && d.changes[0].kind === "modified" && d.changes[0].fields[0] === "excluded from BOM", "part moved out of the BOM");
  d = diffBom([a[0], a[1]], a, { excludedA: new Set(["C1"]) });
  check(d.changes[0].fields[0] === "added to BOM", "part moved into the BOM");

  check(diffBom(null, null).changes.length === 0, "null sides");
  check(mpnOf({ fields: { Manufacturer_Part_Number: " X1 " } }) === "X1", "MPN from an alternative field name");
}

// ---- a real project edited: parity of the diff with a hand edit ----
{
  const files = walk(kicadDemos("pic_programmer"));
  const source = { list: async () => files, readText: async (p) => readText(p) };
  const entry = findProjects(files)[0];
  const project = await loadProject(source, { ...entry, pcb: null });
  const before = projectParts(project);
  const after = before.filter((p) => p.ref !== before[0].ref).concat([part("ZZ1", "NEW", "FP")]);
  const d = diffBom(before, after);
  check(d.summary.added >= 1 && d.summary.removed + d.summary.modified >= 1, `real project, one part dropped, one added: ${JSON.stringify(d.summary)}`);
}

// CSV cells a spreadsheet would run as formulas
check(csvCell("=HYPERLINK(\"http://x\")") === '"\'=HYPERLINK(""http://x"")"', "formula cell gets a quote in front");
check(csvCell("+1") === '"\'+1"' && csvCell("@SUM") === '"\'@SUM"' && csvCell("-5V") === '"\'-5V"' && csvCell("\tx") === '"\'\tx"', "+ @ - and tab too");
check(csvCell(3) === '"3"' && csvCell("10k") === '"10k"' && csvCell(-2) === '"-2"', "numbers and plain text unchanged");

// QA findings
{
  const m = (ref, value, mpn, extra = {}) => part(ref, value, "R_0603", { fields: { MPN: mpn }, ...extra });
  let d = diffBom([m("R1", "10k", "N/A"), m("R2", "22k", "N/A"), m("R3", "10k", "N/A")], [m("R1", "22k", "N/A"), m("R2", "22k", "N/A"), m("R3", "10k", "N/A")]);
  check(d.changes.length > 0, "placeholder MPN doesn't hide a value change");
  d = diffBom([part("R1", "1M", "R"), part("R2", "1m", "R")], [part("R1", "1M", "R"), part("R2", "1M", "R")]);
  check(d.changes.length > 0, "1M and 1m are different values");
  d = diffBom([part("R1", "10k", "R_0603"), part("R2", "22k", "R_0603")], [part("R1", "22k", "R_0603"), part("R2", "10k", "R_0603")]);
  check(d.changes.length === 2 && d.changes.every((c) => /moved between lines/.test(c.detail)), `swapped values are moves, not renumbering (${d.changes.map((c) => c.detail)})`);
  d = diffBom([part("R1", "10k", "R_0603"), part("R2", "10k", "R_0603")], [part("R1", "10k", "R_0603")], { excludedB: new Set(["R2"]) });
  check(d.changes[0].fields.includes("R2 left out of the BOM"), "partial exclusion is named");
  d = diffBom([], [part("R9", "10k", "R_0603", { dnp: true })]);
  check(/1 × 10k.*\(all DNP\)/.test(d.changes[0].detail), `DNP shown on added lines (${d.changes[0].detail})`);
  d = diffBom([part("R1", "10k", "F", { fields: { MPN: "AAA" } }), part("R2", "22k", "F", { fields: { MPN: "AAA" } })], [part("R1", "10k", "F", { fields: { MPN: "AAA" } }), part("R2", "47k", "F", { fields: { MPN: "AAA" } })]);
  check(d.changes.length === 1 && d.changes[0].rows.some((r) => r[0] === "R2 value"), "value change per reference inside one MPN line");
}

print(failures ? `${failures} failed` : "all passed");
finish(failures);

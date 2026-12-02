// Bill of materials model: the parts of a project (from its schematic, or its
// board when there is none) and how they are grouped into BOM lines. DOM-free,
// so it runs under gjs, in workers and in the tests; the BOM tab, the BOM diff
// and the fabrication package all use it.

import { libSymbolFor } from "../sch/model.js";

/** Optional symbol fields shown as BOM columns when a project has them. */
export const EXTRA_FIELDS = ["MPN", "Manufacturer", "Manufacturer_Part_Number", "MFR", "LCSC", "Digikey", "Mouser", "Description"];

const MPN_FIELDS = ["MPN", "Manufacturer_Part_Number", "Manufacturer Part Number"];
const PLACEHOLDER_MPN = /^(n\/?a|na|none|null|tbd|tbc|dnp|dnf|-+|~|\?+|x+)$/i;
const MFR_FIELDS = ["Manufacturer", "MFR"];

/** Natural order of reference designators: C2 before C10. */
export function refCompare(a, b) {
  return String(a).localeCompare(String(b), undefined, { numeric: true, sensitivity: "base" });
}

/** The manufacturer part number of a part ("" if it has none). */
export function mpnOf(part) {
  for (const k of MPN_FIELDS) {
    const v = part.fields?.[k] ? String(part.fields[k]).trim() : "";
    // "N/A", "TBD"… are placeholders: unrelated parts would share one identity.
    if (v && !PLACEHOLDER_MPN.test(v)) return v;
  }
  return "";
}

/** The manufacturer of a part ("" if unknown). */
export function manufacturerOf(part) {
  for (const k of MFR_FIELDS) if (part.fields?.[k]) return String(part.fields[k]).trim();
  return "";
}

/**
 * The parts of a loaded project: its schematic's, or its board's when it has no
 * schematic. Each is `{ref, value, footprint, dnp, inBom, fields}`; parts the
 * schematic or board leaves out of the BOM are not returned (see `allParts`).
 * @param {object} project  a loadProject() result
 */
export function projectParts(project) {
  return allParts(project).filter((p) => p.inBom);
}

/** Like `projectParts`, but also the parts marked "exclude from BOM" (`inBom: false`). */
export function allParts(project) {
  return project.pages?.length ? fromSchematic(project) : fromBoard(project.pcb);
}

/** One entry per physical part (multi-unit symbols collapse to one reference). */
export function fromSchematic(project) {
  const parts = new Map();
  for (const page of project.pages) {
    const sch = page.sch;
    for (const s of sch.symbols) {
      const lib = libSymbolFor(sch, s);
      if (lib?.power) continue;
      const inst = s.instances.find((i) => i.path === page.path) ?? s.instances.find((i) => i.path.replace(/^\/[^/]+/, "") === page.path.replace(/^\/[^/]+/, ""));
      let ref = inst?.reference || s.properties.find((p) => p.name === "Reference")?.value || "?";
      if (project.legacyInstances) ref = project.legacyInstances.get(`${page.legacyPath}/${s.uuid}`)?.reference ?? ref;
      if (!ref || ref.startsWith("#")) continue;
      const value = s.properties.find((p) => p.name === "Value")?.value ?? "";
      const footprint = (s.properties.find((p) => p.name === "Footprint")?.value ?? "").replace(/^[^:]*:/, "");
      // The units of one part share its reference (and value, footprint, library symbol): one entry. A
      // reference that another, different part also carries (unannotated "R?", a copy that kept its
      // number) is its own entry: merging them would silently drop parts from the BOM.
      let key = ref;
      const same = (q) => q.value === value && q.footprint === footprint && q.libId === s.libId;
      if (ref.endsWith("?") || (parts.has(ref) && !same(parts.get(ref)))) key = `${ref}\u0000${s.uuid}`;
      // The part that is in the BOM wins over an excluded one of the same reference.
      if (parts.has(key) && (parts.get(key).inBom || !s.inBom)) continue;
      const fields = {};
      for (const p of s.properties) if (!["Reference", "Value", "Footprint", "Datasheet"].includes(p.name) && p.value && p.value !== "~") fields[p.name] = p.value;
      parts.set(key, {
        ref,
        libId: s.libId,
        value,
        footprint,
        dnp: s.dnp,
        inBom: !!s.inBom,
        fields,
      });
    }
  }
  return [...parts.values()];
}

/** The board's footprints, as BOM parts. */
export function fromBoard(pcb) {
  if (!pcb) return [];
  return pcb.footprints
    .filter((f) => f.reference && !f.attrs.includes("board_only"))
    .map((f) => ({
      ref: f.reference,
      value: f.value,
      footprint: f.libId.replace(/^[^:]*:/, ""),
      dnp: f.dnp,
      inBom: !f.attrs.includes("exclude_from_bom"),
      fields: { ...f.properties },
    }));
}

/** The extra columns a set of parts has data for, in `EXTRA_FIELDS` order. */
export function extraColumns(parts) {
  const present = new Set();
  for (const p of parts) for (const k of Object.keys(p.fields)) present.add(k);
  return EXTRA_FIELDS.filter((f) => present.has(f));
}

/**
 * Group parts into BOM lines: same value, footprint, DNP and extra columns.
 * Lines are `{...firstPart, refs}` with the references in natural order.
 */
export function groupParts(parts, extra) {
  const groups = new Map();
  for (const p of parts) {
    const key = [p.value, p.footprint, p.dnp, ...extra.map((f) => p.fields[f] ?? "")].join("\u0000");
    if (!groups.has(key)) groups.set(key, { ...p, refs: [] });
    groups.get(key).refs.push(p.ref);
  }
  return [...groups.values()].map((g) => ({ ...g, refs: g.refs.sort(refCompare) }));
}

/**
 * A CSV cell that a spreadsheet won't run: text that starts with `=`, `+`, `-`, `@`, a tab or a
 * carriage return gets a `'` in front (a hostile schematic field such as `=HYPERLINK(…)`
 * would otherwise become a formula when the BOM is opened in Excel). Numbers are left as they are.
 */
export function csvCell(v) {
  let t = String(v);
  if (typeof v !== "number" && /^[=+\-@\t\r]/.test(t)) t = `'${t}`;
  return `"${t.replace(/"/g, '""')}"`;
}

/** The BOM as CSV text (what the BOM tab downloads). */
export function bomCsv(rows, extra) {
  const head = ["References", "Qty", "Value", "Footprint", ...extra, "DNP"];
  return [head, ...rows.map((r) => [r.refs.join(" "), r.refs.length, r.value, r.footprint, ...extra.map((f) => r.fields[f] ?? ""), r.dnp ? "DNP" : ""])]
    .map((line) => line.map(csvCell).join(","))
    .join("\r\n");
}

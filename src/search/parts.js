// Part search across projects: a compact parts list per board (built by the
// thumbnail worker while it parses the board anyway) and matching/ranking over
// those lists. Pure, no DOM: runs in the worker, under gjs/Node and in the page.

/** Footprint properties that carry a manufacturer part number, best first. */
const MPN_FIELDS = ["MPN", "Manufacturer_Part_Number", "Manufacturer Part Number", "PartNumber", "Part Number"];

/**
 * The searchable parts of a parsed board (pcb/model.js parsePcb): one compact
 * entry per footprint with a reference, `{r: reference, v: value, f: library id
 * "Lib:Name", m: part number or ""}`. Board-only items (logos, fiducials with
 * "board_only") and unreferenced graphics are left out.
 * @returns {{r: string, v: string, f: string, m: string}[]}
 */
export function extractParts(pcb) {
  const out = [];
  for (const fp of pcb?.footprints ?? []) {
    if (!fp.reference || fp.attrs?.includes("board_only")) continue;
    let m = "";
    for (const k of MPN_FIELDS) if (fp.properties?.[k]) { m = String(fp.properties[k]).trim(); break; }
    out.push({ r: fp.reference, v: fp.value ?? "", f: fp.libId ?? "", m });
  }
  return out;
}

/** Lower-case search terms of a query ("R 10k" → ["r", "10k"]); empty for a blank one. */
export function terms(query) {
  return String(query ?? "").toLowerCase().split(/\s+/).filter(Boolean);
}

const REF_PREFIX = /^[a-z]+$/;

/**
 * How well one part matches the terms (0 = no match). Every term must match
 * somewhere in the part: a reference (exact beats prefix, a bare letter prefix
 * like "R" matches all R1…Rn), the value, part number, footprint or library name.
 */
export function scorePart(part, ts) {
  if (!ts.length) return 0;
  const r = part.r.toLowerCase(), v = part.v.toLowerCase(), m = (part.m ?? "").toLowerCase(), f = part.f.toLowerCase();
  const name = f.includes(":") ? f.slice(f.indexOf(":") + 1) : f;
  let total = 0;
  for (const t of ts) {
    let s = 0;
    if (r === t) s = 10;
    else if (m && m === t) s = 9;
    else if (v === t) s = 8;
    else if (REF_PREFIX.test(t) && r.startsWith(t) && /^\d/.test(r.slice(t.length))) s = 6; // "r" → R12; "rn" → RN1
    else if (REF_PREFIX.test(t) && t.length <= 2) s = 0; // one or two letters mean a reference prefix, never a substring of a name
    else if (r.startsWith(t)) s = 5;
    else if (m.startsWith(t) || v.startsWith(t)) s = 4;
    else if (m.includes(t) || v.includes(t)) s = 3;
    else if (name.includes(t)) s = 2;
    else if (f.includes(t)) s = 1;
    if (!s) return 0;
    total += s;
  }
  return total / ts.length;
}

/**
 * Search the indexed projects.
 * @param {{key: string}[]} projects  the projects to search (the gallery's, so only
 *   what the signed-in account and the local projects list; nothing else is read)
 * @param {Map<string, {r,v,f,m}[]>} index  parts per project key (`partsKey(p)` → parts)
 * @param {string} query
 * @param {(p: object) => string|null} keyOf  the index key of a project
 * @returns {{project: object, count: number, score: number, hits: object[]}[]}
 *   best first: most matching parts, then best score; `hits` = the matching parts, best first
 */
export function searchProjects(projects, index, query, keyOf) {
  const ts = terms(query);
  if (!ts.length) return [];
  const out = [];
  for (const project of projects) {
    const parts = index.get(keyOf(project));
    if (!parts) continue;
    const hits = [];
    for (const part of parts) {
      const s = scorePart(part, ts);
      if (s) hits.push({ part, score: s });
    }
    if (!hits.length) continue;
    hits.sort((a, b) => b.score - a.score || a.part.r.localeCompare(b.part.r, undefined, { numeric: true }));
    out.push({ project, count: hits.length, score: hits[0].score, hits: hits.map((h) => h.part) });
  }
  return out.sort((a, b) => b.score - a.score || b.count - a.count || String(a.project.name).localeCompare(String(b.project.name)));
}

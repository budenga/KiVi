// Part search across projects: a compact parts list per board (built by the
// thumbnail worker while it parses the board anyway) and matching/ranking over
// those lists. Pure, no DOM: runs in the worker, under gjs/Node and in the page.

/** A property name without case, spaces, underscores, dots and dashes: "Manufacturer_Part_Number" = "manufacturer part number". */
const norm = (name) => String(name).toLowerCase().replace(/[\s_.\-]/g, "");
/** Footprint properties that carry a manufacturer part number, best first (compared with `norm`). */
const MPN_FIELDS = ["mpn", "manufacturerpartnumber", "manufacturerpn", "mfrpartnumber", "mfrpn", "mfrno", "partnumber", "mp"];
/** Other numbers a part is looked up by: distributors' (LCSC, JLC, Mouser, DigiKey) and alternates. Searchable, not shown. */
const ALT_FIELDS = ["lcsc", "lcscpart", "lcscpartnumber", "jlc", "jlcpcb", "jlcpcbpartnumber", "mouser", "mouserpn", "mouserpartnumber", "digikey", "digikeypn", "digikeypartnumber", "mpnalt", "mpn2", "alternatempn"];
/** Compare references "R2" < "R10" without a locale object per comparison (one collator is far cheaper). */
const collator = new Intl.Collator(undefined, { numeric: true });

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
    // Not a part: no reference, or a logo, a graphic with a "#" or "REF**" reference. A board-only footprint that
    // carries a part number (a connector that is on the board but not in the schematic) is a real, bought part.
    if (!fp.reference || /^#|^REF\*|^LOGO/i.test(fp.reference)) continue;
    const props = new Map(Object.entries(fp.properties ?? {}).map(([k, v]) => [norm(k), String(v ?? "").trim()]));
    const m = MPN_FIELDS.map((k) => props.get(k)).find(Boolean) ?? "";
    if (fp.attrs?.includes("board_only") && !m) continue;
    const x = ALT_FIELDS.map((k) => props.get(k)).filter((s) => s && s !== m).join(" ");
    out.push({ r: fp.reference, v: fp.value ?? "", f: fp.libId ?? "", m, ...(x && { x }) });
  }
  return out;
}

/** Lower-case search terms of a query ("R 10k" → ["r", "10k"]); empty for a blank one. */
export function terms(query) {
  return String(query ?? "").toLowerCase().split(/\s+/).filter(Boolean);
}

/** `t` occurs in `s` at a token boundary (start, or after a separator): "10k" is in "10k 1%" and "R_10k", not in "110k". */
function hasToken(s, t) {
  for (let i = s.indexOf(t); i >= 0; i = s.indexOf(t, i + 1)) if (i === 0 || /[\s_\-/:,;()+]/.test(s[i - 1])) return true;
  return false;
}

const REF_PREFIX = /^[a-z]+$/;

/**
 * How well one part matches the terms (0 = no match). Every term must match
 * somewhere in the part: a reference (exact beats prefix, a bare letter prefix
 * like "R" matches all R1…Rn), the value, part number, footprint or library name.
 */
export function scorePart(part, ts) {
  if (!ts.length) return 0;
  const r = part.r.toLowerCase(), v = part.v.toLowerCase(), m = (part.m ?? "").toLowerCase(), f = part.f.toLowerCase(), x = (part.x ?? "").toLowerCase();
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
    else if (hasToken(m, t) || hasToken(v, t) || (x && hasToken(x, t))) s = 3;
    else if (hasToken(name, t)) s = 2;
    else if (hasToken(f, t)) s = 1;
    if (!s) return 0;
    total += s;
  }
  return total / ts.length;
}

/**
 * HTML of the chips for a search hit (the matching parts, each linking to the board with that part selected).
 * @param {{count: number, hits: object[]}} hit
 * @param {string} base  the project's viewer address
 * @param {(s: string) => string} esc  HTML escaping (attribute-safe)
 */
export function chipsHtml(hit, base, esc) {
  const shown = hit.hits.slice(0, 6);
  return (
    `<span class="muted">${hit.count} matching part${hit.count > 1 ? "s" : ""}:</span> ` +
    shown.map((x) => `<a class="tag part-hit" href="${esc(`${base}${base.includes("#") ? "&" : "#"}tab=pcb&sel=${encodeURIComponent(x.r)}`)}" title="${esc([x.v, x.m, x.f].filter(Boolean).join(" · "))}">${esc(x.r)}${x.v ? ` ${esc(x.v)}` : ""}</a>`).join(" ") +
    (hit.count > shown.length ? ` <span class="muted">+${hit.count - shown.length} more</span>` : "")
  );
}

/**
 * Search the indexed projects.
 * @param {{key: string}[]} projects  the projects to search (the gallery's, so only
 *   what the signed-in account and the local projects list; nothing else is read)
 * @param {Map<string, {r,v,f,m}[]>} index  parts per project key (`keyOf(project)` → parts)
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
    hits.sort((a, b) => b.score - a.score || collator.compare(a.part.r, b.part.r));
    out.push({ project, count: hits.length, score: hits[0].score, hits: hits.map((h) => h.part) });
  }
  return out.sort((a, b) => b.score - a.score || b.count - a.count || String(a.project.name).localeCompare(String(b.project.name)));
}

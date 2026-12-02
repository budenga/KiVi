// What a change means for the fab: the Gerber layers, drill hits per tool,
// component positions and board size KiCad's own exports (kicad-cli) give for
// two versions of a board. DOM-free; the diff page's "Fab" view feeds it the
// outputs of kicad_fab_outputs (src-tauri/src/kicad.rs).
//
// Changes use the diff page's shape: {kind, type: "fab", label, detail, rows?}.

import { summarize } from "../diff/sch-diff.js";

/** A position moves for the pick-and-place machine from this far (mm), or from this much rotation (degrees). */
export const MOVE_MM = 0.01;
export const ROTATE_DEG = 0.01;

/**
 * The Excellon drill file as hits per tool: `[{diameter (mm), plated: true|false|null, hits}]`
 * sorted by diameter. A slot (G85) counts as one hit. Units METRIC or INCH.
 */
export function parseDrill(text) {
  const tools = new Map(); // "T1" → {diameter, plated, hits}
  let inch = false;
  let plated = null;
  let current = null;
  for (const raw of String(text ?? "").split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    if (line.startsWith(";")) {
      const m = /TA\.AperFunction,(Plated|NonPlated)/i.exec(line);
      if (m) plated = m[1].toLowerCase() === "plated";
      continue;
    }
    if (/^INCH/i.test(line)) inch = true;
    else if (/^METRIC/i.test(line)) inch = false;
    const def = /^T(\d+)C([\d.]+)/.exec(line);
    if (def) {
      tools.set(`T${Number(def[1])}`, { diameter: Number(def[2]) * (inch ? 25.4 : 1), plated, hits: 0 });
      plated = null;
      continue;
    }
    const sel = /^T(\d+)$/.exec(line);
    if (sel) {
      current = tools.get(`T${Number(sel[1])}`) ?? null;
      continue;
    }
    if (current && /^[XY]/.test(line)) current.hits++;
  }
  // Tools with the same size and plating (a file with several tool numbers for one size) merge.
  const merged = new Map();
  for (const t of tools.values()) {
    const key = `${Math.round(t.diameter * 1000)}|${t.plated}`;
    const m = merged.get(key);
    if (m) m.hits += t.hits;
    else merged.set(key, { diameter: Math.round(t.diameter * 1000) / 1000, plated: t.plated, hits: t.hits });
  }
  return [...merged.values()].filter((t) => t.hits > 0).sort((a, b) => a.diameter - b.diameter || String(a.plated).localeCompare(String(b.plated)));
}

/** KiCad's CSV position file → `[{ref, value, package, x, y, rot, side}]`. */
export function parsePositions(csv) {
  const rows = [];
  const split = (line) => {
    const out = [];
    let cur = "";
    let q = false;
    for (let i = 0; i < line.length; i++) {
      const c = line[i];
      if (q) {
        if (c === '"' && line[i + 1] === '"') (cur += '"', i++);
        else if (c === '"') q = false;
        else cur += c;
      } else if (c === '"') q = true;
      else if (c === ",") (out.push(cur), (cur = ""));
      else cur += c;
    }
    out.push(cur);
    return out;
  };
  const lines = String(csv ?? "").split(/\r?\n/).filter((l) => l.trim());
  if (!lines.length) return rows;
  const head = split(lines[0]).map((h) => h.trim().toLowerCase());
  const col = (n) => head.indexOf(n);
  const [iRef, iVal, iPkg, iX, iY, iRot, iSide] = ["ref", "val", "package", "posx", "posy", "rot", "side"].map(col);
  for (const l of lines.slice(1)) {
    const f = split(l);
    if (!f[iRef]) continue;
    rows.push({ ref: f[iRef], value: f[iVal] ?? "", package: f[iPkg] ?? "", x: Number(f[iX]), y: Number(f[iY]), rot: Number(f[iRot]), side: f[iSide] ?? "" });
  }
  return rows;
}

/** The layer a Gerber file is, from its name: "proj-F_Cu.gbr" → "F_Cu" (the project's name `prefix` is cut off first). */
export function layerName(path, prefix = "") {
  let name = path.split("/").pop();
  if (prefix && name.startsWith(`${prefix}-`)) name = name.slice(prefix.length + 1);
  else if (name.includes("-")) name = name.slice(name.indexOf("-") + 1);
  return name.replace(/\.[A-Za-z0-9]+$/, "");
}

/**
 * Digest of kicad_fab_outputs for the comparison.
 * @param {{path: string, size: number, text: string|null, hash?: string}[]} outputs
 * @param {{name?: string, outline?: {w: number, h: number}|null}} [opts]  the project's name; the board's outline size (mm)
 */
export function summariseOutputs(outputs, opts = {}) {
  // Every plot except the job file: Protel extensions include .g1…gN for the inner copper layers.
  const gerbers = outputs.filter((o) => o.path.startsWith("gerbers/") && !/\.gbrjob$/i.test(o.path) && /\.(g[a-z0-9]{1,3}|gbr|gm\d+|gko)$/i.test(o.path));
  const layers = gerbers.map((o) => layerName(o.path, opts.name)).sort();
  // Per layer, a hash of the plot without its date: tells a layer whose artwork changed.
  const hashes = Object.fromEntries(gerbers.filter((o) => o.hash).map((o) => [layerName(o.path, opts.name), o.hash]));
  const drill = outputs.filter((o) => /\.drl$/i.test(o.path)).flatMap((o) => parseDrill(o.text));
  const pos = outputs.filter((o) => /positions?\.csv$/i.test(o.path)).flatMap((o) => parsePositions(o.text));
  // A drill file's hash catches what the per-tool counts can't: a hole moved, a slot lengthened.
  const drillHash = outputs.filter((o) => /\.drl$/i.test(o.path) && o.hash).map((o) => o.hash).sort().join("+");
  return { layers, hashes, drill, drillHash, pos, outline: opts.outline ?? null };
}

const mm = (v) => `${Math.round(v * 1000) / 1000} mm`;
const normAngle = (a) => ((((a % 360) + 540) % 360) - 180);
const drillLabel = (t) => `${mm(t.diameter)}${t.plated === true ? " plated" : t.plated === false ? " non-plated" : ""}`;

/**
 * @param {object|null} a  summariseOutputs() before (null: the board is new)
 * @param {object|null} b  after (null: removed)
 * @returns {{changes: object[], summary: object}}
 */
export function diffFab(a, b) {
  const changes = [];
  const add = (kind, label, detail, rows) => changes.push({ kind, type: "fab", label, detail, ...(rows && { rows }) });
  const A = a ?? { layers: [], drill: [], pos: [], outline: null };
  const B = b ?? { layers: [], drill: [], pos: [], outline: null };

  // Gerber layers.
  const la = new Set(A.layers), lb = new Set(B.layers);
  for (const l of B.layers) if (!la.has(l)) add("added", `Layer ${l}`, "Gerber layer added");
  for (const l of A.layers) if (!lb.has(l)) add("removed", `Layer ${l}`, "Gerber layer removed");
  // A layer in both whose plot differs (a track, a pad or a zone moved): the artwork the fab gets changed.
  for (const l of B.layers) if (la.has(l) && A.hashes?.[l] && B.hashes?.[l] && A.hashes[l] !== B.hashes[l]) add("modified", `Layer ${l}`, "Gerber artwork changed");

  // Drill hits per tool.
  const key = (t) => `${t.diameter}|${t.plated}`;
  const da = new Map(A.drill.map((t) => [key(t), t])), db = new Map(B.drill.map((t) => [key(t), t]));
  for (const [k, t] of db) {
    const o = da.get(k);
    if (!o) add("added", `Drill ${drillLabel(t)}`, `new tool, ${t.hits} hit${t.hits === 1 ? "" : "s"}`, [["hits", "—", String(t.hits)]]);
    else if (o.hits !== t.hits) add("modified", `Drill ${drillLabel(t)}`, `${o.hits} → ${t.hits} hits`, [["hits", String(o.hits), String(t.hits)]]);
  }
  for (const [k, t] of da) if (!db.has(k)) add("removed", `Drill ${drillLabel(t)}`, `tool no longer used (was ${t.hits} hit${t.hits === 1 ? "" : "s"})`, [["hits", String(t.hits), "—"]]);

  if (A.drillHash && B.drillHash && A.drillHash !== B.drillHash && !changes.some((c) => c.label.startsWith("Drill "))) add("modified", "Drill file", "hole positions or slots changed");

  // Components in the position file. A reference that appears twice (REF**, unannotated) is told apart by its order.
  const keyed = (rows) => {
    const seen = new Map();
    return new Map(rows.map((p) => [`${p.ref}${seen.set(p.ref, (seen.get(p.ref) ?? 0) + 1).get(p.ref) > 1 ? `#${seen.get(p.ref)}` : ""}`, p]));
  };
  const pa = keyed(A.pos), pb = keyed(B.pos);
  for (const [ref, p] of pb) {
    const o = pa.get(ref);
    if (!o) {
      add("added", ref, `${p.package || p.value} placed on ${p.side}`);
      continue;
    }
    const rows = [];
    const dist = Math.hypot(p.x - o.x, p.y - o.y);
    if (o.side !== p.side) rows.push(["side", o.side, p.side]);
    else if (dist > MOVE_MM) rows.push(["position", `${mm(o.x)}, ${mm(o.y)}`, `${mm(p.x)}, ${mm(p.y)} (${mm(dist)})`]);
    if (Math.abs(normAngle(p.rot - o.rot)) > ROTATE_DEG) rows.push(["rotation", `${o.rot}°`, `${p.rot}°`]);
    if (rows.length) add("modified", ref, rows.map(([k, x, y]) => `${k} ${x} → ${y}`).join("; "), rows);
  }
  for (const [ref, o] of pa) if (!pb.has(ref)) add("removed", ref, `${o.package || o.value} no longer placed`);

  // Board size.
  if (A.outline && B.outline && (Math.abs(A.outline.w - B.outline.w) > MOVE_MM || Math.abs(A.outline.h - B.outline.h) > MOVE_MM)) {
    const s = (o) => `${mm(o.w)} × ${mm(o.h)}`;
    add("modified", "Board outline", `${s(A.outline)} → ${s(B.outline)}`, [["size", s(A.outline), s(B.outline)]]);
  }
  return { changes, summary: summarize(changes) };
}

/** The size of the board's outline in mm from a loaded board (`{w, h}`), or null without an outline. */
export function outlineSize(outer) {
  if (!outer?.length) return null;
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const p of outer) (x0 = Math.min(x0, p.x), y0 = Math.min(y0, p.y), x1 = Math.max(x1, p.x), y1 = Math.max(y1, p.y));
  return { w: x1 - x0, h: y1 - y0 };
}

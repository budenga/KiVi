// Export fabrication package…: the viewer's button (index.html #export-fab). The page hands
// the project's KiCad files to Rust (kicad.rs kicad_export), which runs the linked KiCad's
// kicad-cli and writes one zip where the user chose: Gerbers, drill (+ map), positions, the
// BOM as the BOM tab has it, the schematic as PDF.

import { invoke, linkedKicad, GitRevSource } from "./tauri.js";
import { toast } from "../app/ui.js";
import { projectParts, extraColumns, groupParts, bomCsv } from "../bom/model.js";
import { collectProjectFiles, packageName } from "../fab/package.js";

/** Whether the package can be made for the open project: {ok, title} for the button. */
export function fabAction(entry) {
  const k = linkedKicad();
  if (!k) return { ok: false, title: "Link KiCad in Settings first" };
  if (!entry?.pcb) return { ok: false, title: "This project has no board to make Gerbers from" };
  return { ok: true, title: `Make the fabrication package with KiCad ${k.version}: Gerbers, drill, positions, BOM, schematic PDF (Shift-click to add a STEP model)` };
}

/** The version a package is of, for its name: a commit or branch of a forge source, a commit of a local copy, else the working files. */
function versionOf(source) {
  if (source instanceof GitRevSource) return source.rev;
  return source.sha ?? source.ref ?? "";
}

/** @param {object} app the viewer (main.js); `step`: add a STEP model of the board (slower) */
export async function exportFabPackage(app, { step = false } = {}) {
  const k = linkedKicad();
  const entry = app.entry;
  const { ok, title } = fabAction(entry);
  if (!ok) throw new Error(title);
  const dir = entry.dir ?? "";
  const rel = (p) => (p && dir ? p.slice(dir.length + 1) : p);
  if (exporting) return; // a second click while the first is running would write the same file twice
  exporting = true;
  try {
    const defaultName = packageName(entry.name ?? app.project?.name ?? "project", versionOf(app.source));
    toast("Making the fabrication package with KiCad…");
    const files = await collectProjectFiles(app.source, dir);
    const parts = app.project ? projectParts(app.project) : [];
    const extra = extraColumns(parts);
    const csv = parts.length ? bomCsv(groupParts(parts, extra).sort((a, b) => a.refs[0].localeCompare(b.refs[0], undefined, { numeric: true })), extra) : null;
    const summary = await invoke("kicad_export", { files, pcb: rel(entry.pcb), sch: entry.sch ? rel(entry.sch) : null, bomCsv: csv, step, defaultName });
    // Rust asks where to save (a page can't choose the path): null = the user cancelled.
    if (!summary) return toast("Cancelled");
    const warn = summary.warnings.length ? ` (${summary.warnings.join("; ")})` : "";
    toast(`Saved ${summary.files.length} files${warn}`, summary.warnings.length > 0);
  } finally {
    exporting = false;
  }
}

/** Set while a package is being made. */
let exporting = false;

// "Open in KiCad" for a project that isn't on this computer as working files: a GitHub/GitLab
// project, or an earlier commit of a local copy. The viewer already reads its files, so they are
// handed to Rust (kicad.rs kicad_open_copy), written to a copy in the app's cache and opened in
// the linked KiCad. One copy per repository, commit and project: opening it again reuses it, so
// edits made in KiCad stay; nothing goes back to the forge.

import { invoke, GitRevSource } from "./tauri.js";
import { toast, tokenFor } from "../app/ui.js";
import { collectProjectFiles } from "../fab/package.js";

/** Whether `source` is one a copy can be made of (a forge source, or a local copy at an earlier commit). */
export const canOpenCopy = (source) => !!source && (source instanceof GitRevSource || !!source.forge);

/** Where the copy comes from, for the button's title: "owner/repo at main", "my-board at 1a2b3c4". */
export function copyOrigin(source) {
  const v = (r) => (/^[0-9a-f]{40}$/i.test(r ?? "") ? r.slice(0, 7) : r);
  if (source instanceof GitRevSource) return `${source.label} at ${v(source.rev)}`;
  return `${source.owner}/${source.repo} at ${v(source.sha ?? source.ref) ?? "its default branch"}`;
}

/**
 * The commit the copy is of. A forge source opened at a branch has no SHA, so the branch's tip is asked
 * for (one request); if that fails, the branch name and the time are used, so a stale copy is never reused.
 */
async function versionOf(source) {
  if (source instanceof GitRevSource) return source.rev;
  if (source.sha) return source.sha;
  try {
    const [c] = await source.forge.commits(source.owner, source.repo, source.ref, 0, 1, tokenFor(source.forge));
    if (c?.sha) return c.sha;
  } catch {
    // offline or rate-limited: fall through
  }
  return `${source.ref ?? "default"}-${new Date().toISOString().slice(0, 16).replace(/\D/g, "")}`;
}

/** The copy's name (Rust turns anything unusual into "_"): forge, repository, commit and project. */
export function copyLabel(source, version, project) {
  const v = /^[0-9a-f]{40}$/i.test(version) ? version.slice(0, 12) : version;
  const stem = project.split("/").pop().replace(/\.kicad_pro$/i, "");
  const where = source instanceof GitRevSource ? `local-${source.label}` : `${source.forge.id}-${source.owner}-${source.repo}`;
  return `${where}-${v}-${stem}`;
}

let opening = false;

/** Open a copy of the viewer's project in the linked KiCad. */
export async function openCopyInKicad(app) {
  const entry = app.entry;
  const src = app.source;
  if (!entry?.pro || !canOpenCopy(src)) throw new Error("This project has no .kicad_pro file to open");
  if (opening) return;
  opening = true;
  try {
    const dir = entry.dir ?? "";
    const project = dir ? entry.pro.slice(dir.length + 1) : entry.pro;
    toast("Getting the project's files for KiCad…");
    const [files, version] = await Promise.all([collectProjectFiles(src, dir, { libraries: true }), versionOf(src)]);
    const r = await invoke("kicad_open_copy", { files, project, label: copyLabel(src, version, project) });
    const name = project.split("/").pop();
    toast(r.reused ? `Opening your copy of ${name} in KiCad (with any changes you made in it)` : `Opening a copy of ${name} in KiCad: changes you save stay in that copy, not on ${src.forge?.name ?? "the original"}`);
  } finally {
    opening = false;
  }
}

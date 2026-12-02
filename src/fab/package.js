// Fabrication package helpers (no DOM): the file name and the project files handed to kicad_export.

/** `KiVi_<project>_<ref-or-sha>.zip`; a SHA is cut to 7 characters, no version means the working files. */
export function packageName(project, version) {
  const clean = (s) => String(s).replace(/[^A-Za-z0-9._-]+/g, "_").replace(/^_+|_+$/g, "") || "project";
  const v = /^[0-9a-f]{40}$/i.test(version) ? version.slice(0, 7) : version || "working";
  return `KiVi_${clean(project)}_${clean(v)}.zip`;
}

/**
 * The KiCad files of the project in `dir` (the folder of its .kicad_pro, "" at the top), read from a source,
 * as {path relative to dir, text}. Design files and library tables only; with `libraries`, also the
 * project's own symbol and footprint libraries (.kicad_sym, .kicad_mod), for opening the project in KiCad.
 * @param {{list(): Promise<string[]>, readText(path: string): Promise<string>}} source
 */
export async function collectProjectFiles(source, dir, { libraries = false } = {}) {
  const inDir = (p) => (dir ? p.startsWith(`${dir}/`) : true);
  const kinds = libraries ? /\.kicad_(pro|sch|pcb|dru|wks|sym|mod)$/i : /\.kicad_(pro|sch|pcb|dru|wks)$/i;
  const wanted = (await source.list()).filter((p) => inDir(p) && (kinds.test(p) || /(^|\/)(sym|fp)-lib-table$/.test(p)));
  return Promise.all(wanted.map(async (p) => ({ path: dir ? p.slice(dir.length + 1) : p, text: await source.readText(p) })));
}

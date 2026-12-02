// ERC/DRC through the linked KiCad's kicad-cli (kicad.rs `kicad_check`), for the
// visual diff's Checks view (diff.js `attachChecks`; diff.js itself stays Tauri-free).

import { invoke, linkedKicad } from "./tauri.js";

/** @returns {{status: () => {ok: boolean, title: string, version?: string}, run: (kind: "erc"|"drc", files: {path: string, text: string}[], target: string) => Promise<string>}} */
export function checksApi() {
  return {
    status() {
      const k = linkedKicad();
      if (!k) return { ok: false, title: "Link KiCad in Settings first" };
      return { ok: true, title: `Runs with the linked KiCad ${k.version}`, version: k.version };
    },
    /** KiCad's global library tables, as text for the report cache key. */
    context: () => invoke("kicad_context"),
    run(kind, files, target) {
      const k = linkedKicad();
      if (!k) return Promise.reject(new Error("Link KiCad in Settings first"));
      return invoke("kicad_check", { files, kind, target });
    },
    /** Gerber layers, drill and position file of a board, for the diff page's fab outputs view (kicad_fab_outputs). */
    fabOutputs(files, pcb) {
      const k = linkedKicad();
      if (!k) return Promise.reject(new Error("Link KiCad in Settings first"));
      return invoke("kicad_fab_outputs", { files, pcb });
    },
  };
}

// Fab diff and package naming tests (gjs or Node), on kicad-cli 10.0.1 outputs of the pic_programmer demo
// (tests/fixtures/fab/: the board, and the same board with C1 moved 0.51 mm and rotated, three 1.1 mm pad drills at 1.15 mm).
//   gjs -m tests/fab.js        node tests/fab.js
import { readText, finish, testDir } from "./compat.js";
import { parseDrill, parsePositions, layerName, summariseOutputs, diffFab, outlineSize } from "../src/fab/diff.js";
import { packageName, collectProjectFiles } from "../src/fab/package.js";

let failures = 0;
const check = (cond, msg) => {
  print(`${cond ? "  ok  " : "  FAIL"} ${msg}`);
  if (!cond) failures++;
};
const dir = `${testDir()}/fixtures/fab/`;
const base = JSON.parse(readText(`${dir}pic_programmer-base.json`));
const head = JSON.parse(readText(`${dir}pic_programmer-head.json`));

const sa = summariseOutputs(base, { name: "pic_programmer" });
const sb = summariseOutputs(head, { name: "pic_programmer" });
check(sa.layers.join() === "F_Courtyard,bottom_layer,top_layer", `layers (${sa.layers})`);
check(layerName("proj-name-F_Cu.gbr", "proj-name") === "F_Cu" && layerName("x/a-In1_Cu.gbr") === "In1_Cu", "layer names");
check(sa.drill.length >= 5 && sa.drill.every((t) => t.hits > 0), `drill tools: ${sa.drill.map((t) => `${t.diameter}×${t.hits}`).join(" ")}`);
check(sa.drill.find((t) => t.diameter === 1.1)?.hits === 3, "1.1 mm tool has 3 hits");
check(sa.pos.length > 20 && sa.pos[0].ref === "JP1" && sa.pos[0].side === "bottom", `positions (${sa.pos.length})`);
check(parsePositions('Ref,Val,Package,PosX,PosY,Rot,Side\n"R1","10k, 1%","R ""x""",1,-2,90,top')[0].value === "10k, 1%", "CSV quoting");
check(parseDrill("M48\nINCH\nT1C0.03937\nT2C0.05\n%\nT1\nX1Y1\nX2Y2\nM30").length === 1 && parseDrill("M48\nINCH\nT1C0.03937\n%\nT1\nX1Y1\nX2Y2\nM30")[0].diameter === 1, "inch drill converts to mm, unused tools dropped");

// identical → nothing
let d = diffFab(sa, sa);
check(d.changes.length === 0, "same outputs: no changes");

// the edited board
d = diffFab(sa, sb);
const c1 = d.changes.find((c) => c.label === "C1");
check(c1 && c1.kind === "modified" && c1.rows.map((r) => r[0]).join() === "position,rotation", `C1 moved and rotated (${c1?.detail})`);
check(d.changes.filter((c) => c.label.startsWith("Drill")).length >= 2, `drill changes (${d.changes.filter((c) => c.label.startsWith("Drill")).map((c) => `${c.label}: ${c.detail}`).join(" | ")})`);
const tool = d.changes.find((c) => c.label === "Drill 1.15 mm plated");
check(tool && tool.kind === "added" && /3 hits/.test(tool.detail), "new 1.15 mm tool with 3 hits");
check(d.changes.find((c) => c.label === "Drill 1.1 mm plated")?.kind === "removed", "1.1 mm tool no longer used");
check(d.changes.every((c) => c.type === "fab") && d.summary.added + d.summary.modified + d.summary.removed === d.changes.length, "shape");

// synthetic: layers, outline, components added/removed, side change, tiny moves ignored
const mk = (o = {}) => ({ layers: ["F_Cu", "B_Cu"], drill: [], pos: [{ ref: "R1", value: "1k", package: "R_0603", x: 10, y: 10, rot: 0, side: "top" }, { ref: "R2", value: "1k", package: "R_0603", x: 20, y: 10, rot: 90, side: "top" }], outline: { w: 50, h: 40 }, ...o });
d = diffFab(mk(), mk({ layers: ["F_Cu", "In1_Cu", "B_Cu"], outline: { w: 50, h: 45 } }));
check(d.changes.length === 2 && d.changes.some((c) => c.label === "Layer In1_Cu" && c.kind === "added") && d.changes.some((c) => c.label === "Board outline" && /50 mm × 40 mm → 50 mm × 45 mm/.test(c.detail)), "layer added and outline resized");
d = diffFab(mk({ hashes: { F_Cu: "aa", B_Cu: "bb" } }), mk({ hashes: { F_Cu: "aa", B_Cu: "cc" } }));
check(d.changes.length === 1 && d.changes[0].label === "Layer B_Cu" && d.changes[0].kind === "modified", "a layer whose plot hash differs is modified");
d = diffFab(mk({ hashes: { F_Cu: "aa" } }), mk());
check(d.changes.length === 0, "no hash on a side: no claim");
const so = summariseOutputs([{ path: "gerbers/p-F_Cu.gbr", size: 1, text: null, hash: "01ab" }, { path: "gerbers/p-B_Cu.gbr", size: 1, text: null }], { name: "p" });
check(so.hashes.F_Cu === "01ab" && !("B_Cu" in so.hashes), "summary keeps the hashes it was given");
d = diffFab(mk(), mk({ layers: ["F_Cu"] }));
check(d.changes.length === 1 && d.changes[0].kind === "removed", "layer removed");
d = diffFab(mk(), mk({ pos: [{ ref: "R1", value: "1k", package: "R_0603", x: 10.005, y: 10, rot: 0.005, side: "top" }, { ref: "R3", value: "2k", package: "R_0603", x: 1, y: 1, rot: 0, side: "bottom" }] }));
check(d.changes.length === 2 && d.changes.find((c) => c.label === "R3").kind === "added" && d.changes.find((c) => c.label === "R2").kind === "removed", "R1 within tolerance, R3 added, R2 removed");
d = diffFab(mk(), mk({ pos: [{ ref: "R1", value: "1k", package: "R_0603", x: 10, y: 10, rot: 360, side: "top" }, { ref: "R2", value: "1k", package: "R_0603", x: 20, y: 10, rot: 90, side: "bottom" }] }));
check(d.changes.length === 1 && d.changes[0].label === "R2" && d.changes[0].rows[0][0] === "side", "360° = 0°, flipped side reported");
d = diffFab(null, mk());
check(d.changes.some((c) => c.kind === "added" && c.label === "R1"), "new board: everything added");
check(outlineSize([{ x: 0, y: 0 }, { x: 30, y: 5 }, { x: 10, y: 20 }]).w === 30 && outlineSize(null) === null, "outline size");

// package names and project files
check(packageName("my board", "v1.2") === "KiVi_my_board_v1.2.zip", "package name");
check(packageName("Báse/x", "1234567890abcdef1234567890abcdef12345678") === "KiVi_B_se_x_1234567.zip", "package name: odd characters, long sha");
check(packageName("p", "") === "KiVi_p_working.zip", "package name: working files");
const src = { list: async () => ["hw/a.kicad_pro", "hw/a.kicad_sch", "hw/sub/b.kicad_sch", "hw/a.kicad_pcb", "hw/a.step", "other/c.kicad_pro", "hw/fp-lib-table"], readText: async (p) => `T:${p}` };
const files = await collectProjectFiles(src, "hw");
check(files.map((f) => f.path).sort().join() === "a.kicad_pcb,a.kicad_pro,a.kicad_sch,fp-lib-table,sub/b.kicad_sch" && files[0].text.startsWith("T:hw/"), "project files, relative to the project folder, design files only");

print(failures ? `${failures} failed` : "all passed");
// Protel inner layers (.g1…) are layers; the job file is not. A drill file's hash catches a moved hole.
{
  const so = summariseOutputs([{ path: "gerbers/p-In1_Cu.g1", size: 1, text: null, hash: "aa" }, { path: "gerbers/p-F_Cu.gtl", size: 1, text: null, hash: "bb" }, { path: "gerbers/p-job.gbrjob", size: 1, text: null }, { path: "drill/p.drl", size: 1, text: "M48\n", hash: "d1" }], { name: "p" });
  check(so.layers.join() === "F_Cu,In1_Cu", `inner layers count: ${so.layers}`);
  const so2 = summariseOutputs([{ path: "drill/p.drl", size: 1, text: "M48\n", hash: "d2" }], { name: "p" });
  const d = diffFab({ ...so, layers: [], hashes: {} }, { ...so2, layers: [], hashes: {} });
  check(d.changes.length === 1 && d.changes[0].label === "Drill file", "a drill file that differs with the same tool counts is a change");
  const pos = (x) => [{ ref: "TP1", value: "", package: "", x, y: 1, rot: 0, side: "top" }, { ref: "TP1", value: "", package: "", x: 5, y: 5, rot: 0, side: "top" }];
  check(diffFab({ layers: [], drill: [], pos: pos(1), outline: null }, { layers: [], drill: [], pos: pos(9), outline: null }).changes.length === 1, "a duplicated reference still shows a move");
}

finish(failures);

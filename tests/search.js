// Part search: extraction from demo boards and matching/ranking (gjs or Node).
//   gjs -m tests/search.js        node tests/search.js
import { readText, kicadDemos, finish } from "./compat.js";
import { parsePcb } from "../src/pcb/model.js";
import { chipsHtml, extractParts, scorePart, searchProjects, terms } from "../src/search/parts.js";
import { escapeHtml } from "../src/app/ui.js";

let failures = 0;
const check = (cond, msg) => {
  print(`${cond ? "  ok  " : "  FAIL"} ${msg}`);
  if (!cond) failures++;
};

// ---- extraction on real boards ----
for (const [dir, file] of [["pic_programmer", "pic_programmer.kicad_pcb"], ["cm5_minima", "CM5_MINIMA_3.kicad_pcb"]]) {
  const pcb = parsePcb(readText(kicadDemos(`${dir}/${file}`)), file);
  const parts = extractParts(pcb);
  check(parts.length > 10, `${dir}: ${parts.length} parts`);
  check(parts.every((x) => x.r && typeof x.v === "string" && x.f.includes(":")), `${dir}: ref, value, library id on every part`);
  check(new Set(parts.map((x) => x.r)).size === parts.length, `${dir}: references unique`);
  const j = JSON.stringify(parts);
  check(j.length < 60 * parts.length + 2000 || j.length < 120 * parts.length, `${dir}: compact (${j.length} bytes)`);
  const idx = new Map([["k", parts]]);
  const first = parts[0];
  const res = searchProjects([{ key: "p", name: "x" }], idx, first.r, () => "k");
  check(res.length === 1 && res[0].hits[0].r === first.r, `${dir}: searching "${first.r}" finds it first`);
}
// MPN from footprint properties
{
  const parts = extractParts({ footprints: [{ reference: "U1", value: "X", libId: "A:B", attrs: [], properties: { MPN: " LM358 " } }, { reference: "", value: "", libId: "A:B", attrs: [], properties: {} }, { reference: "LOGO", libId: "A:L", attrs: ["board_only"], properties: {} }] });
  check(parts.length === 1 && parts[0].m === "LM358", "MPN read; unreferenced and board-only footprints skipped");
}

// ---- matching ----
const P = (r, v, f, m = "") => ({ r, v, f, m });
{
  const rs = [P("R1", "10k", "Resistor_SMD:R_0603_1608Metric"), P("R12", "4k7", "Resistor_SMD:R_0402_1005Metric"), P("RN1", "10k", "Resistor_SMD:R_Array"), P("U3", "LM358", "Package_SO:SOIC-8", "LM358DR")];
  const idx = new Map([["a", rs], ["b", [P("C1", "100n", "Capacitor_SMD:C_0603")]], ["c", [P("R5", "10k", "X:Y")]]]);
  const projects = [{ key: "pa", name: "alpha", id: "a" }, { key: "pb", name: "beta", id: "b" }, { key: "pc", name: "gamma", id: "c" }, { key: "pd", name: "not indexed", id: "d" }];
  const q = (s) => searchProjects(projects, idx, s, (p) => p.id);
  check(q("10k").map((r) => r.project.name).join() === "alpha,gamma" || q("10k").map((r) => r.project.name).join() === "gamma,alpha", "value search: only projects with a 10k");
  check(q("10k").find((r) => r.project.name === "alpha").count === 2, "alpha has two 10k parts");
  check(q("r").every((r) => r.project.name !== "beta"), "bare 'r' = resistor prefix, not capacitors");
  check(q("r").find((r) => r.project.name === "alpha").hits.map((h) => h.r).join() === "R1,R12", "'r' matches R1, R12 but not RN1");
  check(q("lm358dr")[0].hits[0].r === "U3", "MPN, case-insensitive");
  check(q("soic")[0].project.name === "alpha", "footprint library name");
  check(q("capacitor_smd")[0].project.name === "beta", "library id part");
  check(q("U3 10k").length === 0, "all terms must hit the same part");
  check(q("r1 10k")[0].hits.length === 1 && q("r1 10k")[0].hits[0].r === "R1", "ref + value on one part");
  check(q("").length === 0 && q("   ").length === 0, "blank query → nothing");
  check(q("zzz").length === 0, "no match");
  check(q("U3")[0].score > q("soic")[0].score, "exact reference outranks a footprint hit");
  check(scorePart(P("R1", "10k", "A:B"), terms("R1")) > scorePart(P("R10", "10k", "A:B"), terms("R1")), "exact ref beats prefix");
  // token boundaries
  const bounds = new Map([["x", [P("R1", "110k", "A:B"), P("R2", "4.10k", "A:B")]], ["y", [P("R3", "10k 1%", "A:B"), P("R4", "R_10k", "A:B")]]]);
  const bp = [{ key: "px", name: "x", id: "x" }, { key: "py", name: "y", id: "y" }];
  const br = searchProjects(bp, bounds, "10k", (p) => p.id);
  check(br.length === 1 && br[0].project.name === "y" && br[0].count === 2, "10k matches 10k 1% and R_10k but not 110k or 4.10k");
  // hostile values stay inert in the chips
  const evil = '"><img src=x onerror=alert(1)>';
  const html = chipsHtml({ count: 1, hits: [P(evil, evil, evil, evil)] }, `index.html#folder=${evil}`, escapeHtml);
  check(!/<img/.test(html) && !/"><img/.test(html) && html.includes("&lt;img") && html.includes("sel=%22%3E%3Cimg"), "hostile reference/value/footprint/base are escaped in chips");
  // only the gallery's projects are searched: an index entry whose project isn't listed never shows up
  check(q("10k").every((r) => r.project.id !== "d"), "projects not in the list are never returned");
}

print(failures ? `${failures} failed` : "all passed");
// Field names in any case, distributor numbers searchable, board-only parts with a part number kept
{
  const fp = (reference, properties, attrs = []) => ({ reference, value: "v", libId: "L:F", properties, attrs });
  const parts = extractParts({ footprints: [
    fp("D1", { MANUFACTURER_PART_NUMBER: "SS14", "LCSC Part": "C2480" }),
    fp("U1", { "mfr. no.": "ABC123" }),
    fp("J16", { MPN: "95157-440LF" }, ["smd", "board_only"]),
    fp("FID1", {}, ["board_only"]),
    fp("REF**", {}),
  ] });
  check(parts.find((p) => p.r === "D1")?.m === "SS14", "an upper-case field name is read");
  check(parts.find((p) => p.r === "U1")?.m === "ABC123", "'mfr. no.' is a part number field");
  check(parts.some((p) => p.r === "J16"), "a board-only footprint with a part number is a part");
  check(!parts.some((p) => p.r === "FID1" || p.r === "REF**"), "fiducials and REF** are not");
  check(searchProjects([{ key: "a" }], new Map([["a", parts]]), "C2480", (p) => p.key).length === 1, "an LCSC number finds the part");
}

finish(failures);

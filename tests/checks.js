// ERC/DRC report parsing and comparison (gjs or Node), on reports kicad-cli 10.0.1 wrote for the pic_programmer demo.
//   gjs -m tests/checks.js        node tests/checks.js
import { readText, finish, testDir } from "./compat.js";
import { parseReport, diffChecks, itemRef, itemNet, countBySeverity, decodeChecksComment } from "../src/checks/model.js";

let failures = 0;
const check = (cond, msg) => {
  print(`${cond ? "  ok  " : "  FAIL"} ${msg}`);
  if (!cond) failures++;
};
const dir = `${testDir()}/fixtures/checks/`;
const erc = JSON.parse(readText(`${dir}pic_programmer-erc.json`));
const drc = JSON.parse(readText(`${dir}pic_programmer-drc.json`));

const ev = parseReport(erc, "erc");
check(ev.length === 117, `ERC: 117 violations (${ev.length})`);
check(ev[0].severity === "error" && ev.at(-1).severity !== "error", "errors sort first");
check(ev.every((v) => v.kind === "erc" && v.sheet === "/" && v.type), "ERC violations carry type and sheet");
const dv = parseReport(drc, "drc");
check(dv.length === 15 && dv.filter((v) => v.group === "schematic_parity").length === 10, `DRC: 5 violations + 10 parity (${dv.length})`);
const parity = dv.find((v) => v.type === "net_conflict");
check(parity.items[0].ref === "JP1" || parity.items[0].ref === "Q3" || parity.items[0].ref, `pad item names its part (${parity.items[0].ref})`);
check(parity.items[0].net === "/pic_sockets/VCC_PIC", "pad item names its net");
check(itemRef("Footprint P3") === "P3" && itemRef("Symbol R5 Pin 1") == null || itemRef("Symbol R5 Pin 1") === "R5", "refs from descriptions");
check(itemRef("Pad 2 [/GND] of U12 on top_layer") === "U12" && itemNet("Pad 2 [/GND] of U12") === "/GND", "pad of U12 on /GND");
check(itemRef("Track [GND] on F.Cu, length 3 mm") === null, "no part in a track description");
const c = countBySeverity(ev);
check(c.error + c.warning + c.exclusion === ev.length, `severity counts ${JSON.stringify(c)}`);
check(parseReport({ sheets: [] }, "erc").length === 0 && parseReport({ violations: [] }, "drc").length === 0, "empty reports");
for (const bad of ["{}", "[]", '{"sheets":{}}']) {
  let threw = false;
  try { parseReport(bad, "erc"); } catch { threw = true; }
  check(threw, `an unexpected report shape is an error, not a clean board (${bad})`);
}

// identical → nothing new, nothing fixed
let d = diffChecks(ev, ev);
check(d.summary.added === 0 && d.summary.fixed === 0 && d.summary.unchanged === 117, "same report: all unchanged");

// one violation fixed, one new, one moved a little (positions tolerant), one with other words but the same place
const base = parseReport(erc, "erc");
const head = JSON.parse(JSON.stringify(base));
const fixed = head.splice(3, 1)[0];
const moved = head[10];
moved.items = moved.items.map((i) => ({ ...i, x: i.x + 0.2, y: i.y - 0.1 }));
const renamed = head[20];
renamed.items = renamed.items.map((i) => ({ ...i, description: i.description + " (renamed)" }));
head.push({ kind: "erc", severity: "error", type: "pin_not_connected", description: "Pin not connected", sheet: "/", group: "violations", items: [{ description: "Symbol U9 Pin 3", ref: "U9", net: null, x: 50, y: 60 }] });
d = diffChecks(base, head);
check(d.summary.added === 1 && d.added[0].type === "pin_not_connected", `one new (${d.summary.added})`);
check(d.summary.fixed === 1 && d.fixed[0].description === fixed.description, `one fixed (${d.summary.fixed})`);
check(d.summary.unchanged === 116, `moved and reworded stay unchanged (${d.summary.unchanged})`);

// a moved violation beyond the tolerance is fixed + new
const far = JSON.parse(JSON.stringify(base));
far[5].items = far[5].items.map((i) => ({ ...i, x: i.x + 5, description: "other " + i.description }));
d = diffChecks(base, far);
check(d.summary.added === 1 && d.summary.fixed === 1, "moved far = fixed + new");

// duplicates: two identical violations, one fixed
const two = [base[0], { ...base[0] }];
d = diffChecks(two, [base[0]]);
check(d.summary.fixed === 1 && d.summary.unchanged === 1 && d.summary.added === 0, "duplicates pair one by one");

// severity changes: an exclusion removed is new; an exclusion added is fixed, not new
{
  const mk = (severity, over = {}) => ({ kind: "drc", severity, type: "clearance", description: "d", sheet: null, group: "violations", items: [{ description: "Track", ref: null, net: null, x: 1, y: 2 }], ...over });
  let r = diffChecks([mk("exclusion")], [mk("error")]);
  check(r.summary.added === 1 && r.summary.fixed === 0, "an exclusion that was removed is a new violation");
  r = diffChecks([mk("error")], [mk("exclusion")]);
  check(r.summary.added === 0 && r.summary.fixed === 1, "an exclusion that was added is a fixed violation");
  r = diffChecks([mk("error", { items: [], description: "one" })], [mk("error", { items: [], description: "two" })]);
  check(r.summary.added === 1 && r.summary.fixed === 1, "violations without items aren't vacuously equal");
  const many = Array.from({ length: 3000 }, (_, i) => mk("error", { description: `d${i}`, items: [{ description: `T${i}`, ref: null, net: null, x: i, y: 0 }] }));
  const t0 = Date.now();
  r = diffChecks(many, many.map((v) => ({ ...v, items: v.items.map((it) => ({ ...it, description: it.description + "x" })) })));
  check(r.summary.unchanged === 3000 && Date.now() - t0 < 3000, `3000 reworded violations pair quickly (${Date.now() - t0} ms)`);
}

// DRC groups are not mixed up
const dh = JSON.parse(JSON.stringify(dv));
dh.find((v) => v.group === "schematic_parity").group = "violations";
d = diffChecks(dv, dh);
check(d.summary.added === 1 && d.summary.fixed === 1, "same type in another group is another violation");

// the CI comment's marker
{
  const body = 'x\n\n<sub>📍 KiVi · checks</sub>\n<!-- kivi:{"v":1,"type":"checks","drc":{"new":1,"fixed":0,"unchanged":3},"pins":[{"kind":"drc","severity":"error","type":"clearance","description":"d","x":1.5,"y":2},{"kind":"drc","x":null}]} -->';
  const c = decodeChecksComment(body);
  check(c && c.drc.new === 1 && c.pins.length === 1 && c.pins[0].x === 1.5, "CI comment marker decodes (pins without a position dropped)");
  check(decodeChecksComment('<!-- kivi:{"v":1,"type":"footprint","x":1,"y":2} -->') === null && decodeChecksComment("plain") === null && decodeChecksComment("<!-- kivi:{bad -->") === null, "other markers and junk are not checks");
}

print(failures ? `${failures} failed` : "all passed");

// KiCad 9/10 marks an excluded item with `excluded: true` and keeps its severity; ERC positions of KiCad 10 are mm/100;
// a rule set to "ignore" makes its violations vanish (silenced, not fixed); equal-looking violations pair by object uuid.
{
  const rep = (violations, extra = {}) => ({ kicad_version: "10.0.1", violations, unconnected_items: [], schematic_parity: [], ...extra });
  const vio = (o = {}) => ({ type: "via_dangling", severity: "warning", description: "Via is not connected", items: [{ description: "Via [GND] on F.Cu - B.Cu", pos: { x: 10, y: 10 }, uuid: "u1" }], ...o });
  const live = parseReport(rep([vio()]), "drc");
  const excl = parseReport(rep([vio({ excluded: true })]), "drc");
  check(excl[0].severity === "exclusion", "excluded: true reads as an exclusion");
  let r = diffChecks(live, excl);
  check(r.summary.added === 0 && r.summary.fixed === 1, "excluding a violation is a fix, not a new one");
  r = diffChecks(excl, live);
  check(r.summary.added === 1, "removing an exclusion makes it new");
  const erc = parseReport({ kicad_version: "10.0.1", sheets: [{ path: "/", violations: [{ type: "pin_not_connected", severity: "error", description: "x", items: [{ description: "Symbol R1 Pin 1", pos: { x: 0.5969, y: 0.3937 } }] }] }] }, "erc");
  check(Math.abs(erc[0].items[0].x - 59.69) < 1e-9, "KiCad 10 ERC positions are scaled to mm");
  const erc9 = parseReport({ kicad_version: "9.0.2", sheets: [{ path: "/", violations: [{ type: "t", severity: "error", description: "x", items: [{ description: "d", pos: { x: 5, y: 6 } }] }] }] }, "erc");
  check(erc9[0].items[0].x === 5, "other versions are left as they are");
  const gone = diffChecks(parseReport(rep([vio()]), "drc"), Object.assign([], { ignored: new Set(["via_dangling"]) }));
  check(gone.summary.fixed === 0, "a violation of an ignored rule isn't fixed");
  const two = (a, b) => [vio({ items: [{ description: "Via [GND]", pos: { x: 10, y: 10 }, uuid: a }] }), vio({ items: [{ description: "Via [GND]", pos: { x: 80, y: 40 }, uuid: b }] })];
  r = diffChecks(parseReport(rep([two("a", "b")[0]]), "drc"), parseReport(rep(two("a", "b")), "drc"));
  check(r.added.length === 1 && r.added[0].items[0].uuid === "b", "the new one of two look-alikes is the one on the new object");
}

finish(failures);

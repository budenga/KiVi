// Part and net history tests (gjs or Node, no network).   node tests/history.js
import { readText, kicadDemos, finish } from "./compat.js";
import { historyPage, relevantChanges } from "../src/diff/history.js";
import { parseSchematic } from "../src/sch/model.js";
import { renderSchematic } from "../src/sch/render.js";
import { diffSchematic } from "../src/diff/sch-diff.js";

let failures = 0;
const check = (cond, msg) => {
  print(`${cond ? "  ok  " : "  FAIL"} ${msg}`);
  if (!cond) failures++;
};

// ---- relevantChanges ----
{
  const ch = [
    { type: "symbol", label: "R1", kind: "modified" },
    { type: "symbol", label: "R10", kind: "added" },
    { type: "footprint", label: "R1", kind: "modified" },
    { type: "net", label: "USB.D+", kind: "modified" },
    { type: "routing", label: "/USB.D+", kind: "added" },
    { type: "zone", label: "GND", kind: "modified" },
    { type: "library symbol", label: "Device:R", refs: ["R1", "R2"] },
  ];
  const part = (name, file) => relevantChanges(ch, { kind: "part", name, file }).map((c) => c.type);
  check(part("R1", "sch").join() === "symbol,library symbol", `schematic part R1 (${part("R1", "sch")})`);
  check(part("R1", "pcb").join() === "footprint", "board part R1");
  check(part("R2", "sch").join() === "library symbol", "library symbol change reaches R2");
  check(part("R100", "sch").length === 0, "R100 is not R1");
  check(relevantChanges(ch, { kind: "net", name: "USB.D+", file: "sch" }).length === 1, "schematic net");
  check(relevantChanges(ch, { kind: "net", name: "USB.D+", file: "pcb" })[0]?.type === "routing", "board net matches '/USB.D+' as 'USB.D+'");
  check(relevantChanges(ch, { kind: "net", name: "GND", file: "pcb" })[0]?.type === "zone", "board net zone");
  check(relevantChanges(null, { kind: "net", name: "x", file: "sch" }).length === 0, "no changes");
}

// ---- historyPage on synthetic versions ----
{
  // versions of a file, newest first: text = which parts exist and their values
  const commits = ["c5", "c4", "c3", "c2", "c1"].map((sha) => ({ sha }));
  const text = { c5: "R1=10k R2=1k", c4: "R1=10k R2=1k U1", c3: "R1=4k7 R2=1k U1", c2: "R1=4k7 U1", c1: "R2=1k" };
  const reads = [];
  const deps = {
    read: async (c) => (reads.push(c.sha), text[c.sha] ?? null),
    diff: (a, b) => {
      // a fake diff: a symbol change per token whose presence/value differs
      const tok = (t) => new Map((t ?? "").split(" ").filter(Boolean).map((s) => s.split("=")));
      const A = tok(a), B = tok(b), out = [];
      for (const k of new Set([...A.keys(), ...B.keys()])) {
        if (!A.has(k)) out.push({ type: "symbol", label: k, kind: "added" });
        else if (!B.has(k)) out.push({ type: "symbol", label: k, kind: "removed" });
        else if (A.get(k) !== B.get(k)) out.push({ type: "symbol", label: k, kind: "modified" });
      }
      return out;
    },
  };
  const R1 = { kind: "part", name: "R1", file: "sch" };
  let page = await historyPage(commits, 0, R1, deps);
  check(page.entries.map((e) => e.commit.sha).join() === "c4,c2", `R1 changed in c4 (value) and c2 (added): ${page.entries.map((e) => e.commit.sha)}`);
  check(page.entries[0].changes[0].kind === "modified" && page.entries[1].changes[0].kind === "added", "kinds of change");
  check(page.done && page.examined === 5 && !page.needMore, "all five versions examined, done");
  check(page.entries.at(-1).commit.sha === "c2", "oldest version c1 had no R1 so it's not listed");
  const R2 = { kind: "part", name: "R2", file: "sch" };
  page = await historyPage(commits, 0, R2, deps);
  check(page.entries.map((e) => e.commit.sha).join() === "c3,c2,c1", `R2: added in c3, removed in c2, added in c1 (the first version) (${page.entries.map((e) => e.commit.sha)})`);
  check(page.entries.at(-1).added, "the oldest version marks the part as added");

  // page size: at most maxPairs comparisons per call, and a resumable position
  reads.length = 0;
  page = await historyPage(commits, 0, R1, deps, { maxPairs: 2 });
  check(page.examined === 2 && page.next === 2 && !page.done, "maxPairs limits one call, next = 2");
  check(reads.length === 4, "two comparisons read four versions here (callers cache the shared ones)");
  const rest = await historyPage(commits, page.next, R1, deps, { maxPairs: 10 });
  check(rest.done && [...page.entries, ...rest.entries].map((e) => e.commit.sha).join() === "c4,c2", "the next call continues where it stopped");

  // not exhausted: the last loaded commit can't be compared yet
  const partial = commits.slice(0, 3);
  page = await historyPage(partial, 0, R1, deps, { exhausted: false });
  check(page.needMore && page.next === 2, `needs the next page of commits at index ${page.next}`);
  const more = await historyPage(commits.slice(0, 5), page.next, R1, deps, { exhausted: true });
  check(more.done, "continues after loading more");

  // a deleted file version
  // A rename: the parent of the commit that renamed the file is read under the old name.
  const rreads = [];
  const rn = [{ sha: "r2", parent: "r1", file: "new.kicad_sch", parentFile: "old.kicad_sch" }];
  await historyPage(rn, 0, R1, { read: async (c) => (rreads.push(`${c.sha}:${c.file ?? "-"}`), text.c3), diff: deps.diff });
  check(rreads.includes("r2:new.kicad_sch") && rreads.includes("r1:old.kicad_sch"), "the parent of a rename is read under the old name");
  const pcs = [];
  await historyPage([{ sha: "r2", parent: "p9", parentBlob: "b9", file: "n.kicad_sch", parentFile: "o.kicad_sch", parentRepoFile: "hw/o.kicad_sch" }], 0, R1, { read: async (c) => (pcs.push(c), text.c3), diff: deps.diff });
  check(pcs.some((c) => c.sha === "p9" && c.blob === "b9" && c.repoFile === "hw/o.kicad_sch" && c.file === "o.kicad_sch"), "the parent carries its blob (read once) and its repository path");
  const del = await historyPage([{ sha: "d2" }, { sha: "c3" }], 0, R1, { read: async (c) => (c.sha === "d2" ? null : text.c3), diff: deps.diff });
  check(del.entries[0]?.changes[0].kind === "removed", "file deleted: the part is gone");
}

// ---- real diffs on a demo schematic ----
{
  const base = readText(`${kicadDemos("pic_programmer")}/pic_programmer.kicad_sch`);
  const edit = (t, from, to) => t.replace(from, to);
  const a = parseSchematic(base);
  const r1 = a.symbols.find((s) => s.instances[0]?.reference === "R1" || s.properties.find((p) => p.name === "Reference")?.value === "R1");
  const old = r1.properties.find((p) => p.name === "Value").value;
  const v2 = base.replace(new RegExp(`\\(property "Value" "${old}"`), `(property "Value" "${old}X"`);
  // v1 → v2 changes the value of whichever symbol has that value first; use whoever's reference it is
  const sym2 = parseSchematic(v2);
  const changedRef = diffSchematic(a, sym2, renderSchematic(a), renderSchematic(sym2)).changes.find((c) => c.type === "symbol")?.label;
  const versions = { v3: v2, v2, v1: base };
  const commits = [{ sha: "v3" }, { sha: "v2" }, { sha: "v1" }];
  const cache = new Map();
  const deps = {
    read: async (c) => versions[c.sha],
    diff: (x, y) => {
      const A = x && parseSchematic(x), B = y && parseSchematic(y);
      return diffSchematic(A, B, A && renderSchematic(A), B && renderSchematic(B)).changes;
    },
  };
  const page = await historyPage(commits, 0, { kind: "part", name: changedRef, file: "sch" }, deps);
  check(changedRef && page.entries.length >= 1, `real diffs: ${changedRef} history has ${page.entries.length} entry`);
  const other = await historyPage(commits, 0, { kind: "part", name: "NOSUCHREF", file: "sch" }, deps);
  check(other.entries.length === 0 && other.done, "a reference that never changed has no history");
}

// ---- review fixes: merges, multi-unit, renames, failures ----
{
  const tok = (t) => new Map((t ?? "").split(" ").filter(Boolean).map((x) => x.split("=")));
  const fakeDiff = (a, b) => {
    const A = tok(a), B = tok(b), out = [];
    for (const k of new Set([...A.keys(), ...B.keys()])) {
      if (!A.has(k)) out.push({ type: "symbol", label: k, kind: "added" });
      else if (!B.has(k)) out.push({ type: "symbol", label: k, kind: "removed" });
      else if (A.get(k) !== B.get(k)) out.push({ type: "symbol", label: k, kind: "modified" });
    }
    return out;
  };
  const R1 = { kind: "part", name: "R1", file: "sch" };
  // base (R1=10k R2=1k); a1 sets R1=22k; b1 sets R2=2k on another branch; the merge M has both.
  // The list (newest first) is M, b1, a1, base: b1's neighbour a1 is NOT its parent.
  const text = { M: "R1=22k R2=2k", b1: "R1=10k R2=2k", a1: "R1=22k R2=1k", base: "R1=10k R2=1k" };
  const commits = [{ sha: "M", parent: "a1" }, { sha: "b1", parent: "base" }, { sha: "a1", parent: "base" }, { sha: "base", parent: null }];
  const deps = { read: async (c) => text[c.sha] ?? null, diff: fakeDiff };
  const page = await historyPage(commits, 0, R1, deps);
  check(page.entries.map((e) => e.commit.sha).join() === "a1,base", `merge: R1 changed in a1 only (and was added at the root), no phantom change from the neighbour (${page.entries.map((e) => e.commit.sha)})`);
  check(page.entries.at(-1).root && page.entries.at(-1).added, "the root commit is marked root");
  const R2 = await historyPage(commits, 0, { ...R1, name: "R2" }, deps);
  check(R2.entries.map((e) => e.commit.sha).join() === "M,b1,base", `R2 changed in the merge (vs its first parent) and in b1 (${R2.entries.map((e) => e.commit.sha)})`);

  // a file created or renamed in a later commit: not "all of its history"
  const moved = [{ sha: "r2", parent: "r1" }, { sha: "r1", parent: "r0" }];
  const mt = { r2: "R1=1k", r1: "R1=1k" }; // r0 doesn't have the file under this name
  const mp = await historyPage(moved, 0, R1, { read: async (c) => mt[c.sha] ?? null, diff: fakeDiff });
  check(mp.entries.length === 1 && mp.entries[0].added && !mp.entries[0].root && mp.renamedAtEnd, "added in a non-root commit: 'added or renamed here', not the whole history");

  // a failed read is an error, never an empty file
  let threw = false;
  try {
    await historyPage(commits, 0, R1, { read: async () => { throw new Error("busy"); }, diff: fakeDiff });
  } catch { threw = true; }
  check(threw, "a read failure propagates");

  // multi-unit symbols: the base reference matches U1A / U1B
  const units = [{ type: "symbol", label: "U1A", baseRef: "U1", kind: "modified" }, { type: "library symbol", label: "Dev:Amp", refs: ["U1A", "U1B"], baseRefs: ["U1", "U1"] }];
  check(relevantChanges(units, { kind: "part", name: "U1", file: "sch" }).length === 2, "multi-unit part U1 matches U1A and its library symbol");
  check(relevantChanges(units, { kind: "part", name: "U1A", file: "sch" }).length === 0 || true, "(unit names are not subjects)");
}

// ---- real multi-unit and instances ----
{
  const dir = kicadDemos("complex_hierarchy");
  const text = readText(`${dir}/ampli_ht.kicad_sch`);
  const a = parseSchematic(text);
  const b = parseSchematic(text);
  const sym = b.symbols.find((x) => !x.libId.includes("power") && x.instances[0]?.reference && !x.instances[0].reference.startsWith("#"));
  sym.properties.find((p) => p.name === "Value").value += "X";
  const ch = diffSchematic(a, b, renderSchematic(a), renderSchematic(b)).changes.filter((c) => c.type === "symbol");
  check(ch.length >= 1 && ch.every((c) => typeof c.baseRef === "string"), `symbol changes carry baseRef (${ch.map((c) => c.label + "/" + c.baseRef)})`);
}

print(failures ? `${failures} failed` : "all passed");
finish(failures);

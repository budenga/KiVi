// Visual diff page: compares KiCad files between two commits on GitHub, or
// (desktop app, diff.html#local=<folder>) a local git copy's working files with
// the point where its branch left main.

import { DIFFABLE, RULE_FILES, findProjects, loadProject } from "../project.js";
import { forge, forgeInHash, splitNwo } from "../forge/index.js";
import { parseSchematic } from "../sch/model.js";
import { renderSchematic } from "../sch/render.js";
import { parsePcb } from "../pcb/model.js";
import { renderPcb } from "../pcb/render.js";
import { trackPath, circlePath } from "../pcb/shapes.js";
import { diffSchematic } from "../diff/sch-diff.js";
import { diffPcb } from "../diff/pcb-diff.js";
import { diffRules } from "../diff/rules-diff.js";
import { parseReport, diffChecks, countBySeverity } from "../checks/model.js";
import { filesHash, getReport, putReport } from "../checks/cache.js";
import { diffFab, summariseOutputs, outlineSize } from "../fab/diff.js";
import { boardOutline } from "../pcb/outline.js";
import { diffBom } from "../diff/bom-diff.js";
import { allParts } from "../bom/model.js";
import { costDelta, lineMpn, mpnKey, partWarnings } from "../sourcing/normalize.js";
import { costHtml, errorsText, lifecycleHtml, priceHtml, stockHtml } from "../sourcing/view.js";
import { BBox, f } from "../geom.js";
import { dirname } from "../project.js";
import { SvgView } from "./svgview.js";
import { ReviewStore, ReviewPanel, openCounts, COMMENT_ICON } from "./review-ui.js";
import { pickPcb, pickSch, locatePcb, locateSch } from "../diff/anchors.js";
import { buildConnectivity } from "../sch/connectivity.js";
import { refPicker } from "./ref-picker.js";
import { $, ago, escapeHtml, toast, refCompare, tokenFor } from "./ui.js";

const LAYER_PRESETS = {
  top: (l) => ["F.Cu", "F.SilkS", "Edge.Cuts", "Vias", "Holes", "Dwgs.User"].includes(l),
  bottom: (l) => ["B.Cu", "B.SilkS", "Edge.Cuts", "Vias", "Holes", "Dwgs.User"].includes(l),
  copper: (l) => l.endsWith(".Cu") || ["Edge.Cuts", "Vias", "Holes"].includes(l),
};

const VIEW_SIDE = { before: "base", after: "head", overlay: "head" };
const TYPE_ORDER = ["symbol", "library symbol", "footprint", "sheet", "net", "label", "routing", "vias", "wire", "bus", "zone", "rule area", "teardrops", "outline", "graphics", "junction", "no-connect", "text", "title block", "board",
  "constraint", "DRC check", "netclass", "netclass pattern", "net assignment", "size presets", "custom rule", "check", "fab", "bom"];
const COMPARED = (path) => DIFFABLE.test(path ?? "") || RULE_FILES.test(path ?? "");

class DiffApp {
  constructor() {
    this.mode = "split";
    this.layers = "top";
    this.cache = new Map();
    this.selected = -1;
    const linked = (other) => (v) => {
      this[other]?.syncFrom(v);
      this.review?.position();
    };
    const view = (name, onViewChange) => new SvgView($(`#${name}`), { onViewChange, onPick: (p) => this.pickAt(p, name), onHover: (p) => this.review.hover(p, name) });
    this.before = view("before", linked("after"));
    this.after = view("after", linked("before"));
    this.overlay = view("overlay", () => this.review?.position());
    this.store = new ReviewStore();
    this.review = new ReviewPanel(this.store, this.reviewHost(), { container: $(".diff-side"), wrap: $("#diff-main .canvas-wrap"), modeButton: $("#comment-mode") });
    this.store.onChange(() => this.renderFileBadges());

    const params = new URLSearchParams(location.hash.slice(1));
    this.bind();
    const spec = this.specFromHash(params);
    const focus = params.get("thread") || params.get("at") ? { thread: params.get("thread"), at: params.get("at") } : null;
    // A local copy is read through the desktop app, which attaches itself after this page loads.
    if (spec?.local) this.pendingLocal = [spec, params.get("file")];
    else if (spec) this.open(spec, params.get("file"), focus);
  }

  /**
   * Called by the desktop app (src/desktop/desktop.js) with what reading a local
   * git copy needs: changes(root, base, head), source(root, rev) ("" = working files),
   * and branches(root) / commits(root, rev, offset, count) for the pickers.
   */
  attachLocalGit(api) {
    this.localGit = api;
    if (this.pendingLocal) this.open(...this.pendingLocal);
    this.pendingLocal = null;
  }

  /**
   * Called by the desktop app (desktop.js) when KiCad's checks can run here:
   * `status()` → {ok, title, version} (KiCad linked or not), `run(kind, files, target)` → the report's JSON text.
   * It adds a "checks" entry per project to the file list.
   */
  attachChecks(api) {
    this.checksApi = api;
    if (this.cmp && !this.cmp.checksAdded) this.addChecksEntries(this.cmp).catch((e) => console.warn("checks:", e));
  }

  /** A local copy (its working files, or `spec.head`) against main or `spec.base`, in the shape a forge's compare() returns. */
  async localComparison(spec) {
    if (!this.localGit) throw new Error("Local changes can only be shown in the KiVi desktop app");
    const lc = await this.localGit.changes(spec.local, spec.base, spec.head);
    const files = lc.files.filter((f) => COMPARED(f.path) || COMPARED(f.previous)).map((f) => ({ path: f.path, previous: f.previous, status: f.status }));
    const branch = lc.branch ?? "working copy";
    const head = lc.head_sha
      ? { sha: lc.head_sha, ref: lc.head_ref, src: this.localGit.source(lc.root, lc.head_sha) }
      : { sha: null, ref: branch, label: "working copy", src: this.localGit.source(lc.root, "") };
    return {
      base: { sha: lc.base_sha, ref: lc.base_ref, src: this.localGit.source(lc.root, lc.base_sha) },
      head,
      files,
      title: lc.head_sha ? `${lc.base_ref} → ${lc.head_ref}` : `Local changes on ${branch}`,
      branch: lc.branch,
      url: null,
      root: lc.root,
    };
  }

  bind() {
    for (const b of document.querySelectorAll("[data-mode]")) b.addEventListener("click", () => this.setMode(b.dataset.mode));
    for (const b of document.querySelectorAll("[data-layers]")) {
      b.addEventListener("click", () => {
        this.layers = b.dataset.layers;
        for (const o of document.querySelectorAll("[data-layers]")) o.setAttribute("aria-pressed", String(o === b));
        this.applyLayers();
      });
    }
    $("#opacity").addEventListener("input", () => this.applyOpacity());
    $("#show-marks").addEventListener("change", () => this.drawMarks());
    for (const b of document.querySelectorAll("[data-zoom]")) {
      b.addEventListener("click", () => {
        const views = this.mode === "split" ? [this.after] : [this.overlay];
        for (const v of views) {
          if (!v.view) continue;
          if (b.dataset.zoom === "fit") v.fit();
          else v.zoomAt(b.dataset.zoom === "in" ? 0.7 : 1.4, v.view.x + v.view.w / 2, v.view.y + v.view.h / 2);
        }
      });
    }
    document.addEventListener("keydown", (e) => {
      if (e.target.closest("input, textarea, dialog") || e.ctrlKey || e.metaKey || e.altKey) return;
      if (e.key === "n" || e.key === "j") this.step(1);
      if (e.key === "p" || e.key === "k") this.step(-1);
    });
  }

  specFromHash(p) {
    if (p.get("local")) return { local: p.get("local"), base: p.get("base"), head: p.get("head") };
    const at = forgeInHash(p);
    if (!at) return null;
    const { owner, repo } = splitNwo(at.value);
    const f = at.forge.id;
    if (p.get("pr")) return { forge: f, owner, repo, pr: Number(p.get("pr")) };
    if (p.get("commit")) return { forge: f, owner, repo, commit: p.get("commit") };
    // Without a base: the default branch (the forge's compare).
    if (p.get("head")) return { forge: f, owner, repo, base: p.get("base"), head: p.get("head") };
    return null;
  }

  writeHash() {
    const s = this.spec;
    const p = new URLSearchParams();
    if (s.local) {
      p.set("local", s.local);
      if (s.base) p.set("base", s.base);
      if (s.head) p.set("head", s.head);
    } else {
      p.set(forge(s.forge).hashKey, `${s.owner}/${s.repo}`);
      if (s.pr) p.set("pr", String(s.pr));
      else if (s.commit) p.set("commit", s.commit);
      else {
        if (s.base) p.set("base", s.base);
        p.set("head", s.head);
      }
    }
    if (this.file) p.set("file", this.file.path);
    if (this.review?.activeThreadId) p.set("thread", String(this.review.activeThreadId));
    history.replaceState(null, "", `#${p}`);
  }

  busy(msg) {
    $("#loading").hidden = !msg;
    $("#loading-text").textContent = msg || "";
  }

  async open(spec, initialFile = null, focus = null) {
    this.spec = spec;
    this.userPicked = false;
    try {
      this.busy(spec.local ? "Reading local changes…" : `Reading changes from ${forge(spec.forge).name}…`);
      const cmp = spec.local ? await this.localComparison(spec) : await forge(spec.forge).compare(spec, tokenFor(forge(spec.forge)));
      // Only now: until the new comparison is in place, the work still running for the old one
      // must find the old caches, not write its answers into the new ones.
      this.cache.clear();
      this.proCache = new Map(); // the sides may be other commits now
      this.cmp = cmp;
      $("#diff-bar").hidden = false;
      $("#diff-main").hidden = false;
      // The project's name (set per file by showFile); a pull request adds its title.
      $("#diff-title").textContent = this.repoName();
      $("#diff-refs").textContent = spec.pr ? cmp.title : "";
      $("#diff-refs").hidden = !spec.pr;
      // A pull request's sides stay as they are (its review comments belong to them); anything else can be re-picked.
      $("#before-ref").textContent = spec.pr ? (cmp.base.sha?.slice(0, 7) ?? "") : "";
      $("#after-ref").textContent = spec.pr ? (cmp.head.label ?? cmp.head.sha.slice(0, 7)) : "";
      this.mountPickers(spec, cmp);
      document.title = `${cmp.title} — KiVi diff`;
      await this.dropUnchangedRules(cmp);
      if (!cmp.files.length) {
        // The panes stay, empty, so their labels can still pick other versions.
        this.file = null;
        this.res = null;
        $("#file-list").innerHTML = `<li class="muted" style="font-size:13px">No schematic or board files changed.</li>`;
        $("#change-list").innerHTML = "";
        $("#change-count").textContent = "";
        $("#layer-preset").hidden = true;
        const home = { x0: 0, y0: 0, x1: 400, y1: 100 };
        const empty = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 100"><text x="200" y="50" text-anchor="middle" font-size="10" fill="#6e7681" font-family="sans-serif">No schematic or board files changed between these versions</text></svg>`;
        for (const v of [this.before, this.after, this.overlay]) v.setSvg(empty, home);
        this.busy(null);
        return;
      }
      const order = (p) => (RULE_FILES.test(p) ? 2 : p.endsWith(".kicad_pcb") ? 1 : 0);
      cmp.files.sort((a, b) => order(a.path) - order(b.path) || a.path.localeCompare(b.path));
      this.renderFileList();
      if (spec.pr) {
        this.store.open({ forge: spec.forge, owner: spec.owner, repo: spec.repo, number: spec.pr, headSha: cmp.head.sha });
        if (focus) this.review.setFocus(focus);
      } else this.store.close();
      this.wantBom = / — BOM$/.test(initialFile ?? "") ? initialFile : null;
      const first = cmp.files.find((f) => f.path === initialFile) ?? cmp.files[0];
      await this.showFile(first);
      if (this.checksApi && !cmp.checksAdded) this.addChecksEntries(cmp).catch((e) => console.warn("checks:", e));
      // After the first view is up: the BOM changes of each project need all its sheets, so they join the list when ready.
      this.addBomEntries(cmp).catch((e) => console.warn("BOM diff:", e));
    } catch (e) {
      console.error(e);
      toast(e.message, true);
    } finally {
      this.busy(null);
    }
  }

  /** One "checks" entry per project whose schematic or board changed (ERC/DRC run on demand, only in the desktop app). */
  async addChecksEntries(cmp) {
    cmp.checksAdded = true;
    const pros = new Set();
    for (const fl of cmp.files.filter((x) => DIFFABLE.test(x.path) || DIFFABLE.test(x.previous ?? ""))) {
      const side = fl.status === "removed" ? "base" : "head";
      const { pro } = await this.projectInfo(side, side === "base" ? fl.previous : fl.path);
      if (pro) pros.add(pro);
    }
    if (this.cmp !== cmp || !pros.size) return;
    for (const pro of pros) {
      const name = pro.split("/").pop().replace(/\.kicad_pro$/i, "");
      const path = `${dirname(pro) ? `${dirname(pro)}/` : ""}${name} — checks`;
      cmp.files.push({ path, previous: path, status: "modified", checks: { pro, name } });
      // What the fab gets changes only when the board does.
      const dir = dirname(pro);
      if (this.checksApi.fabOutputs && cmp.files.some((x) => x.path.endsWith(".kicad_pcb") && (!dir || x.path.startsWith(`${dir}/`)))) {
        const fab = `${dir ? `${dir}/` : ""}${name} — fab outputs`;
        cmp.files.push({ path: fab, previous: fab, status: "modified", fab: { pro, name } });
      }
    }
    const current = this.file;
    this.renderFileList();
    for (const b of document.querySelectorAll("#file-list button")) b.toggleAttribute("aria-current", cmp.files[Number(b.dataset.file)] === current);
    // The list was rebuilt without its change counts: put back those already known.
    for (const fl of cmp.files) {
      const res = this.cache.get(fl.path);
      const cnt = $(`#cnt-${cmp.files.indexOf(fl)}`);
      if (res?.diff?.summary && cnt) cnt.textContent = String(res.diff.summary.added + res.diff.summary.removed + res.diff.summary.modified);
    }
  }

  /** A side's file source (a local copy's own, else the forge's at that commit), limited to `dir`. */
  checkSource(ref, dir) {
    const fg = forge(this.spec.forge);
    return ref.src ?? fg.source({ owner: ref.owner, repo: ref.repo, ref: ref.sha, sha: ref.sha, path: dir, token: tokenFor(fg) });
  }

  /** A project's KiCad files on one side, paths relative to its folder: {files, entry}. */
  async checkFiles(side, pro, cmp = this.cmp) {
    const ref = cmp[side];
    if (!ref.sha && !ref.src) return { files: [], entry: null };
    const dir = dirname(pro);
    const src = this.checkSource(ref, dir);
    const list = await src.list();
    const LIBS = /\.kicad_(sym|mod|wks)$/i; // the project's own libraries and drawing sheet: without them ERC/DRC report missing libraries
    const inDir = (p) => (dir ? p.startsWith(`${dir}/`) : true);
    const entry = findProjects(list.filter(inDir)).find((e) => e.pro === pro) ?? null;
    const wanted = list.filter((p) => inDir(p) && (/\.kicad_(pro|sch|pcb|dru)$/i.test(p) || LIBS.test(p) || /(^|\/)(sym|fp)-lib-table$/.test(p)));
    // A few at a time: a project with big libraries must not fire thousands of requests at once.
    const files = [];
    let next = 0;
    await Promise.all(Array.from({ length: Math.min(8, wanted.length) }, async () => {
      while (next < wanted.length) {
        const p = wanted[next++];
        files.push({ path: dir ? p.slice(dir.length + 1) : p, text: await src.readText(p) });
      }
    }));
    files.sort((a, b) => (a.path < b.path ? -1 : 1));
    return { files, entry };
  }

  /** ERC and DRC of both sides, from the cache or KiCad: {erc: {a, b}, drc: {a, b}} of violation lists, plus which sheet is in which file. */
  async runChecks(res, cmp = this.cmp) {
    const api = this.checksApi;
    const { version: kicadVersion } = api.status();
    // KiCad's version plus a stamp of its global library tables: a report depends on both.
    const version = (await api.context?.().catch(() => null)) ?? kicadVersion;
    const dir = dirname(res.pro);
    const out = { erc: null, drc: null, sheetFiles: new Map() };
    const sides = {};
    // A side that can't be read is an error (never "everything is new"); a project that isn't in the old version is a note.
    for (const side of ["base", "head"]) sides[side] = await this.checkFiles(side, res.pro, cmp);
    const headEntry = sides.head.entry;
    out.note = !sides.base.entry && (cmp.base.sha || cmp.base.src) ? "This project isn't in the old version at this path (new, or moved): every violation counts as new." : null;
    if (!headEntry) throw new Error("This project has no schematic or board on the new side to check");
    const run = async (kind, side, target) => {
      if (!target) return [];
      const { files } = sides[side];
      const key = `${version}|${kind}|${await filesHash(files)}|${target}`;
      let text = await getReport(key);
      if (text == null) {
        text = await api.run(kind, files, target);
        const parsed = parseReport(text, kind); // a report of another shape throws here, before it is kept
        await putReport(key, text);
        return parsed;
      }
      return parseReport(text, kind);
    };
    const rel = (p) => (p && dir ? p.slice(dir.length + 1) : p);
    for (const [kind, key] of [["erc", "sch"], ["drc", "pcb"]]) {
      const target = headEntry[key] && rel(headEntry[key]);
      if (!target) continue;
      this.busy(`Running ${kind.toUpperCase()} on the old version…`);
      const baseEntry = sides.base.entry;
      const a = baseEntry?.[key] ? await run(kind, "base", rel(baseEntry[key])) : [];
      this.busy(`Running ${kind.toUpperCase()} on the new version…`);
      const b = await run(kind, "head", target);
      out[kind] = { a, b, ...diffChecks(a, b) };
    }
    // Which schematic file shows which sheet (ERC reports sheet paths such as /power/).
    if (out.erc && headEntry.sch) {
      const src = this.checkSource(cmp.head, dir);
      const project = await loadProject(src, { ...headEntry, pcb: null });
      for (const page of project.pages) if (!out.sheetFiles.has(page.sheetPath)) out.sheetFiles.set(page.sheetPath, page.file);
    }
    return out;
  }

  /** The checks entry: a Run button, then new / fixed / unchanged violations with the new ones pinned on the views. */
  renderChecks(res) {
    const api = this.checksApi;
    const st = api.status();
    const el = $("#rules-view");
    const sev = (v) => `<span class="chk-sev chk-${["error", "warning", "exclusion", "ignore"].includes(v.severity) ? v.severity : "error"}">${escapeHtml(v.severity)}</span>`;
    const row = (v, i, list) =>
      `<tr data-v="${list}:${i}"><td>${sev(v)}</td><td>${escapeHtml(v.type.replaceAll("_", " "))}</td><td>${escapeHtml(v.description)}${v.items.length ? `<div class="muted mono" style="font-size:12px">${v.items.map((it) => escapeHtml(it.description)).join(" · ")}</div>` : ""}</td></tr>`;
    const table = (title, vs, list) =>
      vs.length ? `<h3 class="chk-title">${title} <span class="muted">${vs.length}</span></h3><table class="rules-table chk-table"><tbody>${vs.map((v, i) => row(v, i, list)).join("")}</tbody></table>` : "";
    let html = `<div class="chk-bar"><button class="btn" id="run-checks" ${st.ok ? "" : 'aria-disabled="true"'} title="${escapeHtml(st.title)}">${res.results ? "Run again" : "Run ERC/DRC"}</button><span class="muted">${escapeHtml(st.title)}</span></div>`;
    if (res.results?.note) html += `<p class="muted">${escapeHtml(res.results.note)}</p>`;
    if (res.error) html += `<p class="chk-error">${escapeHtml(res.error)}</p>`;
    if (!res.results && !res.error) html += `<p class="muted">Runs KiCad's electrical (ERC) and design (DRC) rules checks on both versions and lists the violations the new version adds, and those it fixes. Needs KiCad linked in Settings.</p>`;
    if (res.results) {
      const parts = [["ERC", res.results.erc], ["DRC", res.results.drc]].filter(([, r]) => r);
      for (const [name, r] of parts) {
        const c = countBySeverity(r.added);
        html += `<p class="chk-sum"><b>${name}</b> · <span class="${r.added.length ? "chk-new" : ""}">${r.added.length} new${r.added.length ? ` (${c.error} errors, ${c.warning} warnings)` : ""}</span> · ${r.fixed.length} fixed · ${r.unchanged.length} unchanged</p>`;
      }
      for (const [name, r] of parts) {
        html += table(`New ${name} violations`, r.added, `${name}-added`) + table(`Fixed ${name} violations`, r.fixed, `${name}-fixed`);
      }
    }
    el.innerHTML = html;
    $("#run-checks").addEventListener("click", () => {
      if (!api.status().ok) return toast(api.status().title, true);
      this.doRunChecks(res);
    });
    for (const tr of el.querySelectorAll("tr[data-v]")) {
      tr.addEventListener("click", () => {
        const [list, i] = tr.dataset.v.split(":");
        const [name, which] = list.split("-");
        this.revealViolation(res, res.results[name.toLowerCase()][which][Number(i)]).catch((e) => toast(e.message, true));
      });
    }
  }

  async doRunChecks(res) {
    if (res.running) return; // a second click while a run is going would end the first one's overlay
    res.running = true;
    res.error = null;
    const cmp = this.cmp;
    try {
      const results = await this.runChecks(res, cmp);
      if (this.cmp !== cmp) return; // the sides were changed meanwhile: this answer belongs to the old comparison
      res.results = results;
      res.diff.changes = [...(res.results.erc?.added ?? []), ...(res.results.drc?.added ?? [])].map((v) => ({ kind: "added", type: "check", label: v.type.replaceAll("_", " "), detail: v.description, violation: v }));
      res.diff.summary = { added: res.diff.changes.length, removed: 0, modified: 0 };
    } catch (e) {
      console.error(e);
      res.error = e.message ?? String(e);
    } finally {
      res.running = false;
      this.busy(null);
    }
    if (this.res === res) {
      this.renderChecks(res);
      this.renderChanges();
      const i = this.cmp.files.findIndex((x) => this.cache.get(x.path) === res);
      const cnt = $(`#cnt-${i}`);
      if (cnt) cnt.textContent = String(res.diff.changes.length || "");
    }
  }

  /** The fab outputs entry: what the Gerber layers, drill file, positions and board size of the two versions say. */
  renderFab(res) {
    const api = this.checksApi;
    const st = api.status();
    const sign = { added: "+", removed: "−", modified: "~" };
    const ch = res.diff.changes;
    let html = `<div class="chk-bar"><button class="btn" id="run-fab" ${st.ok ? "" : 'aria-disabled="true"'} title="${escapeHtml(st.title)}">${res.ran ? "Run again" : "Compare fab outputs"}</button><span class="muted">${escapeHtml(st.title)}</span></div>`;
    if (res.error) html += `<p class="chk-error">${escapeHtml(res.error)}</p>`;
    if (!res.ran && !res.error) html += `<p class="muted">Exports the Gerber layers, drill file and position file of both versions with KiCad and compares them: layers added or removed, drill hits per tool, components added, removed or moved (more than 0.01 mm, or rotated), and the board's size. Needs KiCad linked in Settings.</p>`;
    if (res.ran && !res.error) {
      html += ch.length
        ? `<table class="rules-table bom-diff"><thead><tr><th>What</th><th>Change</th></tr></thead>${ch.map((c, i) => `<tbody data-i="${i}"><tr><td><span class="st st-${c.kind}">${sign[c.kind]}</span> ${escapeHtml(c.label)}</td><td>${escapeHtml(c.detail)}</td></tr></tbody>`).join("")}</table>`
        : `<p class="muted">No change in the layers (their plotted artwork included), drill hits per tool, component positions or board size.</p>`;
    }
    $("#rules-view").innerHTML = html;
    $("#run-fab").addEventListener("click", () => {
      if (!api.status().ok) return toast(api.status().title, true);
      this.doRunFab(res);
    });
    for (const tb of document.querySelectorAll("#rules-view tbody[data-i]")) tb.addEventListener("click", () => this.select(Number(tb.dataset.i)));
  }

  async doRunFab(res) {
    if (res.running) return; // a second click would end the first run's overlay
    res.running = true;
    res.error = null;
    const cmp = this.cmp;
    try {
      const dir = dirname(res.pro);
      const rel = (p) => (p && dir ? p.slice(dir.length + 1) : p);
      const sides = {};
      for (const side of ["base", "head"]) {
        this.busy(`Exporting the ${side === "base" ? "old" : "new"} version…`);
        const { files, entry } = await this.checkFiles(side, res.pro, cmp);
        if (this.cmp !== cmp) return; // the sides changed meanwhile
        const pcb = entry?.pcb && rel(entry.pcb);
        if (!pcb) {
          if (side === "head") throw new Error("This project has no board on the new side");
          sides[side] = null;
          continue;
        }
        const outputs = await this.checksApi.fabOutputs(files, pcb);
        const board = parsePcb(files.find((f) => f.path === pcb).text, pcb);
        sides[side] = summariseOutputs(outputs, { name: pcb.split("/").pop().replace(/\.kicad_pcb$/i, ""), outline: outlineSize(boardOutline(board).outer) });
      }
      const d = diffFab(sides.base, sides.head);
      res.diff = d;
      res.ran = true;
    } catch (e) {
      console.error(e);
      res.error = e.message ?? String(e);
    } finally {
      res.running = false;
      this.busy(null);
    }
    if (this.res === res) {
      this.renderFab(res);
      this.renderChanges();
      const i = this.cmp.files.findIndex((x) => this.cache.get(x.path) === res);
      const cnt = $(`#cnt-${i}`);
      if (cnt) cnt.textContent = String(res.diff.changes.length || "");
    }
  }

  /** The file (and the violation's position on it) of a violation, shown with its pins. */
  async revealViolation(res, v) {
    const dir = dirname(res.pro);
    const wanted = v.kind === "drc" ? (x) => x.path.endsWith(".kicad_pcb") : (x) => x.path === res.results.sheetFiles.get(v.sheet);
    const fl = this.cmp.files.find((x) => !x.checks && DIFFABLE.test(x.path) && (!dir || x.path.startsWith(`${dir}/`)) && wanted(x));
    if (!fl) return toast(`That ${v.kind === "drc" ? "board" : "sheet"} didn't change, so it isn't in this comparison: open the project in the viewer`);
    this.checkFocus = v;
    await this.showFile(fl);
    const it = v.items.find((i) => i.x != null);
    if (it) this.after.zoomTo(new BBox().add(it.x - 1, it.y - 1).add(it.x + 1, it.y + 1), v.kind === "drc" ? 6 : 20);
  }

  /** Pins of the new violations of the shown schematic sheet or board, on the After side. */
  drawCheckPins() {
    const layer = this.after.toolLayer;
    if (!layer) return;
    layer.querySelectorAll(".chk-pin").forEach((n) => n.remove());
    const res = this.res;
    if (!res || (res.kind !== "pcb" && res.kind !== "sch") || !this.file) return;
    // The project whose folder holds this file: the longest matching prefix (a nested project beats its parent).
    const holds = (r) => this.file.path.startsWith(dirname(r.pro) ? `${dirname(r.pro)}/` : "");
    const entry = [...this.cache.values()].filter((r) => r.kind === "checks" && r.results && holds(r)).sort((a, b) => dirname(b.pro).length - dirname(a.pro).length)[0];
    if (!entry) return;
    const list = res.kind === "pcb" ? entry.results.drc?.added ?? [] : (entry.results.erc?.added ?? []).filter((v) => entry.results.sheetFiles.get(v.sheet) === this.file.path);
    const NS = "http://www.w3.org/2000/svg";
    for (const v of list) {
      for (const it of v.items) {
        if (it.x == null) continue;
        const g = document.createElementNS(NS, "g");
        g.setAttribute("class", `chk-pin${v === this.checkFocus ? " sel" : ""}`);
        const r = res.kind === "pcb" ? 1.2 : 1.6;
        g.innerHTML = `<title>${escapeHtml(v.type.replaceAll("_", " "))}: ${escapeHtml(v.description)}</title><circle cx="${it.x}" cy="${it.y}" r="${r}"/><circle cx="${it.x}" cy="${it.y}" r="${r / 4}" class="dot"/>`;
        layer.appendChild(g);
      }
    }
  }

  /**
   * One "BOM" entry per project whose schematic or board changed, kept only when
   * its bill of materials differs (like the rules files). The parts come from the
   * whole project on both sides, so hierarchical sheets that didn't change count.
   */
  async addBomEntries(cmp) {
    const projects = new Map(); // .kicad_pro path → true
    for (const fl of cmp.files.filter((x) => DIFFABLE.test(x.path) || DIFFABLE.test(x.previous ?? ""))) {
      const side = fl.status === "removed" ? "base" : "head";
      // Each side finds the project under its own path: a renamed or moved project has two.
      const head = fl.status === "removed" ? null : await this.owningProject("head", fl.path);
      const base = fl.status === "added" ? null : await this.owningProject("base", fl.previous ?? fl.path);
      if (this.cmp !== cmp) return;
      const key = head ?? base;
      if (!key) continue;
      const known = projects.get(key) ?? { pro: head ?? base, proBase: null };
      if (head) known.pro = head;
      if (base) known.proBase = base;
      projects.set(key, known);
    }
    const added = [];
    for (const { pro, proBase } of projects.values()) {
      if (this.cmp !== cmp) return;
      const name = pro.split("/").pop().replace(/\.kicad_pro$/i, "");
      const fl = { path: `${dirname(pro) ? `${dirname(pro)}/` : ""}${name} — BOM`, previous: null, status: "modified", bom: { pro, proBase: proBase ?? pro, name } };
      fl.previous = fl.path;
      try {
        const res = await this.computeFile(fl);
        if (res.diff.changes.length) added.push(fl);
        else this.cache.delete(fl.path);
      } catch (e) {
        if (this.cmp !== cmp) return; // the comparison changed meanwhile: not an error
        // Never silent: "unchanged" and "couldn't be read" must not look alike.
        console.warn(fl.path, e);
        this.cache.delete(fl.path);
        toast(`Couldn't compare the bill of materials of ${name}: ${e.message}`, true);
      }
    }
    if (!added.length || this.cmp !== cmp) return;
    cmp.files.push(...added);
    const current = this.file;
    this.renderFileList();
    for (const b of document.querySelectorAll("#file-list button")) b.toggleAttribute("aria-current", cmp.files[Number(b.dataset.file)] === current);
    this.renderFileBadges();
    // A link or a re-picked side that was on the BOM entry opens it now that it exists.
    const want = added.find((fl) => fl.path === this.wantBom);
    if (want && !this.userPicked) this.showFile(want); // not when the user already chose another file
    for (const fl of cmp.files) {
      const res = this.cache.get(fl.path);
      const cnt = $(`#cnt-${cmp.files.indexOf(fl)}`);
      if (res && cnt) cnt.textContent = String(res.diff.summary.added + res.diff.summary.removed + res.diff.summary.modified);
    }
  }

  /**
   * The project a changed file belongs to: the nearest `.kicad_pro` in its folder or above
   * it, since a hierarchical sheet may live in a subfolder of the project's.
   */
  async owningProject(side, path) {
    let dir = dirname(path);
    for (;;) {
      const { pro, error } = await this.projectInfo(side, dir ? `${dir}/_` : "_");
      if (error) throw error; // not "no project here": climbing on could attach the file to another project
      if (pro) return pro;
      if (!dir) return null;
      dir = dirname(dir);
    }
  }

  /** A project's parts on one side: {parts (in the BOM), excluded (references left out)}. */
  async bomSide(side, pro, cmp = this.cmp) {
    const ref = cmp[side];
    if (!ref.sha && !ref.src) return { parts: [], excluded: new Set() };
    const dir = dirname(pro);
    const src = ref.src ?? forge(this.spec.forge).source({ owner: ref.owner, repo: ref.repo, ref: ref.sha, sha: ref.sha, path: dir, token: tokenFor(forge(this.spec.forge)) });
    const entry = findProjects(await src.list()).find((e) => e.pro === pro);
    if (!entry) return { parts: [], excluded: new Set() };
    // The BOM needs the sheets, and the board only when there are none. A sheet that can't be read
    // fails the comparison: its parts would otherwise read as added or removed.
    const project = await loadProject(src, { ...entry, pcb: entry.sch ? null : entry.pcb });
    const failed = project.errors.filter((e) => !(entry.pro && e.startsWith(`${entry.pro}:`)));
    if (failed.length) throw new Error(`the ${side === "base" ? "old" : "new"} version couldn't be read (${failed[0]})`);
    const all = allParts(project);
    return { parts: all.filter((p) => p.inBom), excluded: new Set(all.filter((p) => !p.inBom).map((p) => p.ref)) };
  }

  /**
   * KiCad rewrites the .kicad_pro on almost every save, so design rule files
   * stay in the list only when their rules changed. One that can't be read stays.
   */
  async dropUnchangedRules(cmp) {
    const rules = cmp.files.filter((fl) => RULE_FILES.test(fl.path) || RULE_FILES.test(fl.previous));
    if (!rules.length) return;
    const unchanged = new Set();
    await Promise.all(
      rules.map((fl) =>
        this.computeFile(fl).then(
          (res) => res.diff.changes.length || unchanged.add(fl),
          (e) => console.warn(fl.path, e),
        ),
      ),
    );
    cmp.files = cmp.files.filter((fl) => !unchanged.has(fl));
  }

  /**
   * The pickers in the pane labels: a branch or a commit for each side (and a
   * local copy's working files for the after side), in the Before and After
   * labels and again in the Overlay one. Picking reloads the diff with `base` /
   * `head` in the URL. Not for a pull request.
   */
  mountPickers(spec, cmp) {
    for (const slot of document.querySelectorAll(".pick-slot")) slot.replaceChildren();
    if (spec.pr) return;
    const local = !!spec.local;
    const f = local ? null : forge(spec.forge);
    // Both pickers list the same branches, read once per comparison.
    let branchList = null;
    const branches = () =>
      (branchList ??= local
        ? this.localGit.branches(cmp.root).then((bs) => bs.map((b) => ({ name: b.name, note: b.current ? "checked out" : b.remote ? `on ${b.forge ?? "the remote"}` : "" })))
        : f.branches(spec.owner, spec.repo, tokenFor(f)));
    const commits = local
      ? (branch, offset, count) => this.localGit.commits(cmp.root, branch, offset, count)
      : (branch, offset, count) => f.commits(spec.owner, spec.repo, branch, offset, count, tokenFor(f));
    const sha = /^[0-9a-f]{7,40}\^?$/i;
    // What each side is now: the URL's choice, else what it was resolved to
    // (a local copy's default base is e.g. origin/main, listed as main).
    const baseValue = spec.base ?? (local ? cmp.base.ref.split("/").pop() : !cmp.base.sha ? null : cmp.base.sha.startsWith(cmp.base.ref) ? cmp.base.sha : cmp.base.ref); // null: a first commit has no parent
    const headValue = local ? (spec.head ?? "") : (spec.head ?? cmp.head.sha);
    const headBranch = local ? (spec.head && !sha.test(spec.head) ? spec.head : cmp.branch) : !sha.test(headValue) ? headValue : null;
    const pick = (side) => async (value) => {
      const next = local ? { local: spec.local, base: spec.base, head: spec.head } : { forge: spec.forge, owner: spec.owner, repo: spec.repo, base: baseValue, head: headValue };
      next[side] = value || null;
      await this.open(next, this.file?.path);
      this.writeHash();
    };
    const before = () =>
      refPicker({
        current: cmp.base.ref ?? cmp.base.sha?.slice(0, 7) ?? "(none)",
        value: baseValue,
        hint: `A branch: the changes since the after side left it, like a ${local ? "pull or merge request" : forge(spec.forge).words.pr}. A commit: compared with it as it is.`,
        commitsOf: !sha.test(baseValue ?? "") ? baseValue : headBranch,
        branches,
        commits,
        pick: pick("base"),
      });
    const after = () =>
      refPicker({
        current: cmp.head.label ?? cmp.head.ref ?? cmp.head.sha.slice(0, 7),
        value: headValue,
        working: local,
        hint: local ? "The working files (uncommitted edits too), a branch or a commit." : "A branch or a commit.",
        commitsOf: headBranch ?? (!sha.test(baseValue ?? "") ? baseValue : null),
        branches,
        commits,
        pick: pick("head"),
      });
    $("#before-pick").append(before());
    $("#after-pick").append(after());
    $("#overlay-before-pick").append(before());
    $("#overlay-after-pick").append(after());
  }

  /** The repository's or folder's name, the header until a file's project is known. */
  repoName() {
    return this.cmp.root ? this.cmp.root.replace(/[\\/]+$/, "").split(/[\\/]/).pop() : this.cmp.head.repo ?? this.spec.repo;
  }

  /** The project a changed file belongs to: the .kicad_pro next to it, else the repository's or folder's name. */
  async projectName(fl) {
    const side = fl.status === "removed" ? "base" : "head";
    const { pro } = await this.projectInfo(side, side === "base" ? fl.previous : fl.path);
    return pro ? pro.split("/").pop().replace(/\.kicad_pro$/i, "") : this.repoName();
  }

  renderFileList() {
    const icon = { added: "+", removed: "−", renamed: "→", modified: "~" };
    $("#file-list").innerHTML = this.cmp.files
      .map((fl, i) => {
        const name = fl.path.split("/").pop();
        const dir = fl.path.slice(0, -name.length);
        return `<li><button data-file="${i}" title="${escapeHtml(fl.path)}"><span class="st st-${fl.status}">${icon[fl.status] ?? "~"}</span><span class="fname"><span class="dir">${escapeHtml(dir)}</span>${escapeHtml(name)}</span><span class="cnt" id="cnt-${i}"></span></button></li>`;
      })
      .join("");
    for (const b of document.querySelectorAll("#file-list button")) b.addEventListener("click", () => ((this.userPicked = true), this.showFile(this.cmp.files[Number(b.dataset.file)])));
  }

  async loadVersion(side, path) {
    const ref = this.cmp[side];
    if (ref.src) return ref.src.readText(path); // a local copy
    if (!ref.sha) return null;
    const src = forge(this.spec.forge).source({ owner: ref.owner, repo: ref.repo, ref: ref.sha, sha: ref.sha, token: tokenFor(forge(this.spec.forge)) });
    return src.readText(path);
  }

  /** Text variables of the project next to `path` (${TITLE}, ${VERSION}, …), best effort. */
  async projectVars(side, path) {
    return (await this.projectInfo(side, path)).vars;
  }

  /** The .kicad_pro next to `path` on one side and its text variables, read once per folder: {pro, vars}. */
  projectInfo(side, path) {
    const ref = this.cmp[side];
    if (!ref.sha && !ref.src) return Promise.resolve({ pro: null, vars: {} });
    const dir = dirname(path);
    const key = `${side}:${dir}`;
    if (!this.proCache.has(key)) {
      this.proCache.set(
        key,
        (async () => {
          const src = this.checkSource(ref, dir);
          const pro = (await src.list()).find((p) => p.endsWith(".kicad_pro") && dirname(p) === dir) ?? null;
          if (!pro) return { pro, vars: {} };
          return { pro, vars: JSON.parse(await src.readText(pro)).text_variables ?? {} };
        })().catch((error) => {
          this.proCache.delete(key); // a failed lookup is not an answer: asked again next time
          return { pro: null, vars: {}, error };
        }),
      );
    }
    return this.proCache.get(key);
  }

  async computeFile(fl) {
    if (this.cache.has(fl.path)) return this.cache.get(fl.path);
    if (fl.bom) {
      const cmp = this.cmp;
      // No catch on the base: a base that can't be read must not read as "every part added".
      const [a, b] = await Promise.all([this.bomSide("base", fl.bom.proBase ?? fl.bom.pro, cmp), this.bomSide("head", fl.bom.pro, cmp)]);
      if (this.cmp !== cmp) throw new Error("comparison changed");
      const res = { kind: "bom", diff: diffBom(a.parts, b.parts, { excludedA: a.excluded, excludedB: b.excluded }), home: new BBox().add(0, 0).add(100, 100), pro: fl.bom.pro };
      this.cache.set(fl.path, res);
      return res;
    }
    if (fl.fab) {
      const res = { kind: "fab", pro: fl.fab.pro, ran: false, error: null, diff: { changes: [], summary: { added: 0, removed: 0, modified: 0 } }, home: new BBox().add(0, 0).add(100, 100) };
      this.cache.set(fl.path, res);
      return res;
    }
    if (fl.checks) {
      const res = { kind: "checks", pro: fl.checks.pro, results: null, error: null, diff: { changes: [], summary: { added: 0, removed: 0, modified: 0 } }, home: new BBox().add(0, 0).add(100, 100) };
      this.cache.set(fl.path, res);
      return res;
    }
    const isPcb = fl.path.endsWith(".kicad_pcb");
    this.busy(`Loading ${fl.path.split("/").pop()}…`);
    const [ta, tb] = await Promise.all([
      fl.status === "added" ? null : this.loadVersion("base", fl.previous).catch((e) => (fl.status === "modified" || fl.status === "renamed" ? Promise.reject(e) : null)),
      fl.status === "removed" ? null : this.loadVersion("head", fl.path),
    ]);
    this.busy("Comparing…");
    await new Promise((r) => setTimeout(r, 0));
    let res;
    if (RULE_FILES.test(fl.path)) {
      res = { kind: "rules", diff: diffRules(fl.path, ta, tb), home: new BBox().add(0, 0).add(100, 100) };
    } else if (isPcb) {
      const a = ta ? parsePcb(ta, fl.previous) : null, b = tb ? parsePcb(tb, fl.path) : null;
      const ra = a ? renderPcb(a, {}) : null, rb = b ? renderPcb(b, {}) : null;
      const d = diffPcb(a, b, ra, rb);
      const home = new BBox();
      if (ra) home.addBox(ra.bbox);
      if (rb) home.addBox(rb.bbox);
      res = { kind: "pcb", a, b, ra, rb, diff: d, home };
    } else {
      const a = ta ? parseSchematic(ta, fl.previous) : null, b = tb ? parseSchematic(tb, fl.path) : null;
      const [va, vb] = await Promise.all([a ? this.projectVars("base", fl.previous) : {}, b ? this.projectVars("head", fl.path) : {}]);
      const ra = a ? renderSchematic(a, { vars: va }) : null, rb = b ? renderSchematic(b, { vars: vb }) : null;
      const d = diffSchematic(a, b, ra, rb);
      const home = new BBox();
      for (const s of [a, b]) if (s) home.add(0, 0).add(s.paper.width, s.paper.height);
      res = { kind: "sch", a, b, ra, rb, diff: d, home, connA: d.connA, connB: d.connB };
    }
    // Sort changes for the list.
    res.diff.changes.sort((x, y) => TYPE_ORDER.indexOf(x.type) - TYPE_ORDER.indexOf(y.type) || refCompare(x.label, y.label));
    this.cache.set(fl.path, res);
    const i = this.cmp.files.indexOf(fl);
    const s = res.diff.summary;
    const cnt = $(`#cnt-${i}`);
    if (cnt) cnt.textContent = String(s.added + s.removed + s.modified);
    return res;
  }

  async showFile(fl) {
    try {
      const res = await this.computeFile(fl);
      this.file = fl;
      this.projectName(fl).then((name) => this.file === fl && ($("#diff-title").textContent = name));
      this.res = res;
      this.selected = -1;
      for (const b of document.querySelectorAll("#file-list button")) b.toggleAttribute("aria-current", this.cmp.files[Number(b.dataset.file)] === fl);
      $("#layer-preset").hidden = res.kind !== "pcb";
      const table = res.kind === "rules" || res.kind === "bom" || res.kind === "checks" || res.kind === "fab";
      $("#diff-main").classList.toggle("rules-mode", table);
      $("#rules-view").hidden = !table;
      if (res.kind === "rules") this.renderRules(res);
      if (res.kind === "bom") this.renderBom(res);
      if (res.kind === "checks") this.renderChecks(res);
      if (res.kind === "fab") this.renderFab(res);
      const home = { x0: res.home.x0, y0: res.home.y0, x1: res.home.x1, y1: res.home.y1 };
      const empty = (msg) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${home.x0} ${home.y0} ${home.x1 - home.x0} ${home.y1 - home.y0}"><text x="${(home.x0 + home.x1) / 2}" y="${(home.y0 + home.y1) / 2}" text-anchor="middle" font-size="${(home.x1 - home.x0) / 40}" fill="#6e7681" font-family="sans-serif">${msg}</text></svg>`;
      this.before.setSvg(res.ra?.svg ?? empty("File does not exist in this version"), home);
      this.after.setSvg(res.rb?.svg ?? empty("File was deleted"), home);
      this.overlay.setSvg(this.composite(res, home), home);
      $("#before").classList.toggle("pcb", res.kind === "pcb");
      $("#after").classList.toggle("pcb", res.kind === "pcb");
      $("#overlay").classList.toggle("pcb", res.kind === "pcb");
      if (res.kind === "pcb") this.applyLayers();
      this.applyOpacity();
      this.renderChanges();
      this.drawMarks();
      this.drawCheckPins();
      this.review.refresh();
      // A local copy opens its working files (the folder, with the project of this file), or the compared commit.
      const viewerHash = this.cmp.root
        ? new URLSearchParams({ folder: this.cmp.root, project: fl.bom?.pro ?? fl.checks?.pro ?? fl.fab?.pro ?? fl.path.replace(/\.kicad_(sch|pcb|dru)$/i, ".kicad_pro"), ...(this.cmp.head.sha && { commit: this.cmp.head.sha }) })
        : new URLSearchParams({ [forge(this.spec.forge).hashKey]: `${this.cmp.head.owner}/${this.cmp.head.repo}@${this.cmp.head.sha}${dirname(fl.path) ? `:${dirname(fl.path)}` : ""}`, tab: res.kind === "sch" ? "sch" : res.kind === "bom" ? "bom" : "pcb", ...(res.kind !== "rules" && res.kind !== "bom" && res.kind !== "checks" && res.kind !== "fab" && { file: fl.path }) });
      if (this.spec.pr) viewerHash.set("pr", `${this.spec.owner}/${this.spec.repo}#${this.spec.pr}`);
      $("#open-viewer").href = `index.html#${viewerHash}`;
      this.writeHash();
    } catch (e) {
      console.error(e);
      toast(e.message, true);
    } finally {
      this.busy(null);
    }
  }

  /** A design rule file: its changes as a Setting / Before / After table, one group per change. */
  renderRules(res) {
    const ch = res.diff.changes;
    const sign = { added: "+", removed: "−", modified: "~" };
    $("#rules-view").innerHTML = ch.length
      ? `<table class="rules-table"><thead><tr><th>Setting</th><th>Before</th><th>After</th></tr></thead>` +
        ch
          .map(
            (c, i) =>
              `<tbody data-i="${i}"><tr class="rules-head"><th colspan="3"><span class="st st-${c.kind}">${sign[c.kind]}</span> ${escapeHtml(c.label)} <span class="ctype">${escapeHtml(c.type)}</span></th></tr>` +
              (c.rows ?? []).map(([k, x, y]) => `<tr><td>${escapeHtml(k)}</td><td class="mono">${escapeHtml(x)}</td><td class="mono">${escapeHtml(y)}</td></tr>`).join("") +
              `</tbody>`,
          )
          .join("") +
        `</table>`
      : `<p class="muted">No design rule changes in this file.</p>`;
    for (const tb of document.querySelectorAll("#rules-view tbody[data-i]")) tb.addEventListener("click", () => this.select(Number(tb.dataset.i)));
  }

  /** A project's BOM changes: one table row per line, with quantities and the references that came and went. */
  renderBom(res) {
    const ch = res.diff.changes;
    const sign = { added: "+", removed: "−", modified: "~" };
    const refs = (c) => (c.refs ?? []).map((r) => `<a class="ref" data-ref="${escapeHtml(r)}">${escapeHtml(r)}</a>`).join(", ");
    const sc = res.sourcing; // distributor data, after "Check sourcing"
    const infoOf = (line) => (line && lineMpn(line) ? sc?.info.get(mpnKey(lineMpn(line))) : null);
    const bar = this.sourcing
      ? `<div class="bom-bar row gap"><button class="btn" id="bom-diff-sourcing">${sc ? "Refresh prices" : "Check sourcing"}</button><span class="muted" id="bom-diff-sourcing-note" aria-live="polite">${sc ? escapeHtml(this.sourcingSummary(res)) : ""}</span></div>${sc ? `<p id="bom-diff-cost">${costHtml(costDelta(ch, (m) => sc.info.get(mpnKey(m)) ?? null, sc.config.qty), sc.config.qty)}</p>` : ""}`
      : "";
    $("#rules-view").innerHTML = ch.length
      ? bar +
        `<table class="rules-table bom-diff"><thead><tr><th>References</th><th>Part</th><th>Qty</th><th>Change</th>${sc ? "<th>Lifecycle</th><th>Stock</th><th>Unit price</th><th>Warnings</th>" : ""}</tr></thead>` +
        ch
          .map((c, i) => {
            const line = c.after ?? c.before;
            const part = [line.value, line.mpn, line.footprint].filter(Boolean).map(escapeHtml).join(" · ");
            const dnp = line.dnpRefs?.length ? ` <span class="tag warn">${line.dnpRefs.length} DNP</span>` : "";
            const qty = (c.qtyBefore === c.qtyAfter ? String(c.qtyAfter) : `${c.qtyBefore} → ${c.qtyAfter}`) + dnp;
            const what = c.rows ? c.rows.map(([k, x, y]) => `<div><span class="muted">${escapeHtml(k)}</span> ${x ? `<span class="mono">${escapeHtml(x)}</span>` : ""}${x && y ? " → " : ""}${y ? `<span class="mono">${escapeHtml(y)}</span>` : ""}</div>`).join("") : escapeHtml(c.detail);
            let src = "";
            if (sc) {
              const info = infoOf(c.after ?? c.before);
              const needed = (c.after ? c.qtyAfter : c.qtyBefore) * sc.config.qty;
              // Warnings matter for what will be on the board: added lines and the after side of changed ones.
              const warn = c.kind === "removed" ? [] : partWarnings(info, needed);
              src = `<td>${lifecycleHtml(info)}</td><td>${stockHtml(info, needed)}</td><td>${priceHtml(info, needed)}</td><td>${warn.length ? `<span class="tag warn">${escapeHtml(warn.join("; "))}</span>` : ""}</td>`;
            }
            return `<tbody data-i="${i}"><tr><td><span class="st st-${c.kind}">${sign[c.kind]}</span> ${refs(c)}</td><td>${part}</td><td>${qty}</td><td>${what}</td>${src}</tr></tbody>`;
          })
          .join("") +
        `</table><p class="muted">Click a reference to see it in the schematic or board.</p>`
      : `<p class="muted">No bill of materials changes in this project.</p>`;
    $("#bom-diff-sourcing")?.addEventListener("click", () => this.checkBomSourcing(res, !!res.sourcing));
    for (const tb of document.querySelectorAll("#rules-view tbody[data-i]")) tb.addEventListener("click", () => this.select(Number(tb.dataset.i)));
    for (const a of document.querySelectorAll("#rules-view a.ref")) {
      a.addEventListener("click", (e) => {
        e.stopPropagation();
        this.revealRef(a.dataset.ref).catch((err) => toast(err.message, true));
      });
    }
  }

  sourcingSummary(res) {
    const sc = res.sourcing;
    const problems = errorsText(sc.errors);
    return sc.providers.length ? `${sc.info.size} of ${sc.requested} part numbers found.${problems ? ` ${problems}` : ""}` : "No distributor to ask: add a key or switch LCSC on in Settings → Sourcing.";
  }

  /** Look up the part numbers of the changed lines (both sides) and show lifecycle, stock, prices and the cost change. */
  async checkBomSourcing(res, refresh) {
    const note = $("#bom-diff-sourcing-note");
    const button = $("#bom-diff-sourcing");
    button.disabled = true;
    note.textContent = "Checking…";
    try {
      const mpns = res.diff.changes.flatMap((c) => [lineMpn(c.before), lineMpn(c.after)]).filter(Boolean);
      if (!mpns.length) {
        note.textContent = "None of the changed lines has a manufacturer part number to look up.";
        return;
      }
      const r = await this.sourcing.check(mpns, { refresh, onProgress: (d, t) => (note.textContent = `Checking… ${d}/${t}`) });
      res.sourcing = { info: r.info, errors: r.errors, providers: r.providers, config: r.config, requested: new Set(mpns.map(mpnKey)).size };
      if (this.res === res) this.renderBom(res);
    } catch (e) {
      note.textContent = `Couldn't check sourcing: ${e.message ?? e}`;
    } finally {
      button.disabled = false; // also after "nothing to look up": the button must never stay greyed out
    }
  }

  /** Show a reference in the schematic or board changes of the same project (computing those files when needed). */
  async revealRef(ref) {
    const pro = this.res.pro;
    try {
      for (const fl of this.cmp.files) {
        if (fl.bom || !DIFFABLE.test(fl.path)) continue;
        // Only this project's files (a root project's folder is the whole repository).
        if ((await this.owningProject(fl.status === "removed" ? "base" : "head", fl.status === "removed" ? fl.previous : fl.path).catch(() => null)) !== pro) continue;
        const res = await this.computeFile(fl);
        // A multi-unit symbol is labelled U1A, U1B: the reference plus unit letters.
        const same = (l) => l === ref || (l.startsWith(ref) && /^[A-Z]{1,2}$/.test(l.slice(ref.length)));
        const i = res.diff.changes.findIndex((x) => (x.type === "symbol" || x.type === "footprint") && same(x.label));
        if (i >= 0) {
          await this.showFile(fl);
          this.select(i, true);
          return;
        }
      }
      toast(`${ref} isn't among the changes in the schematic or board`, false);
    } finally {
      this.busy(null);
    }
  }

  /** Both versions stacked in one SVG (nested viewports keep coordinates aligned). */
  composite(res, home) {
    const inner = (svg, cls) => {
      if (!svg) return "";
      const m = /^<svg[^>]*viewBox="([^"]+)"[^>]*>/.exec(svg);
      const vb = m[1].split(/[ ,]+/).map(Number);
      return `<g class="${cls}"><svg x="${vb[0]}" y="${vb[1]}" width="${vb[2]}" height="${vb[3]}" viewBox="${m[1]}" overflow="visible">${svg.slice(m[0].length, -"</svg>".length)}</svg></g>`;
    };
    const w = home.x1 - home.x0, h = home.y1 - home.y0;
    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${home.x0} ${home.y0} ${w} ${h}">${inner(res.ra?.svg, "ov-before")}${inner(res.rb?.svg, "ov-after")}</svg>`;
  }

  applyOpacity() {
    const v = Number($("#opacity").value) / 100;
    const g = $("#overlay .ov-after");
    if (g) g.setAttribute("opacity", String(v));
  }

  applyLayers() {
    if (this.res?.kind !== "pcb") return;
    const pred = LAYER_PRESETS[this.layers];
    for (const root of [$("#before"), $("#after"), $("#overlay")]) {
      for (const g of root.querySelectorAll("g[data-layer]")) {
        if (pred(g.dataset.layer)) g.removeAttribute("display");
        else g.setAttribute("display", "none");
      }
    }
  }

  setMode(mode) {
    this.mode = mode;
    for (const b of document.querySelectorAll("[data-mode]")) b.setAttribute("aria-pressed", String(b.dataset.mode === mode));
    $("#split").hidden = mode !== "split";
    $("#overlay-pane").hidden = mode !== "overlay";
    $("#opacity-wrap").hidden = mode !== "overlay";
    const src = mode === "overlay" ? this.after : this.overlay;
    const dst = mode === "overlay" ? this.overlay : this.after;
    requestAnimationFrame(() => {
      dst.syncFrom(src.view);
      if (mode === "split") this.before.syncFrom(src.view);
    });
  }

  renderChanges() {
    const ch = this.res.diff.changes;
    const s = this.res.diff.summary;
    $("#change-count").textContent = ch.length ? `+${s.added} −${s.removed} ~${s.modified}` : "";
    const sign = { added: "+", removed: "−", modified: "~" };
    $("#change-list").innerHTML = ch.length
      ? ch
          .map(
            (c, i) =>
              `<li><button data-i="${i}" class="chg chg-${c.kind}"><span class="st st-${c.kind}">${sign[c.kind]}</span><span class="cbody"><span class="clabel"><span class="${c.type === "symbol" || c.type === "library symbol" || c.type === "footprint" ? "mono" : ""}">${escapeHtml(c.label)}</span> <span class="ctype">${escapeHtml(c.type)}</span></span>${c.detail ? `<span class="cdetail">${escapeHtml(c.detail)}</span>` : ""}</span></button></li>`,
          )
          .join("")
      : `<li class="muted" style="font-size:13px;padding:6px 2px">No differences in this file's content.</li>`;
    for (const b of document.querySelectorAll("#change-list button")) b.addEventListener("click", () => this.select(Number(b.dataset.i), true));
  }

  select(i, zoom = false) {
    this.selected = i;
    for (const b of document.querySelectorAll("#change-list button")) b.toggleAttribute("aria-current", Number(b.dataset.i) === i);
    document.querySelector(`#change-list button[data-i="${i}"]`)?.scrollIntoView({ block: "nearest" });
    if (this.res?.kind === "fab") {
      for (const tb of document.querySelectorAll("#rules-view tbody[data-i]")) tb.toggleAttribute("aria-current", Number(tb.dataset.i) === i);
      document.querySelector(`#rules-view tbody[data-i="${i}"]`)?.scrollIntoView({ block: "nearest" });
      return;
    }
    if (this.res?.kind === "checks") {
      const v = this.res.diff.changes[i]?.violation;
      if (v) this.revealViolation(this.res, v).catch((e) => toast(e.message, true));
      return;
    }
    if (this.res?.kind === "rules" || this.res?.kind === "bom") {
      for (const tb of document.querySelectorAll("#rules-view tbody[data-i]")) tb.toggleAttribute("aria-current", Number(tb.dataset.i) === i);
      document.querySelector(`#rules-view tbody[data-i="${i}"]`)?.scrollIntoView({ block: "nearest" });
      return;
    }
    this.drawMarks();
    const c = this.res.diff.changes[i];
    if (c && zoom) {
      const bb = new BBox();
      if (c.before) bb.addBox(c.before);
      if (c.after) bb.addBox(c.after);
      if (!bb.empty) {
        const min = this.res.kind === "pcb" ? 6 : 20;
        (this.mode === "split" ? this.after : this.overlay).zoomTo(bb, min);
      }
    }
  }

  step(d) {
    const n = this.res?.diff.changes.length ?? 0;
    if (!n) return;
    this.select((this.selected + d + n) % n, true);
  }

  // ---- review comments ----

  /** Adapter between the comment panel and the diff canvases (see review-ui.js). */
  reviewHost() {
    const app = this;
    const here = (t) => !!app.file && (t.path === app.file.path || t.path === app.file.previous);
    return {
      active: () => true,
      docKey: () => app.file,
      view: (name) => app[name],
      defaultView: (side) => (app.mode === "overlay" ? "overlay" : side === "base" ? "before" : "after"),
      showsSide: (name, side) => name === "overlay" || VIEW_SIDE[name] === side,
      place(t) {
        if (!app.res || !here(t)) return null;
        if (!t.anchor) return { side: null };
        const side = t.anchor.side === "base" ? "base" : "head";
        return { side, ...app.locateAnchor(t.anchor, side) };
      },
      list: (threads) => threads.filter(here).map((thread) => ({ thread, here: true })),
      goto(t) {
        const fl = app.cmp?.files.find((x) => x.path === t.path || x.previous === t.path);
        if (!fl) return false;
        if (fl === app.file) return true;
        app.showFile(fl);
        return "pending";
      },
      target: (p, name) => app.commentTarget(p, name),
      commentPath: () => app.file?.path ?? null,
      refreshOverlay: () => app.refreshOverlay(),
      get zoomMin() {
        return app.res?.kind === "pcb" ? 8 : 25;
      },
      writeHash: () => app.writeHash(),
    };
  }

  /** Parsed document, render and connectivity of one side of the current file. */
  sideDoc(side) {
    const res = this.res;
    const d = side === "base" ? { doc: res.a, render: res.ra, key: "connA" } : { doc: res.b, render: res.rb, key: "connB" };
    if (d.doc && res.kind === "sch") d.conn = res[d.key] ??= buildConnectivity(d.doc, d.render.items);
    return d;
  }

  locateAnchor(anchor, side) {
    const d = this.sideDoc(side);
    if (!d.doc || this.res.kind === "rules") return { x: anchor.x, y: anchor.y, found: false, mark: null };
    return this.res.kind === "pcb" ? locatePcb(d.doc, d.render, anchor) : locateSch(d.doc, d.render, d.conn, anchor);
  }

  commentTarget(p, view) {
    if (!this.res || this.res.kind === "rules") return null;
    const side = VIEW_SIDE[view], d = this.sideDoc(side);
    if (!d.doc) return null;
    const scale = this[view].scale || 1;
    const t =
      this.res.kind === "pcb"
        ? pickPcb(d.doc, d.render, p, { visible: this.visibleLayers(d.doc), side: this.layers === "bottom" ? "back" : "front", slack: Math.max(0.05, 3 / scale) })
        : pickSch(d.doc, d.render, d.conn, p, Math.max(0.4, 5 / scale));
    return { ...t, side };
  }

  /** Open comment count next to each file. */
  renderFileBadges() {
    const counts = openCounts(this.store.threads);
    for (const b of document.querySelectorAll("#file-list button[data-file]")) {
      const fl = this.cmp?.files[Number(b.dataset.file)];
      if (!fl) continue;
      const n = (counts.get(fl.path) ?? 0) + (fl.previous !== fl.path ? counts.get(fl.previous) ?? 0 : 0);
      let el = b.querySelector(".cm-cnt");
      if (!n) {
        el?.remove();
        continue;
      }
      if (!el) {
        el = document.createElement("span");
        el.className = "cm-cnt";
        b.querySelector(".cnt").before(el);
      }
      el.innerHTML = `${COMMENT_ICON}${n}`;
      el.title = `${n} open comment${n > 1 ? "s" : ""}`;
    }
  }

  /** Layer names shown by the current preset (picking only hits what is visible). */
  visibleLayers(pcb) {
    const pred = LAYER_PRESETS[this.layers];
    return new Set(pcb.layers.map((l) => l.name).filter(pred));
  }

  pickAt(p, view) {
    if (this.review.pick(p, view)) return;
    const ch = this.res?.diff.changes ?? [];
    let best = -1, area = Infinity;
    ch.forEach((c, i) => {
      for (const b of [view !== "after" ? c.before : null, view !== "before" ? c.after : null]) {
        if (b && !b.empty && b.contains(p.x, p.y) && b.w * b.h < area) {
          area = b.w * b.h;
          best = i;
        }
      }
    });
    if (best >= 0) this.select(best);
  }

  drawMarks() {
    const show = $("#show-marks").checked;
    const ch = this.res?.kind === "bom" ? [] : this.res?.diff.changes ?? []; // a BOM change's before/after are lines, not boxes
    const marks = (side) => {
      if (!show) return "";
      let out = "";
      ch.forEach((c, i) => {
        const box = side === "before" ? c.before : c.after;
        if (!box || box.empty) return;
        const cls = `mk mk-${c.kind}${i === this.selected ? " sel" : ""}`;
        const tracks = side === "before" ? c.tracksBefore : c.tracksAfter;
        const vias = side === "before" ? c.viasBefore : c.viasAfter;
        if (tracks?.length) {
          let d = "";
          let w = 0;
          for (const t of tracks) {
            d += trackPath(t);
            w = Math.max(w, t.width);
          }
          out += `<path class="${cls} mk-path" d="${d}" style="stroke-width:${f(w + 0.25)}px"/>`;
        }
        if (vias?.length) out += `<path class="${cls} mk-fill" d="${vias.map((v) => circlePath(v.x, v.y, v.size / 2 + 0.15)).join("")}"/>`;
        const outlines = side === "before" ? c.outlinesBefore : c.outlinesAfter;
        if (outlines?.length) out += `<path class="${cls} mk-outline" d="${outlines.map((pts) => pts.map((p, k) => `${k ? "L" : "M"}${f(p.x)} ${f(p.y)}`).join("") + "Z").join("")}"/>`;
        if (c.paths?.length) out += `<path class="${cls} mk-path" d="${c.paths.map((pts) => pts.map((p, k) => `${k ? "L" : "M"}${f(p.x)} ${f(p.y)}`).join("")).join("")}" style="stroke-width:0.5px"/>`;
        const boxes = (side === "before" ? c.boxesBefore : c.boxesAfter) ?? c.boxes;
        if (boxes?.length) for (const b of boxes) out += `<rect class="${cls}" x="${f(b.x0)}" y="${f(b.y0)}" width="${f(b.w)}" height="${f(b.h)}"/>`;
        if (!tracks?.length && !vias?.length && !c.paths?.length && !boxes?.length && !outlines?.length) out += `<rect class="${cls}" x="${f(box.x0)}" y="${f(box.y0)}" width="${f(box.w)}" height="${f(box.h)}" rx="0.4"/>`;
        else if (i === this.selected) out += `<rect class="mk mk-${c.kind} sel" x="${f(box.x0)}" y="${f(box.y0)}" width="${f(box.w)}" height="${f(box.h)}" rx="0.4" fill="none"/>`;
      });
      return out;
    };
    this.markHtml = { before: marks("before"), after: marks("after") };
    this.markHtml.overlay = this.markHtml.before + this.markHtml.after;
    this.refreshOverlay();
  }

  /** Change marks plus review comment pins (redrawn on hover without recomputing the marks). */
  refreshOverlay() {
    if (!this.markHtml) return;
    for (const name of ["before", "after", "overlay"]) this[name].setOverlayHtml(this.markHtml[name] + this.review.overlay(name));
  }
}

if (typeof document !== "undefined" && document.querySelector("#diff-main")) {
  window.kiviDiff = new DiffApp();
  window.dispatchEvent(new Event("kivi:page")); // desktop.js waits for it (ui.js's start-up await can let it run first)
}

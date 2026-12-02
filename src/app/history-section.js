// "History" in the inspector of a selected part or net: the commits that
// changed it (src/diff/history.js), loaded on demand. The app gives it a
// provider (main.js for forge projects, desktop/git.js for local copies):
//
//   fileCommits(file, offset, count) → [{sha, summary, author, time, blob?}] commits that changed `file`
//   readAt(commit, file)             → text | null   the file at that commit
//   compareHref(commit)              → address of the visual diff of that commit against its parent
//   remote                           true when listing and reading cost forge requests (shown)
//
// Nothing is requested until "Show history" is pressed. Versions read and
// comparisons made are cached for the page's life, by blob SHA (local copies)
// or commit SHA (forges), so reselecting a part costs nothing again.

import { historyPage } from "../diff/history.js";
import { parseSchematic } from "../sch/model.js";
import { renderSchematic } from "../sch/render.js";
import { parsePcb } from "../pcb/model.js";
import { renderPcb } from "../pcb/render.js";
import { diffSchematic } from "../diff/sch-diff.js";
import { diffPcb } from "../diff/pcb-diff.js";
import { ago, escapeHtml, toast } from "./ui.js";

const PAGE = 30; // commits per listing request
const PAIRS = 10; // versions compared per "Show more"
const texts = new Map(); // "<file>@<key>" → Promise<string|null>
const diffs = new Map(); // "<kind>:<new key>:<old key>" → changes

const keyOf = (c) => c.blob ?? c.sha;

/** Does the provider's file listing and reading cost forge requests? Then say so (listing pages and file reads that hit the API). */
function costText(p, st) {
  const n = st.listed + st.reads;
  return p.remote ? ` · ${n} request${n === 1 ? "" : "s"} used` : "";
}

/**
 * Add the History section to an inspector.
 * @param {Element} el  the inspector (its content is already rendered)
 * @param {{history?: object}} app
 * @param {import("../diff/history.js").Subject} subject
 * @param {string} file  the schematic sheet's or board's repository path
 * @param {{path?: string}} [renderOpts]  schematic: the sheet's instance path, so a sheet used twice gives the
 *   references of the instance that was selected (each version is rendered with it)
 */
export function mountHistory(el, app, subject, file, renderOpts = {}) {
  const p = app.history;
  if (!p || !file) return;
  const box = document.createElement("div");
  box.className = "part-history";
  el.appendChild(box);
  const st = { commits: [], exhausted: false, next: 0, entries: [], used: 0, loading: false, started: false, error: null, empty: false, listed: 0, reads: 0, renamedAtEnd: false };

  const read = (c) => {
    const path = c.file ?? file; // another name than the subject's file once it was renamed
    const k = `${c.repoFile ?? path}@${keyOf(c)}`;
    if (!texts.has(k)) {
      if (!p.readCosts || p.readCosts()) st.reads++;
      texts.set(k, p.readAt(c, path).catch((e) => (texts.delete(k), Promise.reject(e)))); // a failed read is never kept
      // Versions are big: keep the latest few (a pair needs two), the diffs are kept apart.
      while (texts.size > 8) texts.delete(texts.keys().next().value);
    }
    return texts.get(k);
  };
  const diff = (before, after, kind, { newer, older }) => {
    const k = `${kind}:${keyOf(newer)}:${older ? keyOf(older) : "-"}:${file}:${renderOpts.path ?? ""}`;
    if (!diffs.has(k)) {
      let changes;
      if (kind === "sch") {
        const a = before === null ? null : parseSchematic(before, file), b = after === null ? null : parseSchematic(after, file);
        changes = diffSchematic(a, b, a && renderSchematic(a, renderOpts), b && renderSchematic(b, renderOpts)).changes;
      } else {
        const a = before === null ? null : parsePcb(before, file), b = after === null ? null : parsePcb(after, file);
        changes = diffPcb(a, b, a && renderPcb(a, {}), b && renderPcb(b, {})).changes;
      }
      diffs.set(k, changes);
    }
    return diffs.get(k);
  };

  async function more() {
    if (st.loading) return;
    st.loading = true;
    st.error = null;
    render();
    try {
      for (;;) {
        // Enough commits for this step's comparisons (each needs the next older one too).
        while (!st.exhausted && st.commits.length < st.next + PAIRS + 1) {
          if (!box.isConnected) return; // another part was selected meanwhile: stop reading
          const batch = await p.fileCommits(file, st.commits.length, PAGE);
          st.listed++;
          st.commits.push(...batch);
          if (batch.length < PAGE) st.exhausted = true;
        }
        const page = await historyPage(st.commits, st.next, subject, { read, diff: (...a) => (box.isConnected ? diff(...a) : Promise.reject(new Error("history closed"))) }, { maxPairs: PAIRS, exhausted: st.exhausted });
        st.renamedAtEnd = page.renamedAtEnd;
        st.entries.push(...page.entries);
        st.next = page.next;
        if (page.needMore) continue;
        st.done = page.done;
        st.empty = !st.entries.length && page.done;
        break;
      }
    } catch (e) {
      if (!box.isConnected) return;
      console.error(e);
      st.error = e.message;
      toast(e.message, true);
    } finally {
      st.loading = false;
      st.started = true;
      render();
    }
  }

  function render() {
    if (!st.started && !st.loading) {
      box.innerHTML = `<div class="panel-title">History</div><div class="actions"><button class="btn" data-h="start">Show history</button></div>`;
    } else {
      const rows = st.entries
        .map(({ commit, older, changes, added, root }) => {
          const what = changes.map((c) => `<div class="hist-what"><span class="st st-${c.kind}">${{ added: "+", removed: "−", modified: "~" }[c.kind]}</span> ${escapeHtml(c.detail || c.type)}</div>`).join("");
          const href = p.compareHref?.(commit);
          return `<li><div class="hist-head"><span class="mono">${escapeHtml(commit.sha.slice(0, 7))}</span><span class="muted">${escapeHtml(commit.author)} · ${ago(commit.time)}</span></div><div class="hist-msg">${escapeHtml(commit.summary)}</div>${what}${added && !root ? `<div class="muted">${p.followsRenames ? "The file was created here." : "The file was added or renamed here."}</div>` : ""}${href ? `<a class="hist-link" href="${escapeHtml(href)}">Visual diff${root ? " (the first commit)" : ""}</a>` : ""}</li>`;
        })
        .join("");
      const note = st.loading ? "Reading history…" : st.error ? escapeHtml(st.error) : st.empty ? "No commit changed it in this file." : st.done ? (st.renamedAtEnd && !p.followsRenames ? "The file starts here under this name; older history under another name isn't followed." : "That is all of its history.") : "";
      box.innerHTML = `<div class="panel-title">History</div>${rows ? `<ul class="hist-list">${rows}</ul>` : ""}
        <div class="hist-foot muted">${note}${costText(p, st)}</div>
        ${!st.done && !st.loading ? `<div class="actions"><button class="btn" data-h="more">${st.error ? "Retry" : st.entries.length ? "Show more" : "Try the next commits"}</button><span class="muted hist-budget">next ${PAIRS} versions${p.remote ? `, up to ${PAIRS + 2} requests` : ""}</span></div>` : ""}`;
    }
    for (const b of box.querySelectorAll("[data-h]")) b.addEventListener("click", more);
  }
  render();
}

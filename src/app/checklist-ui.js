// The review panel's checklist: the pull request's KiVi checklist comment as
// tickable items (src/checklist.js), progress in the panel's header, and a
// template picker to add one. Signed out (or without write access) it only
// reads. Ticking re-reads the comment first (ReviewStore.tick), so a tick
// someone else made meanwhile stays.

import { progressText } from "../checklist.js";
import { toast } from "./ui.js";

const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

export class ChecklistView {
  /** @param {Element} slot  where the checklist goes; @param {Element} progress  header text; @param {import("./review-ui.js").ReviewStore} store */
  constructor(slot, progress, store) {
    this.slot = slot;
    this.progress = progress;
    this.store = store;
    this.picking = false;
    this.busy = false;
    this.open = true;
    store.onChange(() => this.render());
  }

  render() {
    const s = this.store;
    const cl = s.checklist;
    const supported = s.kind === "pr" && s.api?.loadChecklist;
    this.slot.hidden = !supported;
    this.progress.textContent = cl?.data ? `✓ ${progressText(cl.data)}` : "";
    this.progress.title = cl?.data ? `Checklist: ${cl.data.done} of ${cl.data.total} done` : "";
    if (!supported) return void (this.slot.innerHTML = "");
    const name = esc(s.host.words.pr);
    if (!cl) {
      // Nothing to read, and signed out can't add one.
      if (!s.canWrite) return void (this.slot.innerHTML = s.checklistError ? `<div class="cl-note muted">Checklist: ${esc(s.checklistError)}</div>` : "");
      this.slot.innerHTML = this.picking
        ? `<div class="cl-pick"><label class="muted" for="cl-template">Checklist template</label>
            <select id="cl-template">${(s.templates ?? []).map((t) => `<option value="${esc(t.id)}" ${t.id === this.chosen ? "selected" : ""}>${esc(t.title)}${t.custom ? " (this repository)" : ""}</option>`).join("")}</select>
            <div class="row gap"><button class="btn small primary" data-cl="create" ${this.busy ? "disabled" : ""}>Add to ${name}</button><button class="btn small" data-cl="cancel">Cancel</button></div></div>`
        : `<button class="btn small cl-add" data-cl="pick">Add a checklist…</button>${s.checklistError ? `<div class="cl-note muted">${esc(s.checklistError)}</div>` : ""}`;
    } else {
      const d = cl.data;
      const sections = [];
      d.items.forEach((it, i) => {
        if (!sections.length || sections.at(-1).title !== it.section) sections.push({ title: it.section, items: [] });
        sections.at(-1).items.push({ it, i });
      });
      const pct = d.total ? Math.round((d.done / d.total) * 100) : 0;
      this.slot.innerHTML = `<div class="cl">
        <button class="cl-head" data-cl="toggle" aria-expanded="${this.open}"><span>${esc(d.title)} checklist</span><span class="muted">${progressText(d)}</span></button>
        <div class="cl-bar" role="progressbar" aria-valuemin="0" aria-valuemax="${d.total}" aria-valuenow="${d.done}"><span style="width:${pct}%"></span></div>
        <div class="cl-items" ${this.open ? "" : "hidden"}>${sections
          .map((sec) => (sec.title ? `<div class="cl-section muted">${esc(sec.title)}</div>` : "") + sec.items.map(({ it, i }) => `<label class="cl-item ${it.done ? "done" : ""}"><input type="checkbox" data-i="${i}" ${it.done ? "checked" : ""} ${cl.canEdit && !this.busy ? "" : "disabled"}><span>${esc(it.text)}</span></label>`).join(""))
          .join("")}
          ${!s.canWrite ? `<div class="cl-note muted">Read-only: sign in to tick items.</div>` : !cl.canEdit ? `<div class="cl-note muted">Read-only: only the comment's author and people with write access can tick items.</div>` : ""}
          ${cl.url ? `<a class="cl-link muted" href="${esc(cl.url)}" target="_blank" rel="noopener">Open the comment on ${esc(s.host.name)} ↗</a>` : ""}
        </div></div>`;
    }
    this.bind();
  }

  bind() {
    const s = this.store;
    this.slot.querySelector("#cl-template")?.addEventListener("change", (e) => (this.chosen = e.target.value)); // survives the re-renders
    for (const b of this.slot.querySelectorAll("[data-cl]")) {
      b.addEventListener("click", async () => {
        const act = b.dataset.cl;
        if (act === "toggle") {
          this.open = !this.open;
          this.render();
        } else if (act === "cancel") {
          this.picking = false;
          this.render();
        } else if (act === "pick") {
          this.picking = true;
          const loading = s.loadTemplates();
          this.render();
          await loading;
          this.render();
        } else if (act === "create") {
          const id = this.slot.querySelector("#cl-template")?.value;
          let added = false;
          const ok = await this.run(async () => (added = await s.newChecklist(s.templates.find((t) => t.id === id))));
          if (ok) {
            toast(added ? "Checklist added" : "The pull request already has a checklist");
            this.picking = false; // a failed add keeps the picker and the choice
          }
          this.render();
        }
      });
    }
    for (const box of this.slot.querySelectorAll("input[data-i]")) {
      box.addEventListener("change", () => this.run(() => s.tick(s.checklist.data.items[Number(box.dataset.i)], box.checked)));
    }
  }

  async run(fn, done = null) {
    this.busy = true;
    this.render();
    try {
      await fn();
      if (done) toast(done);
      return true;
    } catch (e) {
      console.error(e);
      toast(e.message, true);
      await this.store.reloadChecklist().catch(() => {}); // show what's there now
      return false;
    } finally {
      this.busy = false;
      this.render();
    }
  }
}

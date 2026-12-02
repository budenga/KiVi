// Bill of materials built from the schematic (falls back to the board).

import { $, escapeHtml, refCompare } from "./ui.js";
import { projectParts, extraColumns, groupParts, bomCsv } from "../bom/model.js";
import { lineMpn, partWarnings, mpnKey } from "../sourcing/normalize.js";
import { errorsText, lifecycleHtml, linkHtml, priceHtml, stockHtml } from "../sourcing/view.js";

export class BomTab {
  constructor(app) {
    this.app = app;
    this.sort = { key: "refs", dir: 1 };
    $("#bom-filter").addEventListener("input", () => this.renderTable());
    $("#bom-group").addEventListener("change", () => this.renderTable());
    $("#bom-csv").addEventListener("click", () => this.download());
    $("#bom-sourcing").addEventListener("click", () => this.checkSourcing(false));
    $("#bom-sourcing-refresh").addEventListener("click", () => this.checkSourcing(true));
  }

  /**
   * The desktop app hands over distributor lookups ({config(), check(mpns, opts)}, src/desktop/sourcing.js);
   * until then the sourcing buttons stay hidden. Data is only fetched when asked for.
   */
  attachSourcing(api) {
    this.sourcing = api;
    this.info = null;
    $("#bom-sourcing").hidden = false;
  }

  async checkSourcing(refresh) {
    if (!this.sourcing || !this.parts) return;
    const note = $("#bom-sourcing-note");
    const buttons = [$("#bom-sourcing"), $("#bom-sourcing-refresh")];
    for (const b of buttons) b.disabled = true;
    note.textContent = "Checking…";
    try {
      const mpns = this.parts.map(lineMpn).filter(Boolean);
      if (!mpns.length) {
        note.textContent = "No part has a manufacturer part number (an MPN field), so there is nothing to look up.";
        return;
      }
      const r = await this.sourcing.check(mpns, { refresh, onProgress: (d, t) => (note.textContent = `Checking… ${d}/${t}`) });
      this.info = r.info;
      this.boards = r.config.qty;
      this.sourcingProviders = r.providers;
      const missing = new Set(mpns.map(mpnKey)).size - r.info.size;
      const problems = errorsText(r.errors);
      note.textContent = r.providers.length
        ? `${r.info.size} of ${new Set(mpns.map(mpnKey)).size} part numbers found${missing ? ` (${missing} unknown to ${r.providers.length > 1 ? "them" : "it"})` : ""}; prices for ${r.config.qty} boards.${problems ? ` ${problems}` : ""}`
        : "No distributor to ask: add a key or switch LCSC on in Settings → Sourcing.";
      $("#bom-sourcing-refresh").hidden = !r.providers.length;
      this.renderTable();
    } catch (e) {
      note.textContent = `Couldn't check sourcing: ${e.message ?? e}`;
    } finally {
      for (const b of buttons) b.disabled = false;
    }
  }

  load(project) {
    this.project = project;
    this.parts = projectParts(project);
    this.extra = extraColumns(this.parts);
    this.renderTable();
  }

  rows() {
    const q = $("#bom-filter").value.trim().toLowerCase();
    let parts = this.parts;
    if (q) parts = parts.filter((p) => [p.ref, p.value, p.footprint, ...Object.values(p.fields)].some((v) => String(v).toLowerCase().includes(q)));
    let rows;
    if ($("#bom-group").checked) {
      rows = groupParts(parts, this.extra);
    } else rows = parts.map((p) => ({ ...p, refs: [p.ref] }));
    const { key, dir } = this.sort;
    const val = (r) => (key === "refs" ? r.refs[0] : key === "qty" ? r.refs.length : key in r ? r[key] : r.fields[key] ?? "");
    rows.sort((a, b) => (key === "qty" ? val(a) - val(b) : refCompare(val(a), val(b))) * dir);
    return rows;
  }

  renderTable() {
    if (!this.parts) return;
    const rows = this.rows();
    const cols = [["refs", "References"], ["qty", "Qty"], ["value", "Value"], ["footprint", "Footprint"], ...this.extra.map((f) => [f, f])];
    const src = this.info ? [["lifecycle", "Lifecycle"], ["stock", "Stock"], ["price", `Unit price ×${this.boards}`], ["source", "Source"]] : [];
    const arrow = (k) => (this.sort.key === k ? (this.sort.dir > 0 ? " ▲" : " ▼") : "");
    const total = rows.reduce((n, r) => n + r.refs.length, 0);
    $("#bom-table").innerHTML =
      `<thead><tr>${cols.map(([k, l]) => `<th data-key="${k}">${escapeHtml(l)}${arrow(k)}</th>`).join("")}${src.map(([, l]) => `<th>${escapeHtml(l)}</th>`).join("")}</tr></thead>` +
      `<tbody>${rows
        .map(
          (r) =>
            `<tr class="${r.dnp ? "dnp" : ""}"><td class="refs">${r.refs.map((x) => `<a class="ref" data-ref="${escapeHtml(x)}">${escapeHtml(x)}</a>`).join(", ")}${r.dnp ? ' <span class="tag warn">DNP</span>' : ""}</td>` +
            `<td class="qty">${r.refs.length}</td><td>${escapeHtml(r.value)}</td><td class="mono" style="font-size:12px">${escapeHtml(r.footprint)}</td>` +
            this.extra.map((f) => `<td>${escapeHtml(r.fields[f] ?? "")}</td>`).join("") +
            (this.info ? this.sourcingCells(r) : "") +
            `</tr>`,
        )
        .join("")}</tbody>` +
      `<tfoot><tr><td class="muted">${rows.length} lines</td><td class="qty">${total}</td><td colspan="${cols.length - 2 + src.length}"></td></tr></tfoot>`;
    for (const th of document.querySelectorAll("#bom-table th[data-key]")) {
      th.addEventListener("click", () => {
        this.sort = { key: th.dataset.key, dir: this.sort.key === th.dataset.key ? -this.sort.dir : 1 };
        this.renderTable();
      });
    }
    for (const a of document.querySelectorAll("#bom-table a.ref")) {
      a.addEventListener("click", () => this.app.crossProbe(a.dataset.ref, this.project.pages.length ? "sch" : "pcb"));
    }
  }

  /** How many parts of the project carry this manufacturer part number (DNP ones aren't bought). */
  totalFor(mpn) {
    const k = mpnKey(mpn);
    return this.parts.filter((p) => !p.dnp && lineMpn(p) && mpnKey(lineMpn(p)) === k).length || 1;
  }

  /** The sourcing cells of one BOM line: priced for this line's quantity × the boards. */
  sourcingCells(r) {
    const mpn = lineMpn(r);
    const info = mpn ? this.info.get(mpnKey(mpn)) : null;
    // What is bought is every part with this number (whatever the grouping, and however the lines were split), not this row's.
    const needed = (mpn ? this.totalFor(mpn) : r.refs.length) * this.boards;
    const warn = partWarnings(info, needed).join("; ");
    return `<td>${lifecycleHtml(info)}</td><td>${stockHtml(info, needed)}</td><td title="${escapeHtml(warn)}">${priceHtml(info, needed)}</td><td>${linkHtml(info)}</td>`;
  }

  download() {
    const rows = this.rows();
    const csv = bomCsv(rows, this.extra);
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([csv], { type: "text/csv" }));
    a.download = `${this.project.name}-bom.csv`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  }
}

// Bill of materials built from the schematic (falls back to the board).

import { $, escapeHtml, refCompare } from "./ui.js";
import { projectParts, extraColumns, groupParts, bomCsv } from "../bom/model.js";

export class BomTab {
  constructor(app) {
    this.app = app;
    this.sort = { key: "refs", dir: 1 };
    $("#bom-filter").addEventListener("input", () => this.renderTable());
    $("#bom-group").addEventListener("change", () => this.renderTable());
    $("#bom-csv").addEventListener("click", () => this.download());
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
    const arrow = (k) => (this.sort.key === k ? (this.sort.dir > 0 ? " ▲" : " ▼") : "");
    const total = rows.reduce((n, r) => n + r.refs.length, 0);
    $("#bom-table").innerHTML =
      `<thead><tr>${cols.map(([k, l]) => `<th data-key="${k}">${escapeHtml(l)}${arrow(k)}</th>`).join("")}</tr></thead>` +
      `<tbody>${rows
        .map(
          (r) =>
            `<tr class="${r.dnp ? "dnp" : ""}"><td class="refs">${r.refs.map((x) => `<a class="ref" data-ref="${escapeHtml(x)}">${escapeHtml(x)}</a>`).join(", ")}${r.dnp ? ' <span class="tag warn">DNP</span>' : ""}</td>` +
            `<td class="qty">${r.refs.length}</td><td>${escapeHtml(r.value)}</td><td class="mono" style="font-size:12px">${escapeHtml(r.footprint)}</td>` +
            this.extra.map((f) => `<td>${escapeHtml(r.fields[f] ?? "")}</td>`).join("") +
            `</tr>`,
        )
        .join("")}</tbody>` +
      `<tfoot><tr><td class="muted">${rows.length} lines</td><td class="qty">${total}</td><td colspan="${cols.length - 2}"></td></tr></tfoot>`;
    for (const th of document.querySelectorAll("#bom-table th")) {
      th.addEventListener("click", () => {
        this.sort = { key: th.dataset.key, dir: this.sort.key === th.dataset.key ? -this.sort.dir : 1 };
        this.renderTable();
      });
    }
    for (const a of document.querySelectorAll("#bom-table a.ref")) {
      a.addEventListener("click", () => this.app.crossProbe(a.dataset.ref, this.project.pages.length ? "sch" : "pcb"));
    }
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

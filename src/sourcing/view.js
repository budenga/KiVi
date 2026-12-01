// HTML snippets for sourcing data in the BOM tab and the BOM diff (strings only,
// so they can be tested without a DOM).

import { formatMoney, formatPrice, LIFECYCLE_LABELS, lifecycleWarning, PROVIDER_NAMES, unitPrice } from "./normalize.js";

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

/** Lifecycle as a tag; the ones to avoid are highlighted. */
export function lifecycleHtml(info) {
  if (!info) return `<span class="muted">—</span>`;
  return `<span class="tag${lifecycleWarning(info.lifecycle) ? " warn" : ""}" title="${esc(`According to ${PROVIDER_NAMES[info.provider] ?? info.provider}`)}">${esc(LIFECYCLE_LABELS[info.lifecycle] ?? info.lifecycle)}</span>`;
}

/** Stock, red-ish (the warn tag) when it can't cover `needed`. */
export function stockHtml(info, needed) {
  if (!info || info.stock === null) return `<span class="muted" title="The provider gives no stock figure">—</span>`;
  const n = info.stock.toLocaleString("en");
  return info.stock < needed ? `<span class="tag warn" title="${esc(`${needed} needed`)}">${esc(n)}</span>` : esc(n);
}

/** Unit price for `needed` pieces, with a note when the part is only sold from a larger quantity. */
export function priceHtml(info, needed) {
  const p = info && unitPrice(info, needed);
  if (!p) return `<span class="muted">—</span>`;
  const moq = info.moq > needed ? ` <span class="muted" title="Minimum order ${info.moq}">MOQ ${info.moq}</span>` : "";
  return `${esc(formatPrice(p.price, p.currency))}${moq}`;
}

/** The part's page at the provider. */
export function linkHtml(info) {
  if (!info?.url) return "";
  return `<a href="${esc(info.url)}" target="_blank" rel="noopener noreferrer">${esc(PROVIDER_NAMES[info.provider] ?? info.provider)}</a>`;
}

/** One line for errors of the last check: "Mouser: rejected: …". */
export function errorsText(errors) {
  return Object.entries(errors ?? {}).map(([p, m]) => `${PROVIDER_NAMES[p] ?? p}: ${m}`).join(" · ");
}

/** The cost-change sentence of a BOM diff. @param {{delta: object, unpriced: string[]}} r */
export function costHtml(r, boards) {
  const parts = Object.entries(r.delta).map(([cur, v]) => esc(formatMoney(v, cur)));
  const main = parts.length ? `<strong>${parts.join(" and ")}</strong> per board at ${boards} boards` : "No change in cost that could be priced";
  const un = r.unpriced.length ? `; ${r.unpriced.length} line${r.unpriced.length > 1 ? "s" : ""} without a price (${esc(r.unpriced.slice(0, 6).join(", "))}${r.unpriced.length > 6 ? "…" : ""}) not counted` : "";
  return `Cost change: ${main}${un}.`;
}

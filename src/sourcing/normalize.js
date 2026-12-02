// Distributor data for the BOM (see src-tauri/src/sourcing.rs): choosing and
// combining what the providers answered, prices at a quantity, warnings for added
// parts and the cost change of a BOM diff. Pure, no DOM, no Tauri: runs under gjs,
// Node and in the pages.
//
// A provider's part (from the Rust side): {provider, mpn, manufacturer, description,
// lifecycle ("active"|"nrnd"|"eol"|"obsolete"|"unknown"), stock (null = unknown), moq,
// priceBreaks: [{qty, price, currency}], url, datasheet}.

import { mpnOf } from "../bom/model.js";

/** Which provider's numbers show when several know a part. */
export const PROVIDER_ORDER = ["digikey", "mouser", "lcsc"];
export const PROVIDER_NAMES = { digikey: "DigiKey", mouser: "Mouser", lcsc: "LCSC" };
export const CACHE_TTL_MS = 24 * 3600 * 1000;
export const DEFAULTS = { qty: 100, currency: "USD", lcsc: true };

const LIFECYCLE_RANK = { unknown: 0, active: 1, nrnd: 2, eol: 3, obsolete: 4 };
export const LIFECYCLE_LABELS = { active: "Active", nrnd: "Not for new designs", eol: "End of life", obsolete: "Obsolete", unknown: "Unknown" };

/** The sourcing settings, with bad values replaced by the defaults. @param {object} s  settings() */
export function readConfig(s = {}) {
  const c = s.sourcing ?? {};
  const qty = Number.isFinite(c.qty) && c.qty >= 1 ? Math.min(Math.floor(c.qty), 1_000_000) : DEFAULTS.qty;
  const currency = typeof c.currency === "string" && /^[A-Za-z]{3}$/.test(c.currency) ? c.currency.toUpperCase() : DEFAULTS.currency;
  return { qty, currency, lcsc: c.lcsc !== false };
}

/** The part number a lookup should use for a BOM line (`mpn` of a diff line, or the part's fields), or "". */
export const lineMpn = (line) => (line?.mpn ?? (line?.fields ? mpnOf(line) : "")) || "";
export const mpnKey = (mpn) => String(mpn).trim().toLowerCase();

/** The cache key of one provider's answer for one number. DigiKey's prices depend on the currency asked for. */
export function cacheKey(provider, mpn, currency) {
  return `${provider}${provider === "digikey" ? `/${currency}` : ""}:${mpnKey(mpn)}`;
}

/** Whether a cached entry ({at, part}) can still be used. */
export function isFresh(entry, now, ttl = CACHE_TTL_MS) {
  return !!entry && typeof entry.at === "number" && now - entry.at < ttl && now >= entry.at;
}

/** A part from the Rust side, with every field the page uses in its expected type (or null). */
export function normalisePart(p) {
  if (!p || typeof p !== "object" || !PROVIDER_ORDER.includes(p.provider) || typeof p.mpn !== "string") return null;
  const n = (v) => (Number.isFinite(v) && v >= 0 ? v : 0);
  const link = (u) => (typeof u === "string" && u.startsWith("https://") ? u : null);
  return {
    provider: p.provider,
    mpn: p.mpn,
    manufacturer: String(p.manufacturer ?? ""),
    description: String(p.description ?? ""),
    lifecycle: p.lifecycle in LIFECYCLE_RANK ? p.lifecycle : "unknown",
    stock: p.stock === null || p.stock === undefined ? null : n(p.stock), // null: the provider doesn't say (not the same as 0)
    moq: Math.max(1, n(p.moq)),
    priceBreaks: (Array.isArray(p.priceBreaks) ? p.priceBreaks : [])
      .filter((b) => b && Number.isFinite(b.price) && b.price >= 0)
      .map((b) => ({ qty: Math.max(1, n(b.qty)), price: b.price, currency: String(b.currency ?? "") }))
      .sort((a, b) => a.qty - b.qty),
    url: link(p.url),
    datasheet: link(p.datasheet),
  };
}

/** Unit price for ordering `qty` of a part: the largest price break at or below it (the first if below all). null = no price. */
export function unitPrice(part, qty) {
  const breaks = part?.priceBreaks ?? [];
  if (!breaks.length) return null;
  let pick = breaks[0];
  for (const b of breaks) if (b.qty <= Math.max(qty, part.moq ?? 1)) pick = b;
  return { price: pick.price, currency: pick.currency };
}

/**
 * What to show for one number given every provider's part: the first provider (DigiKey, Mouser, LCSC) that has a price
 * or stock gives the numbers; the lifecycle is the worst any provider reports (a warning from one is enough).
 * @param {object[]} parts  parts of one MPN from different providers
 * @returns {object|null}
 */
export function combine(parts) {
  const list = PROVIDER_ORDER.map((id) => parts.find((p) => p?.provider === id)).filter(Boolean);
  if (!list.length) return null;
  const base = list.find((p) => p.priceBreaks.length || p.stock) ?? list.find((p) => p.stock !== null) ?? list[0];
  const lifecycle = list.map((p) => p.lifecycle).reduce((w, l) => (LIFECYCLE_RANK[l] > LIFECYCLE_RANK[w] ? l : w), "unknown");
  // Stock is what any provider has (DigiKey lists prices for parts it has none of): the largest figure known.
  const stocks = list.map((p) => p.stock).filter((s) => s !== null && s !== undefined);
  const stock = stocks.length ? Math.max(...stocks) : null;
  return { ...base, stock, lifecycle, providers: list.map((p) => p.provider) };
}

/** A warning line for a lifecycle that isn't "active", else null. */
export function lifecycleWarning(lifecycle) {
  return LIFECYCLE_RANK[lifecycle] >= LIFECYCLE_RANK.nrnd ? LIFECYCLE_LABELS[lifecycle] : null;
}

/**
 * Warnings for a part needed `needed` times (BOM quantity × boards): its lifecycle, too little stock, a minimum order above the need.
 * @returns {string[]}
 */
export function partWarnings(info, needed) {
  if (!info) return [];
  const out = [];
  const lc = lifecycleWarning(info.lifecycle);
  if (lc) out.push(lc.toLowerCase());
  if (info.stock !== null && info.stock < needed) out.push(info.stock ? `only ${info.stock} in stock for ${needed}` : "out of stock");
  return out;
}

/**
 * The cost change per board of a BOM diff's changes, at `boards` boards: every line's price comes from its own MPN
 * (after minus before, each as quantity × unit price at quantity × boards). Lines without an MPN or without a price count as
 * unpriced; prices in different currencies are summed per currency.
 * @param {object[]} changes  diffBom() changes
 * @param {(mpn: string) => object|null} infoFor  combine() result of an MPN
 * @returns {{delta: Object<string, number>, unpriced: string[]}}
 */
export function costDelta(changes, infoFor, boards) {
  const delta = {};
  const unpriced = [];
  const lineCost = (line, qty) => {
    if (!qty) return { cost: 0, currency: null };
    const mpn = lineMpn(line);
    const info = mpn ? infoFor(mpn) : null;
    const price = info ? unitPrice(info, qty * boards) : null;
    return price?.currency ? { cost: price.price * qty, currency: price.currency } : null; // a price with no currency can't be added up
  };
  for (const c of changes) {
    const before = c.kind === "added" ? { cost: 0, currency: null } : lineCost(c.before, c.qtyBefore);
    const after = c.kind === "removed" ? { cost: 0, currency: null } : lineCost(c.after, c.qtyAfter);
    if (!before || !after) {
      unpriced.push(c.label);
      continue;
    }
    if (before.currency && after.currency && before.currency !== after.currency) {
      unpriced.push(c.label);
      continue;
    }
    const cur = after.currency ?? before.currency;
    if (!cur) continue; // nothing on either side
    delta[cur] = (delta[cur] ?? 0) + after.cost - before.cost;
  }
  return { delta, unpriced };
}

const SYMBOLS = { USD: "$", EUR: "€", GBP: "£" };

/** "+$0.34" / "−0.12 EUR": a signed amount with its currency. */
export function formatMoney(amount, currency) {
  const rounded = Math.round(amount * 1e4) / 1e4; // float noise (−5.5e-17) is not a change
  const sign = rounded < 0 ? "−" : rounded > 0 ? "+" : "";
  const abs = Math.abs(rounded);
  const digits = abs >= 1 ? 2 : abs >= 0.01 ? 3 : 4;
  const symbol = SYMBOLS[currency];
  const n = abs >= 1 ? abs.toFixed(2) : abs.toFixed(digits).replace(/(\.\d*?)0+$/, "$1").replace(/\.$/, "");
  return symbol ? `${sign}${symbol}${n}` : `${sign}${n} ${currency}`;
}

/** An unsigned price: "$0.016", "0.0187 EUR". */
export function formatPrice(price, currency) {
  const symbol = SYMBOLS[currency];
  const n = price >= 1 ? price.toFixed(2) : price >= 0.01 ? price.toFixed(3) : price.toPrecision(2);
  const t = price >= 1 ? n : String(Number(n));
  return symbol ? `${symbol}${t}` : `${t} ${currency}`;
}

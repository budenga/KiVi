// Sourcing: choosing and combining provider answers, prices at a quantity, warnings,
// the cost change of a BOM diff, and the cached lookup (fake invoke, in-memory cache).
//   gjs -m tests/sourcing.js        node tests/sourcing.js
import { finish } from "./compat.js";
import { cacheKey, combine, costDelta, formatMoney, formatPrice, isFresh, normalisePart, partWarnings, readConfig, unitPrice, CACHE_TTL_MS } from "../src/sourcing/normalize.js";
import { createSourcing } from "../src/sourcing/lookup.js";
import { costHtml, linkHtml, lifecycleHtml, priceHtml, stockHtml } from "../src/sourcing/view.js";
import { diffBom } from "../src/diff/bom-diff.js";

let failures = 0;
const check = (cond, msg) => {
  print(`${cond ? "  ok  " : "  FAIL"} ${msg}`);
  if (!cond) failures++;
};
const eq = (a, b, msg) => check(JSON.stringify(a) === JSON.stringify(b), `${msg}${JSON.stringify(a) === JSON.stringify(b) ? "" : ` (got ${JSON.stringify(a)}, want ${JSON.stringify(b)})`}`);

const part = (provider, mpn, o = {}) => ({ provider, mpn, manufacturer: "", description: "", lifecycle: "active", stock: 1000, moq: 1, priceBreaks: [{ qty: 1, price: 0.1, currency: "USD" }, { qty: 100, price: 0.02, currency: "USD" }, { qty: 1000, price: 0.01, currency: "USD" }], url: null, datasheet: null, ...o });

// ---- config ----
eq(readConfig({}), { qty: 100, currency: "USD", lcsc: true }, "defaults");
eq(readConfig({ sourcing: { qty: 25.9, currency: "eur", lcsc: false } }), { qty: 25, currency: "EUR", lcsc: false }, "values are cleaned");
eq(readConfig({ sourcing: { qty: -3, currency: "EURO", lcsc: "x" } }), { qty: 100, currency: "USD", lcsc: true }, "bad values fall back");

// ---- normalisePart ----
check(normalisePart({ provider: "evil", mpn: "x" }) === null, "unknown provider refused");
check(normalisePart(null) === null && normalisePart({ provider: "mouser" }) === null, "garbage refused");
{
  const p = normalisePart({ provider: "mouser", mpn: "X", stock: "7", lifecycle: "weird", url: "http://x", datasheet: "https://d", priceBreaks: [{ qty: 10, price: 1, currency: "USD" }, { qty: 1, price: 2, currency: "USD" }, { qty: 5, price: "x" }] });
  check(p.stock === 0 && p.lifecycle === "unknown" && p.url === null && p.datasheet === "https://d", "types and links are checked");
  eq(p.priceBreaks.map((b) => b.qty), [1, 10], "breaks sorted, bad ones dropped");
}

// ---- unit price ----
const p1 = part("digikey", "A");
eq(unitPrice(p1, 1), { price: 0.1, currency: "USD" }, "price at 1");
eq(unitPrice(p1, 99).price, 0.1, "below the 100 break");
eq(unitPrice(p1, 100).price, 0.02, "at the 100 break");
eq(unitPrice(p1, 5000).price, 0.01, "above the last break");
eq(unitPrice(part("lcsc", "A", { priceBreaks: [{ qty: 10, price: 0.5, currency: "USD" }] }), 1).price, 0.5, "below the smallest break: the smallest");
check(unitPrice(part("lcsc", "A", { priceBreaks: [] }), 5) === null, "no price");

// ---- combine ----
{
  const c = combine([part("lcsc", "A", { stock: 5 }), part("mouser", "A", { lifecycle: "eol", stock: 7 }), part("digikey", "A", { stock: 9 })]);
  check(c.provider === "digikey" && c.stock === 9, "DigiKey's numbers first");
  check(c.lifecycle === "eol", "worst lifecycle of any provider");
  eq(c.providers, ["digikey", "mouser", "lcsc"], "providers listed in order");
  const d = combine([part("digikey", "A", { stock: 0, priceBreaks: [] }), part("lcsc", "A", { stock: 3 })]);
  check(d.provider === "lcsc", "a provider with neither price nor stock is skipped");
  // Stock is the best any provider has: DigiKey lists prices for a part it has none of
  const e = combine([part("digikey", "A", { stock: 0, priceBreaks: [{ qty: 1, price: 1, currency: "USD" }] }), part("mouser", "A", { stock: 50000 })]);
  check(e.stock === 50000 && partWarnings(e, 100).length === 0, "stock from the provider that has some");
  check(formatMoney(-5.5e-17, "USD") === "$0", "float noise is no change");
  check(combine([]) === null, "nothing known");
  check(combine([part("lcsc", "A", { lifecycle: "unknown" })]).lifecycle === "unknown", "unknown stays unknown");
}

// ---- warnings ----
eq(partWarnings(part("digikey", "A", { lifecycle: "obsolete", stock: 50 }), 100), ["obsolete", "only 50 in stock for 100"], "obsolete and short");
eq(partWarnings(part("digikey", "A", { stock: 0 }), 10), ["out of stock"], "out of stock");
eq(partWarnings(part("digikey", "A"), 100), [], "fine");
eq(partWarnings(null, 5), [], "unknown part: no warning");

// ---- cost delta ----
{
  const mp = (ref, v, mpn) => ({ ref, value: v, footprint: "F", dnp: false, inBom: true, fields: mpn ? { MPN: mpn } : {} });
  const prices = { A: part("digikey", "A"), B: part("digikey", "B", { priceBreaks: [{ qty: 1, price: 1, currency: "USD" }] }), E: part("mouser", "E", { priceBreaks: [{ qty: 1, price: 1, currency: "EUR" }] }) };
  const infoFor = (m) => (prices[m] ? combine([prices[m]]) : null);
  // two B added (priced $1 each), one A removed (price at 100 boards × 1 = $0.02), a part without MPN added
  const before = [mp("R1", "10k", "A"), mp("C1", "1u", "")];
  const after = [mp("U1", "x", "B"), mp("U2", "x", "B"), mp("C1", "1u", ""), mp("C2", "2u", "")];
  const d = diffBom(before, after);
  const r = costDelta(d.changes, infoFor, 100);
  check(Math.abs(r.delta.USD - (2 * 1 - 0.02)) < 1e-9, `cost delta ${JSON.stringify(r.delta)}`);
  eq(r.unpriced, ["C2"], "a part without an MPN is listed as unpriced");
  // quantity change of a priced line: price break by total quantity
  const q = diffBom([mp("R1", "10k", "A")], [mp("R1", "10k", "A"), mp("R2", "10k", "A"), mp("R3", "10k", "A")]);
  const rq = costDelta(q.changes, infoFor, 1000);
  check(Math.abs(rq.delta.USD - (3 * 0.01 - 0.01)) < 1e-9, `quantity change priced at 1000 boards: ${JSON.stringify(rq.delta)}`);
  // mixed currencies are kept apart, never added together
  const m = diffBom([], [mp("U1", "x", "B"), mp("U2", "y", "E")]);
  const rm = costDelta(m.changes, infoFor, 1);
  check(rm.delta.USD === 1 && rm.delta.EUR === 1, `per currency ${JSON.stringify(rm.delta)}`);
  check(costDelta([], infoFor, 100).unpriced.length === 0, "no changes, no cost");
}

// ---- money formatting ----
eq([formatMoney(0.34, "USD"), formatMoney(-0.125, "EUR"), formatMoney(12, "CHF"), formatMoney(0.0004, "USD")], ["+$0.34", "−€0.125", "+12.00 CHF", "+$0.0004"], "signed amounts");
eq([formatPrice(0.016, "USD"), formatPrice(0.0187, "EUR"), formatPrice(2.5, "GBP"), formatPrice(0.00084, "USD")], ["$0.016", "€0.019", "£2.50", "$0.00084"], "unit prices");

// ---- html snippets ----
{
  const i = combine([part("digikey", "A", { lifecycle: "eol", stock: 5, url: "https://x/y?a=1&b=<2>", moq: 10 })]);
  check(/class="tag warn"/.test(lifecycleHtml(i)) && !/warn/.test(lifecycleHtml(combine([part("digikey", "A")]))), "lifecycle highlighted only when to be avoided");
  check(/tag warn/.test(stockHtml(i, 100)) && !/tag/.test(stockHtml(i, 3)), "short stock highlighted");
  check(/MOQ 10/.test(priceHtml(i, 1)) && priceHtml(null, 1).includes("—"), "MOQ note, no data → dash");
  check(!/<2>/.test(linkHtml(i)) && /rel="noopener noreferrer"/.test(linkHtml(i)), "links escaped, noopener");
  check(/\+\$1/.test(costHtml({ delta: { USD: 1 }, unpriced: ["R1"] }, 100)) && /1 line without a price/.test(costHtml({ delta: { USD: 1 }, unpriced: ["R1"] }, 100)), "cost sentence");
}

// ---- cache freshness ----
check(isFresh({ at: 1000 }, 1000 + CACHE_TTL_MS - 1) && !isFresh({ at: 1000 }, 1000 + CACHE_TTL_MS) && !isFresh(undefined, 5) && !isFresh({ at: 5000 }, 1000), "24 h TTL, nothing from the future");
check(cacheKey("mouser", " ABC ", "EUR") === "mouser:abc" && cacheKey("digikey", "ABC", "EUR") === "digikey/EUR:abc", "cache keys");

// unknown stock (jlcsearch's null) is not out of stock
{
  const u = normalisePart({ provider: "lcsc", mpn: "U", stock: null, priceBreaks: [] });
  check(u.stock === null, "null stock stays unknown");
  eq(partWarnings(u, 100), [], "no stock warning for unknown stock");
  check(/—/.test(stockHtml(u, 100)) && !/tag/.test(stockHtml(u, 100)), "unknown stock shows a dash, not a warning");
  check(combine([part("lcsc", "U", { stock: null, priceBreaks: [] }), part("mouser", "U", { stock: 0, priceBreaks: [] })]).provider === "mouser", "a known zero beats an unknown stock");
}

// ---- the lookup with a fake invoke and a memory cache ----
{
  const mem = new Map();
  const cache = { get: async (k) => mem.get(k), put: async (k, v) => void mem.set(k, v) };
  const calls = [];
  let fail = null;
  const invoke = async (cmd, args) => {
    calls.push({ cmd, ...args });
    if (fail === args.provider) throw new Error("rejected: mouser refused the key (HTTP 403)");
    return { parts: args.mpns.filter((m) => m !== "NOPE").map((m) => ({ ...part(args.provider, m), stock: 10 })), notFound: args.mpns.filter((m) => m === "NOPE") };
  };
  let t = 1_000_000;
  const s = createSourcing({ invoke, cache, now: () => t });
  const opts = { providers: ["lcsc", "mouser"], currency: "USD" };
  let r = await s.lookup(["A", "a", "B", "NOPE", " "], opts);
  eq(calls.map((c) => [c.provider, c.mpns.length]), [["mouser", 3], ["lcsc", 3]], "one call per provider, numbers deduplicated (case-insensitively), providers in preference order");
  check(r.info.size === 2 && r.info.get("a").provider === "mouser" && !r.info.has("nope"), "info per number; unknown numbers absent");
  check(mem.size === 4 && !mem.has("lcsc:nope"), "successes cached, 'not found' is not");
  calls.length = 0;
  r = await s.lookup(["A", "B"], opts);
  check(calls.length === 0 && r.fromCache === 4, "second time: all from the cache");
  r = await s.lookup(["A", "NOPE"], opts);
  eq(calls.map((c) => [c.provider, c.mpns]), [["mouser", ["NOPE"]], ["lcsc", ["NOPE"]]], "a number that was not found is asked again");
  calls.length = 0;
  t += CACHE_TTL_MS + 1;
  await s.lookup(["A"], opts);
  check(calls.length === 2, "stale entries are asked again");
  calls.length = 0;
  await s.lookup(["A"], { ...opts, refresh: true });
  check(calls.length === 2, "Refresh prices ignores the cache");
  // a provider that fails leaves a note; the others answer; nothing from it is cached
  mem.clear();
  fail = "mouser";
  r = await s.lookup(["A"], opts);
  check(/rejected/.test(r.errors.mouser) && r.info.get("a").provider === "lcsc" && ![...mem.keys()].some((k) => k.startsWith("mouser")), "failing provider: error noted, other still answers, no failure cached");
  // a provider that stopped part-way: what it gave is shown (and cached), the rest is not, and a note says so
  mem.clear();
  fail = null;
  const partialInvoke = async (cmd, args) => (args.provider === "lcsc" ? { parts: [{ ...part("lcsc", "A"), stock: 3 }], notFound: [], error: "rate limited: lcsc says too many requests, try again in a minute" } : { parts: [], notFound: [] });
  const ps = createSourcing({ invoke: partialInvoke, cache, now: () => t });
  r = await ps.lookup(["A", "B"], { providers: ["lcsc"], currency: "USD" });
  check(/^partial: rate limited/.test(r.errors.lcsc) && r.info.has("a") && !r.info.has("b") && [...mem.keys()].join() === "lcsc:a", "partial answer: shown with a note, only the answered part cached");
  // a corrupt cache entry is ignored
  mem.clear();
  mem.set("lcsc:a", { at: t, part: { provider: "lcsc" } });
  calls.length = 0;
  await s.lookup(["A"], { providers: ["lcsc"], currency: "USD" });
  check(calls.length === 1, "an unreadable cached entry is asked again");
  // big lists go in chunks
  calls.length = 0;
  await s.lookup(Array.from({ length: 120 }, (_, i) => `P${i}`), { providers: ["lcsc"], currency: "USD" });
  eq(calls.map((c) => c.mpns.length), [50, 50, 20], "chunks of 50");
}

print(failures ? `${failures} failed` : "all passed");
finish(failures);

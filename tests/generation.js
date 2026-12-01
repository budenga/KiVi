// The render guard that keeps one account's list rows out of another's (gjs, no network).
//   gjs -m tests/generation.js

import { makeGuard } from "../src/desktop/generation.js";

let failures = 0;
const check = (name, got, want) => {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  if (!ok) failures++;
  print(`${ok ? "ok  " : "FAIL"} ${name}${ok ? "" : `\n     got  ${JSON.stringify(got)}\n     want ${JSON.stringify(want)}`}`);
};

const g = makeGuard();
const a = g.start();
check("a running render is current", g.stale(a), false);
const b = g.start();
check("a newer render makes the older one stale", [g.stale(a), g.stale(b)], [true, false]);

// A render that awaits, with a switch in the middle: only the latest writes.
const written = [];
const render = async (account, delay) => {
  const gen = g.start();
  await new Promise((r) => setTimeout(r, delay));
  if (g.stale(gen)) return;
  written.push(account);
};
await Promise.all([render("A", 30), (async () => { await new Promise((r) => setTimeout(r, 5)); await render("B", 5); })()]);
check("the previous account's slow answer is dropped", written, ["B"]);
check("guards are independent", (() => { const x = makeGuard(), y = makeGuard(); const gx = x.start(); y.start(); y.start(); return x.stale(gx); })(), false);

if (failures) {
  print(`${failures} failed`);
  throw new Error("tests failed");
}
print("all passed");

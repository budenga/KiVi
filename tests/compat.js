// Lets a test written for gjs (`gjs -m tests/x.js`) also run under Node
// (`node tests/x.js`), which is how the tests are run on machines without gjs:
// the few gjs globals and file helpers they use, on Node's fs when gjs is absent.
//
// Usage: `import { readText, kicadDemos, exists, listDir } from "./compat.js";`

const isGjs = typeof imports !== "undefined" && typeof imports.system !== "undefined";
if (!isGjs && typeof globalThis.print === "undefined") globalThis.print = (...a) => console.log(...a);

const node = isGjs ? null : { fs: await import("node:fs"), path: await import("node:path"), url: await import("node:url") };
const gjs = isGjs ? await import("./gjs-fs.js") : null;

export const readText = (p) => (isGjs ? gjs.readText(p) : node.fs.readFileSync(p, "utf8"));
export const readBytes = (p) => (isGjs ? gjs.readBytes(p) : new Uint8Array(node.fs.readFileSync(p)));
export const writeText = (p, t) => {
  if (isGjs) return gjs.writeText(p, t);
  node.fs.mkdirSync(node.path.dirname(p), { recursive: true });
  node.fs.writeFileSync(p, t);
};
export const exists = (p) => (isGjs ? gjs.exists(p) : node.fs.existsSync(p));
export const listDir = (p) => (isGjs ? gjs.listDir(p) : node.fs.readdirSync(p, { withFileTypes: true }).map((e) => ({ name: e.name, dir: e.isDirectory() })));

/** KiCad's demo projects directory (tests/kicad-demos), or a sub-path of it. */
export function kicadDemos(sub = "") {
  if (isGjs) return gjs.kicadDemos(sub);
  const dir = node.path.join(node.path.dirname(node.url.fileURLToPath(import.meta.url)), "kicad-demos");
  if (!node.fs.existsSync(`${dir}/VERSION`)) {
    console.error("KiCad demo projects not found: run  python3 tools/fetch_demos.py  first");
    process.exit(2);
  }
  return sub ? `${dir}/${sub}` : dir;
}

/** The tests directory (works in gjs, which has no global URL, and in Node). */
export function testDir() {
  if (isGjs) return gjs.testsDir();
  return node.path.dirname(node.url.fileURLToPath(import.meta.url));
}

/** Exit with a failing status when `failures` > 0 (gjs and Node). */
export function finish(failures) {
  if (isGjs) imports.system.exit(failures ? 1 : 0);
  else process.exit(failures ? 1 : 0);
}

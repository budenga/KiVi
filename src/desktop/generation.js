// A render that awaits (network) must not write into the page if a newer render
// has started meanwhile, e.g. the user switched account while a list was loading:
// the older answers belong to the previous account. Pure, so it runs under gjs.

/**
 * @returns {{start: () => number, stale: (gen: number) => boolean}}
 */
export function makeGuard() {
  let current = 0;
  return {
    /** Begin a render; it keeps the number it gets back. */
    start: () => ++current,
    /** Whether a newer render has started since `gen`. */
    stale: (gen) => gen !== current,
  };
}

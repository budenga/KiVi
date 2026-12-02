// Asking the distributors for a list of part numbers, through the Rust side
// (`sourcing_lookup`) and a cache. Nothing here touches the DOM, IndexedDB or
// Tauri directly: the caller passes `invoke` and a cache ({get(key), put(key, entry)}),
// so the same code runs in the pages and in the tests.
//
// Only successes are cached (a failure or a "not found" is asked again next time:
// CLAUDE.md, never cache failures). A provider that fails leaves a note in `errors`
// and the others still answer.

import { cacheKey, combine, isFresh, mpnKey, normalisePart, PROVIDER_ORDER } from "./normalize.js";

const CHUNK = 50;

/**
 * @param {object} deps  {invoke, cache, now?}
 * @returns {{lookup: (mpns: string[], opts: object) => Promise<{info: Map<string, object>, errors: Object<string,string>, requested: number, fromCache: number}>}}
 */
export function createSourcing({ invoke, cache, now = () => Date.now() }) {
  return {
    /**
     * @param {string[]} mpns
     * @param {{providers: string[], currency: string, refresh?: boolean, onProgress?: (done: number, total: number) => void}} opts
     *   `providers`: the ones to ask (those with a key, and "lcsc" when it's switched on)
     * @returns info: Map<lower-case MPN, combine() result>; errors: provider → fixed message ("rejected: …" for a refused key)
     */
    async lookup(mpns, { providers, currency, refresh = false, onProgress = () => {} }) {
      const wanted = [...new Map(mpns.map((m) => String(m).trim()).filter(Boolean).map((m) => [mpnKey(m), m])).values()];
      const partsBy = new Map(); // mpnKey → parts
      const errors = {};
      let fromCache = 0;
      const total = wanted.length * providers.length;
      let done = 0;
      const add = (mpn, part) => {
        const k = mpnKey(mpn);
        if (!partsBy.has(k)) partsBy.set(k, []);
        partsBy.get(k).push(part);
      };
      for (const provider of PROVIDER_ORDER.filter((p) => providers.includes(p))) {
        const missing = [];
        const stale = new Map(); // refresh: what the cache has, kept for the numbers the provider fails to answer
        const answered = new Set();
        for (const mpn of wanted) {
          const entry = await cache.get(cacheKey(provider, mpn, currency));
          const part = isFresh(entry, now()) ? normalisePart(entry.part) : null;
          if (part && !refresh) {
            add(mpn, part);
            fromCache++;
            done++;
          } else {
            if (part) stale.set(mpn, part);
            missing.push(mpn);
          }
        }
        onProgress(done, total);
        for (let i = 0; i < missing.length; i += CHUNK) {
          const chunk = missing.slice(i, i + CHUNK);
          let answer;
          try {
            answer = await invoke("sourcing_lookup", { provider, mpns: chunk, currency });
          } catch (e) {
            errors[provider] = String(e?.message ?? e);
            break; // a refused key or a rate limit won't get better with the next chunk
          }
          // A provider that stopped part-way (rate limit…) still gave what it had; the rest isn't cached and a note says so.
          if (answer?.error) errors[provider] = `partial: ${answer.error}`;
          for (const raw of answer?.parts ?? []) {
            const part = normalisePart(raw);
            if (!part) continue;
            add(part.mpn, part);
            answered.add(part.mpn);
            await cache.put(cacheKey(provider, part.mpn, currency), { at: now(), part });
          }
          done += chunk.length;
          onProgress(done, total);
          if (answer?.error) break;
        }
        // A refresh the provider couldn't answer keeps the earlier (still fresh) numbers instead of blanking them.
        for (const [mpn, part] of stale) if (!answered.has(part.mpn) && !answered.has(mpn)) add(mpn, part);
      }
      const info = new Map();
      for (const [k, parts] of partsBy) {
        const c = combine(parts);
        if (c) info.set(k, c);
      }
      return { info, errors, requested: wanted.length, fromCache };
    },
  };
}

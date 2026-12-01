// Tokens in the OS credential store (src-tauri/src/secrets.rs). Loaded by
// ui.js before any page code runs (top-level await there), so every page has
// its tokens before its first request; the page code keeps reading `tokenFor`
// and `settings()` as before (ui.js joins the secrets in and strips them out).
// Where there is no credential store (no keyring daemon, a plain browser) the
// tokens stay in settings, as in earlier versions.
//
// Reads are lazy: at start only the accounts in `settings.accounts` (the
// active one) are read; any other saved account is read by `vault.load(name)`
// when the user switches to it (see accounts). The Rust side reads each item
// at most once per run, so this never asks the store twice.
//
// The first read of a run can wait for the user (the macOS Keychain prompt may
// even be behind other windows): after 3 s the page says so, after 60 s it
// carries on signed out with a note, and if the answer arrives later it is used
// (the Rust side has it cached) and the page reloads. Nothing ever reads again
// while that first read is pending.

import { entries, joinAccount, needsMigration, setEntry, splitAccount, withSecrets, withoutSecrets } from "./secrets-logic.js";

const T = window.__TAURI__;
const invoke = (cmd, args) => T.core.invoke(cmd, args);
const FORGE_IDS = ["github", "gitlab"];
const validName = (id) => typeof id === "string" && FORGE_IDS.includes(id.split(":")[0]);
/** Entry names of the accounts in settings.accounts (the active one). */
const activeNames = (s) => Object.keys(s.accounts ?? {}).filter((id) => FORGE_IDS.includes(id));

export const SLOW_AFTER_MS = 3000;
export const GIVE_UP_AFTER_MS = 60_000;

/** A small note at the bottom of the page that doesn't block anything. */
function showNote(text) {
  const el = document.createElement("div");
  el.setAttribute("role", "status");
  el.className = "keychain-wait";
  el.style.cssText = "position:fixed;left:16px;bottom:16px;max-width:420px;padding:10px 14px;border-radius:8px;background:#1f2328;color:#fff;font:13px system-ui,sans-serif;z-index:2147483000;box-shadow:0 2px 12px rgba(0,0,0,.4)";
  el.textContent = text;
  document.body.appendChild(el);
  return el;
}

const store = /Mac OS X|Macintosh/.test(navigator.userAgent) ? "macOS Keychain" : "system credential store";

const emptyVault = (error) => ({ available: false, error, secrets: {}, join: (s) => s, strip: null, load: async () => false, problem: null });

/**
 * Open the credential store, read the active account's secret, migrate tokens still in settings.
 * @param {{getRaw: () => object, saveRaw: (s: object) => void, toast: (m: string, e?: boolean) => void}} io
 * @param {{slowAfter?: number, giveUpAfter?: number}} [limits]  for tests
 */
export async function openVault(io, { slowAfter = SLOW_AFTER_MS, giveUpAfter = GIVE_UP_AFTER_MS } = {}) {
  const vault = { available: false, error: null, secrets: {}, join: (s) => withSecrets(s, vault.secrets), strip: null, load: null, problem: null };
  const init = fill(vault, io); // never rejects
  let waiting = null;
  const slow = setTimeout(() => (waiting = showNote(`Waiting for the ${store}… approve the request (it may be behind other windows)`)), slowAfter);
  let timer;
  const outcome = await Promise.race([init.then(() => "done"), new Promise((resolve) => (timer = setTimeout(() => resolve("timeout"), giveUpAfter)))]);
  clearTimeout(slow);
  clearTimeout(timer);
  if (outcome === "done") {
    waiting?.remove();
    return vault;
  }
  // No answer: carry on signed out. No second read is issued; when the first one is answered the page reloads and finds it cached.
  waiting?.remove();
  const note = showNote(`The ${store} didn't answer, so KiVi is signed out for now. If you approve the request later, it will pick up your sign-in.`);
  init.then(() => {
    note.remove();
    if (vault.available) location.reload();
  });
  return emptyVault(`the ${store} didn't answer in time`);
}

/** Probe the store, read the active accounts' secrets, set up writes, migrate. Resolves when done; errors only mark the vault unavailable. */
async function fill(vault, { getRaw, saveRaw, toast }) {
  try {
    let status = null;
    try {
      status = await invoke("secret_status");
    } catch (e) {
      status = { available: false, error: String(e) };
    }
    vault.error = status?.available ? null : status?.error ?? "no credential store"; // the mock answers null: no store
    if (!status?.available) return;

    try {
      const names = activeNames(getRaw());
      const got = names.length ? ((await invoke("secret_get_many", { accounts: names })) ?? {}) : {};
      for (const [k, v] of Object.entries(got)) vault.secrets[k] = JSON.parse(v);
    } catch (e) {
      // A parse error can quote the value: never print it. Tokens stay where they are rather than get lost.
      console.warn("couldn't read the credential store");
      vault.error = e instanceof SyntaxError ? "an entry in the credential store is unreadable" : String(e);
      return;
    }
    vault.available = true;

    // Writes go one after another per account (a rotated refresh token is single-use: the last one must win), and
    // the token stays in settings until its write has succeeded, so a reload or a refused write can't lose the sign-in.
    const pending = new Set();
    const chains = new Map();
    const put = (id, secret) => {
      pending.add(id);
      const run = (chains.get(id) ?? Promise.resolve()).then(async () => {
        try {
          await invoke("secret_set", { account: id, value: JSON.stringify(secret) });
          const raw = getRaw();
          const acc = entries(raw).find(([name]) => name === id)?.[1];
          // Strip it from settings now, unless it changed again meanwhile (that write strips it).
          if (acc?.token === secret.token && vault.secrets[id] === secret) saveRaw(setEntry(raw, id, splitAccount(acc).meta));
        } catch {
          console.warn(`couldn't store the ${id} sign-in in the credential store`);
          vault.problem = "refused"; // Settings says so; the token stays in settings
          toast("The system credential store refused your sign-in: KiVi keeps it in its own storage", true);
          if (vault.secrets[id] === secret) delete vault.secrets[id];
        }
      });
      const tail = run.finally(() => {
        if (chains.get(id) === tail) {
          chains.delete(id);
          pending.delete(id);
        }
      });
      chains.set(id, tail);
    };
    const drop = (id) => {
      const run = (chains.get(id) ?? Promise.resolve()).then(() => invoke("secret_delete", { account: id })).catch(() => console.warn(`couldn't remove the ${id} sign-in from the credential store`));
      chains.set(id, run);
    };
    vault.strip = (s) => {
      const { stored, write, remove } = withoutSecrets(s, vault.secrets, true, pending);
      for (const [id, secret] of Object.entries(write)) {
        vault.secrets[id] = secret;
        put(id, secret);
      }
      for (const id of remove) {
        delete vault.secrets[id];
        drop(id);
      }
      return stored;
    };
    /** Read a saved account's secret when it's needed (a switch); false if the store has none. */
    vault.load = async (name) => {
      if (vault.secrets[name]) return true;
      const got = (await invoke("secret_get_many", { accounts: [name] })) ?? {};
      if (!got[name]) return false;
      vault.secrets[name] = JSON.parse(got[name]);
      return true;
    };

    // Another window (or process) changed an account: take its new secret (not the echo of our own writes).
    try {
      T.event.listen("secrets-changed", async (e) => {
        const id = e.payload?.account;
        if (!validName(id) || pending.has(id) || !(id in vault.secrets)) return; // saved accounts nobody loaded aren't tracked
        try {
          const got = (await invoke("secret_get_many", { accounts: [id] })) ?? {};
          if (pending.has(id)) return;
          if (got[id]) vault.secrets[id] = JSON.parse(got[id]);
          else delete vault.secrets[id];
        } catch {
          console.warn("couldn't reload the sign-in");
        }
      });
    } catch {
      console.warn("couldn't listen for sign-in changes from other windows");
    }

    // Migration: tokens still in settings move to the store; they leave settings only once stored.
    for (const [name, acc] of entries(getRaw())) {
      if (!needsMigration(acc)) continue;
      const { meta, secret } = splitAccount(acc);
      try {
        await invoke("secret_set", { account: name, value: JSON.stringify(secret) });
        vault.secrets[name] = secret;
        const now = entries(getRaw()).find(([n]) => n === name)?.[1];
        if (now?.token === acc.token) saveRaw(setEntry(getRaw(), name, meta));
      } catch {
        console.warn(`couldn't move the ${name} sign-in to the credential store`); // settings untouched
        vault.problem = "refused";
      }
    }
    // An active account that says it's in the store but isn't there (the store was reset): signed out. (Saved accounts
    // are only read when switched to, which says so then.) All windows share the Rust side's one read.
    let now = getRaw();
    for (const name of activeNames(now)) if (now.accounts[name]?.inKeychain && !vault.secrets[name]) now = setEntry(now, name, null);
    if (now !== getRaw()) saveRaw(now);
  } catch (e) {
    console.warn("credential store unavailable");
    vault.available = false;
    vault.error = String(e);
  }
}

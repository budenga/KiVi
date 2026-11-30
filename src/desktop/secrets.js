// Tokens in the OS credential store (src-tauri/src/secrets.rs). Loaded by
// ui.js before any page code runs (top-level await there), so every page has
// its tokens before its first request; the page code keeps reading `tokenFor`
// and `settings()` as before (ui.js joins the secrets in and strips them out).
// Where there is no credential store (no keyring daemon, a plain browser) the
// tokens stay in settings, as in earlier versions.

import { entries, needsMigration, setEntry, splitAccount, withSecrets, withoutSecrets } from "./secrets-logic.js";

const T = window.__TAURI__;
const invoke = (cmd, args) => T.core.invoke(cmd, args);
const FORGE_IDS = ["github", "gitlab"];
// Entry names of every account in settings; the store can't be listed, so they're asked for by name.
const namesIn = (s) => entries(s).map(([name]) => name);
const validName = (id) => typeof id === "string" && FORGE_IDS.includes(id.split(":")[0]);

const TIMEOUT = 5000;
/** The store can stall (a locked keyring waiting for a prompt, no daemon to activate): after this long the page goes on without it. */
const within = (promise) =>
  Promise.race([promise, new Promise((_, reject) => setTimeout(() => reject(new Error("the credential store didn't answer")), TIMEOUT))]);

/**
 * Probe the store, read the secrets, migrate tokens still in settings.
 * @param {{getRaw: () => object, saveRaw: (s: object) => void, toast: (m: string, e?: boolean) => void}} io
 * @returns {Promise<{available: boolean, error: string|null, secrets: object, strip: Function, join: Function}>}
 */
export async function openVault({ getRaw, saveRaw, toast }) {
  const vault = { available: false, error: null, backend: null, secrets: {}, join: (s) => withSecrets(s, vault.secrets), strip: null };
  let status = null;
  try {
    status = await within(invoke("secret_status"));
  } catch (e) {
    status = { available: false, error: String(e) };
  }
  vault.available = !!status?.available; // the mock answers null: no store
  vault.backend = status?.backend ?? null;
  vault.error = vault.available ? null : status?.error ?? "no credential store";
  if (!vault.available) return vault;

  try {
    const got = (await within(invoke("secret_get_many", { accounts: namesIn(getRaw()) }))) ?? {};
    for (const [k, v] of Object.entries(got)) vault.secrets[k] = JSON.parse(v);
  } catch (e) {
    // Never print the error of a parse: it can quote the value. Tokens stay where they are rather than get lost.
    console.warn("couldn't read the credential store");
    vault.available = false;
    vault.error = e instanceof SyntaxError ? "an entry in the credential store is unreadable" : String(e);
    return vault;
  }

  // Writes go one after another per account (a rotated refresh token is single-use: the last one must win), and
  // the token stays in settings until its write has succeeded, so a reload or a failure can't lose the sign-in.
  const pending = new Set(); // accounts with a write in flight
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
        toast("Couldn't use the system credential store: your sign-in stays in KiVi's own storage", true);
        if (vault.secrets[id] === secret) delete vault.secrets[id]; // the token is still in settings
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

  // Another window changed an account: take its new secret (not the echo of our own writes).
  try {
    T.event.listen("secrets-changed", async (e) => {
      const id = e.payload?.account;
      if (!validName(id) || pending.has(id)) return;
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
    }
  }
  // An account that says it's in the store but isn't there: another window may have just stored it, so look again
  // before treating the store as reset (then it's signed out).
  const missing = entries(getRaw()).filter(([name, acc]) => acc?.inKeychain && !vault.secrets[name]).map(([name]) => name);
  if (missing.length) {
    try {
      const again = (await within(invoke("secret_get_many", { accounts: missing }))) ?? {};
      for (const [k, v] of Object.entries(again)) vault.secrets[k] = JSON.parse(v);
    } catch {
      console.warn("couldn't read the credential store again");
    }
    let now = getRaw();
    for (const name of missing) if (!vault.secrets[name]) now = setEntry(now, name, null);
    saveRaw(now);
  }
  return vault;
}

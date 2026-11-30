// Tokens in the OS credential store (src-tauri/src/secrets.rs). Loaded by
// ui.js before any page code runs (top-level await there), so every page has
// its tokens before its first request; the page code keeps reading `tokenFor`
// and `settings()` as before (ui.js joins the secrets in and strips them out).
// Where there is no credential store (no keyring daemon, a plain browser) the
// tokens stay in settings, as in earlier versions.

import { joinAccount, needsMigration, withSecrets, withoutSecrets } from "./secrets-logic.js";

const T = window.__TAURI__;
const invoke = (cmd, args) => T.core.invoke(cmd, args);
const FORGE_IDS = ["github", "gitlab"];

/**
 * Probe the store, read the secrets, migrate tokens still in settings.
 * @param {{getRaw: () => object, saveRaw: (s: object) => void, toast: (m: string, e?: boolean) => void}} io
 * @returns {Promise<{available: boolean, error: string|null, secrets: object, strip: Function, join: Function}>}
 */
export async function openVault({ getRaw, saveRaw, toast }) {
  const vault = { available: false, error: null, backend: null, secrets: {}, join: (s) => withSecrets(s, vault.secrets), strip: null };
  let status = null;
  try {
    status = await invoke("secret_status");
  } catch (e) {
    status = { available: false, error: String(e) };
  }
  vault.available = !!status?.available; // the mock answers null: no store
  vault.backend = status?.backend ?? null;
  vault.error = vault.available ? null : status?.error ?? "no credential store";
  if (!vault.available) return vault;

  const accountsOf = (s) => Object.keys(s.accounts ?? {}).filter((id) => FORGE_IDS.includes(id));
  try {
    vault.secrets = (await invoke("secret_get_many", { accounts: FORGE_IDS })) ?? {};
    for (const [k, v] of Object.entries(vault.secrets)) vault.secrets[k] = JSON.parse(v);
  } catch (e) {
    console.warn("couldn't read the credential store:", e);
    vault.available = false; // keep tokens where they are rather than lose them
    vault.error = String(e);
    return vault;
  }

  // A write that fails puts the account back in settings, with its token: never lose a sign-in.
  const put = async (id, secret) => {
    try {
      await invoke("secret_set", { account: id, value: JSON.stringify(secret) });
    } catch (e) {
      console.warn(`couldn't store the ${id} sign-in in the credential store:`, e);
      toast("Couldn't use the system credential store: your sign-in stays in KiVi's own storage", true);
      delete vault.secrets[id];
      const raw = getRaw();
      if (raw.accounts?.[id]?.inKeychain) saveRaw({ ...raw, accounts: { ...raw.accounts, [id]: joinAccount(raw.accounts[id], secret) } });
    }
  };
  const drop = (id) => invoke("secret_delete", { account: id }).catch((e) => console.warn(`couldn't remove the ${id} sign-in from the credential store:`, e));
  vault.strip = (s) => {
    const { stored, write, remove } = withoutSecrets(s, vault.secrets, true);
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

  // Migration: tokens still in settings move to the store; they leave settings only once stored.
  const raw = getRaw();
  for (const id of accountsOf(raw)) {
    if (!needsMigration(raw.accounts[id])) continue;
    const { stored, write } = withoutSecrets({ accounts: { [id]: raw.accounts[id] } }, {}, true);
    try {
      await invoke("secret_set", { account: id, value: JSON.stringify(write[id]) });
      vault.secrets[id] = write[id];
      const now = getRaw();
      saveRaw({ ...now, accounts: { ...now.accounts, [id]: stored.accounts[id] } });
    } catch (e) {
      console.warn(`couldn't move the ${id} sign-in to the credential store:`, e); // settings untouched
    }
  }
  // An account that says it's in the store but isn't there (store reset): signed out.
  const now = getRaw();
  const gone = accountsOf(now).filter((id) => now.accounts[id]?.inKeychain && !vault.secrets[id]);
  if (gone.length) {
    const accounts = { ...now.accounts };
    for (const id of gone) delete accounts[id];
    saveRaw({ ...now, accounts });
  }

  // Another window changed an account: take its new secret.
  T.event.listen("secrets-changed", async (e) => {
    const id = e.payload?.account;
    if (!FORGE_IDS.includes(id)) return;
    try {
      const got = (await invoke("secret_get_many", { accounts: [id] })) ?? {};
      if (got[id]) vault.secrets[id] = JSON.parse(got[id]);
      else delete vault.secrets[id];
    } catch (err) {
      console.warn("couldn't reload the sign-in:", err);
    }
  });
  return vault;
}

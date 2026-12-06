import { savedKey } from "./accounts-logic.js";

// How an account is split between settings (everything that isn't secret) and
// the OS credential store (the tokens). Pure, no DOM and no Tauri: runs under
// gjs and Node, like signin-app.js.
//
// A full account (what the rest of the app sees):
//   {token, auth: {clientId, token, refreshToken, expires, refreshExpires, signedInAt}}
// Settings keep the same without the tokens plus `inKeychain: true`; the store
// keeps {token, refreshToken, same}: `same` says auth.token is the token itself
// (what the "pasted token" check needs) so the token isn't stored twice, which
// keeps an item small (Windows Credential Manager: 2560 bytes, UTF-16).
// Items written by earlier builds carry `authToken` instead of `same`: still read.

/**
 * @param {object} acc  a full account
 * @returns {{meta: object, secret: {token: string, refreshToken: string|null, same: boolean}}}
 */
export function splitAccount(acc) {
  const { token, auth, ...rest } = acc;
  const { token: authToken = null, refreshToken = null, ...authMeta } = auth ?? {};
  return {
    meta: { ...rest, auth: auth ? authMeta : null, inKeychain: true },
    secret: { token, refreshToken, same: authToken === token },
  };
}

/** What a stored secret says auth.token is: the token itself, or (a marker that never equals it) something else. */
const authTokenOf = (secret) => (secret.same === undefined ? secret.authToken ?? null : secret.same ? secret.token : "(not the sign-in token)");

/** The inverse of splitAccount. A secret that's missing gives an account with no token (signed out). */
export function joinAccount(meta, secret) {
  const { inKeychain: _in, auth, ...rest } = meta;
  if (!secret?.token) return { ...rest, auth: auth ?? null };
  return { ...rest, token: secret.token, auth: auth ? { ...auth, token: authTokenOf(secret), refreshToken: secret.refreshToken ?? null } : null };
}

/** An account in settings that still holds its token (earlier versions, or the keychain wasn't available). */
export const needsMigration = (acc) => !!acc?.token && !acc.inKeychain;

/** Every account that has a credential-store entry: [entry name, account] (active `<forge>`, saved `<forge>:<login>`). */
export function entries(s) {
  const out = Object.entries(s.accounts ?? {}).map(([id, acc]) => [id, acc]);
  for (const [forge, by] of Object.entries(s.savedAccounts ?? {})) for (const [login, acc] of Object.entries(by ?? {})) out.push([savedKey(forge, login), acc]);
  return out;
}

const mapAccounts = (s, fn) => {
  let out = s;
  if (s.accounts) out = { ...out, accounts: Object.fromEntries(Object.entries(s.accounts).map(([id, acc]) => [id, fn(id, acc)])) };
  if (s.savedAccounts) {
    out = {
      ...out,
      savedAccounts: Object.fromEntries(Object.entries(s.savedAccounts).map(([f, by]) => [f, Object.fromEntries(Object.entries(by ?? {}).map(([l, acc]) => [l, fn(savedKey(f, l), acc)]))])),
    };
  }
  return out;
};

/**
 * Settings as the app sees them: every keychain account joined with its secret.
 * @param {object} s  settings as stored
 * @param {Record<string, object>} secrets  entry name → secret
 */
export const withSecrets = (s, secrets) => mapAccounts(s, (name, acc) => (acc?.inKeychain ? joinAccount(acc, secrets[name]) : acc));

/**
 * Settings as they're stored: accounts with tokens lose them (when `available`),
 * and the secrets to write and to delete are worked out against `known`. An
 * account whose write is new or in `pending` keeps its token in the stored copy
 * until the writer has succeeded and strips it.
 * @returns {{stored: object, write: Record<string, object>, remove: string[]}}
 */
export function withoutSecrets(s, known, available, pending = new Set()) {
  const write = {};
  const kept = new Set();
  if (!available) return { stored: s, write, remove: [] };
  const stored = mapAccounts(s, (name, acc) => {
    if (!acc?.token) {
      if (acc?.inKeychain) kept.add(name);
      return acc;
    }
    const { meta, secret } = splitAccount(acc);
    kept.add(name);
    const changed = JSON.stringify(known[name]) !== JSON.stringify(secret);
    if (changed) write[name] = secret;
    return changed || pending.has(name) ? acc : meta;
  });
  return { stored, write, remove: Object.keys(known).filter((name) => !kept.has(name)) };
}

/** Settings with the account of entry `name` replaced (`acc` null: removed). */
export function setEntry(s, name, acc) {
  const [forge, login] = name.split(":");
  const put = (by, key) => {
    const o = { ...(by ?? {}) };
    if (acc) o[key] = acc;
    else delete o[key];
    return o;
  };
  if (login === undefined) return { ...s, accounts: put(s.accounts, forge) };
  const saved = { ...(s.savedAccounts ?? {}), [forge]: put(s.savedAccounts?.[forge], login) };
  if (!Object.keys(saved[forge]).length) delete saved[forge];
  return { ...s, savedAccounts: saved };
}

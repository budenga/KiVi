// How an account is split between settings (everything that isn't secret) and
// the OS credential store (the tokens). Pure, no DOM and no Tauri: runs under
// gjs and Node, like signin-app.js.
//
// A full account (what the rest of the app sees):
//   {token, auth: {clientId, token, refreshToken, expires, refreshExpires, signedInAt}}
// Settings keep the same without the three tokens plus `inKeychain: true`; the
// store keeps {token, authToken, refreshToken}.

/**
 * @param {object} acc  a full account
 * @returns {{meta: object, secret: {token: string, authToken: string|null, refreshToken: string|null}}}
 */
export function splitAccount(acc) {
  const { token, auth, ...rest } = acc;
  const { token: authToken = null, refreshToken = null, ...authMeta } = auth ?? {};
  return {
    meta: { ...rest, auth: auth ? authMeta : null, inKeychain: true },
    secret: { token, authToken, refreshToken },
  };
}

/** The inverse of splitAccount. A secret that's missing gives an account with no token (signed out). */
export function joinAccount(meta, secret) {
  const { inKeychain: _in, auth, ...rest } = meta;
  if (!secret?.token) return { ...rest, auth: auth ?? null };
  return { ...rest, token: secret.token, auth: auth ? { ...auth, token: secret.authToken, refreshToken: secret.refreshToken } : null };
}

/** An account in settings that still holds its token (earlier versions, or the keychain wasn't available). */
export const needsMigration = (acc) => !!acc?.token && !acc.inKeychain;

/** The signed-in token of an account from settings and the store's secrets, or null. */
export const tokenFrom = (acc, secret) => (acc?.inKeychain ? secret?.token ?? null : acc?.token ?? null);

/**
 * Settings as the app sees them: every keychain account joined with its secret.
 * @param {object} s  settings as stored
 * @param {Record<string, object>} secrets  account id → secret
 */
export function withSecrets(s, secrets) {
  if (!s.accounts) return s;
  const accounts = {};
  for (const [id, acc] of Object.entries(s.accounts)) accounts[id] = acc?.inKeychain ? joinAccount(acc, secrets[id]) : acc;
  return { ...s, accounts };
}

/**
 * Settings as they're stored: accounts with tokens lose them (when `available`),
 * and the secrets to write and to delete are worked out against `known`. An
 * account whose write is in `pending` keeps its token in the stored copy.
 * @returns {{stored: object, write: Record<string, object>, remove: string[]}}
 */
export function withoutSecrets(s, known, available, pending = new Set()) {
  const write = {};
  const remove = [];
  const kept = new Set();
  if (!available) return { stored: s, write, remove };
  const accounts = {};
  for (const [id, acc] of Object.entries(s.accounts ?? {})) {
    if (!acc?.token) {
      accounts[id] = acc;
      continue;
    }
    const { meta, secret } = splitAccount(acc);
    kept.add(id);
    const changed = JSON.stringify(known[id]) !== JSON.stringify(secret);
    if (changed) write[id] = secret;
    // A write that is new or still in flight: the token stays in settings until it has succeeded (then the writer strips it).
    accounts[id] = changed || pending.has(id) ? acc : meta;
  }
  for (const id of Object.keys(known)) if (!kept.has(id) && !accounts[id]?.inKeychain) remove.push(id);
  return { stored: s.accounts ? { ...s, accounts } : s, write, remove };
}

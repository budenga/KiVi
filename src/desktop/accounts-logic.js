// Several saved accounts, one active at a time. Pure (no DOM, no Tauri), so it
// runs under gjs and Node.
//
// Settings shape: `accounts[forgeId]` is the ACTIVE account (so everything that
// reads the signed-in account keeps working), `savedAccounts[forgeId][login]`
// are the others. An account is {login, name?, avatar?, app: {clientId, slug,
// source}, token, auth: {...}}; `app` is the sign-in app that issued its token,
// which stays the one used for its refresh and its repository access.
// Credential-store entries: the active account of a forge is `<forge>`, a saved
// one `<forge>:<login>` (src-tauri/src/secrets.rs validates both).

/** The credential-store entry name of a saved account. */
export const savedKey = (forgeId, login) => `${forgeId}:${login}`;

/** Logins GitHub and GitLab can have; anything else is never saved (it couldn't be a store key). */
export const validLogin = (forgeId, login) =>
  typeof login === "string" && (forgeId === "gitlab" ? /^[A-Za-z0-9_][A-Za-z0-9._-]{0,254}$/ : /^[A-Za-z0-9](?:[A-Za-z0-9_]|-(?=[A-Za-z0-9_])){0,38}$/).test(login); // GitHub: Enterprise Managed Users have "_"

const lower = (s) => String(s).toLowerCase();

/** The active account as {forge, login}, or null. */
export function activeOf(s) {
  const id = Object.keys(s.accounts ?? {}).find((k) => s.accounts[k]?.token);
  return id ? { forge: id, login: s.accounts[id].login ?? null } : null;
}

/** Every saved account, active first: [{forge, login, active}]. */
export function listAccounts(s) {
  const out = [];
  const act = activeOf(s);
  if (act) out.push({ forge: act.forge, login: act.login, active: true });
  for (const [forge, byLogin] of Object.entries(s.savedAccounts ?? {})) for (const login of Object.keys(byLogin ?? {})) out.push({ forge, login, active: false });
  return out;
}

const withSaved = (s, forgeId, login, acc) => ({ ...s, savedAccounts: { ...(s.savedAccounts ?? {}), [forgeId]: { ...(s.savedAccounts?.[forgeId] ?? {}), [login]: acc } } });

function withoutSaved(s, forgeId, login) {
  const byLogin = { ...(s.savedAccounts?.[forgeId] ?? {}) };
  for (const k of Object.keys(byLogin)) if (lower(k) === lower(login)) delete byLogin[k];
  const saved = { ...(s.savedAccounts ?? {}) };
  if (Object.keys(byLogin).length) saved[forgeId] = byLogin;
  else delete saved[forgeId];
  return { ...s, savedAccounts: saved };
}

/** Park the active account in the saved ones, if it has a usable login; otherwise it's dropped (as before several accounts). */
function parkActive(s) {
  const act = activeOf(s);
  if (!act) return s;
  const acc = s.accounts[act.forge];
  const { [act.forge]: _gone, ...rest } = s.accounts;
  s = { ...s, accounts: rest };
  return validLogin(act.forge, act.login) ? withSaved(s, act.forge, act.login, acc) : s;
}

/**
 * Make `acc` the active account (a fresh sign-in). The previous active account
 * is kept as a saved one; signing in again as a saved login replaces its entry
 * instead of adding a duplicate.
 * @returns {{settings: object, duplicate: boolean}}  `duplicate`: this login was already saved
 */
export function addAccount(s, forgeId, acc) {
  const act = activeOf(s);
  const same = (f, l) => f === forgeId && l && acc.login && lower(l) === lower(acc.login);
  const duplicate = same(act?.forge, act?.login) || Object.keys(s.savedAccounts?.[forgeId] ?? {}).some((l) => same(forgeId, l));
  if (act && same(act.forge, act.login)) s = { ...s, accounts: Object.fromEntries(Object.entries(s.accounts).filter(([k]) => k !== act.forge)) };
  else s = parkActive(s);
  if (validLogin(forgeId, acc.login)) s = withoutSaved(s, forgeId, acc.login);
  return { settings: { ...s, accounts: { [forgeId]: acc } }, duplicate };
}

/** Make a saved account the active one; the active one is parked. Unknown account: unchanged. */
export function activate(s, forgeId, login) {
  const key = Object.keys(s.savedAccounts?.[forgeId] ?? {}).find((k) => lower(k) === lower(login));
  if (!key) return s;
  const acc = s.savedAccounts[forgeId][key];
  return { ...withoutSaved(parkActive(s), forgeId, key), accounts: { [forgeId]: acc } };
}

/**
 * Remove an account (active or saved). Removing the active one activates the
 * most recently signed-in saved account, if any.
 */
export function removeAccount(s, forgeId, login) {
  const act = activeOf(s);
  if (act && act.forge === forgeId && lower(act.login ?? "") === lower(login ?? "")) {
    s = { ...s, accounts: {} };
    const all = Object.entries(s.savedAccounts ?? {}).flatMap(([f, by]) => Object.entries(by ?? {}).map(([l, a]) => [f, l, a]));
    if (!all.length) return s;
    const [f, l] = all.reduce((a, b) => ((b[2].auth?.signedInAt ?? 0) > (a[2].auth?.signedInAt ?? 0) ? b : a));
    return activate(s, f, l);
  }
  return withoutSaved(s, forgeId, login);
}

/** Sign out of the active account whatever its login (an account whose login is unknown). */
export function removeActive(s) {
  const act = activeOf(s);
  return act ? removeAccount(s, act.forge, act.login ?? "") : s;
}

/** The app an account was signed in with, else the one given (accounts from before apps were recorded). */
export const appOf = (acc, fallback) => (acc?.app?.clientId ? acc.app : fallback);

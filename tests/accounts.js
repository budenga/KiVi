// Saved accounts, one active at a time (gjs, no network).
//   gjs -m tests/accounts.js

import { activate, activeOf, addAccount, appOf, listAccounts, removeAccount, removeActive, savedKey, validLogin } from "../src/desktop/accounts-logic.js";
import { entries, setEntry, withSecrets, withoutSecrets } from "../src/desktop/secrets-logic.js";

let failures = 0;
const check = (name, got, want) => {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  if (!ok) failures++;
  print(`${ok ? "ok  " : "FAIL"} ${name}${ok ? "" : `\n     got  ${JSON.stringify(got)}\n     want ${JSON.stringify(want)}`}`);
};

const acct = (login, tok, at = 1, app = { clientId: `Iv-${login}`, slug: login, source: "custom" }) => ({ login, token: tok, app, auth: { clientId: app.clientId, token: tok, refreshToken: `r-${tok}`, signedInAt: at } });
const logins = (s) => listAccounts(s).map((a) => `${a.forge}:${a.login}${a.active ? "*" : ""}`);

// first sign-in
let { settings: s, duplicate } = addAccount({}, "github", acct("budenga", "t1", 1));
check("first account is active", [logins(s), duplicate], [["github:budenga*"], false]);

// a second account: the first stays saved
({ settings: s, duplicate } = addAccount(s, "github", acct("work", "t2", 2)));
check("second account active, first saved", logins(s), ["github:work*", "github:budenga"]);
check("the active one is accounts[forge] (the shape the rest of the app reads)", s.accounts.github.token, "t2");
check("the saved one keeps its token and app", [s.savedAccounts.github.budenga.token, s.savedAccounts.github.budenga.app.slug], ["t1", "budenga"]);

// another forge: the active GitHub account is parked, only one active
({ settings: s } = addAccount(s, "gitlab", acct("me", "t3", 3)));
check("a different forge becomes the only active one", [Object.keys(s.accounts), logins(s)], [["gitlab"], ["gitlab:me*", "github:budenga", "github:work"]]);
check("activeOf", activeOf(s), { forge: "gitlab", login: "me" });

// signing in again as a saved login updates it, no duplicate
({ settings: s, duplicate } = addAccount(s, "github", { ...acct("Budenga", "t1b", 4) }));
check("same login again: no duplicate (any case)", [duplicate, logins(s).sort()], [true, ["github:Budenga*", "github:work", "gitlab:me"].sort()]);
check("and uses the new token", s.accounts.github.token, "t1b");
// ... and as the active one
({ settings: s, duplicate } = addAccount(s, "github", acct("budenga", "t1c", 5)));
check("same login as the active one replaces it", [duplicate, logins(s).sort(), s.accounts.github.token], [true, ["github:budenga*", "github:work", "gitlab:me"].sort(), "t1c"]);

// switching
s = activate(s, "github", "work");
check("switch parks the active account", logins(s).sort(), ["github:budenga", "github:work*", "gitlab:me"].sort());
check("switch makes its token the active one", s.accounts.github.token, "t2");
check("switch to an unknown account does nothing", activate(s, "github", "nobody"), s);
check("each account keeps its own app", [appOf(s.accounts.github, null).clientId, appOf(s.savedAccounts.github.budenga, null).clientId], ["Iv-work", "Iv-budenga"]);
check("appOf: account from before apps were recorded", [appOf({ token: "x" }, { clientId: "Z" }), appOf(undefined, null)], [{ clientId: "Z" }, null]);

// removing
let r = removeAccount(s, "github", "budenga");
check("remove a saved account", logins(r).sort(), ["github:work*", "gitlab:me"].sort());
r = removeAccount(s, "github", "work");
check("remove the active one: the most recently signed-in saved one is next", [activeOf(r), logins(r).length], [{ forge: "github", login: "budenga" }, 2]);
let only = addAccount({}, "github", acct("solo", "t", 1)).settings;
check("remove the only account: signed out", [activeOf(removeAccount(only, "github", "solo")), logins(removeAccount(only, "github", "solo"))], [null, []]);
check("removeActive", logins(removeActive(only)), []);
const noLogin = { accounts: { github: { token: "x", auth: null } } };
check("an active account without a login can still be signed out", logins(removeActive(noLogin)), []);
check("an active account without a login is dropped (not saved) when another signs in", logins(addAccount(noLogin, "github", acct("new", "n", 2)).settings), ["github:new*"]);
check("removing nothing", logins(removeAccount(s, "github", "ghost")).length, 3);

// only the active forge counts as signed in (tokenFor / signedInForge read accounts[forge])
check("saved accounts are not signed in", Object.keys(s.accounts), ["github"]);

// logins that can be credential-store names
check("valid github logins", ["budenga", "a-b", "x1", "name_corp"].map((l) => validLogin("github", l)), [true, true, true, true]);
check("invalid github logins", ["", "-a", "_a", "a--", "a b", "../x", "a:b", "x".repeat(40), null].map((l) => validLogin("github", l)), [false, false, false, false, false, false, false, false, false]);
check("gitlab logins allow . and _", [validLogin("gitlab", "first.last_x"), validLogin("gitlab", "_x"), validLogin("gitlab", "a/b")], [true, true, false]);
check("entry names", [savedKey("github", "budenga"), savedKey("gitlab", "me")], ["github:budenga", "gitlab:me"]);
check("an invalid login isn't saved when its account is parked", logins(addAccount({ accounts: { github: acct("bad name", "t") } }, "github", acct("good", "u")).settings), ["github:good*"]);

// the credential store holds saved accounts too
const two = addAccount(addAccount({}, "github", acct("a", "ta", 1)).settings, "github", acct("b", "tb", 2)).settings;
check("entries: active and saved", entries(two).map(([n]) => n), ["github", "github:a"]);
let w = withoutSecrets(two, {}, true);
check("both accounts' tokens go to the store", Object.keys(w.write).sort(), ["github", "github:a"]);
check("a new token stays in settings until its write succeeded", /"ta"/.test(JSON.stringify(w.stored)), true);
const known = Object.fromEntries(Object.entries(w.write));
check("none stays in settings once stored", /"t[ab]"|"r-t[ab]"/.test(JSON.stringify(withoutSecrets(two, known, true).stored)), false);
check("joined back", withSecrets(withoutSecrets(two, known, true).stored, known).savedAccounts.github.a.token, "ta");
check("nothing to write twice", [Object.keys(withoutSecrets(two, known, true).write), withoutSecrets(two, known, true).remove], [[], []]);
const after = removeAccount(two, "github", "a");
check("removing a saved account deletes its entry", withoutSecrets(after, known, true).remove, ["github:a"]);
const sw = activate(two, "github", "a");
w = withoutSecrets(sw, known, true);
check("switching rewrites the swapped entries only", Object.keys(w.write).sort(), ["github", "github:b"]);
check("setEntry (active)", setEntry({ accounts: {} }, "github", { x: 1 }).accounts.github, { x: 1 });
check("setEntry (saved) and removal", [setEntry({}, "github:a", { x: 1 }).savedAccounts.github.a, setEntry(setEntry({}, "github:a", { x: 1 }), "github:a", null).savedAccounts], [{ x: 1 }, {}]);

if (failures) {
  print(`${failures} failed`);
  throw new Error("tests failed");
}
print("all passed");

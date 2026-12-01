// How accounts are split between settings and the OS credential store (gjs, no store).
//   gjs -m tests/secrets.js

import { joinAccount, needsMigration, splitAccount, withSecrets, withoutSecrets } from "../src/desktop/secrets-logic.js";

let failures = 0;
const sorted = (v) => (v && typeof v === "object" ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, sorted(v[k])])) : v);
const check = (name, got, want) => {
  const ok = JSON.stringify(sorted(got)) === JSON.stringify(sorted(want));
  if (!ok) failures++;
  print(`${ok ? "ok  " : "FAIL"} ${name}${ok ? "" : `\n     got  ${JSON.stringify(got)}\n     want ${JSON.stringify(want)}`}`);
};

const full = { token: "T", auth: { clientId: "Iv1", token: "T", refreshToken: "R", expires: 5, refreshExpires: 9, signedInAt: 1 } };

const { meta, secret } = splitAccount(full);
check("split: the tokens leave settings", JSON.stringify(meta).includes('"T"') || JSON.stringify(meta).includes('"R"'), false);
check("split: the rest stays and is marked", meta, { auth: { clientId: "Iv1", expires: 5, refreshExpires: 9, signedInAt: 1 }, inKeychain: true });
check("split: the secret holds the token once, the refresh token and a marker", secret, { token: "T", refreshToken: "R", same: true });
check("join inverts split", joinAccount(meta, secret), full);
check("an item written by an earlier build (authToken) still joins", joinAccount(meta, { token: "T", authToken: "T", refreshToken: "R" }), full);
{
  const pasted = { token: "P", auth: { clientId: "x", token: "T", refreshToken: null } };
  const sp = splitAccount(pasted);
  const back = joinAccount(sp.meta, sp.secret);
  check("a token that isn't the sign-in's own still fails the pasted-token check", back.token !== back.auth.token, true);
}
{
  // Real-size GitHub tokens: what is stored must fit Windows Credential Manager (2560 bytes; the keyring crate stores UTF-16).
  const real = { token: "ghu_" + "a".repeat(36), auth: { clientId: "Iv23liJya5iBKP7blH81", token: "ghu_" + "a".repeat(36), refreshToken: "ghr_" + "b".repeat(76), expires: 1, refreshExpires: 2, signedInAt: 3 } };
  const value = JSON.stringify(splitAccount(real).secret);
  check(`real-size tokens: ${value.length} UTF-16 units (${value.length * 2} bytes) fit 2560 bytes`, value.length * 2 <= 2560, true);
  check("the access token is in the item once", value.split(real.token).length - 1, 1);
}
check("join without a secret: signed out", joinAccount(meta, undefined).token, undefined);
check("join without a secret keeps the app", joinAccount(meta, null).auth.clientId, "Iv1");

const legacy = { token: "T", auth: null };
const l = splitAccount(legacy);
check("legacy account (auth null) round-trips", joinAccount(l.meta, l.secret), legacy);
const noRefresh = { token: "T", auth: { clientId: "x", token: "T", refreshToken: null, expires: null } };
const n = splitAccount(noRefresh);
check("no refresh token round-trips", joinAccount(n.meta, n.secret), noRefresh);

check("needsMigration: token in settings", needsMigration(full), true);
check("needsMigration: already in the keychain", needsMigration(meta), false);
check("needsMigration: nothing", [needsMigration(undefined), needsMigration({})], [false, false]);

// withSecrets / withoutSecrets
const stored = { schDark: true, accounts: { github: meta } };
check("withSecrets joins the secret in", withSecrets(stored, { github: secret }).accounts.github, full);
check("withSecrets leaves other settings", withSecrets(stored, { github: secret }).schDark, true);
check("withSecrets: settings without accounts", withSecrets({ a: 1 }, {}), { a: 1 });
check("withSecrets: account still in settings is untouched", withSecrets({ accounts: { github: full } }, {}).accounts.github, full);

let r = withoutSecrets({ accounts: { github: full } }, {}, true);
check("strip: a new token is written to the store", r.write, { github: secret });
check("strip: the token stays in settings until the write has succeeded", r.stored.accounts.github.token, "T");
r = withoutSecrets({ accounts: { github: full } }, { github: secret }, true);
check("strip: once it's known and nothing is pending it's left out of settings", JSON.stringify(r.stored).includes('"T"'), false);
r = withoutSecrets({ accounts: { github: full } }, { github: secret }, true, new Set(["github"]));
check("strip: a write still in flight keeps the token in settings", [r.stored.accounts.github.token, r.write, r.remove], ["T", {}, []]);
r = withoutSecrets({ accounts: { github: full } }, {}, true);
r = withoutSecrets({ accounts: { github: full } }, { github: secret }, true);
check("strip: an unchanged token isn't written again", [r.write, r.remove], [{}, []]);
r = withoutSecrets({ accounts: { github: { ...full, token: "T2" } } }, { github: secret }, true);
check("strip: a changed token is written", r.write.github.token, "T2");
r = withoutSecrets({ accounts: {} }, { github: secret }, true);
check("strip: signing out removes the entry", r.remove, ["github"]);
r = withoutSecrets({}, { github: secret }, true);
check("strip: settings without accounts remove the entry", r.remove, ["github"]);
r = withoutSecrets({ accounts: { github: full } }, {}, false);
check("no store: nothing changes", [r.stored.accounts.github, r.write, r.remove], [full, {}, []]);
r = withoutSecrets({ accounts: { github: meta } }, { github: secret }, true);
check("strip: an account already stripped stays", [r.stored.accounts.github, r.write, r.remove], [meta, {}, []]);

if (failures) {
  print(`${failures} failed`);
  throw new Error("tests failed");
}
print("all passed");

// The web build's address box (gjs or Node).   gjs -m tests/web.js
import { finish } from "./compat.js";
import { viewerHref } from "../src/web/open.js";

let failures = 0;
const check = (got, want, msg) => {
  const ok = got === want;
  print(`${ok ? "  ok  " : "  FAIL"} ${msg}${ok ? "" : ` (got ${got})`}`);
  if (!ok) failures++;
};

check(viewerHref("greatscottgadgets/hackrf"), "index.html#gh=greatscottgadgets%2Fhackrf", "owner/repo → GitHub");
check(viewerHref("  greatscottgadgets/hackrf.git "), "index.html#gh=greatscottgadgets%2Fhackrf", "trimmed, .git dropped");
check(viewerHref("https://github.com/greatscottgadgets/hackrf/tree/master/hardware"), "index.html#gh=https%3A%2F%2Fgithub.com%2Fgreatscottgadgets%2Fhackrf%2Ftree%2Fmaster%2Fhardware", "a GitHub tree address goes in as typed");
check(viewerHref("https://github.com/o/r/pull/12"), "diff.html#gh=o%2Fr&pr=12", "a pull request address opens the diff");
check(viewerHref("o/r#7"), "diff.html#gh=o%2Fr&pr=7", "owner/repo#N opens the diff");
check(viewerHref("https://gitlab.com/g/s/p/-/merge_requests/3"), "diff.html#gl=g%2Fs%2Fp&pr=3", "a merge request address opens the diff");
check(viewerHref("../x"), null, "dot segments are refused");
check(viewerHref("o/.."), null, "dot segments are refused (end)");
check(viewerHref("github.com/a/b"), "index.html#gh=https%3A%2F%2Fgithub.com%2Fa%2Fb", "a scheme-less address gets https://");
check(viewerHref("https://gitlab.com/riglol/lapod"), "index.html#gl=https%3A%2F%2Fgitlab.com%2Friglol%2Flapod", "GitLab address → gl=");
check(viewerHref("group/sub/project"), "index.html#gl=group%2Fsub%2Fproject", "group/sub/project → GitLab");
check(viewerHref("not a repo"), null, "garbage → null");
check(viewerHref(""), null, "empty → null");
check(viewerHref("http://github.com/a/b"), null, "plain http → null");
check(viewerHref("https://example.com/a/b"), null, "another host → null");

// the web build never uses a token left in this origin's storage
{
  const store = { "kivi.settings": JSON.stringify({ accounts: { github: { token: "ghp_example_not_real", auth: null } }, schDark: true }) };
  globalThis.localStorage = { getItem: (k) => store[k] ?? null, setItem: (k, v) => (store[k] = v) };
  const ui = await import("../src/app/ui.js");
  check(ui.tokenFor("github"), "ghp_example_not_real", "desktop/plain: the stored token is used");
  globalThis.__KIVI_WEB__ = true;
  check(ui.tokenFor("github"), null, "web build: no token");
  check(ui.signedInForge(), null, "web build: not signed in");
  check(ui.settings().schDark, true, "web build: other settings still read");
  delete globalThis.__KIVI_WEB__;
}

print(failures ? `${failures} failed` : "all passed");
finish(failures);

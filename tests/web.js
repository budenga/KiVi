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
check(viewerHref("github.com/a/b"), "index.html#gh=https%3A%2F%2Fgithub.com%2Fa%2Fb", "a scheme-less address gets https://");
check(viewerHref("https://gitlab.com/riglol/lapod"), "index.html#gl=https%3A%2F%2Fgitlab.com%2Friglol%2Flapod", "GitLab address → gl=");
check(viewerHref("group/sub/project"), "index.html#gl=group%2Fsub%2Fproject", "group/sub/project → GitLab");
check(viewerHref("not a repo"), null, "garbage → null");
check(viewerHref(""), null, "empty → null");
check(viewerHref("https://example.com/a/b"), null, "another host → null");

print(failures ? `${failures} failed` : "all passed");
finish(failures);

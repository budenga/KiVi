// Review checklist tests (gjs or Node, no network): the comment format, templates,
// ticking, and the GitHub and GitLab adapters against mocked APIs.
//   gjs -m tests/checklist.js        node tests/checklist.js
import { finish } from "./compat.js";
import { BUILT_IN, encodeChecklist, decodeChecklist, checklistId, setItem, parseTemplate, templateMarkdown, progressText, visibleChecklist } from "../src/checklist.js";
import { decodeBody } from "../src/review.js";
import { GitHubReviews, github } from "../src/forge/github.js";
import { GitLabReviews, gitlab } from "../src/forge/gitlab.js";

let failures = 0;
const check = (cond, msg) => {
  print(`${cond ? "  ok  " : "  FAIL"} ${msg}`);
  if (!cond) failures++;
};

// ---- format ----
{
  check(BUILT_IN.map((t) => t.id).join() === "schematic,layout,power,emc-esd,dfm,release", "six built-in templates");
  for (const t of BUILT_IN) {
    const n = t.sections.reduce((a, s) => a + s.items.length, 0);
    check(n >= 10 && n <= 20, `${t.id}: ${n} items (10–20)`);
    check(t.sections.every((s) => s.items.every((i) => i.length < 130 && !i.includes("\n"))), `${t.id}: short single-line items`);
  }
  const body = encodeChecklist(BUILT_IN[0]);
  check(checklistId(body) === "schematic", "marker names the template");
  const d = decodeChecklist(body);
  check(d.total === BUILT_IN[0].sections[0].items.length && d.done === 0 && d.title === "Schematic", `decode: ${d.total} items, title ${d.title}`);
  check(progressText(d) === `0/${d.total}`, "progress text");
  check(/<!-- kivi:\{"checklist":"schematic","v":1\} -->\s*$/.test(body), "marker is an HTML comment at the end");
  check(decodeBody(body).anchor === null, "a checklist is not read as a pin anchor");
  check(!visibleChecklist(body).includes("kivi:"), "visibleChecklist drops the marker");
  check(decodeChecklist("- [ ] plain task list") === null && checklistId("<!-- kivi:{\"type\":\"net\",\"x\":1,\"y\":2} -->") === null, "other comments are not checklists");
  check(checklistId("<!-- kivi:{broken \"checklist\" -->") === null, "broken marker ignored");

  // ticking
  const t1 = d.items[2].text;
  let b = setItem(body, t1, true, d.items[2].line);
  check(decodeChecklist(b).done === 1 && decodeChecklist(b).items[2].done, "tick one item");
  check(decodeChecklist(setItem(b, t1, false)).done === 0, "untick");
  check(setItem(body, "an item that is not there", true) === null, "missing item → null");
  // CRLF bodies (GitHub returns them from the web editor) keep working
  b = setItem(body.replace(/\n/g, "\r\n"), t1, true, 0);
  check(decodeChecklist(b).done === 1, "CRLF body");
  // repeated text: the hint picks the nearest
  const dup = "### X review checklist\n\n- [ ] same\n- [ ] other\n- [ ] same\n\n<!-- kivi:{\"checklist\":\"x\",\"v\":1} -->";
  const dd = setItem(dup, "same", true, 4);
  check(decodeChecklist(dd).items.map((i) => i.done).join() === "false,false,true", "duplicate items: nearest to the hint");
  // `*` bullets and capital X also count
  check(decodeChecklist("- [X] a\n* [ ] b\n<!-- kivi:{\"checklist\":\"x\",\"v\":1} -->").done === 1, "[X] and * bullets");
}

// ---- repository templates ----
{
  const t = parseTemplate("my-board", "# Our board\n\nIntro text.\n\n## Power\n- [ ] 24 V input fused\n- [x] TVS fitted\n\n## Comms\n* RS-485 terminated\n- not a task but a bullet\n");
  check(t.title === "Our board" && t.sections.length === 2 && t.sections[0].title === "Power", "sections and title parsed");
  check(t.sections[0].items.join("|") === "24 V input fused|TVS fitted" && t.sections[1].items.length === 2, "items parsed, ticks reset");
  const md = templateMarkdown(t);
  check(md.includes("**Power**") && md.includes("- [ ] TVS fitted") && !md.includes("[x]"), "rendered unticked with section headings");
  const posted = encodeChecklist(t);
  const back = decodeChecklist(posted);
  check(back.total === 4 && back.items[2].section === "Comms" && back.id === "my-board", "custom template round-trips with sections");
  check(parseTemplate("empty", "# Nothing here\n") === null, "a template without items is ignored");
  check(parseTemplate("x", "- one\n").title === "x", "no title: the file name");
}

// ---- GitHub ----
{
  const calls = [];
  const store = new Map(); // comment id → comment
  let nextId = 500;
  const reply = (status, data) => ({ ok: status < 300, status, json: async () => data, text: async () => (typeof data === "string" ? data : JSON.stringify(data)), headers: { get: () => null } });
  const fetchMock = async (url, init = {}) => {
    const body = init.body ? JSON.parse(init.body) : null;
    calls.push({ url, method: init.method ?? "GET", body, auth: init.headers?.Authorization });
    const m = /\/repos\/o\/r\/issues\/(comments\/(\d+)|7\/comments)/.exec(url);
    if (!m) return reply(404, { message: "Not Found" });
    if (m[2]) {
      const c = store.get(Number(m[2]));
      if (!c) return reply(404, {});
      if (init.method === "PATCH") c.body = body.body;
      return reply(200, c);
    }
    if (init.method === "POST") {
      const c = { id: nextId++, body: body.body, html_url: `https://github.com/o/r/pull/7#issuecomment-${nextId}`, user: { login: "me" } };
      store.set(c.id, c);
      return reply(201, c);
    }
    return reply(200, [{ id: 1, body: "hello", user: { login: "x" } }, ...store.values()]);
  };
  const api = new GitHubReviews({ owner: "o", repo: "r", pr: 7, token: "tok", fetch: fetchMock });
  check((await api.loadChecklist()) === null, "GitHub: no checklist yet");
  const made = await api.createChecklist(encodeChecklist(BUILT_IN[1]));
  check(checklistId(made.body) === "layout" && calls.at(-1).method === "POST" && calls.at(-1).url.endsWith("/issues/7/comments") && calls.at(-1).auth === "Bearer tok", "GitHub: created as a conversation comment");
  const found = await api.loadChecklist();
  check(found?.id === made.id, "GitHub: found by its marker among other comments");
  const items = decodeChecklist(found.body).items;

  // tick, with someone else's tick made after our panel last read
  store.get(made.id).body = setItem(store.get(made.id).body, items[0].text, true);
  const after = await api.updateChecklist(made.id, (b) => setItem(b, items[3].text, true, items[3].line));
  const d = decodeChecklist(after.body);
  check(d.done === 2 && d.items[0].done && d.items[3].done, "GitHub: a concurrent tick is kept");
  check(calls.filter((c) => c.method === "GET" && /comments\/\d+$/.test(c.url)).length >= 1, "GitHub: the comment was read again before writing");
  const before = calls.length;
  await api.updateChecklist(made.id, (b) => setItem(b, items[3].text, true, items[3].line));
  check(calls.slice(before).every((c) => c.method === "GET"), "GitHub: nothing written when already ticked");
  let err = null;
  await api.updateChecklist(made.id, () => null).catch((e) => (err = e));
  check(err && /edited meanwhile/.test(err.message), "GitHub: an item that vanished is an error, not an overwrite");

  // templates and progress through the global fetch
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url) => {
    if (/contents\/\.kivi\/checklists\?ref=abc$/.test(url)) return reply(200, [{ name: "board.md", type: "file", path: ".kivi/checklists/board.md" }, { name: "notes.txt", type: "file", path: ".kivi/checklists/notes.txt" }]);
    if (/raw\.githubusercontent\.com\/o\/r\/abc\/\.kivi\/checklists\/board\.md$/.test(url)) return reply(200, "# Board\n- [ ] one\n- [ ] two\n");
    if (/contents\/\.kivi\/checklists\?ref=none$/.test(url)) return reply(404, { message: "Not Found" });
    if (/\/issues\/7\/comments/.test(url)) return fetchMock(url, {});
    return reply(404, {});
  };
  const own = await github.checklistTemplates("o", "r", "abc");
  check(own.length === 1 && own[0].id === "board" && own[0].sections[0].items.length === 2, "GitHub: repository template read (.md only)");
  check((await github.checklistTemplates("o", "r", "none")).length === 0, "GitHub: no folder → no templates");
  const prog = await github.checklistProgress("o", "r", 7);
  check(prog && prog.done === 2 && prog.total === d.total, `GitHub: progress ${prog?.done}/${prog?.total}`);
  globalThis.fetch = realFetch;
}

// ---- GitLab ----
{
  const calls = [];
  const notes = [{ id: 1, system: true, body: "added 1 commit" }, { id: 2, system: false, body: "looks fine", author: { username: "x" } }];
  let nextId = 900;
  const reply = (status, data) => ({ ok: status < 300, status, json: async () => data, headers: { get: () => null } });
  const fetchMock = async (url, init = {}) => {
    const body = init.body ? JSON.parse(init.body) : null;
    calls.push({ url, method: init.method ?? "GET", body, auth: init.headers?.Authorization });
    const m = /merge_requests\/3\/notes(?:\/(\d+))?(?:\?|$)/.exec(url);
    if (!m) return reply(404, {});
    if (m[1]) {
      const n = notes.find((x) => x.id === Number(m[1]));
      if (init.method === "PUT") n.body = body.body;
      return reply(200, n);
    }
    if (init.method === "POST") {
      const n = { id: nextId++, system: false, body: body.body, author: { username: "me" } };
      notes.push(n);
      return reply(201, n);
    }
    return reply(200, notes);
  };
  const api = new GitLabReviews({ owner: "g/sub", repo: "p", pr: 3, token: "tok", fetch: fetchMock });
  check((await api.loadChecklist()) === null, "GitLab: no checklist yet (system notes skipped)");
  const made = await api.createChecklist(encodeChecklist(BUILT_IN[2]));
  check(calls.at(-1).method === "POST" && calls.at(-1).url.includes("/projects/g%2Fsub%2Fp/merge_requests/3/notes") && calls.at(-1).auth === "Bearer tok", "GitLab: created as an MR note");
  const found = await api.loadChecklist();
  check(found?.id === made.id && found.url.includes("#note_"), "GitLab: found by its marker");
  const items = decodeChecklist(found.body).items;
  notes.find((n) => n.id === made.id).body = setItem(found.body, items[1].text, true);
  const after = await api.updateChecklist(made.id, (b) => setItem(b, items[4].text, true, items[4].line));
  check(decodeChecklist(after.body).done === 2, "GitLab: a concurrent tick is kept");
  check(calls.at(-1).method === "PUT", "GitLab: written with PUT");
  const anon = new GitLabReviews({ owner: "g/sub", repo: "p", pr: 3, token: null, fetch: fetchMock });
  check(anon.canWrite === false, "GitLab: signed out is read-only");
  check((await gitlab.checklistProgress("g/sub", "p", 3, null)) === null, "GitLab: signed out → no progress request");
}

print(failures ? `${failures} failed` : "all passed");
finish(failures);

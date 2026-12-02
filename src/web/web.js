// The web build's additions to the viewer and diff pages (tools/build_web.py
// --web adds this script and a CSP to every page): a read-only banner, no
// sign-in prompts (the forges' device-flow endpoints have no CORS, so a browser
// can't sign in), and the start page when the viewer opens without an address.

document.documentElement.dataset.web = "1";

// Both pages need a repository in their address; without one (or with a desktop-only link: folder=, local=) the
// landing page explains. Nothing else runs on this page then.
const hash = location.hash.slice(1);
const isViewer = /(^|\/)(index\.html)?$/.test(location.pathname);
const isDiff = /(^|\/)diff\.html$/.test(location.pathname);
const redirecting = (isViewer || isDiff) && !/(^|&)g[hl]=/.test(hash);
if (redirecting) {
  location.replace(`start.html${/(^|&)(folder|local)=/.test(hash) ? "?desktop=1" : ""}`);
  throw new Error("redirecting to the start page"); // stops this module: nothing below belongs on a page that is leaving
}

const banner = document.createElement("div");
banner.className = "web-banner";
banner.innerHTML = `<strong>Read-only: public repositories.</strong> Use the <a href="https://github.com/XyleMora/KiVi/releases" target="_blank" rel="noopener">desktop app</a> for private ones and for reviews. <a href="start.html">Open another</a>`;
document.body.prepend(banner);

// "Sign in to GitHub to comment" can't work here: the button becomes plain text
// naming what to use instead, and the rest of the sentence stays ("… to comment
// and resolve", "… to read and write them"). Debounced to one pass per frame.
const fixSignInNotes = () => {
  for (const b of document.querySelectorAll('button[data-act="signin"]')) b.replaceWith(document.createTextNode("Use the desktop app"));
};
let queued = false;
const later = () => {
  if (queued) return;
  queued = true;
  requestAnimationFrame(() => {
    queued = false;
    fixSignInNotes();
  });
};
new MutationObserver((muts) => muts.some((m) => m.addedNodes.length) && later()).observe(document.body, { childList: true, subtree: true });
window.addEventListener("kivi:signin", later);

// No composer in the web build: the comment button stays hidden (web.css) and comment mode can't be switched on, by the button or the C key.
document.addEventListener("keydown", (e) => e.key === "c" && !e.ctrlKey && !e.metaKey && !e.altKey && !e.target.closest?.("input, textarea, select, dialog, [contenteditable]") && e.stopImmediatePropagation(), true);

// A repository that couldn't be opened (private, mistyped, rate limited): the toast goes away, this stays.
window.addEventListener("kivi:open-failed", (e) => {
  const msg = String(e.detail?.message ?? "");
  const box = document.querySelector(".web-error") ?? document.body.appendChild(Object.assign(document.createElement("div"), { className: "web-error", role: "alert" }));
  const notFound = /\b404\b/.test(msg);
  box.textContent = "";
  const p = document.createElement("p");
  p.textContent = notFound ? "Not found, or private: the web viewer reads public repositories only. Check the address, or use the desktop app for private ones." : `Couldn't open it: ${msg}`;
  const a = Object.assign(document.createElement("a"), { href: "start.html", textContent: "Open another" });
  box.append(p, a);
});

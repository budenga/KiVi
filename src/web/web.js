// The web build's additions to the viewer and diff pages (tools/build_web.py
// --web adds this script and a CSP to every page): a read-only banner, no
// sign-in prompts (the forges' device-flow endpoints have no CORS, so a browser
// can't sign in), and the start page when the viewer opens without an address.

document.documentElement.dataset.web = "1";

const isViewer = /(^|\/)(index\.html)?$/.test(location.pathname);
if (isViewer && !location.hash.slice(1)) location.replace("start.html");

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
document.addEventListener("keydown", (e) => e.key === "c" && !e.target.closest?.("input, textarea, select, dialog") && e.stopImmediatePropagation(), true);

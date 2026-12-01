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

// "Sign in to GitHub to comment" can't work here: say what to use instead.
const fixSignInNotes = () => {
  for (const b of document.querySelectorAll('button[data-act="signin"]')) {
    const note = b.parentElement;
    if (note) note.textContent = "Read-only in the web viewer: use the desktop app to comment.";
  }
};
new MutationObserver(fixSignInNotes).observe(document.body, { childList: true, subtree: true });
window.addEventListener("kivi:signin", () => fixSignInNotes());

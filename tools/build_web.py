#!/usr/bin/env python3
"""Copy the pages and their files into a web root.

    python3 tools/build_web.py           # dist/web: the desktop app's pages (Tauri's frontendDist)
    python3 tools/build_web.py --web     # dist/web-public: the read-only web viewer

The desktop build copies only the files the app serves, so the bundle doesn't
embed tests, tools or src-tauri/target. The web build is the same pages without
the home screen (inbox.html), plus a landing page (start.html) and, in every
page's head, a Content-Security-Policy and src/web/web.js (read-only banner, no
sign-in prompts). Its policy is the desktop's (src-tauri/tauri.conf.json) minus
the Tauri IPC origins.
"""
import json
import os
import shutil
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
WEB = "--web" in sys.argv[1:]
OUT = ROOT / "dist" / ("web-public" if WEB else "web")
PAGES = ["index.html", "diff.html"] if WEB else ["index.html", "diff.html", "inbox.html"]


def web_csp() -> str:
    """The desktop CSP without Tauri's IPC origins, plus directives a page can't misuse."""
    csp = json.loads((ROOT / "src-tauri" / "tauri.conf.json").read_text())["app"]["security"]["csp"]
    csp = dict(csp)
    csp["connect-src"] = " ".join(t for t in csp["connect-src"].split() if t not in ("ipc:", "http://ipc.localhost"))
    csp.update({"base-uri": "'self'", "object-src": "'none'", "form-action": "'self'"})
    return "; ".join(f"{k} {v}" for k, v in csp.items())


CHARSET = '<meta charset="utf-8">'


def with_csp(html: str, csp: str) -> str:
    """Add the CSP right after the charset (which must stay in the first 1024 bytes), before any script."""
    assert CHARSET in html, "page without a charset meta"
    return html.replace(CHARSET, f'{CHARSET}\n<meta http-equiv="Content-Security-Policy" content="{csp}">', 1)


def inject(html: str, csp: str) -> str:
    """The CSP, the web flag (a classic script, so it runs before the modules) and the web script and style."""
    html = with_csp(html, csp)
    html = html.replace("</head>", '<script src="src/web/flag.js"></script>\n</head>', 1)
    return html.replace("</head>", '<link rel="stylesheet" href="src/web/web.css">\n<script type="module" src="src/web/web.js"></script>\n</head>', 1)


def main() -> None:
    if OUT.exists():
        shutil.rmtree(OUT)
    OUT.mkdir(parents=True)
    for f in PAGES:
        shutil.copy2(ROOT / f, OUT / f)
    for d in ["src", "vendor", "assets"]:
        shutil.copytree(ROOT / d, OUT / d, ignore=shutil.ignore_patterns("README.md", "*.map"))
    if WEB:
        shutil.copy2(ROOT / "src" / "web" / "start.html", OUT / "start.html")
        (OUT / "src" / "web" / "start.html").unlink()  # the root copy is the one with the CSP; this one would be served without
        # The desktop app's releases: the repository the build follows (as the updater does), not always upstream's.
        repo = os.environ.get("KIVI_UPDATE_REPO", "XyleMora/KiVi")
        if not (repo.count("/") == 1 and all(c.isalnum() or c in "-_." for c in repo.replace("/", ""))):
            sys.exit(f"KIVI_UPDATE_REPO is not owner/repo: {repo}")
        for f in [OUT / "start.html", OUT / "src" / "web" / "web.js"]:
            f.write_text(f.read_text(encoding="utf-8").replace("https://github.com/XyleMora/KiVi/releases", f"https://github.com/{repo}/releases"), encoding="utf-8")
        csp = web_csp()
        for f in PAGES + ["start.html"]:
            page = OUT / f
            text = page.read_text(encoding="utf-8")
            # The landing page carries its own script and style already.
            text = with_csp(text, csp) if f == "start.html" else inject(text, csp)
            page.write_text(text, encoding="utf-8")
    print(f"pages copied to {OUT.relative_to(ROOT)}")


main()

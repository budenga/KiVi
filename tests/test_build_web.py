"""The web build (tools/build_web.py --web): files, CSP, links, no secrets.   python3 -m unittest tests/test_build_web.py"""
import json
import os
import re
import subprocess
import sys
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / "dist" / "web-public"


class WebBuild(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        subprocess.run([sys.executable, str(ROOT / "tools" / "build_web.py"), "--web"], check=True, capture_output=True)
        cls.pages = ["index.html", "diff.html", "start.html"]

    def test_files(self):
        for f in self.pages + ["src/web/flag.js", "src/web/web.js", "src/web/web.css", "src/web/start.js", "vendor", "assets"]:
            self.assertTrue((OUT / f).exists(), f)
        self.assertFalse((OUT / "inbox.html").exists(), "the home screen is desktop-only")

    def test_csp_is_the_desktops_without_ipc(self):
        conf = json.loads((ROOT / "src-tauri" / "tauri.conf.json").read_text())["app"]["security"]["csp"]
        for f in self.pages:
            html = (OUT / f).read_text()
            m = re.search(r'http-equiv="Content-Security-Policy" content="([^"]+)"', html)
            self.assertTrue(m, f"{f}: no CSP")
            policy = dict(d.split(" ", 1) for d in m.group(1).split("; "))
            for key in ("default-src", "script-src", "style-src", "img-src", "worker-src"):
                self.assertEqual(policy[key], conf[key], f"{f}: {key}")
            self.assertNotIn("ipc", policy["connect-src"])
            self.assertIn("https:", policy["connect-src"])
            self.assertNotIn("unsafe-eval'", policy["script-src"].replace("wasm-unsafe-eval", ""))
            self.assertEqual(policy["object-src"], "'none'")
            # the CSP comes before any script, and the charset stays within the first 1024 bytes
            self.assertLess(html.index("Content-Security-Policy"), html.index("<script"))
            self.assertLess(html.index('<meta charset="utf-8">'), 1024)

    def test_pages_load_the_web_script(self):
        for f in ("index.html", "diff.html"):
            self.assertIn("src/web/web.js", (OUT / f).read_text(), f)

    def test_external_links_are_noopener(self):
        for path in OUT.rglob("*"):
            if path.suffix not in (".html", ".js") or "vendor" in path.parts:
                continue
            for tag in re.findall(r"<a\b[^>]*>", path.read_text(errors="ignore")):
                if 'target="_blank"' in tag or "target=_blank" in tag:
                    self.assertIn("noopener", tag, f"{path.relative_to(OUT)}: {tag[:80]}")

    def test_no_tokens(self):
        for path in OUT.rglob("*"):
            if path.is_file() and path.suffix in (".html", ".js", ".css", ".json") and "vendor" not in path.parts:
                text = path.read_text(errors="ignore")
                self.assertIsNone(re.search(r"\b(gh[opusr]_[A-Za-z0-9]{20,}|glpat-[A-Za-z0-9_-]{20,})", text), f"{path.relative_to(OUT)}: token-like string")

    def test_only_one_start_page_with_a_csp(self):
        pages = sorted(str(p.relative_to(OUT)) for p in OUT.rglob("start.html"))
        self.assertEqual(pages, ["start.html"], "a second copy would be served without the CSP")

    def test_releases_link_follows_the_update_repo(self):
        env = dict(os.environ, KIVI_UPDATE_REPO="someone/KiVi")
        subprocess.run([sys.executable, str(ROOT / "tools" / "build_web.py"), "--web"], check=True, capture_output=True, env=env)
        self.assertIn("github.com/someone/KiVi/releases", (OUT / "start.html").read_text())
        self.assertNotIn("XyleMora/KiVi/releases", (OUT / "src" / "web" / "web.js").read_text())
        bad = subprocess.run([sys.executable, str(ROOT / "tools" / "build_web.py"), "--web"], capture_output=True, env=dict(os.environ, KIVI_UPDATE_REPO='x"/y'))
        self.assertNotEqual(bad.returncode, 0)
        subprocess.run([sys.executable, str(ROOT / "tools" / "build_web.py"), "--web"], check=True, capture_output=True)

    def test_desktop_build_unchanged(self):
        subprocess.run([sys.executable, str(ROOT / "tools" / "build_web.py")], check=True, capture_output=True)
        html = (ROOT / "dist" / "web" / "index.html").read_text()
        self.assertNotIn("Content-Security-Policy", html, "the desktop pages get theirs from tauri.conf.json")
        self.assertTrue((ROOT / "dist" / "web" / "inbox.html").exists())


if __name__ == "__main__":
    unittest.main()

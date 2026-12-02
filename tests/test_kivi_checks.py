import copy
import json
import os
import subprocess
import sys
import unittest

ROOT = os.path.join(os.path.dirname(__file__), "..")
sys.path.insert(0, os.path.join(ROOT, "tools"))
import kivi_checks as kc  # noqa: E402

FIX = os.path.join(os.path.dirname(__file__), "fixtures", "checks")
ERC = json.load(open(os.path.join(FIX, "pic_programmer-erc.json")))
DRC = json.load(open(os.path.join(FIX, "pic_programmer-drc.json")))


class Parse(unittest.TestCase):
    def test_counts_like_the_js_tests(self):
        self.assertEqual(len(kc.parse_report(ERC, "erc")), 117)
        d = kc.parse_report(DRC, "drc")
        self.assertEqual(len(d), 15)
        self.assertEqual(sum(v["group"] == "schematic_parity" for v in d), 10)

    def test_refs_and_nets(self):
        self.assertEqual(kc.item_ref("Pad 2 [/GND] of U12 on top_layer"), "U12")
        self.assertEqual(kc.item_ref("Footprint P3"), "P3")
        self.assertIsNone(kc.item_ref("Track [GND] on F.Cu, length 3 mm"))
        self.assertEqual(kc.item_net("Pad 2 [/GND] of U12"), "/GND")

    def test_empty(self):
        self.assertEqual(kc.parse_report({"sheets": []}, "erc"), [])
        self.assertEqual(kc.parse_report({"violations": []}, "drc"), [])
        for bad in ({}, [], {"sheets": {}}):
            with self.assertRaises(ValueError):
                kc.parse_report(bad, "erc")


class Diff(unittest.TestCase):
    def setUp(self):
        self.base = kc.parse_report(ERC, "erc")

    def test_same(self):
        d = kc.diff_checks(self.base, self.base)
        self.assertEqual((len(d["added"]), len(d["fixed"]), len(d["unchanged"])), (0, 0, 117))

    def test_same_scenario_as_the_js_test(self):
        head = copy.deepcopy(self.base)
        fixed = head.pop(3)
        for i in head[10]["items"]:
            i["x"] += 0.2
            i["y"] -= 0.1
        for i in head[20]["items"]:
            i["description"] += " (renamed)"
        head.append({"kind": "erc", "severity": "error", "type": "pin_not_connected", "description": "Pin not connected", "sheet": "/", "group": "violations",
                     "items": [{"description": "Symbol U9 Pin 3", "ref": "U9", "net": None, "x": 50, "y": 60}]})
        d = kc.diff_checks(self.base, head)
        self.assertEqual([v["type"] for v in d["added"]], ["pin_not_connected"])
        self.assertEqual([v["description"] for v in d["fixed"]], [fixed["description"]])
        self.assertEqual(len(d["unchanged"]), 116)

    def test_moved_far(self):
        far = copy.deepcopy(self.base)
        for i in far[5]["items"]:
            i["x"] += 5
            i["description"] = "other " + i["description"]
        d = kc.diff_checks(self.base, far)
        self.assertEqual((len(d["added"]), len(d["fixed"])), (1, 1))


class Review(unittest.TestCase):
    def v(self, severity="error", items=None, description="d"):
        return {"kind": "drc", "severity": severity, "type": "clearance", "description": description, "sheet": None, "group": "violations",
                "items": items if items is not None else [{"description": "Track", "ref": None, "net": None, "x": 1.0, "y": 2.0}]}

    def test_a_removed_exclusion_is_a_new_violation(self):
        r = kc.diff_checks([self.v("exclusion")], [self.v("error")])
        self.assertEqual((len(r["added"]), len(r["fixed"])), (1, 0))

    def test_an_added_exclusion_is_a_fixed_one_and_not_a_new_one(self):
        r = kc.diff_checks([self.v("error")], [self.v("exclusion")])
        self.assertEqual((len(r["added"]), len(r["fixed"])), (0, 1))

    def test_violations_without_items_are_not_vacuously_equal(self):
        r = kc.diff_checks([self.v(items=[], description="one")], [self.v(items=[], description="two")])
        self.assertEqual((len(r["added"]), len(r["fixed"])), (1, 1))

    def test_text_from_a_design_cannot_mention_or_link(self):
        t = kc.md("ping @team about #12 at https://x.example")
        self.assertNotIn("@team", t)
        self.assertNotIn("#12", t)
        self.assertNotIn("://", t)

    def test_project_name_cannot_end_the_html_comment(self):
        self.assertNotIn("-->", kc.comment_id("a-->b").replace("-->", "", 1))
        self.assertEqual(kc.comment_id("a-->b").count("-->"), 1)

    def test_failed_comment_starts_with_the_marker(self):
        t = kc.failed("kicad-cli crashed on the base", "p")
        self.assertTrue(t.startswith(kc.comment_id("p")))
        self.assertIn("could not be compared", t)


class Comment(unittest.TestCase):
    def results(self):
        base = kc.parse_report(DRC, "drc")
        head = copy.deepcopy(base)
        head.pop(0)
        head.append({"kind": "drc", "severity": "error", "type": "clearance", "description": "Clearance | violation", "sheet": None, "group": "violations",
                     "items": [{"description": "Pad 1 [GND] of U1 on F.Cu", "ref": "U1", "net": "GND", "x": 1.5, "y": 2.5}]})
        return {"drc": kc.diff_checks(base, head)}

    def test_comment_has_counts_table_and_marker(self):
        text = kc.comment(self.results(), "https://example.test/run/1")
        self.assertTrue(text.startswith(kc.COMMENT_ID))
        self.assertIn("**DRC**: 1 new, 1 fixed, 14 unchanged", text)
        self.assertIn("| error | clearance |", text)
        self.assertIn("Clearance \\| violation", text)  # table pipes escaped
        marker = json.loads(text.split("<!-- kivi:")[1].split(" -->")[0])
        self.assertEqual(marker["type"], "checks")
        self.assertEqual(marker["drc"], {"new": 1, "fixed": 1, "unchanged": 14})
        self.assertEqual(marker["pins"][0]["ref"], "U1")
        self.assertEqual((marker["pins"][0]["x"], marker["pins"][0]["y"]), (1.5, 2.5))
        self.assertNotIn("--", text.split("<!-- kivi:")[1].split(" -->")[0])

    def test_clean_run(self):
        base = kc.parse_report(DRC, "drc")
        text = kc.comment({"drc": kc.diff_checks(base, base)})
        self.assertIn("✅ **DRC**: 0 new", text)
        self.assertNotIn("<details>", text)

    def test_project_name_in_id_and_title(self):
        base = kc.parse_report(DRC, "drc")
        text = kc.comment({"drc": kc.diff_checks(base, base)}, project="main-board")
        self.assertTrue(text.startswith("<!-- kivi-checks:main-board -->"))
        self.assertIn("### KiCad checks · main-board", text)

    def test_cli(self):
        with open(os.path.join(FIX, "pic_programmer-erc.json")) as f:
            pass
        out = subprocess.run([sys.executable, os.path.join(ROOT, "tools", "kivi_checks.py"), "comment", "--erc", os.path.join(FIX, "pic_programmer-erc.json"), os.path.join(FIX, "pic_programmer-erc.json"),
                              "--drc", os.path.join(FIX, "missing.json"), os.path.join(FIX, "pic_programmer-drc.json")], capture_output=True, text=True, check=True).stdout
        self.assertIn("**ERC**: 0 new, 0 fixed, 117 unchanged", out)
        self.assertIn("**DRC**: 15 new", out)  # no base report: everything is new


class RealReportShapes(unittest.TestCase):
    """What kicad-cli 10 really writes (checked against 10.0.1): `excluded: true`, ERC positions in mm/100, ignored_checks."""

    def rep(self, **extra):
        return {"kicad_version": "10.0.1", "violations": [], "unconnected_items": [], "schematic_parity": [], **extra}

    def via(self, **kw):
        return {"type": "via_dangling", "severity": "warning", "description": "Via is not connected",
                "items": [{"description": "Via [GND] on F.Cu - B.Cu", "pos": {"x": 10, "y": 10}, "uuid": "u1"}], **kw}

    def test_excluded_flag(self):
        live = kc.parse_report(self.rep(violations=[self.via()]), "drc")
        excl = kc.parse_report(self.rep(violations=[self.via(excluded=True)]), "drc")
        self.assertEqual(excl[0]["severity"], "exclusion")
        self.assertEqual(len(kc.diff_checks(live, excl)["added"]), 0)
        self.assertEqual(len(kc.diff_checks(excl, live)["added"]), 1)

    def test_erc_positions_are_scaled_for_kicad_10_only(self):
        sheets = lambda ver: {"kicad_version": ver, "sheets": [{"path": "/", "violations": [{"type": "t", "severity": "error", "description": "x", "items": [{"description": "d", "pos": {"x": 0.5969, "y": 1}}]}]}]}
        self.assertAlmostEqual(kc.parse_report(sheets("10.0.1"), "erc")[0]["items"][0]["x"], 59.69)
        self.assertEqual(kc.parse_report(sheets("9.0.2"), "erc")[0]["items"][0]["x"], 0.5969)

    def test_ignored_rule_is_not_a_fix(self):
        a = kc.parse_report(self.rep(violations=[self.via()]), "drc")
        b = kc.parse_report(self.rep(ignored_checks=[{"key": "via_dangling", "description": "x"}]), "drc")
        self.assertEqual(len(kc.diff_checks(a, b)["fixed"]), 0)

    def test_look_alikes_pair_by_uuid(self):
        v = lambda u, x: self.via(items=[{"description": "Via [GND]", "pos": {"x": x, "y": 10}, "uuid": u}])
        a = kc.parse_report(self.rep(violations=[v("a", 10)]), "drc")
        b = kc.parse_report(self.rep(violations=[v("a", 10), v("b", 80)]), "drc")
        added = kc.diff_checks(a, b)["added"]
        self.assertEqual([i["uuid"] for x in added for i in x["items"]], ["b"])


if __name__ == "__main__":
    unittest.main()

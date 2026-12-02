#!/usr/bin/env python3
"""Compare two KiCad ERC/DRC reports and write the pull request comment.

For hardware repositories: docs/actions/kivi-checks.yml runs kicad-cli on the
base and the head of a pull request and calls this script. Standard library
only. The matching repeats src/checks/model.js (tests/test_kivi_checks.py runs
both on the same fixtures); keep the two in step.

    kivi_checks.py comment --erc BASE.json HEAD.json --drc BASE.json HEAD.json [--run-url URL] [--project NAME] > comment.md

The comment ends with a marker KiVi reads:
    <!-- kivi:{"v":1,"type":"checks","erc":{"new":N,"fixed":N,"unchanged":N},"drc":{...},
               "pins":[{"kind":"drc","severity":"error","type":"clearance","description":"…",
                        "x":90.0,"y":50.0,"ref":"U405","net":"GND"}, …]} -->
`pins` are the new violations (at most MAX_PINS, one per item with a position).
"""
import argparse
import json
import math
import re
import sys

MOVE_TOLERANCE = 0.5
MAX_PINS = 100
MAX_ROWS = 40
SEVERITY_RANK = {"error": 0, "warning": 1, "exclusion": 2, "ignore": 3}
COMMENT_ID = "<!-- kivi-checks -->"  # finds the comment again to update it


def comment_id(project=None):
    if not project:
        return COMMENT_ID
    # The project name goes inside an HTML comment: nothing in it may end the comment.
    safe = re.sub(r"[^A-Za-z0-9_./ -]", "_", str(project)).replace("--", "-_")
    return f"<!-- kivi-checks:{safe} -->"


def item_ref(description):
    d = description or ""
    m = re.search(r" of ([A-Za-z]+\d+[A-Za-z0-9_]*)\b", d) or re.match(r"^(?:Footprint|Symbol) ?([A-Za-z]+\d+[A-Za-z0-9_]*)\b", d)
    return m.group(1) if m else None


def item_net(description):
    m = re.search(r"\[([^\]]+)\]", description or "")
    return m.group(1) if m else None


def parse_report(report, kind):
    """Violations of kicad-cli's ERC or DRC JSON: dicts with kind, severity, type, description, sheet, group, items."""
    # Another KiCad version's report may have another shape: an empty list would look like a clean board.
    if not isinstance(report, dict) or not isinstance(report.get("sheets" if kind == "erc" else "violations"), list):
        raise ValueError(f"not a KiCad {kind.upper()} report this script understands")
    out = []
    # kicad-cli 10 reports ERC positions 100 times too small (see src/checks/model.js); only KiCad 10 is scaled.
    scale = 100 if kind == "erc" and str(report.get("kicad_version", "")).startswith("10.") else 1

    def pos(it, axis):
        v = (it.get("pos") or {}).get(axis)
        return None if v is None else v * scale

    def add(v, sheet, group):
        out.append({
            "kind": kind,
            "severity": "exclusion" if v.get("excluded") else v.get("severity", "error"),
            "type": v.get("type", "unknown"),
            "description": v.get("description", ""),
            "sheet": sheet,
            "group": group,
            "items": [
                {"description": it.get("description", ""), "ref": item_ref(it.get("description")), "net": item_net(it.get("description")),
                 "uuid": it.get("uuid"), "x": pos(it, "x"), "y": pos(it, "y")}
                for it in v.get("items", [])
            ],
        })

    if kind == "erc":
        for sh in report.get("sheets", []):
            for v in sh.get("violations", []):
                add(v, sh.get("path", "/"), "violations")
    else:
        for group in ("violations", "unconnected_items", "schematic_parity"):
            for v in report.get(group, []):
                add(v, None, group)
    result = sorted(out, key=order)
    ignored = {c.get("key") for c in report.get("ignored_checks", []) if isinstance(c, dict) and c.get("key")}
    return ParsedReport(result, ignored)


class ParsedReport(list):
    """The violations, plus the rule types the project set to "ignore" (a vanished violation of one is silenced, not fixed)."""

    def __init__(self, items, ignored):
        super().__init__(items)
        self.ignored = ignored


def order(v):
    return (SEVERITY_RANK.get(v["severity"], 9), v["type"], v["description"])


def live(v):
    """Error and warning are live; an exclusion or an ignored rule is silenced."""
    return v["severity"] in ("error", "warning")


def key(v):
    # The severity class is part of the key: a removed exclusion is a live violation again.
    # Violations without items are told apart by their text.
    return "\0".join([v["kind"], v["group"], v["type"], v["sheet"] or "", "live" if live(v) else "silenced"]
                      + sorted(i["description"] for i in v["items"]) + ([] if v["items"] else [v["description"]]))


def _by_pos(i):
    return (i["x"] or 0, i["y"] or 0)


def _same_place(o, v):
    p, q = sorted(o["items"], key=_by_pos), sorted(v["items"], key=_by_pos)
    return len(p) > 0 and len(p) == len(q) and all(
        a["x"] is not None and b["x"] is not None and math.hypot(a["x"] - b["x"], a["y"] - b["y"]) <= MOVE_TOLERANCE for a, b in zip(p, q)
    )


def diff_checks(a, b):
    """{added, fixed, unchanged}: equal keys pair first, then the same type and sheet at the same place."""
    left = {}
    for v in a:
        left.setdefault(key(v), []).append(v)
    unchanged, added = [], []

    def uuids(v):
        return ",".join(sorted(i.get("uuid") or "" for i in v["items"]))

    for v in b:
        lst = left.get(key(v))
        if lst:
            # Among look-alikes (several dangling vias...) the one on the same objects is the same violation.
            idx = next((n for n, o in enumerate(lst) if uuids(o) and uuids(o) == uuids(v)), len(lst) - 1)
            lst.pop(idx)
            unchanged.append(v)
        else:
            added.append(v)
    fixed = [v for lst in left.values() for v in lst]
    still = []
    for v in added:
        for i, o in enumerate(fixed):
            if o["kind"] == v["kind"] and o["group"] == v["group"] and o["type"] == v["type"] and (o["sheet"] or "") == (v["sheet"] or "") and live(o) == live(v) and _same_place(o, v):
                del fixed[i]
                unchanged.append(v)
                break
        else:
            still.append(v)
    # Silenced violations (exclusions, ignored rules) alone are not new problems, nor fixed ones.
    unchanged += [v for v in still if not live(v)]
    return {"added": sorted([v for v in still if live(v)], key=order), "fixed": sorted([v for v in fixed if live(v) and v["type"] not in getattr(b, "ignored", ())], key=order), "unchanged": unchanged}


def md(s):
    """Text from a design as Markdown that can't format, link or notify: `@team` and `#123` get a
    zero-width space after the sign so GitHub makes no mention or issue link of them."""
    t = re.sub(r"([\\`*_{}\[\]<>|~&])", r"\\\1", str(s)).replace("\r", " ").replace("\n", " ")
    t = re.sub(r"([@#])(?=\w)", "\\1\u200b", t)
    t = re.sub(r"(?i)\bwww\.", "www\u200b.", t)  # GitHub links "www." text without a scheme too
    return t.replace("://", ":\u200b//")  # no autolinks


def comment(results, run_url=None, project=None):
    """results: {"erc": diff_checks result, "drc": …} (a missing kind was not run). The comment's Markdown.
    `project` names the project when a repository has several (one comment each)."""
    lines = [comment_id(project), f"### KiCad checks{f' · {md(project)}' if project else ''}", ""]
    pins = []
    marker = {"v": 1, "type": "checks"}
    for name in ("erc", "drc"):
        r = results.get(name)
        if r is None:
            continue
        new, fixed, same = len(r["added"]), len(r["fixed"]), len(r["unchanged"])
        marker[name] = {"new": new, "fixed": fixed, "unchanged": same}
        icon = "✅" if not new else "❌" if any(v["severity"] == "error" for v in r["added"]) else "⚠️"
        lines.append(f"{icon} **{name.upper()}**: {new} new, {fixed} fixed, {same} unchanged")
    lines.append("")
    for name in ("erc", "drc"):
        r = results.get(name)
        if not r or not r["added"]:
            continue
        lines += [f"<details><summary>New {name.upper()} violations ({len(r['added'])})</summary>", "", "| Severity | Type | What |", "|---|---|---|"]
        for v in r["added"][:MAX_ROWS]:
            what = md(v["description"])
            if v["items"]:
                what += " — " + md("; ".join(i["description"] for i in v["items"][:3]))
            lines.append(f"| {v['severity']} | {md(v['type'])} | {what} |")
        if len(r["added"]) > MAX_ROWS:
            lines.append(f"| | | … and {len(r['added']) - MAX_ROWS} more |")
        lines += ["", "</details>", ""]
        for v in r["added"]:
            for it in v["items"]:
                if it["x"] is not None and len(pins) < MAX_PINS:
                    pins.append({"kind": v["kind"], "severity": v["severity"], "type": v["type"], "description": v["description"], "x": it["x"], "y": it["y"],
                                 **({"ref": it["ref"]} if it["ref"] else {}), **({"net": it["net"]} if it["net"] else {}), **({"sheet": v["sheet"]} if v["sheet"] else {})})
    if run_url:
        lines += [f"[Workflow run]({run_url})", ""]
    marker["pins"] = pins
    body = json.dumps(marker, separators=(",", ":")).replace("--", "-\\u002d")  # "--" would end the HTML comment
    lines += ["<sub>📍 KiVi · checks</sub>", f"<!-- kivi:{body} -->"]
    return "\n".join(lines) + "\n"


def failed(message, project=None):
    """A comment saying a check could not run (instead of silence, or a wrong comparison)."""
    return "\n".join([comment_id(project), f"### KiCad checks{f' · {md(project)}' if project else ''}", "",
                      f"⚠️ The checks could not be compared: {md(message)}", "", "<sub>📍 KiVi · checks</sub>"]) + "\n"


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    sub = ap.add_subparsers(dest="cmd", required=True)
    c = sub.add_parser("comment")
    c.add_argument("--erc", nargs=2, metavar=("BASE", "HEAD"))
    c.add_argument("--drc", nargs=2, metavar=("BASE", "HEAD"))
    c.add_argument("--run-url")
    c.add_argument("--project", help="the project's name, when the repository has several")
    f = sub.add_parser("failed")
    f.add_argument("--message", required=True)
    f.add_argument("--project")
    args = ap.parse_args(argv)
    if args.cmd == "failed":
        sys.stdout.write(failed(args.message, args.project))
        return 0
    results = {}
    for kind in ("erc", "drc"):
        pair = getattr(args, kind)
        if not pair:
            continue
        reports = []
        for path in pair:
            try:
                with open(path, encoding="utf-8") as f:
                    reports.append(parse_report(json.load(f), kind))
            except FileNotFoundError:
                reports.append([])  # a side without the file (new or removed board): nothing to compare with
        results[kind] = diff_checks(*reports)
    sys.stdout.write(comment(results, args.run_url, args.project))
    return 0


if __name__ == "__main__":
    sys.exit(main())

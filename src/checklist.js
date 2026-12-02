// Review checklists: one ordinary conversation comment on a pull or merge
// request with Markdown task items (both forges render and let you tick them)
// and a marker KiVi recognises it by:
//
//   ### Schematic review
//
//   - [ ] Every IC has decoupling next to each supply pin
//   - [x] Reset and boot pins have a defined state
//
//   <sub>📍 KiVi · checklist</sub>
//   <!-- kivi:{"checklist":"schematic","v":1} -->
//
// A template is Markdown too: `# Title`, optional `## Section` headings and
// `- [ ] item` lines (built in below; a repository adds its own in
// `.kivi/checklists/*.md`). No DOM or forge here, so the tests and the
// adapters can share it.

const MARKER = /<!--\s*kivi:(\{[^\n]*?"checklist"[^\n]*?\})\s*-->/;
const MARKER_LINE = /^<!--\s*kivi:(\{[^\n]*?"checklist"[^\n]*?\})\s*-->$/;
const FOOTER = /\n*<sub>📍 KiVi · checklist<\/sub>[ \t]*/;
const FOOTER_LINE = /^<sub>📍 KiVi · checklist<\/sub>$/;
// "- [ ] x", "* [x] x", "+ [ ] x", "1. [ ] x" (any spaces or tabs after the bullet), as GitHub and GitLab render them.
const ITEM = /^(\s*(?:[-*+]|\d+[.)])[ \t]+\[)([ xX])(\](?:[ \t]+|(?=$)))(.*)$/; // GFM: whitespace (or the end) must follow the "]"
const HRULE = /^\s*([-*_])(?:\s*\1){2,}\s*$/;

/** For each line of `lines`: whether it is inside (or is the fence of) a fenced code block. */
function fenced(lines) {
  let open = null;
  return lines.map((l) => {
    const m = /^\s{0,3}(`{3,}|~{3,})/.exec(l);
    if (open) {
      if (m && m[1][0] === open[0] && m[1].length >= open.length) open = null;
      return true;
    }
    if (m) {
      open = m[1];
      return true;
    }
    return false;
  });
}

/** Markdown task syntax and HTML comment markers in repository template text are made inert. */
const inert = (s) => String(s).replace(/<!--/g, "&lt;!--").replace(/-->/g, "--&gt;");

/** Where repositories keep their own templates. */
export const TEMPLATE_DIR = ".kivi/checklists";

/**
 * Built-in templates: short prompts in KiVi's own words, one concern each.
 * @type {{id: string, title: string, sections: {title?: string, items: string[]}[]}[]}
 */
export const BUILT_IN = [
  {
    id: "schematic",
    title: "Schematic",
    sections: [
      {
        items: [
          "Every power pin, enable, reset and boot pin is connected or deliberately tied, with its state at power-up known",
          "Each IC has decoupling at its supply pins, values and voltage ratings checked",
          "Regulators: input and output ranges, dropout, and power dissipation checked at worst case",
          "Part values are derated (capacitor DC bias, resistor power, voltage ratings)",
          "Pull-ups and pull-downs set the default level of every signal while the MCU is in reset",
          "Debug and programming header is present and wired correctly",
          "Connectors are protected: ESD, reverse polarity, over-current as the use case needs",
          "Net names and sheet labels are unique and say what the signal is",
          "Every symbol has a footprint, a value and the BOM fields (MPN, manufacturer)",
          "ERC runs clean, and each remaining warning is explained",
          "Test points exist for supplies, resets, and the buses you will probe at bring-up",
        ],
      },
    ],
  },
  {
    id: "layout",
    title: "Layout",
    sections: [
      {
        items: [
          "Stack-up and layer assignment match the plan, with a continuous reference plane under fast signals",
          "Connectors and mechanical constraints are placed first and match the enclosure drawing",
          "Decoupling capacitors sit closest to their pins with the shortest loop",
          "Crystal and sensitive analog traces are short, away from switching nodes and noisy lines",
          "Trace width and via count suit the current each power net carries",
          "No signal crosses a split or gap in its return plane",
          "Switching regulators: hot loop is small and the switch node copper is minimal",
          "Clearances and creepage meet the voltage on each net",
          "Thermal: exposed pads have vias and copper, hot parts are spread out",
          "Silkscreen: references, pin 1, polarity and connector labels readable, none on pads",
          "DRC runs clean with the schematic parity check, each exception explained",
        ],
      },
    ],
  },
  {
    id: "power",
    title: "Power",
    sections: [
      {
        items: [
          "Power budget per rail and mode (peak and average) is written down and fits the source",
          "Input protection: reverse polarity, surge and over-voltage as the environment needs",
          "Inrush and start-up sequence are acceptable, with no rail back-feeding another",
          "Regulator efficiency and temperature rise checked at maximum load and ambient",
          "Inductor saturation current and capacitor ripple ratings have margin",
          "Output capacitance suits the regulator's stability limits",
          "Fuse or current limit is sized for the wiring and the downstream fault case",
          "Battery or backup: charge limits at temperature, undervoltage cut-off, and runtime estimate",
          "Brown-out and power-fail behaviour is defined for the MCU and the loads",
          "Measurement points for each rail are accessible",
        ],
      },
    ],
  },
  {
    id: "emc-esd",
    title: "EMC and ESD",
    sections: [
      {
        items: [
          "Every external connector has ESD protection placed next to it, with a short path to ground",
          "Cable shields and chassis connect as planned, and chassis-to-ground is not accidental",
          "Common-mode chokes or filters are on the lines that leave the enclosure and need them",
          "Fast edges are controlled: series resistors or slew settings on clocks and buses",
          "Clock and high-speed nets keep out of the board edge and away from I/O connectors",
          "Differential pairs are matched, spaced and kept on one reference plane",
          "Return paths for connector signals are short and uninterrupted",
          "Power entry has a filter that suits the standards the product must meet",
          "Reset, enable and interrupt lines are filtered or debounced against transients",
          "Test plan names the EMC standards and what a pre-compliance scan will check",
        ],
      },
    ],
  },
  {
    id: "dfm",
    title: "Manufacturing (DFM)",
    sections: [
      {
        items: [
          "Fab rules (track, space, drill, annular ring) match the chosen manufacturer's capability",
          "Panel, fiducials and tooling holes are set up for the assembly house",
          "Pad and paste sizes suit the smallest packages; polarity marks are unambiguous",
          "Every part is available in stock, with lifecycle checked and a second source for the critical ones",
          "BOM columns are complete: reference, value, footprint, MPN, manufacturer, DNP flags",
          "Position file and BOM agree on parts, sides and rotations",
          "Test and programming access works on the assembled board and in the fixture",
          "Board outline, mounting holes and keep-outs match the mechanical drawing",
          "Gerbers and drill files were regenerated from this commit and opened in a viewer",
          "Assembly drawing or notes name anything special (glue, conformal coat, hand-fit parts)",
        ],
      },
    ],
  },
  {
    id: "release",
    title: "Release",
    sections: [
      {
        items: [
          "Schematic and board versions, date and revision in the title block are updated",
          "ERC and DRC are clean at this commit",
          "BOM diff against the last release reviewed",
          "Fabrication package generated from this commit and checked",
          "3D view checked for collisions and for missing models",
          "Change log or release notes written",
          "Tag created for the released commit",
          "Open change requests are closed or moved to the next revision",
          "Datasheets and design notes for this revision are stored with the project",
          "Known errata and workarounds are listed for whoever builds the board",
        ],
      },
    ],
  },
];

/** A template as the Markdown body of its checklist comment (items unticked). */
export function templateMarkdown(t) {
  const parts = [`### ${t.title} review checklist`];
  for (const s of t.sections) {
    parts.push("");
    if (s.title) parts.push(`**${s.title}**`, "");
    for (const i of s.items) parts.push(`- [ ] ${i}`);
  }
  return parts.join("\n");
}

/**
 * Parse a repository's template file (`# Title`, `## Section`, `- [ ] item`).
 * @param {string} id    its file name without ".md"
 * @param {string} text
 * @returns {{id: string, title: string, sections: {title?: string, items: string[]}[], custom: true}|null}  null: no items
 */
export function parseTemplate(id, text) {
  let title = null;
  const sections = [];
  let cur = { items: [] };
  const all = String(text ?? "").replace(/\r\n/g, "\n").split("\n");
  const inFence = fenced(all);
  for (const [n, raw] of all.entries()) {
    const line = raw.trimEnd();
    let m;
    if (inFence[n] || HRULE.test(line)) continue;
    if ((m = /^#\s+(.+)$/.exec(line)) && title === null) title = inert(m[1].trim());
    else if ((m = /^#{2,6}\s+(.+)$/.exec(line))) {
      if (cur.items.length) sections.push(cur);
      cur = { title: inert(m[1].trim()), items: [] };
    } else if ((m = /^\s*(?:[-*+]|\d+[.)])\s+(?:\[[ xX]\]\s+)?(.+)$/.exec(line)) && !/^\[[ xX]?\]$/.test(m[1].trim()) && !/^\s{2,}|^\t/.test(raw)) cur.items.push(inert(m[1].trim())); // not an empty "- [ ]", not a nested bullet
  }
  if (cur.items.length) sections.push(cur);
  if (!sections.length) return null;
  return { id, title: title ?? id, sections, custom: true };
}

/** Comment body as posted: the template's Markdown, a visible footer, the marker. */
export function encodeChecklist(t) {
  const json = JSON.stringify({ checklist: t.id, v: 1 }).replace(/--/g, "-\\u002d");
  return `${templateMarkdown(t)}\n\n<sub>📍 KiVi · checklist</sub>\n<!-- kivi:${json} -->`;
}

/** Whether a comment body is a real KiVi checklist: the marker is in place and there is at least one task item. */
export function isChecklist(body) {
  const d = decodeChecklist(body);
  return !!d && d.total > 0;
}

/** Whether a comment body is a KiVi checklist, and which template it came from. */
export function checklistId(body) {
  // The marker is the last line, right after KiVi's footer, and not inside a code block:
  // a comment that merely mentions or quotes it is not a checklist.
  const lines = String(body ?? "").replace(/\r\n/g, "\n").split("\n");
  while (lines.length && !lines.at(-1).trim()) lines.pop();
  if (lines.length < 2 || fenced(lines).at(-1)) return null;
  const m = MARKER_LINE.exec(lines.at(-1).trim());
  if (!m || !FOOTER_LINE.test(lines.at(-2).trim())) return null;
  try {
    const j = JSON.parse(m[1]);
    return typeof j.checklist === "string" && j.checklist ? j.checklist : null;
  } catch {
    return null;
  }
}

/**
 * A checklist comment read back: {id, title, items: [{text, done, line}], done, total, section?}.
 * `line` is the item's line in the body (what `setItem` edits).
 */
export function decodeChecklist(body) {
  const id = checklistId(body);
  if (id === null) return null;
  const lines = String(body).replace(/\r\n/g, "\n").split("\n");
  const items = [];
  const inFence = fenced(lines);
  let title = null, section = null;
  lines.forEach((l, line) => {
    let m;
    if (inFence[line]) return;
    if ((m = ITEM.exec(l))) items.push({ text: m[4].trim(), done: m[2] !== " ", line, section });
    else if ((m = /^#{1,6}\s+(.+)$/.exec(l)) && title === null) title = m[1].replace(/ review checklist$/, "");
    else if ((m = /^\*\*(.+)\*\*$/.exec(l.trim()))) section = m[1];
  });
  return { id, title: title ?? id, items, done: items.filter((i) => i.done).length, total: items.length };
}

/** "7/15" */
export function progressText(c) {
  return c ? `${c.done}/${c.total}` : "";
}

/**
 * Tick or untick one item of a body that was just re-read (so someone else's
 * ticks stay): found by its text, nearest to `hint` (its line when the panel
 * last read) when the text repeats. Returns the new body, or null if the item
 * is gone (the checklist was edited meanwhile).
 */
export function setItem(body, text, done, hint = 0) {
  const crlf = /\r\n/.test(body); // a body written with CRLF (GitHub's web editor) keeps its line endings
  const lines = String(body).replace(/\r\n/g, "\n").split("\n");
  const hits = [];
  const inFence = fenced(lines);
  lines.forEach((l, i) => {
    const m = !inFence[i] && ITEM.exec(l);
    if (m && m[4].trim() === text) hits.push(i);
  });
  if (!hits.length) return null;
  const at = hits.reduce((a, b) => (Math.abs(b - hint) < Math.abs(a - hint) ? b : a));
  lines[at] = lines[at].replace(ITEM, (_, a, _x, c, d) => `${a}${done ? "x" : " "}${c}${d}`);
  return lines.join(crlf ? "\r\n" : "\n");
}

/** Strip the footer and marker: what the forge shows a reader is the Markdown above them. */
export function visibleChecklist(body) {
  return String(body ?? "").replace(MARKER, "").replace(FOOTER, "").trim();
}

/**
 * Templates from a repository's template folder: the first 20 `.md` entries of `names`
 * read through `readText(name)` (a failed read counts as empty) and parsed.
 * @param {string[]} names  file names in the folder
 * @param {(name: string) => Promise<string>} readText
 */
export async function readTemplates(names, readText) {
  const out = [];
  for (const name of names.filter((n) => /\.md$/i.test(n)).slice(0, 20)) {
    const t = parseTemplate(name.replace(/\.md$/i, ""), await readText(name).catch(() => ""));
    if (t) out.push(t);
  }
  return out;
}

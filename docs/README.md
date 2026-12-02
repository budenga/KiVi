# Using KiVi

The full guide to KiVi's features. For what KiVi is and a five-minute
tour, see the [main README](../README.md).

KiVi works with GitHub and GitLab (gitlab.com). This guide uses GitHub's
words; on GitLab the same things are called differently, and KiVi uses
GitLab's words for GitLab projects:

| GitHub | GitLab |
|---|---|
| Pull request (`#12`, *PR*) | Merge request (`!12`, *MR*) |
| Review comment | Discussion on a file of the merge request |
| Repository | Project (`group/subgroup/project`) |
| "Fixes #N" closes an issue | "Closes #N" closes an issue |

Where GitLab behaves differently, the section says so.

## Projects

The home screen finds every `.kicad_pro` in the GitHub and GitLab
repositories you can reach and shows each as a card. The filter also **searches parts** (see below). It narrows the grid by project, repository, folder or
forge name as you type; a card's `⋯` menu opens the schematic, PCB, 3D view,
BOM or the repository's page on GitHub or GitLab directly. The header's three icons switch between
**Projects**, **Pull requests** and **Issues**.

The **+** button at the bottom right adds a project:

- **Remote project…** asks for the repository: its address
  (`https://github.com/…`, `https://gitlab.com/…`) or a short `owner/repo`,
  which means the forge you're signed in to (GitHub when signed out;
  `group/sub/project` is always GitLab). The line under the box shows where
  it'll look. It checks that it exists, that your account can see it,
  that it has KiCad projects and that it isn't in the gallery yet, then adds
  it: its projects join the gallery and its pull requests the pull request
  list.
- **Local project…** adds a folder on this computer; each KiCad project in it
  gets a card (with a folder icon and its path), listed with the GitHub and
  GitLab projects by date of the last change. Thumbnails are re-rendered when the
  board changes. A folder that isn't in a git repository becomes one when
  it's added (`git init`, on `main`, with a `.gitignore` leaving out KiCad's
  working files: local history `.history/`, lock files `~*.lck`, backups,
  autosaves and `fp-info-cache`, but not the project's local settings
  `*.kicad_prl`; nothing is committed), so its changes can be committed from
  the viewer's branch menu.

Projects also open from a folder dropped on the window, or given on the
command line (`./KiVi_*.AppImage /path/to/project`).

**Remove from projects** in a GitHub or GitLab card's `⋯` menu takes its whole
repository off the gallery and the pull request list. **Reload**, next to the
page title, lists every repository again, including removed ones. A local
card's **Remove from projects** leaves the folder on disk.

A local card's `⋯` menu also has **Open in KiCad**, **View on GitHub** or
**View on GitLab** (greyed out until linked) and **Link to remote…**:

- **Link to remote…** asks for a repository the same way, checks that it exists and that your account can see it, and adds it as the
  folder's git remote (`origin`, or `github` / `gitlab` if origin points
  elsewhere). Nothing is uploaded: open the project and use **Commit…** and
  **Push…** from its branch menu. Use an empty repository, since KiVi can't
  combine your history with one the forge already has.
- Once linked, the card gets the sync icon and View on GitHub or GitLab, and
  the branch menu gets **Push…**. A clone of a GitLab project is recognised
  the same way, whatever its remote's address form (HTTPS or SSH).
- A folder that is a clone of a repository already in the gallery doesn't get
  a card of its own: it becomes that repository's local copy.

## Schematic, PCB and 3D

**Cross-probing.** Click a symbol (fields, datasheet, every pin with its net)
or a wire or label (the net's labels and pins), then **Show on PCB** /
**Highlight on PCB** or **Show in 3D**: the PCB switches to the side the part
is on, or most of the net's copper is on, and the 3D view turns to the top or
bottom. Settings has a dark schematic option.

**PCB.** Layers can be switched one by one (or *Copper*, *Default*, *All*),
the board flipped to the bottom, and footprints, pads and tracks inspected.

**Measuring** (PCB and 3D). The ruler (under the zoom buttons, or **M**)
measures on the board: click two points to read the distance in mm and mil
with Δx and Δy (and the angle on the PCB, Δz in 3D, e.g. a part's height above
the board). Points snap to pads, vias, track ends, footprint origins and board
outline corners on the layers shown, and in 3D also to the corners of part
models; hold Shift to measure freely. Esc clears the measurement, a second Esc
leaves the tool.

**3D.** The board with the stackup from the KiCad file (soldermask, finish and
silkscreen colours, layer thicknesses) and component models from KiCad's
library, the project and any extra model sources. Free rotation, camera
presets, and +, − and fit buttons. Models come from the web by default; with
KiCad installed, link it in Settings (see [Linking KiCad](#linking-kicad)) to
load them from disk like KiCad does: faster, offline, and matching your KiCad
version. Other folders can be added as model sources (**Add folder…**). Each
model is looked for in the project first, then in model folders, then in web
sources (URLs, GitHub repositories and GitLab projects); the first found wins. STEP models are
converted once and cached, so a board opens several times faster the second
time.

**History of a part or net.** The inspector of a selected part or net (schematic
and board) has a **History** section. **Show history** lists the commits that
changed it, newest first: who, when, the message, what changed for that part
or net (the same wording as the visual diff, so a part's value, footprint, pads or
a net's routing), and a link to the visual diff of that commit. It reads the
file's own commits, compares each with the previous version of the file, and
does 10 versions at a time (**Show more**). Nothing is requested until you press
the button. On GitHub and GitLab each page of 30 commits is one request and each
version of the file one more (public files come from the raw-file host); the
section says how many requests it used and how many the next step may use.
Versions and comparisons are kept until the page closes, so selecting the same
part again costs nothing. A local copy asks git instead, with no limit and no
requests. Board nets follow routing and zones (a via has no net of its own in the
comparison); a schematic net is followed on the sheet you're on, by name.

**BOM.** Grouped by value, footprint and part number fields, filterable,
sortable, with DNP parts marked and a CSV download.

**Live reload.** A local project reloads when you save in KiCad, keeping the
tab, sheet and selection.

## Visual diff

A pull request, commit or branch comparison, side by side or overlaid, of a
GitHub or GitLab repository or a local git copy (its working files too). The list on
the left says what changed; click an item to zoom to it on both sides.

| What | Reported |
|---|---|
| Nets | Which pins joined or left each net, by the pins they connect (a net renamed or redrawn with the same pins isn't a change; re-annotation isn't either) |
| Symbols | Added, removed, value, footprint, fields, DNP, BOM, moved, rotated, unit |
| Library symbols | Pins added or removed; pin name, electrical type, shape, unit, position (swapped pins say whose place they took), length, visibility; body graphics per unit. Reported once with the parts that use the symbol |
| Sheets and labels | Sheets and sheet pins, labels added, removed or renamed, wires and buses, junctions, no-connects, text, title block |
| Footprints | Added, removed, moved, rotated, flipped, reference, value, DNP, attributes, pad nets |
| Inside footprints | Pads by number: size, shape, position, rotation, drill, layers, corner and chamfer settings, custom shapes, solder mask, paste, clearance and zone connection overrides (pads with the same change on one line). Footprint-level overrides, 3D models (file, offset, rotation, scale), silkscreen and other graphics per layer, texts. All compared in the footprint's own frame, so moving or rotating a part adds nothing |
| Routing | Tracks per net, vias |
| Zones | Outline, net, layers, priority, clearance, pad connections, thermal reliefs, minimum width, islands, hatching; rule areas; teardrops in one line (zone fills aren't compared: they're regenerated) |
| Board | Outline, graphics per layer, thickness, copper layers, finish, stackup, solder mask and paste settings |
| Bill of materials | One **BOM** entry per project in the file list (added when the project's parts differ, read from all its sheets on both sides): a table of BOM lines added, removed, with the quantity change and the references that came and went, and fields changed (value, footprint, part number, manufacturer, DNP, left out of / put into the BOM). A part is the same part when its manufacturer part number matches, else when value and footprint do; renumbered references are not a removal, only "references renumbered". Click a reference to see it among the schematic or board changes |
| Design rules | A table of `.kicad_pro` and `.kicad_dru` changes: constraints, DRC severities, netclasses and which nets they cover, custom rules. A `.kicad_pro` whose rules didn't change is left out |

**Visual diff** in the viewer's project bar compares what's shown: a local
copy's working files (uncommitted edits included) against where the branch
left main, like the pull request would; a GitHub or GitLab branch against the
default branch; a commit from History against its parent; a pull request as
reviewed. The **Before** and **After** labels on the two panes pick each side:
a branch (local and the forge's ones for a local copy), its latest commit or an earlier one,
or a local copy's working files. A branch on the before side counts from where
the after side left it, like a pull request; a commit is compared as it is.

## ERC and DRC checks

In the desktop app with KiCad linked (Settings → KiCad), the visual diff lists a
**<project> — checks** entry for every project whose schematic or board changed.
**Run ERC/DRC** runs KiCad's own electrical and design rules checks (through its
`kicad-cli`, KiCad 8 or later) on both versions, and lists the violations the new
version **adds**, those it **fixes** and how many stay. A violation is the same one
when it has the same type, place in the hierarchy and parts, or the same spot
within half a millimetre. New violations are pinned on the After side (magenta
rings); click one in the list to go there (the sheet or board must be among the
changed files). Reports are kept per version of KiCad and files, so running again
on the same commits is instant. The project's design files are written to a
temporary folder for the run and deleted afterwards; nothing is sent anywhere.
Without KiCad linked the button is greyed out and says why.

### Checks in CI

`docs/actions/kivi-checks.yml` is a GitHub Actions workflow for a hardware
repository (not for KiVi itself): on every pull request it runs ERC and DRC on the
base and the head in KiCad's official container, compares them with
`tools/kivi_checks.py` (standard library only; copy it to `.github/kivi_checks.py`)
and posts, or updates, one comment per project: counts, a table of the new
violations and a marker KiVi can read. A violation whose exclusion was removed (or
whose rule went from ignore to error) counts as new; one that was only excluded counts
as fixed. If `kicad-cli` fails on either side the comment says the checks could not be
compared, instead of listing everything as new. Text from the design (`@name`, `#12`,
links) is neutralised so the comment pings nobody:

```
<!-- kivi:{"v":1,"type":"checks","drc":{"new":1,"fixed":0,"unchanged":14},
       "pins":[{"kind":"drc","severity":"error","type":"clearance","description":"…",
                "x":90,"y":50,"ref":"U405","net":"GND"}]} -->
```

Pull requests from forks can't be commented on with the default token; the comment
job is skipped for them. Try it on a branch of one of your own repositories first.

## Fabrication package

**Fab package…** in the viewer's project bar (desktop app, KiCad linked, project
with a board) asks where to save and makes one zip with KiCad's own exports:
`gerbers/` (the board's stored plot settings, or outer and inner copper, paste,
silkscreen, mask and the outline if it has none), `drill/` (Excellon and a PDF map),
`assembly/positions.csv` (both sides, mm) and `assembly/bom.csv` (the same BOM the
BOM tab shows), and `documentation/schematic.pdf`. Shift-click adds a STEP model
of the board (`3d/`; slower). The name is `KiVi_<project>_<branch, tag or short
commit>.zip` (`working` for a local copy's working files). Works on a project
read from GitHub or GitLab too; its files go to a temporary folder that is deleted.

In the visual diff, a **<project> — fab outputs** entry (when the board changed) runs
the same exports on both versions and lists what the fab sees: Gerber layers added or
removed, drill hits per tool (a new tool, a tool no longer used, other hit counts),
components added, removed or moved (more than 0.01 mm, or rotated or flipped), and a
changed board size.

`docs/actions/kivi-release.yml` is a workflow for a hardware repository that attaches
the same packages (without the BOM) to the GitHub release when a `v*` tag is pushed.
Try it on a test tag of one of your own repositories first.
## Sourcing: lifecycle, stock and prices

The desktop app can look up the manufacturer part numbers of a BOM (an `MPN` or
`Manufacturer_Part_Number` field on the symbols) at distributors. Nothing is
requested until you press **Check sourcing**, in the BOM tab (a lifecycle tag,
stock, unit price for your quantity and a link per line) or in a project's **BOM**
entry in the visual diff (the same for the changed lines, a warning on parts that
are not active or whose stock can't cover the boards, and the **cost change per
board**: added lines minus removed ones, each at its own price break; lines
without an MPN or without a price are counted and listed, never guessed).
**Refresh prices** asks again instead of using the cache.

Set it up in **Settings → Sourcing**:

| Provider | What you need | Where |
|---|---|---|
| **LCSC** | nothing: the free community API *jlcsearch* (on by default; switch it off in Settings). Stock and price are JLCPCB's assembly stock and price; it has no lifecycle | |
| **Mouser** | a Search API key | Mouser account → My Mouser → APIs → Search API (new keys can take a while to be approved) |
| **DigiKey** | a Client ID and Client Secret of an app with the Product Information API v4, OAuth client credentials | developer.digikey.com → My Apps |

- **Set key…** saves straight to the system credential store (the keys are never
  put in settings and the page can't read them back: only KiVi's own lookups use
  them, from the Rust side); **Remove** deletes the item. A key a provider
  refused shows as *rejected* until you set it again.
- **Boards** is how many boards the prices are for (the price break of quantity
  per board × boards); **Currency** is asked of DigiKey (Mouser answers in your
  account's currency, LCSC in US dollars; amounts in different currencies are
  never added together).
- What is sent: **part numbers only**, to `api.mouser.com`, `api.digikey.com` and
  `jlcsearch.tscircuit.com`, never anything else about the project. Several
  providers are asked at once; DigiKey's numbers show first, then Mouser's, then
  LCSC's, and the lifecycle shown is the worst any of them reports.
- Answers are kept for 24 hours (IndexedDB `kivi-sourcing`; failures and unknown
  parts are not kept). KiVi spaces its requests out (Mouser: ten numbers per call,
  2.2 s apart; DigiKey: one number per call, 0.6 s apart; jlcsearch 0.5 s). Providers
  have their own quotas (DigiKey and Mouser answer "too many requests" when one is
  used up: wait and try again). When a provider stops part-way, what it had already
  answered is shown with a note ("partial: …") and only that is kept.
- Limits of the data: **LCSC (jlcsearch) matches ordinary passives' part numbers
  poorly** (a resistor's or capacitor's manufacturer number often comes back
  "not found"), and a part it hasn't checked has no stock figure (shown as "—",
  never as out of stock). **DigiKey's keyword search data can be up to 24 hours
  old**, so stock and prices are not live; check the distributor before ordering.
- Lifecycle: *Active*, *Not for new designs*, *End of life* (last-time-buy,
  discontinued), *Obsolete*, *Unknown* (jlcsearch, or a status KiVi doesn't
  recognise). Mouser lists what it sells: a part without a status counts as active.
- Not done: a part's DNP state doesn't change the cost, and no distributor besides
  these three (no Octopart/Nexar).

## Pull requests

The second icon in the header lists open pull requests (and GitLab merge
requests) in your remote projects and, once you sign in, those waiting for
your review and your own on the forge you're signed in to, in repositories
with KiCad projects only. Each says how many KiCad files it changes
(schematics, boards, custom rules, and a `.kicad_pro` only when its design
rules changed, as in the visual diff); **Visual diff** and **Hardware** open
it in KiVi.

## Review comments on pull requests

In the visual diff of a pull request, and in the viewer opened at a pull
request (marked *PR #N* in the project bar, *MR !N* on GitLab), press **C** (or **Comment**) and
click a footprint, pad, trace/net, symbol, wire or an empty spot to comment on
it. Comments are pinned on the canvas and listed in the side panel (Open /
Resolved / All); click a pin to read the thread, reply or resolve it. The same
threads show up in both places, numbered the same way; in the schematic the
list covers every sheet and jumps to the one a comment is on.

GitHub and GitLab only take review comments on files the pull request changes. In the
viewer at a pull request, a sheet or board it doesn't change gets **Request
change** instead of **Comment**: the pin becomes a change request (an issue,
see below), made on the pull request's head commit and listed with the
pull request's other issues.

They are ordinary GitHub review comments on the `.kicad_sch` / `.kicad_pcb`
file, so they appear in the pull request conversation and *Files changed*,
notify reviewers, and share GitHub's resolve state both ways. What a comment
points at is kept in a hidden `<!-- kivi:{…} -->` marker (stable UUID /
reference / pad / net name plus the clicked point), so pins follow parts and
nets across later pushes; when the element is gone the pin stays where it was,
marked as not found. A comment on the HDMI connector is stored on GitHub as:

```markdown
Can the HDMI connector move 1 mm towards the edge? The shield tabs touch the keep-out.

<sub>📍 KiVi · footprint **J501**</sub>
<!-- kivi:{"v":1,"type":"footprint","ref":"J501","x":99.09,"y":72.07,"side":"head"} -->
```

On github.com it reads as the text with a small "📍 KiVi · footprint **J501**"
line under it; in KiVi it's a pin on J501.

Reading comments on public repositories works without signing in (resolve
state needs it). Posting, replying and resolving need the GitHub App's *Pull
requests: Read and write* permission.

**On GitLab** a KiVi comment is a discussion on the file (*Comment on this
file*), with the same hidden marker, so it shows in the merge request's
*Overview* and *Changes* and can be replied to and resolved there. GitLab shows
comments only to signed-in users, also on public projects: signed out, the
panel says so instead of listing them. Commenting needs the Developer role on
the project (Reporter can read).

### Review checklists

A pull (merge) request can carry **one KiVi checklist**: an ordinary conversation
comment made of Markdown task items (`- [ ] …`, which GitHub and GitLab render
and let anyone tick) with a hidden marker that tells KiVi it is a checklist. In
the review panel, **Add a checklist…** offers six built-in templates (Schematic,
Layout, Power, EMC and ESD, Manufacturing (DFM), Release; about ten short prompts
each) and your repository's own. Ticking an item edits the comment, after
reading it again, so a tick someone else made a moment earlier stays; if the
item has gone because the comment was edited, nothing is overwritten and you
are told. Progress ("✓ 7/15") shows in the panel's header, and on the pull
request's row on the home screen ("checklist 7/15", one request per request that
has comments, cached until it changes). Signed out, a checklist is read-only.
Adding and ticking needs what comments already need (GitHub: pull requests and
issues write; GitLab: Developer on the project).

Your own templates are Markdown files in `.kivi/checklists/` of the repository
(read at the pull request's head commit, so a contributor's pull request can change them: the
checklist is posted under *your* name when you pick one, so look at it before adding it from a
pull request you don't trust):

```markdown
# Bench bring-up

## Power
- [ ] Rails measured unloaded
- [ ] Current limit set to 100 mA

## Comms
- [ ] RS-485 loopback
```

`# Title` names it, `## Section` headings group items, and every list item is a
task (an existing `[x]` is reset). The file name (without `.md`) is its id.

## Change requests as issues

Outside a pull request (a branch of a GitHub or GitLab project, or a local
copy linked to one) the same pins are issues: press **C** (or **Request change**),
click a part, pad, net or spot, give it a title (and details if you like) and
**Open issue**. The issue gets the label `kivi` (created in the repository the
first time) and the same hidden marker, plus the file and commit it was made
on (`"file":"hw/board.kicad_pcb","commit":"3f2a…"`).

Issues are listed in the schematic and PCB side panels (Open / Closed / All)
and pinned like review comments; comment on them, close or reopen them there
or on GitHub or GitLab. Pins follow the part or net on later commits; when it's gone the
pin stays where it was, with the commit it was requested at. The third icon in
the header lists open change requests: those assigned to you and opened by you
once you sign in, and those in your projects; **Hardware** opens one where it's
pinned, in the local copy when there is one.

In a pull request (the viewer at its head, or its visual diff) the
repository's issues are shown too, in green next to the review comments, since
the pull request may be what fixes them. One the pull request already closes
says so; on the others **Close with this PR** (**Close with this MR**) adds
"Fixes #N" ("Closes #N" on GitLab) to the description, so the forge closes the
issue when it's merged (**Close issue** closes it straight away).

KiVi lists only issues labelled `kivi`. GitHub drops the label for people
without write access to the repository; KiVi says so when that happens (a
maintainer can add it). Reading issues of public repositories works without
signing in; opening, commenting and closing need the GitHub App's *Issues:
Read and write* permission. Projects that are only on this computer have no
issues.

**On GitLab** opening an issue needs the Reporter role; the `kivi` label is
created with KiVi's colour the first time. GitLab lists issues signed out,
but shows their comments only to signed-in users.

## Local copies, branches and pushing

A project from the gallery can be worked on in a folder on your computer and
pushed back, without Git installed: KiVi has git built in (libgit2, through the
Rust `git2` crate), with HTTPS going through the same TLS stack as sign-in.

- **Download** (a project card's `⋯` menu) clones the whole repository into
  `<chosen folder>/<repository>` and opens the project from it. **Link**
  instead uses a clone you already have; KiVi checks that it is a clone of
  that repository and never changes its files or history. Once linked, the
  card always opens the local copy; **Unlink** goes back to opening it from
  GitHub or GitLab.
- Each card has a sync icon left of its `⋯` menu (hover it for the details):
  grey when the project isn't on this computer, green when the local copy has
  nothing uncommitted and matches the forge (GitHub or GitLab), yellow
  otherwise; the hover text names the forge. It checks the forge's branch tips (one small request per repository, no download) on **Reload**
  and when the window regains focus.
- The branch button (`⎇ main`) on the right of the project bar lists the
  branches (with a filter); picking one switches to it. For a GitHub or GitLab
  project that reopens the project on that branch; for a local copy it checks
  the branch out (including the forge's branches the copy doesn't have yet,
  marked "on GitHub" or "on GitLab"): uncommitted edits come along, unless that branch changes the same
  files, in which case nothing happens and KiVi says why.
- **History**, next to the branch button, lists the commits on that branch,
  newest first (with a filter and **Show more**). Picking one shows the
  project as it was at that commit, on the same tab, sheet and selection; the
  button then shows the commit (`🕘 07eced8`, in orange) and the menu's first
  item goes back to the latest. For a local copy, while an earlier commit is
  shown, live reload waits until you're back on the working files, and
  **Open in KiCad** opens a copy of that commit (see below). Not shown while reviewing a pull request.
- With a local copy open, the branch button also counts the changed files and
  its menu has:
  - **New branch…** creates a branch at the current commit and switches to it;
    uncommitted edits come along. Before the first commit it replaces `main`:
    the first commit starts the new branch.
  - **Commit…** lists the changed files with checkboxes and commits the
    chosen ones with your message, on this computer. The commit author is
    your git identity if the clone has one, else your account on the copy's
    forge with its private e-mail address (GitHub's `…@users.noreply.github.com`,
    GitLab's `…@users.noreply.gitlab.com`).
  - **Push…** (**Push 2 commits…** when it knows how many) pushes the branch
    to the same branch on GitHub or GitLab, then offers to open a pull (merge)
    request. On `main` it warns first, since protected branches refuse it. A
    local project not linked to a forge has no Push. Pushing to GitLab needs
    the Developer role.
  - **Pull…** (**Pull 2 commits…** when the last fetch saw them) brings in
    the forge's commits on the branch: when you have no commits of your own the
    branch simply moves forward, and uncommitted edits stay unless those
    commits changed the same files (then nothing happens and KiVi says so). When both
    sides have commits on *different* files, KiVi combines them in a merge
    commit for you to push. When both changed the *same* file, nothing is
    changed; KiVi lists the files and offers **Move my commits to a new
    branch**: your work (uncommitted edits too) goes to a branch you can push
    and open a pull request from, and the old branch then matches the forge's.
  - Commit and Push are greyed out, saying why, when there's nothing to do. A
    push that the forge refuses because it has newer commits offers **Pull…**.
- The forge is always reached at `https://github.com/<owner>/<repo>.git` or
  `https://gitlab.com/<group>/<project>.git` with your sign-in token (in a
  request header, never stored in the clone, and never sent to any other
  host), so a clone with an SSH remote works too. Resolving a file changed on both sides means
  choosing in KiCad (or with git) which version to keep.

## Linking KiCad

Settings → **KiCad** takes KiCad's program or installation folder (typed, or
**Browse…**): `/usr` or `/usr/bin/kicad` on Linux,
`C:\Program Files\KiCad\10.0` on Windows, `/Applications/KiCad` on macOS.
KiVi checks it with `kicad-cli version` (so KiCad 7 or later) and lists what it
found. Linking is never automatic; an empty box unlinks it. **Save** also hands
the program to the app itself, which is the only copy it runs `kicad-cli` and
"Open in KiCad" from (the page's settings can't point it at another program);
after updating from a version without this, open Settings and press Save once.

- **3D models**: KiVi expands KiCad's path variables the way KiCad does: the
  installation's library (`${KICAD10_3DMODEL_DIR}`), the Plugin and Content
  Manager's add-ons (`${KICAD10_3RD_PARTY}`) and your *Preferences → Configure
  Paths* variables, with environment variables winning. A model path using one
  is loaded from exactly that place (after the project's own copy), and other
  KiCad versions' library variables map to the linked library. The library and
  add-on folders are also searched by file name like any model folder.
- **Open in KiCad**: a button next to the branch button when a project is open,
  and an item in each project card's `⋯` menu. It opens the project's
  `.kicad_pro` in KiCad's project manager; saving in KiCad reloads the view.
  For a project that isn't on this computer as working files (a GitHub or
  GitLab project without a local copy, or a local copy shown at an earlier
  commit), the viewer's button opens a **copy**: the project's design files and
  its own symbol and footprint libraries, at the commit you're looking at, are
  written to KiVi's cache folder and opened from there. Opening the same commit
  again reopens that copy, with any changes you saved in it; nothing goes back
  to GitHub or GitLab (to work on the repository, **Download** or **Link** it).
  3D models that live in the repository aren't copied, so KiCad's 3D viewer may
  miss them. A card's `⋯` menu only opens local copies.
  The button is greyed out (hover it for why) until KiCad is linked, and for
  projects without a `.kicad_pro`.

## Signing in to GitHub and GitLab

KiVi works with GitHub and with GitLab (gitlab.com). It can keep several
accounts, but uses one at a time (see *Several accounts* below). **Sign in** in the account menu asks which, with each forge's logo
(loaded from GitHub and GitLab themselves: KiVi doesn't ship their logos, so
offline the buttons show only the names). Projects added with
**Remote project…** from either forge stay in the gallery and the lists
whoever you're signed in as (public ones work signed out), with a GitLab tag
on GitLab projects. In GitLab's words a pull
request is a merge request (`!5`), and a review comment a discussion on a
file. Sign-in is the only way to give KiVi access: there is no token to paste.

### GitHub

Sign-in uses a GitHub App (free, no server). Signing in from the account menu
shows a one-time code (like `WDJB-MJHT`) and a **Copy code and open GitHub**
button; you paste the code on github.com/login/device and approve KiVi, and
the dialog finishes by itself. If the App isn't installed on any of your
accounts yet, it then offers **Install on GitHub** to choose the repositories.

- The token only reaches repositories where the App is **installed** (and you
  have access); public repositories are readable regardless. The account menu
  has **Repository access** for changing it later. "Waiting for your review"
  only lists pull requests in repositories the App can see.
- Tokens expire after 8 hours and are renewed automatically (when a page
  opens, on a timer, and when the window regains focus) with a refresh token
  valid for 6 months. Device-flow tokens refresh without the client secret, so
  none is shipped.
- An organisation that restricts third-party access may need an owner to
  approve the installation.
- Permissions the App needs (repository permissions): *Metadata: Read-only*,
  *Pull requests: Read and write* (review comments), *Issues: Read and write*
  (change requests) and *Contents: Read and write* (reading files, and pushing
  from a local copy). After raising a permission in the App's settings, each
  installation has to accept it once.
- Without signing in, GitHub allows 60 API requests an hour from your network;
  a large gallery uses them up quickly. Signed in, the limit is 5,000.

### GitLab

Sign-in uses an OAuth application on gitlab.com (free, no server), with the
same one-time code: **Copy code and open GitLab**, paste it on gitlab.com and
approve KiVi. KiVi builds have the application built in
(`KIVI_GITLAB_CLIENT_ID`); otherwise the dialog asks for its Application ID.
To register one: gitlab.com → Preferences → **Applications** → *Add new
application*, any name and redirect URI, **Confidential unticked**, scopes
**api** and **write_repository**.

- Signed in, the gallery lists every project you're a member of (Reporter or
  above, not archived); **Remove from projects** hides one, as for GitHub.
- Tokens expire after 2 hours and are renewed automatically, like GitHub's.
- Merge requests, review comments, issues and pushing need the matching role
  on the project: Reporter for issues, Developer for comments on merge
  requests and for pushing (protected branches may need more).
- Signed out, GitLab shows public projects and their merge requests and
  issues, but **no comments** (it answers those only to signed-in users), and
  it limits requests from your network tightly (a few hundred every few
  minutes); a big repository is listed 100 files per request.
- Only gitlab.com for now, not self-hosted GitLab servers.

### Several accounts

For example a personal and a work account. **Add account…** in the account
menu runs the normal sign-in; the account you were using stays saved, and the
new one becomes active. The menu then lists the others as **Switch to
*login* (GitHub)** (or GitLab): switching changes what the gallery, pull requests and issues
show to that account's, and renews its token if it has expired. **Sign out of
*login*** removes that account (the next saved one becomes active).

- Only one account is active, so no view ever mixes two identities.
  Repositories that only one account can see disappear while the other is
  active.
- Each account remembers the sign-in app it used (*Your own sign-in app*), so
  a personal account can use your own app and a work account the
  organisation's. Settings → Sign-in app only decides the app for new
  sign-ins.
- GitHub approves whichever account is signed in **in your browser**: before
  adding a different one, sign in to it on github.com first, or use a private
  window. The sign-in dialog reminds you. Signing in again as an account that
  is already saved updates it instead of adding a duplicate.
- If your sign-in app is private (Settings says so), adding an account that
  doesn't own it ends at GitHub's "page not found" install page: before the
  code step KiVi warns and offers **Choose another app…**. Make the app public
  (*Any account*) or pick an app owned by that account, then add it.
- Pushes use the active account (the Push dialog says "as *login*"). Projects
  you added (Remote project…) and local copies are yours, not an
  account's, so they stay whoever is active; one the active account can't see
  shows the usual "not found" note.
- Each saved account has its own credential-store item
  (its own item, named `github:login`).

### Where KiVi keeps your sign-in

On the desktop app the tokens (access and refresh) are kept in your system's
credential store, not in KiVi's settings file: the **Keychain** on macOS,
**Credential Manager** on Windows, the **Secret Service** (GNOME Keyring,
KDE Wallet's bridge) on Linux. Each account has its own item (service
`app.kivi.desktop`, named `github`, or `github:login` for a saved account), and
writing one never touches another. Settings → Sign-in app also says whether the
store is in use.

- **Signing out** deletes the account's item. To remove it by hand: Keychain
  Access (search `app.kivi.desktop`), Credential Manager → Windows Credentials,
  or Seahorse / KDE Wallet.
- **Moving from an earlier version:** the first start moves an existing
  sign-in into the store, and only removes it from settings once it's stored.
- **No credential store** (a Linux session without a keyring daemon, a locked
  or broken store, an item the store refuses): KiVi keeps working as before,
  with the tokens in its own storage, and Settings says so. A sign-in is never
  lost because of it.
- **macOS asks for keychain access after an update:** the first time the new
  version starts it asks for your login password to read the active account's
  item, and once more for each other saved account the first time you switch to
  it. Choose **Always Allow** each time (*Allow* only lets it once, so you'd be
  asked again at the next start). KiVi reads each item once per run, however
  many windows or pages are open. Why: KiVi is only ad-hoc signed, so every new
  build is a different program to macOS, and Apple's support pages say an
  updated app is asked again (Allow Once / Always Allow / Deny). Signing the
  app with an Apple Developer ID certificate would keep its identity between
  versions and remove the question; KiVi doesn't have one yet. If you choose
  *Deny*, KiVi can't read that sign-in and shows you as signed out: sign in
  again.
- **The prompt is slow or hidden:** if the keychain hasn't answered after about
  3 seconds, KiVi shows "Waiting for the macOS Keychain… approve the request (it
  may be behind other windows)". After 60 seconds it carries on signed out and
  says so; if you approve the request later, the answer is used and the window
  reloads signed in. KiVi never asks twice while a request is pending.

### Your own sign-in app

KiVi's official builds sign in through KiVi's own GitHub App, which is
**private**: GitHub only lets a private App be installed by its owner. So
anyone else can sign in with it and read public repositories, but can't give
it access to their private ones (its install page says "page not found").
That's on purpose: the owner of a GitHub App can create tokens for every
repository it is installed on, so nobody should have to install an App they
don't control. The way out is an app of your own, which only you hold the keys
to. Settings → **Sign-in app** takes precedence over the app built into KiVi.

For GitHub (about five minutes, free):

1. On github.com: profile picture → **Settings** → **Developer settings** →
   **GitHub Apps** → **New GitHub App** (github.com/settings/apps/new).
2. **GitHub App name**: unique on GitHub, for example `kivi-<your-name>`. The
   address of its page is the name in lower case with `-` for spaces
   (`github.com/apps/kivi-your-name`): that is the *URL name* (KiVi's field *App URL name*). **Homepage URL**:
   anything, for example the KiVi repository. Tick **Enable Device Flow**.
   Untick webhook **Active**. No callback URL is needed (it's ignored by
   device flow).
3. Repository permissions: *Metadata: Read-only*, *Contents: Read and write*,
   *Pull requests: Read and write*, *Issues: Read and write* (the list under
   GitHub above).
4. **Where can this GitHub App be installed?**
   - *Only on this account*: only you can install it, on your own
     repositories. The most private choice.
   - *Any account*: other people can also install **your** app on repositories
     they own that they share with you (see below). It gives nobody access by
     itself, since each owner chooses where to install it, but as its owner you
     could create tokens for those repositories, so colleagues are trusting you.
     It can be changed later (the app's settings → **Advanced** → *Danger zone*;
     an app already installed on other accounts can't be made private again).
5. **Create GitHub App**, then copy the **Client ID** from its settings page
   (not the App ID: they're different numbers) and the URL name.
6. In KiVi: account menu → **Settings** → **Sign-in app** → tick *Use my own
   GitHub App*, paste the Client ID into *Client ID* and the URL name into *App
   URL name*, **Save**. The app is used for **new** sign-ins:
   an account already signed in keeps the app its token came from (a token
   belongs to the app that issued it), so sign in again to use your app.
7. Sign in (account menu → **Add account…** if you're already signed in with
   another app: that account stays saved). When it offers **Install on GitHub**, pick *Only select
   repositories* and choose the ones KiVi should read. They appear in Projects.
   **Repository access** in the account menu reopens that page later.

For GitLab the same box exists: tick *Use my own GitLab OAuth application* and
paste its Application ID (created as in GitLab above: **Confidential**
unticked, scopes **api** and **write_repository**).

To go back to KiVi's built-in app for new sign-ins, untick the box and Save.
KiVi doesn't ask for a token anywhere: signing in is still the
only way to give access.

#### Repositories shared with you

A colleague made you a collaborator on a private repository of theirs. A
GitHub App only reaches repositories it is **installed on**, and only the
repository's owner (or an organisation owner) can install an App there, so
your app can't see it until someone with that right installs it. Three ways:

1. **Their repository, your app**: set your app to *Any account*. Add the
   repository in KiVi (**+** → Remote project…): the "not found" message has
   **Copy install link for the owner**. Send it; the owner opens it, chooses
   *Only select repositories* and the repository. It then shows in your
   gallery. Best for one-off sharing; the owner trusts you with their
   repository.
2. **The owner's app**: the owner creates an app as above (*Any account* if you
   also want your own repositories), installs it on their repository and tells
   you its Client ID and URL name; you choose it in Settings → Sign-in app.
   Trust stays with the owner. Each account keeps the app it was signed in with,
   so your own account and this one can both stay saved: pick the owner's app in
   Settings → Sign-in app, then **Add account…** (see *Several accounts*).
3. **An organisation** (the way for teams): keep the repository in a GitHub
   organisation you both belong to; an organisation owner installs one private
   app on it and everyone chooses that app (see *For organisations* below).

Which one: (1) for a single repository, quickly; (2) when the owner is happy
to run an app; (3) for a team. GitLab has no apps to install: being a member
of the project (Reporter or above) is enough. **Copy install link** appears in
both Remote project… and Link to remote…

#### For organisations

- **An app owned by the organisation:** an organisation owner registers the App
  under the organisation (profile picture → *Your organizations* → *Settings*
  → *Developer settings* → *GitHub Apps*), with *Only on this account* so only
  the organisation can install it, installs it on the organisation choosing
  the repositories, and shares its Client ID and URL name. Each member picks it
  in Settings → Sign-in app and sees the repositories the app is installed on
  **and** that they can access. Only organisation owners hold the app's keys.
- **An internal build:** a company fork sets the CI variables
  `KIVI_GITHUB_CLIENT_ID` and `KIVI_GITHUB_APP_SLUG` (its app),
  `KIVI_UPDATE_REPO` (its fork) and `KIVI_UPDATER_PUBKEY` with the signing
  secrets (see Updates), so members install and update without configuring
  anything.
- Not supported yet: settings pushed by IT without a rebuild, GitHub
  Enterprise Server hosts, SAML single sign-on messages, several accounts at
  once.

#### If something doesn't work

- **Install on GitHub shows "page not found"**: the app is private and you
  aren't its owner. KiVi says so after signing in: choose **Set up my own
  app…** (it opens Settings → Sign-in app) and follow *Your own sign-in app*;
  **Install anyway** is only for the app's owner. The same advice appears as
  **Use your own app** in the "not found" message of Remote project….
- **macOS asks for keychain access after an update:** see *Where KiVi keeps your sign-in*; choose *Always Allow*.
- **A private repository isn't found** in Remote project… or Link to remote…:
  your app isn't installed on it. Add it under **Repository access**; if
  someone else owns it, see *Repositories shared with you*.
- **Settings says the app is private** (*installable only by its owner*): GitHub shows "page not found" for its install link to any other account. Make the app public (*Any account*) in its settings, or choose an app owned by that account or its organisation before adding it.
- **"GitHub doesn't know the Client ID"**: check the *Client ID* (not the App
  ID) in Settings → Sign-in app.
- **"Enable Device Flow"** error: tick it in the app's settings on github.com.

## Updates

KiVi looks for a newer release on GitHub shortly after a page opens, then about
every six hours while it runs (and when you come back to the window after that
long), and tells you in the account menu: a dot on your avatar and an **Update
to vX…** item at the top of the menu. Nothing pops up by itself.

The item opens a dialog with what changed (a link to the release page) and
three choices:

- **Update and restart** downloads the file for your system, checks its
  signature, replaces this copy of KiVi and starts it again as the new version.
- **Skip this version** stops the reminder for that version only; the next
  release shows again.
- **Later** closes the dialog; the dot stays.

KiVi can only replace itself where it is allowed to: an **AppImage** on Linux,
the **app in a folder you can write to** on macOS (for example
`/Applications`), and the **.exe** itself on Windows. Anywhere else (another
kind of Linux install, a read-only folder, a development build) the dialog says
why and its main button is **Download…**, which opens the release page.

Settings → **Check for updates** turns the automatic check off; **Check now**
asks straight away. The line next to it shows the version you run and the
repository the build follows. A build made without an update key says "Updates
are off in this build". Pre-releases (tags such as `v0.2.1-macos1`) are never
offered. A check that fails (offline, no release yet) is only logged and tried
again later.

## Searching parts across projects

Type in the gallery's filter box a reference (`U3`, or a prefix such as `R`),
a value (`10k`), a manufacturer part number or part of a footprint name
(`SOIC`, `Capacitor_SMD`). Every word has to match the same part. Projects whose
board has a matching part come first, with the parts they matched; click one to
open the board with that part selected. The index is built from the boards KiVi
reads for the card thumbnails, so it costs no extra requests: a board counts once
its card has been shown ("N not indexed yet" says how many haven't). It searches
boards only (footprints with their value, library name and a part number field
when the footprint has one), not schematic symbols, and only the projects the
gallery lists for you now.

Only boards of cards that have been shown are indexed: the gallery loads cards a
page at a time, so a part on a board further down is found once you have
scrolled to its page (a thumbnail cached by an earlier version is read again in
the background to index it). Boards over 30 MB aren't indexed. Part numbers stay
in the browser's local storage on this computer (`kivi-parts`, no tokens); signing out or switching
account deletes them, and they never show up in results for repositories the gallery doesn't list.
A word matches at its start or after a separator (`358` doesn't find `LM358DR`, `LM3` does); the
part number is read from `MPN`, `Manufacturer Part Number`, `Part Number`… whatever the case, and
LCSC, JLC, Mouser and DigiKey numbers (and `MPN_ALT`) are searchable too. After an update that
changes what is indexed, a card's board is read once more in the background.

## Links into the viewer

```
index.html#gh=owner/repo@main:hardware&tab=pcb&sel=U3     project in a repository
index.html#gh=owner/repo&pr=owner/repo%2312               … at a pull request's head, with its review comments
index.html#folder=/path/to/project                        local folder
index.html#folder=/path/to/project&commit=<sha>           … at a commit (git copies)
index.html#gh=owner/repo&file=hw/board.kicad_pcb&thread=12  … on issue #12's pin (also with folder=)
diff.html#gh=owner/repo&pr=42                             visual diff of a pull request
diff.html#gh=owner/repo&commit=<sha>                      … of a commit
diff.html#gh=owner/repo&base=main&head=feature&file=hw/board.kicad_pcb
diff.html#gh=owner/repo&head=feature                      … against the default branch
diff.html#local=/path/to/copy[&base=<ref>][&head=<ref>]   a local copy (no head: its working files)
index.html#gl=group/sub/project@main:hardware&tab=pcb     a GitLab project (any gh= link works with gl=)
index.html#gl=group/project&pr=group/project%235          … at merge request !5's head
diff.html#gl=group/project&pr=5                           visual diff of merge request !5
inbox.html#projects, #prs, #issues                        home screen views
```

`gh=` takes `owner/repo`, `owner/repo@branch:path/to/project` or any
`https://github.com/owner/repo/tree/<ref>/<path>` URL; `gl=` the same for
GitLab (`group/sub/project`, or `https://gitlab.com/group/project/-/tree/<ref>/<path>`).

## How the gallery stays fast

- Repositories come from the GitHub App's installations (signed in to GitHub)
  or your GitLab member projects (signed in to GitLab), plus your remote
  projects from either. Each repository's default branch is listed and cached
  until its last push or default branch changes, so **Reload** with no new
  commits only costs the repository listing. GitHub lists a branch in one
  request; GitLab 100 files per request, so a big GitLab project's first scan
  takes longer, and its board sizes aren't known, so a very large GitLab
  board still gets a preview attempt.
- Thumbnails are the realistic front face (soldermask, copper, silkscreen),
  clipped to the board outline, rendered in the background when a card
  scrolls into view and cached by the board file's git blob SHA, so each board
  version is downloaded and rendered once. Boards over 30 MB aren't previewed.
- The grid renders 48 cards at a time and adds more as you scroll. A
  rate-limit error stops the scan and keeps what it found.

## The web viewer

`python3 tools/build_web.py --web` builds `dist/web-public/`: the viewer
(`index.html`), the visual diff (`diff.html`) and a landing page (`start.html`) that
takes `owner/repo`, `group/sub/project` or an address on github.com or gitlab.com
and opens the viewer on it. Opening the viewer without an address goes to the
landing page. It is **read-only and for public repositories**: a browser can't
sign in (the forges' device-flow endpoints don't allow cross-origin requests), so
private repositories, writing review comments or issues, the home screen, local
folders and linking KiCad stay in the desktop app. The page says so in a banner,
and "sign in to comment" prompts say to use the desktop app. Models come from the
web sources only. Each page has a Content-Security-Policy `<meta>` equal to the
desktop app's (scripts only from the page itself, no `eval`; connections over
HTTPS), no tokens are stored or sent (the web build ignores any account found in
the page origin's storage), the comment button and the `C` key are off, only
`https://` addresses are accepted, and external links use `rel="noopener"`. A
`<meta>` policy can't carry `frame-ancestors`, so another site can frame the viewer;
to forbid that, serve the files with a `Content-Security-Policy: frame-ancestors 'none'`
header (GitHub Pages doesn't let you set one).

Serve the folder with any static server (`python3 -m http.server --directory
dist/web-public`). Unauthenticated requests to GitHub are limited to 60 an hour
per address, so opening several big repositories in a row can run into it.

CI builds it on every change and keeps it as the artifact `kivi-web-public`. Publishing
on GitHub Pages is separate and **off**: the `pages` job runs only when the
repository variable `KIVI_PAGES` is `true` (and Pages is set to "GitHub Actions"
in the repository's settings).

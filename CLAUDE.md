# KiVi — Tauri 2 desktop app

KiVi renders KiCad 6–10 projects (schematic, PCB, 3D, BOM) from GitHub and
GitLab (gitlab.com) repositories or local folders, with a project gallery, a
pull/merge request inbox, a visual diff and review comments pinned to
parts/nets that are stored as ordinary PR review comments (GitHub) or MR file
discussions (GitLab). The forge stays the backend for source control, diffs
and review comments.

README.md is the user-facing pitch and developer reference (build, layout,
test commands); `docs/README.md` is the user guide (every feature, GitHub App
setup, deep links). Read them first; this file covers what the
README doesn't: conventions, environment and pitfalls.

## Stack and constraints

- The pages (`index.html` viewer, `diff.html` visual diff, `inbox.html` home)
  are plain ES modules: **no build step, no npm, no Node**. Tauri serves them
  from `dist/web`, which `tools/build_web.py` fills (it copies
  `index.html diff.html inbox.html src vendor assets`; a new top-level page or
  folder must be added there).
- All dependencies are vendored in `vendor/` (three.js 0.169, occt-import-js
  0.0.22); nothing loads from a CDN, and the CSP allows no remote scripts.
- `vendor/occt-import-js/occt-import-js.js` is **patched** (marked `KiVi patch`):
  embind's `new Function` invokers were replaced with closures because the CSP
  forbids `unsafe-eval`. Re-apply when updating it (see `vendor/README.md`).
- Parsers and renderers (`src/sexpr.js`, `src/sch/`, `src/pcb/render.js`,
  `src/pcb/texture.js`, `src/diff/`) have no DOM dependency so they run headless
  under gjs and in workers (`src/desktop/thumb-worker.js`); keep it that way.
- Code style: small modules, JSDoc on exported functions, comments explain *why*,
  British-ish UI wording ("colour"), sentence-case UI text.
- Measuring (PCB and 3D only; not the schematic, the user's choice: sheet
  distances mean nothing physically). PCB: `src/app/measure.js`
  (`MeasureTool`, ruler in the zoom column, key M) works through
  `SvgView.tool` (gets picks and hovers first, so selection and comment
  picking stay out of the way) and draws on `SvgView.toolLayer` (not wiped by
  selection redraws; labels sized in screen pixels, redrawn on zoom). Points
  are board coordinates; the bottom view only changes where they're drawn
  (`flipX`). 3D: `src/pcb/measure3d.js` (`Measure3D`, ruler in the 3D zoom column, which also has +, − and fit (`Board3D.zoom`, `fit`); the camera presets and Components sit left of it, on the right like the PCB's)
  through `Board3D.tool` (pick/hover, `frame()` each rendered frame keeps the
  HTML label on its point); snaps to model vertices of the part hit, or on the
  board face to the same points as the PCB; a ray through a drill hole (no
  geometry) falls back to the face plane, and face points are put on the face
  itself (the face meshes sit 0.002 mm off). Both get snap points from
  `src/pcb/snap.js` (`snapPoints`; `r` = pad/via/track size so clicking the
  copper snaps).
- Cross-probing shows the side the part or net is on: the PCB switches to
  the part's side, or for a net to `netSide` (pcb/model.js: the outer side
  with more of its pads and track pieces; even = stay), and the 3D view
  glides to the Top or Bottom preset around it (`Board3D.focusOn(box, side)`,
  `onView` presses the preset button). Clicks inside a view never move it.
- **Forges** (`src/forge/`): every GitHub request (REST, GraphQL, raw files,
  search) and github.com link is in `src/forge/github.js`, every GitLab one in
  `src/forge/gitlab.js` (REST v4; gitlab.com only, the user's choice); the rest of the app
  talks to a forge object only (`forge()` / `forgeInHash()` / `parseRepoSpec()`
  from `src/forge/index.js`, whose JSDoc typedefs are the interface: `Forge`,
  `Source`, `RepoInfo`, `PullRequest`, `ChangedFile`, `Comparison`,
  `SearchItem`, `ReviewThreads`) and gets forge-neutral shapes back, never
  GitHub JSON. Forge sources carry `source.forge` (app code tests that, not
  `kind === "github"`); page hashes use `forge.hashKey` (`gh=`); review
  stores and diff specs carry `forge` (an id, GitHub by default). A new forge
  = a new adapter added to `FORGES`, its sign-in URLs to lib.rs `OAUTH_URLS`
  and its host to git.rs `FORGE_HOSTS` (`tests/review.js` checks each one has
  every member and its sign-in URLs are allowed). Tokens and sign-in are per
  forge (see Signing in). UI text names the forge (`f.name`, `f.words`:
  "pull request"/"merge request", `#12`/`!12`, "Fixes #N"/"Closes #N";
  `forgeNames()` = "GitHub or GitLab"). No DOM or Tauri in `src/forge/`: it
  runs under gjs.
- Repository keys (`repoKey`/`parseRepoKey`, forge/index.js): settings
  `watchRepos`, `hiddenRepos`, `localCopies`, the gallery index and
  `kivi.kicadRepos` hold "owner/repo" for GitHub (as earlier versions saved
  them, no migration) and "gitlab:group/sub/project" for GitLab. GitLab
  namespaces may hold "/": owner = everything before the last "/"
  (`splitNwo`); `gl=` links and `pr=group/sub/project#5` parse that way.
- GitLab specifics (gitlab.js): the API answers CORS for any origin, so pages
  call it directly; raw web URLs don't, so files come from
  `/repository/files/…/raw?lfs=true`. Trees are listed 100 entries per request
  (keyset pages via `Link` headers; sizes not listed, so no "too large"
  thumbnail check). MR comments = file discussions (`position_type: "file"`
  with the MR's `diff_refs`); signed out GitLab answers 401 for discussions
  and notes, also on public projects (`readsNeedSignIn`; issue comments say
  so). Gallery signed in: member projects, Reporter+, not archived (the
  user's choice). Unauthenticated gitlab.com rate-limits per IP
  (`unauthenticated_traffic_per_ip`, hit easily while testing; Retry-After
  isn't exposed through CORS).
- `src/desktop/` holds the Tauri integration; it's a no-op when
  `window.__TAURI__` is missing (`isDesktop`), which is what lets the pages run
  in a plain headless browser for tests.

## Web viewer

`python3 tools/build_web.py --web` → `dist/web-public` (the desktop build,
`dist/web`, is unchanged and has no CSP `<meta>`: Tauri applies tauri.conf.json's).
Pages: `index.html`, `diff.html` (no `inbox.html`) and `src/web/start.html` (landing,
copied to the root; address parsing in `src/web/open.js` through `parseRepoInput`).
The build puts the desktop CSP (minus the IPC origins, plus `base-uri`,
`object-src`, `form-action`) in a `<meta>` right after the charset and loads
`src/web/web.js` (sets `data-web`, read-only banner, start-page redirect when the
viewer has no hash, replaces "Sign in to …" notes, which can't work in a browser)
`web.css` (hides `#comment-mode` and `.cm-fab`) and `flag.js` (a classic script that sets `globalThis.__KIVI_WEB__` before the modules: `ui.js` then drops the stored accounts, `ReviewPanel.setMode` refuses). If you change `tauri.conf.json`'s CSP the
web one follows (tests/test_build_web.py checks it); a new top-level page or folder
goes in both lists of build_web.py. CI job `web` builds and uploads it; job `pages`
deploys only when the repository variable `KIVI_PAGES` is `true` (never enabled
here; the user decides), on main/master pushes and on manual runs; which branches may publish is the `github-pages` environment's rule (the owner sets it), never a tag. The web pages are the desktop pages without `window.__TAURI__`
(`isDesktop` false), as the headless tests already ran them. In the web build `ui.js` reads only `schDark` from storage (the origin may be shared with other github.io pages), a failed open leaves a persistent message (`kivi:open-failed`, web.js), a viewer or diff page without `gh=`/`gl=` goes to start.html (`?desktop=1` for `folder=`/`local=` links), pull/merge request addresses typed on the landing page open the diff, and the desktop-app link follows `KIVI_UPDATE_REPO` at build time.

## Desktop parts

- `inbox.html` + `src/desktop/inbox.js`: the home window, with three views
  switched by GitHub-style icon buttons in the header (`data-home`,
  `aria-pressed`, reachable as `inbox.html#projects` / `#prs` / `#issues`;
  each loads on first show, since they cost API requests). There's no Watched drawer or
  recent folders list any more (the user's choice): repositories are added
  with "+" → Remote project… (`watchRepos`). **Reload** (`#reload`) clears
  `hiddenRepos` and lists every repository again, so removed GitHub/GitLab
  repositories come back (the user's choice; local projects stay removed).
  - **Projects** (`src/desktop/projects.js` + `thumb-worker.js`): a card grid of
    every `.kicad_pro` in reachable repositories, with board thumbnails. Caches:
    `kivi.projectIndex` in localStorage (per repository, keyed on `pushed_at`
    and the default branch) and the IndexedDB database `kivi-thumbs` (by blob
    SHA). 48 cards per page; boards over 30 MB get no thumbnail.
  - **Part search** (`src/search/parts.js`, pure): the same worker that renders a
    board thumbnail returns its parts (`extractParts`: `{r, v, f, m}` = reference,
    value, library id, MPN property), stored in the IndexedDB database `kivi-parts` (deleted by `clearAccountCaches` when the account changes or signs out); the open connection closes on `onversionchange` and `kivi:account-caches-cleared` empties the memory copy (`dropPartsIndex`), or the delete would wait for the page to unload. `PARTS_VERSION` 2: field names compared without case/space/`_`/`.`/`-`, alternates (`x`: LCSC, JLC, Mouser, DigiKey, MPN_ALT) searchable, board-only footprints with a part number kept. The unindexed-boards note is rewritten in place (a grid rebuild closes an open card menu); the filter is debounced 120 ms; a project named like the query is listed first. Boards whose parts extraction fails are read again each session (no failure marker yet)
    (same keys as `kivi-thumbs`, successes only) and held in memory; the gallery
    filter (`#project-filter`) runs `searchProjects` over the gallery's own
    projects (`projects()`, so only what the current account and local projects
    list) and shows hits first with chips linking to the viewer's `sel=` deep
    link. No requests of its own: a board counts once its card was shown
    (the "not indexed yet" note). Boards only, not schematic symbols. Clear
    `kivi-parts` with `kivi-thumbs` after gallery tests.
  - **"+" menu** (`src/desktop/add-project.js`, `#add-project`, a
    `<details class="menu">`, desktop only): **Local project…** or **Remote
    project…** (a GitHub or GitLab repository, no forge picker (`parseRepoInput`), checked to exist, be visible, have
    projects and not be in the gallery, then added to `watchRepos`). It
    replaced the address bar, removed from all three pages (the user's choice):
    pages open only from the gallery, the PR list, drops, the CLI and hashes.
    Forge cards have **Remove from projects** (`removeRepo`): the whole
    repository leaves the gallery and PR list: added to settings
    `hiddenRepos` (listRepos and the PR list skip those) but kept in
    `watchRepos`, so Reload brings it back; `watchRepo` (Remote project…) also
    clears it.
  - **Local projects** (`src/desktop/local-projects.js`): "Local project…"
    adds a folder to settings `localProjects`
    and `git_init`s it (on main, plus a `.gitignore` of KiCad's working files,
    `IGNORED` in git.rs: `.history/`, `~*.lck`, backups, autosaves,
    `fp-info-cache`; not `*.kicad_prl`, the user's choice) unless it's already in a repository (the
    user's choice; also for folders added earlier, when next scanned, and only
    folders with a project);
    its projects become cards (`p.local`, `localCardHtml` in projects.js) read
    through `scan_kicad_folder` / `read_kicad_file` (lib.rs, KiCad design files
    only); thumbnails are cached by path, size and change time. Their menu: no
    Download, View on GitHub/GitLab greyed out (`aria-disabled`) until linked,
    **Link to remote…** (no forge picker, the user's choice: `parseRepoInput`,
    forge/index.js, takes the forge from the address, a shorthand goes to the
    forge signed in to, "group/sub/project" to GitLab; shown under the box as
    it's typed; Remote project… works the same) = `git_link_remote` (git.rs:
    `git init` on main if still needed, then remote origin, or `github`/`gitlab`
    when origin points elsewhere; the repository must exist via the API),
    **Remove from projects**. A clone of a repository
    in the gallery is linked to that card (`localCopies`) instead of added, and
    a local card whose folder is such a linked copy isn't shown; a local
    folder linked to GitHub first, whose repository joins the gallery later
    (Remote project…, Reload, app access), is turned into that card's copy
    the same way (`adoptLinkedFolders`, after each scan) (the user's
    design: "+" button, no Download, greyed View on GitHub, Link = add remote).
  - Every view gathers all forges: those signed in, plus remote projects
    (keys grouped by forge); every forge card gets a `.forge-tag` with its
    forge's name (GitHub too, the user's choice), and so does a local card
    linked to a forge. A forge that fails leaves a note, the others still show
    (projects.js `listRepos` errors, inbox.js `gather`).
  - **Pull requests**: the GitHub search API (GitLab: `/merge_requests` with
    `reviewer_username` / `scope=created_by_me`, per project for remote
    projects), with a KiCad-files-changed badge
    per PR (from `/pulls/N/files`) and buttons to the visual diff, the viewer
    at the PR head, and the forge's page. Only PRs in repositories with KiCad
    projects (the user's choice), by `repoHasProjects` (projects.js): the
    gallery's index if it has the repository, else `/repos/x` plus a tree scan,
    cached in localStorage `kivi.kicadRepos` by `pushed_at` and default branch;
    a failed check shows the PR. Hidden PRs aren't mentioned (the user's choice).
- `src/desktop/tauri.js`: `TauriSource` (a project folder read through Rust;
  the only local source), `onDrop` (Tauri takes file drops itself and reports
  paths as `tauri://drag-drop`; the page's HTML drop events get no files), link routing (http(s) links open in the system browser, `target=_blank` app
  links navigate in place), the folder chooser (`pick_folder`), the forge chooser
  (`chooseForge`) and sign-in dialog (`signInTo`), token refresh.
- `src/desktop/account.js`: the header shared by all three pages. `initHeader()`
  adds the home icons (the home page has its own switch) and the account menu
  (`<details class="menu">`, closed on outside click or Escape): sign in,
  profile, repository access, Settings, sign out (see Signing in). It owns the only Settings
  dialog (dark schematic `schDark`, `modelSources`, `loadModels`) and fires
  `kivi:settings` on save (the schematic tab applies dark mode live). Shared
  app code asks for a sign-in with `window.dispatchEvent(new CustomEvent("kivi:signin", {detail: {forge}}))`
  (the review panel's "Sign in to GitHub/GitLab" links), so it needs no Tauri import.
  Signing in or out reloads the viewer/diff page and refreshes the home page.
- `src/desktop/desktop.js`: loaded after `main.js` / `diff.js`. Mounts the
  header, adds drag and drop, live reload on
  `folder-changed` (keeps tab, sheet and selection) and
  `index.html#folder=<path>[&project=…][&commit=<sha>]`.
- Folder chooser (`pickFolder`, tauri.js → `pick_folder` in
  `src-tauri/src/picker.rs`): on Linux GTK's `FileChooserNative` with
  `GTK_USE_PORTAL=1` (set at start-up, removed for children by
  `clean_child_env`), so the desktop's own dialog shows (KDE: Dolphin's);
  the dialog plugin's rfd is GTK3-only. Elsewhere / on failure: the plugin.
- Gallery zoom: Ctrl + wheel in Projects scales the card grid (CSS `zoom`,
  `src/desktop/card-zoom.js`, localStorage `kivi.cardZoom`), Ctrl+0 resets.
- `src-tauri/src/lib.rs` commands:
  - `open_folder` (lists the folder and starts a 500 ms debounced watcher that
    emits `folder-changed` for KiCad and model files)
  - `list_folder`
  - `read_file` (raw bytes, restricted to the open folder)
  - `startup_folder` (CLI argument, handled once per session by the inbox)
  - `forge_build_config` (compile-time client IDs per forge id)
  - `oauth_post(url, form)` (device-flow steps; only the URLs in `OAUTH_URLS`;
    github.com/login/* has no CORS, hence Rust; reqwest with rustls)

## Signing in (per forge; GitHub = a GitHub App, not an OAuth App)

- One device flow for every forge (`signInTo(f)`, `ensureFreshToken(f)`,
  `ensureFreshTokens()` in tauri.js); what differs is the adapter's `auth`
  (`ForgeAuth` in forge/index.js: endpoints, scope, error codes, how to
  register an app). Its two URLs must be in lib.rs `OAUTH_URLS`.
- Accounts: settings `accounts[forgeId] = {token, auth: {clientId, token,
  refreshToken, expires, refreshExpires}}`; read with `tokenFor(f)` (ui.js).
  Settings of earlier versions (`token` + `githubAuth`) are migrated when read
  (`migrate`, ui.js). An account whose `auth.token` isn't its token (pasted by
  earlier versions) is removed when a page loads. Tokens are refreshed by
  `ensureFreshToken(f)` (timer, page load, window focus).
- **Several saved accounts, one active at a time** (the user's design, built
  on the maintainer's "one forge at a time" rule, which becomes "one *active*
  account": no view merges identities). `accounts[forgeId]` is still the ACTIVE
  account (so `tokenFor`, `signedInForge`, refresh and every caller are
  unchanged); the others are `savedAccounts[forgeId][login]`. An account is
  `{login, app: {clientId, slug, source}, token, auth}`; `app` is the sign-in
  app that issued the token and is what refresh, Repository access and the
  not-found messages use (`activeApp(f)`), while Settings → Sign-in app
  (`customApps`) only decides the app for NEW sign-ins (so there is no
  sign-out on an app change). Pure logic in `src/desktop/accounts-logic.js`
  (`addAccount` parks the previous active account, or replaces a saved one with
  the same login case-insensitively; `activate`, `removeAccount` = next most
  recent saved becomes active, `removeActive`); tauri.js `signInTo` fetches the
  login after the device flow (`f.user`), `switchAccount`, `removeSavedAccount`;
  an account whose login can't be read is dropped, not saved, when another
  signs in; legacy accounts get `login`/`app` filled in by account.js
  `rememberAccount` once the profile loads. Credential-store items (one per account): `<forge>`
  for the active account, `<forge>:<login>` for saved ones, the latter read only
  when the user switches to it (`switchAccount` → `loadAccountSecret`; a switch
  moves the items: the saved one becomes `<forge>`, the previous active is parked
  as `<forge>:<login>`) (rust names
  validated; `secrets-logic.js` `entries`/`setEntry` treat both). Account menu:
  active account first, `Switch to <login> (<forge>)` items, `Add account…`
  (the dialog reminds that the forge approves the account signed in in the
  browser), `Sign out of <login>`. Data between accounts: the gallery, PR and
  issue lists come from the active account's API answers; the caches
  (`kivi.projectIndex`, `kivi.kicadRepos`, `kivi-thumbs`, sessionStorage
  facts) are only consulted for repositories those answers list, so a private
  repository of one account never shows for another (checked in projects.js
  `listRepos`); `watchRepos`/`hiddenRepos`/`localCopies` stay global.
  `kivi:signin` with `detail.forge` (an id) skips the chooser. Tested:
  `tests/accounts.js` and the browser pane with the Tauri mock; never with
  two real accounts.
- Forge logos are **never shipped** (the user's choice; GitLab's artwork is CC
  BY-NC-SA, not GPL-compatible): `forge.web.logo` is loaded at run time
  (GitHub's white mark from github.githubassets.com, GitLab's
  `logo-square.svg` from its gitlab-artwork repository, in its own colours,
  never recoloured); its host must be in the CSP `img-src` (tests/review.js
  checks); a logo that fails leaves the name only. The chooser carries the
  trademark line ("GITLAB is a trademark of GitLab Inc." is required by
  GitLab's trademark guidelines).
- GitHub build-time env: `KIVI_GITHUB_CLIENT_ID=Iv23li…` and
  `KIVI_GITHUB_APP_SLUG=<url-name>`. Otherwise the dialog asks and stores
  `githubAppClientId` / `githubAppSlug` in settings (a new key on purpose: an
  old OAuth App `oauthClientId` is ignored, so the user is asked again).
- **Your own sign-in app** (the user's choice; the official GitHub App is
  private, so nobody else could install it, and making it public would let its
  owner mint tokens for every installation): settings `customApps` =
  `{forgeId: {clientId, slug?}}` (Settings → Sign-in app, account.js). The
  choice lives in `signInApp(f)` (tauri.js, decisions in the pure
  `src/desktop/signin-app.js`): custom → built-in → the one entered in the
  dialog (`githubAppClientId` etc., never migrated into `customApps`); the
  slug always comes from the same source as the client ID. A token belongs to
  its app, so each saved account remembers its own (`account.app`, see Several
  saved accounts) and changing the setting signs nobody out. A custom app
  that GitHub doesn't know is never deleted (unlike an entered one).
  `forge.appIsPublic(slug)` (no token; cached in sessionStorage only when
  GitHub answered) drives the sign-in dialog's `private` step: built-in app,
  not installed anywhere and private → explain and offer Settings (event
  `kivi:open-settings` with `{section: "signin-app"}`, handled in account.js)
  instead of the dead install page. `notFoundHtml`/`showNotFound` (tauri.js,
  cases in `notFoundCase`) word the 404 of Remote project… and Link to
  remote…, including "Copy install link for the owner" for repositories
  someone else owns. User guide: `docs/README.md` → Your own sign-in app.
  Roadmap (managed config, GHES, SAML, several accounts) is not implemented.
- **Tokens in the OS credential store** (`src-tauri/src/secrets.rs`, `keyring`
  3: Keychain / Credential Manager / Secret Service). One item per account on
  every OS: service = the app's bundle identifier (`app.kivi.desktop`, read from the config at start-up by `secrets::init_service`, so a test build with another identifier has its own items), name `<forge>` (later
  `<forge>:<login>`, validated), value the JSON the page builds,
  `{token, refreshToken, same}`. `same` means auth.token is the token itself, so
  the token isn't stored twice and the "pasted token" check still works; items
  with `authToken`, written by an earlier build, are still read. A write only
  touches its own item (the user's decision: a shared item would let two KiVi
  processes, such as an installed app and a test build or `open -n`, overwrite
  each other's accounts, and one corrupt item would lose them all). Windows
  Credential Manager keeps 2560 bytes per item and the keyring crate stores
  UTF-16, so a value over 1280 UTF-16 units is refused (`fits`; real-size tokens
  use about 150, tested in cargo and in `tests/secrets.js`). A refused write
  leaves the token in settings, and Settings says so (`vault.problem`).
  The process caches each item behind the `VAULT` mutex, shared by all windows:
  an item is read at most once per run, `secret_set` / `secret_delete` update the
  cache (only after the store took the write), and a missing item is cached as
  missing. Reads are lazy: at start `secret_status` reads an item that is never
  written (`__probe`) and `secret_get_many` reads the accounts in
  `settings.accounts`, the active one; a saved account's secret is read by
  `loadAccountSecret(name)` (ui.js → `vault.load`) when the user switches to it
  or refreshes it. So after an update macOS asks once at start and once per other
  account on its first switch ("Always Allow").
  The first store read of a run can wait for the user (the macOS prompt may be
  behind other windows). `openVault` (secrets.js) shows "Waiting for the macOS
  Keychain…" after 3 s, gives up after 60 s and carries on signed out with a
  note, and never issues a second read while the first is pending (the Rust
  lock is held). When the late answer arrives the page reloads and finds it
  cached; `window.__kiviKeychainLimits` overrides the limits for tests.
  Commands: `secret_status`, `secret_get_many`, `secret_set`, `secret_delete`;
  event `secrets-changed` with the account name only; errors never carry a
  value; the `Store` trait lets `cargo test` use an in-memory store that counts
  reads. JS: `src/app/ui.js` ends with a top-level `await` that opens the store
  (`src/desktop/secrets.js`, desktop only) before any page code runs, so
  `settings()` returns accounts with tokens joined in and `saveSettings()`
  strips them again once stored (`tokenFor` and all callers unchanged; pure
  `secrets-logic.js`). Settings keep `inKeychain: true` plus the non-secret
  fields. Tokens still in settings (earlier releases kept them there) are
  migrated and removed from settings only after they are stored. With no store
  (the probe fails, or a plain browser) tokens stay in settings, and an active
  `inKeychain` account missing from the store is signed out. macOS: the app is
  ad-hoc signed, and Apple's support pages ("If a Mac app you've already trusted
  asks for keychain access") say a changed or updated app is asked again; a
  Developer ID signature would remove that (not available yet). Linux needs a
  running Secret Service; the AppImage must not crash without one (the probe
  fails and the fallback applies).
- **Sign-in is the only way to give access** (the user's choice, for GitLab
  too): there's no token field.
- Status: the dialog flow was tested headless with a mocked `window.__TAURI__`
  (migration, refresh, sign-out, device flow). A real GitHub sign-in was
  checked by hand on macOS before the accounts change.

## Visual diff engines (`src/diff/`)

- `sch-diff.js`: symbols/sheets by UUID, wires/labels by geometry, plus
  `net-diff.js`: nets matched by name (same name on a sheet = one net), then
  by shared pins; pins keyed by symbol UUID + pin number (renumbering isn't a
  change) and pins of added/removed symbols left out. Per sheet only: a net
  joined through a global label on another sheet isn't followed.
  `diffSchematic` returns `connA`/`connB`, reused by diff.js for anchors.
  Each sheet's copy of a library symbol (`lib_symbols`) is compared per
  matched symbol with the same `libId` (`libSymbolDiffs`: pins keyed by
  number, swapped pins named, body graphics per unit) and reported once as a
  "library symbol" change listing its parts (`boxesBefore`/`boxesAfter`).
- `pcb-diff.js`: zones by UUID, else net+layers+outline; settings from
  `zoneSettings` (pcb/model.js); teardrop zones (`attr teardrop`) collapsed
  into one "Teardrops" line; Board setup adds stackup, finish and the
  mask/paste fields of `(setup)`.
  Inside a footprint (`footprintDiffs`), compared in its own frame so moving
  or rotating the part adds nothing: pads by number (`byOccurrence`, shared
  with sch-diff.js; size, shape, drill, layers, mask/paste/clearance overrides
  from `padSettings` in pcb/model.js; pads with the same change on one line),
  footprint-level overrides, 3D models, graphics per layer (`localFrame`), and
  texts. A flipped footprint only says "moved to bottom".
- `bom-diff.js`: `diffBom(partsA, partsB, {excludedA, excludedB})` on the parts
  from `src/bom/model.js` (`projectParts` = the BOM tab's parts, `allParts` also
  the excluded ones; extraction lives there, DOM-free, shared by the BOM tab, the
  BOM diff and the fabrication package). Lines are keyed by MPN, else value +
  footprint (renumbered references stay the same part: "references renumbered";
  a part that gains or loses an MPN pairs by value + footprint). The diff page adds
  one synthetic **BOM** file per project (`fl.bom = {pro, name}`, `res.kind ===
  "bom"`, shown in `#rules-view`/`rules-mode`) after the first view is up
  (`addBomEntries`: reads every sheet on both sides, drops the entry when the BOM
  is unchanged). Tests that need no gjs import `tests/compat.js` (gjs file
  helpers on Node's fs when run with `node`).
- **Sourcing** (BOM lifecycle/stock/prices; the user's design: on demand, keys in
  the OS store): Rust `sourcing.rs` (`sourcing_lookup(provider, mpns, currency)`,
  `sourcing_key_status`; providers `lcsc` = jlcsearch, `mouser` = Search API
  partnumber, `digikey` = Product Information v4 keyword + OAuth client
  credentials; each provider's host is fixed in `HOSTS`, redirects off, errors are
  fixed phrases (never a URL or body: Mouser's key is in its URL), "rejected: …"
  for a refused key, DigiKey token cached in memory) reads keys with
  `secrets::secret_get_internal` only: `sourcing:mouser` (the key) and
  `sourcing:digikey` (`{clientId, clientSecret}`) are valid `secret_set` /
  `secret_delete` names but `secret_get_many` refuses them. JS: `src/sourcing/`
  (`normalize.js` pure: prices at quantity × boards, `combine` = DigiKey > Mouser >
  LCSC numbers and the worst lifecycle, `costDelta` per currency, warnings;
  `lookup.js` cached lookup with injected invoke/cache, successes only, 24 h, key
  `provider:mpn` and `digikey/<currency>:mpn`; `cache.js` IndexedDB
  `kivi-sourcing`; `view.js` HTML strings), `src/desktop/sourcing.js` (`sourcingApi`
  handed to `bom.attachSourcing` / `kiviDiff.sourcing` by desktop.js; Settings →
  Sourcing: `settings.sourcing {qty, currency, lcsc}`, `sourcingRejected`). Rust tests
  use hand-written fixtures; `cargo test -- --ignored live_sourcing` is the one
  live check (env keys, never run in CI, never against more than 3 numbers).
- `rules-diff.js`: `.kicad_pro` (rules, rule_severities, size presets,
  netclasses: a missing field inherits from Default in KiCad 9+, netclass
  patterns and assignments) and `.kicad_dru` (`#` comments, several top-level
  rules). Everything else in a `.kicad_pro` is ignored. `RULE_FILES`
  (project.js) files are fetched by the diff page, shown as a table
  (`#rules-view`, `.rules-mode`) and dropped when unchanged
  (`dropUnchangedRules`). The inbox badge counts the same files
  (`src/desktop/pr-files.js`, on `forge.pullFiles` ChangedFiles): a modified `.kicad_pro` is read at the PR head
  and its base rebuilt from the PR's `patch` (`textBeforePatch`, sources.js),
  so no extra API request for the base; unverifiable files count.
- Changes may carry `boxesBefore`/`boxesAfter` (per-side marks) and `rows`
  (rules table).

## GitHub integration notes

- Don't cache failures as empty results (the "no KiCad files" sessionStorage
  cache, the project index, thumbnails).
- Review comment markers: `<!-- kivi:{json} -->` after a `<sub>📍 KiVi · …</sub>`
  footer; `src/review.js` encodes and decodes both (`tests/review.js`).
- New comments carry no link in their footer (just "📍 KiVi · <what>");
  `encodeBody` still accepts one.

## Review checklists

- Review findings (2026-12-02): the checklist is the **oldest** comment with the marker on both forges (a later copy is somebody pasting one); the creator can tick at once (`canEdit: true` after create); every read goes through `clSeq` and a failed read keeps what is shown (`undefined` = failed, `null` = none); a tick or create drops the inbox's cached badge (`forgetBadge`); the picker remembers its choice; bodies keep CRLF; `- [ ]x` without a space isn't an item; templates come from the head commit (a contributor can influence what is posted under the reviewer's name: documented, not changed).

- `src/checklist.js` (no DOM): the format, the built-in templates (`BUILT_IN`,
  own wording, 10–12 items each), `parseTemplate` for `.kivi/checklists/*.md`
  (`# Title`, `## Section`, list items), `encodeChecklist`/`decodeChecklist`,
  `setItem` (tick by item text, nearest to the line the panel last read).
  The comment is a plain conversation comment (GitHub issue comment on the
  PR, GitLab MR note) ending in `<!-- kivi:{"checklist":"<id>","v":1} -->`;
  `decodeBody` (review.js) ignores it as a pin because it has no x/y.
- Forge side (`ReviewThreads`): `loadChecklist`, `createChecklist`,
  `updateChecklist(id, edit)` (reads the comment again, `edit(body)` returns the
  new text or null when the item is gone, then writes; nothing is written if
  unchanged), and per forge `checklistTemplates(owner, repo, ref, token)` and
  `checklistProgress(owner, repo, n, token)`. Findings stop at 3 pages of 100
  comments. GitLab signed out reads no notes (progress: null).
- UI: `ReviewStore.checklist/templates` (loaded with the threads in PR mode; a
  failure only leaves `checklistError`), `src/app/checklist-ui.js`
  (`ChecklistView` in the review panel's `.cl-slot`, progress in `.cl-progress`),
  inbox rows (`checkChecklist`, sessionStorage `kivi.checklist:…` by `updatedAt`,
  only for PRs with comments). Tests: `tests/checklist.js` with mocked APIs.

## Change requests (GitHub issues)

- The user's design: issues pinned like review comments, outside PRs, listed
  in a home view; only issues labelled `kivi` (`ISSUE_LABEL`, the user's
  choice over listing every issue).
- `GitHubIssues` extends `GitHubReviews` (forge/github.js; same request and
  error code) and turns issues into the same thread shape (`issueThread`,
  review.js; `ISSUE_LABEL` is there too): `rootId` = issue
  number (so `thread=12` is issue #12), resolved = closed, the body is the
  first comment (never deletable). The marker carries `file` (repository path)
  and `commit`. Signed in: one GraphQL query (issues + comments); signed out:
  REST, comments fetched when a thread opens (`repliesPending`,
  `store.loadReplies`). `create` first POSTs the label (422 = exists) and
  reports `labelled: false` when GitHub dropped it (no write access).
- `ReviewStore.openIssues({owner, repo, prefix, commit})` (review-ui.js):
  `kind` "pr" | "issues" switches the panel's wording (`WORDS`) and the
  composer (title input, "Open issue"). `prefix` maps repository paths to the
  open folder's (a local copy below the repository's root); re-opening the
  same repository only updates `commit`, so live reload costs no requests.
- In PR mode the store holds both (`api` = review comments, `issueApi` =
  issues; `apiFor(t)`, `wordsFor(t)`), keys keep them apart (`t.key`: comment
  id, or "i12"), only review threads are numbered 1…n, issue pins are green
  (`.cm-pin.issue`), `openCounts` skips issues. `closingIssues()` (forge/github.js:
  GraphQL `closingIssuesReferences` signed in, else `closingNumbers` of the
  description) marks the ones the PR closes; **Close with this PR**
  (`addClosingIssue`) appends "Fixes #N" to the description, re-read first. An
  issue load failure only leaves a note (`issueError`), comments still load.
  GitHub refuses review comments on files the PR doesn't change (422 "path
  could not be resolved"), so new pins there are issues (the user's choice):
  `store.changed` (`changedFiles()`, `/pulls/N/files`, signed in only, unknown
  = review comment) and `kindFor(path)` / `wordsAt(path)` pick the button,
  composer and `post()` target per file (the viewer at a PR's head; the visual
  diff lists only changed files).
- main.js `showIssues()`: GitHub sources outside PR mode; local folders once
  git.js `mountGitMenu` calls `kivi.setLocalIssues` with `git_info`'s owner
  (`folderPrefix`, tauri.js). `file=` without `project=` picks the project
  holding that file (`projectOfFile`).
- Home view Issues: search API, "Assigned to you", "Opened by you" (signed
  in) and "In your projects" (`galleryRepos()` from the project index plus
  remote projects, chunked into queries under GitHub's 256-character limit).
  Rows link to the local copy when linked (`localCopy`), else `gh=`.
- Tested: `tests/review.js` (mocked API) and headless with a fetch mock;
  never against GitHub. The GitHub App needs *Issues: Read and write*; ask the
  user whether it was added before assuming writes work.

## Part and net history

- `src/diff/history.js` (pure): `historyPage(commits, from, subject, {read, diff}, {maxPairs, exhausted})`
  walks the commits that changed one file (newest first, so consecutive entries are
  consecutive versions), compares each with the next older one and keeps those where
  `relevantChanges` finds the subject: schematic parts = `symbol` (and `library symbol`
  `refs`), board parts = `footprint`, schematic nets = `net`, board nets = `routing`,
  `zone`, `teardrops` by name (vias carry no net in a diff line). The oldest known
  version needs `exhausted` (else `needMore`: load the next listing page).
- `src/app/history-section.js` `mountHistory(el, app, subject, file)` is appended by the
  four inspectors (sch part/net, pcb part/net); `app.history` is the provider:
  forge (main.js `makeHistory`: `forge.fileCommits` = `/commits?path=`, one request
  per 30, `source.readText` at the commit, a 404 = file absent) or local
  (git.js `localHistory`, given to main.js by `setLocalHistory`: `git_log` with `file`,
  `git_read`). Nothing is requested until "Show history"; 10 versions per step; texts
  and diffs cached in memory by blob (local) or commit SHA (forge), failures never.
  `git_log`'s `file` filter keeps commits whose blob differs from every parent and returns
  `blob`; revwalk order is topological then time (stable for same-second commits).
  Renames are followed in local copies (`renamed_from`: git2 similarity ≥ 50 % between a commit
  and its first parent where the file is new at its name, like `git log --follow`): every
  commit carries `path` / `parent_path` (JS: `file` / `parentFile`, relative to the open
  folder), the history reads the older versions under the older name. Forge sources
  (`/commits?path=`) don't follow renames. Each commit also carries `parent_blob`, so the version
  to compare with is read once (the neighbouring entry holds the same blob), and repository
  paths (`repoFile`, `parentRepoFile`) so a rename from outside the open folder still reads;
  a rename only counts between files of the same extension. Known and left: net history
  doesn't show a file's whole-file creation/deletion (parts and PCB nets do), a renamed net's
  older history is under its old name, GitHub's list isn't first-parent (GitLab's is),
  `Sort::TOPOLOGICAL` walks all history before the first commit of a page. Matching parts by UUID across a re-annotation
  is not done (the history of a part ends where its reference changed).

## Local copies and git

- `src-tauri/src/git.rs` (git2 with "vendored-libgit2", no "https"/"ssh"
  features) and `git_http.rs`: libgit2's HTTPS transport replaced by reqwest
  (rustls, blocking client), so no OpenSSL (libssl-dev isn't installed here and
  needs sudo). The token rides in the URL's user part
  (`https://x-access-token:TOKEN@github.com/…`, `https://oauth2:TOKEN@gitlab.com/…`),
  which git_http.rs moves into a basic Authorization header; clones keep the
  plain URL, errors are scrubbed of it. Commands take `host, owner, repo`
  (`ForgeRepo::new` refuses hosts not in `FORGE_HOSTS`, so tokens go nowhere
  else); a forge is always reached at `https://<host>/<owner>/<repo>.git`,
  whatever the clone's remote says (`forge_repo` parses HTTPS, ssh:// and
  scp-like remotes, GitLab subgroups included). `git_info` returns `host`;
  JS turns it into a forge with `remoteOf` (git.js `gitInfo`). Messages name
  the forge (`forge_label`; "the remote" for a local path). Commands: `git_info`, `git_status`, `git_clone`
  (emits `git-progress`), `git_create_branch`, `git_local_changes` (merge base
  with origin/HEAD, main or master ↔ working files incl. untracked, renames),
  `git_read` / `git_list` (rev "" = working files), `git_fetch` (prunes branches deleted on GitHub, like `--prune`; pull fetches the same way), `git_commit`,
  `git_push`, `git_pull` (fetch, then fast-forward with a safe checkout; both
  sides with commits on disjoint files → merge commit; any file changed on
  both → outcome "diverged", nothing touched), `git_move_commits` (after a
  diverged pull: new branch at HEAD, checked out, old branch set to GitHub's),
  `git_remote_state`, `git_branches`, `git_switch_branch`,
  `git_link_remote`, `git_init`, `git_log`; all run
  on a blocking thread.
- Branch menu `#branch-menu` (`src/app/branch-menu.js`, shared, the user's
  design): the same button and branch list for GitHub projects (main.js
  `mountForgeBranches`: `forge.branches`, switching rewrites the URL's `gh=`
  ref so `restoreFromHash` reopens the project, same tab) and local copies
  (git.js `mountGitMenu`: `git_branches` after a best-effort fetch,
  `git_switch_branch` = safe checkout like `git switch`, plus New branch…,
  Commit…, Push… and Pull… on top (separate items and dialogs, the user's request;
  Pull… runs at once and shows the outcome, a refused push offers it;
  greyed out via `aria-disabled` with the reason as title/toast when there's
  nothing to do); a folder without a GitHub remote gets no Push (no sign-in
  needed; the user's request), and before its first
  commit `git_info.branch` is the unborn branch and a new branch replaces it). `data-kind` tells which side owns it: main.js
  removes only a "forge" one, desktop.js mounts the "local" one after a folder
  opens and on live reload/focus. The left of the bar shows the repository
  (GitHub) or folder (local), no longer the ref.
- History menu `#history-menu` (`src/app/history-menu.js`, shared, next to
  the branch menu; `data-kind` like it): the branch's commits, 50 per
  **Show more**. GitHub (main.js `mountForgeHistory`, `forge.commits`, hidden in PR mode):
  `/commits?sha=<ref>` (one API request per page per page load); picking one
  sets `commit=<SHA>` in the URL, which `openGitHub` turns into the source's
  `sha`/`commit` while `ref` (and the branch menu) keep the branch. Local
  (git.js `mountGitMenu(folder, history)`, state in desktop.js `viewing`):
  `git_log`, and `GitRevSource` (tauri.js: `git_list`/`git_read` at that
  commit, paths made relative to the open folder, which may sit below the
  repository's root). While a `GitRevSource` is open, live reload is skipped
  and Open in KiCad opens a copy (below); switching branch returns to the working files.
- Visual diff button `#visual-diff` (index.html, set by `setDiffButton` in
  `src/app/diff-button.js` from main.js `setForgeDiff` or git.js
  `mountGitMenu`; it replaced the branch menu's "Visual diff of changes", the
  user's request). The side pickers, in the Before/After pane labels and the
  Overlay one (`.pick-slot`, the user's design; the bar shows only the
  project's name, `projectName`: the `.kicad_pro` next to the shown file,
  else the repository or folder) (`src/app/ref-picker.js`, diff.js
  `mountPickers`; none for a PR) list
  branches and the commits of a branch chosen in the menu, for GitHub through
  the API and for a local copy through `localGitApi` (so diff.js stays
  Tauri-free), and reload with `base=` / `head=`. Local: `git_local_changes`
  takes a base branch (from the merge base) or revision (that commit itself,
  `base_tip`) and an optional head (`rev_tip`: local branch, GitHub's, then any
  revision; none = working files); `git_log` takes `rev`. GitHub
  (`forge.compare`, `compare` in forge/github.js): no base = default branch, base = head → that commit
  vs its parent, a full-SHA base that isn't the merge base → `treeDiff` (two
  recursive trees; refuses truncated ones).
- `src/desktop/git.js`: card menu actions (projects.js), the local branch
  menu, the dialogs,
  and `localGitApi()` which desktop.js hands to `kiviDiff.attachLocalGit()` for
  `diff.html#local=<folder>` (diff.js stays free of Tauri).
- Links: settings `localCopies` {repository key, lower case → folder}. Linking
  accepts only existing clones of that repository (the user's choice). A linked
  card always opens the local copy (`index.html#folder=…&project=…&tab=…`, the
  user's choice; no separate "Open local copy" item).
- Gallery sync icon (left of a card's ⋯, the user's design): grey = no local
  copy, green = no uncommitted changes and the branch tip equals GitHub's,
  yellow = anything else. `git_remote_state` asks GitHub for its branch tips
  (ls-remote, no download; falls back to the remote-tracking ref offline);
  `syncState()` in git.js checks once per repository, again after Refresh,
  link/unlink and window focus.
- The user chose: built-in git, KiVi makes the commits, link existing clones
  only, diff against the merge base with main.
- Tested: `cargo test` (local bare repositories: branch, edit, diff, commit,
  push, rejected push) and `cargo test -- --ignored clone_over_https
  clone_gitlab_over_https` (needs the network; clones octocat/Hello-World and
  gitlab-examples/maven/simple-maven-example, a subgroup, through git_http.rs). Pushing over HTTPS
  needs a token with *Contents: Read and write* and has only been tested against
  local repositories and mocks. The UI was checked headless with mocked commands.

## ERC/DRC checks

- KiCad 9/10 reports mark an excluded item with `excluded: true` (severity kept), ERC positions
  of KiCad 10 are mm/100 (scaled ×100 for `kicad_version` 10.x only; unverified for others), items
  carry their `uuid` (look-alikes pair by it), `ignored_checks` types count as silenced when a
  violation of one vanishes. `Scratch::with_files` refuses a project whose design files point out
  of the folder (`external_reference`: absolute, `..`, `${HOME}`… in Sheetfile, `(uri`, `(model`),
  since kicad-cli would follow them on this computer; `${KIPRJMOD}` and `${KICAD*}` are fine.
  `kicad_linked` + `migrateKicadLink` (tauri.js, called by `initHeader`) hand a KiCad linked
  by an earlier version to the app once. `kicad_inspect` still runs `kicad-cli version` on a
  path the page gives (with the environment allowlist): the page can still *choose* what to
  link; what the link file protects against is a program swapped in the page's settings later.
- Report cache key (cache.js): KiCad's version plus `kicad_context` (name, size and change
  time of the global `sym-lib-table`, `fp-lib-table` and `kicad_common.json`), so changing
  the global tables drops stale reports; the library files' own contents aren't covered.
- `kicad.rs` `kicad_check(files, kind, target)`: the program is **not** taken from the page:
  `kicad_link` (Settings → Save, via `linkKicad` in tauri.js) writes it to
  `linked-kicad.json` in the app's config folder and `kicad_check`, `kicad_open` (and the
  fab commands) read it from there (`linked_program`, re-checked with `find_program`; an
  unlinked or pre-existing link says to press Save once). The page hands over the
  project's design files as text (`{path, text}`, `.kicad_pro/sch/pcb/dru/wks`,
  `sym-lib-table`, `fp-lib-table` only; `safe_rel` rejects absolute, `..`, `.`,
  empty, backslash and drive paths), `Scratch` writes them to a fresh temp folder
  (deleted on drop, also on errors) and `run_cli` runs `kicad-cli sch erc` or
  `pcb drc --schematic-parity` (`--format json --severity-all`) with
  `outside_appimage`, a 120 s timeout (killed), output to a log file and
  token-looking environment variables removed. It returns the report's JSON text.
  `kicad_export` (fab package) reuses `Scratch`/`run_cli`.
- `src/checks/model.js` (DOM-free): `parseReport(json, "erc"|"drc")` → violations
  (`items` with `ref`/`net` read from kicad-cli's item descriptions), `diffChecks`
  (new / fixed / unchanged: equal type + sheet + item descriptions first, then the
  same type at the same place within 0.5 mm), `decodeChecksComment` for the CI
  comment's marker. `tools/kivi_checks.py` repeats the matching; keep both in step
  (`tests/test_kivi_checks.py` and `tests/checks.js` share `tests/fixtures/checks/`,
  real kicad-cli 10.0.1 reports of the pic_programmer demo).
- The diff page (`attachChecks`, `src/desktop/checks.js`; diff.js stays Tauri-free)
  adds a "<project> — checks" entry per project with changed design files
  (`fl.checks`, `res.kind === "checks"`, shown in `#rules-view`): Run ERC/DRC reads the
  project's files on both sides, runs the checks (reports cached in IndexedDB
  `kivi-checks` by KiCad version, check and a SHA-256 of the files; never
  failures), lists new/fixed violations and pins the new ones on the After view
  (`.chk-pin`, magenta, in `toolLayer`). ERC sheets map to files through
  `loadProject().pages[].sheetPath`; a violation on a file that didn't change
  can't be shown there. Greyed with the reason when KiCad isn't linked.
- CI template for hardware repositories: `docs/actions/kivi-checks.yml` (not run by
  KiVi's CI).
- Real kicad-cli test: `KIVI_TEST_KICAD=/Applications/KiCad cargo test --lib -- --ignored real_kicad_checks`.

## Fabrication package and fab diff

- `kicad.rs` `kicad_export(files, pcb, sch, bom_csv, step)`: same
  temp-folder rules as `kicad_check` (`Scratch`, `safe_rel`, `run_cli`), runs
  gerbers (`--board-plot-params`; if that fails or plots nothing, a standard set:
  F.Cu + the `In*.Cu` the board names + B.Cu, paste, silk, mask, Edge.Cuts), Excellon
  drill + PDF map, a CSV position file (mm, both sides), the schematic as PDF (a
  failure is a warning), optionally a STEP model (Shift-click on the button; 600 s),
  adds the BOM CSV the page made with `src/bom/model.js` (so it equals the BOM tab) and
  writes one stored zip (`write_zip`, no crate; no zip64). Where it goes is asked from
  Rust with the system's save dialog inside `kicad_export` (the page passes only a default
  name, so it can't choose a path; no `dialog:allow-save` capability); the target must be an
  absolute `.zip` in an existing folder and, if it exists, a regular file; the zip is written
  to a uniquely named `.part` (created exclusively) and renamed. A project file under `out/`
  is refused (it would mix into the package). The package layout: `gerbers/`,
  `drill/`, `assembly/positions.csv` + `bom.csv`, `documentation/schematic.pdf`, `3d/`.
- `kicad_fab_outputs(files, pcb)` (both use the linked program, as `kicad_check`) gives the diff the same outputs, each with `hash` (CRC-32 of the file without its date and version lines, so a Gerber layer whose artwork changed reads "modified") (no map, no
  PDF): path, size and, for `.drl`/`.csv`, the text.
- `fab_core` returns notes (also in `ExportSummary.warnings`): stored plot settings without
  Edge.Cuts get it added (the same in kivi-release.yml), no solder mask is reported; a STEP run
  whose log says "Could not add 3D model" (project-local models aren't sent) warns; the
  content hash also ignores net/component attribute lines (`TO.N/C/P`), so renamed nets aren't
  "changed artwork"; Gerber layers are every file under `gerbers/` except `.gbrjob` (`.g1…` too);
  a drill file's hash is compared when its per-tool counts are equal.
- `src/fab/diff.js` (DOM-free): `parseDrill` (hits per size and plating, slots count one),
  `parsePositions`, `summariseOutputs`, `diffFab` (layers by name without the board's
  name, drill tools, components moved > 0.01 mm or rotated, side changes, outline size
  from `boardOutline` of the parsed board; the Gerber `Edge.Cuts` isn't read because a
  board's stored plot settings may not include it). `src/fab/package.js`: `packageName`
  (`KiVi_<project>_<ref-or-7-char-sha|working>.zip`), `collectProjectFiles`.
  Fixtures in `tests/fixtures/fab/` are real kicad-cli 10.0.1 outputs of pic_programmer
  and a copy with C1 moved/rotated and three drills changed.
- UI: `#export-fab` in the viewer's project bar (desktop.js, `src/desktop/fab.js`,
  greyed without KiCad or a board); the diff page's "<project> — fab outputs" entry
  (`fl.fab`, only when the board changed; `attachChecks`' API gained `fabOutputs`).
- CI template for hardware repositories: `docs/actions/kivi-release.yml` (not run here).
- Real kicad-cli test: `KIVI_TEST_KICAD=/Applications/KiCad cargo test --lib -- --ignored real_kicad_export`.

## Linking KiCad

`src-tauri/src/kicad.rs`: `kicad_inspect` (program or installation folder →
`{program, version, vars}`; version from `kicad-cli version`, so KiCad 7+; vars =
the installation's `KICADn_3DMODEL_DIR`, the user's `KICADn_3RD_PARTY`, then
`environment.vars` from `kicad_common.json`, then the process environment; only
existing absolute folders), `kicad_link` (inspects and remembers the program on the
Rust side; an empty path unlinks) and `kicad_open` (the linked program + `.kicad_pro` only; macOS
through `open -a`). Settings key `kicad` (account.js, re-inspected each time
Settings opens). Children are started with the AppImage launcher's environment
removed (`outside_appimage`: entries pointing into `$APPDIR`, and its forced
`GTK_THEME=Adwaita:dark|light`), checked by starting the real KiCad 10 from a
mounted AppImage's environment under xvfb (`--ignored opens_installed_kicad`,
run with `KIVI_TEST_PROJECT`; isolate `XDG_CONFIG_HOME` or KiCad adds it to the
user's recent projects). "Open in KiCad" (`#open-kicad` in `index.html`, next to
the branch menu, and the cards' `⋯` menu) is greyed out with `aria-disabled`
(the tooltip and a click say why): KiCad not linked, or no `.kicad_pro`. In the
viewer, a project without working files on this computer (a forge source, or a
`GitRevSource`) opens as a **copy** (the user's request): `src/desktop/open-copy.js`
collects its design files plus the project's own `.kicad_sym`/`.kicad_mod`
(`collectProjectFiles(…, {libraries: true})`, fab/package.js) and calls
`kicad_open_copy` (kicad.rs: `place_copy` writes them to
`<app cache>/kicad-copies/<forge-owner-repo-sha12-project>` through a `.part-*`
folder and a rename, then `open_with`; an existing copy is reused untouched, so
edits made in KiCad survive; external references are allowed there, unlike
kicad-cli runs). A forge source at a branch asks for its tip SHA first
(`forge.commits`); failing that the label gets the branch and time, so a stale
copy is never reused. Repository 3D models (binary) aren't copied. Cards still
need a local copy. The user chose an explicit link (no
auto-detection), a path box with Browse…, and greying out instead of hiding.
Windows paths come from KiCad's documentation, untested; macOS paths were
checked by hand with KiCad 10.0.1 (see Build and run).

## 3D models

Settings key `modelSources` (list of URL prefixes, GitHub repos and local
folders; replaced the old single `modelBase`, which is still read). The default
is the web mirror; a folder (e.g. `/usr/share/kicad/3dmodels`, KiCad 10.0.6 is
installed here: 7,251 STEP files, no VRML) is only used when the user adds it
(Settings → **Add folder…**) or links KiCad (no auto-detection, on purpose).
The linked KiCad's vars reach `makeModelResolver` as `pathVars`: a
`${VAR}/path` it defines is read exactly from that folder after the project
(library vars of any version map to the linked library), and its library and
3rd-party folders join the folder sources after the user's.
Folder sources are read through `list_model_dir` / `read_model_file` in
`lib.rs` (model extensions only, inside that folder; tested by `cargo test`),
via `ModelDirSource` (`tauri.js`), which `desktop.js` hands to the resolver as
`app.openModelDir`; in a plain browser they're skipped with a toast. Resolution order is in
`makeModelResolver` (`src/sources.js`) and covered by `tests/models.js`
(the user chose it): always the project first (its exact relative path, then a
search by file name), then folder sources, then web sources (URL prefixes,
GitHub repos), each group in list order, whatever the order in Settings. This
holds for `${KICADn_3DMODEL_DIR}` paths too, and handles `/Users/…`, `C:\…`,
`${KICAD_3RD_PARTY}` paths. The 3D view uses three.js
`TrackballControls` (free rotation; preset views reset `camera.up`).

STEP models go through `src/pcb/step.js`: converted by occt-import-js in one
worker (`step-worker.js`, a classic worker because occt-import-js is a plain
script loaded with `importScripts`), falling back to the main thread if the
worker can't run, and cached in the IndexedDB database `kivi-models` by the
file's SHA-256 (key prefix `CACHE_VERSION`: bump it when the conversion or the
payload changes). Measured on CM5_MINIMA_3 with the KiCad folder: reopening
24 s → 5 s. More workers were slower in WebKitGTK (each compiles the 7.7 MB of
WebAssembly; three cold workers 25 s vs one 6 s for the same work). Headless
timings are skewed by the 3D view's 60 fps render loop in software GL, which
competes with the worker for the CPU; clear `kivi-models` after 3D tests.

## Build and run

Rust is installed via rustup in `~/.cargo` **without** a PATH change in the
shell profile, so prefix commands:

```sh
export PATH=$HOME/.cargo/bin:$PATH
cargo tauri dev                 # runs tools/build_web.py → dist/web, then the app
cargo tauri build               # release + AppImage: src-tauri/target/release/bundle/appimage/
```

- Linux system deps are installed (libwebkit2gtk-4.1-dev, libxdo-dev,
  libayatana-appindicator3-dev, librsvg2-dev). They need sudo, which you don't
  have: ask the user to run apt.
- A local AppImage is built against this machine's glibc (2.43), so it runs only
  on systems as new. Release AppImages come from CI's `ubuntu-22.04` build job
  (glibc 2.35), the oldest LTS in standard support, as the AppImage catalog
  (appimage.github.io) tests on it; `tools/check_glibc.py <AppDir> [--max 2.35]`
  shows what needs which glibc. Don't move that job to a newer runner while 22.04
  is supported (v0.2.0 was built on 24.04 and failed the catalog test, PR #11608
  there). The catalog also runs the app without network: it must keep its window up.
- A first build takes about 5 min. Rebuilds take about 2 min, mostly LTO
  (`profile.release`: lto, opt-level "s", strip).
- Windows: `src-tauri/tauri.windows.conf.json` (merged by Tauri on Windows)
  switches to `python` (Windows has no `python3`) and an NSIS target. CI
  doesn't use the installer (the user wants no install, like the AppImage): it
  runs `cargo tauri build --no-bundle` and ships `kivi-desktop.exe` as a bare
  `KiVi_<version>_x64.exe` (no zip either: download and run), with `LICENSE` and
  `THIRD-PARTY-NOTICES.md` as separate release files (the pages are in the
  .exe; the Rust side reads no bundled resources). It's built only in CI, on tags and
  manual runs, and has never been run by hand:
  nothing Windows-specific was tested locally. `src-tauri/icons/icon.ico` (from
  `tools/make_icons.py`) is required for the Windows build.
- macOS: `src-tauri/tauri.macos.conf.json` (merged by Tauri on macOS) makes a
  `.dmg` (macOS 11+). No extra libraries (system WKWebView); `python3` comes
  with the Xcode Command Line Tools. Tauri makes `KiVi.icns` from the PNGs, so
  there's no `.icns` in `icons/`. CI (`build-macos`, macos-26) runs
  `cargo tauri build --target universal-apple-darwin` (Apple Silicon + Intel)
  and ships `KiVi_<version>_universal.dmg`, not notarised but ad-hoc signed as
  a bundle (`signingIdentity: "-"`): with only the linker's signature on the
  binary, macOS 26+ reports "no usable signature" and the process hangs at
  `_dyld_start` with no window, even after Open Anyway (seen with v0.2.0;
  `xattr -cr` plus `codesign --force --deep -s -` on the .app fixed it).
  Locally, `bundle_dmg.sh`'s Finder styling
  can leave the image busy (`hdiutil: couldn't unmount … Resource busy`):
  `CI=true` skips it (Actions sets it). WebView data (localStorage,
  IndexedDB) lives in `~/Library/WebKit/app.kivi.desktop` for the `.app`, but
  `~/Library/WebKit/kivi-desktop` for `cargo tauri dev` (an unbundled binary):
  the two don't share settings. Tested by hand on Apple Silicon (macOS 27,
  KiCad 10.0.1): dev and `.dmg` builds, viewer, 3D, Settings → KiCad
  (`/Applications/KiCad` → `KiCad.app/Contents/MacOS/kicad`,
  `SharedSupport/3dmodels`, `kicad_common.json` in
  `~/Library/Preferences/kicad/10.0`), Open in KiCad, GitHub sign-in with a
  GitHub App. Not tested on Intel.
- The user runs the **AppImage**: rebuild after every change and tell them to
  restart it. A stale AppImage looks like "the fix didn't work".
- `tauri.conf.json` CSP:
  - `script-src 'self' 'wasm-unsafe-eval'`
  - `connect-src https:` (model sources can be any host)
  - `style-src 'unsafe-inline'` (the pages use style attributes)
  - `img-src` / `worker-src` allow `blob:` (thumbnails, the thumbnail worker)
- Plugin permissions are in `capabilities/default.json`: `dialog:allow-open`,
  `opener:default`.
- Logo: `assets/kivi-logo.svg` is the only logo file, drawn in the brand orange
  `#f0a63b` (`--accent` in `style.css`) with `#fff` details. The page headers load it as `<img class="brand-mark">`, which
  `src/app/logo.js` swaps for the inlined SVG with `#f0a63b` → currentColor
  (the brand orange) and `#fff` → `var(--surface)` (the header); keep those two
  colours in the file or extend the mapping. `python3 tools/make_icons.py`
  renders `src-tauri/icons/*.png` from it; rerun that after editing the logo.

## Updates

In-app updates (user guide: `docs/README.md` → Updates). The app follows the
latest GitHub release of one repository and replaces itself.

- **Build-time settings** (CI sets them from repository variables/secrets):
  `KIVI_UPDATE_REPO` (`owner/repo`, default `XyleMora/KiVi`; the fork
  `budenga/KiVi` sets it), `KIVI_UPDATER_PUBKEY` (the `.pub` file's contents).
  **No public key at build time ⇒ the updater plugin isn't registered** and
  every command says updates are off (local builds, `cargo tauri dev` without
  the variable). Each repository has its own minisign key
  (`cargo tauri signer generate`); the private key and password are the Actions
  secrets `TAURI_SIGNING_PRIVATE_KEY`(`_PASSWORD`). Never print or commit the
  private key. Losing it = users must update by hand once.
- **Feed**: `https://github.com/<repo>/releases/latest/download/latest.json`
  (no REST API, so no 60/h limit), read from Rust, so the CSP is untouched.
  `releases/latest` skips pre-releases, and CI publishes tags containing `-` as
  pre-releases. `tools/update_manifest.py bundles/ <tag> <repo>` writes the feed
  in the release job: all four platform entries or nothing (no `.sig` files = no
  file, exit 0; some missing = failure, since the plugin rejects a feed with an
  incomplete entry). `tests/test_update_manifest.py` covers it.
- **Rust** (`src-tauri/src/update.rs`, `tauri-plugin-updater` 2.14): commands
  `update_info`, `update_check` (keeps the `Update` in `Pending`), `update_install`
  (downloads, emits `update-progress`, installs, restarts); `tauri.conf.json` holds an
  empty `plugins.updater` only because the plugin fails to start without that
  section (its `pubkey` has no default); the real key is passed from Rust, and
  `requireSignedVersion` is on (a signature must carry the version the feed announces,
  which stops a doctored feed from pairing a new version with an old file;
  `tauri build` records it, and CI passes `--app-version` when signing the .exe).
  The restart is core `AppHandle::restart`, so there's no process plugin.
  - Linux: only from an AppImage (`$APPIMAGE`, which is also given to the plugin
    as the file to replace: `current_exe()` is inside the temporary mount) in a
    writable folder; the plugin swaps the plain AppImage (no tar.gz).
  - macOS: the plugin swaps the `.app` from a signed `KiVi.app.tar.gz`; needs a
    `.app` in a writable folder. A `dmg`-only build makes no updater file, so CI
    adds `--bundles app,dmg` when signing; the file is renamed
    `KiVi_<v>_universal.app.tar.gz`, one entry for both architectures.
  - Windows: the plugin's `install()` would run the file as an installer, so only
    `download()` (which verifies) is used and `replace_exe` renames the running
    exe to `.exe.old`, moves `.exe.new` in (rolled back if that fails) and starts
    the new file by its real path (after the rename the process's own path may read
    as `.old`, which is what `restart()` would launch); `.old` is deleted at the
    next start (`update::cleanup`). The exe is signed in CI by `cargo tauri signer sign`.
  - A debug build (`cargo tauri dev`) never installs ("Development build"): the
    dialog offers the release page.
- **JS**: `src/desktop/updates.js` (timers, requests, dialog `#update-dialog`) and
  `update-check.js` (pure: `shouldCheck`, `visibleUpdate`, `isNewer`; separate
  because `tauri.js` needs `window` and `tests/updates.js` runs under gjs). Checks
  10 s after load, every 6 h, and on focus when due; the last successful result is
  shared by the pages in localStorage `kivi.updateCheck` (a failure is never
  stored, only `console.warn`ed, retried after 5 min). Settings `checkUpdates`
  (default on; off = no automatic requests) and `updateSkip`. The dot and the
  first menu item live in `account.js`. Updating re-runs `update_check` first,
  since the Rust side forgets the found update on restart.
- **Tested here (macOS, no gjs)**: `cargo test` (`replace_exe` incl. rollback, bundle
  and reason helpers), `tests/test_update_manifest.py`, `tests/updates.js` (also run
  under Node with `print` shimmed), the plugin's behaviour read from its source
, a local macOS build with a throwaway key for the file names.
- **Tested on the fork `budenga/KiVi`** (2026-11-18): CI with its key built and signed
  all three platforms and published `v0.2.90` with a complete `latest.json`; on macOS
  (Apple Silicon) a local 0.1.0 `.app` in `~/Applications`, built with the fork's
  `KIVI_UPDATE_REPO`/`KIVI_UPDATER_PUBKEY`, showed the dot, updated itself and restarted
  as 0.2.90. **Not run yet**: a real update on Linux (AppImage), Windows (`replace_exe`
  has never run outside `cargo test`) and Intel macOS.

## Licence

GPL-3.0-or-later (`LICENSE`; `license` in `Cargo.toml` and `tauri.conf.json`).
`THIRD-PARTY-NOTICES.md` is generated by `tools/notices.py` from `vendor/` and
`cargo metadata` and bundled as a Tauri resource; rerun it after changing
`Cargo.lock` or a vendored package (CI runs `--check`). New dependencies must be
GPL-3.0-compatible and keep their licence file. The AppImage's system libraries
are listed per release by `notices.py --appdir` in CI.
Third-party code pasted into KiVi's own files goes in `COPIED` (notices.py) with
its notice under `vendor/` and a credit comment where it's used: so far Octicons
(`icons.js`, `vendor/octicons/LICENSE`) and KiCad's default drawing sheet
(`drawing-sheet.js` `DEFAULT_WKS`, GPL-2.0-or-later, `vendor/kicad/COPYRIGHT`).
The release job attaches `KiVi_<version>_source.tar.gz` (`git archive` of the
tag): the repository is private, and the patched occt-import-js (LGPL, built
into the binary) needs the source to be rebuildable.

## Tests

```sh
python3 tools/fetch_demos.py                 # KiCad demo files → tests/kicad-demos (skips intact ones)
gjs -m tests/run.js                          # parse+render all KiCad demos
gjs -m tests/diff.js
gjs -m tests/nets.js
gjs -m tests/review.js                       # GitHub adapter and forge interface, mocked
gjs -m tests/gitlab.js                       # GitLab adapter, mocked
gjs -m tests/models.js                       # 3D model path resolution order
gjs -m tests/updates.js                      # update check throttle, skip, switched off
gjs -m tests/signin-app.js                   # sign-in app choice, not-found cases
gjs -m tests/secrets.js                      # account split between settings and the credential store
gjs -m tests/accounts.js                     # saved accounts, one active
gjs -m tests/generation.js                   # render guard (lists of a previous account never land)
gjs -m tests/bom.js                          # BOM model on the demos and BOM diff cases (also runs under Node)
gjs -m tests/sourcing.js                     # sourcing: price breaks, combine, cost delta, cached lookup with a fake invoke (also Node)
gjs -m tests/checklist.js                    # review checklists (also runs under Node via tests/compat.js)
gjs -m tests/history.js                      # part and net history (also runs under Node via tests/compat.js)
gjs -m tests/search.js                       # part search (also runs under Node, via tests/compat.js)
gjs -m tests/web.js                          # the web viewer's address box (also runs under Node)
python3 -m unittest tests/test_build_web.py  # the web build: files, CSP vs tauri.conf.json, noopener, no tokens
python3 -m unittest tests/test_update_manifest.py   # the updater's latest.json writer
python3 -m unittest tests/test_kivi_checks.py       # tools/kivi_checks.py (CI comment), same fixtures as tests/checks.js
gjs -m tests/checks.js                       # ERC/DRC report parsing and diffChecks on kicad-cli fixtures (also runs under Node)
gjs -m tests/fab.js                          # fab outputs diff on kicad-cli fixtures, package names (also runs under Node)
cargo test --manifest-path src-tauri/Cargo.toml --lib   # Rust: model folders, git (needs dist/web)
tests/smoke.sh                               # pages load cleanly, viewer opens pic_programmer (~15 s)
```

- The tests never read a KiCad installation. `tests/kicad-demos.txt` (committed,
  generated by `fetch_demos.py --refresh <tag>` from one GitHub API call) pins
  the KiCad tag (10.0.6) and lists the 172 design files the tests read (incl. `.kicad_dru`) (no
  models/PDFs/Gerbers, nothing over 20 MB) with git blob hashes; the script
  downloads them from `raw.githubusercontent.com/KiCad/kicad-source-mirror`
  and verifies each. `tests/gjs-fs.js` `kicadDemos()` finds them and exits
  with a hint if they're missing. This machine's connection is slow
  (~0.2 MB/s): a full fetch takes ~6 min here.
- CI is `.github/workflows/ci.yml` (see README): tests and Rust tests (with the notices check) on PRs and main → Linux, Windows and macOS builds (artifacts; tags and manual runs only, the user's choice to save Actions minutes on the private repo)
  → GitHub Release on `v*` tags. The release version is the tag's (the user's
  choice): every build job and the source archive run `tools/set_version.py
  <tag>` first (tauri.conf.json, Cargo.toml [package], the kivi-desktop entry
  of Cargo.lock); the files in the repository aren't bumped and only matter for
  local and manual builds. Keep its commands in sync with this list;
  it was written without a way to run it locally (no act/actionlint here), so
  the first run on GitHub is its real test.
- `kicad-cli` (KiCad's own SVG export, for `tools/compare.py`) is the one
  optional, manual check that needs KiCad installed.

UI logic is checked in WebKitGTK with `tools/browser-check.js`, against the
pages served over HTTP with the Tauri API mocked by `tests/tauri-mock.js`
(`--prelude` runs before the page's scripts; set `window.__tauriReplies` in the
prelude to answer commands, and `__tauriEmit(event, payload)` to fire events
such as `tauri://drag-drop`):

```sh
python3 -m http.server 8765 & SRV=$!
LIBGL_ALWAYS_SOFTWARE=1 xvfb-run -a gjs -m tools/browser-check.js \
  "http://127.0.0.1:8765/inbox.html#projects" out.png \
  --prelude "$(cat tests/tauri-mock.js)" --wait "<js>" --run "<js>" --result "<js>"
kill $SRV
```

The built app itself can run under xvfb (X11), with app data in the scratchpad
so the user's `~/.local/share/app.kivi.desktop` stays clean:

```sh
unset WAYLAND_DISPLAY; export GDK_BACKEND=x11
export XDG_DATA_HOME=$TMP XDG_CONFIG_HOME=$TMP XDG_CACHE_HOME=$TMP LIBGL_ALWAYS_SOFTWARE=1 WEBKIT_DISABLE_DMABUF_RENDERER=1
xvfb-run -a -s "-screen 0 1440x900x24" bash -c 'src-tauri/target/release/kivi-desktop /path/to/project & PID=$!; sleep 20; <screenshot>; kill $PID'
```

- No screenshot tool is installed. Grab the root window with a small PyGObject
  script: `Gdk.get_default_root_window()` plus `Gdk.pixbuf_get_from_window(...)`
  plus `savev(png)`. You can't click inside the real app; use browser-check.
- For live reload, rewrite a `.kicad_sch` (copy to `.tmp`, then `mv` it back)
  and screenshot several times within 4 s. The "Reloaded: … changed" toast only
  lasts 2.5 s.

## Environment pitfalls (learned the hard way)

- The desktop session is Wayland (`WAYLAND_DISPLAY`, `GDK_BACKEND=wayland`). For
  anything GTK under xvfb, run `unset WAYLAND_DISPLAY; export GDK_BACKEND=x11`
  or windows appear on the user's real screen.
- Stop test servers **by PID** (`python3 -m http.server 8765 & SRV=$!; …; kill $SRV`).
  `pkill -f "http.server 8765"` matches your own shell command, kills it, and
  skips the cleanup after it. Start the server as its own command
  (`cd` first, on a separate line): in `cd dir && python3 -m http.server & SRV=$!`
  the `&` backgrounds the whole `cd && …` list, `$!` is the subshell, and
  `kill $SRV` leaves the server running. That once left scratchpad symlinks
  (`testboard-tmp`, `testrepo-tmp`) in the repository; their deletion is not
  committed yet.
- WebKit's HTTP cache (`~/.cache/gjs/WebKitCache`) serves stale modules after
  edits: `rm -rf` it before each headless run.
- browser-check's WebKit profile keeps localStorage and IndexedDB between runs:
  never store real or fake tokens there (override `Storage.prototype.getItem`
  in the prelude to fake settings), and clear `kivi.projectIndex` /
  `kivi-thumbs` after gallery tests.
- browser-check screenshots only the visible area; a blank screenshot with the
  DOM looking fine usually means an element is covering the page (see the CSS
  pitfall below), not a rendering limit.
- CSS: `src/app/style.css` has global classes such as `.loading` (a fixed
  full-screen overlay) and `.tab`. Don't reuse those names in desktop markup.
  Keep DOM ids unique across `src/desktop/` and the pages (two `id="signin"`
  once made a button silently do nothing), and surface promise rejections with
  `toast`.
- Unauthenticated GitHub API = 60 requests/hour per IP, shared by the user and
  your tests, and easily exhausted. `codeload.github.com` tarballs and
  `raw.githubusercontent.com` aren't limited.
- No `gh` CLI and no GitHub token on the machine. Writing review comments and
  the signed-in gallery listing have only been tested against mocks.

## README screenshots

`tools/screenshots.sh [name …]` regenerates all of `docs/screenshots/*.png`
(1440 wide, dark UI, signed out: the user asked for no signed-in account in
them); rerun it after UI changes and look at each image. Run it with
`TMPDIR` set to the scratchpad. It needs no network and costs no API
requests: `tools/screenshots-prelude.js` (after `tests/tauri-mock.js`) mocks
`fetch` for api.github.com / raw.githubusercontent.com and the Tauri commands:

- `XyleMora/cm5_minima_test_repo` = the cm5_minima demo on main, plus PR #1
  whose head applies `EDITS` (U405 pads, mask margin, 3D model and silk mark;
  M701 drill; AP2553W6 GND pin type; LED pins swapped) and one KiVi review
  comment on U405 and a description saying "Fixes #9", plus open `kivi`
  issues #9 (M701, closed by the PR's drill change), #12 (J501, one reply),
  #13 (+5V net) and #14 (D605 on IO.kicad_sch), anchored at real positions; `KiCad/kicad-source-mirror` = the demo projects of
  `tests/kicad-demos.txt` (its real blob SHAs). Both are in `watchRepos`.
- `diff.html#local=…` = a copy of cm5_minima with `EDITS` as working files;
  in the viewer (`index.html#folder=/home/designer/cm5_minima`, the
  `git-branch-menu` shot) the same folder is a clone of the test repository
  with one commit to push (`git_info` answers by page).
- `review-comment` = the viewer at PR #1's head with comment 101 open;
  `settings-kicad` = the Settings dialog with the linked KiCad.
- A linked KiCad 10 whose library is `/usr/share/kicad/3dmodels`, served at
  `/kicad3d/` from a temporary web root of symlinks (`--directory`, so the
  server is killed by PID cleanly); `modelSources: []` keeps it offline.
- Avatars are `<img>`s of github.com/XyleMora.png: the only real network use.
- The browser profile keeps storage: the script clears `kivi.projectIndex`,
  `kivi.kicadRepos`, `kivi-thumbs` and `kivi-models` before and after.
- The cross-probing trio (`viewer-schematic`, `viewer-pcb`, `viewer-3d-net`;
  the user wants all three views of one net) selects `/USB_C.D_P` through
  `net=` (a selected net's inspector says "Highlight on PCB").
  `viewer-issues` opens issue #12 with `thread=12`; in a PR's diff an issue
  is `thread=i9` (`pr-closes-issue`). The README's "Reviewing hardware"
  section walks through PR review vs issues with these shots (the user's
  request).
- 3D waits until `#status3d` counts 70+ models and is unchanged for 10 s
  (~60 s cold; a big STEP model can stall the count for 10 s mid-load). Diff shots
  click a change, then zoom with `kiviDiff.after.zoomTo(c.after, mm)` or
  `(c.boxesAfter[0], mm)`.

`XyleMora/KiVi` is publicly readable (checked 2026-11-16); `cm5_minima_test_repo`
isn't (API 404 signed out, checked 2026-10-30). The README's quick start uses
`greatscottgadgets/hackrf` (public, `hardware/hackrf-one/hackrf-one.kicad_pro`).

## Test data

- The user's test repo is https://github.com/XyleMora/cm5_minima_test_repo. PR
  #1 has CM5_MINIMA_3: board plus 8 sheets, 75 3D models (16 genuinely
  unavailable), and the HDMI connector J501 uses
  `${KIPRJMOD}/CM5IO.3dshapes/471511051.stp`.
- `KiCad/kicad-source-mirror` stress-tests the gallery: 388 projects, mostly QA
  data, including an 85 MB Jetson board.

## Working with this user

- Requests are short and often come with a screenshot; reproduce the exact
  scenario before changing code.
- Verify headless and show what was checked; say plainly what could not be
  verified (live GitHub writes, a real GitHub App sign-in, the real app window).

## Not done yet

- No text merge of a file changed on both sides (on purpose: KiCad files
  don't merge reliably); Pull offers moving the commits to a new branch instead.
- No code signing, notarisation or file associations.
- Using two accounts at once (only one is active; the design keeps it so).
- Organisation rollout beyond "an org-owned app" and an internal build: managed
  settings files for IT, GitHub Enterprise Server / `*.ghe.com` hosts, SAML SSO
  messages (`X-GitHub-SSO`), several accounts at once.
- In-app updates: a real update has only run on Apple Silicon macOS; Linux,
  Windows and Intel macOS are untested (see Updates).

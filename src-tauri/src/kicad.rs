//! Linking KiCad (Settings → KiCad): where its program is, which version it is,
//! and the path variables its 3D model paths use (${KICAD10_3DMODEL_DIR},
//! ${KICAD10_3RD_PARTY}, the user's own), so KiVi finds models where KiCad does;
//! and opening a project in it.

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};

use serde::{Deserialize, Serialize};
use serde_json::Value;

#[derive(Serialize, Debug)]
pub struct KicadInfo {
    /// The `kicad` program (the project manager).
    program: String,
    /// "10.0.6", from `kicad-cli version`.
    version: String,
    /// Path variables → existing folders, as KiCad would expand them.
    vars: BTreeMap<String, String>,
}

const EXE: &str = if cfg!(windows) { ".exe" } else { "" };

/// The `kicad` program for what the user picked: the program itself, an
/// installation folder (`/usr`, `C:\Program Files\KiCad\10.0`, `KiCad.app`,
/// `/Applications/KiCad`) or its `bin` folder.
fn find_program(path: &Path) -> Option<PathBuf> {
    let is_kicad = |p: &Path| p.is_file() && p.file_stem().is_some_and(|s| s.eq_ignore_ascii_case("kicad"));
    if is_kicad(path) {
        return Some(path.to_path_buf());
    }
    let exe = format!("kicad{EXE}");
    [
        path.join(&exe),
        path.join("bin").join(&exe),
        path.join("Contents/MacOS/kicad"),
        path.join("KiCad.app/Contents/MacOS/kicad"),
    ]
    .into_iter()
    .find(|p| is_kicad(p))
}

/// KiCad's version from the `kicad-cli` next to the program (KiCad 7 and later).
fn version(program: &Path) -> Result<String, String> {
    let cli = program.with_file_name(format!("kicad-cli{EXE}"));
    let mut cmd = Command::new(&cli);
    cmd.arg("version").stdin(Stdio::null());
    clean_env(&mut cmd); // the same environment allowlist as the checks: a program found by a path the page gave is run bare
    outside_appimage(&mut cmd);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000); // CREATE_NO_WINDOW: no console flashing up
    }
    let out = cmd.output().map_err(|e| format!("{}: {e} (KiCad 7 or later is needed)", cli.display()))?;
    let text = String::from_utf8_lossy(&out.stdout);
    let v = text.trim();
    if !out.status.success() || !v.starts_with(|c: char| c.is_ascii_digit()) {
        return Err(format!("{} didn't give a version", cli.display()));
    }
    Ok(v.to_string())
}

fn home() -> Option<PathBuf> {
    std::env::var_os("HOME").or_else(|| std::env::var_os("USERPROFILE")).map(PathBuf::from)
}

fn env_dir(name: &str) -> Option<PathBuf> {
    std::env::var_os(name).filter(|v| !v.is_empty()).map(PathBuf::from)
}

/// KiCad's per-version user folders: (settings, documents), e.g.
/// (~/.config/kicad/10.0, ~/.local/share/kicad/10.0) on Linux.
fn user_dirs(series: &str) -> Option<(PathBuf, PathBuf)> {
    let home = home()?;
    let config = if let Some(dir) = env_dir("KICAD_CONFIG_HOME") {
        dir
    } else if cfg!(windows) {
        env_dir("APPDATA").unwrap_or_else(|| home.join("AppData/Roaming")).join("kicad")
    } else if cfg!(target_os = "macos") {
        home.join("Library/Preferences/kicad")
    } else {
        env_dir("XDG_CONFIG_HOME").unwrap_or_else(|| home.join(".config")).join("kicad")
    };
    let docs = if let Some(dir) = env_dir("KICAD_DOCUMENTS_HOME") {
        dir
    } else if cfg!(windows) || cfg!(target_os = "macos") {
        home.join("Documents/KiCad")
    } else {
        env_dir("XDG_DATA_HOME").unwrap_or_else(|| home.join(".local/share")).join("kicad")
    };
    Some((config.join(series), docs.join(series)))
}

/// The library folder an installation ships its models in.
fn installed_models(program: &Path) -> Option<PathBuf> {
    let bin = program.parent()?; // …/bin, or KiCad.app/Contents/MacOS
    let prefix = bin.parent()?;
    [prefix.join("share/kicad/3dmodels"), prefix.join("SharedSupport/3dmodels"), PathBuf::from("/usr/share/kicad/3dmodels")]
        .into_iter()
        .find(|p| p.is_dir())
}

/// The variables in KiCad's own settings (Preferences → Configure Paths):
/// `environment.vars` in kicad_common.json, null when none were changed.
fn configured_vars(config: &Path) -> BTreeMap<String, String> {
    let Ok(text) = std::fs::read_to_string(config.join("kicad_common.json")) else { return BTreeMap::new() };
    let Ok(json) = serde_json::from_str::<Value>(&text) else { return BTreeMap::new() };
    json.pointer("/environment/vars")
        .and_then(Value::as_object)
        .map(|vars| vars.iter().filter_map(|(k, v)| Some((k.clone(), v.as_str()?.to_string()))).collect())
        .unwrap_or_default()
}

/// What KiCad expands its path variables to: the defaults for this installation,
/// then its settings, then the environment (which KiCad lets win too). Only
/// existing folders are kept; KIPRJMOD is the project's own and isn't one of them.
fn path_vars(program: &Path, version: &str, dirs: Option<(PathBuf, PathBuf)>) -> BTreeMap<String, String> {
    let major = version.split('.').next().unwrap_or("");
    let mut vars = BTreeMap::new();
    if let Some(models) = installed_models(program) {
        vars.insert(format!("KICAD{major}_3DMODEL_DIR"), models.to_string_lossy().into_owned());
    }
    if let Some((config, docs)) = dirs {
        vars.insert(format!("KICAD{major}_3RD_PARTY"), docs.join("3rdparty").to_string_lossy().into_owned());
        vars.extend(configured_vars(&config));
    }
    for (k, v) in vars.iter_mut() {
        if let Ok(env) = std::env::var(k) {
            *v = env;
        }
    }
    vars.retain(|k, v| k != "KIPRJMOD" && !v.contains("${") && Path::new(v).is_absolute() && Path::new(v).is_dir());
    vars
}

/// Check what the user picked in Settings and describe that KiCad.
#[tauri::command]
pub async fn kicad_inspect(path: String) -> Result<KicadInfo, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let program = find_program(Path::new(path.trim())).ok_or_else(|| format!("No KiCad program in {path}"))?;
        let version = version(&program)?;
        let series = version.split('.').take(2).collect::<Vec<_>>().join(".");
        let vars = path_vars(&program, &version, user_dirs(&series));
        Ok(KicadInfo { program: program.to_string_lossy().into_owned(), version, vars })
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Where the linked KiCad is remembered: a file in the app's own config folder, written
/// only by `kicad_link`. The program that kicad-cli, "Open in KiCad" and the fabrication
/// export run is read from here, never taken from the page: the page's own settings
/// (localStorage) only say what to show.
fn link_file(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    use tauri::Manager;
    Ok(app.path().app_config_dir().map_err(|e| e.to_string())?.join("linked-kicad.json"))
}

/// The linked KiCad's `kicad` program, checked again: it may have been uninstalled.
fn linked_program(app: &tauri::AppHandle) -> Result<String, String> {
    program_from(&link_file(app)?)
}

fn program_from(file: &Path) -> Result<String, String> {
    const NONE: &str = "Link KiCad in Settings first (open Settings and press Save once)";
    let text = std::fs::read_to_string(file).map_err(|_| NONE.to_string())?;
    let v: Value = serde_json::from_str(&text).map_err(|_| NONE.to_string())?;
    let program = v.get("program").and_then(Value::as_str).ok_or(NONE)?;
    let found = find_program(Path::new(program)).ok_or("KiCad isn't there any more: link it again in Settings")?;
    Ok(found.to_string_lossy().into_owned())
}

fn write_link(file: &Path, program: Option<&str>) -> Result<(), String> {
    match program {
        None => match std::fs::remove_file(file) {
            Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err(e.to_string()),
            _ => Ok(()),
        },
        Some(p) => {
            if let Some(dir) = file.parent() {
                std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
            }
            let tmp = file.with_extension("tmp");
            std::fs::write(&tmp, serde_json::json!({ "program": p }).to_string()).map_err(|e| e.to_string())?;
            std::fs::rename(&tmp, file).map_err(|e| e.to_string())
        }
    }
}

/// Link KiCad for good (Settings → Save): inspect `path` like `kicad_inspect`, and remember
/// the program on this side. An empty path unlinks.
#[tauri::command]
pub async fn kicad_link(app: tauri::AppHandle, path: String) -> Result<Option<KicadInfo>, String> {
    let file = link_file(&app)?;
    if path.trim().is_empty() {
        write_link(&file, None)?;
        return Ok(None);
    }
    let info = kicad_inspect(path).await?;
    write_link(&file, Some(&info.program))?;
    Ok(Some(info))
}

/// What KiCad's global settings looked like, as a short text for the checks' report cache:
/// the global symbol and footprint library tables and the settings file (name, size and
/// change time). A report depends on them (a project that names a library from the global
/// table), so a change makes the cached reports stale. The libraries' own files aren't
/// covered, only the tables that say which ones there are.
#[tauri::command]
pub async fn kicad_context(app: tauri::AppHandle) -> Result<String, String> {
    let program = linked_program(&app)?;
    tauri::async_runtime::spawn_blocking(move || {
        let version = version(Path::new(&program))?;
        let series = version.split('.').take(2).collect::<Vec<_>>().join(".");
        Ok(library_stamp(&version, user_dirs(&series).map(|(config, _)| config).as_deref()))
    })
    .await
    .map_err(|e| e.to_string())?
}

fn library_stamp(version: &str, config: Option<&Path>) -> String {
    let mut out = version.to_string();
    for name in ["sym-lib-table", "fp-lib-table", "kicad_common.json"] {
        let meta = config.and_then(|c| std::fs::metadata(c.join(name)).ok());
        let stamp = meta.map_or("-".to_string(), |m| {
            let t = m.modified().ok().and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok()).map_or(0, |d| d.as_secs());
            format!("{}:{t}", m.len())
        });
        out.push_str(&format!("|{name}={stamp}"));
    }
    out
}

/// Whether the app has a KiCad linked on its side (the page's own settings may predate that): its program, or None.
#[tauri::command]
pub fn kicad_linked(app: tauri::AppHandle) -> Option<String> {
    linked_program(&app).ok()
}

/// Open a project (`.kicad_pro`) in the linked KiCad, without waiting for it.
#[tauri::command]
pub fn kicad_open(app: tauri::AppHandle, project: String) -> Result<(), String> {
    open_with(&linked_program(&app)?, project)
}

fn open_with(program: &str, project: String) -> Result<(), String> {
    let program = find_program(Path::new(program)).ok_or("KiCad isn't there any more: link it again in Settings")?;
    let project = PathBuf::from(&project);
    if !project.is_file() || !project.extension().is_some_and(|x| x.eq_ignore_ascii_case("kicad_pro")) {
        return Err(format!("{}: not a KiCad project file", project.display()));
    }
    // macOS: through Launch Services, so a running KiCad is reused as the Dock would.
    let app = program.ancestors().find(|p| p.extension().is_some_and(|x| x == "app"));
    let mut cmd = match app {
        Some(app) if cfg!(target_os = "macos") => {
            let mut c = Command::new("open");
            c.arg("-a").arg(app).arg(&project);
            c
        }
        _ => {
            let mut c = Command::new(&program);
            c.arg(&project);
            c
        }
    };
    if let Some(dir) = project.parent() {
        cmd.current_dir(dir);
    }
    cmd.stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null());
    outside_appimage(&mut cmd);
    let mut child = cmd.spawn().map_err(|e| format!("Couldn't start KiCad: {e}"))?;
    std::thread::spawn(move || child.wait()); // reaped when it exits, so no zombie is left
    Ok(())
}


// ---- running kicad-cli on project files (ERC/DRC checks, fabrication outputs) ----

/// One project file handed over by the page: a path relative to the project's
/// folder and its text (KiCad's design files are all text).
#[derive(Deserialize, Debug)]
pub struct ProjectFile {
    path: String,
    text: String,
}

/// Longest a kicad-cli run may take before it is stopped.
const CLI_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(120);

/// Files the project is written out with; nothing else is accepted, so a page
/// can't make this command write an arbitrary file.
fn is_design_file(rel: &Path) -> bool {
    let name = rel.file_name().and_then(|n| n.to_str()).unwrap_or("").to_ascii_lowercase();
    if name == "sym-lib-table" || name == "fp-lib-table" {
        return true;
    }
    matches!(rel.extension().and_then(|e| e.to_str()).map(str::to_ascii_lowercase).as_deref(), Some("kicad_pro" | "kicad_sch" | "kicad_pcb" | "kicad_dru" | "kicad_wks" | "kicad_sym" | "kicad_mod"))
}

/// A path component that is safe on every system: it can't be read as an option by
/// kicad-cli (no leading `-`), and Windows can't read it as a device (`CON`,
/// `NUL`, `COM1`…), a stream (`a:b`) or a name with a trailing dot or space.
fn portable_component(c: &str) -> bool {
    if c.starts_with('-') || c.ends_with('.') || c.ends_with(' ') || c.contains(':') || c.chars().any(|ch| ch.is_control() || "<>\"|?*".contains(ch)) {
        return false;
    }
    let stem = c.split('.').next().unwrap_or("").to_ascii_uppercase();
    let reserved = matches!(stem.as_str(), "CON" | "PRN" | "AUX" | "NUL")
        || ((stem.starts_with("COM") || stem.starts_with("LPT")) && stem.len() == 4 && stem.as_bytes()[3].is_ascii_digit());
    !reserved
}

/// Limits for what a page may hand over: the number of files, each file, and the whole.
const MAX_FILES: usize = 4000;
const MAX_FILE: usize = 128 * 1024 * 1024;
const MAX_TOTAL: usize = 512 * 1024 * 1024;

/// A project path from the page, as a safe relative path: no `..`, no absolute
/// or drive paths, no backslashes, only KiCad design files.
fn safe_rel(path: &str) -> Result<PathBuf, String> {
    let bad = path.is_empty() || path.contains('\\') || path.contains('\0') || path.starts_with('/') || path.as_bytes().get(1) == Some(&b':');
    if bad || path.split('/').any(|c| c.is_empty() || c == "." || c == ".." || !portable_component(c)) {
        return Err(format!("{path}: not a path inside the project"));
    }
    let rel = PathBuf::from(path);
    if !is_design_file(&rel) {
        return Err(format!("{path}: only KiCad design files can be used"));
    }
    Ok(rel)
}

/// A temporary folder holding a project's files; removed when dropped.
#[derive(Debug)]
pub struct Scratch(PathBuf);

impl Scratch {
    pub fn dir(&self) -> &Path {
        &self.0
    }

    /// Write `files` into a fresh folder, refusing unsafe or non-design paths.
    pub fn with_files(files: &[ProjectFile]) -> Result<Scratch, String> {
        static COUNTER: std::sync::atomic::AtomicU32 = std::sync::atomic::AtomicU32::new(0);
        let nonce = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_nanos()).unwrap_or(0);
        let n = COUNTER.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
        sweep_stale();
        let dir = std::env::temp_dir().join(format!("kivi-cli-{}-{n}-{nonce}", std::process::id()));
        // Not recursive, and refuses a name that exists (a planted symlink): other users of a
        // shared /tmp can't read the project or redirect it. Mode 0700 on Unix.
        let mut b = std::fs::DirBuilder::new();
        #[cfg(unix)]
        std::os::unix::fs::DirBuilderExt::mode(&mut b, 0o700);
        b.create(&dir).map_err(|e| format!("Couldn't make a temporary folder: {e}"))?;
        let scratch = Scratch(dir); // removed on any error below
        if files.len() > MAX_FILES || files.iter().map(|f| f.text.len()).sum::<usize>() > MAX_TOTAL || files.iter().any(|f| f.text.len() > MAX_FILE) {
            return Err("The project is too large to check".into());
        }
        let mut seen = std::collections::HashSet::new();
        for f in files {
            let rel = safe_rel(&f.path)?;
            // Case-insensitive file systems would let two paths overwrite each other.
            if !seen.insert(f.path.to_lowercase()) {
                return Err(format!("{}: listed twice (names differ only in case)", f.path));
            }
            if let Some(value) = external_reference(&f.path, &f.text) {
                return Err(format!("{}: refers to a file outside the project ({value}); only a project's own files are run through kicad-cli", f.path));
            }
            let full = scratch.0.join(&rel);
            if let Some(parent) = full.parent() {
                std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
            }
            std::fs::write(&full, &f.text).map_err(|e| format!("{}: {e}", f.path))?;
        }
        Ok(scratch)
    }
}

/// A file reference inside a design file that leads out of the project: a sheet file or 3D model or library
/// path that is absolute, climbs with `..`, or expands an environment variable. kicad-cli follows such a
/// reference on this computer (an untrusted pull request could make it plot a private design of the user's
/// into a PDF or report), so a project that has one isn't run. KiCad's own library variables
/// (`${KICAD8_3DMODEL_DIR}`) and `${KIPRJMOD}` are fine.
pub(crate) fn external_reference(path: &str, text: &str) -> Option<String> {
    let lower = path.to_ascii_lowercase();
    let design = lower.ends_with(".kicad_sch") || lower.ends_with(".kicad_pcb") || lower.ends_with("sym-lib-table") || lower.ends_with("fp-lib-table");
    if !design {
        return None;
    }
    // The quoted string that follows each of these (a sheet's file, a library's uri, a 3D model).
    for key in ["\"Sheetfile\"", "\"Sheet file\"", "(uri ", "(model ", "(file "] {
        let mut rest = text;
        while let Some(i) = rest.find(key) {
            rest = &rest[i + key.len()..];
            let after = rest.trim_start();
            let Some(inner) = after.strip_prefix('"') else { continue };
            let Some(end) = inner.find('"') else { break };
            let value = &inner[..end];
            if reaches_outside(value) {
                return Some(value.chars().take(120).collect());
            }
        }
    }
    None
}

fn reaches_outside(value: &str) -> bool {
    let v = value.trim();
    if v.is_empty() {
        return false;
    }
    if let Some(var) = v.strip_prefix("${") {
        let name = var.split('}').next().unwrap_or("");
        // KiCad's own variables and the project folder; any other variable is the environment's word.
        if !(name == "KIPRJMOD" || name.starts_with("KICAD")) {
            return true;
        }
        return v.split(['/', '\\']).any(|s| s == "..");
    }
    let drive = v.len() >= 2 && v.as_bytes()[1] == b':';
    v.starts_with('/') || v.starts_with('\\') || v.starts_with('~') || drive || v.contains("${") || v.split(['/', '\\']).any(|s| s == "..")
}

/// Remove `kivi-cli-*` folders older than a day (left by a run that was killed).
fn sweep_stale() {
    static ONCE: std::sync::Once = std::sync::Once::new();
    ONCE.call_once(|| {
        let Ok(entries) = std::fs::read_dir(std::env::temp_dir()) else { return };
        let day = std::time::Duration::from_secs(24 * 3600);
        for e in entries.flatten() {
            let name = e.file_name().to_string_lossy().into_owned();
            let old = e.metadata().and_then(|m| m.modified()).ok().and_then(|t| t.elapsed().ok()).is_some_and(|a| a > day);
            if name.starts_with("kivi-cli-") && old && e.file_type().is_ok_and(|t| t.is_dir() && !t.is_symlink()) {
                let _ = std::fs::remove_dir_all(e.path());
            }
        }
    });
}

impl Drop for Scratch {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

/// `kicad-cli` next to the linked `kicad` program.
fn cli_of(program: &str) -> Result<PathBuf, String> {
    let program = find_program(Path::new(program)).ok_or("KiCad isn't there any more: link it again in Settings")?;
    let cli = program.with_file_name(format!("kicad-cli{EXE}"));
    // `program` is the one remembered by kicad_link, not a page's word; still, it must be
    // KiCad's own kicad-cli next to a `kicad` program.
    if !cli.is_file() {
        return Err("kicad-cli isn't next to the linked KiCad: link it again in Settings".into());
    }
    Ok(cli)
}

/// Names a kicad-cli child may inherit. Everything else is dropped (an allowlist, not
/// a list of bad names): KiCad expands `${NAME}` text variables from the environment
/// into what it renders, so a hostile project could otherwise copy a secret into a PDF
/// or BOM that the user then sends on.
const ENV_ALLOW: &[&str] = &["PATH", "HOME", "USER", "LOGNAME", "LANG", "LC_ALL", "LC_CTYPE", "TMPDIR", "TEMP", "TMP", "DISPLAY", "WAYLAND_DISPLAY", "XDG_RUNTIME_DIR", "XDG_DATA_DIRS", "XDG_CONFIG_DIRS", "XDG_CONFIG_HOME", "XDG_DATA_HOME", "XDG_CACHE_HOME", "SYSTEMROOT", "WINDIR", "APPDATA", "LOCALAPPDATA", "USERPROFILE", "PROGRAMFILES", "COMSPEC", "PATHEXT", "APPDIR", "APPIMAGE", "GTK_USE_PORTAL", "GTK_THEME", "GDK_BACKEND", "GIO_EXTRA_MODULES", "GTK_PATH", "GTK_EXE_PREFIX", "GTK_DATA_PREFIX", "GSETTINGS_SCHEMA_DIR", "LD_LIBRARY_PATH", "DBUS_SESSION_BUS_ADDRESS", "ARGV0", "OWD"];

fn clean_env(cmd: &mut Command) {
    cmd.env_clear();
    for (k, v) in std::env::vars() {
        let up = k.to_ascii_uppercase();
        if ENV_ALLOW.contains(&up.as_str()) || up.starts_with("KICAD") {
            // KICAD*: the user's library paths (KICAD9_3DMODEL_DIR…), which are not secrets.
            cmd.env(k, v);
        }
    }
}

/// Run `kicad-cli args…` in `cwd`; stopped after `timeout`. stdout and stderr
/// go to files in `cwd` (read back for the error message), so they can't fill a pipe.
fn run_cli(cli: &Path, args: &[&str], cwd: &Path, timeout: std::time::Duration) -> Result<(), String> {
    let log = cwd.join(".kicad-cli.log");
    let out = std::fs::File::create(&log).map_err(|e| e.to_string())?;
    let err = out.try_clone().map_err(|e| e.to_string())?;
    let mut cmd = Command::new(cli);
    cmd.args(args).current_dir(cwd).stdin(Stdio::null()).stdout(Stdio::from(out)).stderr(Stdio::from(err));
    clean_env(&mut cmd);
    outside_appimage(&mut cmd);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000);
    }
    let mut child = cmd.spawn().map_err(|e| format!("{}: {e}", cli.display()))?;
    let start = std::time::Instant::now();
    let status = loop {
        match child.try_wait().map_err(|e| e.to_string())? {
            Some(s) => break s,
            None if start.elapsed() > timeout => {
                let _ = child.kill();
                let _ = child.wait();
                return Err(format!("kicad-cli took longer than {} s and was stopped", timeout.as_secs()));
            }
            None => std::thread::sleep(std::time::Duration::from_millis(100)),
        }
    };
    if !status.success() {
        let text = std::fs::read_to_string(&log).unwrap_or_default();
        let tail: Vec<&str> = text.lines().filter(|l| !l.starts_with("Fontconfig")).rev().take(4).collect();
        return Err(format!("kicad-cli failed: {}", tail.into_iter().rev().collect::<Vec<_>>().join(" ")));
    }
    Ok(())
}

/// Run KiCad's electrical (`erc`) or design (`drc`) rules check on a project and
/// return its JSON report. `files` is the project as the page has it (design files
/// only, written to a temporary folder that is deleted afterwards); `target` is the
/// schematic (erc) or board (drc) to check, one of `files`.
#[tauri::command]
pub async fn kicad_check(app: tauri::AppHandle, files: Vec<ProjectFile>, kind: String, target: String) -> Result<String, String> {
    let program = linked_program(&app)?;
    check_with(program, files, kind, target).await
}

async fn check_with(program: String, files: Vec<ProjectFile>, kind: String, target: String) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let ext = match kind.as_str() {
            "erc" => "kicad_sch",
            "drc" => "kicad_pcb",
            _ => return Err(format!("Unknown check {kind}")),
        };
        let target_rel = safe_rel(&target)?;
        if !target_rel.extension().is_some_and(|e| e.eq_ignore_ascii_case(ext)) || !files.iter().any(|f| f.path == target) {
            return Err(format!("{target}: not a .{ext} file of this project"));
        }
        let cli = cli_of(&program)?;
        let work = Scratch::with_files(&files)?;
        let target_name = target_rel.to_string_lossy().into_owned();
        let args: Vec<&str> = if kind == "erc" {
            vec!["sch", "erc", "--format", "json", "--severity-all", "-o", "kivi-report.json", &target_name]
        } else {
            vec!["pcb", "drc", "--format", "json", "--severity-all", "--schematic-parity", "-o", "kivi-report.json", &target_name]
        };
        run_cli(&cli, &args, work.dir(), CLI_TIMEOUT)?;
        read_report(&work.dir().join("kivi-report.json"))
    })
    .await
    .map_err(|e| e.to_string())?
}

/// A report, at most 64 MB (a board with huge numbers of violations is still far below).
fn read_report(path: &Path) -> Result<String, String> {
    use std::io::Read;
    let f = std::fs::File::open(path).map_err(|_| "kicad-cli wrote no report".to_string())?;
    let mut text = String::new();
    f.take(64 * 1024 * 1024 + 1).read_to_string(&mut text).map_err(|e| format!("The report couldn't be read: {e}"))?;
    if text.len() > 64 * 1024 * 1024 {
        return Err("The report is too large".into());
    }
    Ok(text)
}

/// The AppImage's launcher points GTK, GIO and XDG_DATA_DIRS into the image
/// (`$APPDIR/usr/…`). KiCad must start with the system's own, so those entries
/// are dropped from what the child inherits (and KiVi's own GTK_USE_PORTAL, picker.rs).
fn outside_appimage(cmd: &mut Command) {
    crate::picker::clean_child_env(cmd);
    let Some(appdir) = std::env::var("APPDIR").ok().filter(|d| !d.is_empty()) else { return };
    for (k, v) in appimage_env_fixes(&appdir, std::env::vars()) {
        match v {
            Some(v) => cmd.env(k, v),
            None => cmd.env_remove(k),
        };
    }
}

/// Variables to change (Some) or remove (None) so nothing points into `appdir`.
fn appimage_env_fixes(appdir: &str, env: impl Iterator<Item = (String, String)>) -> Vec<(String, Option<String>)> {
    let mut fixes = Vec::new();
    for (k, v) in env {
        // The launcher always sets GTK_THEME to Adwaita:dark or :light (the desktop's colour
        // scheme); KiCad should get the desktop's own theme instead.
        let launcher_theme = k == "GTK_THEME" && matches!(v.as_str(), "" | "Adwaita:dark" | "Adwaita:light");
        if matches!(k.as_str(), "APPDIR" | "APPIMAGE" | "ARGV0" | "OWD") || launcher_theme {
            fixes.push((k, None));
        } else if v.contains(appdir) {
            let kept: Vec<&str> = v.split(':').filter(|p| !p.is_empty() && !p.contains(appdir)).collect();
            fixes.push((k, (!kept.is_empty()).then(|| kept.join(":"))));
        }
    }
    fixes
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("kivi-kicad-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    /// An installation like Linux's /usr: bin/kicad, bin/kicad-cli, share/kicad/3dmodels.
    #[cfg(unix)]
    fn fake_install(name: &str) -> PathBuf {
        use std::os::unix::fs::PermissionsExt;
        let prefix = temp(name);
        std::fs::create_dir_all(prefix.join("bin")).unwrap();
        std::fs::create_dir_all(prefix.join("share/kicad/3dmodels")).unwrap();
        std::fs::write(prefix.join("bin/kicad"), "#!/bin/sh\n").unwrap();
        std::fs::write(prefix.join("bin/kicad-cli"), "#!/bin/sh\necho 10.0.6\n").unwrap();
        for f in ["bin/kicad", "bin/kicad-cli"] {
            std::fs::set_permissions(prefix.join(f), std::fs::Permissions::from_mode(0o755)).unwrap();
        }
        prefix
    }

    #[cfg(unix)]
    #[test]
    fn finds_the_program_version_and_model_folders() {
        let prefix = fake_install("install");
        let program = prefix.join("bin/kicad");
        assert_eq!(find_program(&prefix), Some(program.clone()));
        assert_eq!(find_program(&prefix.join("bin")), Some(program.clone()));
        assert_eq!(find_program(&program), Some(program.clone()));
        assert_eq!(find_program(&prefix.join("share")), None);
        assert_eq!(version(&program).unwrap(), "10.0.6");

        // KiCad's settings: one changed library path, one variable of the user's own,
        // and one that doesn't exist (dropped).
        let config = temp("config");
        let docs = temp("docs");
        std::fs::create_dir_all(docs.join("3rdparty")).unwrap();
        let mine = temp("mine");
        let json = serde_json::json!({ "environment": { "vars": {
            "MY_MODELS": mine.to_string_lossy(), "GONE": "/nonexistent/kivi", "REL": "${KIPRJMOD}/x" } } });
        std::fs::write(config.join("kicad_common.json"), json.to_string()).unwrap();
        let vars = path_vars(&program, "10.0.6", Some((config.clone(), docs.clone())));
        let s = |p: PathBuf| p.to_string_lossy().into_owned();
        assert_eq!(
            vars.into_iter().collect::<Vec<_>>(),
            vec![
                ("KICAD10_3DMODEL_DIR".into(), s(prefix.join("share/kicad/3dmodels"))),
                ("KICAD10_3RD_PARTY".into(), s(docs.join("3rdparty"))),
                ("MY_MODELS".into(), s(mine.clone())),
            ]
        );
        // Unchanged settings ("vars": null) leave the defaults.
        std::fs::write(config.join("kicad_common.json"), r#"{"environment":{"vars":null}}"#).unwrap();
        assert_eq!(path_vars(&program, "10.0.6", Some((config.clone(), docs.clone()))).len(), 2);
        for d in [prefix, config, docs, mine] {
            std::fs::remove_dir_all(d).unwrap();
        }
    }

    #[cfg(unix)]
    #[test]
    fn the_linked_program_is_read_from_the_link_file_only() {
        let prefix = fake_install("link");
        let file = prefix.join("cfg/linked-kicad.json");
        assert!(program_from(&file).unwrap_err().contains("Link KiCad"));
        write_link(&file, Some(&prefix.join("bin/kicad").to_string_lossy())).unwrap();
        assert_eq!(program_from(&file).unwrap(), prefix.join("bin/kicad").to_string_lossy());
        // a file that points nowhere, or isn't ours, is refused
        std::fs::write(&file, r#"{"program":"/nonexistent/kicad"}"#).unwrap();
        assert!(program_from(&file).unwrap_err().contains("isn't there"));
        std::fs::write(&file, "garbage").unwrap();
        assert!(program_from(&file).unwrap_err().contains("Link KiCad"));
        write_link(&file, None).unwrap();
        write_link(&file, None).unwrap(); // unlinking twice is fine
        assert!(program_from(&file).is_err());
        std::fs::remove_dir_all(prefix).unwrap();
    }

    #[test]
    fn the_library_stamp_follows_the_global_tables() {
        let dir = temp("stamp");
        let none = library_stamp("10.0.6", Some(&dir));
        assert_eq!(none, "10.0.6|sym-lib-table=-|fp-lib-table=-|kicad_common.json=-");
        std::fs::write(dir.join("sym-lib-table"), "(sym_lib_table)").unwrap();
        let one = library_stamp("10.0.6", Some(&dir));
        assert_ne!(one, none);
        std::fs::write(dir.join("sym-lib-table"), "(sym_lib_table (lib))").unwrap();
        assert_ne!(library_stamp("10.0.6", Some(&dir)), one); // a different size
        assert_eq!(library_stamp("10.0.6", None), none);
        assert_ne!(library_stamp("10.0.7", None), none);
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn references_that_leave_the_project_are_refused() {
        let sch = |v: &str| format!("(kicad_sch (sheet (property \"Sheetfile\" \"{v}\")))");
        for bad in ["/Users/me/other/secret.kicad_sch", "../other/x.kicad_sch", "sub/../../x.kicad_sch", "C:/x.kicad_sch", "${HOME}/x.kicad_sch", "~/x.kicad_sch", "${KIPRJMOD}/../x.kicad_sch"] {
            assert!(external_reference("a.kicad_sch", &sch(bad)).is_some(), "{bad}");
        }
        for ok in ["power.kicad_sch", "sheets/usb.kicad_sch", "${KIPRJMOD}/usb.kicad_sch"] {
            assert!(external_reference("a.kicad_sch", &sch(ok)).is_none(), "{ok}");
        }
        assert!(external_reference("b.kicad_pcb", "(footprint (model \"/etc/x.step\"))").is_some());
        assert!(external_reference("b.kicad_pcb", "(footprint (model \"${KICAD10_3DMODEL_DIR}/Resistor_SMD.3dshapes/R.step\"))").is_none());
        assert!(external_reference("fp-lib-table", "(fp_lib_table (lib (name x)(uri \"${HOME}/lib.pretty\")))").is_some());
        assert!(external_reference("fp-lib-table", "(fp_lib_table (lib (name x)(uri \"${KICAD10_FOOTPRINT_DIR}/Resistor_SMD.pretty\")))").is_none());
        assert!(external_reference("notes.txt", "(model \"/etc/x\")").is_none(), "only design files are read");
        let err = Scratch::with_files(&[ProjectFile { path: "a.kicad_sch".into(), text: sch("/Users/x/y.kicad_sch") }]).err().unwrap();
        assert!(err.contains("outside the project"), "{err}");
    }

    #[test]
    fn open_refuses_anything_but_a_project_file() {
        let dir = temp("open");
        std::fs::write(dir.join("board.kicad_pcb"), "").unwrap();
        assert!(open_with(&dir.join("missing/kicad").to_string_lossy(), dir.join("board.kicad_pcb").to_string_lossy().into()).is_err());
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[cfg(unix)]
    #[test]
    fn open_refuses_a_board_file_with_a_real_program() {
        let prefix = fake_install("open-board");
        std::fs::write(prefix.join("board.kicad_pcb"), "").unwrap();
        let err = open_with(&prefix.join("bin/kicad").to_string_lossy(), prefix.join("board.kicad_pcb").to_string_lossy().into()).unwrap_err();
        assert!(err.contains("not a KiCad project file"), "{err}");
        std::fs::remove_dir_all(prefix).unwrap();
    }

    #[test]
    fn appimage_entries_are_dropped_from_the_childs_environment() {
        let app = "/tmp/.mount_KiViXYZ";
        let env = [
            ("XDG_DATA_DIRS", "/tmp/.mount_KiViXYZ/usr/share:/usr/share:/usr/local/share"),
            ("GTK_PATH", "/tmp/.mount_KiViXYZ//usr/lib/gtk-3.0"),
            ("GTK_THEME", "Adwaita:dark"),
            ("APPDIR", app),
            ("HOME", "/home/me"),
        ]
        .map(|(k, v)| (k.to_string(), v.to_string()));
        assert_eq!(
            appimage_env_fixes(app, env.into_iter()),
            vec![
                ("XDG_DATA_DIRS".to_string(), Some("/usr/share:/usr/local/share".to_string())),
                ("GTK_PATH".to_string(), None),
                ("GTK_THEME".to_string(), None),
                ("APPDIR".to_string(), None),
            ]
        );
    }

    #[test]
    fn project_paths_are_checked() {
        for ok in ["a.kicad_pro", "sub/dir/b.KICAD_SCH", "fp-lib-table", "x/sym-lib-table", "r.kicad_dru"] {
            assert!(safe_rel(ok).is_ok(), "{ok}");
        }
        for bad in ["-x/a.kicad_pcb", "--help.kicad_sch", "p/-o.kicad_pcb", "CON.kicad_sch", "p/com1.kicad_pcb", "a:stream.kicad_sch", "a.kicad_sch.", "a .kicad_pcb ", "", "/etc/passwd", "../a.kicad_pcb", "a/../../b.kicad_pcb", "a//b.kicad_pcb", "./a.kicad_pcb", "C:/x.kicad_pcb", "a\\b.kicad_pcb", "notes.txt", "a.kicad_pcb.sh", "a/.kicad_x", "evil\0.kicad_pcb"] {
            assert!(safe_rel(bad).is_err(), "{bad}");
        }
    }

    #[test]
    fn scratch_writes_design_files_and_cleans_up() {
        let files = vec![
            ProjectFile { path: "p/a.kicad_pro".into(), text: "{}".into() },
            ProjectFile { path: "p/a.kicad_sch".into(), text: "(kicad_sch)".into() },
        ];
        let dir = {
            let s = Scratch::with_files(&files).unwrap();
            assert_eq!(std::fs::read_to_string(s.dir().join("p/a.kicad_sch")).unwrap(), "(kicad_sch)");
            s.dir().to_path_buf()
        };
        assert!(!dir.exists(), "temporary folder removed");
        // One bad path stops everything and leaves nothing behind.
        let before = std::fs::read_dir(std::env::temp_dir()).unwrap().filter(|e| e.as_ref().unwrap().file_name().to_string_lossy().starts_with(&format!("kivi-cli-{}-", std::process::id()))).count();
        let bad = vec![ProjectFile { path: "a.kicad_pro".into(), text: "{}".into() }, ProjectFile { path: "../x.kicad_pcb".into(), text: "".into() }];
        assert!(Scratch::with_files(&bad).is_err());
        let after = std::fs::read_dir(std::env::temp_dir()).unwrap().filter(|e| e.as_ref().unwrap().file_name().to_string_lossy().starts_with(&format!("kivi-cli-{}-", std::process::id()))).count();
        assert_eq!(before, after);
    }

    #[test]
    fn scratch_refuses_case_duplicates_and_oversize() {
        let dup = vec![ProjectFile { path: "A.kicad_pcb".into(), text: "".into() }, ProjectFile { path: "a.kicad_pcb".into(), text: "".into() }];
        assert!(Scratch::with_files(&dup).unwrap_err().contains("listed twice"));
        let many: Vec<ProjectFile> = (0..MAX_FILES + 1).map(|i| ProjectFile { path: format!("f{i}.kicad_sch"), text: String::new() }).collect();
        assert!(Scratch::with_files(&many).unwrap_err().contains("too large"));
    }

    #[cfg(unix)]
    #[test]
    fn scratch_is_private() {
        use std::os::unix::fs::PermissionsExt;
        let s = Scratch::with_files(&[ProjectFile { path: "a.kicad_pro".into(), text: "{}".into() }]).unwrap();
        assert_eq!(std::fs::metadata(s.dir()).unwrap().permissions().mode() & 0o777, 0o700);
    }

    #[cfg(unix)]
    #[test]
    fn the_child_environment_is_an_allowlist() {
        use std::os::unix::fs::PermissionsExt;
        let dir = temp("env");
        let sh = dir.join("env.sh");
        std::fs::write(&sh, "#!/bin/sh\nenv > out.txt\n").unwrap();
        std::fs::set_permissions(&sh, std::fs::Permissions::from_mode(0o755)).unwrap();
        std::env::set_var("SSH_AUTH_SOCK", "/tmp/secret-sock");
        std::env::set_var("AWS_ACCESS_KEY_ID", "AKIAEXAMPLE");
        std::env::set_var("KICAD9_3DMODEL_DIR", "/opt/models");
        run_cli(&sh, &[], &dir, std::time::Duration::from_secs(5)).unwrap();
        let out = std::fs::read_to_string(dir.join("out.txt")).unwrap();
        assert!(!out.contains("SSH_AUTH_SOCK") && !out.contains("AKIAEXAMPLE"), "{out}");
        assert!(out.contains("KICAD9_3DMODEL_DIR=/opt/models") && out.contains("PATH="));
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[cfg(unix)]
    #[test]
    fn a_slow_cli_is_stopped_and_a_failing_one_reports() {
        use std::os::unix::fs::PermissionsExt;
        let dir = temp("cli");
        let slow = dir.join("slow");
        std::fs::write(&slow, "#!/bin/sh\nsleep 30\n").unwrap();
        let fail = dir.join("fail");
        std::fs::write(&fail, "#!/bin/sh\necho 'Fontconfig warning'\necho 'bad board' >&2\nexit 3\n").unwrap();
        for f in [&slow, &fail] {
            std::fs::set_permissions(f, std::fs::Permissions::from_mode(0o755)).unwrap();
        }
        let err = run_cli(&slow, &[], &dir, std::time::Duration::from_millis(300)).unwrap_err();
        assert!(err.contains("was stopped"), "{err}");
        let err = run_cli(&fail, &[], &dir, std::time::Duration::from_secs(5)).unwrap_err();
        assert!(err.contains("bad board") && !err.contains("Fontconfig"), "{err}");
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn check_refuses_other_files_and_kinds() {
        let files = || vec![ProjectFile { path: "a.kicad_sch".into(), text: "".into() }];
        let run = |kind: &str, target: &str| tauri::async_runtime::block_on(check_with("/nonexistent".into(), files(), kind.into(), target.into()));
        assert!(run("lint", "a.kicad_sch").unwrap_err().contains("Unknown check"));
        assert!(run("drc", "a.kicad_sch").unwrap_err().contains("not a .kicad_pcb"));
        assert!(run("erc", "../a.kicad_sch").is_err());
        assert!(run("erc", "b.kicad_sch").unwrap_err().contains("not a .kicad_sch file of this project"));
    }

    /// Real kicad-cli on a demo project:
    /// KIVI_TEST_KICAD=/Applications/KiCad cargo test --lib -- --ignored real_kicad_checks
    #[test]
    #[ignore]
    fn real_kicad_checks() {
        let kicad = std::env::var("KIVI_TEST_KICAD").expect("KIVI_TEST_KICAD");
        let demo = Path::new(env!("CARGO_MANIFEST_DIR")).join("../tests/kicad-demos/pic_programmer");
        let read = |n: &str| ProjectFile { path: n.into(), text: std::fs::read_to_string(demo.join(n)).unwrap() };
        let files = || vec![read("pic_programmer.kicad_pro"), read("pic_programmer.kicad_sch"), read("pic_programmer.kicad_pcb")];
        let erc = tauri::async_runtime::block_on(check_with(kicad.clone(), files(), "erc".into(), "pic_programmer.kicad_sch".into())).unwrap();
        assert!(serde_json::from_str::<Value>(&erc).unwrap()["sheets"].is_array());
        let drc = tauri::async_runtime::block_on(check_with(kicad, files(), "drc".into(), "pic_programmer.kicad_pcb".into())).unwrap();
        assert!(serde_json::from_str::<Value>(&drc).unwrap()["violations"].is_array());
    }

    /// The KiCad installed on this machine, if any: `cargo test -- --ignored installed_kicad --nocapture`.
    #[test]
    #[ignore]
    fn installed_kicad() {
        let prefix = if cfg!(windows) { r"C:\Program Files\KiCad\10.0" } else { "/usr" };
        let info = tauri::async_runtime::block_on(kicad_inspect(prefix.into())).unwrap();
        println!("{info:#?}");
        assert!(info.vars.keys().any(|k| k.ends_with("_3DMODEL_DIR")));
    }

    /// Starts the installed KiCad on $KIVI_TEST_PROJECT and leaves it running, for a
    /// script to check (run it in the AppImage's environment to test outside_appimage).
    #[test]
    #[ignore]
    fn opens_installed_kicad() {
        let project = std::env::var("KIVI_TEST_PROJECT").expect("KIVI_TEST_PROJECT");
        open_with("/usr/bin/kicad", project).unwrap();
    }
}

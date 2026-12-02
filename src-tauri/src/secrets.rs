//! Sign-in tokens in the operating system's credential store (macOS Keychain,
//! Windows Credential Manager, Linux Secret Service) instead of the WebView's
//! localStorage, which anything that can read the app's data folder can read.
//!
//! One store item per account: service `app.kivi.desktop` (the bundle
//! identifier), account name `<forge>` or `<forge>:<login>` (validated), value
//! the JSON string the page builds ({token, refreshToken, same}). A write only
//! ever touches its own item, so two KiVi processes (an installed app and a
//! test build, or `open -n`) can't overwrite each other's accounts and one bad
//! item can't take the others with it.
//!
//! Each item is read from the store at most once per run and cached in the
//! process (all windows share it); `secret_set` / `secret_delete` update the
//! cache. The page asks only for the active account at start and for a saved
//! account when the user switches to it, so after an update macOS asks once at
//! start and once per other account on its first switch.
//!
//! This module never parses a value, never logs one and never puts one in an
//! error, and `secrets-changed` carries only the account name. Everything runs
//! on a blocking thread: the stores can prompt the user (macOS) or wait for the
//! keyring daemon (Linux); a slow answer is not a failure here and nothing
//! reads again while a read is pending (the lock is held).

use serde::Serialize;
use std::collections::HashMap;
use std::sync::Mutex;
use tauri::{AppHandle, Emitter};

/// The credential-store service name when the app's identifier isn't known yet (tests).
const DEFAULT_SERVICE: &str = "app.kivi.desktop";
static SERVICE_NAME: std::sync::OnceLock<String> = std::sync::OnceLock::new();

/// Use the app's bundle identifier as the store's service name (called once at start-up). A build with its own
/// identifier (a test build next to the installed app) then has its own items and never reads or overwrites the
/// installed app's tokens.
pub(crate) fn init_service(identifier: &str) {
    let _ = SERVICE_NAME.set(identifier.to_string());
}

fn service() -> &'static str {
    SERVICE_NAME.get().map_or(DEFAULT_SERVICE, String::as_str)
}
/// An item that is only ever read, to find out whether the store answers at all.
const PROBE: &str = "__probe";
/// The forges KiVi signs in to (the same ids as src/forge/*.js).
const FORGES: &[&str] = &["github", "gitlab"];
/// Windows Credential Manager keeps 2560 bytes per item and the keyring crate stores UTF-16: 1280 units.
const MAX_UNITS_WINDOWS: usize = 1280;
const MAX_VALUE: usize = 16 * 1024;

/// A credential store: the real one, or an in-memory one for tests.
pub(crate) trait Store {
    fn get(&self, account: &str) -> Result<Option<String>, String>;
    fn set(&self, account: &str, value: &str) -> Result<(), String>;
    fn delete(&self, account: &str) -> Result<(), String>;
}

/// Distributor API keys (BOM sourcing): `sourcing:<provider>`. Written and removed through
/// `secret_set` / `secret_delete`, read only by Rust (`get_internal`), never handed to the page.
pub(crate) const SOURCING_ACCOUNTS: &[&str] = &["sourcing:mouser", "sourcing:digikey"];

/// Only `<forge>` or `<forge>:<login>` for a known forge and a plausible login
/// (GitHub: letters, digits, `-`; GitLab adds `_` and `.`), or one of
/// `SOURCING_ACCOUNTS`, so nothing else is ever used as a store key.
pub(crate) fn check_account(account: &str) -> Result<(), String> {
    if SOURCING_ACCOUNTS.contains(&account) {
        return Ok(());
    }
    let (forge, login) = match account.split_once(':') {
        Some((f, l)) => (f, Some(l)),
        None => (account, None),
    };
    if !FORGES.contains(&forge) {
        return Err("unknown forge".into());
    }
    if let Some(l) = login {
        let ok = !l.is_empty()
            && l.len() <= 255
            && l.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_' || c == '.')
            && (forge == "gitlab" || (l.len() <= 39 && !l.contains('.') && !l.starts_with(['-', '_']) && !l.ends_with('-')));
        if !ok {
            return Err("not a valid account name".into());
        }
    }
    Ok(())
}

/// Whether `value` fits an item on this OS (`windows`: UTF-16 units); a refused value stays in settings on the page side.
pub(crate) fn fits(value: &str, windows: bool) -> bool {
    value.len() <= MAX_VALUE && (!windows || value.encode_utf16().count() <= MAX_UNITS_WINDOWS)
}

fn check_value(value: &str) -> Result<(), String> {
    if !fits(value, cfg!(windows)) {
        return Err("value too large for this credential store".into());
    }
    Ok(())
}

/// Messages from the OS stores don't carry the value; they're still cut to one line.
fn scrub(e: impl std::fmt::Display) -> String {
    let m = e.to_string();
    m.lines().next().unwrap_or("credential store error").chars().take(200).collect()
}

struct Os;

impl Os {
    fn entry(account: &str) -> Result<keyring::Entry, String> {
        keyring::Entry::new(service(), account).map_err(scrub)
    }
}

impl Store for Os {
    fn get(&self, account: &str) -> Result<Option<String>, String> {
        match Self::entry(account)?.get_password() {
            Ok(v) => Ok(Some(v)),
            Err(keyring::Error::NoEntry) => Ok(None),
            Err(e) => Err(scrub(e)),
        }
    }
    fn set(&self, account: &str, value: &str) -> Result<(), String> {
        Self::entry(account)?.set_password(value).map_err(scrub)
    }
    fn delete(&self, account: &str) -> Result<(), String> {
        match Self::entry(account)?.delete_credential() {
            Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
            Err(e) => Err(scrub(e)),
        }
    }
}

#[derive(Serialize, Clone, Debug, PartialEq)]
pub struct Status {
    pub available: bool,
    pub backend: String,
    pub error: Option<String>,
}

/// What this process knows of the store.
#[derive(Default)]
pub(crate) struct Vault {
    /// account name → value, or None when the store has no such item. Present = already read (or written) this run.
    cache: HashMap<String, Option<String>>,
    status: Option<Status>,
}

/// Whether the store can be reached at all: reading an item that is never written answers "there is none" without error.
/// Writing isn't probed (that would add a throwaway item); a refused write is reported by `set` and the page keeps the token in settings.
pub(crate) fn status_of(store: &dyn Store, vault: &mut Vault, backend: &str) -> Status {
    if let Some(s) = vault.status.as_ref().filter(|s| s.available) {
        return s.clone();
    }
    let probe = store.get(PROBE);
    let s = Status { available: probe.is_ok(), backend: backend.into(), error: probe.err() };
    vault.status = Some(s.clone());
    s
}

/// The values of `accounts` that exist. An item not read yet this run is read now (once); the rest comes from memory.
pub(crate) fn get_many(store: &dyn Store, vault: &mut Vault, accounts: &[String]) -> Result<HashMap<String, String>, String> {
    for a in accounts {
        check_account(a)?;
        if SOURCING_ACCOUNTS.contains(&a.as_str()) {
            return Err("that item is not readable from the page".into());
        }
    }
    let mut out = HashMap::new();
    for a in accounts {
        if !vault.cache.contains_key(a) {
            let v = store.get(a)?;
            vault.cache.insert(a.clone(), v);
        }
        if let Some(Some(v)) = vault.cache.get(a) {
            out.insert(a.clone(), v.clone());
        }
    }
    Ok(out)
}

/// One item's value for Rust code that uses it itself (distributor keys): same cache and one read per run as `get_many`.
pub(crate) fn get_internal(store: &dyn Store, vault: &mut Vault, account: &str) -> Result<Option<String>, String> {
    check_account(account)?;
    if !vault.cache.contains_key(account) {
        let v = store.get(account)?;
        vault.cache.insert(account.to_string(), v);
    }
    Ok(vault.cache.get(account).cloned().flatten())
}

/// The value of a stored item, for use inside Rust only (never returned to the page).
pub(crate) fn secret_get_internal(account: &str) -> Result<Option<String>, String> {
    with_vault(|os, v| get_internal(os, v, account))
}

/// Write one account's item and nothing else.
pub(crate) fn set(store: &dyn Store, vault: &mut Vault, account: &str, value: &str) -> Result<(), String> {
    check_account(account)?;
    check_value(value)?;
    store.set(account, value)?; // the cache only changes once the store took it
    vault.cache.insert(account.to_string(), Some(value.to_string()));
    Ok(())
}

pub(crate) fn delete(store: &dyn Store, vault: &mut Vault, account: &str) -> Result<(), String> {
    check_account(account)?;
    store.delete(account)?;
    vault.cache.insert(account.to_string(), None);
    Ok(())
}

fn backend() -> &'static str {
    if cfg!(target_os = "macos") {
        "macOS Keychain"
    } else if cfg!(target_os = "windows") {
        "Windows Credential Manager"
    } else {
        "Secret Service"
    }
}

/// Shared by every window; held across the store calls on purpose (one prompt, one read, never a second read while one is pending).
static VAULT: Mutex<Option<Vault>> = Mutex::new(None);

fn with_vault<T>(f: impl FnOnce(&Os, &mut Vault) -> T) -> T {
    let mut guard = VAULT.lock().unwrap_or_else(|e| e.into_inner());
    f(&Os, guard.get_or_insert_with(Vault::default))
}

#[tauri::command]
pub async fn secret_status() -> Result<Status, String> {
    tauri::async_runtime::spawn_blocking(|| with_vault(|os, v| status_of(os, v, backend()))).await.map_err(scrub)
}

/// The stored values of `accounts` that exist: account name → value. Items not read yet this run are read now; later calls are
/// answered from memory.
#[tauri::command]
pub async fn secret_get_many(accounts: Vec<String>) -> Result<HashMap<String, String>, String> {
    tauri::async_runtime::spawn_blocking(move || with_vault(|os, v| get_many(os, v, &accounts))).await.map_err(scrub)?
}

#[tauri::command]
pub async fn secret_set(app: AppHandle, account: String, value: String) -> Result<(), String> {
    let a = account.clone();
    tauri::async_runtime::spawn_blocking(move || with_vault(|os, v| set(os, v, &a, &value))).await.map_err(scrub)??;
    let _ = app.emit("secrets-changed", serde_json::json!({ "account": account }));
    Ok(())
}

#[tauri::command]
pub async fn secret_delete(app: AppHandle, account: String) -> Result<(), String> {
    let a = account.clone();
    tauri::async_runtime::spawn_blocking(move || with_vault(|os, v| delete(os, v, &a))).await.map_err(scrub)??;
    let _ = app.emit("secrets-changed", serde_json::json!({ "account": account }));
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::{Cell, RefCell};

    #[derive(Default)]
    struct Mem {
        items: RefCell<HashMap<String, String>>,
        reads: Cell<usize>,
        fail_set: RefCell<Vec<String>>,
    }
    impl Store for Mem {
        fn get(&self, a: &str) -> Result<Option<String>, String> {
            self.reads.set(self.reads.get() + 1);
            Ok(self.items.borrow().get(a).cloned())
        }
        fn set(&self, a: &str, v: &str) -> Result<(), String> {
            if self.fail_set.borrow().iter().any(|n| n == a) {
                return Err("denied".into());
            }
            self.items.borrow_mut().insert(a.into(), v.into());
            Ok(())
        }
        fn delete(&self, a: &str) -> Result<(), String> {
            self.items.borrow_mut().remove(a);
            Ok(())
        }
    }
    struct Broken;
    impl Store for Broken {
        fn get(&self, _: &str) -> Result<Option<String>, String> {
            Err("no daemon".into())
        }
        fn set(&self, _: &str, _: &str) -> Result<(), String> {
            Err("no daemon".into())
        }
        fn delete(&self, _: &str) -> Result<(), String> {
            Err("no daemon".into())
        }
    }
    fn names(v: &[&str]) -> Vec<String> {
        v.iter().map(|s| s.to_string()).collect()
    }
    fn keys(m: &Mem) -> Vec<String> {
        let mut k: Vec<String> = m.items.borrow().keys().cloned().collect();
        k.sort();
        k
    }

    #[test]
    fn one_item_per_account_and_a_write_touches_only_its_own() {
        let m = Mem::default();
        let mut v = Vault::default();
        set(&m, &mut v, "github", "{\"a\":1}").unwrap();
        set(&m, &mut v, "github:me", "{\"b\":2}").unwrap();
        assert_eq!(keys(&m), vec!["github", "github:me"]);
        set(&m, &mut v, "github", "{\"a\":3}").unwrap();
        assert_eq!(m.items.borrow()["github:me"], "{\"b\":2}", "another account's item is never rewritten");
        delete(&m, &mut v, "github").unwrap();
        delete(&m, &mut v, "github").unwrap(); // already gone is fine
        assert_eq!(keys(&m), vec!["github:me"]);
        assert!(get_many(&m, &mut v, &names(&["github"])).unwrap().is_empty());
        assert_eq!(get_many(&m, &mut v, &names(&["github:me"])).unwrap()["github:me"], "{\"b\":2}");
    }

    #[test]
    fn each_item_is_read_at_most_once_and_only_when_asked_for() {
        let m = Mem::default();
        m.items.borrow_mut().insert("github".into(), "a".into());
        m.items.borrow_mut().insert("github:b".into(), "b".into());
        let mut v = Vault::default();
        for _ in 0..20 {
            assert_eq!(get_many(&m, &mut v, &names(&["github"])).unwrap()["github"], "a");
        }
        assert_eq!(m.reads.get(), 1);
        assert!(!v.cache.contains_key("github:b"), "a saved account isn't read until it's needed");
        assert_eq!(get_many(&m, &mut v, &names(&["github:b"])).unwrap()["github:b"], "b");
        get_many(&m, &mut v, &names(&["github", "github:b"])).unwrap();
        assert_eq!(m.reads.get(), 2, "one more read for the account switched to, none after");
        set(&m, &mut v, "github", "a2").unwrap();
        delete(&m, &mut v, "github:b").unwrap();
        assert_eq!(get_many(&m, &mut v, &names(&["github", "github:b"])).unwrap().len(), 1);
        assert_eq!(m.reads.get(), 2, "set and delete update the cache");
    }

    #[test]
    fn a_missing_item_is_remembered_as_missing() {
        let m = Mem::default();
        let mut v = Vault::default();
        get_many(&m, &mut v, &names(&["gitlab"])).unwrap();
        let before = m.reads.get();
        get_many(&m, &mut v, &names(&["gitlab"])).unwrap();
        assert_eq!(m.reads.get(), before);
    }

    #[test]
    fn a_refused_write_is_not_claimed_by_the_cache() {
        let m = Mem::default();
        let mut v = Vault::default();
        set(&m, &mut v, "github", "one").unwrap();
        m.fail_set.borrow_mut().push("github".into());
        assert!(set(&m, &mut v, "github", "two").is_err());
        assert_eq!(get_many(&m, &mut v, &names(&["github"])).unwrap()["github"], "one", "the cache still matches the store");
    }

    #[test]
    fn only_known_forges_and_plausible_logins() {
        for ok in ["github", "gitlab", "github:alice", "github:a-b-1", "github:name_corp", "gitlab:first.last_x", "gitlab:_x"] {
            assert!(check_account(ok).is_ok(), "{ok}");
        }
        for bad in ["", "bitbucket", "github:", "github:-x", "github:_x", "github:a-", "github:a.b", "github:a b", "github:../x", "github:a:b", "gitlab:a/b", "GitHub", ":x", "accounts"] {
            assert!(check_account(bad).is_err(), "{bad}");
        }
        assert!(check_account(&format!("github:{}", "a".repeat(40))).is_err());
        let m = Mem::default();
        let mut v = Vault::default();
        assert!(set(&m, &mut v, "other", "x").is_err());
        assert!(get_many(&m, &mut v, &names(&["nope"])).is_err());
        assert!(delete(&m, &mut v, "nope").is_err());
        assert!(m.items.borrow().is_empty());
    }

    #[test]
    fn real_size_tokens_fit_every_store() {
        // What the page stores for an account: the 40-character access token, the 80-character refresh token and a marker.
        let value = format!(r#"{{"token":"ghu_{}","refreshToken":"ghr_{}","same":true}}"#, "a".repeat(36), "b".repeat(76));
        assert!(fits(&value, true), "{} UTF-16 units against the Windows limit of {MAX_UNITS_WINDOWS}", value.encode_utf16().count());
        assert!(value.encode_utf16().count() * 2 <= 2560, "within the 2560-byte blob of Windows Credential Manager");
        assert!(!fits(&"x".repeat(MAX_UNITS_WINDOWS + 1), true), "an oversize value is refused on Windows");
        assert!(fits(&"x".repeat(MAX_UNITS_WINDOWS + 1), false));
        assert!(!fits(&"x".repeat(MAX_VALUE + 1), false));
    }

    #[test]
    fn status_reads_once_and_reports_a_broken_store() {
        let m = Mem::default();
        let mut v = Vault::default();
        assert!(status_of(&m, &mut v, "mem").available);
        status_of(&m, &mut v, "mem");
        assert_eq!(m.reads.get(), 1, "a working store is probed once");
        assert!(m.items.borrow().is_empty(), "no throwaway item is left behind");
        let mut v = Vault::default();
        let s = status_of(&Broken, &mut v, "broken");
        assert!(!s.available && s.error.as_deref() == Some("no daemon"));
    }

    #[test]
    fn distributor_keys_are_stored_but_never_readable_from_the_page() {
        let m = Mem::default();
        let mut v = Vault::default();
        set(&m, &mut v, "sourcing:mouser", "key").unwrap();
        set(&m, &mut v, "sourcing:digikey", "{}").unwrap();
        assert!(set(&m, &mut v, "sourcing:other", "x").is_err());
        assert!(get_many(&m, &mut v, &names(&["sourcing:mouser"])).is_err(), "the page can't ask for a key");
        assert_eq!(get_internal(&m, &mut v, "sourcing:mouser").unwrap().as_deref(), Some("key"));
        assert_eq!(get_internal(&m, &mut v, "sourcing:mouser").unwrap().as_deref(), Some("key"));
        assert_eq!(m.reads.get(), 0, "set filled the cache");
        delete(&m, &mut v, "sourcing:mouser").unwrap();
        assert_eq!(get_internal(&m, &mut v, "sourcing:mouser").unwrap(), None);
        assert!(get_internal(&m, &mut v, "github:../x").is_err());
    }

    #[test]
    fn errors_never_hold_the_value() {
        let secret = "ghu_SECRETVALUE";
        let mut v = Vault::default();
        let e = set(&Broken, &mut v, "github", secret).unwrap_err();
        assert!(!e.contains(secret));
        assert!(!scrub(format!("bad\nsecond line {secret}")).contains(secret));
    }
}

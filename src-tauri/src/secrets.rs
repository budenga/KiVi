//! Sign-in tokens in the operating system's credential store (macOS Keychain,
//! Windows Credential Manager, Linux Secret Service) instead of the WebView's
//! localStorage, which anything that can read the app's data folder can read.
//!
//! ONE store item holds every account: service `app.kivi.desktop` (the bundle
//! identifier), account name `accounts`, value a JSON map from the account name
//! (`<forge>` or `<forge>:<login>`, validated) to the JSON string the page
//! builds ({token, authToken, refreshToken}). One item means one macOS
//! keychain prompt per update instead of one per account, and the whole map is
//! cached in this process: it is read from the store at most once per run (all
//! windows share it) and `secret_set` / `secret_delete` read-modify-write it
//! under the same lock, so page loads never reach the keychain again.
//!
//! Earlier versions kept one item per account (named like the map keys): they
//! are read once when the combined item doesn't exist yet, copied into it, and
//! deleted only after that write succeeded (if it fails they stay, nothing is
//! lost, and they are deleted after the next successful write).
//!
//! This module never parses, logs or returns a value in an error, and
//! `secrets-changed` carries only the account name. Everything runs on a
//! blocking thread: the stores can prompt the user (macOS) or wait for the
//! keyring daemon (Linux), and a slow answer is never treated as a failure
//! here, so a pending prompt is not answered with a second read.

use serde::Serialize;
use std::collections::{BTreeMap, HashMap};
use std::sync::Mutex;
use tauri::{AppHandle, Emitter};

const SERVICE: &str = "app.kivi.desktop";
/// The one store item that holds every account.
const COMBINED: &str = "accounts";
/// The forges KiVi signs in to (the same ids as src/forge/*.js).
const FORGES: &[&str] = &["github", "gitlab"];
const MAX_VALUE: usize = 16 * 1024;
/// Windows Credential Manager takes about 1280 UTF-16 characters per item; elsewhere the limit is generous.
#[cfg(windows)]
const MAX_COMBINED: usize = 1200;
#[cfg(not(windows))]
const MAX_COMBINED: usize = 64 * 1024;

/// A credential store: the real one, or an in-memory one for tests.
pub(crate) trait Store {
    fn get(&self, account: &str) -> Result<Option<String>, String>;
    fn set(&self, account: &str, value: &str) -> Result<(), String>;
    fn delete(&self, account: &str) -> Result<(), String>;
}

/// Only `<forge>` or `<forge>:<login>` for a known forge and a plausible login
/// (GitHub: letters, digits, `-`; GitLab adds `_` and `.`), so nothing else is
/// ever used as a store key.
pub(crate) fn check_account(account: &str) -> Result<(), String> {
    let (forge, login) = match account.split_once(':') {
        Some((f, l)) => (f, Some(l)),
        None => (account, None),
    };
    if !FORGES.contains(&forge) {
        return Err("unknown forge".into()); // also keeps COMBINED ("accounts") out of the account names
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

fn check_value(value: &str) -> Result<(), String> {
    if value.len() > MAX_VALUE {
        return Err("value too large".into());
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
        keyring::Entry::new(SERVICE, account).map_err(scrub)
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

/// What this process knows of the store: the accounts (once read), items of earlier versions still to delete, and the probe's answer.
#[derive(Default)]
pub(crate) struct Vault {
    map: Option<BTreeMap<String, String>>,
    old: Vec<String>,
    status: Option<Status>,
}

/// Whether the store can be reached at all: reading the combined item answers "there is one" or "there is none" without error.
/// Writing is not probed (that would add a throwaway item); a failing write is reported by `set` and the page keeps the token in settings.
pub(crate) fn status_of(store: &dyn Store, vault: &mut Vault, backend: &str) -> Status {
    if let Some(s) = vault.status.as_ref().filter(|s| s.available) {
        return s.clone();
    }
    let probe = store.get(COMBINED);
    let s = Status { available: probe.is_ok(), backend: backend.into(), error: probe.err() };
    vault.status = Some(s.clone());
    s
}

fn parse_map(text: &str) -> Result<BTreeMap<String, String>, String> {
    // The error text of a parse can quote the input: say nothing about it.
    serde_json::from_str(text).map_err(|_| "the credential store item is unreadable".to_string())
}

/// Read the accounts from the store once. `candidates` are account names of earlier per-account items to migrate if no combined item exists.
fn load<'a>(store: &dyn Store, vault: &'a mut Vault, candidates: &[String]) -> Result<&'a mut BTreeMap<String, String>, String> {
    if vault.map.is_none() {
        let map = match store.get(COMBINED)? {
            Some(text) => parse_map(&text)?,
            None => {
                let mut map = BTreeMap::new();
                for name in candidates {
                    check_account(name)?;
                    if let Some(v) = store.get(name)? {
                        map.insert(name.clone(), v);
                        vault.old.push(name.clone());
                    }
                }
                map
            }
        };
        vault.map = Some(map);
        if !vault.old.is_empty() {
            // Copy into the combined item now; a failure leaves the old items alone and is retried by the next write.
            let _ = flush(store, vault);
        }
    }
    Ok(vault.map.as_mut().expect("loaded above"))
}

/// Write the cached map as the combined item, then delete the items of earlier versions (only after the write succeeded).
fn flush(store: &dyn Store, vault: &mut Vault) -> Result<(), String> {
    let map = vault.map.as_ref().ok_or("not loaded")?;
    if map.is_empty() {
        store.delete(COMBINED)?;
    } else {
        let text = serde_json::to_string(map).map_err(|_| "couldn't encode the accounts".to_string())?;
        if text.len() > MAX_COMBINED {
            return Err("too many accounts for this credential store".into());
        }
        store.set(COMBINED, &text)?;
    }
    for name in std::mem::take(&mut vault.old) {
        let _ = store.delete(&name); // the data is in the combined item: a leftover is harmless and is not retried
    }
    Ok(())
}

pub(crate) fn get_many(store: &dyn Store, vault: &mut Vault, accounts: &[String]) -> Result<HashMap<String, String>, String> {
    for a in accounts {
        check_account(a)?;
    }
    let map = load(store, vault, accounts)?;
    Ok(accounts.iter().filter_map(|a| map.get(a).map(|v| (a.clone(), v.clone()))).collect())
}

pub(crate) fn set(store: &dyn Store, vault: &mut Vault, account: &str, value: &str) -> Result<(), String> {
    check_account(account)?;
    check_value(value)?;
    let previous = load(store, vault, &[])?.insert(account.to_string(), value.to_string());
    if let Err(e) = flush(store, vault) {
        // The store didn't take it: the cache must not claim it did.
        let map = vault.map.as_mut().expect("loaded");
        match previous {
            Some(p) => map.insert(account.to_string(), p),
            None => map.remove(account),
        };
        return Err(e);
    }
    Ok(())
}

pub(crate) fn delete(store: &dyn Store, vault: &mut Vault, account: &str) -> Result<(), String> {
    check_account(account)?;
    let previous = load(store, vault, &[])?.remove(account);
    if previous.is_none() {
        return Ok(());
    }
    if let Err(e) = flush(store, vault) {
        vault.map.as_mut().expect("loaded").insert(account.to_string(), previous.expect("checked"));
        return Err(e);
    }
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

/// Shared by every window; held across the store calls on purpose (one prompt, one read).
static VAULT: Mutex<Option<Vault>> = Mutex::new(None);

fn with_vault<T>(f: impl FnOnce(&Os, &mut Vault) -> T) -> T {
    let mut guard = VAULT.lock().unwrap_or_else(|e| e.into_inner());
    f(&Os, guard.get_or_insert_with(Vault::default))
}

#[tauri::command]
pub async fn secret_status() -> Result<Status, String> {
    tauri::async_runtime::spawn_blocking(|| with_vault(|os, v| status_of(os, v, backend()))).await.map_err(scrub)
}

/// The stored values of `accounts` that exist: account name → value. The first call reads the store (and migrates items of earlier versions
/// named in `accounts`); later calls are answered from memory.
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
        writes: Cell<usize>,
        fail_set: Cell<bool>,
    }
    impl Store for Mem {
        fn get(&self, a: &str) -> Result<Option<String>, String> {
            self.reads.set(self.reads.get() + 1);
            Ok(self.items.borrow().get(a).cloned())
        }
        fn set(&self, a: &str, v: &str) -> Result<(), String> {
            if self.fail_set.get() {
                return Err("denied".into());
            }
            self.writes.set(self.writes.get() + 1);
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

    #[test]
    fn set_get_delete_round_trip_in_one_item() {
        let m = Mem::default();
        let mut v = Vault::default();
        set(&m, &mut v, "github", "{\"token\":\"t\"}").unwrap();
        set(&m, &mut v, "gitlab:me", "{}").unwrap();
        let got = get_many(&m, &mut v, &names(&["github", "gitlab:me", "gitlab:other"])).unwrap();
        assert_eq!(got.len(), 2);
        assert_eq!(got["github"], "{\"token\":\"t\"}");
        assert_eq!(m.items.borrow().keys().collect::<Vec<_>>(), vec!["accounts"], "every account is in the one item");
        delete(&m, &mut v, "github").unwrap();
        delete(&m, &mut v, "github").unwrap(); // already gone is fine
        assert!(get_many(&m, &mut v, &names(&["github"])).unwrap().is_empty());
        delete(&m, &mut v, "gitlab:me").unwrap();
        assert!(m.items.borrow().is_empty(), "the item goes when the last account does");
    }

    #[test]
    fn the_store_is_read_once_per_run() {
        let m = Mem::default();
        m.items.borrow_mut().insert(COMBINED.into(), r#"{"github":"a","github:b":"b"}"#.into());
        let mut v = Vault::default();
        for _ in 0..20 {
            let got = get_many(&m, &mut v, &names(&["github", "github:b"])).unwrap();
            assert_eq!(got["github:b"], "b");
        }
        assert_eq!(m.reads.get(), 1, "many page loads, one store read");
        set(&m, &mut v, "github", "a2").unwrap();
        delete(&m, &mut v, "github:b").unwrap();
        assert_eq!(get_many(&m, &mut v, &names(&["github", "github:b"])).unwrap().len(), 1);
        assert_eq!(m.reads.get(), 1, "set and delete update the cache, no more reads");
    }

    #[test]
    fn items_of_earlier_versions_are_migrated_then_deleted() {
        let m = Mem::default();
        m.items.borrow_mut().insert("github".into(), "old-a".into());
        m.items.borrow_mut().insert("github:me".into(), "old-b".into());
        let mut v = Vault::default();
        let got = get_many(&m, &mut v, &names(&["github", "github:me", "gitlab"])).unwrap();
        assert_eq!(got["github"], "old-a");
        assert_eq!(got["github:me"], "old-b");
        let items = m.items.borrow();
        assert_eq!(items.keys().collect::<Vec<_>>(), vec!["accounts"], "the per-account items are gone");
        assert!(items["accounts"].contains("old-a") && items["accounts"].contains("old-b"));
    }

    #[test]
    fn a_failed_migration_write_keeps_the_old_items_and_loses_nothing() {
        let m = Mem::default();
        m.items.borrow_mut().insert("github".into(), "old-a".into());
        m.fail_set.set(true);
        let mut v = Vault::default();
        let got = get_many(&m, &mut v, &names(&["github"])).unwrap();
        assert_eq!(got["github"], "old-a", "still served");
        assert!(m.items.borrow().contains_key("github") && !m.items.borrow().contains_key(COMBINED), "old item untouched");
        m.fail_set.set(false);
        set(&m, &mut v, "gitlab", "g").unwrap(); // the next successful write carries everything and cleans up
        let items = m.items.borrow();
        assert_eq!(items.keys().collect::<Vec<_>>(), vec!["accounts"]);
        assert!(items["accounts"].contains("old-a"));
    }

    #[test]
    fn a_failed_write_is_not_claimed_by_the_cache() {
        let m = Mem::default();
        let mut v = Vault::default();
        set(&m, &mut v, "github", "one").unwrap();
        set(&m, &mut v, "gitlab", "keep").unwrap();
        m.fail_set.set(true);
        assert!(set(&m, &mut v, "github", "two").is_err());
        assert!(set(&m, &mut v, "github:new", "x").is_err());
        assert!(delete(&m, &mut v, "gitlab").is_err());
        let got = get_many(&m, &mut v, &names(&["github", "gitlab", "github:new"])).unwrap();
        assert_eq!(got.len(), 2);
        assert_eq!(got["gitlab"], "keep");
        assert_eq!(got["github"], "one", "the cache still matches the store");
    }

    #[test]
    fn only_known_forges_and_plausible_logins() {
        for ok in ["github", "gitlab", "github:budenga", "github:a-b-1", "github:name_corp", "gitlab:first.last_x", "gitlab:_x"] {
            assert!(check_account(ok).is_ok(), "{ok}");
        }
        for bad in ["", "bitbucket", "github:", "github:-x", "github:a.b", "github:a b", "github:../x", "github:a:b", "gitlab:a/b", "GitHub", ":x", COMBINED] {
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
    fn oversize_values_are_refused() {
        let m = Mem::default();
        let mut v = Vault::default();
        assert!(set(&m, &mut v, "github", &"x".repeat(MAX_VALUE)).is_ok());
        assert!(set(&m, &mut v, "github", &"x".repeat(MAX_VALUE + 1)).is_err());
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
    fn errors_never_hold_the_value() {
        let secret = "ghu_SECRETVALUE";
        let mut v = Vault::default();
        let e = set(&Broken, &mut v, "github", secret).unwrap_err();
        assert!(!e.contains(secret));
        assert!(!scrub(format!("bad\nsecond line {secret}")).contains(secret));
        let m = Mem::default();
        m.items.borrow_mut().insert(COMBINED.into(), format!("not json {secret}"));
        let e = get_many(&m, &mut Vault::default(), &names(&["github"])).unwrap_err();
        assert!(!e.contains(secret), "a parse error doesn't quote the item");
    }
}

//! Sign-in tokens in the operating system's credential store (macOS Keychain,
//! Windows Credential Manager, Linux Secret Service) instead of the WebView's
//! localStorage, which anything that can read the app's data folder can read.
//!
//! One entry per account: service `app.kivi.desktop` (the bundle identifier),
//! account name `<forge>` or `<forge>:<login>`, value a JSON string the page
//! builds ({token, authToken, refreshToken}). This module never parses, logs
//! or returns the value in an error, and `secrets-changed` carries only the
//! account name. Everything runs on a blocking thread: the stores can prompt
//! the user (macOS) or wait for the keyring daemon (Linux).

use serde::Serialize;
use std::collections::HashMap;
use std::sync::OnceLock;
use tauri::{AppHandle, Emitter};

const SERVICE: &str = "app.kivi.desktop";
/// The forges KiVi signs in to (the same ids as src/forge/*.js).
const FORGES: &[&str] = &["github", "gitlab"];
const MAX_VALUE: usize = 16 * 1024;
const PROBE: &str = "github:__probe";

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

pub(crate) fn status_of(store: &dyn Store, backend: &str) -> Status {
    // Write, read back and delete a throwaway entry: a keyring that exists but is locked or
    // has no daemon fails here, and the page then keeps tokens where they were.
    let probe = (|| {
        store.set(PROBE, "probe")?;
        let back = store.get(PROBE)?;
        store.delete(PROBE)?;
        if back.as_deref() == Some("probe") { Ok(()) } else { Err("the credential store didn't return what was stored".to_string()) }
    })();
    Status { available: probe.is_ok(), backend: backend.into(), error: probe.err() }
}

pub(crate) fn get_many(store: &dyn Store, accounts: &[String]) -> Result<HashMap<String, String>, String> {
    let mut out = HashMap::new();
    for a in accounts {
        check_account(a)?;
        if let Some(v) = store.get(a)? {
            out.insert(a.clone(), v);
        }
    }
    Ok(out)
}

pub(crate) fn set(store: &dyn Store, account: &str, value: &str) -> Result<(), String> {
    check_account(account)?;
    check_value(value)?;
    store.set(account, value)
}

pub(crate) fn delete(store: &dyn Store, account: &str) -> Result<(), String> {
    check_account(account)?;
    store.delete(account)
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

static STATUS: OnceLock<Status> = OnceLock::new();

#[tauri::command]
pub async fn secret_status() -> Result<Status, String> {
    // Only a working store is remembered: a keyring that was locked or not running yet is tried again on the next start.
    tauri::async_runtime::spawn_blocking(|| {
        if let Some(s) = STATUS.get() {
            return s.clone();
        }
        let s = status_of(&Os, backend());
        if s.available {
            let _ = STATUS.set(s.clone());
        }
        s
    })
    .await
    .map_err(scrub)
}

/// The stored values of `accounts` that exist: account name → value.
#[tauri::command]
pub async fn secret_get_many(accounts: Vec<String>) -> Result<HashMap<String, String>, String> {
    tauri::async_runtime::spawn_blocking(move || get_many(&Os, &accounts)).await.map_err(scrub)?
}

#[tauri::command]
pub async fn secret_set(app: AppHandle, account: String, value: String) -> Result<(), String> {
    let a = account.clone();
    tauri::async_runtime::spawn_blocking(move || set(&Os, &a, &value)).await.map_err(scrub)??;
    let _ = app.emit("secrets-changed", serde_json::json!({ "account": account }));
    Ok(())
}

#[tauri::command]
pub async fn secret_delete(app: AppHandle, account: String) -> Result<(), String> {
    let a = account.clone();
    tauri::async_runtime::spawn_blocking(move || delete(&Os, &a)).await.map_err(scrub)??;
    let _ = app.emit("secrets-changed", serde_json::json!({ "account": account }));
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::RefCell;

    #[derive(Default)]
    struct Mem(RefCell<HashMap<String, String>>);
    impl Store for Mem {
        fn get(&self, a: &str) -> Result<Option<String>, String> {
            Ok(self.0.borrow().get(a).cloned())
        }
        fn set(&self, a: &str, v: &str) -> Result<(), String> {
            self.0.borrow_mut().insert(a.into(), v.into());
            Ok(())
        }
        fn delete(&self, a: &str) -> Result<(), String> {
            self.0.borrow_mut().remove(a);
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

    #[test]
    fn set_get_delete_round_trip() {
        let m = Mem::default();
        set(&m, "github", "{\"token\":\"t\"}").unwrap();
        set(&m, "gitlab:me", "{}").unwrap();
        let got = get_many(&m, &["github".into(), "gitlab:me".into(), "gitlab:other".into()]).unwrap();
        assert_eq!(got.len(), 2);
        assert_eq!(got["github"], "{\"token\":\"t\"}");
        delete(&m, "github").unwrap();
        delete(&m, "github").unwrap(); // already gone is fine
        assert!(get_many(&m, &["github".into()]).unwrap().is_empty());
    }

    #[test]
    fn only_known_forges_and_plausible_logins() {
        for ok in ["github", "gitlab", "github:budenga", "github:a-b-1", "github:name_corp", "gitlab:first.last_x", "gitlab:_x"] {
            assert!(check_account(ok).is_ok(), "{ok}");
        }
        for bad in ["", "bitbucket", "github:", "github:-x", "github:a.b", "github:a b", "github:../x", "github:a:b", "gitlab:a/b", "GitHub", ":x"] {
            assert!(check_account(bad).is_err(), "{bad}");
        }
        assert!(check_account(&format!("github:{}", "a".repeat(40))).is_err());
        let m = Mem::default();
        assert!(set(&m, "other", "x").is_err());
        assert!(get_many(&m, &["nope".into()]).is_err());
        assert!(delete(&m, "nope").is_err());
        assert!(m.0.borrow().is_empty());
    }

    #[test]
    fn oversize_values_are_refused() {
        let m = Mem::default();
        assert!(set(&m, "github", &"x".repeat(MAX_VALUE)).is_ok());
        assert!(set(&m, "github", &"x".repeat(MAX_VALUE + 1)).is_err());
    }

    #[test]
    fn status_probes_and_cleans_up() {
        let m = Mem::default();
        let s = status_of(&m, "mem");
        assert!(s.available && s.error.is_none());
        assert!(m.0.borrow().is_empty(), "the probe entry is removed");
        let s = status_of(&Broken, "broken");
        assert!(!s.available && s.error.as_deref() == Some("no daemon"));
    }

    #[test]
    fn errors_never_hold_the_value() {
        let secret = "ghu_SECRETVALUE";
        let e = set(&Broken, "github", secret).unwrap_err();
        assert!(!e.contains(secret));
        assert!(!scrub(format!("bad\nsecond line {secret}")).contains(secret));
    }
}

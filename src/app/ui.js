// Small DOM helpers shared by the tabs.

export const $ = (sel, root = document) => root.querySelector(sel);

import { unescapeKiCad } from "../text.js";

/** HTML-escape a KiCad string for display (also decodes KiCad's {slash}-style escapes). */
export function escapeHtml(s) {
  return unescapeKiCad(String(s ?? "")).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
}

/** How long ago a time (seconds since 1970) was, e.g. "3 d ago". */
export function ago(t) {
  const s = Date.now() / 1000 - t;
  for (const [n, unit] of [[86400 * 365, "y"], [86400 * 30, "mo"], [86400, "d"], [3600, "h"], [60, "min"]]) if (s >= n) return `${Math.floor(s / n)} ${unit} ago`;
  return "just now";
}

let toastTimer = 0;
export function toast(msg, error = false) {
  const el = $("#toast");
  el.textContent = msg;
  el.classList.toggle("error", !!error);
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (el.hidden = true), error ? 7000 : 2500);
}

const KEY = "kivi.settings";
let memory = null; // used when localStorage is unavailable (private mode, sandboxed frames)

// The desktop app's credential store, set once at start-up (see the end of this
// file): tokens live there, settings hold the rest of each account.
let vault = null;
/** Whether tokens are kept in the OS credential store (desktop, when it's available). */
export const tokensInKeychain = () => !!vault?.available;
/** Why the credential store isn't used (null when it is, or in a plain browser). */
export const keychainProblem = () => (vault && !vault.available ? vault.error : vault?.problem ? "refused" : null);
/** Read a saved account's secret from the credential store when it's needed (a switch); true when it's there. */
export const loadAccountSecret = async (name) => (vault?.available ? vault.load(name) : true);

/** Settings as stored (accounts without the tokens kept in the credential store). */
function rawSettings() {
  const s = readSettings();
  // The read-only web build never signs in and must never use a token another KiVi
  // left in this origin's storage (a shared host, a development server). The origin may also
  // be shared with other pages of the same account (github.io): only the schematic theme is
  // read from storage; model sources, KiCad paths and the rest stay at their defaults.
  return globalThis.__KIVI_WEB__ ? { accounts: {}, ...(s.schDark !== undefined && { schDark: s.schDark }) } : s;
}
function readSettings() {
  if (memory) return memory;
  try {
    return migrate(JSON.parse(localStorage.getItem(KEY) ?? "{}"));
  } catch {
    return {};
  }
}

function writeSettings(s) {
  try {
    localStorage.setItem(KEY, JSON.stringify(s));
    memory = null;
  } catch {
    memory = s; // settings last for this page only
  }
}

/** Settings, with the accounts' tokens joined in from the credential store. */
export function settings() {
  const s = rawSettings();
  return vault?.available ? vault.join(s) : s;
}

/**
 * Settings saved by earlier versions, in today's shape: the GitHub token
 * (`token`, `githubAuth`) moved to `accounts.github` = {token, auth}.
 */
function migrate(s) {
  if ("token" in s || "githubAuth" in s) {
    const { token, githubAuth, ...rest } = s;
    const accounts = { ...(rest.accounts ?? {}) };
    if (token && !accounts.github) accounts.github = { token, auth: githubAuth ?? null };
    s = { ...rest, accounts };
  }
  // One forge signed in at a time (the user's choice): settings from builds that
  // allowed more keep the account signed in last (the first one, if none says when).
  const ids = Object.keys(s.accounts ?? {}).filter((id) => s.accounts[id]?.token);
  if (ids.length > 1) {
    const last = ids.reduce((a, b) => ((s.accounts[b].auth?.signedInAt ?? 0) > (s.accounts[a].auth?.signedInAt ?? 0) ? b : a));
    s = { ...s, accounts: { [last]: s.accounts[last] } };
  }
  return s;
}

/** The forge id signed in to, or null (one at a time). */
export function signedInForge() {
  return Object.keys(settings().accounts ?? {}).find((id) => settings().accounts[id]?.token) ?? null;
}

/**
 * The signed-in token for a forge (a forge object or its id), or null. Fresh
 * enough for page loads; the desktop app keeps it refreshed (ensureFreshToken).
 * @param {{id: string}|string} [f]
 */
export function tokenFor(f = "github") {
  return settings().accounts?.[typeof f === "string" ? f : f.id]?.token ?? null;
}

/** Save settings; with a credential store, accounts' tokens go there and not into the stored copy. */
export function saveSettings(s) {
  writeSettings(vault?.available ? vault.strip(s) : s);
}

const CHEVRON = '<svg class="chev" width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><path d="M6 3.5l4.5 4.5L6 12.5"/></svg>';

/**
 * Turn `head` (a button) into the toggle of a collapsible section `body`.
 * Starts collapsed unless `expanded`; returns a setter.
 */
export function collapsible(head, body, expanded = false) {
  if (!head.querySelector(".chev")) head.insertAdjacentHTML("afterbegin", CHEVRON);
  head.classList.add("collapse-head");
  if (body.id) head.setAttribute("aria-controls", body.id);
  const set = (open) => {
    head.setAttribute("aria-expanded", String(open));
    body.hidden = !open;
  };
  head.addEventListener("click", () => set(head.getAttribute("aria-expanded") !== "true"));
  set(expanded);
  return set;
}

/** Natural sort for references: R2 < R10, U1A < U1B. */
export function refCompare(a, b) {
  return String(a).localeCompare(String(b), undefined, { numeric: true, sensitivity: "base" });
}

// Desktop: open the credential store before any page code runs. This module is
// imported by every page, so the top-level await here means tokens are in place
// before the first request (a plain browser, and the headless tests, skip it).
if (typeof window !== "undefined" && window.__TAURI__) {
  try {
    const { openVault } = await import("../desktop/secrets.js");
    vault = await openVault({ getRaw: rawSettings, saveRaw: writeSettings, toast }, window.__kiviKeychainLimits); // limits: a test hook
  } catch (e) {
    console.warn("credential store unavailable:", e);
  }
}

// Distributor lookups in the desktop app: the API the BOM tab and the BOM diff use
// (`attachSourcing` / `kiviDiff.sourcing`), and Settings → Sourcing (status of each
// key, Set key…, Remove, boards, currency, LCSC).
//
// The keys go straight from the password fields to the OS credential store
// (`secret_set`, accounts `sourcing:mouser` / `sourcing:digikey`) and are read only
// by the Rust side that makes the requests: they never come back to the page, and
// are never kept in settings or in a variable here. Settings holds `sourcing`
// ({qty, currency, lcsc}) and `sourcingRejected` ({provider: true}, a key the
// provider refused, until it is set again).

import { invoke } from "./tauri.js";
import { $, escapeHtml, saveSettings, settings, toast } from "../app/ui.js";
import { createSourcing } from "../sourcing/lookup.js";
import { idbCache } from "../sourcing/cache.js";
import { DEFAULTS, readConfig } from "../sourcing/normalize.js";

const KEYED = ["digikey", "mouser"];
const CURRENCIES = ["USD", "EUR", "GBP", "CAD"];
const cache = idbCache();

/** Forget that a provider refused its key (it was removed or replaced). */
function clearRejected(provider) {
  const { [provider]: _gone, ...rest } = settings().sourcingRejected ?? {};
  saveSettings({ ...settings(), sourcingRejected: rest });
}

/** Which keys are stored: {mouser: bool, digikey: bool}. */
export const keyStatus = () => invoke("sourcing_key_status");

/** The lookups the BOM tab and the BOM diff call. */
export function sourcingApi() {
  const lookups = createSourcing({ invoke, cache });
  return {
    config: () => readConfig(settings()),
    /** @returns {Promise<{info: Map, errors: object, providers: string[], config: object, requested: number, fromCache: number}>} */
    async check(mpns, { refresh = false, onProgress } = {}) {
      const config = readConfig(settings());
      // A credential store that can't be read still leaves the keyless provider (LCSC).
      const status = await keyStatus().catch(() => ({ mouser: false, digikey: false, error: "the credential store couldn't be read" }));
      const providers = [...KEYED.filter((p) => status[p]), ...(config.lcsc ? ["lcsc"] : [])];
      if (!providers.length) return { info: new Map(), errors: {}, providers, config, requested: 0, fromCache: 0 };
      const r = await lookups.lookup(mpns, { providers, currency: config.currency, refresh, onProgress });
      const rejected = { ...(settings().sourcingRejected ?? {}) };
      for (const [p, msg] of Object.entries(r.errors)) if (/(^|: )rejected/.test(msg)) rejected[p] = true; // also "partial: rejected: …"
      for (const p of providers) if (!r.errors[p]) delete rejected[p]; // answered: the key works after all
      if (JSON.stringify(rejected) !== JSON.stringify(settings().sourcingRejected ?? {})) saveSettings({ ...settings(), sourcingRejected: rejected });
      return { ...r, providers, config };
    },
  };
}

// ---- Settings → Sourcing ----

const NAMES = { digikey: "DigiKey", mouser: "Mouser" };
const SIGN_UP = { digikey: "https://developer.digikey.com", mouser: "https://www.mouser.com/api-hub/" };

export const SOURCING_SETTINGS_HTML = `
  <div id="set-sourcing">
    <h3 class="settings-sub">Sourcing</h3>
    <p class="muted settings-hint">Lifecycle, stock and prices for the BOM (Check sourcing in the BOM tab and the BOM diff). Only manufacturer part numbers are sent. Your keys are kept in the system credential store and used only by KiVi itself.</p>
    ${KEYED.map(
      (p) => `<div class="row between gap sourcing-key" data-provider="${p}">
      <span><strong>${NAMES[p]}</strong> <span class="muted" id="set-src-${p}-status" aria-live="polite"></span></span>
      <span class="row gap"><button type="button" class="btn small" id="set-src-${p}-set">Set key…</button><button type="button" class="btn small" id="set-src-${p}-remove" hidden>Remove</button></span>
    </div>`,
    ).join("")}
    <label class="check"><input type="checkbox" id="set-src-lcsc"> LCSC through jlcsearch <span class="muted">(no key; stock and price are JLCPCB's, no lifecycle)</span></label>
    <div class="row gap" style="align-items:center">
      <label class="row gap" style="align-items:center">Boards <input id="set-src-qty" class="input" type="number" min="1" max="1000000" step="1" style="width:110px"></label>
      <label class="row gap" style="align-items:center">Currency <select id="set-src-currency" class="input">${CURRENCIES.map((c) => `<option>${c}</option>`).join("")}</select></label>
    </div>
    <p class="muted settings-hint">Prices are for this many boards (the price break of quantity × boards). The currency is asked of DigiKey; Mouser answers in your account's currency and LCSC in dollars.</p>
  </div>`;

/** Wire the section inside the Settings dialog; returns {show(settings), read(settings) → sourcing settings}. */
export function bindSourcingSettings() {
  const dialog = keyDialog();
  const show = async (s) => {
    const c = readConfig(s);
    $("#set-src-lcsc").checked = c.lcsc;
    $("#set-src-qty").value = String(c.qty);
    const cur = $("#set-src-currency");
    if (![...cur.options].some((o) => o.value === c.currency)) cur.add(new Option(c.currency));
    cur.value = c.currency;
    await showStatus(s);
  };
  async function showStatus(s = settings()) {
    let status = {};
    try {
      status = await keyStatus();
    } catch {
      for (const p of KEYED) $(`#set-src-${p}-status`).textContent = "— couldn't read the credential store";
      return;
    }
    for (const p of KEYED) {
      const set = !!status[p];
      const rejected = set && s.sourcingRejected?.[p];
      $(`#set-src-${p}-status`).innerHTML = !set ? "· not set" : rejected ? `· <span class="error-text">rejected by ${NAMES[p]}: set it again</span>` : "· set";
      $(`#set-src-${p}-remove`).hidden = !set;
      $(`#set-src-${p}-set`).textContent = set ? "Replace key…" : "Set key…";
    }
  }
  for (const p of KEYED) {
    $(`#set-src-${p}-set`).addEventListener("click", async () => {
      if (await dialog.ask(p)) await showStatus();
    });
    $(`#set-src-${p}-remove`).addEventListener("click", async () => {
      try {
        await invoke("secret_delete", { account: `sourcing:${p}` });
        clearRejected(p);
        toast(`${NAMES[p]} key removed`);
      } catch (e) {
        toast(`Couldn't remove the key: ${e.message ?? e}`, true);
      }
      await showStatus();
    });
  }
  const read = () => {
    const qty = Math.floor(Number($("#set-src-qty").value));
    return { qty: qty >= 1 ? Math.min(qty, 1_000_000) : DEFAULTS.qty, currency: $("#set-src-currency").value, lcsc: $("#set-src-lcsc").checked };
  };
  return { show, read };
}

/** The "Set key…" dialog: password fields, saved straight to the credential store. */
function keyDialog() {
  const dlg = document.createElement("dialog");
  dlg.id = "sourcing-key-dialog";
  document.body.appendChild(dlg);
  return {
    ask(provider) {
      return new Promise((resolve) => {
        const fields =
          provider === "mouser"
            ? `<label class="field-label" for="src-key-a">Search API key</label><input id="src-key-a" class="input mono" type="password" autocomplete="off" spellcheck="false">`
            : `<label class="field-label" for="src-key-a">Client ID</label><input id="src-key-a" class="input mono" type="password" autocomplete="off" spellcheck="false">
               <label class="field-label" for="src-key-b">Client secret</label><input id="src-key-b" class="input mono" type="password" autocomplete="off" spellcheck="false">`;
        dlg.innerHTML = `<form method="dialog" class="settings">
          <h2>${escapeHtml(NAMES[provider])} key</h2>
          <p class="muted settings-hint">${provider === "mouser" ? "The Search API key from your Mouser account (My Mouser → APIs)." : "The Client ID and Client Secret of an app with the Product Information API v4, OAuth client credentials (developer.digikey.com → My Apps)."} <a href="${SIGN_UP[provider]}" target="_blank" rel="noopener noreferrer">Where to get one</a></p>
          ${fields}
          <div class="muted settings-hint error-text" id="src-key-error" role="alert" hidden></div>
          <div class="row end gap"><button type="button" class="btn" id="src-key-cancel">Cancel</button><button value="save" class="btn primary">Save</button></div>
        </form>`;
        let saved = false;
        const clear = () => dlg.querySelectorAll("input").forEach((i) => (i.value = ""));
        dlg.querySelector("#src-key-cancel").addEventListener("click", () => dlg.close("cancel"));
        dlg.querySelector("form").addEventListener("submit", async (e) => {
          const a = dlg.querySelector("#src-key-a").value.trim();
          const b = dlg.querySelector("#src-key-b")?.value.trim();
          const err = dlg.querySelector("#src-key-error");
          e.preventDefault();
          if (!a || (provider === "digikey" && !b)) {
            err.textContent = "Fill in every field.";
            err.hidden = false;
            return;
          }
          try {
            await invoke("secret_set", { account: `sourcing:${provider}`, value: provider === "mouser" ? a : JSON.stringify({ clientId: a, clientSecret: b }) });
          } catch (e2) {
            err.textContent = `The credential store refused it: ${e2.message ?? e2}`;
            err.hidden = false;
            return;
          }
          clear();
          clearRejected(provider);
          await cache.clear?.(); // answers fetched with another key (or none) shouldn't linger
          saved = true;
          dlg.close("save");
          toast(`${NAMES[provider]} key saved`);
        });
        dlg.addEventListener("close", () => (clear(), resolve(saved)), { once: true });
        dlg.showModal();
        dlg.querySelector("#src-key-a").focus();
      });
    },
  };
}

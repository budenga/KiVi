//! Distributor data for the BOM (lifecycle, stock, price): LCSC through the free
//! jlcsearch API, Mouser and DigiKey with the user's own API keys.
//!
//! The calls are made here, not in the page: these APIs promise no CORS, and the
//! keys never leave Rust (`secrets::secret_get_internal` reads them from the OS
//! credential store; the page can only store and remove them). Only manufacturer
//! part numbers are sent. Each provider has a fixed host (`HOSTS`) that a request
//! must match, redirects are never followed, errors are fixed phrases that carry
//! neither a URL (Mouser's key is in it) nor a response body, and the DigiKey token
//! is kept in memory until it expires.
//!
//! Limits (from the providers' documentation as read when this was written, see
//! docs/README.md): Mouser's Search API takes up to 10 part numbers per call;
//! KiVi waits 2.2 s between its calls (the documented limit is 30 a minute). DigiKey takes one keyword per call and
//! answers 429 with Retry-After when a quota is used up; KiVi waits 0.6 s between
//! calls. jlcsearch documents no limit; KiVi waits 0.5 s.

use reqwest::Url;
use serde::Serialize;
use serde_json::{json, Value};
use std::collections::HashSet;
use std::sync::Mutex;
use std::time::{Duration, Instant};

/// The only host each provider's requests may go to.
const HOSTS: &[(&str, &str)] = &[("lcsc", "jlcsearch.tscircuit.com"), ("mouser", "api.mouser.com"), ("digikey", "api.digikey.com")];
const MAX_MPNS: usize = 200;
const MOUSER_BATCH: usize = 10;
const MOUSER_PAUSE: Duration = Duration::from_millis(2200);
const DIGIKEY_PAUSE: Duration = Duration::from_millis(600);
const LCSC_PAUSE: Duration = Duration::from_millis(500);

#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct PriceBreak {
    pub qty: u64,
    pub price: f64,
    pub currency: String,
}

/// What one provider knows about one part number.
#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Part {
    pub provider: String,
    /// The part number that was asked for.
    pub mpn: String,
    pub manufacturer: String,
    pub description: String,
    /// "active" | "nrnd" | "eol" | "obsolete" | "unknown"
    pub lifecycle: String,
    /// `None` when the provider doesn't say (jlcsearch answers `null` for parts it hasn't checked): unknown, not zero.
    pub stock: Option<u64>,
    pub moq: u64,
    pub price_breaks: Vec<PriceBreak>,
    pub url: Option<String>,
    pub datasheet: Option<String>,
}

#[derive(Serialize, Debug, Default, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Lookup {
    pub parts: Vec<Part>,
    /// Asked for, and the provider has no part with exactly that number.
    pub not_found: Vec<String>,
    /// Set when the provider stopped answering part-way (rate limit, transient failure): `parts` and `not_found`
    /// hold what was fetched before, and the rest was not asked or not answered.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

// ---- HTTP, behind a trait so the tests run without a network ----

pub(crate) enum Body {
    None,
    Json(String),
    Form(Vec<(String, String)>),
}

pub(crate) struct Req {
    pub url: String,
    pub headers: Vec<(String, String)>,
    pub body: Body,
}

pub(crate) struct Resp {
    pub status: u16,
    pub body: String,
}

pub(crate) trait Http {
    fn send(&self, req: &Req) -> Result<Resp, String>;
}

struct Net;

impl Http for Net {
    fn send(&self, req: &Req) -> Result<Resp, String> {
        // No redirects: a key or token is only ever sent to the host that was checked.
        let client = reqwest::blocking::Client::builder()
            .timeout(Duration::from_secs(25))
            .redirect(reqwest::redirect::Policy::none())
            .user_agent("KiVi")
            .build()
            .map_err(|_| "network error: could not start a request".to_string())?;
        let mut r = match &req.body {
            Body::None => client.get(&req.url),
            Body::Json(_) | Body::Form(_) => client.post(&req.url),
        };
        for (k, v) in &req.headers {
            r = r.header(k, v);
        }
        r = match &req.body {
            Body::None => r,
            Body::Json(j) => r.header("Content-Type", "application/json").body(j.clone()),
            Body::Form(f) => r.form(f),
        };
        // reqwest's own errors name the URL (Mouser's key is in it), so none of them is passed on.
        let resp = r.send().map_err(|_| "network error: could not reach the provider".to_string())?;
        let status = resp.status().as_u16();
        // A part search answers in kilobytes; more than this is not one.
        const MAX_BODY: u64 = 5 * 1024 * 1024;
        let mut body = String::new();
        std::io::Read::read_to_string(&mut std::io::Read::take(resp, MAX_BODY + 1), &mut body).map_err(|_| "network error: the answer was cut off".to_string())?;
        if body.len() as u64 > MAX_BODY {
            return Err("the provider's answer is too large".into());
        }
        Ok(Resp { status, body })
    }
}

/// Everything a lookup needs from outside: the network, the keys, the clock.
pub(crate) struct Ctx<'a> {
    pub http: &'a dyn Http,
    /// A stored item by account name (`sourcing:mouser`, `sourcing:digikey`).
    pub key: &'a dyn Fn(&str) -> Result<Option<String>, String>,
    pub sleep: &'a dyn Fn(Duration),
    pub token: &'a Mutex<Option<Token>>,
}

pub(crate) struct Token {
    client_id: String,
    value: String,
    expires: Instant,
}

/// Send a request to `provider`, refusing any other host; map failures to fixed phrases.
fn send(ctx: &Ctx, provider: &str, req: Req) -> Result<String, String> {
    let host = HOSTS.iter().find(|(p, _)| *p == provider).map(|(_, h)| *h).ok_or("unknown provider")?;
    let url = Url::parse(&req.url).map_err(|_| "bad address".to_string())?;
    if url.scheme() != "https" || url.host_str() != Some(host) {
        return Err("address not allowed".into());
    }
    let r = ctx.http.send(&req)?;
    match r.status {
        200..=299 => Ok(r.body),
        401 | 403 => Err(format!("rejected: {provider} refused the key (HTTP {})", r.status)),
        429 => Err(format!("rate limited: {provider} says too many requests, try again in a minute")),
        s => Err(format!("{provider} answered HTTP {s}")),
    }
}

// ---- parsing ----

fn num(v: &Value) -> Option<f64> {
    match v {
        Value::Number(n) => n.as_f64(),
        Value::String(s) => parse_price(s).or_else(|| s.trim().parse().ok()),
        _ => None,
    }
}

fn whole(v: &Value) -> u64 {
    num(v).filter(|n| *n >= 0.0).map_or(0, |n| n as u64)
}

/// A stock figure, or None when the provider sent none (null, absent, not a number).
fn stock_of(v: &Value) -> Option<u64> {
    num(v).filter(|n| *n >= 0.0).map(|n| n as u64)
}

fn text(v: &Value) -> String {
    v.as_str().unwrap_or("").trim().to_string()
}

/// "$0.10", "0,10 €", "1.234,56 €", "US$ 1,234.56" → the number. The last separator is the decimal one when there are two kinds.
pub(crate) fn parse_price(s: &str) -> Option<f64> {
    parse_price_in(s, "")
}

/// Currencies whose prices are written with a decimal comma: "1,250 €" is 1.25 there, not 1250.
fn decimal_comma(currency: &str) -> bool {
    matches!(currency.to_ascii_uppercase().as_str(), "EUR" | "SEK" | "NOK" | "DKK" | "PLN" | "CZK" | "HUF" | "RON" | "BGN" | "HRK")
}

/// `parse_price`, told the price's currency (a lone comma then is a decimal comma for the currencies that write it so).
pub(crate) fn parse_price_in(s: &str, currency: &str) -> Option<f64> {
    let decimal_comma = decimal_comma(currency) || s.contains('€');
    let t: String = s.chars().filter(|c| c.is_ascii_digit() || *c == '.' || *c == ',').collect();
    if t.is_empty() {
        return None;
    }
    let (dot, comma) = (t.rfind('.'), t.rfind(','));
    let norm = match (dot, comma) {
        (Some(d), Some(c)) if c > d => t.replace('.', "").replace(',', "."),
        (Some(_), Some(_)) => t.replace(',', ""),
        (None, Some(c)) => {
            // "1,234" is a thousands group, "0,10" a decimal comma.
            if !decimal_comma && t.len() - c - 1 == 3 && t.matches(',').count() >= 1 && c > 0 && t[..c].len() <= 3 && !t.starts_with('0') {
                t.replace(',', "")
            } else {
                t.replace(',', ".")
            }
        }
        _ => t,
    };
    norm.parse().ok()
}

fn lifecycle_from(status: &str, discontinued: bool, end_of_life: bool) -> &'static str {
    let s = status.to_lowercase();
    if s.contains("obsolete") {
        "obsolete"
    } else if s.contains("not for new") || s.contains("nrnd") || s.contains("not recommended") {
        "nrnd"
    } else if s.contains("discontinued at digi-key") {
        "nrnd" // the distributor stopped stocking it; the manufacturer hasn't said so
    } else if s.contains("last time buy") || s.contains("end of life") || s.contains("eol") || s.contains("discontinued") || discontinued || end_of_life {
        "eol"
    } else if s.contains("active") || s.contains("new product") || s.contains("new at mouser") {
        "active"
    } else {
        "unknown"
    }
}

fn eq(a: &str, b: &str) -> bool {
    a.trim().eq_ignore_ascii_case(b.trim())
}

/// Mouser's partnumber search → one `Part` per wanted number that came back with exactly that MPN.
pub(crate) fn parse_mouser(json: &Value, wanted: &[String]) -> Result<Lookup, String> {
    if let Some(errors) = json["Errors"].as_array().filter(|e| !e.is_empty()) {
        // Mouser answers a refused key with HTTP 200 and an error naming the key. Fixed phrases only: the message may echo it.
        let key_refused = errors.iter().any(|e| {
            let field = |k: &str| text(&e[k]).to_ascii_lowercase();
            field("ResourceKey") == "invalididentifier" || field("PropertyName").contains("key") || (field("Code") == "invalid" && field("Message").contains("identifier"))
        });
        return Err(if key_refused { "rejected: mouser refused the key".into() } else { "mouser reported an error for this request".into() });
    }
    let parts = json["SearchResults"]["Parts"].as_array().cloned().unwrap_or_default();
    let mut out = Lookup::default();
    for w in wanted {
        let hits: Vec<&Value> = parts.iter().filter(|p| eq(&text(&p["ManufacturerPartNumber"]), w)).collect();
        // The same number can be listed per packaging: the one with stock first.
        let Some(p) = hits.iter().find(|p| whole(&p["AvailabilityInStock"]) > 0).or(hits.first()) else {
            out.not_found.push(w.clone());
            continue;
        };
        let breaks = p["PriceBreaks"]
            .as_array()
            .map(|a| {
                a.iter()
                    .filter_map(|b| {
                        let currency = text(&b["Currency"]);
                        let price = match &b["Price"] {
                            Value::String(s) => parse_price_in(s, &currency).or_else(|| s.trim().parse().ok()),
                            v => num(v),
                        }?;
                        // A price without its currency can't be added to anything: not used.
                        (!currency.is_empty()).then_some(PriceBreak { qty: whole(&b["Quantity"]), price, currency })
                    })
                    .collect()
            })
            .unwrap_or_default();
        let url = |k: &str| Some(text(&p[k])).filter(|s| s.starts_with("https://"));
        out.parts.push(Part {
            provider: "mouser".into(),
            mpn: w.clone(),
            manufacturer: text(&p["Manufacturer"]),
            description: text(&p["Description"]),
            lifecycle: if p["IsDiscontinued"].as_str().is_some_and(|s| s.eq_ignore_ascii_case("true")) {
                "obsolete".into()
            } else {
                // Mouser lists what it sells: no status means a normal, active part.
                match text(&p["LifecycleStatus"]).as_str() {
                    "" => "active".into(),
                    s => lifecycle_from(s, false, false).into(),
                }
            },
            // Mouser sends "" for a part it doesn't stock: that is zero.
            stock: Some(whole(&p["AvailabilityInStock"])),
            moq: whole(&p["Min"]).max(1),
            price_breaks: breaks,
            url: url("ProductDetailUrl"),
            datasheet: url("DataSheetUrl"),
        });
    }
    Ok(out)
}

/// DigiKey's keyword search for one number.
pub(crate) fn parse_digikey(json: &Value, wanted: &str, currency: &str) -> Option<Part> {
    // `ExactMatches` (when the answer has it) are the ones DigiKey itself matched; `Products` is the ranked list.
    let exact = json["ExactMatches"].as_array().into_iter().flatten();
    let ranked = json["Products"].as_array().into_iter().flatten();
    let p = exact.chain(ranked).find(|p| eq(&text(&p["ManufacturerProductNumber"]), wanted))?;
    // The cut-tape variation if there is one, else the first with prices.
    let vars = p["ProductVariations"].as_array().cloned().unwrap_or_default();
    let v = vars
        .iter()
        .find(|v| text(&v["PackageType"]["Name"]).to_lowercase().starts_with("cut tape") && v["StandardPricing"].as_array().is_some_and(|a| !a.is_empty()))
        .or_else(|| vars.iter().find(|v| v["StandardPricing"].as_array().is_some_and(|a| !a.is_empty())));
    let breaks: Vec<PriceBreak> = match v {
        Some(v) => v["StandardPricing"].as_array().unwrap().iter().filter_map(|b| Some(PriceBreak { qty: whole(&b["BreakQuantity"]), price: num(&b["UnitPrice"])?, currency: currency.into() })).collect(),
        None => num(&p["UnitPrice"]).map(|price| vec![PriceBreak { qty: 1, price, currency: currency.into() }]).unwrap_or_default(),
    };
    let link = |k: &str| {
        let s = text(&p[k]);
        // Some datasheet links are protocol-relative.
        let s = if s.starts_with("//") { format!("https:{s}") } else { s };
        Some(s).filter(|s| s.starts_with("https://"))
    };
    Some(Part {
        provider: "digikey".into(),
        mpn: wanted.into(),
        manufacturer: text(&p["Manufacturer"]["Name"]),
        description: text(&p["Description"]["ProductDescription"]),
        lifecycle: lifecycle_from(&text(&p["ProductStatus"]["Status"]), p["Discontinued"].as_bool().unwrap_or(false), p["EndOfLife"].as_bool().unwrap_or(false)).into(),
        stock: Some(whole(&p["QuantityAvailable"])),
        moq: v.map_or(1, |v| whole(&v["MinimumOrderQuantity"])).max(1),
        price_breaks: breaks,
        url: link("ProductUrl"),
        datasheet: link("DatasheetUrl"),
    })
}

/// jlcsearch's search → the best row whose `mfr` is exactly the number (most stock).
pub(crate) fn parse_lcsc(json: &Value, wanted: &str) -> Option<Part> {
    let rows = json["components"].as_array()?;
    let r = rows.iter().filter(|r| eq(&text(&r["mfr"]), wanted)).max_by_key(|r| whole(&r["stock"]))?;
    let code = whole(&r["lcsc"]);
    Some(Part {
        provider: "lcsc".into(),
        mpn: wanted.into(),
        manufacturer: String::new(), // not in the free API's rows
        description: text(&r["description"]),
        // The free API has no lifecycle; stock is JLCPCB's assembly stock.
        lifecycle: "unknown".into(),
        stock: stock_of(&r["stock"]),
        moq: 1,
        price_breaks: num(&r["price"]).map(|price| vec![PriceBreak { qty: 1, price, currency: "USD".into() }]).unwrap_or_default(),
        url: (code > 0).then(|| format!("https://www.lcsc.com/product-detail/C{code}.html")),
        datasheet: None,
    })
}

// ---- providers ----

fn lookup_mouser(ctx: &Ctx, mpns: &[String]) -> Result<Lookup, String> {
    let key = (ctx.key)("sourcing:mouser")?.ok_or("no Mouser key set")?;
    let mut all = Lookup::default();
    for (i, chunk) in mpns.chunks(MOUSER_BATCH).enumerate() {
        if i > 0 {
            (ctx.sleep)(MOUSER_PAUSE);
        }
        let mut url = Url::parse("https://api.mouser.com/api/v1/search/partnumber").unwrap();
        url.query_pairs_mut().append_pair("apiKey", key.trim());
        let body = json!({ "SearchByPartRequest": { "mouserPartNumber": chunk.join("|"), "partSearchOptions": "Exact" } }).to_string();
        let step = send(ctx, "mouser", Req { url: url.to_string(), headers: vec![("Accept".into(), "application/json".into())], body: Body::Json(body) }).and_then(|text| {
            let v: Value = serde_json::from_str(&text).map_err(|_| "mouser sent an answer KiVi can't read".to_string())?;
            parse_mouser(&v, chunk)
        });
        match step {
            Ok(l) => {
                all.parts.extend(l.parts);
                all.not_found.extend(l.not_found);
            }
            Err(e) => return partial(all, e),
        }
    }
    Ok(all)
}

fn digikey_token(ctx: &Ctx, id: &str, secret: &str, fresh: bool) -> Result<String, String> {
    {
        let t = ctx.token.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(t) = t.as_ref().filter(|t| !fresh && t.client_id == id && t.expires > Instant::now()) {
            return Ok(t.value.clone());
        }
    }
    let req = Req {
        url: "https://api.digikey.com/v1/oauth2/token".into(),
        headers: vec![("Accept".into(), "application/json".into())],
        body: Body::Form(vec![("client_id".into(), id.into()), ("client_secret".into(), secret.into()), ("grant_type".into(), "client_credentials".into())]),
    };
    let body = send(ctx, "digikey", req)?;
    let v: Value = serde_json::from_str(&body).map_err(|_| "digikey sent an answer KiVi can't read".to_string())?;
    let value = v["access_token"].as_str().ok_or("digikey sent no token")?.to_string();
    // DigiKey's FAQ says 30 minutes; if the answer has no lifetime, assume 10, and renew a little early.
    let secs = v["expires_in"].as_u64().unwrap_or(600).saturating_sub(30).max(10);
    *ctx.token.lock().unwrap_or_else(|e| e.into_inner()) = Some(Token { client_id: id.into(), value: value.clone(), expires: Instant::now() + Duration::from_secs(secs) });
    Ok(value)
}

fn lookup_digikey(ctx: &Ctx, mpns: &[String], currency: &str) -> Result<Lookup, String> {
    let item = (ctx.key)("sourcing:digikey")?.ok_or("no DigiKey key set")?;
    let k: Value = serde_json::from_str(&item).map_err(|_| "the stored DigiKey key is damaged: set it again".to_string())?;
    let (id, secret) = (text(&k["clientId"]), text(&k["clientSecret"]));
    if id.is_empty() || secret.is_empty() {
        return Err("the stored DigiKey key is incomplete: set it again".into());
    }
    let mut out = Lookup::default();
    for (i, mpn) in mpns.iter().enumerate() {
        if i > 0 {
            (ctx.sleep)(DIGIKEY_PAUSE);
        }
        let mut fresh = false;
        let body = loop {
            let token = match digikey_token(ctx, &id, &secret, fresh) {
                Ok(t) => t,
                Err(e) => return partial(out, e),
            };
            let req = Req {
                url: "https://api.digikey.com/products/v4/search/keyword".into(),
                headers: vec![
                    ("X-DIGIKEY-Client-Id".into(), id.clone()),
                    ("Authorization".into(), format!("Bearer {token}")),
                    ("X-DIGIKEY-Locale-Currency".into(), currency.into()),
                    ("Accept".into(), "application/json".into()),
                ],
                body: Body::Json(json!({ "Keywords": mpn, "Limit": 10, "Offset": 0 }).to_string()),
            };
            match send(ctx, "digikey", req) {
                // An expired token (the cache outlived it): one new token, one retry.
                Err(e) if e.starts_with("rejected") && !fresh => fresh = true,
                Ok(b) => break b,
                Err(e) => return partial(out, e),
            }
        };
        let Ok(v) = serde_json::from_str::<Value>(&body) else { return partial(out, "digikey sent an answer KiVi can't read".into()) };
        match parse_digikey(&v, mpn, currency) {
            Some(p) => out.parts.push(p),
            None => out.not_found.push(mpn.clone()),
        }
    }
    Ok(out)
}

fn lookup_lcsc(ctx: &Ctx, mpns: &[String]) -> Result<Lookup, String> {
    let mut out = Lookup::default();
    for (i, mpn) in mpns.iter().enumerate() {
        if i > 0 {
            (ctx.sleep)(LCSC_PAUSE);
        }
        let mut url = Url::parse("https://jlcsearch.tscircuit.com/api/search").unwrap();
        url.query_pairs_mut().append_pair("q", mpn).append_pair("limit", "20");
        let body = match send(ctx, "lcsc", Req { url: url.to_string(), headers: vec![("Accept".into(), "application/json".into())], body: Body::None }) {
            Ok(b) => b,
            Err(e) => return partial(out, e),
        };
        let Ok(v) = serde_json::from_str::<Value>(&body) else { return partial(out, "jlcsearch sent an answer KiVi can't read".into()) };
        match parse_lcsc(&v, mpn) {
            Some(p) => out.parts.push(p),
            None => out.not_found.push(mpn.clone()),
        }
    }
    Ok(out)
}

/// A provider stopped answering: with nothing fetched yet that is an error, else what was fetched comes back
/// with the reason (the page shows it with a note and doesn't cache what wasn't answered).
fn partial(mut done: Lookup, e: String) -> Result<Lookup, String> {
    if done.parts.is_empty() && done.not_found.is_empty() {
        return Err(e);
    }
    done.error = Some(e);
    Ok(done)
}

/// Part numbers worth sending: trimmed, plausible, each once.
pub(crate) fn clean_mpns(mpns: &[String]) -> Result<Vec<String>, String> {
    let mut seen = HashSet::new();
    let mut out = Vec::new();
    for m in mpns {
        let m = m.trim();
        if m.is_empty() || m.len() > 100 || m.chars().any(|c| c.is_control() || c == '|') {
            continue;
        }
        if seen.insert(m.to_lowercase()) {
            out.push(m.to_string());
        }
    }
    if out.len() > MAX_MPNS {
        return Err(format!("at most {MAX_MPNS} part numbers per request"));
    }
    Ok(out)
}

pub(crate) fn lookup(provider: &str, mpns: &[String], currency: &str, ctx: &Ctx) -> Result<Lookup, String> {
    let mpns = clean_mpns(mpns)?;
    if currency.len() != 3 || !currency.chars().all(|c| c.is_ascii_uppercase()) {
        return Err("not a currency code".into());
    }
    if mpns.is_empty() {
        return Ok(Lookup::default());
    }
    match provider {
        "mouser" => lookup_mouser(ctx, &mpns),
        "digikey" => lookup_digikey(ctx, &mpns, currency),
        "lcsc" => lookup_lcsc(ctx, &mpns),
        _ => Err("unknown provider".into()),
    }
}

static TOKEN: Mutex<Option<Token>> = Mutex::new(None);

fn with_real_ctx<T>(f: impl FnOnce(&Ctx) -> T) -> T {
    let key = |a: &str| crate::secrets::secret_get_internal(a);
    let sleep = |d: Duration| std::thread::sleep(d);
    f(&Ctx { http: &Net, key: &key, sleep: &sleep, token: &TOKEN })
}

/// Look up part numbers at one provider (`lcsc`, `mouser`, `digikey`). Returns what was found and which numbers the provider
/// doesn't know; an error is a fixed phrase ("rejected: …" when the key was refused).
#[tauri::command]
pub async fn sourcing_lookup(provider: String, mpns: Vec<String>, currency: Option<String>) -> Result<Lookup, String> {
    let cur = currency.unwrap_or_else(|| "USD".into());
    tauri::async_runtime::spawn_blocking(move || with_real_ctx(|ctx| lookup(&provider, &mpns, &cur, ctx)))
        .await
        .map_err(|_| "the lookup was interrupted".to_string())?
}

/// Which distributor keys are stored (not their values).
#[tauri::command]
pub async fn sourcing_key_status() -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(|| {
        let mut o = serde_json::Map::new();
        for (p, a) in [("mouser", "sourcing:mouser"), ("digikey", "sourcing:digikey")] {
            // A store that can't be read must not stop the keyless provider: that key reads as not set, with the reason.
            match crate::secrets::secret_get_internal(a) {
                Ok(v) => o.insert(p.into(), Value::Bool(v.is_some())),
                Err(e) => {
                    o.insert("error".into(), Value::String(e));
                    o.insert(p.into(), Value::Bool(false))
                }
            };
        }
        Ok(Value::Object(o))
    })
    .await
    .map_err(|_| "interrupted".to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::RefCell;

    // Hand-written from the providers' documented response shapes (no live calls).
    const MOUSER: &str = r#"{"Errors":[],"SearchResults":{"NumberOfResult":3,"Parts":[
      {"MouserPartNumber":"81-GRM155R71C104KA88","ManufacturerPartNumber":"GRM155R71C104KA88D","Manufacturer":"Murata Electronics","Description":"Multilayer Ceramic Capacitors MLCC","DataSheetUrl":"https://www.mouser.com/datasheet/2/281/x.pdf","ProductDetailUrl":"https://www.mouser.com/ProductDetail/81-GRM155R71C104KA88","AvailabilityInStock":"2648712","Min":"1","Mult":"1","LifecycleStatus":null,"IsDiscontinued":"false",
       "PriceBreaks":[{"Quantity":1,"Price":"$0.10","Currency":"USD"},{"Quantity":100,"Price":"$0.016","Currency":"USD"},{"Quantity":1000,"Price":"$0,0089","Currency":"USD"}]},
      {"MouserPartNumber":"603-OLD","ManufacturerPartNumber":"OLD-PART","Manufacturer":"Acme","Description":"Old","AvailabilityInStock":"0","Min":"5","LifecycleStatus":"End of Life","IsDiscontinued":"false","PriceBreaks":[{"Quantity":5,"Price":"1,25 €","Currency":"EUR"}]},
      {"MouserPartNumber":"603-GONE","ManufacturerPartNumber":"GONE-1","Manufacturer":"Acme","Description":"Gone","AvailabilityInStock":"","Min":"1","LifecycleStatus":"","IsDiscontinued":"true","PriceBreaks":[]}
    ]}}"#;
    const DIGIKEY: &str = r#"{"Products":[
      {"ManufacturerProductNumber":"RC0402FR-0710KL","Manufacturer":{"Id":603,"Name":"YAGEO"},"Description":{"ProductDescription":"RES 10K OHM 1% 1/16W 0402"},"UnitPrice":0.1,"QuantityAvailable":5000000,"ProductUrl":"https://www.digikey.com/en/products/detail/yageo/RC0402FR-0710KL/726880","DatasheetUrl":"//www.yageo.com/ds.pdf","ProductStatus":{"Id":0,"Status":"Active"},"Discontinued":false,"EndOfLife":false,
       "ProductVariations":[
         {"DigiKeyProductNumber":"311-10.0KLRTR-ND","PackageType":{"Name":"Tape & Reel (TR)"},"StandardPricing":[{"BreakQuantity":10000,"UnitPrice":0.0012,"TotalPrice":12}],"MinimumOrderQuantity":10000},
         {"DigiKeyProductNumber":"311-10.0KLRCT-ND","PackageType":{"Name":"Cut Tape (CT)"},"StandardPricing":[{"BreakQuantity":1,"UnitPrice":0.1,"TotalPrice":0.1},{"BreakQuantity":100,"UnitPrice":0.0187,"TotalPrice":1.87}],"MinimumOrderQuantity":1}]},
      {"ManufacturerProductNumber":"RC0402FR-0710KLX","Manufacturer":{"Name":"Other"},"ProductStatus":{"Status":"Obsolete"}}]}"#;
    // Synthetic: made up in the shape jlcsearch answers with. (Live, jlcsearch finds most passives' MPNs poorly.)
    const LCSC: &str = r#"{"components":[
      {"lcsc":25744,"mfr":"SYNTH-LCSC-0001","package":"0603","is_basic":true,"description":"100mW 10kΩ ±1%","stock":37000000,"price":0.00084},
      {"lcsc":99,"mfr":"SYNTH-LCSC-0001","package":"0603","description":"dup, less stock","stock":10,"price":0.5},
      {"lcsc":1,"mfr":"SYNTH-LCSC-0001-X","stock":9999999,"price":9},
      {"lcsc":25744,"mfr":"SYNTH-UNCHECKED","stock":null,"stock_checked_at":"2026-01-01","price":0.1}]}"#;

    fn names(v: &[&str]) -> Vec<String> {
        v.iter().map(|s| s.to_string()).collect()
    }

    #[test]
    fn prices_in_every_locale_format() {
        for (s, want) in [("$0.10", 0.10), ("0,10 €", 0.10), ("1.234,56 €", 1234.56), ("US$ 1,234.56", 1234.56), ("$0,0089", 0.0089), ("€ 12", 12.0), ("1,234", 1234.0), ("0.016", 0.016)] {
            assert_eq!(parse_price(s), Some(want), "{s}");
        }
        assert_eq!(parse_price("free"), None);
        // A decimal comma with three decimals, in a currency that writes it so
        assert_eq!(parse_price_in("1,250", "EUR"), Some(1.25));
        assert_eq!(parse_price_in("1,250 €", ""), Some(1.25));
        assert_eq!(parse_price_in("1,250", "USD"), Some(1250.0));
    }

    #[test]
    fn mouser_fixture() {
        let v: Value = serde_json::from_str(MOUSER).unwrap();
        let l = parse_mouser(&v, &names(&["GRM155R71C104KA88D", "old-part", "GONE-1", "MISSING"])).unwrap();
        assert_eq!(l.not_found, vec!["MISSING"]);
        let p = &l.parts[0];
        assert_eq!((p.provider.as_str(), p.lifecycle.as_str(), p.stock, p.moq), ("mouser", "active", Some(2648712), 1));
        assert_eq!(p.price_breaks.len(), 3);
        assert_eq!(p.price_breaks[1], PriceBreak { qty: 100, price: 0.016, currency: "USD".into() });
        assert_eq!(p.price_breaks[2].price, 0.0089);
        assert_eq!(l.parts[1].lifecycle, "eol");
        assert_eq!((l.parts[1].moq, l.parts[1].price_breaks[0].price, l.parts[1].price_breaks[0].currency.as_str()), (5, 1.25, "EUR"));
        assert_eq!(l.parts[2].lifecycle, "obsolete");
        assert_eq!(l.parts[2].stock, Some(0));
    }

    #[test]
    fn mouser_errors_are_reported_without_the_message() {
        let v: Value = serde_json::from_str(r#"{"Errors":[{"Id":1,"Code":"Invalid","Message":"Invalid unique identifier: SECRETKEY"}],"SearchResults":null}"#).unwrap();
        let e = parse_mouser(&v, &names(&["X"])).unwrap_err();
        assert!(!e.contains("SECRETKEY"));
        assert!(e.starts_with("rejected:"), "{e}");
        let other: Value = serde_json::from_str(r#"{"Errors":[{"Id":2,"Code":"TooMany","Message":"Too many requests","ResourceKey":"TooManyRequests","PropertyName":"Request"}],"SearchResults":null}"#).unwrap();
        assert!(!parse_mouser(&other, &names(&["X"])).unwrap_err().starts_with("rejected"));
    }

    #[test]
    fn lifecycle_of_distributor_words() {
        assert_eq!(lifecycle_from("New At Mouser", false, false), "active");
        assert_eq!(lifecycle_from("Discontinued at Digi-Key", false, false), "nrnd");
        assert_eq!(lifecycle_from("Discontinued", false, false), "eol");
    }

    #[test]
    fn digikey_fixture() {
        let v: Value = serde_json::from_str(DIGIKEY).unwrap();
        let p = parse_digikey(&v, "rc0402fr-0710kl", "EUR").unwrap();
        assert_eq!((p.lifecycle.as_str(), p.stock, p.manufacturer.as_str()), ("active", Some(5_000_000), "YAGEO"));
        assert_eq!(p.price_breaks.len(), 2, "the cut-tape variation, not the reel");
        assert_eq!(p.price_breaks[1], PriceBreak { qty: 100, price: 0.0187, currency: "EUR".into() });
        assert_eq!(p.datasheet.as_deref(), Some("https://www.yageo.com/ds.pdf"));
        assert!(parse_digikey(&v, "RC0402FR", "USD").is_none(), "a longer number isn't the same part");
        assert_eq!(lifecycle_from("Obsolete", false, false), "obsolete");
        assert_eq!(lifecycle_from("Not For New Designs", false, false), "nrnd");
        assert_eq!(lifecycle_from("Last Time Buy", false, false), "eol");
        assert_eq!(lifecycle_from("Active", false, true), "eol", "the end-of-life flag wins over a stale status");
    }

    #[test]
    fn lcsc_fixture() {
        let v: Value = serde_json::from_str(LCSC).unwrap();
        let p = parse_lcsc(&v, "SYNTH-LCSC-0001").unwrap();
        assert_eq!((p.stock, p.lifecycle.as_str()), (Some(37_000_000), "unknown"));
        assert_eq!(p.url.as_deref(), Some("https://www.lcsc.com/product-detail/C25744.html"));
        assert_eq!(p.price_breaks, vec![PriceBreak { qty: 1, price: 0.00084, currency: "USD".into() }]);
        assert!(parse_lcsc(&v, "0603").is_none());
        let u = parse_lcsc(&v, "synth-unchecked").unwrap();
        assert_eq!(u.stock, None, "a null stock is unknown, not out of stock");
        let j = serde_json::to_value(&u).unwrap();
        assert!(j["stock"].is_null());
    }

    // ---- orchestration with a fake network ----

    struct Fake {
        seen: RefCell<Vec<(String, Vec<(String, String)>)>>,
        answers: RefCell<Vec<(u16, String)>>,
    }
    impl Fake {
        fn new(answers: Vec<(u16, &str)>) -> Self {
            Fake { seen: RefCell::default(), answers: RefCell::new(answers.into_iter().rev().map(|(s, b)| (s, b.to_string())).collect()) }
        }
    }
    impl Http for Fake {
        fn send(&self, req: &Req) -> Result<Resp, String> {
            let form = match &req.body {
                Body::Form(f) => f.clone(),
                _ => vec![],
            };
            self.seen.borrow_mut().push((req.url.clone(), [req.headers.clone(), form].concat()));
            let (status, body) = self.answers.borrow_mut().pop().expect("an unexpected extra request");
            Ok(Resp { status, body })
        }
    }
    fn keys(a: &str) -> Result<Option<String>, String> {
        Ok(match a {
            "sourcing:mouser" => Some("MOUSERKEY".into()),
            "sourcing:digikey" => Some(r#"{"clientId":"cid","clientSecret":"csecret"}"#.into()),
            _ => None,
        })
    }
    fn nokey(_: &str) -> Result<Option<String>, String> {
        Ok(None)
    }
    const TOKEN_OK: &str = r#"{"access_token":"tok1","expires_in":599,"token_type":"Bearer"}"#;

    #[test]
    fn digikey_token_is_cached_and_renewed_once_when_refused() {
        let cache = Mutex::new(None);
        let slept = RefCell::new(0);
        let sleep = |_: Duration| *slept.borrow_mut() += 1;
        let http = Fake::new(vec![(200, TOKEN_OK), (200, DIGIKEY), (200, DIGIKEY)]);
        let ctx = Ctx { http: &http, key: &keys, sleep: &sleep, token: &cache };
        let l = lookup("digikey", &names(&["RC0402FR-0710KL", "nothing"]), "USD", &ctx).unwrap();
        assert_eq!((l.parts.len(), l.not_found.len()), (1, 1));
        let seen = http.seen.borrow();
        assert_eq!(seen.len(), 3, "one token request for two searches");
        assert!(seen[0].0.ends_with("/v1/oauth2/token") && seen[0].1.iter().any(|(k, v)| k == "grant_type" && v == "client_credentials"));
        assert!(seen[1].1.iter().any(|(k, v)| k == "Authorization" && v == "Bearer tok1"));
        assert!(seen[1].1.iter().any(|(k, v)| k == "X-DIGIKEY-Locale-Currency" && v == "USD"));
        assert_eq!(*slept.borrow(), 1, "a pause between searches");
        drop(seen);
        // A later lookup reuses the token; when DigiKey refuses it, one new token is asked for and the search repeated.
        let http = Fake::new(vec![(401, "{}"), (200, r#"{"access_token":"tok2","expires_in":599}"#), (200, DIGIKEY)]);
        let ctx = Ctx { http: &http, key: &keys, sleep: &sleep, token: &cache };
        let l = lookup("digikey", &names(&["RC0402FR-0710KL"]), "USD", &ctx).unwrap();
        assert_eq!(l.parts.len(), 1);
        assert_eq!(http.seen.borrow().len(), 3);
        assert!(http.seen.borrow()[2].1.iter().any(|(k, v)| k == "Authorization" && v == "Bearer tok2"));
    }

    #[test]
    fn a_rejected_key_says_so_and_never_repeats_the_key() {
        let cache = Mutex::new(None);
        let sleep = |_: Duration| {};
        let http = Fake::new(vec![(403, "forbidden MOUSERKEY")]);
        let ctx = Ctx { http: &http, key: &keys, sleep: &sleep, token: &cache };
        let e = lookup("mouser", &names(&["X"]), "USD", &ctx).unwrap_err();
        assert!(e.starts_with("rejected:") && !e.contains("MOUSERKEY"), "{e}");
        let http = Fake::new(vec![(429, "")]);
        let ctx = Ctx { http: &http, key: &keys, sleep: &sleep, token: &cache };
        assert!(lookup("lcsc", &names(&["X"]), "USD", &ctx).unwrap_err().starts_with("rate limited"));
        let http = Fake::new(vec![]);
        let ctx = Ctx { http: &http, key: &nokey, sleep: &sleep, token: &cache };
        assert!(lookup("mouser", &names(&["X"]), "USD", &ctx).unwrap_err().contains("no Mouser key"));
        assert!(http.seen.borrow().is_empty(), "no key, no request");
    }

    #[test]
    fn mouser_batches_of_ten_with_a_pause() {
        let cache = Mutex::new(None);
        let slept = RefCell::new(0);
        let sleep = |d: Duration| {
            assert_eq!(d, Duration::from_millis(2200));
            *slept.borrow_mut() += 1;
        };
        let empty = r#"{"Errors":[],"SearchResults":{"Parts":[]}}"#;
        let http = Fake::new(vec![(200, empty), (200, empty), (200, empty)]);
        let ctx = Ctx { http: &http, key: &keys, sleep: &sleep, token: &cache };
        let many: Vec<String> = (0..25).map(|i| format!("PART{i}")).collect();
        let l = lookup("mouser", &many, "USD", &ctx).unwrap();
        assert_eq!(l.not_found.len(), 25);
        assert_eq!((http.seen.borrow().len(), *slept.borrow()), (3, 2));
        assert!(http.seen.borrow()[0].0.starts_with("https://api.mouser.com/api/v1/search/partnumber?apiKey=MOUSERKEY"));
    }

    #[test]
    fn only_the_providers_own_host_is_ever_called() {
        let cache = Mutex::new(None);
        let sleep = |_: Duration| {};
        let http = Fake::new(vec![]);
        let ctx = Ctx { http: &http, key: &keys, sleep: &sleep, token: &cache };
        for (provider, url) in [("mouser", "https://api.digikey.com/x"), ("lcsc", "http://jlcsearch.tscircuit.com/api/search"), ("digikey", "https://api.digikey.com.evil.com/x"), ("mouser", "https://evil.com/api.mouser.com"), ("nobody", "https://api.mouser.com/")] {
            assert!(send(&ctx, provider, Req { url: url.into(), headers: vec![], body: Body::None }).is_err(), "{provider} {url}");
        }
        assert!(http.seen.borrow().is_empty());
    }

    #[test]
    fn requests_are_validated() {
        assert_eq!(clean_mpns(&names(&[" A ", "a", "", "B|C", "x\ny", "D"])).unwrap(), vec!["A", "D"]);
        assert!(clean_mpns(&(0..201).map(|i| format!("P{i}")).collect::<Vec<_>>()).is_err());
        let cache = Mutex::new(None);
        let sleep = |_: Duration| {};
        let http = Fake::new(vec![]);
        let ctx = Ctx { http: &http, key: &keys, sleep: &sleep, token: &cache };
        assert!(lookup("lcsc", &names(&["A"]), "usd", &ctx).is_err());
        assert!(lookup("lcsc", &names(&["A"]), "US\n", &ctx).is_err());
        assert!(lookup("other", &names(&["A"]), "USD", &ctx).is_err());
        assert_eq!(lookup("lcsc", &[], "USD", &ctx).unwrap(), Lookup::default());
    }

    #[test]
    fn digikey_prefers_exact_matches() {
        let v: Value = serde_json::from_str(r#"{"ExactMatches":[{"ManufacturerProductNumber":"ABC-1","Manufacturer":{"Name":"Exact"},"QuantityAvailable":7}],"Products":[{"ManufacturerProductNumber":"ABC-1","Manufacturer":{"Name":"Ranked"}}]}"#).unwrap();
        assert_eq!(parse_digikey(&v, "abc-1", "USD").unwrap().manufacturer, "Exact");
        let only: Value = serde_json::from_str(r#"{"ExactMatches":[],"Products":[{"ManufacturerProductNumber":"ABC-2","Manufacturer":{"Name":"Ranked"}}]}"#).unwrap();
        assert_eq!(parse_digikey(&only, "ABC-2", "USD").unwrap().manufacturer, "Ranked");
    }

    #[test]
    fn a_failure_part_way_returns_what_was_fetched() {
        let cache = Mutex::new(None);
        let sleep = |_: Duration| {};
        let empty = r#"{"Errors":[],"SearchResults":{"Parts":[]}}"#;
        // Mouser: the second batch of ten is rate limited.
        let http = Fake::new(vec![(200, empty), (429, "")]);
        let ctx = Ctx { http: &http, key: &keys, sleep: &sleep, token: &cache };
        let many: Vec<String> = (0..15).map(|i| format!("PART{i}")).collect();
        let l = lookup("mouser", &many, "USD", &ctx).unwrap();
        assert_eq!(l.not_found.len(), 10);
        assert!(l.error.as_deref().unwrap().starts_with("rate limited"));
        // The first request failing is still an error.
        let http = Fake::new(vec![(429, "")]);
        let ctx = Ctx { http: &http, key: &keys, sleep: &sleep, token: &cache };
        assert!(lookup("mouser", &many, "USD", &ctx).unwrap_err().starts_with("rate limited"));
        // jlcsearch: the second number fails with a 503.
        let http = Fake::new(vec![(200, LCSC), (503, "")]);
        let ctx = Ctx { http: &http, key: &keys, sleep: &sleep, token: &cache };
        let l = lookup("lcsc", &names(&["SYNTH-LCSC-0001", "B"]), "USD", &ctx).unwrap();
        assert_eq!((l.parts.len(), l.error.as_deref()), (1, Some("lcsc answered HTTP 503")));
    }

    /// Live check, by hand only: `cargo test --manifest-path src-tauri/Cargo.toml --lib -- --ignored live_sourcing`
    /// after exporting MOUSER_SEARCH_API_KEY, DIGIKEY_CLIENT_ID and DIGIKEY_CLIENT_SECRET (the keys are read from the environment,
    /// never printed). Three well-known numbers at most; prints the counts only.
    #[test]
    #[ignore]
    fn live_sourcing() {
        let (mk, id, sec) = (std::env::var("MOUSER_SEARCH_API_KEY"), std::env::var("DIGIKEY_CLIENT_ID"), std::env::var("DIGIKEY_CLIENT_SECRET"));
        let key = move |a: &str| -> Result<Option<String>, String> {
            Ok(match a {
                "sourcing:mouser" => mk.clone().ok(),
                "sourcing:digikey" => id.clone().ok().zip(sec.clone().ok()).map(|(i, s)| json!({ "clientId": i, "clientSecret": s }).to_string()),
                _ => None,
            })
        };
        let sleep = |d: Duration| std::thread::sleep(d);
        let token = Mutex::new(None);
        let ctx = Ctx { http: &Net, key: &key, sleep: &sleep, token: &token };
        let mpns = names(&["RC0402FR-0710KL", "GRM155R71C104KA88D", "STM32F103C8T6"]);
        for provider in ["lcsc", "mouser", "digikey"] {
            match lookup(provider, &mpns, "USD", &ctx) {
                Ok(l) => println!("{provider}: {} found, {} not found", l.parts.len(), l.not_found.len()),
                Err(e) => println!("{provider}: {e}"),
            }
        }
    }
}

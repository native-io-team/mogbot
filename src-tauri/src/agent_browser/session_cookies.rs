//! Sign-ins that Chrome forgets when it closes, kept while the app runs.
//!
//! The agents' Chrome closes after a quarter of an hour with nothing to do
//! (`service::IDLE`). Chrome drops every cookie without an end date as it
//! exits, and for many sites that cookie *is* the sign-in: the user signed in
//! once, and the next visit showed the form again (#69). So those cookies are
//! read before it closes and given back to the next Chrome on the same
//! profile. In memory only, never written down or logged: quitting the app or
//! switching the agents' browser off ends them, as closing a browser does.

use std::sync::Mutex;

use serde_json::{json, Value};

/// What the last Chrome held, ready for `Storage.setCookies`.
static KEPT: Mutex<Vec<Value>> = Mutex::new(Vec::new());

fn kept() -> std::sync::MutexGuard<'static, Vec<Value>> {
    KEPT.lock().unwrap_or_else(|e| e.into_inner())
}

/// Before `browser` closes: remember its session cookies. One that doesn't
/// answer leaves what was remembered before.
pub fn keep(call: impl Fn(&str, Value) -> Result<Value, String>) {
    if let Ok(found) = call("Storage.getCookies", json!({})) {
        *kept() = all(&found).iter().filter_map(for_setting).collect();
    }
}

/// Into a Chrome just started: what the last one held, except a cookie the
/// profile has now (signed in again since, in a plain window), which is newer.
pub fn put_back(call: impl Fn(&str, Value) -> Result<Value, String>) {
    let ours = std::mem::take(&mut *kept());
    if ours.is_empty() {
        return;
    }
    let Ok(now) = call("Storage.getCookies", json!({})) else {
        *kept() = ours;
        return;
    };
    let there: Vec<Value> = all(&now).iter().map(name_of).collect();
    for c in ours.iter().filter(|c| !there.contains(&name_of(c))) {
        // One at a time: Chrome refuses a whole batch over one it won't take.
        let _ = call("Storage.setCookies", json!({ "cookies": [c] }));
    }
}

/// Switched off: nothing is given back.
pub fn forget() {
    kept().clear();
}

fn all(answer: &Value) -> &[Value] {
    answer["cookies"].as_array().map_or(&[], Vec::as_slice)
}

/// A session cookie as `Storage.setCookies` takes it; `None` for one with an
/// end date, which the profile keeps by itself.
fn for_setting(c: &Value) -> Option<Value> {
    if c["session"] != true {
        return None;
    }
    let mut out = c.as_object()?.clone();
    for read_only in ["size", "session", "expires"] {
        out.remove(read_only);
    }
    // Set for one host alone (no leading dot, as every `__Host-` one is):
    // named by address, or Chrome would widen it to the host's subdomains.
    let domain = c["domain"].as_str()?;
    if !domain.starts_with('.') {
        let scheme = if c["secure"] == true { "https" } else { "http" };
        let path = c["path"].as_str().unwrap_or("/");
        out.insert("url".into(), json!(format!("{scheme}://{domain}{path}")));
        out.remove("domain");
    }
    Some(Value::Object(out))
}

/// What makes two cookies the same one, from either shape above.
fn name_of(c: &Value) -> Value {
    let host = c["domain"].as_str().map(str::to_string).or_else(|| {
        let rest = c["url"].as_str()?.split_once("://")?.1;
        Some(rest.split('/').next()?.to_string())
    });
    json!([c["name"], host, c["path"], c["partitionKey"]])
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::RefCell;

    fn cookie(name: &str, domain: &str, session: bool) -> Value {
        json!({
            "name": name, "value": "v", "domain": domain, "path": "/", "size": 5,
            "expires": if session { -1.0 } else { 1.9e9 }, "session": session,
            "httpOnly": true, "secure": true, "sameSite": "Lax",
        })
    }

    /// One test: what's kept is one for the whole app.
    #[test]
    fn a_sign_in_outlives_the_browser_closing_and_nothing_newer_is_overwritten() {
        let before = json!({ "cookies": [
            cookie("sess", "os.example.com", true),
            cookie("wide", ".example.com", true),
            cookie("again", "b.example.com", true),
            cookie("lasting", "os.example.com", false),
        ]});
        keep(|_, _| Ok(before.clone()));
        // A Chrome too busy to answer doesn't lose them.
        keep(|_, _| Err("timed out".into()));

        let set = RefCell::new(Vec::new());
        let started = |method: &str, p: Value| {
            if method == "Storage.setCookies" {
                set.borrow_mut().push(p["cookies"][0].clone());
                return Ok(json!({}));
            }
            // Signed in to b.example.com again since, in a plain window.
            Ok(json!({ "cookies": [cookie("again", "b.example.com", false)] }))
        };
        put_back(started);
        let got = set.take();
        assert_eq!(got.len(), 2, "{got:?}");
        assert_eq!(got[0]["name"], "sess");
        assert_eq!(got[0]["url"], "https://os.example.com/");
        assert!(got[0].get("domain").is_none(), "stays for that host alone");
        assert_eq!(got[1]["domain"], ".example.com");
        for c in &got {
            assert!(c.get("expires").is_none(), "still ends with the browser");
            assert_eq!(c["httpOnly"], true);
        }
        // Given back once.
        put_back(started);
        assert!(set.take().is_empty());

        // Switched off in between: gone.
        keep(|_, _| Ok(before.clone()));
        forget();
        put_back(started);
        assert!(set.take().is_empty());
    }
}

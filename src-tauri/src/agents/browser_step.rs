//! What a browser step acts on, as the app itself read it: the page
//! (`host/path`), the control's label and Chrome's own id for it, the point
//! for a click by position, and the words typed there. Written into the
//! arguments a step is judged with, so a card, a late Allow, a one-time pass and the open card a
//! repeated ask joins all mean that control; read again right before the
//! step runs ([`still_there`]).
use crate::agent_browser::axtree::{self, RefTarget};
use crate::agent_browser::page::PageCdp;
use serde_json::{json, Value};
use std::collections::HashMap;
use std::sync::Mutex;

/// Where it is written. No browser tool takes a `frame`, and every card
/// already leaves that key out of its rows (`browser_gate::INTERNAL_KEYS`,
/// `approvalFields.ts`), on phones that haven't updated too.
pub const ON: &str = "frame";

pub const CHANGED: &str =
    "The page changed, so nothing was done. Read it again (read_page or find), then take the step.";

/// What a tool call names its control by.
#[derive(Debug, Clone, PartialEq)]
pub enum By {
    Ref(String),
    Point(f64, f64),
    /// Whatever has the keyboard.
    Focus,
    /// Nothing that can be read.
    Unnamed,
}

/// How this call names what it acts on. `None`: it acts on no control.
pub fn by(name: &str, args: &Value) -> Option<By> {
    let named = args
        .get("ref")
        .and_then(Value::as_str)
        .map(|r| By::Ref(r.trim().to_string()));
    match name {
        "click" => Some(named.unwrap_or_else(|| {
            match (
                args.get("x").and_then(Value::as_f64),
                args.get("y").and_then(Value::as_f64),
            ) {
                (Some(x), Some(y)) if x >= 0.0 && y >= 0.0 => By::Point(x, y),
                _ => By::Unnamed,
            }
        })),
        "type" => Some(named.unwrap_or(By::Focus)),
        "select" | "upload" | "attach_image" => Some(named.unwrap_or(By::Unnamed)),
        "press" => {
            let key = args.get("key").and_then(Value::as_str).unwrap_or("");
            use crate::agent_browser::keys::Key;
            let edits = [Key::Tab, Key::Escape];
            Key::parse(key)
                .filter(|k| !edits.contains(k))
                .map(|_| By::Focus)
        }
        _ => None,
    }
}

/// A page as a step is held to it: `host/path`, and its parameters as a
/// hash (they may carry a token). The fragment is left out (Gmail rewrites
/// it as it saves), and so is a parameter that only says true or false (a
/// composer opening).
pub fn address(url: &str) -> Option<String> {
    use sha2::{Digest, Sha256};
    let place = super::browser_gate::page_place(url)?;
    let query: Vec<(String, String)> = url::Url::parse(url)
        .ok()?
        .query_pairs()
        .into_owned()
        .filter(|(_, v)| !matches!(v.to_ascii_lowercase().as_str(), "" | "true" | "false"))
        .collect();
    if query.is_empty() {
        return Some(place);
    }
    let hash = hex::encode(Sha256::digest(json!(query).to_string().as_bytes()));
    Some(format!("{place}?{}", &hash[..16]))
}

/// The address each tab had when its refs were read: (page memory, tab).
type Read = HashMap<(String, u64), Option<String>>;
static READ_AT: Mutex<Option<Read>> = Mutex::new(None);

pub fn note_read(key: &str, tab: u64, url: &str) {
    let mut guard = READ_AT.lock().unwrap_or_else(|e| e.into_inner());
    let map = guard.get_or_insert_with(HashMap::new);
    if map.len() > 2000 {
        map.clear();
    }
    map.insert((key.to_string(), tab), address(url));
}

/// Whether the tab still shows the page its refs were read on.
pub fn as_read(key: &str, tab: u64, url: &str) -> bool {
    READ_AT
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .as_ref()
        .and_then(|m| m.get(&(key.to_string(), tab)))
        .is_none_or(|at| *at == address(url))
}

/// A step on a ref that names nothing on the page as it is now: there is
/// nothing to ask about.
pub fn gone(name: &str, judged: &Value) -> bool {
    matches!(by(name, judged), Some(By::Ref(_))) && judged[ON]["node"].is_null()
}

/// What the app read about the step's control. `unknown`: the page or the
/// control couldn't be read, so an Allow is for this one call only.
pub fn describe(
    by: &By,
    page: Option<&str>,
    found: Option<&RefTarget>,
    words: Option<String>,
) -> Value {
    let mut on = json!({
        "page": page,
        "label": found.map(|t| t.label.as_str()),
        "node": found.map(|t| t.backend_node_id),
    });
    if let By::Point(x, y) = by {
        on["x"] = json!(x);
        on["y"] = json!(y);
    }
    if let Some(words) = words {
        on["words"] = json!(words);
    }
    if page.is_none() || found.is_none() {
        on["unknown"] = json!(true);
    }
    on
}

/// `args` with what the app read; whatever the agent wrote there is dropped.
pub fn with(args: &Value, on: Option<Value>) -> Value {
    let mut args = args.clone();
    if let Some(o) = args.as_object_mut() {
        o.remove(ON);
        if let Some(on) = on {
            o.insert(ON.into(), on);
        }
    }
    args
}

fn is_browser(tool: &str) -> bool {
    super::browser_gate::is_own_browser(tool) || tool.starts_with(super::browser_gate::SERVER)
}

/// The step acts on something the app couldn't read: an Allow that comes
/// late has nothing to be held to, so it isn't kept for a later call.
pub fn unknown(tool: &str, input: &Value) -> bool {
    is_browser(tool) && input[ON]["unknown"] == json!(true)
}

/// The input an Allow is compared by. Chrome's id says which control, so
/// the ref it had on one read doesn't count.
pub fn compared(tool: &str, input: &mut Value) {
    if super::browser_gate::is_own_browser(tool) && input[ON]["node"].is_i64() {
        if let Some(o) = input.as_object_mut() {
            o.remove("ref");
        }
    }
}

/// What is there now, for a step named by position or by the keyboard's
/// place. A ref's control comes from the read that numbered it.
pub fn look(page: &impl PageCdp, by: &By) -> Option<RefTarget> {
    match by {
        By::Point(x, y) => page.control_at(*x, *y),
        By::Focus => axtree::focused(&page.ax_nodes().ok()?),
        By::Ref(_) | By::Unnamed => None,
    }
}

/// The step is about to run and `key`'s page memory notes what it types:
/// `on` with those words added, for [`still_there`]. `Err`: other words were
/// typed since it was judged. A step that acts on no control has none.
pub fn noting_words(
    key: &str,
    name: &str,
    judged: &Value,
    note: impl FnOnce(),
) -> Result<Option<Value>, String> {
    let words = || json!(super::browser_gate::words_mark(key));
    let Some(mut on) = judged.get(ON).cloned() else {
        note();
        return Ok(None);
    };
    if on["words"] != words() {
        return Err(CHANGED.to_string());
    }
    note();
    if matches!(name, "type" | "select") {
        on["words"] = words();
    }
    Ok(Some(on))
}

/// A key this browser can't press (one with a modifier held, a letter):
/// told at once, never on a card.
pub fn unpressable(name: &str, args: &Value) -> Option<String> {
    let key = args.get("key").and_then(Value::as_str).unwrap_or("");
    (name == "press" && crate::agent_browser::keys::Key::parse(key).is_none()).then(|| {
        format!("\"{key}\" isn't a key this browser presses. One of: Enter, Tab, Escape, Backspace, Delete, Space, the arrows, PageUp, PageDown, Home, End.")
    })
}

/// Right before the step runs: the same page, and the same control with the
/// same label (for a position, under that point; for a key, with the
/// keyboard). `url`: the tab's address now. `on`: what it was judged by.
/// `words`: what is typed there now.
pub fn still_there(
    page: &impl PageCdp,
    by: &By,
    url: &str,
    node: Option<i64>,
    on: &Value,
    words: Option<String>,
) -> Result<(), String> {
    let changed = || Err(CHANGED.to_string());
    if on["page"] != json!(address(url)) || on["words"] != json!(words) {
        return changed();
    }
    let now = match by {
        By::Unnamed => return Ok(()),
        By::Ref(_) => {
            let Some(id) = node else { return changed() };
            page.ax_nodes().ok().and_then(|n| axtree::control(&n, id))
        }
        By::Point(..) | By::Focus => look(page, by),
    };
    let same = json!(now.as_ref().map(|t| t.backend_node_id)) == on["node"]
        && json!(now.as_ref().map(|t| t.label.as_str())) == on["label"];
    if same {
        Ok(())
    } else {
        changed()
    }
}

#[cfg(test)]
#[path = "browser_step_tests.rs"]
mod tests;

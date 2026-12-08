//! Picking an option of a native `<select>` (`select_option`).
//!
//! A click on an option never works: a closed select's options have no box
//! on the page ("That control isn't on the page any more"), and on a Mac the
//! open list is a native menu the page can't reach, so arrow keys and Space
//! open it instead of moving (GoDaddy DNS, Add New Record → Type, 28 Nov and
//! 8 Dec). What does work, in every Chrome, is what a person does with the
//! keyboard: focus the select and type the option's words. Chrome itself
//! then picks it and fires `input` and `change`, so a React-controlled
//! select updates like it does for a person (tested in Chrome 1xx on this
//! Mac, windowed and headless, with a React-style value tracker).
//!
//! No page script is needed, so it works with the Mogbot for Chrome already
//! installed: only `DOM.describeNode` (the options), a click, key events and
//! the accessibility tree (what is picked now), all on the relay's list.

use serde_json::{json, Value};
use std::time::Duration;

use super::page::PageCdp;

/// One option of a select, as the page has it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Choice {
    /// What the list shows: its `label` attribute, else its text.
    pub label: String,
    /// What the form sends: its `value` attribute, else its text.
    pub value: String,
    pub disabled: bool,
}

/// The select is not one this can pick in: what to do instead.
pub const NOT_NATIVE: &str = "That isn't a native dropdown (a <select>). Click it to open its list, read the page, then click the option.";
pub const MULTIPLE: &str = "That list takes several picks. Click each option you want.";
pub const DISABLED: &str = "That dropdown is switched off on the page right now.";

/// Spaces folded to one, trimmed: how Chrome compares labels.
pub fn fold(s: &str) -> String {
    s.split_whitespace().collect::<Vec<_>>().join(" ")
}

fn attr<'a>(node: &'a Value, name: &str) -> Option<&'a str> {
    let a = node.get("attributes")?.as_array()?;
    a.chunks(2)
        .find(|kv| kv.first().and_then(Value::as_str) == Some(name))
        .and_then(|kv| kv.get(1).and_then(Value::as_str))
}

fn text_of(node: &Value, out: &mut String) {
    if node.get("nodeType").and_then(Value::as_i64) == Some(3) {
        out.push_str(node.get("nodeValue").and_then(Value::as_str).unwrap_or(""));
    }
    for c in node
        .get("children")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
    {
        text_of(c, out);
    }
}

/// The select's options from `DOM.describeNode` (depth -1), groups included.
/// `Err` when the node isn't a select this can pick in. Pure.
pub fn choices(node: &Value) -> Result<Vec<Choice>, &'static str> {
    if node.get("nodeName").and_then(Value::as_str) != Some("SELECT") {
        return Err(NOT_NATIVE);
    }
    if attr(node, "multiple").is_some() {
        return Err(MULTIPLE);
    }
    if attr(node, "disabled").is_some() {
        return Err(DISABLED);
    }
    let mut out = Vec::new();
    fn walk(node: &Value, group_off: bool, out: &mut Vec<Choice>) {
        for c in node
            .get("children")
            .and_then(Value::as_array)
            .into_iter()
            .flatten()
        {
            match c.get("nodeName").and_then(Value::as_str) {
                Some("OPTION") => {
                    let mut t = String::new();
                    text_of(c, &mut t);
                    let text = fold(&t);
                    let label = attr(c, "label")
                        .map(fold)
                        .filter(|l| !l.is_empty())
                        .unwrap_or_else(|| text.clone());
                    out.push(Choice {
                        label,
                        value: attr(c, "value").map(str::to_string).unwrap_or(text),
                        disabled: group_off || attr(c, "disabled").is_some(),
                    });
                }
                Some("OPTGROUP") => walk(c, group_off || attr(c, "disabled").is_some(), out),
                _ => {}
            }
        }
    }
    walk(node, false, &mut out);
    Ok(out)
}

/// The option `want` names: its label, else its value, compared without
/// case or extra spaces. Pure.
pub fn pick<'a>(choices: &'a [Choice], want: &str) -> Result<&'a Choice, String> {
    let w = fold(want).to_lowercase();
    let found = choices
        .iter()
        .find(|c| c.label.to_lowercase() == w)
        .or_else(|| choices.iter().find(|c| c.value.trim().to_lowercase() == w));
    match found {
        Some(c) if c.disabled => Err(format!("“{}” is switched off in that list.", c.label)),
        Some(c) if c.label.is_empty() => Err(
            "That option has no words to pick it by. Click the dropdown and pick it there.".into(),
        ),
        Some(c) => Ok(c),
        None => {
            let shown: Vec<String> = choices
                .iter()
                .filter(|c| !c.disabled)
                .take(40)
                .map(|c| format!("“{}”", c.label))
                .collect();
            Err(format!(
                "No option “{}” there. It has: {}.",
                want.trim(),
                shown.join(", ")
            ))
        }
    }
}

/// How many options start with `label`'s first letter: the most presses of
/// that letter it takes to cycle onto it. Pure.
pub fn cycle_len(choices: &[Choice], label: &str) -> usize {
    let Some(first) = label.chars().next().map(|c| c.to_lowercase().to_string()) else {
        return 0;
    };
    choices
        .iter()
        .filter(|c| c.label.to_lowercase().starts_with(&first))
        .count()
}

/// The key events for typing one character into a focused select. Pure.
pub fn char_events(ch: char) -> (Value, Value) {
    let s = ch.to_string();
    let up = ch.to_ascii_uppercase();
    let (code, vk) = if up.is_ascii_uppercase() {
        (format!("Key{up}"), up as i64)
    } else if ch.is_ascii_digit() {
        (format!("Digit{ch}"), ch as i64)
    } else {
        (String::new(), 0)
    };
    let mut down = json!({ "type": "keyDown", "key": s, "text": s, "unmodifiedText": s });
    let mut keyup = json!({ "type": "keyUp", "key": s });
    if vk != 0 {
        for e in [&mut down, &mut keyup] {
            e["code"] = json!(code);
            e["windowsVirtualKeyCode"] = json!(vk);
        }
    }
    (down, keyup)
}

/// What the select shows now, whether its list is open and whether it has
/// focus, from the accessibility tree. Pure.
pub fn shown(nodes: &[Value], backend_node_id: i64) -> Option<(String, bool, bool)> {
    let n = nodes
        .iter()
        .find(|n| n.get("backendDOMNodeId").and_then(Value::as_i64) == Some(backend_node_id))?;
    let value = n
        .pointer("/value/value")
        .and_then(Value::as_str)
        .map(fold)
        .unwrap_or_default();
    let on = |name: &str| {
        n.get("properties")
            .and_then(Value::as_array)
            .into_iter()
            .flatten()
            .any(|p| {
                p.get("name").and_then(Value::as_str) == Some(name)
                    && p.pointer("/value/value").and_then(Value::as_bool) == Some(true)
            })
    };
    Some((value, on("expanded"), on("focused")))
}

/// The click didn't put focus in the select (an overlay, a sign-in box or
/// another field took it): no key is sent, so nothing lands anywhere else.
pub const NOT_FOCUSED: &str = "Couldn't put the cursor in that dropdown, so nothing was typed. Take a screenshot: something may be covering it.";

/// Chrome forgets what was typed into a list after a second.
const TYPEAHEAD_RESET: Duration = Duration::from_millis(1100);

/// Pick `want` in the select `backend_node_id`: focus it with `focus` (a
/// click at its centre, made the caller's way), type the option's words,
/// check what it shows; if another option shares the start (`A` and
/// `AAAA`), press its first letter until it shows. Returns the label picked.
pub fn select_option<P: PageCdp + ?Sized>(
    p: &P,
    backend_node_id: i64,
    want: &str,
    focus: impl Fn(f64, f64) -> Result<(), String>,
) -> Result<String, String> {
    let gone = "That control isn't on the page any more. Read the page again.";
    let d = p
        .cdp(
            "DOM.describeNode",
            json!({ "backendNodeId": backend_node_id, "depth": -1 }),
        )
        .map_err(|_| gone.to_string())?;
    let all = choices(&d["node"]).map_err(str::to_string)?;
    let target = pick(&all, want)?.clone();
    // (picked, list open, has focus). Chrome marks the focused node in the
    // tree in every tab, front or behind, windowed or headless (8 Dec).
    let is_it = |p: &P| -> Result<(bool, bool, bool), String> {
        let (now, open, focused) = shown(&p.ax_nodes()?, backend_node_id).unwrap_or_default();
        Ok((
            now.to_lowercase() == target.label.to_lowercase(),
            open,
            focused,
        ))
    };
    let close_if_open = |p: &P, open: bool| {
        // Escape only while its own list is open: on a closed select it would
        // reach the page, and could close the dialog the form is in.
        if open {
            let _ = p.key(super::keys::Key::Escape);
        }
    };
    let type_char = |p: &P, ch: char| -> Result<(), String> {
        let (down, up) = char_events(ch);
        p.cdp("Input.dispatchKeyEvent", down)?;
        p.cdp("Input.dispatchKeyEvent", up)?;
        Ok(())
    };
    let (already, _, _) = is_it(p)?;
    if already {
        return Ok(target.label);
    }
    let (x, y) = p.center_of(backend_node_id)?;
    focus(x, y)?;
    std::thread::sleep(Duration::from_millis(150));
    // Keys go wherever focus is, not where the gate looked: only into the
    // select itself, never a password box, a shortcut or another field.
    let (_, open, focused) = is_it(p)?;
    if !focused {
        close_if_open(p, open);
        return Err(NOT_FOCUSED.into());
    }
    for ch in target.label.chars() {
        type_char(p, ch)?;
    }
    std::thread::sleep(Duration::from_millis(150));
    let (ok, open, _) = is_it(p)?;
    if ok {
        close_if_open(p, open);
        return Ok(target.label);
    }
    // Another option starts the same way: its first letter cycles onto it.
    let first = target.label.chars().next().unwrap_or(' ');
    let mut open = open;
    for _ in 0..=cycle_len(&all, &target.label) {
        std::thread::sleep(TYPEAHEAD_RESET);
        let (_, o, focused) = is_it(p)?;
        if !focused {
            close_if_open(p, o);
            return Err(NOT_FOCUSED.into());
        }
        type_char(p, first)?;
        std::thread::sleep(Duration::from_millis(100));
        let (ok, o, _) = is_it(p)?;
        open = o;
        if ok {
            close_if_open(p, open);
            return Ok(target.label);
        }
    }
    close_if_open(p, open);
    let (now, _, _) = shown(&p.ax_nodes()?, backend_node_id).unwrap_or_default();
    Err(format!(
        "Typing “{}” into that list left “{now}” picked. Take a screenshot to see the form, then try clicking the dropdown and the option.",
        target.label
    ))
}

#[cfg(test)]
#[path = "select_tests.rs"]
mod tests;

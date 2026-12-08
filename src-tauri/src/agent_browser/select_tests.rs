use super::*;
use crate::agent_browser::page::METHODS;
use std::cell::RefCell;

/// A page with one native select (backend id 3) that answers keys the way
/// Chrome's type-to-pick does: letters typed close together are one prefix;
/// one letter (or the same letter again) moves to the next option starting
/// with it, wrapping.
struct Select {
    labels: Vec<&'static str>,
    selected: RefCell<usize>,
    typed: RefCell<String>,
    fresh: RefCell<bool>,
    sent: RefCell<Vec<(String, Value)>>,
    /// Whether the box exists (a hidden select has none).
    sized: bool,
    /// Whether the select has focus (the click focuses it unless `steals`).
    focused: RefCell<bool>,
    /// Something over the select takes the click: focus never reaches it.
    steals: bool,
    /// Focus moves away after this many characters (a page script).
    lose_after: Option<usize>,
}

fn select(labels: &[&'static str]) -> Select {
    Select {
        labels: labels.to_vec(),
        selected: RefCell::new(0),
        typed: RefCell::new(String::new()),
        fresh: RefCell::new(true),
        sent: RefCell::new(Vec::new()),
        sized: true,
        focused: RefCell::new(false),
        steals: false,
        lose_after: None,
    }
}

impl Select {
    fn node(&self) -> Value {
        json!({
            "nodeName": "SELECT", "backendNodeId": 3, "attributes": ["id", "type"],
            "children": self.labels.iter().map(|l| json!({
                "nodeName": "OPTION", "attributes": ["value", l.to_lowercase()],
                "children": [{ "nodeType": 3, "nodeName": "#text", "nodeValue": format!("  {l} ") }]
            })).collect::<Vec<_>>()
        })
    }

    fn press(&self, ch: char) {
        let c = ch.to_ascii_lowercase();
        let mut t = self.typed.borrow_mut();
        if *self.fresh.borrow() {
            t.clear();
            *self.fresh.borrow_mut() = false;
        }
        t.push(c);
        let n = self.labels.len();
        let cur = *self.selected.borrow();
        let all_same = t.chars().all(|x| x == c);
        let found = if all_same {
            (1..=n)
                .map(|k| (cur + k) % n)
                .find(|&i| self.labels[i].to_lowercase().starts_with(c))
        } else {
            (0..n)
                .map(|k| (cur + k) % n)
                .find(|&i| self.labels[i].to_lowercase().starts_with(t.as_str()))
        };
        if let Some(i) = found {
            *self.selected.borrow_mut() = i;
        }
    }
}

impl PageCdp for Select {
    fn cdp(&self, method: &str, params: Value) -> Result<Value, String> {
        self.sent.borrow_mut().push((method.into(), params.clone()));
        Ok(match method {
            "DOM.describeNode" => json!({ "node": self.node() }),
            "DOM.getBoxModel" if self.sized => {
                json!({ "model": { "content": [10,10, 110,10, 110,30, 10,30] } })
            }
            "DOM.getBoxModel" => return Err("no box".into()),
            "Accessibility.getFullAXTree" => json!({ "nodes": [
                { "role": { "value": "textbox" }, "backendDOMNodeId": 9,
                  "properties": [{ "name": "focused", "value": { "value": !*self.focused.borrow() } }] },
                { "role": { "value": "combobox" }, "backendDOMNodeId": 3,
                  "value": { "value": self.labels[*self.selected.borrow()] },
                  "properties": [
                    { "name": "expanded", "value": { "value": false } },
                    { "name": "focused", "value": { "value": *self.focused.borrow() } }
                  ] }
            ] }),
            "Input.dispatchKeyEvent" if params["type"] == "keyDown" => {
                if !*self.focused.borrow() {
                    panic!("a key went to another node: {params}");
                }
                if let Some(ch) = params["text"].as_str().and_then(|s| s.chars().next()) {
                    self.press(ch);
                }
                let typed = self
                    .sent
                    .borrow()
                    .iter()
                    .filter(|(m, p)| m == "Input.dispatchKeyEvent" && p["type"] == "keyDown")
                    .count();
                if self.lose_after.is_some_and(|n| typed >= n) {
                    *self.focused.borrow_mut() = false;
                }
                json!({})
            }
            _ => json!({}),
        })
    }
}

/// Real Chrome forgets typing after a second: the fake forgets when the
/// driver waits that long, which it marks by asking for the tree first.
fn run(s: &Select, want: &str) -> Result<String, String> {
    select_option(s, 3, want, |_, _| {
        *s.fresh.borrow_mut() = true;
        *s.focused.borrow_mut() = !s.steals;
        Ok(())
    })
}

#[test]
fn types_the_options_words_and_checks_it_took() {
    let s = select(&["Select", "A", "AAAA", "CNAME", "MX", "NS", "TXT"]);
    assert_eq!(run(&s, "CNAME").unwrap(), "CNAME");
    assert_eq!(s.labels[*s.selected.borrow()], "CNAME");
    // Only methods the extension relays, and keys carry their text.
    for (m, p) in s.sent.borrow().iter() {
        assert!(METHODS.contains(&m.as_str()), "{m}");
        if m == "Input.dispatchKeyEvent" && p["type"] == "keyDown" {
            assert!(p["text"].is_string());
        }
    }
}

#[test]
fn by_value_or_any_case_and_already_picked_is_left_alone() {
    let s = select(&["Select", "A", "CNAME", "TXT"]);
    assert_eq!(run(&s, "txt").unwrap(), "TXT");
    let keys_before = s.sent.borrow().len();
    assert_eq!(run(&s, " TXT ").unwrap(), "TXT");
    assert!(
        !s.sent.borrow()[keys_before..]
            .iter()
            .any(|(m, _)| m.starts_with("Input.")),
        "already picked: nothing typed"
    );
}

#[test]
fn an_option_sharing_its_start_is_reached_by_its_first_letter() {
    // Typing "A" from "AAAA" lands on "A"; typing "AAAA" from "Select" cycles
    // A, AAAA, A, AAAA. Either way it ends on the one asked for.
    let s = select(&["Select", "A", "AAAA", "CNAME"]);
    *s.selected.borrow_mut() = 2;
    assert_eq!(run(&s, "A").unwrap(), "A");
    let s = select(&["Select", "A", "AA", "AAA", "CNAME"]);
    assert_eq!(run(&s, "AA").unwrap(), "AA");
    assert_eq!(s.labels[*s.selected.borrow()], "AA");
}

#[test]
fn says_what_is_there_when_the_option_isnt() {
    let s = select(&["Select", "A", "CNAME"]);
    let e = run(&s, "MX").unwrap_err();
    assert!(e.contains("No option “MX”"), "{e}");
    assert!(e.contains("“CNAME”"), "{e}");
    assert!(!s.sent.borrow().iter().any(|(m, _)| m.starts_with("Input.")));
}

#[test]
fn not_a_select_several_picks_or_off_say_what_to_do() {
    let div = json!({ "nodeName": "DIV", "attributes": [] });
    assert_eq!(choices(&div), Err(NOT_NATIVE));
    let multi = json!({ "nodeName": "SELECT", "attributes": ["multiple", ""] });
    assert_eq!(choices(&multi), Err(MULTIPLE));
    let off = json!({ "nodeName": "SELECT", "attributes": ["disabled", ""] });
    assert_eq!(choices(&off), Err(DISABLED));
}

#[test]
fn labels_groups_and_switched_off_options() {
    let node = json!({ "nodeName": "SELECT", "attributes": [], "children": [
        { "nodeName": "OPTION", "attributes": ["label", "Short", "value", "v1"],
          "children": [{ "nodeType": 3, "nodeValue": "Long words" }] },
        { "nodeName": "OPTGROUP", "attributes": ["disabled", ""], "children": [
            { "nodeName": "OPTION", "attributes": [], "children": [{ "nodeType": 3, "nodeValue": " In  group " }] }
        ] },
        { "nodeName": "OPTION", "attributes": ["disabled", ""], "children": [{ "nodeType": 3, "nodeValue": "Off" }] }
    ] });
    let c = choices(&node).unwrap();
    assert_eq!(
        c[0],
        Choice {
            label: "Short".into(),
            value: "v1".into(),
            disabled: false
        }
    );
    assert_eq!(c[1].label, "In group");
    assert_eq!(c[1].value, "In group");
    assert!(c[1].disabled && c[2].disabled);
    assert!(pick(&c, "v1").is_ok());
    assert!(pick(&c, "off").unwrap_err().contains("switched off"));
}

#[test]
fn a_hidden_select_says_so_and_types_nothing() {
    let mut s = select(&["Select", "CNAME"]);
    s.sized = false;
    assert!(run(&s, "CNAME").is_err());
    assert!(!s
        .sent
        .borrow()
        .iter()
        .any(|(m, _)| m == "Input.dispatchKeyEvent"));
}

#[test]
fn key_events_for_letters_digits_and_others() {
    let (d, u) = char_events('c');
    assert_eq!(d["code"], "KeyC");
    assert_eq!(d["windowsVirtualKeyCode"], 67);
    assert_eq!(d["text"], "c");
    assert_eq!(u["type"], "keyUp");
    assert_eq!(char_events('7').0["code"], "Digit7");
    let (d, _) = char_events('—');
    assert_eq!(d["text"], "—");
    assert!(d.get("code").is_none());
}

#[test]
fn a_click_that_doesnt_focus_the_select_types_nothing() {
    // A sign-in box or a dialog over the select takes the click: focus is on
    // another node, so not one key goes out.
    let mut s = select(&["Select", "A", "CNAME"]);
    s.steals = true;
    assert_eq!(run(&s, "CNAME").unwrap_err(), NOT_FOCUSED);
    assert!(!s
        .sent
        .borrow()
        .iter()
        .any(|(m, _)| m == "Input.dispatchKeyEvent"));
}

#[test]
fn focus_lost_before_a_cycling_press_stops_there() {
    // Typing "A" lands on "AAAA" first; a page script then moves focus. The
    // cycle checks focus before each press and stops without one more key.
    let mut s = select(&["Select", "AAAA", "A", "CNAME"]);
    s.lose_after = Some(1);
    assert_eq!(run(&s, "A").unwrap_err(), NOT_FOCUSED);
    let keys = s
        .sent
        .borrow()
        .iter()
        .filter(|(m, p)| m == "Input.dispatchKeyEvent" && p["type"] == "keyDown")
        .count();
    assert_eq!(keys, 1);
}

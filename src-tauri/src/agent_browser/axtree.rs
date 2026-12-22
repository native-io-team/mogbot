//! A page as an agent reads it: Chrome's accessibility tree
//! (`Accessibility.getFullAXTree`), as indented lines, every control with a
//! `ref` the click and type tools take.
//!
//! Refs are the app's own (`ref_1`, `ref_2`, …), mapped to Chrome's
//! `backendDOMNodeId`; each line's label (`button "Send"`) is what the gate
//! reads to tell a send from a look (`agents::browser_gate::sends`), so it is
//! taken from the tree Chrome built, never from the page's own words about
//! itself. Pure, for tests.

use serde_json::Value;
use std::collections::HashMap;

/// Roles a person acts on: each gets a ref.
const CONTROLS: &[&str] = &[
    "button",
    "link",
    "textbox",
    "searchbox",
    "combobox",
    "checkbox",
    "radio",
    "menuitem",
    "menuitemcheckbox",
    "menuitemradio",
    "tab",
    "option",
    "switch",
    "slider",
    "spinbutton",
    "listbox",
    "treeitem",
    "textarea",
];

/// Roles that add nothing but nesting.
const SKIP: &[&str] = &[
    "none",
    "generic",
    "InlineTextBox",
    "LineBreak",
    "presentation",
    "ignored",
    "LayoutTable",
    "LayoutTableRow",
    "LayoutTableCell",
];

/// Roles shown even without a name: they give the page its shape.
const LANDMARKS: &[&str] = &[
    "main",
    "navigation",
    "banner",
    "contentinfo",
    "form",
    "dialog",
    "alertdialog",
    "search",
    "region",
    "list",
    "table",
];

/// The most a page read returns, so one huge page can't fill a turn.
pub const MAX_CHARS: usize = 14_000;

/// One control a ref names.
#[derive(Debug, Clone, PartialEq)]
pub struct RefTarget {
    pub backend_node_id: i64,
    /// `button "Send"`: the role and Chrome's computed name.
    pub label: String,
}

/// What a read produced.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct Rendered {
    pub text: String,
    pub refs: HashMap<String, RefTarget>,
    /// The tree had more than fitted.
    pub truncated: bool,
    /// For a control inside a named dialog, form or region, that name
    /// (`ref_4` → `Contact us`): a card's words for where the control sits
    /// ("the unnamed button in “Contact us”"), never part of its label.
    pub places: HashMap<String, String>,
}

/// Roles whose name says where the controls inside them are.
const PLACES: &[&str] = &[
    "dialog",
    "alertdialog",
    "form",
    "region",
    "group",
    "radiogroup",
    "toolbar",
    "navigation",
    "tabpanel",
    "menu",
    "search",
    "article",
];

/// Roles (other than controls) whose name is what a person sees there.
const WORDED: &[&str] = &[
    "cell",
    "gridcell",
    "row",
    "columnheader",
    "rowheader",
    "heading",
    "image",
    "img",
    "listitem",
];

/// The elements that show words of their own and are not controls, each as
/// (`backendDOMNodeId`, `text "Field 12"` or `cell "Field 12"`), in the
/// tree's order: what a click by position that lands on no control may be
/// described by, once its box is known ([`under_point`]). Only what Chrome
/// shows to a person: ignored nodes and their text are left out. Pure.
pub fn worded(nodes: &[Value]) -> Vec<(i64, String)> {
    let by_id: HashMap<&str, &Value> = nodes
        .iter()
        .filter_map(|n| Some((n.get("nodeId")?.as_str()?, n)))
        .collect();
    let shown = |n: &Value| n.get("ignored").and_then(Value::as_bool) != Some(true);
    let mut order: Vec<i64> = Vec::new();
    let mut words: HashMap<i64, (Option<String>, Vec<String>)> = HashMap::new();
    for n in nodes {
        if !shown(n) {
            continue;
        }
        let role = field(n, "role").unwrap_or("");
        let name = field(n, "name").unwrap_or("").trim();
        if name.is_empty() || CONTROLS.contains(&role) {
            continue;
        }
        if role == "StaticText" {
            // The element holding the text: its box is the text's place.
            let holder = n
                .get("parentId")
                .and_then(Value::as_str)
                .and_then(|p| by_id.get(p))
                .filter(|p| !CONTROLS.contains(&field(p, "role").unwrap_or("")))
                .and_then(|p| p.get("backendDOMNodeId").and_then(Value::as_i64));
            if let Some(id) = holder {
                let e = words.entry(id).or_insert_with(|| {
                    order.push(id);
                    (None, Vec::new())
                });
                e.1.push(name.to_string());
            }
        } else if WORDED.contains(&role) {
            if let Some(id) = n.get("backendDOMNodeId").and_then(Value::as_i64) {
                let e = words.entry(id).or_insert_with(|| {
                    order.push(id);
                    (None, Vec::new())
                });
                e.0 = Some(format!("{role} \"{}\"", clip(name, 120)));
            }
        }
    }
    order
        .into_iter()
        .filter_map(|id| {
            let (named, texts) = words.remove(&id)?;
            let label =
                named.unwrap_or_else(|| format!("text \"{}\"", clip(&texts.join(" "), 120)));
            Some((id, label))
        })
        .collect()
}

/// `button "Send"`: how a control is named everywhere.
fn label_of(role: &str, name: &str) -> String {
    if name.is_empty() {
        role.to_string()
    } else {
        format!("{role} \"{}\"", clip(name, 120))
    }
}

/// A node as a [`RefTarget`], if it is a control a read would number.
fn as_control(n: &Value) -> Option<RefTarget> {
    let role = field(n, "role").unwrap_or("");
    let ignored = n.get("ignored").and_then(Value::as_bool) == Some(true);
    if ignored || !CONTROLS.contains(&role) {
        return None;
    }
    Some(RefTarget {
        backend_node_id: n.get("backendDOMNodeId").and_then(Value::as_i64)?,
        label: label_of(role, field(n, "name").unwrap_or("").trim()),
    })
}

/// Every control in the tree, in its order, however long the page. Pure.
pub fn controls(nodes: &[Value]) -> Vec<RefTarget> {
    nodes.iter().filter_map(as_control).collect()
}

/// The control Chrome gave this id, as it is named now. Pure.
pub fn control(nodes: &[Value], backend_node_id: i64) -> Option<RefTarget> {
    controls(nodes)
        .into_iter()
        .find(|c| c.backend_node_id == backend_node_id)
}

/// Things that are no control but can hold the keyboard and take no text: a
/// message in a list.
const HOLDERS: &[&str] = &["row", "listitem", "article"];

/// The control, or the row, with the keyboard. `None` when it is the page
/// itself, something edited in place, or inside another frame (only the main
/// frame's tree is read). Pure.
pub fn focused(nodes: &[Value]) -> Option<RefTarget> {
    nodes
        .iter()
        .filter(|n| prop(n, "focused").and_then(|v| v.as_bool()) == Some(true))
        .find_map(|n| {
            as_control(n).or_else(|| {
                let role = field(n, "role")?;
                if !HOLDERS.contains(&role) || prop(n, "editable").is_some() {
                    return None;
                }
                Some(RefTarget {
                    backend_node_id: n.get("backendDOMNodeId").and_then(Value::as_i64)?,
                    label: label_of(role, field(n, "name").unwrap_or("").trim()),
                })
            })
        })
}

/// The label of the smallest box (a CDP quad: eight numbers) holding the
/// point, among those `keep` lets through. A box with no area holds
/// nothing. Pure.
pub fn under_point(
    boxes: &[(String, Vec<f64>)],
    x: f64,
    y: f64,
    keep: impl Fn(&str) -> bool,
) -> Option<String> {
    index_under(boxes, x, y, keep).map(|i| boxes[i].0.clone())
}

/// [`under_point`], as which of `boxes`. Pure.
pub fn index_under(
    boxes: &[(String, Vec<f64>)],
    x: f64,
    y: f64,
    keep: impl Fn(&str) -> bool,
) -> Option<usize> {
    boxes
        .iter()
        .enumerate()
        .filter(|(_, (label, q))| q.len() == 8 && keep(label))
        .filter_map(|(i, (_, q))| {
            let xs = [q[0], q[2], q[4], q[6]];
            let ys = [q[1], q[3], q[5], q[7]];
            let (x0, x1) = (
                xs.iter().cloned().fold(f64::MAX, f64::min),
                xs.iter().cloned().fold(f64::MIN, f64::max),
            );
            let (y0, y1) = (
                ys.iter().cloned().fold(f64::MAX, f64::min),
                ys.iter().cloned().fold(f64::MIN, f64::max),
            );
            (x >= x0 && x <= x1 && y >= y0 && y <= y1 && x1 > x0 && y1 > y0)
                .then_some((i, (x1 - x0) * (y1 - y0)))
        })
        .min_by(|a, b| a.1.total_cmp(&b.1))
        .map(|(i, _)| i)
}

fn field<'a>(n: &'a Value, k: &str) -> Option<&'a str> {
    n.get(k)?.get("value")?.as_str()
}

fn clip(s: &str, n: usize) -> String {
    let s = s.split_whitespace().collect::<Vec<_>>().join(" ");
    if s.chars().count() > n {
        s.chars().take(n).collect::<String>() + "…"
    } else {
        s
    }
}

fn prop(n: &Value, name: &str) -> Option<Value> {
    n.get("properties")?
        .as_array()?
        .iter()
        .find(|p| p.get("name").and_then(Value::as_str) == Some(name))
        .and_then(|p| p.get("value")?.get("value").cloned())
}

/// A field whose value must never be read out: a password, or anything
/// named like one.
fn secret_field(role: &str, name: &str, n: &Value) -> bool {
    let lower = name.to_ascii_lowercase();
    matches!(role, "textbox" | "searchbox" | "combobox")
        && (lower.contains("password")
            || lower.contains("passcode")
            || lower.contains("one-time")
            || lower.contains("verification code")
            || prop(n, "protected").and_then(|v| v.as_bool()) == Some(true))
}

/// The lines for `nodes`, numbering refs from `first_ref`. `interactive`:
/// controls only (and the headings around them), for a shorter read.
pub fn render(nodes: &[Value], interactive: bool) -> Rendered {
    let by_id: HashMap<&str, &Value> = nodes
        .iter()
        .filter_map(|n| Some((n.get("nodeId")?.as_str()?, n)))
        .collect();
    let root = nodes
        .iter()
        .find(|n| n.get("parentId").is_none())
        .or_else(|| nodes.first());
    let mut out = Rendered::default();
    let Some(root) = root else { return out };
    let mut next = 1usize;
    // The named places met so far; each node carries the one it is in.
    let mut places: Vec<String> = Vec::new();
    // Depth-first, iteratively: a deep page can't blow the stack.
    let mut stack: Vec<(&Value, usize, Option<usize>)> = vec![(root, 0, None)];
    while let Some((n, depth, place)) = stack.pop() {
        let ignored = n.get("ignored").and_then(Value::as_bool) == Some(true);
        let role = field(n, "role").unwrap_or("");
        let name = field(n, "name").unwrap_or("").trim();
        let mut child_place = place;
        if !ignored && !name.is_empty() && PLACES.contains(&role) {
            places.push(clip(name, 80));
            child_place = Some(places.len() - 1);
        }
        let mut child_depth = depth;
        let show = !ignored && !SKIP.contains(&role) && !role.is_empty();
        if show {
            let control = CONTROLS.contains(&role);
            let heading = role == "heading";
            let text = role == "StaticText";
            let wanted = if interactive {
                control || heading
            } else {
                control || heading || !name.is_empty() || LANDMARKS.contains(&role)
            };
            // Text that only repeats its parent's name adds nothing.
            if wanted && !(text && name.is_empty()) && role != "RootWebArea" {
                let mut line = format!("{}- ", "  ".repeat(depth.min(12)));
                if text {
                    line.push_str(&format!("text \"{}\"", clip(name, 200)));
                } else {
                    line.push_str(role);
                    if !name.is_empty() {
                        line.push_str(&format!(" \"{}\"", clip(name, 120)));
                    }
                }
                if control {
                    if let Some(v) = field(n, "value").filter(|v| !v.is_empty()) {
                        if !secret_field(role, name, n) {
                            line.push_str(&format!(" value=\"{}\"", clip(v, 80)));
                        }
                    }
                    if prop(n, "disabled").and_then(|v| v.as_bool()) == Some(true) {
                        line.push_str(" (disabled)");
                    }
                    if prop(n, "checked").and_then(|v| v.as_str().map(str::to_string))
                        == Some("true".into())
                    {
                        line.push_str(" (checked)");
                    }
                    if let Some(id) = n.get("backendDOMNodeId").and_then(Value::as_i64) {
                        let r = format!("ref_{next}");
                        next += 1;
                        let label = label_of(role, name);
                        line.push_str(&format!(" [{r}]"));
                        if let Some(p) = place {
                            out.places.insert(r.clone(), places[p].clone());
                        }
                        out.refs.insert(
                            r,
                            RefTarget {
                                backend_node_id: id,
                                label,
                            },
                        );
                    }
                }
                if out.text.len() + line.len() + 1 > MAX_CHARS {
                    out.truncated = true;
                    break;
                }
                out.text.push_str(&line);
                out.text.push('\n');
                child_depth = depth + 1;
            }
        }
        // A text node's children are its line boxes: nothing new.
        if role == "StaticText" {
            continue;
        }
        let kids: Vec<&Value> = n
            .get("childIds")
            .and_then(Value::as_array)
            .map(|ids| {
                ids.iter()
                    .filter_map(|i| i.as_str().and_then(|i| by_id.get(i).copied()))
                    .collect()
            })
            .unwrap_or_default();
        for k in kids.into_iter().rev() {
            stack.push((k, child_depth, child_place));
        }
    }
    if out.truncated {
        out.text
            .push_str("… (the page goes on: use find, or scroll and read again)\n");
    }
    out
}

/// The lines of `rendered` that mention `query` (any word, case aside).
pub fn find(rendered: &Rendered, query: &str) -> String {
    let words: Vec<String> = query
        .to_ascii_lowercase()
        .split_whitespace()
        .map(str::to_string)
        .collect();
    if words.is_empty() {
        return String::new();
    }
    rendered
        .text
        .lines()
        .filter(|l| {
            let lower = l.to_ascii_lowercase();
            words.iter().all(|w| lower.contains(w))
        })
        .map(str::trim)
        .take(60)
        .collect::<Vec<_>>()
        .join("\n")
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn node(
        id: &str,
        parent: Option<&str>,
        role: &str,
        name: &str,
        kids: &[&str],
        backend: i64,
    ) -> Value {
        let mut n = json!({
            "nodeId": id,
            "ignored": false,
            "role": { "type": "role", "value": role },
            "name": { "type": "computedString", "value": name },
            "childIds": kids,
            "backendDOMNodeId": backend,
        });
        if let Some(p) = parent {
            n["parentId"] = json!(p);
        }
        n
    }

    fn page() -> Vec<Value> {
        let mut pw = node("6", Some("1"), "textbox", "Password", &[], 16);
        pw["value"] = json!({ "type": "string", "value": "hunter2" });
        let mut email = node("5", Some("1"), "textbox", "Email", &[], 15);
        email["value"] = json!({ "type": "string", "value": "me@example.com" });
        vec![
            node(
                "1",
                None,
                "RootWebArea",
                "Sign in",
                &["2", "3", "4", "5", "6", "7"],
                10,
            ),
            node("2", Some("1"), "heading", "Welcome back", &[], 11),
            node("3", Some("1"), "StaticText", "Use your account", &[], 12),
            node("4", Some("1"), "generic", "", &[], 13),
            email,
            pw,
            node("7", Some("1"), "button", "Send now", &[], 17),
        ]
    }

    #[test]
    fn controls_get_refs_and_labels_the_gate_reads() {
        let r = render(&page(), false);
        assert!(r.text.contains("heading \"Welcome back\""));
        assert!(r.text.contains("text \"Use your account\""));
        assert!(r.text.contains("button \"Send now\" [ref_3]"), "{}", r.text);
        assert_eq!(r.refs["ref_3"].label, "button \"Send now\"");
        assert_eq!(r.refs["ref_3"].backend_node_id, 17);
        assert!(!r.text.contains("generic"));
    }

    #[test]
    fn a_password_value_is_never_read_out() {
        let r = render(&page(), false);
        assert!(r.text.contains("value=\"me@example.com\""));
        assert!(!r.text.contains("hunter2"), "{}", r.text);
        assert!(r.text.contains("textbox \"Password\" [ref_2]"));
    }

    #[test]
    fn interactive_keeps_controls_and_headings() {
        let r = render(&page(), true);
        assert!(!r.text.contains("Use your account"));
        assert!(r.text.contains("Welcome back"));
        assert_eq!(r.refs.len(), 3);
    }

    #[test]
    fn a_huge_page_is_cut_and_says_so() {
        let mut nodes = vec![node("r", None, "RootWebArea", "", &[], 1)];
        let ids: Vec<String> = (0..3000).map(|i| format!("n{i}")).collect();
        nodes[0]["childIds"] = json!(ids);
        for (i, id) in ids.iter().enumerate() {
            nodes.push(node(
                id,
                Some("r"),
                "link",
                &format!("Link number {i}"),
                &[],
                100 + i as i64,
            ));
        }
        let r = render(&nodes, false);
        assert!(r.truncated);
        assert!(r.text.len() <= MAX_CHARS + 100);
        assert!(r.text.ends_with("read again)\n"));
    }

    #[test]
    fn find_matches_every_word() {
        let r = render(&page(), false);
        assert_eq!(find(&r, "send"), "- button \"Send now\" [ref_3]");
        assert_eq!(find(&r, "nothing here"), "");
    }

    /// A fictional form: a named dialog holding a button with no name, a
    /// named button, and words that are no control.
    fn form() -> Vec<Value> {
        let mut hidden = node("t3", Some("d"), "StaticText", "Behind the dialog", &[], 9);
        hidden["ignored"] = json!(true);
        vec![
            node("r", None, "RootWebArea", "Fields", &["d", "b3", "c"], 1),
            node(
                "d",
                Some("r"),
                "dialog",
                "Contact us",
                &["b1", "b2", "g", "t3"],
                2,
            ),
            node("b1", Some("d"), "button", "", &[], 3),
            node("b2", Some("d"), "button", "Send", &["t1"], 4),
            node("t1", Some("b2"), "StaticText", "Send", &[], 5),
            node("g", Some("d"), "generic", "", &["t2"], 6),
            node(
                "t2",
                Some("g"),
                "StaticText",
                "North field, 120 acres",
                &[],
                7,
            ),
            node("b3", Some("r"), "button", "", &[], 8),
            node("c", Some("r"), "cell", "Soybeans", &[], 10),
        ]
    }

    #[test]
    fn a_control_with_no_name_knows_the_named_place_around_it() {
        let r = render(&form(), true);
        let by_label = |want: &str, n: usize| {
            let mut refs: Vec<&String> = r
                .refs
                .iter()
                .filter(|(_, t)| t.label == want)
                .map(|(k, _)| k)
                .collect();
            refs.sort();
            refs[n].clone()
        };
        // The unnamed button in the dialog; the one outside it has no place.
        assert_eq!(
            r.places.get(&by_label("button", 0)).map(String::as_str),
            Some("Contact us")
        );
        assert_eq!(r.places.get(&by_label("button", 1)), None);
        // A named control in the dialog knows it too.
        assert_eq!(
            r.places
                .get(&by_label("button \"Send\"", 0))
                .map(String::as_str),
            Some("Contact us")
        );
        assert_eq!(r.places.len(), 2);
    }

    #[test]
    fn words_that_are_no_control_are_found_under_a_point() {
        let w = worded(&form());
        // The holder of the text and the cell; never a control's own text,
        // never text Chrome hides from a person.
        assert_eq!(
            w,
            vec![
                (6, "text \"North field, 120 acres\"".to_string()),
                (10, "cell \"Soybeans\"".to_string()),
            ]
        );
        let q = |x0: f64, y0: f64, x1: f64, y1: f64| vec![x0, y0, x1, y0, x1, y1, x0, y1];
        let boxes = vec![
            (w[0].1.clone(), q(700.0, 300.0, 900.0, 360.0)),
            (w[1].1.clone(), q(760.0, 320.0, 800.0, 340.0)),
            (
                "text \"No size\"".to_string(),
                q(765.0, 329.0, 765.0, 329.0),
            ),
        ];
        // The smallest thing holding the point.
        assert_eq!(
            under_point(&boxes, 765.0, 329.0, |_| true).as_deref(),
            Some("cell \"Soybeans\"")
        );
        assert_eq!(
            under_point(&boxes, 710.0, 350.0, |_| true).as_deref(),
            Some("text \"North field, 120 acres\"")
        );
        assert_eq!(under_point(&boxes, 10.0, 10.0, |_| true), None);
        assert_eq!(
            under_point(&boxes, 765.0, 329.0, |l| l.starts_with("button")),
            None
        );
    }
}

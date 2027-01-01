use super::*;

/// One page as Chrome answers for it: its controls (id, role, name, box),
/// and the one with the keyboard.
pub(super) struct Fake {
    pub(super) controls: Vec<(i64, &'static str, &'static str, [f64; 4])>,
    pub(super) focus: Option<i64>,
}

impl PageCdp for Fake {
    fn cdp(&self, method: &str, params: Value) -> Result<Value, String> {
        match method {
            "Accessibility.getFullAXTree" => Ok(
                json!({ "nodes": self.controls.iter().map(|(id, role, name, _)| json!({
                "nodeId": id.to_string(), "ignored": false, "backendDOMNodeId": id,
                "role": { "value": role }, "name": { "value": name },
                "properties": [{ "name": "focused", "value": { "value": self.focus == Some(*id) } }],
            })).collect::<Vec<_>>() }),
            ),
            "DOM.getBoxModel" => {
                let (.., b) = self
                    .controls
                    .iter()
                    .find(|(id, ..)| params["backendNodeId"] == *id)
                    .ok_or("gone")?;
                let [x0, y0, x1, y1] = *b;
                Ok(json!({ "model": { "border": [x0, y0, x1, y0, x1, y1, x0, y1] } }))
            }
            _ => Ok(json!({})),
        }
    }
}

pub(super) const CLICK: &str = "mcp__user_chrome__click";
pub(super) const URL: &str = "https://news.example.com/list";
pub(super) const PLACE: Option<&str> = Some("news.example.com/list");

pub(super) fn page() -> Fake {
    Fake {
        controls: vec![
            (1, "button", "Save", [0.0, 0.0, 50.0, 20.0]),
            (2, "button", "Open", [0.0, 100.0, 50.0, 120.0]),
            (3, "searchbox", "Search", [0.0, 200.0, 50.0, 220.0]),
        ],
        focus: Some(3),
    }
}

pub(super) fn target(id: i64, label: &str) -> RefTarget {
    RefTarget {
        backend_node_id: id,
        label: label.into(),
    }
}

#[test]
fn a_step_says_what_it_acts_on() {
    let p = page();
    let click = by("click", &json!({ "x": 10, "y": 110 })).unwrap();
    assert_eq!(look(&p, &click), Some(target(2, "button \"Open\"")));
    let enter = by("press", &json!({ "key": "Return" })).unwrap();
    assert_eq!(look(&p, &enter), Some(target(3, "searchbox \"Search\"")));
    assert_eq!(
        by("click", &json!({ "ref": " ref_2 " })),
        Some(By::Ref("ref_2".into()))
    );
    // Steps that act on no control.
    for (name, args) in [
        ("read_page", json!({})),
        ("press", json!({ "key": "Tab" })),
        ("navigate", json!({ "url": "https://example.com" })),
        ("scroll", json!({ "ref": "ref_1" })),
    ] {
        assert_eq!(by(name, &args), None, "{name}");
    }
}

#[test]
fn an_unchanged_page_takes_the_step() {
    let p = page();
    for (by, node, found) in [
        (
            By::Ref("ref_9".into()),
            Some(1),
            target(1, "button \"Save\""),
        ),
        (By::Point(10.0, 110.0), None, target(2, "button \"Open\"")),
        (By::Focus, None, target(3, "searchbox \"Search\"")),
    ] {
        let on = describe(&by, PLACE, Some(&found), None);
        assert_eq!(still_there(&p, &by, URL, node, &on, None), Ok(()), "{by:?}");
        // A composer opening, or a draft saving, is the same page.
        let same = "https://www.news.example.com/list/?compose=true#draft-1";
        assert_eq!(
            still_there(&p, &by, same, node, &on, None),
            Ok(()),
            "{by:?}"
        );
    }
    // Nothing with a name there, then or now.
    let bare = By::Point(300.0, 300.0);
    let on = describe(&bare, PLACE, None, None);
    assert_eq!(still_there(&p, &bare, URL, None, &on, None), Ok(()));
}

#[test]
fn a_control_read_again_under_another_ref_is_the_same_ask() {
    use crate::agents::expiry::tool_key;
    let by = By::Ref("ref_4".into());
    let on = describe(&by, PLACE, Some(&target(1, "button \"Save\"")), None);
    let first = with(&json!({ "ref": "ref_4", "tab": 1 }), Some(on.clone()));
    let again = with(&json!({ "ref": "ref_7", "tab": 1 }), Some(on));
    assert_eq!(tool_key(CLICK, &first), tool_key(CLICK, &again));
}

#[test]
fn a_card_never_shows_what_the_app_read() {
    let on = describe(
        &By::Ref("ref_4".into()),
        PLACE,
        Some(&target(1, "button \"Save\"")),
        None,
    );
    let seen = with(&json!({ "ref": "ref_4", "text": "hello" }), Some(on));
    assert_eq!(
        crate::agents::browser_gate::shown_input(&seen),
        json!({ "text": "hello" })
    );
}

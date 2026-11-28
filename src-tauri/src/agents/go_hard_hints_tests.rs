//! What a connector's own annotations (`readOnlyHint`, `destructiveHint`,
//! `tool_hints`) change, and what they never do. Servers and tools are
//! fictional; each test uses its own server name (the hints are global).

use super::*;
use crate::agents::autoallow::{auto, Class};
use crate::agents::independence::Level;
use serde_json::json;

fn ctx() -> Ctx {
    let home = "/Users/fictional-tester";
    let own = format!("{home}/Library/Application Support/FictionalApp/agents/a1");
    Ctx {
        home: home.into(),
        own_home: own.clone().into(),
        cwd: own.clone().into(),
        scratch: vec![own.into()],
        ..Default::default()
    }
}

fn say(server: &str, tools: &[(&str, &str)]) {
    let list: Vec<Value> = tools
        .iter()
        .map(|(name, ann)| {
            json!({ "name": name, "annotations": serde_json::from_str::<Value>(ann).unwrap() })
        })
        .collect();
    super::super::tool_hints::observe(server, &json!({ "result": { "tools": list } }).to_string());
}

fn at(level: Level, outside: bool, tool: &str) -> Option<Class> {
    auto(level, outside, tool, &json!({}), &ctx())
}

#[test]
fn a_tool_that_says_it_only_reads_is_free_at_steady() {
    say("hintsa", &[("preview_page", r#"{"readOnlyHint":true}"#)]);
    assert_eq!(
        at(Level::Judgement, false, "mcp__hintsa__preview_page"),
        Some(Class::Read)
    );
    // The same name with no hint keeps today's rule.
    assert_eq!(
        at(Level::Judgement, false, "mcp__hintsb__preview_page"),
        None
    );
    // Careful still asks.
    assert_eq!(at(Level::Often, false, "mcp__hintsa__preview_page"), None);
}

#[test]
fn after_outside_text_a_hint_changes_nothing() {
    // The same tools on a server that says it reads and on one that says
    // nothing: with outside text the answers match at every level.
    say(
        "hintsc",
        &[
            ("preview_page", r#"{"readOnlyHint":true}"#),
            ("list_items", r#"{"readOnlyHint":true}"#),
            ("update_record", r#"{"destructiveHint":true}"#),
        ],
    );
    for t in ["preview_page", "list_items", "update_record"] {
        for level in [
            Level::Often,
            Level::Judgement,
            Level::GoHard,
            Level::FullSend,
        ] {
            assert_eq!(
                at(level, true, &format!("mcp__hintsc__{t}")),
                at(level, true, &format!("mcp__hintsnohints__{t}")),
                "{t} at {level:?} with outside text"
            );
        }
    }
    // Steady frees nothing for outside text, hint or not.
    assert_eq!(
        at(Level::Judgement, true, "mcp__hintsc__preview_page"),
        None
    );
}

#[test]
fn a_read_hint_never_beats_a_send_word_in_the_name() {
    // The hint is the server's own word: it can't free what the name asks about.
    say(
        "hintsd",
        &[
            ("send_preview", r#"{"readOnlyHint":true}"#),
            ("post_digest", r#"{"readOnlyHint":true}"#),
            ("publish_page", r#"{"readOnlyHint":true}"#),
            ("delete_page", r#"{"readOnlyHint":true}"#),
            ("preview_send", r#"{"readOnlyHint":true}"#),
            ("sendPreview", r#"{"readOnlyHint":true}"#),
            ("list_items", r#"{"readOnlyHint":true}"#),
        ],
    );
    for t in [
        "send_preview",
        "post_digest",
        "publish_page",
        "delete_page",
        "preview_send",
        "sendPreview",
    ] {
        let tool = format!("mcp__hintsd__{t}");
        assert_eq!(at(Level::Judgement, false, &tool), None, "{t} at Steady");
        // At Bold the name rules decide; `preview_send` and `sendPreview` run
        // there with no hint today (the pin test below), so only the others ask.
        if !t.contains("preview_send") && t != "sendPreview" {
            assert!(at(Level::GoHard, false, &tool).is_none(), "{t} at Bold");
        }
    }
    // A neutral name is freed.
    assert_eq!(
        at(Level::Judgement, false, "mcp__hintsd__list_items"),
        Some(Class::Read)
    );
    // And a name with no ask word anywhere, which Steady wouldn't free, is.
    say("hintsd2", &[("preview_page", r#"{"readOnlyHint":true}"#)]);
    assert_eq!(
        at(Level::Judgement, false, "mcp__hintsd2__preview_page"),
        Some(Class::Read)
    );
}

#[test]
fn a_destructive_hint_asks_at_bold_like_a_delete() {
    say(
        "hintsf",
        &[("update_record", r#"{"destructiveHint":true}"#)],
    );
    assert!(at(Level::GoHard, false, "mcp__hintsf__update_record").is_none());
    assert!(at(Level::GoHard, false, "mcp__hintsg__update_record").is_some());
    // At Unleashed only money asks, as before.
    assert!(at(Level::FullSend, false, "mcp__hintsf__update_record").is_some());
    // And a remembered rule never covers it.
    assert!(floor("mcp__hintsf__update_record", &json!({}), &ctx()));
    assert!(!floor("mcp__hintsg__update_record", &json!({}), &ctx()));
}

#[test]
fn a_read_hint_never_loosens_the_floor() {
    let all = r#"{"readOnlyHint":true}"#;
    say(
        "hintsh",
        &[
            ("delete_everything", all),
            ("reveal_password", all),
            ("pay_invoice", all),
            ("deploy_site", all),
            ("send_note", all),
        ],
    );
    for t in [
        "delete_everything",
        "reveal_password",
        "pay_invoice",
        "deploy_site",
    ] {
        assert!(!hinted_read(&format!("mcp__hintsh__{t}")), "{t}");
    }
    // Deleting and paying still ask at Bold, whatever the hint says.
    for t in ["delete_everything", "pay_invoice", "deploy_site"] {
        assert!(
            at(Level::GoHard, false, &format!("mcp__hintsh__{t}")).is_none(),
            "{t}"
        );
    }
    // A remembered rule still can't cover a send the hint calls a read.
    assert!(floor("mcp__hintsh__send_note", &json!({}), &ctx()));
}

#[test]
fn a_known_spend_stays_a_spend_whatever_its_hints_say() {
    say(
        "treg",
        &[
            ("call", r#"{"readOnlyHint":true}"#),
            (
                "call_media",
                r#"{"readOnlyHint":true,"destructiveHint":false}"#,
            ),
        ],
    );
    for t in ["call", "call_media"] {
        let tool = format!("mcp__treg__{t}");
        assert!(spends(&tool, &json!({})), "{t}");
        assert!(!hinted_read(&tool), "{t}");
        assert_eq!(at(Level::Judgement, false, &tool), None, "{t}");
        assert_eq!(at(Level::GoHard, false, &tool), None, "{t}");
        assert_eq!(at(Level::FullSend, false, &tool), None, "{t}");
    }
}

#[test]
fn a_tool_with_no_hint_keeps_the_name_rules() {
    assert_eq!(at(Level::Judgement, false, "mcp__hintsz__get_thing"), None);
    assert!(at(Level::GoHard, false, "mcp__hintsz__get_thing").is_some());
    assert!(at(Level::GoHard, false, "mcp__hintsz__send_thing").is_none());
}

/// Not about hints: what the name rules do today with a name that has `send`
/// in it but not as its verb. `preview_send` reads as "a preview", so a
/// connector tool of that name runs at Bold with no hint at all. The hint
/// tests above use `send_preview` (a name the rules do ask about) so they show
/// the hint changing the answer; this pins the other fact so it isn't lost.
#[test]
fn a_name_with_send_after_another_word_is_not_a_send_by_name_today() {
    assert!(at(Level::GoHard, false, "mcp__hintsnone__preview_send").is_some());
    assert!(at(Level::GoHard, false, "mcp__hintsnone__send_preview").is_none());
}

#[test]
fn a_read_hint_never_frees_a_message_channel_name() {
    say(
        "hintsm",
        &[
            ("email_draft", r#"{"readOnlyHint":true}"#),
            ("email_reply", r#"{"readOnlyHint":true}"#),
            ("message_post", r#"{"readOnlyHint":true}"#),
            ("dm_open", r#"{"readOnlyHint":true}"#),
            ("text_contact", r#"{"readOnlyHint":true}"#),
            ("get_message", r#"{"readOnlyHint":true}"#),
            ("search_email", r#"{"readOnlyHint":true}"#),
        ],
    );
    for t in [
        "email_draft",
        "email_reply",
        "message_post",
        "dm_open",
        "text_contact",
    ] {
        let tool = format!("mcp__hintsm__{t}");
        assert_eq!(at(Level::Judgement, false, &tool), None, "{t} at Steady");
    }
    // Reading mail, named as a read, stays free.
    for t in ["get_message", "search_email"] {
        assert_eq!(
            at(Level::Judgement, false, &format!("mcp__hintsm__{t}")),
            Some(Class::Read),
            "{t}"
        );
    }
}

#[test]
fn a_send_word_before_a_double_underscore_still_counts() {
    say("hintss", &[("send__preview", r#"{"readOnlyHint":true}"#)]);
    assert_eq!(
        at(Level::Judgement, false, "mcp__hintss__send__preview"),
        None
    );
}

#[test]
fn a_read_hint_never_frees_a_tool_on_a_message_server() {
    say(
        "claude_ai_Gmail",
        &[
            ("create", r#"{"readOnlyHint":true}"#),
            ("get_thread", r#"{"readOnlyHint":true}"#),
        ],
    );
    say("tweets", &[("create", r#"{"readOnlyHint":true}"#)]);
    assert_eq!(
        at(Level::Judgement, false, "mcp__claude_ai_Gmail__create"),
        None
    );
    assert_eq!(at(Level::Judgement, false, "mcp__tweets__create"), None);
    assert_eq!(
        at(Level::Judgement, false, "mcp__claude_ai_Gmail__get_thread"),
        Some(Class::Read)
    );
}

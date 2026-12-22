//! Approved plans in the browser (child of mcp.rs, `plan_covers`: all
//! `under_plan` decides): what still runs on the one OK.
use super::*;
use crate::agents::independence::{self, Level};
use crate::agents::plan_grant::{self, Kind, Plan, PlanAction};
use crate::agents::{browser_gate, exposure, hold, policy};
use std::collections::HashMap;

const CLICK: &str = "mcp__user_chrome__click";

struct Desk {
    agent: store::Agent,
    _root: tempfile::TempDir,
}

/// A Bold agent holding a one-action plan with its exact words, on a team
/// that OKs exact text. The caller holds `store::tests_lock`.
fn desk(kind: Kind, target: &str, summary: &str, words: &str) -> Desk {
    let root = tempfile::tempdir().unwrap();
    store::set_root_for_tests(Some(root.path().to_path_buf()));
    hold::set_for_tests(Some(false));
    independence::set_level(Level::GoHard, 1).unwrap();
    policy::modify(|s| {
        s.team.outward_text_needs_ok = true;
        Ok(())
    })
    .unwrap();
    let agent = store::create(store::NewAgent {
        name: "Ops".into(),
        role: "Posts for the team".into(),
        instructions: String::new(),
        shape: None,
        color: None,
        is_main: false,
    })
    .unwrap();
    plan_grant::grant(
        &agent.id,
        &Plan {
            actions: vec![PlanAction {
                kind,
                target: target.into(),
                summary: summary.into(),
                text: Some(words.into()),
            }],
            why: None,
        },
        store::now_ms(),
    );
    Desk { agent, _root: root }
}

impl Desk {
    /// The agent's one tab is at `url` now, as Chrome's server reports it.
    fn at(&self, url: &str) {
        self.tabs(&[(1, url)], 1);
    }
    /// All its tabs, and the one it just used.
    fn tabs(&self, tabs: &[(u64, &str)], active: u64) {
        let map: HashMap<u64, String> = tabs.iter().map(|(t, u)| (*t, u.to_string())).collect();
        let url = map[&active].clone();
        browser_gate::note_user_chrome_page(&self.agent.id, |p| {
            browser_gate::note_tabs(p, map, Some((active, url)));
        });
    }
    fn types(&self, text: &str) {
        browser_gate::note_typed_user_chrome(
            &self.agent.id,
            "type",
            &json!({ "ref": "ref_1", "text": text }),
        );
    }
    /// Whether a click on `label` (empty: a control nothing named) runs
    /// under the plan. Not running means the card.
    fn runs(&self, label: &str) -> bool {
        self.runs_with(label, json!({ "ref": "ref_9" }))
    }
    fn runs_with(&self, label: &str, input: Value) -> bool {
        browser_gate::note_user_chrome_page(&self.agent.id, |p| {
            p.refs.clear();
            if !label.is_empty() {
                p.refs.insert("ref_9".into(), label.into());
            }
        });
        plan_covers(&self.agent, CLICK, &input, false).is_some()
    }
    /// The same click with no plan in it: whether an Allow already given
    /// for this send lets the gate pass it without a card.
    fn passes_the_gate(&self, label: &str) -> bool {
        browser_gate::note_user_chrome_page(&self.agent.id, |p| {
            p.refs.clear();
            if !label.is_empty() {
                p.refs.insert("ref_9".into(), label.into());
            }
        });
        browser_gate::same_send_allowed(&self.agent, CLICK, &json!({ "ref": "ref_9" }))
    }
}

impl Drop for Desk {
    fn drop(&mut self) {
        browser_gate::forget(&browser_gate::user_chrome_key(&self.agent.id));
        hold::set_for_tests(None);
        store::set_root_for_tests(None);
    }
}

const COMMENT: &str = "Fixed in the last push, please take another look.";
const ISSUE: &str = "https://gitlab.com/acme/site/-/issues/12";

#[test]
fn a_scheduled_post_still_runs_to_the_end_on_one_ok() {
    let _serial = store::tests_lock();
    let words = "Most nights my agents keep going after I log off";
    let d = desk(
        Kind::Post,
        "linkedin.com",
        "Schedule the Max plans post",
        words,
    );
    d.at("https://www.linkedin.com/feed/?shareActive=true");
    d.types(words);
    exposure::mark_read(&d.agent.id, "read_page");
    assert!(d.runs("button \"Schedule post\""));
    // A button with no words has its own card.
    assert!(!d.runs("button"));
    d.types("11/19/2026");
    d.types("11:00 AM");
    // Its composer drops the flag and puts it back: the same page.
    d.at("https://www.linkedin.com/feed/");
    assert!(d.runs("button \"Schedule\""));
    d.at("https://www.linkedin.com/feed/?shareActive=true#draft");
    for control in ["button \"Schedule\"", "button \"Confirm\""] {
        assert!(d.runs(control), "{control:?}");
    }
    // Other words are another post.
    d.types("Something else entirely");
    assert!(!d.runs("button \"Schedule\""));
}

#[test]
fn before_outside_text_the_approved_words_cover_the_site_as_before() {
    let _serial = store::tests_lock();
    let d = desk(
        Kind::Comment,
        "gitlab.com/acme/site",
        "Answer the reviewer on issue 12",
        COMMENT,
    );
    d.at(ISSUE);
    d.types(COMMENT);
    for control in [
        "button \"Comment\"",
        "button \"Add comment\"",
        "button \"Confirm\"",
    ] {
        assert!(d.runs(control), "{control:?}");
    }
    // A turn answering outside text never runs under a plan.
    assert!(plan_covers(&d.agent, CLICK, &json!({ "ref": "ref_9" }), true).is_none());
}

#[test]
fn an_action_without_words_still_runs_by_its_name() {
    let _serial = store::tests_lock();
    let d = desk(Kind::Post, "x.com", "Post the site note", "unused");
    plan_grant::grant(
        &d.agent.id,
        &Plan {
            actions: vec![PlanAction {
                kind: Kind::Github,
                target: "acme/site".into(),
                summary: "Approve Sam's 3 token requests".into(),
                text: None,
            }],
            why: None,
        },
        store::now_ms(),
    );
    exposure::mark_read(&d.agent.id, "read_page");
    d.at("https://github.com/acme/site/pulls");
    assert!(d.runs("button \"Approve\""));
}

#[test]
fn a_schedule_still_runs_to_the_end_on_one_allow() {
    let _serial = store::tests_lock();
    let d = desk(Kind::Push, "acme/other", "Push the fix", "unused");
    d.at("https://www.linkedin.com/feed/?shareActive=true");
    d.types("Most nights my agents keep going after I log off");
    exposure::mark_read(&d.agent.id, "read_page");
    browser_gate::note_user_chrome_page(&d.agent.id, |p| {
        p.refs
            .insert("ref_9".into(), "button \"Schedule post\"".into());
    });
    browser_gate::note_allowed_send(&d.agent, CLICK, &json!({ "ref": "ref_9" }));
    d.types("11/19/2026");
    d.types("11:00 AM");
    d.at("https://www.linkedin.com/feed/");
    assert!(d.passes_the_gate("button \"Schedule\""));
    d.at("https://www.linkedin.com/feed/?shareActive=true");
    for control in ["button \"Schedule\"", "button \"Confirm\""] {
        assert!(d.passes_the_gate(control), "{control:?}");
    }
}

#[test]
fn a_normal_approved_post_still_runs_on_one_ok() {
    let _serial = store::tests_lock();
    let words = "Three agents shipped a site overnight";
    for exposed in [false, true] {
        let d = desk(Kind::Post, "linkedin.com", "Post the site note", words);
        d.at("https://www.linkedin.com/feed/");
        if exposed {
            exposure::mark_read(&d.agent.id, "read_page");
        }
        d.types(words);
        assert!(d.runs("button \"Post\""), "outside text read: {exposed}");
    }
}

#[test]
fn a_step_on_something_unread_never_waits_on_an_earlier_card() {
    let step = |node: Option<i64>| {
        let mut on = json!({ "page": "example.com/a", "label": node.map(|_| "button \"Save\""), "node": node });
        if node.is_none() {
            on["unknown"] = json!(true);
        }
        json!({ "x": 5, "y": 5, "frame": on })
    };
    assert!(may_join(Some((CLICK, &step(Some(7))))));
    assert!(!may_join(Some((CLICK, &step(None)))));
    assert!(may_join(Some(("Bash", &json!({ "command": "ls" })))));
    assert!(may_join(None));
}

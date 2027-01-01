//! The outward hold (child of mcp.rs, `hold`): started with it, an
//! Unleashed agent's pushes, `gh` writes, sends and production deploys ask
//! even past a remembered rule or a plan; local work still runs; without it
//! nothing changes.
use super::*;
use crate::agents::independence::{self, Level};
use crate::agents::permissions::{Rule, RuleKind, Scope};
use crate::agents::plan_grant::{self, Kind, Plan, PlanAction};
use crate::agents::{hold, policy};

/// An Unleashed agent with a project folder to work in, a card-chosen rule
/// for every call below, and a plan listing a push.
fn unleashed(root: &std::path::Path) -> store::Agent {
    independence::set_level(Level::FullSend, 1).unwrap();
    let agent = store::create(store::NewAgent {
        name: "Ops".into(),
        role: "Ships the site".into(),
        instructions: String::new(),
        shape: None,
        color: None,
        is_main: false,
    })
    .unwrap();
    let _ = root;
    let rule = |kind: RuleKind, value: &str| Rule {
        id: store::new_id(),
        scope: Scope {
            kind,
            value: value.into(),
            label: value.into(),
            said: None,
        },
        created_at: 0,
        extra: Default::default(),
    };
    store::update(&agent.id, |a| {
        a.permissions = vec![
            rule(RuleKind::CommandPrefix, "git push"),
            rule(RuleKind::CommandPrefix, "gh pr create"),
            rule(RuleKind::CommandPrefix, "vercel --prod"),
            rule(RuleKind::Tool, "mcp__claude_ai_Gmail__send_email"),
        ];
    })
    .unwrap();
    plan_grant::grant(
        &agent.id,
        &Plan {
            actions: vec![PlanAction {
                kind: Kind::Push,
                target: "origin".into(),
                summary: "Push the fix".into(),
                text: None,
            }],
            why: None,
        },
        store::now_ms(),
    );
    store::get(&agent.id).unwrap()
}

fn outward() -> Vec<(&'static str, Value)> {
    vec![
        ("Bash", json!({ "command": "git push origin main" })),
        (
            "Bash",
            json!({ "command": "gh pr create --title Fix --body Done" }),
        ),
        (
            "mcp__claude_ai_Gmail__send_email",
            json!({ "to": "sam@example.test", "subject": "Hi", "body": "Done" }),
        ),
        ("Bash", json!({ "command": "vercel --prod" })),
    ]
}

fn local() -> Vec<(&'static str, Value)> {
    vec![
        (
            "Bash",
            json!({ "command": "mkdir -p ~/FictionalProjects/new-site" }),
        ),
        (
            "Bash",
            json!({ "command": "git commit -m 'Fix the header'" }),
        ),
    ]
}

#[test]
fn with_the_hold_an_unleashed_agents_outward_actions_ask() {
    let _serial = store::tests_lock();
    let root = tempfile::tempdir().unwrap();
    store::set_root_for_tests(Some(root.path().to_path_buf()));
    let agent = unleashed(root.path());
    hold::set_for_tests(Some(true));
    // Capped at Bold this run; its own stored level is untouched.
    assert_eq!(policy::chosen_level(&agent), Level::GoHard);
    assert_eq!(policy::own_level(&agent), Level::FullSend);
    for (tool, input) in outward() {
        assert!(hold::holds(&agent, tool, &input), "{tool} {input}");
        assert_eq!(
            auto_allowed(&agent, tool, &input, false),
            None,
            "{tool} {input}"
        );
        assert!(!always_allowed(&agent, tool, &input), "{tool} {input}");
    }
    // Plans included.
    let push = json!({ "command": "git push origin main" });
    assert!(hold::holds(&agent, "Bash", &push));
    assert!(plan_blocked(&agent, "Bash", &push, false));
    // Local work still runs on its own.
    for (tool, input) in local() {
        assert!(!hold::holds(&agent, tool, &input), "{tool} {input}");
        assert!(
            auto_allowed(&agent, tool, &input, false).is_some(),
            "{tool} {input}"
        );
    }
    hold::set_for_tests(None);
    store::set_root_for_tests(None);
}

#[test]
fn without_the_hold_nothing_changes() {
    let _serial = store::tests_lock();
    let root = tempfile::tempdir().unwrap();
    store::set_root_for_tests(Some(root.path().to_path_buf()));
    let agent = unleashed(root.path());
    hold::set_for_tests(Some(false));
    assert_eq!(policy::chosen_level(&agent), Level::FullSend);
    for (tool, input) in outward() {
        assert!(!hold::holds(&agent, tool, &input), "{tool} {input}");
        // Unleashed runs everything but spending, and the rules cover them.
        assert_eq!(
            auto_allowed(&agent, tool, &input, false),
            Some(Level::FullSend),
            "{tool} {input}"
        );
        assert!(always_allowed(&agent, tool, &input), "{tool} {input}");
    }
    for (tool, input) in local() {
        assert!(auto_allowed(&agent, tool, &input, false).is_some());
    }
    hold::set_for_tests(None);
    store::set_root_for_tests(None);
}

#[test]
fn the_variable_is_named_from_the_brand() {
    assert_eq!(
        hold::var_name(),
        format!(
            "{}_HOLD_OUTWARD",
            crate::brand::SLUG.to_uppercase().replace('-', "_")
        )
    );
    assert!(hold::LINE.contains("until the app is restarted"));
}

/// A plan never covers a turn answering outside text, hold or not; without
/// the hold and outside text, nothing blocks it here (the plan decides).
#[test]
fn a_turn_answering_outside_text_is_never_under_a_plan() {
    let _serial = store::tests_lock();
    let root = tempfile::tempdir().unwrap();
    store::set_root_for_tests(Some(root.path().to_path_buf()));
    let agent = unleashed(root.path());
    hold::set_for_tests(Some(false));
    let push = json!({ "command": "git push origin main" });
    assert!(plan_blocked(&agent, "Bash", &push, true));
    assert!(!plan_blocked(&agent, "Bash", &push, false));
    hold::set_for_tests(None);
    store::set_root_for_tests(None);
}

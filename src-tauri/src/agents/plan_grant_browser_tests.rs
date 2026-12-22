//! A plan the user allowed covers the clicks that carry it out in their
//! Chrome, on the listed target and nowhere else (child of plan_grant.rs).
//! The owner's sequence, 17 Dec 2026: "Do these under your name?" with
//! three actions, allowed, then a card for the Approve click on
//! github.com/organizations/native-io-team/… seconds later.

use super::*;
use crate::agents::browser_gate::{self, Page};
use serde_json::json;

const NOW: i64 = 1_800_000_000_000;

fn owners_plan() -> Plan {
    let action = |kind, target: &str, summary: &str| PlanAction {
        kind,
        target: target.into(),
        summary: summary.into(),
        text: None,
    };
    Plan {
        actions: vec![
            action(
                Kind::Github,
                "native-io-team",
                "Approve Eldar's 3 token requests",
            ),
            action(
                Kind::Github,
                "native-io-team",
                "Make eldardiz an owner of native-io-team",
            ),
            action(
                Kind::Publish,
                "memberstack.sanity.io",
                "Publish 2 experts to Memberstack's Sanity",
            ),
        ],
        why: None,
    }
}

/// Page targeting alone, before any outside text is read.
fn click_on(holder: &str, place: &str) -> bool {
    click(holder, place, "button \"Approve\"", false)
}

/// A click on `control` at `place`; `exposed`: the turn read outside text.
fn click(holder: &str, place: &str, control: &str, exposed: bool) -> bool {
    let ctx = Ctx::default();
    let turn = Turn {
        holder,
        ctx: &ctx,
        level: Level::Judgement,
        exposed,
        browser: Some(("submitted", place.to_string())),
        now: NOW + 1_000,
        exact: true,
        typed: Vec::new(),
        here: false,
        words_held: false,
        control: control.to_string(),
    };
    cover(
        "mcp__user_chrome__click",
        &json!({ "ref": "ref_65" }),
        &turn,
    )
    .is_some()
}

#[test]
fn the_click_that_carries_out_an_allowed_plan_runs_without_a_card() {
    let id = "plan-browser-owner";
    grant(id, &owners_plan(), NOW);
    let requests =
        "github.com/organizations/native-io-team/settings/personal-access-token-requests";
    // Approve, then Confirm, for each of three requests: all of one action.
    for _ in 0..6 {
        assert!(click_on(id, requests));
    }
    assert!(click_on(id, "github.com/orgs/native-io-team/people"));
    assert!(click_on(id, "github.com/native-io-team/dash2/settings"));
    // Each action by a control that names it.
    let desk = "memberstack.sanity.io/desk/expert";
    assert!(click(id, desk, "button \"Publish\"", false));
    assert!(!click_on(id, desk));
    // Another organisation, another site, or a look-alike host: asks.
    assert!(!click_on(id, "github.com/other-org/settings"));
    assert!(!click_on(id, "github.com/organizations/other-org/settings"));
    assert!(!click_on(id, "github.com/native-io-team-evil/x"));
    assert!(!click_on(id, "gitlab.example/native-io-team"));
    assert!(!click_on(id, "sanity.io/manage"));
    assert!(!click_on(id, "evil-memberstack.sanity.io.example/desk"));
    // Nobody else holds it.
    assert!(!click_on("plan-browser-other", requests));
}

#[test]
fn a_page_belongs_to_a_target_by_host_and_path() {
    let yes = [
        ("native-io-team", "github.com/native-io-team"),
        (
            "native-io-team",
            "github.com/organizations/native-io-team/settings",
        ),
        (
            "native-io-team/dash2",
            "github.com/native-io-team/dash2/pulls",
        ),
        (
            "https://github.com/native-io-team/",
            "www.github.com/native-io-team/x",
        ),
        ("memberstack.com/experts", "memberstack.com/experts/fabugit"),
        ("acme.sanity.io", "acme.sanity.io"),
        ("sanity.io", "acme.sanity.io/desk"),
    ];
    for (target, page) in yes {
        assert!(plan_grant_page(target, page), "{target} on {page}");
    }
    let no = [
        ("native-io-team/dash2", "github.com/native-io-team/other"),
        ("native-io-team", "github.com/settings/profile"),
        ("memberstack.com/experts", "memberstack.com/pricing"),
        ("memberstack.com/experts", "api.sanity.io/v1/data"),
        ("Memberstack's experts page", "memberstack.com/experts"),
        ("", "github.com/native-io-team"),
    ];
    for (target, page) in no {
        assert!(!plan_grant_page(target, page), "{target} on {page}");
    }
}

fn plan_grant_page(target: &str, page: &str) -> bool {
    page_in_target(target, page)
}

/// The step itself, read from what the agent's Chrome page memory knows:
/// the Approve click is a plan step, with its page as host and path; paying
/// and deleting never are, whatever a plan lists.
#[test]
fn a_payment_or_a_delete_is_never_a_plan_step() {
    let agent: store::Agent = serde_json::from_value(json!({
        "id": "plan-browser-steps", "name": "Chief", "shape": 0, "color": "teal", "createdAt": 0
    }))
    .unwrap();
    let set = |url: &str, label: &str| {
        browser_gate::note_user_chrome_page(&agent.id, |p: &mut Page| {
            p.url = Some(url.to_string());
            p.refs.insert("ref_65".into(), label.to_string());
        });
    };
    let click = json!({ "ref": "ref_65" });
    set(
        "https://github.com/organizations/native-io-team/settings/personal-access-token-requests?x=1",
        "button \"Approve\"",
    );
    let step = browser_gate::plan_step(&agent, "mcp__user_chrome__click", &click);
    assert_eq!(
        step.map(|(_, place)| place).as_deref(),
        Some("github.com/organizations/native-io-team/settings/personal-access-token-requests")
    );
    set(
        "https://github.com/organizations/native-io-team/billing",
        "button \"Pay now\"",
    );
    assert_eq!(
        browser_gate::plan_step(&agent, "mcp__user_chrome__click", &click),
        None
    );
    set(
        "https://checkout.stripe.com/c/pay/cs_x",
        "button \"Subscribe\"",
    );
    assert_eq!(
        browser_gate::plan_step(&agent, "mcp__user_chrome__click", &click),
        None
    );
    set(
        "https://github.com/native-io-team/dash2/settings",
        "button \"Delete this repository\"",
    );
    assert_eq!(
        browser_gate::plan_step(&agent, "mcp__user_chrome__click", &click),
        None
    );
    // The card shows the control and the page, never a bare ref.
    set(
        "https://github.com/organizations/native-io-team/settings/personal-access-token-requests",
        "button \"Approve\"",
    );
    let page = browser_gate::page_of(&browser_gate::user_chrome_key(&agent.id));
    let detail = browser_gate::card_detail("mcp__user_chrome__click", &click, &page).unwrap();
    assert!(detail.contains("Approve"), "{detail}");
    assert!(
        detail.contains("github.com/organizations/native-io-team/settings"),
        "{detail}"
    );
    assert!(!detail.contains("ref_65"), "{detail}");
}

#[test]
fn a_control_names_an_action_only_with_every_word() {
    let action = |summary: &str| PlanAction {
        kind: Kind::Github,
        target: "native-io-team".into(),
        summary: summary.into(),
        text: None,
    };
    let approve = action("Approve Eldar's 3 token requests");
    let owner = action("Make eldardiz an owner of native-io-team");
    assert!(control_in_action("button \"Approve\"", &approve));
    assert!(control_in_action("Approving…", &approve));
    assert!(control_in_action("menuitem \"Make owner\"", &owner));
    assert!(!control_in_action("button \"Approve and merge\"", &approve));
    assert!(!control_in_action("button \"Approve\"", &owner));
    assert!(!control_in_action("button \"Deny and block\"", &approve));
    assert!(!control_in_action("", &approve));
    assert!(!control_in_action("link \"Next\"", &approve));
}

#[test]
fn settings_and_members_pages_on_a_code_host_are_sensitive() {
    for page in [
        "github.com/organizations/acme/settings/personal-access-token-requests",
        "github.com/orgs/acme/people",
        "github.com/acme/site/settings/collaborators",
        "gitlab.com/groups/acme/-/group_members",
        "gitlab.com/acme/site/-/project_members",
        "www.github.com/acme/site/settings",
    ] {
        assert!(sensitive_page(page), "{page}");
    }
    for page in [
        "github.com/acme/site/pulls/3",
        "github.com/acme",
        "acme.sanity.io/desk/settings",
        "memberstack.com/experts",
    ] {
        assert!(!sensitive_page(page), "{page}");
    }
}

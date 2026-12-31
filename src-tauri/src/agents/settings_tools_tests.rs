//! Settings from chat through the Chief's own tools: accounts, Slack, the
//! app's switches and disk space; and the usage settings' gate (spending
//! more is a card, holding back is a line). Fictional agents, accounts and
//! Slack conversations.

use super::*;
use crate::agents::crossover::Mode as Fallback;
use crate::agents::usage_tools::fallback_lowers;

fn agent(id: &str, name: &str, main: bool) -> store::Agent {
    let mut a: store::Agent = serde_json::from_value(json!({
        "id": id, "name": name, "shape": 0, "color": "red", "createdAt": 0
    }))
    .unwrap();
    a.is_main = main;
    a
}

#[test]
fn only_the_chief_is_served_them() {
    let chief = agent("m1", "Chief of Staff", true);
    let other = agent("f1", "Finance", false);
    let names = |a: &store::Agent| crate::agents::mcp::tool_names(a);
    for t in TOOLS {
        assert!(names(&chief).contains(&t.name.to_string()), "{}", t.name);
        assert!(!names(&other).contains(&t.name.to_string()), "{}", t.name);
    }
    // Every tool's schema is an object, and its words never name a secret value.
    for t in TOOLS {
        assert_eq!((t.schema)()["type"], "object");
        assert!(!t
            .description
            .to_lowercase()
            .contains("paste the token here"));
    }
}

/* ---------------------------------------------------------------- accounts */

#[test]
fn an_account_moves_where_the_user_says() {
    assert_eq!(move_to("first", 2, 3).unwrap(), 0);
    assert_eq!(move_to("last", 0, 3).unwrap(), 2);
    assert_eq!(move_to("up", 0, 3).unwrap(), 0);
    assert_eq!(move_to("down", 2, 3).unwrap(), 2);
    assert_eq!(move_to("2", 0, 3).unwrap(), 1);
    assert_eq!(move_to("9", 0, 3).unwrap(), 2);
    assert!(move_to("sideways", 0, 3).is_err());
    assert!(move_to("0", 0, 3).is_err());
    let ids: Vec<String> = ["a", "b", "c"].iter().map(|s| s.to_string()).collect();
    assert_eq!(moved_order(&ids, "c", 0), ["c", "a", "b"]);
    assert_eq!(moved_order(&ids, "a", 2), ["b", "c", "a"]);
}

#[test]
fn runs_on_is_one_of_its_engines_accounts_or_any() {
    let _serial = store::tests_lock();
    let root = tempfile::tempdir().unwrap();
    store::set_root_for_tests(Some(root.path().to_path_buf()));
    let work = wallet::add(Engine::Claude, "Work").unwrap();
    use crate::agents::mcp::runs_on_account;
    assert_eq!(
        runs_on_account(Engine::Claude, "Work").unwrap(),
        Some(work.id.clone())
    );
    assert_eq!(
        runs_on_account(Engine::Claude, "work").unwrap(),
        Some(work.id)
    );
    for any in ["any", "Any account", "default"] {
        assert_eq!(runs_on_account(Engine::Claude, any).unwrap(), None);
    }
    // Another engine's account, or none by that name: refused, never guessed.
    assert!(runs_on_account(Engine::Codex, "Work").is_err());
    assert!(runs_on_account(Engine::Claude, "Personal").is_err());
    store::set_root_for_tests(None);
}

/* ------------------------------------------------------------------ Slack */

#[test]
fn the_apps_switches_say_what_they_did() {
    assert_eq!(theme_line("dark"), "The app is dark now");
    assert_eq!(
        theme_line("system"),
        "The app follows the Mac's appearance now"
    );
    assert!(slow_line(false).contains("usual pace"));
    assert!(slow_line(true).contains("slow down"));
}

#[test]
fn freeing_space_says_how_much_and_who_was_skipped() {
    assert_eq!(freed_line(0, &[]), "Nothing to free in agents' folders");
    assert_eq!(
        freed_line(2_400_000_000, &[]),
        "Freed 2.4 GB in agents' folders"
    );
    assert_eq!(
        freed_line(30_000_000, &[]),
        "Freed 30 MB in agents' folders"
    );
    assert_eq!(
        freed_line(0, &["Research".into()]),
        "Nothing to free in agents' folders; skipped Research (working now)"
    );
}

/* ------------------------------------------------------------- usage gate */

#[test]
fn holding_back_usage_is_a_line_and_spending_more_is_a_card() {
    // Carrying on with the other engine spends more; waiting or asking doesn't.
    assert!(!fallback_lowers(Fallback::Ask, Fallback::Carry));
    assert!(fallback_lowers(Fallback::Carry, Fallback::Wait));
    assert!(fallback_lowers(Fallback::Carry, Fallback::Ask));
}

/// Keeping full pace on battery spends the battery: off from on is more
/// room (a card unless the user's own message asked); on, or off from off,
/// is not.
#[test]
fn slow_on_battery_off_is_more_room() {
    assert!(slow_widens(true, Some(false)));
    assert!(!slow_widens(true, Some(true)));
    assert!(!slow_widens(false, Some(false)));
    assert!(!slow_widens(true, None));
}

/// Settings' switches from chat: read in a fixed order, named as Settings
/// names them, and a card only for the ones that write outside this Mac
/// turned on (reports, words in a shared repository).
#[test]
fn settings_switches_from_chat() {
    let asked = switches_asked(&json!({
        "analytics": false, "compact_toolbar": true, "theme": "dark", "terminal_gpu": "yes"
    }));
    assert_eq!(asked, vec![("compact_toolbar", true), ("analytics", false)]);
    assert_eq!(switch_line("compact_toolbar", true), "Compact toolbar on");
    assert_eq!(
        switch_line("analytics", false),
        "Usage analytics & error reports off"
    );
    assert!(!switches_widen(&asked));
    assert!(switches_widen(&[("analytics", true)]));
    assert!(switches_widen(&[("commit_message", true)]));
    assert!(switches_widen(&[("credit_in_commits", true)]));
    assert!(!switches_widen(&[("commit_message", false)]));
    assert!(!switches_widen(&[
        ("project_thumbnails", true),
        ("menu_bar_icon", true)
    ]));
    // Every switch the schema offers is one the tool can set.
    let schema = (find("change_app_setting").unwrap().schema)();
    for (key, _, _) in SWITCHES {
        assert!(
            schema["properties"].get(*key).is_some(),
            "{key} not in the schema"
        );
    }
}

/// The line for new agents' engine and model names the model, or says it's
/// the engine's own.
#[test]
fn new_agents_line_names_the_model() {
    let view = |model: Option<&str>| crate::agents::defaults::View {
        engine: Some(Engine::Codex),
        models: Default::default(),
        starts_on: Engine::Codex,
        model: model.map(str::to_string),
        fallback: None,
        missing_opencode: None,
    };
    assert_eq!(
        new_agents_line(&view(Some("gpt-5.5"))),
        "New agents start on Codex with gpt-5.5"
    );
    assert_eq!(
        new_agents_line(&view(None)),
        "New agents start on Codex with its default model"
    );
    // Never "its default" in place of an OpenCode model that's gone.
    let gone = crate::agents::defaults::View {
        starts_on: Engine::OpenCode,
        missing_opencode: Some("ollama/private".into()),
        ..view(None)
    };
    let line = new_agents_line(&gone);
    assert!(
        line.contains("ollama/private") && !line.contains("default"),
        "{line}"
    );
}

/// The account card says what changes, in the user's names.
#[test]
fn the_account_card_says_what_changes() {
    let detail = account_card_detail(&serde_json::json!({
        "action": "move", "account": "Personal", "to": "first"
    }));
    assert_eq!(
        detail,
        "Move “Personal” to first in the order turns try accounts"
    );
    let detail = account_card_detail(&serde_json::json!({
        "action": "add", "engine": "codex", "name": "Side project"
    }));
    assert!(detail.contains("“Side project”"), "{detail}");
}

#[test]
fn settings_pages_are_named_and_offered() {
    for page in SETTINGS_PAGES {
        assert!(settings_page_title(page).is_some(), "{page} has a title");
    }
    assert_eq!(settings_page_title("phone"), Some("Phone"));
    assert_eq!(settings_page_title("nowhere"), None);
    let def = find("open_settings").expect("the Chief can open a page");
    let schema = (def.schema)();
    assert_eq!(
        schema["properties"]["page"]["enum"]
            .as_array()
            .unwrap()
            .len(),
        SETTINGS_PAGES.len()
    );
}

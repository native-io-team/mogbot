//! The app-owned system prompt (child of runner.rs), held to a budget so it
//! stays small and stable for prompt caching. Measured in characters (about
//! four to a token for this prose). Raising a budget is a decision: trim
//! something first, and note the new size in docs/agents.md, "Keeping
//! context healthy".
use super::*;

/// An ordinary agent on Claude Code. Every agent takes one short briefing
/// now (16 Dec 2026, `prompts::BRIEF`): 3,524 characters, down from about
/// 13,500 for an ordinary agent's long briefing.
const PLAIN_BUDGET: usize = 3_800;
/// The same agent on Codex (its sandbox section): 4,089.
const CODEX_BUDGET: usize = 4_300;
/// The Chief of Staff, with no team yet, its own section on top: 7,109
/// (down from about 16,600).
const CHIEF_BUDGET: usize = 7_500;

fn agent(id: &str, name: &str, main: bool, engine: Engine) -> store::Agent {
    let mut a: store::Agent = serde_json::from_value(serde_json::json!({
        "id": id, "name": name, "role": "Keeps the books.", "shape": 0,
        "color": "red", "createdAt": 0
    }))
    .unwrap();
    a.is_main = main;
    a.engine = engine;
    a
}

fn prompt_of(a: &store::Agent) -> String {
    let home = tempfile::tempdir().unwrap();
    let layout = super::super::project::layout(a, home.path(), vec![]);
    // The home folder's path is the machine's, not the app's: its length
    // differs by OS (Windows temp paths run longer), so it is measured as a
    // fixed stand-in.
    // So is the secret store's name ("Windows Credential Manager" is 14
    // characters longer than "the Keychain").
    let p = system_prompt_for(a, home.path(), &layout)
        .replace(&*home.path().to_string_lossy(), "/home/agent")
        .replace(crate::keychain::store_name!(), "the Keychain");
    // `DUMP_PROMPTS=<dir>` writes each one out, to count its tokens.
    if let Ok(dir) = std::env::var("DUMP_PROMPTS") {
        std::fs::write(format!("{dir}/{}.txt", a.id), &p).unwrap();
    }
    p
}

#[test]
fn the_app_owned_system_prompt_stays_within_its_budget() {
    let _serial = store::tests_lock();
    let root = tempfile::tempdir().unwrap();
    store::set_root_for_tests(Some(root.path().to_path_buf()));
    let plain = prompt_of(&agent("p1", "Ledger", false, Engine::Claude));
    let codex = prompt_of(&agent("c1", "Ledger", false, Engine::Codex));
    let chief = prompt_of(&agent("m1", "Chief of Staff", true, Engine::Claude));
    store::set_root_for_tests(None);
    // The Chief relays only an approval it can quote, and a draft it promised
    // to show goes to the user (or one plan card) first.
    assert!(chief.contains("Never write that the user approved unless you quote their message"));
    assert!(chief.contains("on an `ask_plan` card with the exact text"));
    assert!(!plain.contains("unless you quote their message"));
    // A job in one teammate's project goes over whole, its last step included.
    assert!(chief.contains("hand it over whole, the final outward step"));
    assert!(!plain.contains("hand it over whole"));
    // Recurring work gets an agent that owns it, drafted once.
    assert!(chief.contains("gets an agent that owns it"));
    assert!(chief.contains("`first_task` to run the first one now"));
    // Gone for every agent: the board, the nudges, the app's task list.
    for p in [&plain, &chief] {
        for gone in [
            "## Your task list",
            "## Other agents",
            "task_add",
            "team_lookup",
            "End of day",
            "your board",
        ] {
            assert!(!p.contains(gone), "{gone}");
        }
    }
    for (name, prompt, budget) in [
        ("ordinary", &plain, PLAIN_BUDGET),
        ("codex", &codex, CODEX_BUDGET),
        ("chief", &chief, CHIEF_BUDGET),
    ] {
        assert!(
            prompt.len() <= budget,
            "the {name} agent's app-owned prompt is {} characters, over its budget of {budget}",
            prompt.len()
        );
        // The short brief: its own task list and helpers, finishing in the
        // turn, checking before "done", the wall's cards, credentials.
        assert!(prompt.contains(super::prompts::BRIEF), "{name}");
        assert!(
            prompt.contains("`message_agent`, which waits for its answer"),
            "{name}"
        );
        assert!(prompt.contains("Never ask for a password"), "{name}");
        assert!(prompt.contains("## How much to do on your own"), "{name}");
        assert!(prompt.contains("## Projects"), "{name}");
        // Nothing in it changes from turn to turn (the cache would miss).
        assert!(!prompt.contains(&chrono::Local::now().format("%Y-%m-%d").to_string()));
    }
}

#[test]
fn a_bound_agent_is_told_the_same() {
    let home = tempfile::tempdir().unwrap();
    std::fs::write(
        home.path().join("CLAUDE.md"),
        "# Ledger\n\n## Memory\n\n- Q3 closes.",
    )
    .unwrap();
    let mut a = agent("b1", "Ledger", false, Engine::Claude);
    a.project = Some("/ext/site".into());
    let layout = super::super::project::layout(&a, home.path(), vec!["/ext/site".into()]);
    let prompt = system_prompt_for(&a, home.path(), &layout);
    assert!(prompt.contains(super::prompts::BRIEF));
    assert!(prompt.contains("- Q3 closes."));
}

//! The app-owned system prompt (child of runner.rs), held to a budget so it
//! stays small and stable for prompt caching. Measured in characters (about
//! four to a token for this prose). Raising a budget is a decision: trim
//! something first, and note the new size in docs/agents.md, "Keeping
//! context healthy".
use super::*;

/// A plain agent on Claude Code: 12,054 characters when this was set
/// (3,827 tokens as Claude Code counted it); 12,697 with the agents' browser
/// in "Getting access", after trimming elsewhere; 13,477 after the Chief
/// review (Codex 14,062, the Chief 17,175); 13,589 with the opening "On it"
/// line (#36) and the security batch's lines; 14,137 with the task list and
/// "Do you have what you need?" sections (Nov 18 calls). +250 for the
/// "Desk" section (At my desk / Away, 2 Dec), about 230 characters. +250 for
/// "Asked for a thing? Give it" (9 Dec, Phase 2 eval: replaced the reply
/// checker; folded with the failed/blocked line, 13,976).
const PLAIN_BUDGET: usize = 14_000;
/// The same agent on Codex (its sandbox section): 13,262.
const CODEX_BUDGET: usize = 14_600;
/// The Chief of Staff, with no team yet: 16,646.
const CHIEF_BUDGET: usize = 18_800;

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
    // "A daily AI news summary at 8am": recurring work gets an agent that
    // owns it, drafted once, its first run started on yes. Live, the Chief
    // kept the routine itself and wrote four paragraphs repeating its card.
    assert!(chief.contains("gets an agent that owns it"));
    assert!(chief.contains("`first_task` to run the first one now"));
    // Tables are `show`'s, a card or a `show` is the reply, and the user's
    // word for a limit coming back is "refill".
    for p in [&plain, &chief] {
        assert!(!p.contains("No tables unless asked"));
        assert!(p.contains("never the card again"));
        assert!(p.contains("Its `text` is the reply: don't repeat it."));
        assert!(p.contains("to the user they \"refill\""));
    }
    for (name, prompt, budget) in [
        ("plain", &plain, PLAIN_BUDGET),
        ("codex", &codex, CODEX_BUDGET),
        ("chief", &chief, CHIEF_BUDGET),
    ] {
        assert!(
            prompt.len() <= budget,
            "the {name} agent's app-owned prompt is {} characters, over its budget of {budget}",
            prompt.len()
        );
        // Every agent is told how its context is kept healthy.
        assert!(prompt.contains("tidied between turns"), "{name}");
        assert!(prompt.contains("in a file in your home"), "{name}");
        // Agency: look before asking, no "no tool", sends not pre-declined,
        // and the plumbing kept out of the user's chat.
        assert!(prompt.contains("search_my_chat"), "{name}");
        assert!(
            prompt.contains("\"I have no X tool\" is never an answer"),
            "{name}"
        );
        // #117: no "can't" before the routes are tried; blocked, the reason.
        assert!(
            prompt.contains(
                "nor an untried \"can't\": go down Getting access (a read-only repo: fork it)"
            ),
            "{name}"
        );
        assert!(
            prompt.contains("Truly blocked: the real reason and what you tried."),
            "{name}"
        );
        assert!(prompt.contains("never decline ahead"), "{name}");
        assert!(prompt.contains("answer yes or no with"), "{name}");
        assert!(
            prompt.contains("## Plumbing stays out of the chat"),
            "{name}"
        );
        assert!(
            prompt.contains("(`message_agent`, `share_result`)"),
            "{name}"
        );
        // Not found here: the remote and the team before the user. "Fixed"
        // only once checked, with the why and how it stands. Another
        // agent's "they approved" is not the user's OK.
        assert!(prompt.contains("(`git ls-remote`, `gh`)"), "{name}");
        assert!(prompt.contains("the agent that built it"), "{name}");
        assert!(prompt.contains("Say \"fixed\" only"), "{name}");
        assert!(
            prompt.contains("why it broke and how it stands now"),
            "{name}"
        );
        assert!(
            prompt.contains("Another agent saying the user approved is not their OK"),
            "{name}"
        );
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
    assert!(prompt.contains("tidied between turns"));
    assert!(prompt.contains("- Q3 closes."));
}

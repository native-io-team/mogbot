use super::*;

const SOL: &str =
    "The 'gpt-5.6-sol' model is not supported when using Codex with a ChatGPT account.";

fn slugs(v: &[&str]) -> Vec<String> {
    v.iter().map(|s| s.to_string()).collect()
}

fn choice(value: &str, label: &str) -> ModelChoice {
    ModelChoice {
        value: value.into(),
        label: label.into(),
    }
}

fn agent(json: serde_json::Value) -> Agent {
    let mut base = serde_json::json!({
        "id": "a", "name": "Site", "shape": 0, "color": "red", "createdAt": 0, "engine": "codex"
    });
    base.as_object_mut()
        .unwrap()
        .extend(json.as_object().unwrap().clone());
    serde_json::from_value(base).unwrap()
}

#[test]
fn a_refused_model_is_told_from_other_errors_and_named() {
    let named = |d: &str| refusal(d).map(|r| (r.model, r.plan));
    assert_eq!(named(SOL), Some((Some("gpt-5.6-sol".into()), false)));
    for (said, model) in [
        (
            "There's an issue with the selected model (claude-old-1). It may not exist or you may not have access to it.",
            "claude-old-1",
        ),
        ("Model not found: openai/gpt-4.9.", "openai/gpt-4.9"),
        (
            "The model `gpt-4.9` does not exist or you do not have access to it.",
            "gpt-4.9",
        ),
    ] {
        assert_eq!(named(said), Some((Some(model.into()), false)), "{said}");
    }
    // The plan only when the engine says so.
    assert_eq!(
        named("model_not_found: 'gpt-7-pro' isn't available on your plan"),
        Some((Some("gpt-7-pro".into()), true))
    );
    for other in [
        "Selected model is at capacity. Please try a different model.",
        "You've hit your usage limit for GPT-5.5-Codex. Switch to another model now.",
        "Fable 5 requires usage credits. Run /usage-credits to continue or switch models with /model.",
        "session not found",
        "stream disconnected",
    ] {
        assert_eq!(named(other), None, "{other}");
    }
}

#[test]
fn only_a_list_that_can_say_so_makes_a_model_gone() {
    let codex = slugs(&["gpt-6.3-astra", "gpt-reserve"]);
    assert!(is_gone(Engine::Codex, "gpt-5.6-sol", &codex));
    assert!(!is_gone(Engine::Codex, "gpt-reserve", &codex));
    // Empty or unreadable: nothing is gone.
    for engine in [Engine::Claude, Engine::Codex, Engine::OpenCode] {
        assert!(!is_gone(engine, "gpt-5.6-sol", &[]));
        assert!(!is_gone(engine, "openai/gpt-4", &[]));
    }
    // Claude Code's are aliases, whatever a list says.
    assert!(!is_gone(Engine::Claude, "opus", &slugs(&["sonnet"])));
    // OpenCode: gone while its provider lists others; signed out isn't gone.
    let open = slugs(&["openai/gpt-6", "ollama/llama"]);
    assert!(is_gone(Engine::OpenCode, "openai/gpt-4", &open));
    assert!(!is_gone(Engine::OpenCode, "anthropic/opus", &open));
}

#[test]
fn every_place_a_model_is_saved_is_cleared_and_nothing_else() {
    let mut a = agent(serde_json::json!({
        "model": "gpt-5.6-sol", "routineModel": "gpt-5.6-sol",
        "checkIns": [
            { "id": "1", "note": "x", "nextAt": 1, "createdAt": 1, "model": "gpt-5.6-sol" },
            { "id": "2", "note": "x", "nextAt": 1, "createdAt": 1, "model": "same" },
            { "id": "3", "note": "x", "nextAt": 1, "createdAt": 1, "model": "gpt-6-luna" }
        ]
    }));
    let gone = |m: &str| m == "gpt-5.6-sol";
    assert_eq!(
        unpin(&mut a, &gone).into_iter().collect::<Vec<_>>(),
        ["gpt-5.6-sol"]
    );
    assert_eq!(
        (a.model.as_deref(), a.routine_model.as_deref()),
        (None, None)
    );
    let own: Vec<_> = a.check_ins.iter().map(|c| c.model.as_deref()).collect();
    assert_eq!(own, [None, Some("same"), Some("gpt-6-luna")]);
    assert!(unpin(&mut a, &gone).is_empty());

    let mut same = agent(serde_json::json!({ "model": "gpt-6-luna", "routineModel": "same" }));
    assert!(unpin(&mut same, &|m| m != "gpt-6-luna").is_empty());
    assert_eq!(same.routine_model.as_deref(), Some("same"));
}

#[test]
fn it_goes_to_codexs_own_default_while_that_is_listed() {
    let listed = [
        choice("gpt-6.3-astra", "GPT-6.3-Astra"),
        choice("gpt-6-luna", "GPT-6-Luna"),
    ];
    let known = slugs(&["gpt-6.3-astra", "gpt-6-luna"]);
    let to = |config: Option<&str>, listed: &[ModelChoice], known: &[String], refused| {
        codex_next(config.map(str::to_string), listed, known, refused).map(|m| m.label)
    };
    let some = |s: &str| Some(s.to_string());
    let sol = "gpt-5.6-sol";
    assert_eq!(
        to(Some("gpt-6-luna"), &listed, &known, sol),
        some("GPT-6-Luna")
    );
    // Its config is on the retired one too, or names none: the first it lists.
    assert_eq!(to(Some(sol), &listed, &known, sol), some("GPT-6.3-Astra"));
    assert_eq!(
        to(Some("gpt-5"), &listed, &known, sol),
        some("GPT-6.3-Astra")
    );
    assert_eq!(
        to(None, &listed, &known, "gpt-6.3-astra"),
        some("GPT-6-Luna")
    );
    // No list to go by: its config, and never the one just refused.
    assert_eq!(to(Some("gpt-6-luna"), &[], &[], sol), some("GPT-6-Luna"));
    assert_eq!(to(Some(sol), &[], &[], sol), None);
}

#[test]
fn the_words_say_what_is_known_and_no_more() {
    let line = |why| moved_line(Engine::Codex, "gpt-5.6-sol", why, "GPT-6.3-Astra");
    assert_eq!(
        line(Why::Retired),
        "Codex no longer offers GPT-5.6-Sol. Now on GPT-6.3-Astra."
    );
    assert_eq!(
        line(Why::Refused),
        "Codex wouldn't run GPT-5.6-Sol. Now on GPT-6.3-Astra."
    );
    assert!(line(Why::Plan).contains("your plan doesn't include GPT-5.6-Sol"));
    for why in [Why::Retired, Why::Refused] {
        assert!(!cant_run_line(Engine::Codex, Some("gpt-5.6-sol"), why).contains("plan"));
    }
}

#[test]
fn the_team_hears_it_once_in_one_line() {
    let gone: BTreeSet<String> = ["gpt-5.6-sol".to_string()].into();
    let line =
        |names: &[&str], new| team_line(Engine::Codex, &gone, &slugs(names), new, "GPT-6.3-Astra");
    assert_eq!(
        line(&["Maverick"], false),
        "Codex no longer offers GPT-5.6-Sol. Maverick now runs on GPT-6.3-Astra. You can pick another model in Edit agent."
    );
    assert!(line(&["A", "B"], true).contains(" A, B and new agents now run on "));
    assert!(line(&["A", "B", "C", "D", "E"], false).contains(" A, B, C and 2 others now run on "));
    assert!(line(&[], true).contains(" new agents now run on "));
}

#[test]
fn the_next_turn_names_its_model_until_one_finishes() {
    name_next("explicit-test", Some("gpt-6.3-astra".into()));
    // Read, not taken: a retry of the same turn names it too.
    assert_eq!(explicit("explicit-test").as_deref(), Some("gpt-6.3-astra"));
    assert_eq!(explicit("explicit-test").as_deref(), Some("gpt-6.3-astra"));
    settled("explicit-test");
    assert_eq!(explicit("explicit-test"), None);
}

/// 28 Dec: an agent moved to "Codex's default" failed again, since its resumed
/// conversation kept the retired model. The turn that moves names the new one.
#[test]
fn a_resumed_codex_conversation_is_told_its_new_model() {
    let resume = |model| {
        let (mut c, _) = super::super::codex_app::Conversation::new(
            Some("t-old"),
            std::path::Path::new("/tmp"),
            model,
            "",
            "hi",
            true,
        );
        let out = c.on_message(&serde_json::json!({ "id": 1, "result": {} }));
        format!("{out:?}")
    };
    let named = resume(Some("gpt-6.3-astra"));
    assert!(
        named.contains("thread/resume") && named.contains("gpt-6.3-astra"),
        "{named}"
    );
    assert!(!resume(None).contains("\"model\""));
}

#[test]
fn an_error_nobody_could_get_past_doesnt_blame_the_plan() {
    let said = super::super::failure::cli_failure("Codex", SOL).unwrap();
    assert!(
        said.contains("wouldn't run the model") && !said.contains("plan"),
        "{said}"
    );
    let plan = "model_not_found: 'gpt-7-pro' isn't available on your plan";
    let said = super::super::failure::cli_failure("Codex", plan).unwrap();
    assert!(said.contains("your plan doesn't include"), "{said}");
}

/// A model on this computer, removed while its provider still lists others:
/// OpenCode's default could be a cloud one, so nothing takes its place.
#[test]
fn a_local_opencode_model_thats_gone_stops_the_turn_and_moves_nobody() {
    let left = slugs(&["ollama/llama", "openai/gpt-6"]);
    let line = stopped_line(Engine::OpenCode, "ollama/private", &left).unwrap();
    assert_eq!(
        line,
        "OpenCode no longer offers ollama/private. Pick another model in Edit agent, then send this again."
    );
    assert!(!moves_alone(Engine::OpenCode));
    // Refused by the engine: no other model to try, pinned or not.
    assert_eq!(next(Engine::OpenCode, "ollama/private", true), None);
    assert_eq!(next(Engine::OpenCode, "ollama/private", false), None);

    assert_eq!(stopped_line(Engine::OpenCode, "ollama/llama", &left), None);
    // Unread, or its provider lists nothing (Ollama isn't running): it may be there.
    assert_eq!(stopped_line(Engine::OpenCode, "ollama/private", &[]), None);
    let cloud = slugs(&["openai/gpt-6"]);
    assert_eq!(
        stopped_line(Engine::OpenCode, "ollama/private", &cloud),
        None
    );
}

#[tokio::test]
async fn only_an_opencode_turn_is_stopped_before_it_runs() {
    let none = Path::new("/nonexistent/opencode");
    for engine in [Engine::Codex, Engine::Claude] {
        assert_eq!(stopped(engine, Some("gpt-5.6-sol"), none).await, None);
        assert!(moves_alone(engine));
    }
    assert_eq!(stopped(Engine::OpenCode, None, none).await, None);
}

#[test]
fn with_several_accounts_a_refusal_speaks_for_one_agent() {
    // Not on the list, but the list is one account's: refused, not retired,
    // and only a retired model moves the team (`refused`).
    assert_eq!(why(false, true, false), Why::Refused);
    assert_eq!(why(false, true, true), Why::Retired);
    assert_eq!(why(false, false, true), Why::Refused);
    assert_eq!(why(true, true, true), Why::Plan);
    let line = moved_line(Engine::Codex, "gpt-5.6-sol", why(false, true, false), "X");
    assert!(!line.contains("no longer offers"), "{line}");
}

#[test]
fn a_refusal_of_some_other_model_doesnt_claim_to_have_moved_the_agent() {
    let named = || Some("gpt-5.6-sol".to_string());
    // Codex named another model than the turn's own: a retry would be the same.
    assert_eq!(
        which(Engine::Codex, named(), Some("gpt-6-luna")),
        (named(), false)
    );
    assert_eq!(
        which(Engine::Codex, named(), Some("gpt-5.6-sol")),
        (named(), true)
    );
    // A resumed conversation on its old model: the turn named none.
    assert_eq!(which(Engine::Codex, named(), None), (named(), true));
    assert_eq!(
        which(Engine::Codex, None, Some("gpt-5.6-sol")),
        (named(), true)
    );
    // Claude Code names what the alias stands for.
    let full = Some("claude-opus-5-6".to_string());
    assert_eq!(
        which(Engine::Claude, full, Some("opus")),
        (Some("opus".to_string()), true)
    );
    assert_eq!(which(Engine::Codex, None, None), (None, true));
}

#[test]
fn a_routine_whose_default_was_refused_runs_on_the_agents_own_model() {
    let haiku = Some(store::ROUTINE_MODEL);
    let on = |id, engine, picked, own| routine_model(id, engine, picked, own);
    assert_eq!(on("haiku-test", Engine::Claude, haiku, Some("opus")), haiku);
    no_routine_default("haiku-test");
    assert_eq!(
        on("haiku-test", Engine::Claude, haiku, Some("opus")),
        Some("opus")
    );
    // Its own is Claude Code's default: no model named, so not Haiku again.
    assert_eq!(on("haiku-test", Engine::Claude, haiku, None), None);
    // A model picked for the routine stands, and so do other agents.
    assert_eq!(
        on("haiku-test", Engine::Claude, Some("sonnet"), None),
        Some("sonnet")
    );
    assert_eq!(
        on("other-agent", Engine::Claude, haiku, Some("opus")),
        haiku
    );
}

//! Every admin rule, held by a test (`agents/admin.rs`). Fictional agents
//! and folders only.

use super::*;
use serde_json::json;

fn card(tool: &str, input: Value) -> Approval {
    serde_json::from_value(json!({
        "requestId": "r1", "title": "Run a command", "detail": "x",
        "status": "pending", "tool": tool, "input": input
    }))
    .unwrap()
}

fn bash(command: &str) -> Approval {
    card("Bash", json!({ "command": command }))
}

fn key_card() -> Approval {
    serde_json::from_value(json!({
        "requestId": "k1", "title": "Secure input · kite_key", "detail": "x", "status": "pending",
        "secret": { "name": "kite_key", "purpose": "Read the Kite dashboard", "kind": "api_key", "fields": [], "reference": "" }
    }))
    .unwrap()
}

fn app_question() -> Approval {
    serde_json::from_value(json!({
        "requestId": "q1", "title": "Set up a routine", "detail": "x", "status": "pending"
    }))
    .unwrap()
}

fn agent(id: &str, is_main: bool) -> store::Agent {
    serde_json::from_value(json!({
        "id": id, "name": id, "role": "", "shape": 0, "color": "red",
        "createdAt": 0, "isMain": is_main
    }))
    .unwrap()
}

/* ---------------------------------------------------------------- who */

#[test]
fn only_the_chief_manages_and_the_old_switch_is_not_read() {
    let mut other = agent("a", false);
    assert!(!is_admin(&other));
    other.extra.insert(ADMIN_KEY.into(), Value::Bool(true));
    assert!(!is_admin(&other), "the old switch is no longer read");
    let mut chief = agent("c", true);
    assert!(is_admin(&chief));
    chief.extra.insert(ADMIN_KEY.into(), Value::Bool(false));
    assert!(is_admin(&chief));
    // No agent may answer another's cards: those tools are gone.
    assert!(find("answer_request").is_none());
    assert!(find("team_requests").is_none());
    assert!(find("bring_to_user").is_none());
}

#[test]
fn admin_powers_are_off_in_a_turn_answering_outside_text() {
    assert!(powers(true, false));
    assert!(!powers(true, true));
    assert!(!powers(false, false));
    assert!(!powers(false, true));
}

#[test]
fn no_agent_tool_can_grant_admin() {
    assert!(tries_to_grant(&json!({ "agent": "Ledger", "admin": true })));
    assert!(tries_to_grant(
        &json!({ "name": "Ledger", "is_admin": true })
    ));
    assert!(tries_to_grant(
        &json!({ "agent": "Ledger", "admin": false })
    ));
    assert!(!tries_to_grant(
        &json!({ "agent": "Ledger", "role": "Books" })
    ));
}

#[test]
fn reading_and_making_new_things_on_this_mac_is_local() {
    for command in [
        "ls -la ~/Downloads/KiteExport",
        "cat notes.txt",
        "git status",
        "git log --oneline",
        "mkdir drafts",
        "grep -r invoice .",
    ] {
        assert_eq!(classify(&bash(command), false).0, Kind::Local, "{command}");
    }
    assert_eq!(
        classify(
            &card("Read", json!({ "file_path": "/Users/sam/Kite/a.txt" })),
            false
        )
        .0,
        Kind::Local
    );
}

#[test]
fn anything_reaching_people_money_code_or_keys_is_the_users() {
    let yours = [
        bash("git push origin main"),
        bash("gh pr create --fill"),
        bash("curl -X POST https://pay.example.test/charge"),
        bash("rm -rf ~/Kite"),
        bash("npm publish"),
        bash("ls && curl https://x.example.test"),
        bash("cat ~/.ssh/id_ed25519"),
        bash("cat .env"),
        bash("sudo ls"),
        bash("security find-generic-password -s kite"),
        bash("node build.js"),
        card(
            "mcp__gmail__send_email",
            json!({ "to": "dana@example.test" }),
        ),
        card("mcp__stripe__create_payment", json!({ "amount": 10 })),
        card("mcp__slack__post_message", json!({ "text": "hi" })),
        card("WebFetch", json!({ "url": "https://example.test" })),
        card("WebSearch", json!({ "query": "kite" })),
        card("Edit", json!({ "file_path": "/Users/sam/Kite/plan.md" })),
        card("Write", json!({ "file_path": "/etc/hosts" })),
        card(
            "Read",
            json!({ "file_path": "/Users/sam/.aws/credentials" }),
        ),
        app_question(),
    ];
    for c in &yours {
        assert_eq!(
            classify(c, false).0,
            Kind::Yours,
            "{:?} {:?}",
            c.tool,
            c.input
        );
    }
}

#[test]
fn keys_and_logins_can_only_be_put_away() {
    assert_eq!(classify(&key_card(), false).0, Kind::Login);
}

#[test]
fn a_request_from_tainted_work_is_always_the_users() {
    assert_eq!(classify(&bash("ls"), true).0, Kind::Yours);
}

// Unix only: the classifier reads Unix paths; on Windows they don't resolve and ask (the safe side).
#[cfg(unix)]
#[test]
fn with_its_context_local_work_is_exactly_what_go_hard_answers() {
    let home = std::path::PathBuf::from("/Users/sam");
    let own = home.join("Library/Application Support/Mogbot/agents/ledger");
    let ctx = crate::agents::autoallow::Ctx {
        home: home.clone(),
        own_home: own.clone(),
        cwd: own.clone(),
        scratch: vec![own.clone()],
        app_data: vec![home.join("Library/Application Support/Mogbot")],
        ..Default::default()
    };
    let local = |c: &Approval| classify_in(c, false, Some(&ctx)).0;
    assert_eq!(local(&bash("ls -la ~/Downloads/KiteExport")), Kind::Local);
    assert_eq!(local(&bash("mkdir ~/Kite/drafts")), Kind::Local);
    // Another agent's edits in a project, or a worktree of one: the admin
    // answers them (the owner's Northwind cards, paths fictional).
    for c in [
        "sed -i '' 's/old-hero/new-hero/g' ~/Desktop/Projects/fictional-marketing/src/pages/index.astro",
        "cd ~/Desktop/Projects/fictional-marketing && npm run build",
        "cat ~/Desktop/Projects/fictional-rollout/app/page.tsx",
    ] {
        assert_eq!(local(&bash(c)), Kind::Local, "{c}");
    }
    for c in [
        bash("git push origin main"),
        bash("curl -d x=1 https://hooks.example.test"),
        bash("rm -rf ~/Kite"),
        bash("cat ~/.ssh/id_ed25519"),
        card(
            "mcp__gmail__send_email",
            json!({ "to": "dana@example.test" }),
        ),
        card("mcp__stripe__create_payment", json!({ "amount": 10 })),
    ] {
        assert_eq!(local(&c), Kind::Yours, "{:?}", c.input);
    }
    // Not a send: a web or connector read the agent's level wouldn't have
    // answered. The Chief answers these too; sends, money and the browser
    // stay the user's.
    for c in [
        card("WebFetch", json!({ "url": "https://example.test/docs" })),
        card("mcp__gmail__search_threads", json!({ "query": "invoice" })),
    ] {
        assert_eq!(local(&c), Kind::Local, "{:?}", c.tool);
    }
    for c in [
        card(
            "mcp__claude-in-chrome__computer",
            json!({ "action": "left_click" }),
        ),
        card("mcp__stripe__create_charge", json!({ "amount": 10 })),
    ] {
        assert_eq!(local(&c), Kind::Yours, "{:?}", c.tool);
    }
    // A card raised while its agent answered outside text stays the user's.
    let mut tainted = bash("ls ~/Kite");
    tainted.from_outside = Some(true);
    assert_eq!(local(&tainted), Kind::Yours);
}

#[test]
fn a_command_reads_as_what_it_does_and_why() {
    // The card: the agent's own words as the title, why it asks under it.
    let input = json!({ "command": "ls -la ~/Downloads/KiteExport", "description": "to see if the download finished." });
    assert_eq!(command_title(&input), "To see if the download finished");
    assert_eq!(
        summary_for("Bash", &input, None).unwrap(),
        "Runs on this Mac."
    );
    let input = json!({ "command": "rm -rf build", "description": "Clear the build" });
    assert_eq!(
        summary_for("Bash", &input, None).unwrap(),
        "Deletes build for good."
    );
    // No words from the agent: the reason is the title, and isn't said twice.
    let input = json!({ "command": "rm -rf build" });
    assert_eq!(command_title(&input), "Deletes build for good");
    assert_eq!(summary_for("Bash", &input, None), None);
    // Neither: what it does, never a pattern or a flag taken for a program.
    assert_eq!(
        command_title(&json!({ "command": "echo hi; ls ~/Kite" })),
        "Look inside your Kite folder"
    );
    assert_eq!(
        command_summary("echo start; grep '^SANITY_API_TOKEN=' .env; ls docs"),
        "Search its files, then 1 more step"
    );
    assert_eq!(
        command_summary("cd ~/Kite && ls"),
        "Look inside your Kite folder"
    );
    assert_eq!(
        command_summary("git push origin main"),
        "Push code to the project's online copy"
    );
    assert_eq!(
        command_summary("rm -rf build"),
        "Delete the build folder and everything in it"
    );
    assert_eq!(
        command_summary("npm test && npm run build"),
        "Run the tests, then 1 more step"
    );
    assert_eq!(
        command_summary("cat ~/Kite/notes.txt | head -5"),
        "Read notes.txt in your Kite folder"
    );
    assert_eq!(
        command_summary("grep -r 'invoice' ~/Kite"),
        "Search your Kite folder for “invoice”"
    );
    assert_eq!(
        command_summary("curl -d x=1 https://hooks.example.test/a"),
        "Send data to hooks.example.test"
    );
    assert_eq!(
        command_summary("frobnicate --all"),
        "Run the “frobnicate” command"
    );
}

#[test]
fn other_tools_read_plainly_too() {
    assert_eq!(
        summary_for("Write", &json!({ "file_path": "~/Kite/plan.md" }), None).unwrap(),
        "Create plan.md in your Kite folder"
    );
    assert_eq!(
        summary_for(
            "WebFetch",
            &json!({ "url": "https://docs.example.test/a" }),
            Some("Check the API")
        )
        .unwrap(),
        "Open a page on docs.example.test — check the API"
    );
    assert_eq!(
        summary_for("mcp__gmail__send_email", &json!({}), None).unwrap(),
        "Send an email · Gmail"
    );
    assert_eq!(summary_for("SomethingNew", &json!({}), None), None);
}

#[test]
fn old_cards_get_their_line_when_read_and_login_cards_dont() {
    let mut old = bash("ls ~/Kite");
    assert!(old.summary.is_none());
    fill_summary(&mut old);
    assert_eq!(old.title, "Look inside your Kite folder");
    assert_eq!(old.summary.as_deref(), Some("Runs on this Mac."));
    // A line already there is kept.
    let mut push = bash("git push");
    push.summary = Some("Push main to GitHub".into());
    fill_summary(&mut push);
    assert_eq!(push.summary.as_deref(), Some("Push main to GitHub"));
    let mut key = key_card();
    fill_summary(&mut key);
    assert!(key.summary.is_none());
}

/* --------------------------------------------------------------- audit */

#[test]
fn a_deleted_agent_waits_thirty_days_and_comes_back_whole() {
    let _serial = store::tests_lock();
    let root = tempfile::tempdir().unwrap();
    store::set_root_for_tests(Some(root.path().to_path_buf()));
    let made = store::create(store::NewAgent {
        name: "Kite Watch".into(),
        role: "Watches the kite shop".into(),
        instructions: "Watch it.".into(),
        shape: None,
        color: None,
        is_main: false,
    })
    .unwrap();
    let home = store::agent_home(&made.id).unwrap();
    std::fs::write(home.join("CLAUDE.md"), "memory").unwrap();
    let by = AgentRef {
        id: "chief".into(),
        name: "Chief of Staff".into(),
    };
    store::soft_delete(&made.id, Some(by)).unwrap();
    assert!(store::get(&made.id).is_err(), "off the team");
    assert!(!home.exists());
    let listed = recently_deleted();
    assert_eq!(listed.len(), 1);
    assert_eq!(listed[0].name, "Kite Watch");
    assert_eq!(
        listed[0].restorable_until - listed[0].deleted_at,
        30 * 24 * 60 * 60 * 1000
    );
    let back = store::restore(&made.id).unwrap();
    assert_eq!(back.role, "Watches the kite shop");
    assert_eq!(
        std::fs::read_to_string(home.join("CLAUDE.md")).unwrap(),
        "memory"
    );
    assert!(recently_deleted().is_empty());
    // Past thirty days it's purged, and can't be restored.
    store::soft_delete(&made.id, None).unwrap();
    assert!(store::take_expired(store::now_ms()).is_empty(), "not yet");
    let later = store::now_ms() + 31 * 24 * 60 * 60 * 1000;
    assert_eq!(store::take_expired(later).len(), 1);
    assert!(store::restore(&made.id).is_err());
    store::set_root_for_tests(None);
}

#[test]
fn the_chief_cant_be_soft_deleted() {
    let _serial = store::tests_lock();
    let root = tempfile::tempdir().unwrap();
    store::set_root_for_tests(Some(root.path().to_path_buf()));
    let chief = store::create(store::NewAgent {
        name: "Chief of Staff".into(),
        role: "Runs the team".into(),
        instructions: "Run it.".into(),
        shape: None,
        color: None,
        is_main: true,
    })
    .unwrap();
    assert!(store::soft_delete(&chief.id, None).is_err());
    store::set_root_for_tests(None);
}

#[test]
fn a_noop_or_assignment_never_names_the_command() {
    assert_eq!(
        command_summary(": # check\nls ~/Kite"),
        "Look inside your Kite folder"
    );
    assert_eq!(
        command_summary("MSG=\"hello there\"\n: \ngit status"),
        "Check what's changed in the project"
    );
}

#[test]
fn quoted_text_never_becomes_a_command() {
    // A quoted newline and a quoted `;` stay inside their word.
    assert_eq!(
        command_summary("git commit -m \"Fix nav\n🤖 Generated; with Kite\""),
        "Save a commit in the project"
    );
    assert_eq!(
        command_summary("gh pr create --title 'a && b' --body \"x\n\ny\""),
        "Open a pull request on GitHub"
    );
}

#[test]
fn a_heredoc_body_is_data_and_a_script_lists_its_commands() {
    let script = "git add -A\ngit commit -m \"$(cat <<'EOF'\n🤖 notes line\nrm -rf /\nEOF\n)\"\ngh pr create --title t --body b";
    assert_eq!(
        command_summary(script),
        "Run a script: git add, git commit, gh pr create"
    );
    assert_eq!(
        command_summary("cat > notes.txt <<'EOF'\nrm -rf /\nEOF"),
        "Write notes.txt"
    );
}

#[test]
fn an_admins_resume_wakes_only_what_an_admin_paused() {
    let check = |id: &str, paused: bool, import: bool, by_admin: bool| {
        let mut v = json!({ "id": id, "note": "x", "nextAt": 0, "createdAt": 0, "paused": paused });
        if import {
            v["pausedOnImport"] = json!(true);
        }
        if by_admin {
            v[PAUSED_BY_ADMIN] = json!(true);
        }
        serde_json::from_value::<super::super::schedule::CheckIn>(v).unwrap()
    };
    let before = vec![
        check("running", false, false, false),
        check("user-paused", true, false, false),
        check("import-paused", true, true, false),
    ];
    // Pause switches only the running one, so only it is the admin's.
    assert_eq!(admin_switches(&before, true), vec!["running".to_string()]);
    let after = vec![
        check("running", true, false, true),
        check("user-paused", true, false, false),
        check("import-paused", true, true, false),
    ];
    // Resume never wakes an imported routine the user hasn't reviewed.
    assert_eq!(admin_switches(&after, false), vec!["running".to_string()]);
}

#[test]
fn a_pause_keeps_the_queue_and_a_resume_releases_only_when_saved() {
    assert_eq!(pause_action(true, true), PauseAction::StopKeepingQueue);
    // The flag didn't save: nothing is held while the menu says Pause.
    assert_eq!(pause_action(true, false), PauseAction::Nothing);
    assert_eq!(pause_action(false, true), PauseAction::Release);
    assert_eq!(pause_action(false, false), PauseAction::Nothing);
}

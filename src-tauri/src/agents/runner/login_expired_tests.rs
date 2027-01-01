//! A Claude Code login that expired: when the turn moves to another
//! account, what the chat says, and which account the error line names.

use super::*;
use crate::agents::failure::{self, Failure, FailureKind};
use crate::agents::wallet::{self, Account};

fn account(id: &str, name: &str, engine: Engine) -> Account {
    Account {
        id: id.into(),
        engine,
        name: name.into(),
        added_at: 0,
        limit: None,
    }
}

#[test]
fn it_moves_on_only_before_any_work_and_never_for_a_pinned_agent() {
    // pinned, picking_up, acted, quitting, another
    assert!(expired_login_moves_on(false, false, false, false, true));
    // Set to one account: it stays there.
    assert!(!expired_login_moves_on(true, false, false, false, true));
    // A pick-up carries on in its own conversation, or not at all.
    assert!(!expired_login_moves_on(false, true, false, false, true));
    // A tool ran on an earlier try of this turn: never done twice.
    assert!(!expired_login_moves_on(false, false, true, false, true));
    assert!(!expired_login_moves_on(false, false, false, true, true));
    // No signed-in account left that wasn't tried.
    assert!(!expired_login_moves_on(false, false, false, false, false));
}

/// Each account is tried once and the tries are capped: two expired logins
/// never bounce the turn between them.
#[test]
fn every_account_is_tried_once_so_it_cannot_loop() {
    let now = store::now_ms();
    let cand = |id: &str| wallet::Candidate {
        account: account(id, id, Engine::Claude),
        signed_in: true,
    };
    let all = [cand("a"), cand("b")];
    let mut tried: Vec<String> = Vec::new();
    let mut runs = 0;
    while let wallet::Choice::Run(next) = wallet::choose(&all, &tried, now) {
        runs += 1;
        tried.push(next.id.clone());
        if !expired_login_moves_on(
            false,
            false,
            false,
            false,
            wallet::can_switch(&all, &tried, now),
        ) {
            break;
        }
        assert!(runs < 10, "looped");
    }
    assert_eq!(tried, ["a", "b"]);
}

#[test]
fn the_note_names_the_login_that_expired_as_the_app_shows_it() {
    assert_eq!(
        expired_login_line(&account("a1", "Work", Engine::Claude)),
        "The Claude Code login for Work expired. Sign in again in Accounts & usage."
    );
    let own = expired_login_line(&account(wallet::THIS_MAC, "Me", Engine::Claude));
    assert!(own.starts_with("Claude Code's login on this "), "{own}");
    assert!(!own.contains("Accounts & usage"), "{own}");
    // A label only: never an id, a folder or anything of the login itself.
    let line = expired_login_line(&account("3f2a-uuid", "Work", Engine::Claude));
    assert!(!line.contains("3f2a-uuid") && !line.contains('/'), "{line}");
}

#[test]
fn only_the_try_that_failed_on_an_added_claude_account_names_it() {
    let agent = "login-expired-names";
    let _ = take_signed_out_on(agent);
    // This Mac's own sign-in and another engine's account: nothing named.
    note_signed_out_on(
        agent,
        Engine::Claude,
        &account(wallet::THIS_MAC, "Me", Engine::Claude),
    );
    assert_eq!(take_signed_out_on(agent), None);
    note_signed_out_on(agent, Engine::Codex, &account("c1", "Work", Engine::Codex));
    assert_eq!(take_signed_out_on(agent), None);
    note_signed_out_on(
        agent,
        Engine::Claude,
        &account("a1", "Work", Engine::Claude),
    );
    // Another agent's turn never reads it, and it is read once.
    assert_eq!(take_signed_out_on("login-expired-other"), None);
    assert_eq!(take_signed_out_on(agent).as_deref(), Some("Work"));
    assert_eq!(take_signed_out_on(agent), None);
}

#[test]
fn the_turn_ends_signed_out_with_the_account_in_the_line() {
    let agent = "login-expired-ends";
    let err = sign_in_again(
        agent,
        Engine::Claude,
        &account("a1", "Work", Engine::Claude),
    );
    let (text, failure) = failure::describe_now(Engine::Claude, &err.to_string());
    assert_eq!(failure.kind, FailureKind::SignedOut);
    assert_eq!(text, "Claude Code is signed out.");
    let name = take_signed_out_on(agent).unwrap();
    assert_eq!(
        signed_out_on_line(Engine::Claude, &name),
        "Claude Code is signed out on Work."
    );
    // Never the usage limit: no reset, nothing to carry on to.
    assert_ne!(failure.kind, FailureKind::UsageLimit);
}

/// The phone and older desks: `account` is one more optional field, absent
/// unless set, and a line without it still reads.
#[test]
fn the_account_on_a_failure_is_additive() {
    let plain = Failure {
        kind: FailureKind::SignedOut,
        resets_at: None,
        account: None,
    };
    assert_eq!(
        serde_json::to_value(&plain).unwrap(),
        serde_json::json!({ "kind": "signed_out" })
    );
    let named = Failure {
        account: Some("Work".into()),
        ..plain
    };
    assert_eq!(
        serde_json::to_value(&named).unwrap(),
        serde_json::json!({ "kind": "signed_out", "account": "Work" })
    );
    let old: Failure = serde_json::from_value(serde_json::json!({ "kind": "signed_out" })).unwrap();
    assert_eq!(old.account, None);
}

/// Claude Code's own sentence is a sign-out; the same words about something
/// else in ordinary prose are not what `expired_login` matches.
#[test]
fn the_wording_is_the_engines_own_and_nothing_looser() {
    let said = "Failed to authenticate: this login reached its time limit and cannot be renewed. Run claude auth login to sign in again.";
    assert!(crate::agents::stream::expired_login(said));
    assert_eq!(
        failure::describe_now(Engine::Claude, said).1.kind,
        FailureKind::SignedOut
    );
    assert!(!failure::retry_once(said));
    for not in [
        "The tool said: Failed to authenticate: this login reached its time limit and cannot be renewed",
        "Failed to authenticate: bad password",
        "this login reached its time limit",
        "API Error: 401 Unauthorized",
    ] {
        assert!(!crate::agents::stream::expired_login(not), "{not}");
    }
}

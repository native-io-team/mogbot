//! Paths found by trying to break the runtime (child of runner.rs).
use super::*;

/// A chain of agents asking each other six deep: the sixth did the work,
/// and its answer back to the fifth travels one hop past the cap. Every
/// path that owes an asker word (a finished turn's result, "couldn't
/// finish", "stopped before it started") used to skip it then, so the agent
/// that asked never heard. The cap now stops only new work: the answer
/// starts the asker's turn, up to the backstop, where it is shown and held
/// for the asker's next turn (answers can start further answers, so a cycle
/// of them must end).
#[test]
fn an_answer_past_the_hop_cap_still_starts_the_asker() {
    assert_eq!(answer_way(0), AnswerWay::Turn(1));
    assert_eq!(answer_way(MAX_HOPS - 1), AnswerWay::Turn(MAX_HOPS));
    assert_eq!(answer_way(MAX_HOPS), AnswerWay::Turn(MAX_HOPS + 1));
    assert_eq!(answer_way(HOME_HOPS - 1), AnswerWay::Turn(HOME_HOPS));
    assert_eq!(answer_way(HOME_HOPS), AnswerWay::ShowOnly);
    assert_eq!(answer_way(u8::MAX), AnswerWay::ShowOnly);
    let line = chain_end_line("Research", "Writer");
    assert!(line.starts_with("Writer's answer is waiting"));
    assert!(line.contains("Say anything here and Research picks it up"));
}

/// Never a blank or "[nothing new]" bubble in the log, whatever path
/// records it: 177 marker bubbles and 254 blank ones in three weeks on this
/// Mac. A line that carries something else to draw is kept.
#[test]
fn an_empty_or_marker_only_reply_is_never_a_bubble() {
    let said = |text: &str| new_message("chief", MessageKind::Agent, text);
    assert!(empty_bubble(&said("[nothing new]")));
    assert!(empty_bubble(&said("  [Nothing new].  ")));
    assert!(empty_bubble(&said("")));
    assert!(empty_bubble(&said(" \n ")));
    assert!(!empty_bubble(&said(
        "Nothing new on Memberstack since 9, but the deploy failed."
    )));
    // A note or the user's own words are never this check's business.
    assert!(!empty_bubble(&new_message("chief", MessageKind::Note, "")));
    // An admin's copy of another agent's card: blank words, a card.
    let mut copy = said("");
    copy.decide = vec![serde_json::from_value(serde_json::json!({
        "agentId": "a", "agentName": "Tom Miranda Site",
        "approval": {"requestId": "r1", "title": "Run a command", "detail": "npm test", "status": "pending"}
    }))
    .unwrap()];
    assert!(!empty_bubble(&copy));
    // A cut-off reply that had said something stays, marked stopped.
    let mut cut = said("Checking the deploy");
    cut.stopped = true;
    assert!(!empty_bubble(&cut));
}

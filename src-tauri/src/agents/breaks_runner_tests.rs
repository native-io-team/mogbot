//! Paths found by trying to break the runtime (child of runner.rs).
use super::*;

/// A chain of agents asking each other six deep: the sixth did the work,
/// and its answer back to the fifth travels one hop past the cap. Every
/// path that owes an asker word (a finished turn's result, "couldn't
/// finish", "stopped before it started") used to skip it then, so the agent
/// that asked never heard and nothing said why. Past the cap the answer is
/// now shown in the asker's chat, with a line, and still never starts a
/// turn (answers can start further answers, so a cycle of them must end).
#[test]
fn an_answer_past_the_hop_cap_is_shown_not_dropped() {
    assert_eq!(answer_way(0), AnswerWay::Turn(1));
    assert_eq!(answer_way(MAX_HOPS - 1), AnswerWay::Turn(MAX_HOPS));
    assert_eq!(answer_way(MAX_HOPS), AnswerWay::ShowOnly);
    assert_eq!(answer_way(u8::MAX), AnswerWay::ShowOnly);
    let line = chain_end_line("Research", "Writer");
    assert!(line.starts_with("Writer's answer came at the end of a long chain"));
    assert!(line.contains("Message Research to carry on"));
}

/// The same cap, for an answer to something the asker asked for itself: it
/// starts the asker's turn at the cap however deep the chain, once per ask;
/// an answer nobody asked for is only shown (`ask_ledger`).
#[test]
fn an_answer_to_an_ask_starts_a_turn_at_the_cap_and_an_unasked_one_is_only_shown() {
    let now = store::now_ms();
    crate::agents::ask_ledger::note("brk-asker", "brk-helper", now);
    assert_eq!(
        answer_way_for("brk-asker", "brk-helper", MAX_HOPS),
        AnswerWay::Turn(MAX_HOPS)
    );
    assert_eq!(
        answer_way_for("brk-other", "brk-helper", MAX_HOPS),
        AnswerWay::ShowOnly
    );
    crate::agents::ask_ledger::take("brk-asker", "brk-helper", now);
    assert_eq!(
        answer_way_for("brk-asker", "brk-helper", MAX_HOPS),
        AnswerWay::ShowOnly,
        "one answer per ask"
    );
}

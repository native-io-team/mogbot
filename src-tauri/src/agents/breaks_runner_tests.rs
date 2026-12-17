//! Paths found by trying to break the runtime (child of runner.rs).
use super::*;

/// A chain of agents asking each other six deep: the sixth did the work,
/// and its answer back to the fifth used to travel one hop past the cap and
/// be shown without a turn, so the fifth never carried on. An answer now
/// runs at the hop of the turn that gave it, which a request already reached,
/// so every answer to a request that was sent starts its asker's turn. Only
/// a hop no request can reach is still shown without one.
#[test]
fn every_answer_to_a_request_that_was_sent_starts_the_askers_turn() {
    for hop in 1..=MAX_HOPS {
        assert_eq!(
            answer_way(hop),
            AnswerWay::Turn(hop),
            "an answer at hop {hop}"
        );
    }
    // A turn the user's own message reset to 0 that still owed an agent:
    // its answer is never a fresh chain.
    assert_eq!(answer_way(0), AnswerWay::Turn(1));
    assert_eq!(answer_way(MAX_HOPS + 1), AnswerWay::ShowOnly);
    assert_eq!(answer_way(u8::MAX), AnswerWay::ShowOnly);
    let line = chain_end_line("Research", "Writer");
    assert!(line.starts_with("Writer's answer came at the end of a long chain"));
    assert!(line.contains("Message Research to carry on"));
}

/// Lead Enricher's morning (Dec 2026): a routine asks Fact Checker, then
/// Outreach QA, then Lead Radar, one after another, each answer a turn of
/// its own. A round trip cost two hops, so the third answer was shown and
/// never run, eight times a day. Now a round trip costs one: a routine can
/// ask six teammates in turn and hear every answer, and the seventh ask is
/// refused to the agent itself (which tells the user), never dropped.
#[test]
fn a_routine_asking_teammates_one_after_another_hears_every_answer() {
    let mut turn = 0u8; // the routine's own turn
    let mut asked = 0;
    while let Some(request) = reply_hop(turn) {
        asked += 1;
        // The teammate's turn runs at the request's hop and answers.
        match answer_way(request) {
            AnswerWay::Turn(next) => turn = next,
            AnswerWay::ShowOnly => panic!("answer {asked} was shown and not run"),
        }
    }
    assert_eq!(asked, usize::from(MAX_HOPS));
    assert_eq!(turn, MAX_HOPS);
    assert_eq!(reply_hop(turn), None, "the next ask is refused");
}

/// Two agents thanking each other forever still stop: an answer costs no
/// hop, but each new request does, and the hop never goes back down.
#[test]
fn a_ping_pong_of_requests_still_stops_at_the_cap() {
    let mut hop = 0u8;
    let mut requests = 0;
    loop {
        let Some(sent) = reply_hop(hop) else { break };
        requests += 1;
        let AnswerWay::Turn(back) = answer_way(sent) else {
            panic!("an answer to a sent request always runs")
        };
        assert!(back >= sent, "an answer never lowers the hop");
        hop = back;
        assert!(requests <= usize::from(MAX_HOPS), "loops");
    }
    assert_eq!(requests, usize::from(MAX_HOPS));
}

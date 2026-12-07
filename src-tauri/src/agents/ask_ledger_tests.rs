//! The answer to an ask always comes back, once; a ping-pong still ends.
//! Each test owns its agent ids, so they run in parallel.

use super::*;

const NOW: i64 = 1_000_000;

#[test]
fn an_answer_to_something_asked_for_starts_the_turn_at_the_cap() {
    let (a, b) = ("al-asker-1", "al-helper-1");
    note(a, b, NOW);
    // The helper is six hops deep: the plain cap would show its answer only.
    assert_eq!(answer_hop(a, b, MAX_HOPS, NOW), Some(MAX_HOPS));
    assert_eq!(answer_hop(a, b, MAX_HOPS - 1, NOW), Some(MAX_HOPS));
    assert_eq!(answer_hop(a, b, 0, NOW), Some(1));
    // Never carried past the cap, however deep.
    assert_eq!(answer_hop(a, b, u8::MAX, NOW), Some(MAX_HOPS));
}

#[test]
fn nobody_asked_means_the_plain_cap() {
    assert_eq!(answer_hop("al-x-2", "al-y-2", MAX_HOPS, NOW), None);
    assert_eq!(
        answer_hop("al-x-2", "al-y-2", MAX_HOPS - 1, NOW),
        Some(MAX_HOPS)
    );
    // Asked of someone else, or asked the other way round: not this answer.
    note("al-x-2", "al-z-2", NOW);
    assert_eq!(answer_hop("al-x-2", "al-y-2", MAX_HOPS, NOW), None);
    note("al-p-2", "al-q-2", NOW);
    assert_eq!(answer_hop("al-q-2", "al-p-2", MAX_HOPS, NOW), None);
}

#[test]
fn each_ask_is_answered_once_and_a_pile_of_asks_is_bounded() {
    let (a, b) = ("al-asker-3", "al-helper-3");
    note(a, b, NOW);
    assert!(take(a, b, NOW));
    assert!(!take(a, b, NOW), "the one ask is used up");
    assert_eq!(answer_hop(a, b, MAX_HOPS, NOW), None);
    // Two asks, two answers, no third.
    note(a, b, NOW);
    note(a, b, NOW);
    assert!(take(a, b, NOW) && take(a, b, NOW));
    assert!(!take(a, b, NOW));
    // Asking a hundred times banks no more than the bound.
    for _ in 0..100 {
        note(a, b, NOW);
    }
    let answers = (0..100).filter(|_| take(a, b, NOW)).count();
    assert_eq!(answers, MAX_OPEN as usize);
}

#[test]
fn an_ask_nobody_answered_for_a_day_is_forgotten() {
    let (a, b) = ("al-asker-4", "al-helper-4");
    note(a, b, NOW);
    assert_eq!(answer_hop(a, b, MAX_HOPS, NOW + FORGET_MS), Some(MAX_HOPS));
    assert_eq!(answer_hop(a, b, MAX_HOPS, NOW + FORGET_MS + 1), None);
    assert!(!take(a, b, NOW + FORGET_MS + 1));
}

/// A asks B, B answers, A asks again…: each message is a hop, so the loop
/// ends within the cap as it always did, and its last word is a refused ask.
#[test]
fn a_ping_pong_between_two_agents_still_stops() {
    let (a, b) = ("al-ping-5", "al-pong-5");
    let mut hop = 0u8;
    let mut rounds = 0;
    let refused = loop {
        rounds += 1;
        assert!(rounds <= 20, "the loop never ended");
        // A's turn asks B: one hop further, or it can't.
        let asked = hop.saturating_add(1);
        if asked > MAX_HOPS {
            break true;
        }
        note(a, b, NOW);
        // B's turn, at that hop, answers A.
        let Some(back) = answer_hop(a, b, asked, NOW) else {
            break false;
        };
        assert!(take(a, b, NOW));
        assert!(back <= MAX_HOPS);
        hop = back;
    };
    assert!(
        refused,
        "the answer always came back; the next ask was refused"
    );
    assert_eq!(hop, MAX_HOPS);
    assert!(rounds <= 4, "three rounds and a refusal, was {rounds}");
}

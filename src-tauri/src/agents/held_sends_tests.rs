//! A send the cap refused waits for the sender's next turn. Unique ids per
//! test, so they run in parallel.

use super::*;

const NOW: i64 = 5_000_000;

#[test]
fn a_held_send_comes_back_once_in_order() {
    let s = "hs-sender-1";
    assert!(hold(s, "t1", "first", Some("sum"), NOW));
    assert!(hold(s, "t2", "second", None, NOW + 1));
    assert_eq!(count(s), 2);
    let got = take(s, NOW + 2);
    assert_eq!(
        got.iter().map(|h| h.body.as_str()).collect::<Vec<_>>(),
        ["first", "second"]
    );
    assert_eq!(got[0].summary.as_deref(), Some("sum"));
    assert!(take(s, NOW + 3).is_empty(), "it goes out once");
    assert_eq!(count(s), 0);
}

#[test]
fn the_same_message_twice_is_kept_once_and_the_pile_is_bounded() {
    let s = "hs-sender-2";
    assert!(hold(s, "t1", "same", None, NOW));
    assert!(hold(s, "t1", "same", None, NOW));
    assert_eq!(count(s), 1);
    for i in 1..MAX_HELD {
        assert!(hold(s, "t1", &format!("m{i}"), None, NOW));
    }
    assert_eq!(count(s), MAX_HELD);
    assert!(
        !hold(s, "t1", "one too many", None, NOW),
        "past the bound the refusal stands"
    );
    assert_eq!(count(s), MAX_HELD);
}

#[test]
fn what_nobody_sent_for_a_day_is_dropped_and_each_agent_has_its_own() {
    let (s, other) = ("hs-sender-3", "hs-sender-3b");
    assert!(hold(s, "t1", "old", None, NOW));
    assert!(hold(other, "t1", "mine", None, NOW));
    assert!(take(s, NOW + FORGET_MS + 1).is_empty());
    assert_eq!(take(other, NOW).len(), 1);
}

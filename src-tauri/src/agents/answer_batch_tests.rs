use super::*;

fn who(n: &str) -> AgentRef {
    AgentRef {
        id: format!("{n}-id"),
        name: n.into(),
    }
}

#[test]
fn a_plain_answer_waits_and_the_window_starts_one_turn_with_all_of_them() {
    let a = "batch-win";
    assert_eq!(
        offer(a, &who("Dev"), "Done, pushed to the branch.", 1, true, 0),
        Verdict::Hold
    );
    assert_eq!(
        offer(a, &who("QA"), "Checked, all green.", 2, true, 1000),
        Verdict::Hold
    );
    assert_eq!(count(a), 2);
    assert!(due(WINDOW_MS - 1).iter().all(|(id, _)| id != a));
    let got: Vec<_> = due(WINDOW_MS)
        .into_iter()
        .filter(|(id, _)| id == a)
        .collect();
    assert_eq!(got.len(), 1);
    match &got[0].1 {
        Verdict::Start { text, hop, .. } => {
            assert!(text.contains("2 answers"));
            assert!(text.contains("Dev:") && text.contains("QA:"));
            assert_eq!(*hop, 2);
        }
        v => panic!("{v:?}"),
    }
    assert_eq!(count(a), 0);
}

#[test]
fn an_answer_that_wants_something_starts_the_turn_and_carries_what_was_held() {
    let a = "batch-ask";
    assert_eq!(offer(a, &who("Dev"), "Done.", 1, true, 0), Verdict::Hold);
    let v = offer(a, &who("QA"), "Blocked: which repo do I use?", 1, true, 5);
    match v {
        Verdict::Start { text, .. } => assert!(text.contains("Done.") && text.contains("Blocked")),
        v => panic!("{v:?}"),
    }
    assert_eq!(count(a), 0);
}

#[test]
fn a_full_batch_starts_at_once() {
    let a = "batch-full";
    for i in 0..MAX_HELD - 1 {
        assert_eq!(
            offer(a, &who("Dev"), &format!("ok {i}"), 1, true, 0),
            Verdict::Hold
        );
    }
    assert!(matches!(
        offer(a, &who("Dev"), "ok last", 1, true, 0),
        Verdict::Start { .. }
    ));
}

#[test]
fn an_asker_that_may_not_wait_is_started_at_once() {
    let a = "batch-no";
    assert!(matches!(
        offer(a, &who("Dev"), "Done.", 1, false, 0),
        Verdict::Start { .. }
    ));
    assert_eq!(count(a), 0);
}

#[test]
fn what_counts_as_quiet() {
    assert!(quiet("Done, pushed."));
    assert!(!quiet("Done. Want me to merge?"));
    assert!(!quiet("The build failed on step 3"));
    assert!(!quiet(&"x".repeat(601)));
}

#[test]
fn quiet_words_match_whole_words() {
    assert!(quiet("No errors, nothing needed."));
    assert!(!quiet("There was an error in step 3."));
    assert!(!quiet("We need the key."));
    assert!(!quiet("Waiting on you for this."));
}

#[test]
fn the_answer_to_an_agents_own_ask_never_waits() {
    assert!(batchable(false, false, true));
    assert!(!batchable(false, true, true));
    assert!(!batchable(true, false, true));
    assert!(!batchable(false, false, false));
}

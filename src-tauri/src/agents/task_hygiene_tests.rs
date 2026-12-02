use super::*;
use crate::agents::tasks::{new_task_for_tests, Job, Source};

const H: i64 = 3_600_000;

/// An ask from another agent (a user's own ask is never proposed as never
/// started).
fn line(title: &str, created: i64) -> Task {
    let mut t = new_task_for_tests(title, State::Next);
    t.source = Source::Agent;
    t.created_at = created;
    t.updated_at = created;
    t
}

#[test]
fn only_old_open_lines_are_looked_at() {
    let now = 100 * H;
    let young = line("Fresh ask from today", now - 2 * H);
    let mut done = line("Finished long ago thing", 0);
    done.state = State::Done;
    assert!(picks(&[young, done], &[], now).is_empty());
}

#[test]
fn each_rule_picks_its_own_line() {
    let now = 100 * H;
    let delivered = line("Draft the pricing page copy", 10 * H);
    let by_id = line("Something with an id mention", 10 * H);
    let older = line("Fix the phone send button colour", 10 * H);
    let newer = line("Fix the phone send button colour again", 50 * H);
    let untouched = line("Look into the flaky relay test", 10 * H);
    let mut waiting = line("Ask Jessica for the video", 10 * H);
    waiting.state = State::Waiting;
    let mut moved = line("Half done migration work", 10 * H);
    moved.updated_at = 90 * H;
    let said = vec![
        Said {
            at: 20 * H,
            text: "Pricing page copy draft".into(),
            result: true,
        },
        Said {
            at: 20 * H,
            text: format!("Result for [{}]", by_id.id),
            result: true,
        },
        // A reply that only shares words isn't proof.
        Said {
            at: 20 * H,
            text: "Looked into the relay test, flaky still".into(),
            result: false,
        },
    ];
    let open = vec![
        delivered.clone(),
        by_id.clone(),
        older.clone(),
        newer.clone(),
        untouched.clone(),
        waiting,
        moved,
    ];
    let p = picks(&open, &said, now);
    let why = |id: &str| p.iter().find(|p| p.id == id).map(|p| p.why);
    assert_eq!(why(&delivered.id), Some(Why::Delivered));
    assert_eq!(why(&by_id.id), Some(Why::Delivered));
    assert_eq!(why(&older.id), Some(Why::Replaced));
    // The newer of the two stays (nothing newer replaces it); it is a day
    // old and untouched, so it reads as never started.
    assert_eq!(why(&newer.id), Some(Why::NeverStarted));
    assert_eq!(why(&untouched.id), Some(Why::NeverStarted));
    assert_eq!(p.len(), 5, "waiting and moved lines stay: {p:?}");
}

#[test]
fn a_result_before_the_line_doesnt_deliver_it() {
    let now = 100 * H;
    let mut t = line("Draft the pricing page copy", 30 * H);
    t.updated_at = 95 * H;
    let said = [Said {
        at: 20 * H,
        text: "Pricing page copy draft".into(),
        result: true,
    }];
    assert!(picks(&[t], &said, now).is_empty());
}

#[test]
fn the_proposal_counts_each_reason() {
    let p = |why| Pick {
        id: "x".into(),
        title: "x".into(),
        why,
        version: 1,
    };
    let all = vec![
        p(Why::Delivered),
        p(Why::Delivered),
        p(Why::Replaced),
        p(Why::NeverStarted),
    ];
    assert!(proposal_text(&all)
        .unwrap()
        .starts_with("Close 4 old lines? 2 delivered, 1 replaced by newer ones, 1 never started."));
    assert_eq!(
        proposal_text(&[p(Why::NeverStarted)]).unwrap(),
        "Close 1 old line? 1 never started.\n- x (never started)"
    );
    assert!(proposal_text(&[]).is_none());
}

#[test]
fn close_then_undo_puts_each_line_back_exactly() {
    let now = 100 * H;
    let mut a = line("Draft the pricing page copy", 10 * H);
    a.state = State::Waiting;
    a.waiting_on = Some("the user".into());
    let b = line("Look into the flaky relay test", 10 * H);
    let mut list = vec![a.clone(), b.clone()];
    let picks = vec![
        Pick {
            id: a.id.clone(),
            title: a.title.clone(),
            why: Why::Delivered,
            version: 1,
        },
        Pick {
            id: b.id.clone(),
            title: b.title.clone(),
            why: Why::NeverStarted,
            version: 1,
        },
    ];
    let closed = close_in(&mut list, &picks, now);
    assert_eq!(closed.len(), 2);
    assert_eq!(list[0].state, State::Done);
    assert_eq!(list[0].note.as_deref(), Some(Why::Delivered.note()));
    assert_eq!(list[1].state, State::Dropped);
    // Closing twice changes nothing.
    assert!(close_in(&mut list, &picks, now).is_empty());
    assert_eq!(undo_in(&mut list, &closed), 2);
    for (now_t, was) in list.iter().zip([&a, &b]) {
        let mut want = was.clone();
        want.version = now_t.version;
        assert_eq!(now_t, &want);
        assert!(now_t.version > was.version, "an old update stays stale");
    }
}

#[test]
fn a_line_changed_since_is_neither_closed_nor_undone() {
    let now = 100 * H;
    let t = line("Look into the flaky relay test", 10 * H);
    let pick = Pick {
        id: t.id.clone(),
        title: t.title.clone(),
        why: Why::NeverStarted,
        version: 1,
    };
    // Moved by the agent after it was picked: skipped.
    let mut list = vec![t.clone()];
    list[0].version = 2;
    assert!(close_in(&mut list, std::slice::from_ref(&pick), now).is_empty());
    // Closed, then the agent reopened it: undo leaves its change.
    let mut list = vec![t];
    let closed = close_in(&mut list, &[pick], now);
    list[0].state = State::Doing;
    list[0].version += 1;
    assert_eq!(undo_in(&mut list, &closed), 0);
    assert_eq!(list[0].state, State::Doing);
}

#[test]
fn a_reply_naming_the_id_doesnt_deliver_it() {
    let now = 100 * H;
    let mut t = line("Wire the close card", 10 * H);
    t.updated_at = 90 * H;
    let said = [Said {
        at: 20 * H,
        text: format!("Starting {} now", t.id),
        result: false,
    }];
    assert!(picks(&[t], &said, now).is_empty());
}

#[test]
fn held_lines_user_asks_and_lines_due_later_are_never_proposed_as_never_started() {
    let now = 100 * H;
    let mut held = line("Held line from the Chief", 10 * H);
    held.job = Some(Job {
        held: true,
        ..Job::default()
    });
    let mut users = line("The user's own old ask", 10 * H);
    users.source = Source::User;
    let mut later = line("Due tomorrow from the Chief", 10 * H);
    later.job = Some(Job {
        deadline: true,
        due_at: now + 20 * H,
        ..Job::default()
    });
    let plain = line("Plain untouched agent ask", 10 * H);
    let p = picks(&[held, users, later, plain.clone()], &[], now);
    assert_eq!(p.len(), 1, "{p:?}");
    assert_eq!(p[0].id, plain.id);
}

#[test]
fn an_older_line_with_the_users_time_or_bar_isnt_replaced() {
    let now = 100 * H;
    let mut timed = line("Ship the onboarding fix", 10 * H);
    timed.updated_at = 90 * H;
    timed.job = Some(Job {
        deadline: true,
        due_at: now - H,
        ..Job::default()
    });
    let mut barred = line("Ship the pricing page fix", 10 * H);
    barred.updated_at = 90 * H;
    barred.job = Some(Job {
        done_when: "all four pages match".into(),
        ..Job::default()
    });
    let n1 = line("Ship the onboarding fix now", 50 * H);
    let n2 = line("Ship the pricing page fix now", 50 * H);
    let p = picks(&[timed.clone(), barred.clone(), n1, n2], &[], now);
    assert!(
        p.iter().all(|p| p.id != timed.id && p.id != barred.id),
        "{p:?}"
    );
    // The team's own time doesn't protect it.
    let mut team = timed.clone();
    if let Some(j) = team.job.as_mut() {
        j.team_time = true;
    }
    let n3 = line("Ship the onboarding fix now", 50 * H);
    let p = picks(&[team.clone(), n3], &[], now);
    assert_eq!(
        p.iter().find(|p| p.id == team.id).map(|p| p.why),
        Some(Why::Replaced)
    );
}

#[test]
fn the_card_names_each_line_and_why() {
    let p = |title: &str, why| Pick {
        id: "x".into(),
        title: title.into(),
        why,
        version: 1,
    };
    let text = proposal_text(&[
        p("Draft the pricing copy", Why::Delivered),
        p("Fix the send button", Why::Replaced),
    ])
    .unwrap();
    assert!(
        text.contains("\n- Draft the pricing copy (delivered)"),
        "{text}"
    );
    assert!(
        text.contains("\n- Fix the send button (replaced by a newer line)"),
        "{text}"
    );
}

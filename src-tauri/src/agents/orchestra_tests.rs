use super::*;
use crate::agents::tasks::{new_task_for_tests, Job, Source};

const M: i64 = 60_000;

fn goal(agent: &str, title: &str, moved: i64) -> Goal {
    let mut task = new_task_for_tests(title, State::Next);
    task.source = Source::User;
    task.updated_at = moved;
    task.job = Some(Job {
        done_when: "every screen matches the prototype".into(),
        ..Job::default()
    });
    Goal {
        agent_id: agent.to_lowercase(),
        agent: agent.into(),
        task,
        owner_busy: false,
        owner_booked: false,
    }
}

fn s() -> Settings {
    Settings::default()
}

#[test]
fn a_quiet_owner_is_woken_once_then_the_chief_hears_it() {
    let now = 1_000 * M;
    let g = goal("Mail", "Draft the 12 intros", now - 50 * M);
    let mut memo = Memo::default();
    let steps = decide(std::slice::from_ref(&g), &s(), &memo, false, false, now);
    assert!(
        matches!(&steps[..], [Step::WakeOwner(a, _, text)] if a == "mail" && text.contains("No movement in 50 min"))
    );
    settle(&mut memo, &steps, now);
    // Ten minutes on: woken, still quiet, not yet the Chief's.
    assert!(decide(
        std::slice::from_ref(&g),
        &s(),
        &memo,
        false,
        false,
        now + 10 * M
    )
    .is_empty());
    // Past STILL_QUIET_MS: the Chief is woken with it, never the owner twice.
    let later = now + STILL_QUIET_MS;
    let steps = decide(std::slice::from_ref(&g), &s(), &memo, false, false, later);
    match &steps[..] {
        [Step::WakeChief(f)] => {
            assert_eq!(f[0].kind, Kind::Stalled);
            assert!(
                f[0].line.starts_with("Mail: no movement in 70 min"),
                "{}",
                f[0].line
            );
        }
        other => panic!("{other:?}"),
    }
    settle(&mut memo, &steps, later);
    // Told once: not again within RETELL_MS.
    assert!(decide(
        std::slice::from_ref(&g),
        &s(),
        &memo,
        false,
        false,
        later + 30 * M
    )
    .is_empty());
    // It moved: a new quiet stretch starts over with the owner.
    let mut moved = g;
    moved.task.updated_at = later + 40 * M;
    assert!(
        decide(&[moved], &s(), &memo, false, false, later + 40 * M + 46 * M)
            .iter()
            .any(|s| matches!(s, Step::WakeOwner(..)))
    );
}

#[test]
fn a_busy_booked_waiting_or_held_owner_is_left_alone() {
    let now = 1_000 * M;
    let quiet = now - 3 * 60 * M;
    let memo = Memo::default();
    let mut busy = goal("Mail", "a", quiet);
    busy.owner_busy = true;
    let mut booked = goal("Scout", "b", quiet);
    booked.owner_booked = true;
    let mut waiting = goal("Lead", "c", quiet);
    waiting.task.state = State::Waiting;
    let mut held = goal("Ops", "d", quiet);
    held.task.job.as_mut().unwrap().held = true;
    let mut own = goal("Dev", "e", quiet);
    own.task.source = Source::Own;
    for g in [busy, booked, waiting, held, own] {
        assert!(
            decide(std::slice::from_ref(&g), &s(), &memo, false, false, now).is_empty(),
            "{}",
            g.agent
        );
    }
}

#[test]
fn a_done_waiting_on_the_check_and_a_missed_time_wake_the_chief() {
    let now = 1_000 * M;
    let mut checking = goal("Designer", "Dark sidebar", now - 5 * M);
    checking.task.job.as_mut().unwrap().checking_at = now - 12 * M;
    let mut late = goal("Dev", "Ship build 41", now - 5 * M);
    {
        let j = late.task.job.as_mut().unwrap();
        j.deadline = true;
        j.due_at = now - 30 * M;
        j.total = 27;
        j.unit = "screens".into();
        j.counts = vec![(now - 5 * M, 3)];
    }
    let steps = decide(&[checking, late], &s(), &Memo::default(), false, false, now);
    let [Step::WakeChief(f)] = &steps[..] else {
        panic!("{steps:?}")
    };
    assert_eq!(f[0].kind, Kind::Checking);
    assert!(
        f[0].line.contains("done 12 min ago") && f[0].line.contains("sends it back with the fault")
    );
    assert_eq!(f[1].kind, Kind::Overdue);
    assert!(
        f[1].line.contains("due 30 min ago") && f[1].line.contains("24 of 27 screens done"),
        "{}",
        f[1].line
    );
    let text = chief_text(f);
    assert!(text.contains("Never report that work is happening without a number"));
}

#[test]
fn no_bar_rides_along_but_never_wakes_alone() {
    let now = 1_000 * M;
    let mut g = goal("Mail", "Intros", now - 5 * M);
    g.task.job.as_mut().unwrap().done_when.clear();
    assert!(decide(
        std::slice::from_ref(&g),
        &s(),
        &Memo::default(),
        false,
        false,
        now
    )
    .is_empty());
    let mut c = goal("Designer", "Sidebar", now - 5 * M);
    c.task.job.as_mut().unwrap().checking_at = now - 20 * M;
    let steps = decide(&[g, c], &s(), &Memo::default(), false, false, now);
    let [Step::WakeChief(f)] = &steps[..] else {
        panic!("{steps:?}")
    };
    assert!(f
        .iter()
        .any(|f| f.kind == Kind::NoBar && f.line.contains("no written bar")));
}

#[test]
fn the_chief_is_never_woken_while_busy_over_its_cap_or_in_save_my_limits() {
    let now = 1_000 * M;
    let mut c = goal("Designer", "Sidebar", now - 5 * M);
    c.task.job.as_mut().unwrap().checking_at = now - 20 * M;
    let goals = [c];
    assert!(decide(&goals, &s(), &Memo::default(), true, false, now).is_empty());
    let full = Memo {
        chief_wakes: vec![now - 50 * M, now - 40 * M, now - 30 * M, now - 20 * M],
        ..Memo::default()
    };
    assert!(decide(&goals, &s(), &full, false, false, now).is_empty());
    let steps = decide(&goals, &s(), &Memo::default(), false, true, now);
    assert!(matches!(&steps[..], [Step::NoteChief(_)]));
    // Save my limits wakes no owner either.
    let quiet = goal("Mail", "x", now - 3 * 60 * M);
    assert!(!decide(&[quiet], &s(), &Memo::default(), false, true, now)
        .iter()
        .any(|s| matches!(s, Step::WakeOwner(..))));
}

#[test]
fn one_wake_per_owner_per_check_and_the_cadence_is_kept() {
    let now = 1_000 * M;
    let a = goal("Mail", "one", now - 60 * M);
    let mut b = goal("Mail", "two", now - 90 * M);
    b.task.id = "other".into();
    let steps = decide(&[a, b], &s(), &Memo::default(), false, false, now);
    assert_eq!(
        steps
            .iter()
            .filter(|s| matches!(s, Step::WakeOwner(..)))
            .count(),
        1
    );

    let memo = Memo {
        last_check_at: now,
        ..Memo::default()
    };
    assert!(!due(&s(), &memo, now + 9 * M));
    assert!(due(&s(), &memo, now + 10 * M));
    assert!(!due(
        &Settings {
            every_min: 0,
            ..s()
        },
        &Memo::default(),
        now
    ));
    assert_eq!(
        Settings {
            every_min: 7,
            idle_min: 1
        }
        .clamped(),
        Settings {
            every_min: 10,
            idle_min: 15
        }
    );
}

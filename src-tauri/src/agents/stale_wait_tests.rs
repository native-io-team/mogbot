use super::*;

const H: i64 = 3_600_000;
const T0: i64 = 1_765_000_000_000;

fn user_line(state: State, updated: i64) -> Task {
    let mut t = new_task_for_tests("Send the April invoice", state);
    t.created_at = updated;
    t.updated_at = updated;
    t.job = Some(Job {
        set_at: updated,
        ..Job::default()
    });
    t
}

#[test]
fn an_ask_still_for_a_day_is_said_once() {
    let mut t = user_line(State::Doing, T0);
    assert!(!stale_due(&t, T0 + STALE_AFTER_MS - 1));
    assert!(stale_due(&t, T0 + STALE_AFTER_MS));
    t.job.as_mut().unwrap().stale_told_at = T0 + STALE_AFTER_MS;
    assert!(stale_marked(&t));
    assert!(
        !stale_due(&t, T0 + 3 * STALE_AFTER_MS),
        "once per still stretch"
    );
    // It moves, then sits a day again: said again.
    t.updated_at = T0 + 3 * STALE_AFTER_MS;
    assert!(!stale_marked(&t));
    assert!(stale_due(&t, T0 + 4 * STALE_AFTER_MS));
}

#[test]
fn a_carry_on_counts_as_movement() {
    let mut t = user_line(State::Doing, T0);
    t.job.as_mut().unwrap().last_turn_at = T0 + 20 * H;
    assert!(!stale_due(&t, T0 + STALE_AFTER_MS));
}

#[test]
fn only_the_users_open_asks_go_stale() {
    let mut own = user_line(State::Doing, T0);
    own.source = Source::Own;
    assert!(!stale_due(&own, T0 + 2 * STALE_AFTER_MS));
    let done = user_line(State::Done, T0);
    assert!(!stale_due(&done, T0 + 2 * STALE_AFTER_MS));
    let mut no_job = user_line(State::Doing, T0);
    no_job.job = None;
    assert!(!stale_due(&no_job, T0 + 2 * STALE_AFTER_MS));
    let mut waits = user_line(State::Waiting, T0);
    waits.waiting_on = Some("the user".into());
    assert!(
        !stale_due(&waits, T0 + 2 * STALE_AFTER_MS),
        "raised as a wait instead"
    );
    let mut on_teammate = user_line(State::Waiting, T0);
    on_teammate.waiting_on = Some("Designer".into());
    assert!(stale_due(&on_teammate, T0 + 2 * STALE_AFTER_MS));
}

#[test]
fn the_board_marks_a_stale_ask_and_the_lines_say_it() {
    let mut t = user_line(State::Doing, T0);
    t.job.as_mut().unwrap().stale_told_at = T0 + STALE_AFTER_MS;
    let load = Load {
        agent_id: "a".into(),
        name: "Finance".into(),
        role: String::new(),
        doing: None,
        open: vec![t.clone()],
        recent: Vec::new(),
        overloaded: false,
        overloaded_why: None,
        stuck: 0,
    };
    let board = list_text(&load, T0 + STALE_AFTER_MS);
    assert!(board.contains("— no movement for a day"), "{board}");
    let now = T0 + STALE_AFTER_MS;
    assert!(stale_ask_text("Finance", &t, now).contains("Send the April invoice"));
    assert!(stale_chief_text("Finance", &t, now).contains("Finance's ask"));
}

#[test]
fn waiting_on_you_is_raised_at_four_hours_then_daily_until_answered() {
    let mut t = user_line(State::Waiting, T0);
    t.waiting_on = Some("the user".into());
    assert!(!wait_reraise_due(&t, 0, T0 + WAIT_FIRST_MS - 1));
    assert!(wait_reraise_due(&t, 0, T0 + WAIT_FIRST_MS));
    let j = t.job.as_mut().unwrap();
    j.wait_raised = 1;
    j.wait_raised_at = T0 + WAIT_FIRST_MS;
    assert!(!wait_reraise_due(
        &t,
        0,
        T0 + WAIT_FIRST_MS + WAIT_AGAIN_MS - 1
    ));
    assert!(wait_reraise_due(&t, 0, T0 + WAIT_FIRST_MS + WAIT_AGAIN_MS));
    // Never silent: day after day.
    let j = t.job.as_mut().unwrap();
    j.wait_raised = 5;
    j.wait_raised_at = T0 + 10 * WAIT_AGAIN_MS;
    assert!(wait_reraise_due(&t, 0, T0 + 11 * WAIT_AGAIN_MS));
}

#[test]
fn an_answer_in_the_chat_ends_the_raising() {
    let mut t = user_line(State::Waiting, T0);
    t.waiting_on = Some("the user".into());
    assert!(!wait_reraise_due(&t, T0 + 1, T0 + 11 * WAIT_AGAIN_MS));
    // An older message (before the wait) doesn't count as an answer.
    assert!(wait_reraise_due(&t, T0 - 1, T0 + WAIT_FIRST_MS));
}

#[test]
fn a_new_wait_starts_its_own_count() {
    let mut t = user_line(State::Waiting, T0 + 30 * H);
    t.waiting_on = Some("the user".into());
    let j = t.job.as_mut().unwrap();
    j.wait_raised = 3;
    j.wait_raised_at = T0; // raised for an earlier wait
    assert!(!wait_reraise_due(&t, 0, T0 + 30 * H + WAIT_FIRST_MS - 1));
    assert!(wait_reraise_due(&t, 0, T0 + 30 * H + WAIT_FIRST_MS));
}

#[test]
fn a_wait_on_a_teammate_is_never_raised_to_the_user() {
    let mut t = user_line(State::Waiting, T0);
    t.waiting_on = Some("Designer".into());
    assert!(!wait_reraise_due(&t, 0, T0 + 10 * WAIT_AGAIN_MS));
    t.waiting_on = Some("the user".into());
    assert!(wait_reraise_due(&t, 0, T0 + 10 * WAIT_AGAIN_MS));
}

#[test]
fn a_wait_the_chief_raises_is_never_put_to_the_user() {
    let mut a = user_line(State::Waiting, T0);
    a.waiting_on = Some("the user".into());
    a.id = "a".into();
    let mut b = a.clone();
    b.id = "b".into();
    let now = T0 + WAIT_FIRST_MS;
    let ids = |v: Vec<Task>| v.into_iter().map(|t| t.id).collect::<Vec<_>>();
    assert_eq!(
        ids(reraise_lines(&[a.clone(), b.clone()], 0, now, |_| false)),
        ["a", "b"]
    );
    assert_eq!(ids(reraise_lines(&[a, b], 0, now, |t| t.id == "b")), ["a"]);
}

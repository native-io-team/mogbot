use super::*;
use crate::agents::keep_going::{self, Decision, Facts, Step, CAP, DAY_CAP};
use crate::agents::tasks::Stall;

const H: i64 = 3_600_000;
const T0: i64 = 1_765_000_000_000;

/* ------------------------------------------------------- the ask's line */

#[test]
fn the_users_ask_becomes_an_open_job_before_the_turn_ends() {
    let mut list = Vec::new();
    let o = open_in(&mut list, "m1", "Make the hero video loop on his link", T0).unwrap();
    assert!(o.fresh);
    let t = &list[0];
    assert_eq!(t.id, o.id);
    assert_eq!(t.source, Source::User);
    assert!(t.state.is_open());
    assert_eq!(t.asked_msg.as_deref(), Some("m1"));
    let j = t.job.as_ref().expect("a job");
    assert_eq!(j.set_at, T0);
    assert!(j.due_at > T0, "due by the default rule");
    // keep_going finds it: the first carry-on can't miss it.
    assert_eq!(
        keep_going::pick(&list, T0).map(|t| t.id.as_str()),
        Some(o.id.as_str())
    );
}

#[test]
fn the_same_ask_again_is_the_same_line() {
    let mut list = Vec::new();
    let a = open_in(&mut list, "m1", "Send me the April invoice for Acme", T0).unwrap();
    let b = open_in(
        &mut list,
        "m2",
        "send me the april invoice for acme!",
        T0 + H,
    )
    .unwrap();
    assert_eq!(a.id, b.id);
    assert!(!b.fresh);
    assert_eq!(list.len(), 1);
    assert_eq!(
        list[0].asked_msg.as_deref(),
        Some("m1"),
        "the first ask stays linked"
    );
    assert_eq!(list[0].job.as_ref().unwrap().scope_at, T0 + H);
    // A different ask is its own line.
    open_in(&mut list, "m3", "Book the dentist for next week", T0).unwrap();
    assert_eq!(list.len(), 2);
}

#[test]
fn no_line_for_a_thanks_or_a_yes() {
    let mut list = Vec::new();
    for t in [
        "thanks",
        "Thanks!",
        "ok",
        "yes",
        "Yep.",
        "👍",
        "sounds good",
        "  ",
    ] {
        assert_eq!(open_in(&mut list, "m", t, T0), None, "{t}");
    }
    assert!(list.is_empty());
    assert!(!is_ack("yes, send it to Tom"));
}

#[test]
fn the_written_bar_becomes_done_when_unless_one_is_set() {
    let mut list = Vec::new();
    let o = open_in(&mut list, "m1", "work on the motion", T0).unwrap();
    assert!(set_bar_in(
        &mut list,
        &o.id,
        "A clip of the new motion on his link, or why not and when."
    ));
    assert_eq!(
        list[0].job.as_ref().unwrap().done_when,
        "A clip of the new motion on his link, or why not and when."
    );
    assert!(
        !set_bar_in(&mut list, &o.id, "another bar"),
        "the first bar stays"
    );
}

#[test]
fn a_fresh_line_the_writer_calls_no_ask_comes_off_a_bumped_one_stays() {
    let mut list = Vec::new();
    let o = open_in(&mut list, "m1", "haha that's wild", T0).unwrap();
    assert!(not_an_ask_in(&mut list, &o));
    assert!(list.is_empty());
    let a = open_in(&mut list, "m2", "Draft the Q1 board update", T0).unwrap();
    let b = open_in(&mut list, "m3", "draft the Q1 board update", T0 + 1).unwrap();
    assert!(!not_an_ask_in(&mut list, &b));
    assert_eq!(list.len(), 1);
    // Touched since (a bar arrived): stays.
    set_bar_in(&mut list, &a.id, "The draft in the chat.");
    assert!(!not_an_ask_in(&mut list, &a));
}

/* ----------------------------------------------------- the fake engine */

/// What the fake engine does on one turn.
#[derive(Clone, Copy, Default)]
struct Turn {
    progressed: bool,
    asked_user: bool,
    marks_done: bool,
    handed_off: bool,
}

/// The run: turns the engine took, carry-ons the app started, times the
/// user had to write, and how it ended.
#[derive(Debug, PartialEq)]
struct Run {
    turns: usize,
    carry_ons: u32,
    user_messages: usize,
    last: Decision,
    state: State,
    /// After which turn the app asked for the next step, if it did.
    next_step_asked_after: Option<usize>,
}

/// The user's message starts a turn; after each turn the app reads the facts
/// from its own record and runs `keep_going`'s `pick`, `decide` and `apply`,
/// exactly as `after_turn` does, until it stops carrying on.
fn drive(script: impl Fn(usize) -> Turn, max_turns: usize) -> (Run, Vec<Task>) {
    let mut list = Vec::new();
    let mut now = T0;
    let o = open_in(
        &mut list,
        "m1",
        "Build the pricing page and send me the link",
        now,
    )
    .expect("an ask");
    let mut turns = 0;
    let mut last = Decision::Leave;
    let mut asked = None;
    loop {
        let out = script(turns);
        turns += 1;
        now += 10 * 60_000;
        if out.marks_done {
            list.iter_mut().find(|t| t.id == o.id).unwrap().state = State::Done;
        }
        let open: Vec<Task> = list.iter().filter(|t| t.state.is_open()).cloned().collect();
        let Some(task) = keep_going::pick(&open, now) else {
            last = Decision::Leave;
            break;
        };
        let job = task.job.clone().unwrap();
        let facts = Facts {
            open_job: true,
            own_chat: true,
            asked_user: out.asked_user,
            waiting_on_other: out.handed_off,
            next_step_asked: job.next_step_asked,
            progressed: out.progressed,
            turns: job.turns,
            idle_turns: job.idle_turns,
            day_turns: keep_going::day_count(&job, now),
            ..Facts::default()
        };
        last = keep_going::decide(&facts);
        let t = list.iter_mut().find(|t| t.id == task.id).unwrap();
        let step = keep_going::apply(t.job.as_mut().unwrap(), &last, now);
        if let Step::Stall(Stall::NoProgress) = step {
            t.state = State::Waiting;
        }
        let carries = matches!(step, Step::CarryOn | Step::AskNextStep);
        if asked.is_none() && step == Step::AskNextStep {
            asked = Some(turns);
        }
        if !carries || turns >= max_turns {
            break;
        }
    }
    let t = list.iter().find(|t| t.id == o.id).unwrap();
    (
        Run {
            turns,
            carry_ons: t.job.as_ref().unwrap().turns,
            user_messages: 1,
            last,
            state: t.state,
            next_step_asked_after: asked,
        },
        list,
    )
}

#[test]
fn a_six_turn_build_finishes_with_no_poke() {
    let (run, _) = drive(
        |i| Turn {
            progressed: true,
            marks_done: i == 5,
            ..Turn::default()
        },
        100,
    );
    assert_eq!(run.turns, 6);
    assert_eq!(run.carry_ons, 5);
    assert_eq!(run.user_messages, 1, "the user wrote once");
    assert_eq!(run.state, State::Done);
}

#[test]
fn it_stops_when_it_asks_the_user() {
    let (run, _) = drive(
        |i| Turn {
            progressed: true,
            asked_user: i == 2,
            ..Turn::default()
        },
        100,
    );
    assert_eq!(run.turns, 3);
    assert!(matches!(run.last, Decision::Hold { .. }), "{:?}", run.last);
    assert!(run.state.is_open());
}

#[test]
fn it_wont_end_on_an_open_ask_with_no_next_step() {
    // Nothing to show, twice: one hidden turn asks for the next step and
    // its owner; nothing again, and the line to the user says so.
    let (run, _) = drive(|_| Turn::default(), 100);
    assert_eq!(run.next_step_asked_after, Some(2));
    assert_eq!(run.turns, 3);
    assert_eq!(
        run.last,
        Decision::Stall {
            why: Stall::NoProgress,
            idle_turns: 3
        }
    );
    assert_eq!(run.state, State::Waiting);
}

#[test]
fn naming_the_next_step_after_the_ask_lets_it_wait_on_that() {
    // Asked for the next step, it hands the work to a teammate: it waits on
    // them, no line to the user.
    let (run, _) = drive(
        |i| Turn {
            handed_off: i == 2,
            ..Turn::default()
        },
        100,
    );
    assert_eq!(run.next_step_asked_after, Some(2));
    assert_eq!(run.turns, 3);
    assert!(matches!(run.last, Decision::Hold { .. }), "{:?}", run.last);
    assert!(run.state.is_open() && run.state != State::Waiting);
}

#[test]
fn doing_it_after_the_ask_carries_on_as_usual() {
    let (run, _) = drive(
        |i| Turn {
            progressed: i >= 2,
            marks_done: i == 4,
            ..Turn::default()
        },
        100,
    );
    assert_eq!(run.next_step_asked_after, Some(2));
    assert_eq!(run.turns, 5);
    assert_eq!(run.state, State::Done);
}

#[test]
fn the_runaway_cap_still_holds() {
    let (run, _) = drive(
        |_| Turn {
            progressed: true,
            ..Turn::default()
        },
        1_000,
    );
    assert_eq!(run.carry_ons, CAP);
    assert_eq!(run.turns as u32, CAP + 1);
    assert!(matches!(
        run.last,
        Decision::Stall {
            why: Stall::Cap,
            ..
        }
    ));
}

#[test]
fn the_days_guard_still_holds_past_keep_going() {
    // "Keep going" gives CAP more each time; the day's guard ends it.
    let mut job = Job::default();
    let mut carried = 0;
    let now = T0;
    loop {
        if job.turns >= CAP {
            job.turns = 0; // the user said keep going
            job.stalled = None;
        }
        let d = keep_going::decide(&Facts {
            open_job: true,
            own_chat: true,
            progressed: true,
            turns: job.turns,
            day_turns: keep_going::day_count(&job, now),
            ..Facts::default()
        });
        match keep_going::apply(&mut job, &d, now) {
            Step::CarryOn => carried += 1,
            Step::Stall(why) => {
                assert_eq!(why, Stall::DayCap);
                break;
            }
            Step::Nothing | Step::AskNextStep => panic!("{d:?}"),
        }
        assert!(carried <= DAY_CAP, "runaway");
    }
    assert_eq!(carried, DAY_CAP);
}

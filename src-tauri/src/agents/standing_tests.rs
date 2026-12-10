//! `standing`: a standing job survives new asks; a missed run gives a line.

use super::*;
use crate::agents::{keep_going, task_hygiene};
use chrono::FixedOffset;
use serde_json::json;

const DAY: i64 = 24 * 3_600_000;

fn tz() -> FixedOffset {
    FixedOffset::west_opt(5 * 3600).unwrap()
}

/// Wed 9 Dec 2026 at `h:m`, UTC-05:00.
fn at(h: u32, m: u32) -> i64 {
    tz().with_ymd_and_hms(2026, 12, 9, h, m, 0)
        .unwrap()
        .timestamp_millis()
}

fn standing(routine: &str) -> Standing {
    Standing {
        routine_id: routine.into(),
        every: "every day at 9:00 AM".into(),
        ..Standing::default()
    }
}

fn routine(paused: bool, days: &[u8], runs: serde_json::Value) -> CheckIn {
    serde_json::from_value(json!({
        "id": "r1",
        "note": "Standing job: AEO.",
        "repeat": { "kind": "days", "days": days, "hour": 9, "minute": 0 },
        "nextAt": at(9, 0) + DAY,
        "createdAt": at(9, 0) - 10 * DAY,
        "paused": paused,
        "runs": runs,
    }))
    .unwrap()
}

const EVERY_DAY: &[u8] = &[0, 1, 2, 3, 4, 5, 6];

#[test]
fn a_standing_job_survives_five_new_asks() {
    let t0 = at(8, 0);
    let mut list: Vec<Task> = Vec::new();
    let (sid, _) = add_in(
        &mut list,
        "Focus on the AEO work every day",
        standing("r1"),
        t0,
    );

    for (i, ask) in [
        "Draft the Q1 invoice for Native",
        "Fix the login page bug",
        "Book flights to Lisbon",
        "Review Maya's pull request",
        "Write the hiring post",
    ]
    .iter()
    .enumerate()
    {
        let now = t0 + (i as i64 + 1) * 60_000;
        let (id, again) = tasks::add_in(&mut list, ask.to_string(), Source::User, None, now);
        assert!(!again, "{ask} is a new line");
        tasks::set_in(&mut list, &id, State::Doing, None, None, now, None, false).unwrap();
        tasks::set_in(
            &mut list,
            &id,
            State::Done,
            Some("sent"),
            None,
            now,
            None,
            false,
        )
        .unwrap();
    }

    // The agent runs it and marks it done: a run, and the line stays.
    tasks::set_in(
        &mut list,
        &sid,
        State::Done,
        Some("3 new AEO citations, 1 lost"),
        None,
        at(9, 5),
        None,
        false,
    )
    .unwrap();
    // The agent can't drop it.
    let refused = tasks::set_in(
        &mut list,
        &sid,
        State::Dropped,
        None,
        None,
        at(9, 6),
        None,
        false,
    );
    assert!(refused.unwrap_err().contains("standing job"));

    let line = list.iter().find(|t| t.id == sid).unwrap().clone();
    assert!(line.state.is_open(), "{:?}", line.state);
    let s = line.job.as_ref().unwrap().standing.as_ref().unwrap();
    assert_eq!(
        (s.runs, s.last_report.as_str()),
        (1, "3 new AEO citations, 1 lost")
    );
    assert_eq!(
        list.iter().filter(|t| t.state.is_open()).count(),
        1,
        "only it is open"
    );

    // Nothing else displaces or nags about it, days later.
    let later = at(9, 6) + 3 * DAY;
    let open: Vec<Task> = list.iter().filter(|t| t.state.is_open()).cloned().collect();
    assert!(
        keep_going::pick(&open, later).is_none(),
        "its routine runs it, not carry-ons"
    );
    assert!(!tasks::due_chase(&line, later), "never chased");
    assert!(tasks::overload(&open, later).is_none(), "not stale load");
    assert!(
        task_hygiene::picks(&open, &[], later).is_empty(),
        "never proposed for closing"
    );

    // Every turn carries it, with its last run.
    let ctx = context(
        &tz(),
        &open,
        &[routine(
            false,
            EVERY_DAY,
            json!([{ "at": at(9, 0), "outcome": "ran" }]),
        )],
        at(10, 0),
    );
    assert!(ctx.starts_with("Standing jobs"), "{ctx}");
    assert!(
        ctx.contains(&format!("- Focus on the AEO work every day ({sid}), every day at 9:00 AM: last ran today 9:05 AM: \"3 new AEO citations, 1 lost\"")),
        "{ctx}"
    );

    // The user's drop ends it, and hands back its routine to cancel.
    let (_, routine_id) = tasks::set_in(
        &mut list,
        &sid,
        State::Dropped,
        Some("Dropped by you"),
        None,
        later,
        None,
        true,
    )
    .unwrap();
    assert_eq!(routine_id.as_deref(), Some("r1"));
    assert!(!list.iter().any(|t| t.state.is_open()));
}

#[test]
fn a_missed_daily_run_gives_a_line() {
    let s = standing("r1");
    let none = json!([]);

    // Still inside its grace: not missed yet.
    assert!(missed(
        &tz(),
        &s,
        Some(&routine(true, EVERY_DAY, none.clone())),
        at(9, 20)
    )
    .is_none());

    let (due, why) = missed(
        &tz(),
        &s,
        Some(&routine(true, EVERY_DAY, none.clone())),
        at(10, 0),
    )
    .unwrap();
    assert_eq!(due, at(9, 0));
    assert_eq!(why, "its routine is paused");

    let (_, why) = missed(
        &tz(),
        &s,
        Some(&routine(false, EVERY_DAY, none.clone())),
        at(10, 0),
    )
    .unwrap();
    assert!(why.starts_with("it didn't run"), "{why}");

    let held = json!([{ "at": at(9, 0), "outcome": "held", "detail": "every account is out until 2:00 PM" }]);
    let (_, why) = missed(&tz(), &s, Some(&routine(false, EVERY_DAY, held)), at(10, 0)).unwrap();
    assert_eq!(
        why,
        "it was held for usage: every account is out until 2:00 PM"
    );

    let failed = json!([{ "at": at(9, 0), "outcome": "failed", "detail": "Sign in to Search Console again" }]);
    let (_, why) = missed(
        &tz(),
        &s,
        Some(&routine(false, EVERY_DAY, failed)),
        at(10, 0),
    )
    .unwrap();
    assert_eq!(why, "it failed: Sign in to Search Console again");

    // Ran, still running, reported by the agent, or not a day it runs: no line.
    let ran = json!([{ "at": at(9, 0), "outcome": "ran" }]);
    assert!(missed(&tz(), &s, Some(&routine(false, EVERY_DAY, ran)), at(10, 0)).is_none());
    let retrying = json!([{ "at": at(9, 0), "outcome": "retrying" }]);
    assert!(missed(
        &tz(),
        &s,
        Some(&routine(false, EVERY_DAY, retrying)),
        at(10, 0)
    )
    .is_none());
    let reported = Standing {
        last_run_at: at(9, 40),
        ..s.clone()
    };
    assert!(missed(
        &tz(),
        &reported,
        Some(&routine(false, EVERY_DAY, none.clone())),
        at(10, 0)
    )
    .is_none());
    // 9 Dec 2026 is a Wednesday (3): a Monday-only routine wasn't due.
    assert!(missed(
        &tz(),
        &s,
        Some(&routine(false, &[1], none.clone())),
        at(10, 0)
    )
    .is_none());
    // Yesterday's run is not today's.
    let yesterday = json!([{ "at": at(9, 0) - DAY, "outcome": "ran" }]);
    assert!(missed(
        &tz(),
        &s,
        Some(&routine(false, EVERY_DAY, yesterday)),
        at(10, 0)
    )
    .is_some());

    // Said once per missed run, in words.
    assert!(to_tell(&s, due));
    assert!(!to_tell(
        &Standing {
            missed_told: due,
            ..s.clone()
        },
        due
    ));
    assert_eq!(
        missed_line("SEO", "Focus on the AEO work", "every day at 9:00 AM", "its routine is paused"),
        "Missed today: SEO's standing job \"Focus on the AEO work\" (every day at 9:00 AM): its routine is paused. It stays on the list and runs again next time; say \"run it now\" to catch up."
    );

    // And the turn's context says it too.
    let mut list = Vec::new();
    add_in(
        &mut list,
        "Focus on the AEO work every day",
        s.clone(),
        at(8, 0),
    );
    let ctx = context(&tz(), &list, &[routine(true, EVERY_DAY, none)], at(10, 0));
    assert!(ctx.contains("missed today: its routine is paused"), "{ctx}");
}

#[test]
fn every_day_asks_read_as_routines() {
    assert_eq!(
        parse_ask("Focus on this AEO thing every day").as_deref(),
        Some("every day at 9:00")
    );
    assert_eq!(
        parse_ask("Check rankings daily at 7am").as_deref(),
        Some("every day at 7am")
    );
    assert_eq!(
        parse_ask("every morning at 8:30 send me the brief").as_deref(),
        Some("every day at 8:30")
    );
    assert_eq!(
        parse_ask("Do the report weekly").as_deref(),
        Some("every monday at 9:00")
    );
    assert_eq!(
        parse_ask("Every Friday at 4pm, sum up the week").as_deref(),
        Some("every friday at 4pm")
    );
    assert_eq!(
        parse_ask("Every weekday clear the inbox").as_deref(),
        Some("every weekday at 9:00")
    );
    assert_eq!(parse_ask("Fix the login bug today"), None);
    assert_eq!(parse_ask("I check everyday stuff"), None);
}

#[test]
fn a_like_standing_ask_is_kept_not_doubled_and_context_is_capped() {
    let mut list = Vec::new();
    let (a, _) = add_in(
        &mut list,
        "Focus on the AEO work every day",
        standing("r1"),
        at(8, 0),
    );
    let (b, again) = add_in(
        &mut list,
        "Focus on the AEO work every day please",
        standing("r2"),
        at(8, 1),
    );
    assert_eq!((a.as_str(), again), (b.as_str(), true));
    assert_eq!(list.len(), 1);

    assert_eq!(
        context(&tz(), &[], &[], at(10, 0)),
        "",
        "no standing jobs, no block"
    );

    let mut many = Vec::new();
    for i in 0..30 {
        add_in(
            &mut many,
            &format!("Watch site{i} rankings"),
            standing("r1"),
            at(8, 0),
        );
    }
    let ctx = context(&tz(), &many, &[], at(10, 0));
    assert!(
        ctx.chars().count() <= CONTEXT_CAP,
        "{}",
        ctx.chars().count()
    );
    assert!(ctx.contains("more standing: `tasks list`"), "{ctx}");
}

#[test]
fn only_the_users_own_ask_starts_a_standing_job() {
    // run_add reads the turn's asker; a turn the user didn't start is refused
    // before any routine is made.
    let src = include_str!("tasks.rs");
    let body = &src[src.find("pub fn run_add").unwrap()..];
    let check = body
        .find("if source != Source::User {\n            return Err(super::standing::NOT_USERS.into());")
        .expect("the user-only check");
    let start = body
        .find("super::standing::start(&caller.id, title, Some(every))")
        .expect("the start");
    assert!(check < start, "checked before it starts");
}

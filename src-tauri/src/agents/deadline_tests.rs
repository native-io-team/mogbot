use super::*;
use chrono::NaiveDate;

fn at(h: u32, m: u32) -> NaiveDateTime {
    NaiveDate::from_ymd_opt(2026, 11, 30)
        .unwrap()
        .and_hms_opt(h, m, 0)
        .unwrap()
}

fn src(file: &str) -> String {
    let raw = std::fs::read_to_string(format!("{}/src/agents/{file}", env!("CARGO_MANIFEST_DIR")))
        .unwrap();
    raw.split_whitespace().collect::<Vec<_>>().join(" ")
}

fn job(set_at: i64, due_at: i64) -> Job {
    Job {
        deadline: true,
        set_at,
        scope_at: set_at,
        due_at,
        ..Job::default()
    }
}

/// Two counts two hours apart: 90 rows, then 60: 15 an hour, 4 hours to go.
fn sized(j: &mut Job, now: i64) {
    apply_counts(j, 90, 122, "rows", now - 2 * 3_600_000);
    apply_counts(j, 60, 122, "rows", now);
}

/* 1. the time is recorded whenever the user gives one */

#[test]
fn a_time_the_user_gives_is_read_from_their_words() {
    let now = at(15, 0);
    for (words, want) in [
        ("Maverick by 5pm", at(17, 0)),
        ("have it by 5:30 PM please", at(17, 30)),
        ("by 17:00", at(17, 0)),
        ("I need it before 6 p.m.", at(18, 0)),
        ("by noon", at(12, 0) + Duration::days(1)),
        ("in 2 hours", at(17, 0)),
        ("back in an hour", at(16, 0)),
        ("in half an hour", at(15, 30)),
        ("in 45 minutes", at(15, 45)),
        ("tonight", at(21, 0)),
        ("done by tomorrow morning", at(9, 0) + Duration::days(1)),
        ("by tomorrow", at(17, 0) + Duration::days(1)),
        ("tomorrow at 3pm", at(15, 0) + Duration::days(1)),
        ("by end of day", at(17, 0)),
        ("by 9am", at(9, 0) + Duration::days(1)),
    ] {
        assert_eq!(parse_due(words, now), Some(want), "{words}");
    }
}

#[test]
fn words_that_are_not_a_time_give_none() {
    let now = at(15, 0);
    for words in [
        "by the way, how is it going",
        "I was there at 5pm yesterday",
        "by 5",
        "in the middle of it",
        "keep going",
        "in 2 apples",
    ] {
        assert_eq!(parse_due(words, now), None, "{words}");
    }
    // Past 9 PM "tonight" is the last minutes of the night; past those, none.
    assert_eq!(parse_due("tonight", at(22, 0)), Some(at(23, 59)));
    assert_eq!(
        parse_due(
            "tonight",
            NaiveDate::from_ymd_opt(2026, 11, 30)
                .unwrap()
                .and_hms_opt(23, 59, 30)
                .unwrap()
        ),
        None
    );
}

#[test]
fn a_given_time_becomes_the_jobs_deadline_and_starts_its_marks_over() {
    let mut j = Job {
        warned_at: 5,
        due_posted_at: 6,
        miss_told_for: 7,
        stalled: Some(tasks::Stall::NoProgress),
        ..Job::default()
    };
    apply_due(&mut j, 9_000, 1_000);
    assert!(j.deadline);
    assert_eq!((j.due_at, j.set_at, j.scope_at), (9_000, 1_000, 1_000));
    assert_eq!((j.warned_at, j.due_posted_at, j.miss_told_for), (0, 0, 0));
    assert!(j.stalled.is_none());
}

#[test]
fn a_time_given_before_the_line_exists_is_kept_for_the_line_the_agent_makes() {
    let k = src("deadline.rs");
    assert!(k.contains("PENDING .lock()") || k.contains("PENDING.lock()"));
    assert!(k.contains("take_pending(agent_id: &str, id: &str, now: i64)"));
    assert!(
        src("tasks.rs").contains("super::deadline::take_pending(&caller.id, &id, store::now_ms())")
    );
}

#[test]
fn the_users_typed_words_reach_the_recorder() {
    let inbox = src("runner/inbox.rs");
    assert!(inbox.contains("crate::agents::deadline::user_said(app, agent_id, words)"));
}

/* 2. a changed scope re-forecasts; a forecast past the time is said at once */

#[test]
fn a_new_word_makes_the_forecast_stale_until_a_newer_one() {
    let mut j = job(1_000, 100_000);
    assert!(needs_forecast(&j), "no forecast yet");
    apply_forecast(&mut j, 30, 2_000);
    assert!(!needs_forecast(&j));
    apply_scope(&mut j, 3_000);
    assert!(needs_forecast(&j), "the user spoke after the forecast");
    apply_forecast(&mut j, 30, 4_000);
    assert!(!needs_forecast(&j));
    // A job with no deadline never asks for one.
    let mut plain = Job::default();
    apply_scope(&mut plain, 3_000);
    assert_eq!(plain.scope_at, 0);
    assert!(!needs_forecast(&plain));
}

#[test]
fn a_forecast_past_the_deadline_is_a_wont_make_card_once() {
    let mut j = job(0, 10 * 60_000);
    apply_forecast(&mut j, 30, 60_000);
    assert_eq!(marks(&j, 61_000), vec![Mark::WontMake]);
    settle(&mut j, &[Mark::WontMake], 61_000);
    assert!(marks(&j, 62_000).is_empty(), "told once for that forecast");
    // A newer forecast that still misses is told again.
    apply_forecast(&mut j, 45, 120_000);
    assert_eq!(marks(&j, 121_000), vec![Mark::WontMake]);
    // A forecast inside the deadline says nothing.
    let mut ok = job(0, 60 * 60_000);
    apply_forecast(&mut ok, 10, 60_000);
    assert!(marks(&ok, 61_000).is_empty());
}

#[test]
fn the_time_comes_from_the_agents_counts_through_task_update_never_its_own_say_so() {
    let t = src("tasks.rs");
    assert!(t.contains("\"open_count\""));
    assert!(t.contains("\"total_count\""));
    assert!(t.contains("\"move_to_forecast\""));
    assert!(!t.contains("\"forecast_in_minutes\": {"));
    assert!(t.contains("super::deadline::from_update(&caller.id, id, args, store::now_ms())"));
    assert!(src("deadline.rs").contains("A time you state isn't recorded"));
}
#[test]
fn the_briefing_tells_the_agent_to_re_forecast_first() {
    let now = 1_000_000;
    let mut t = tasks_task("t1", "Maverick");
    let mut j = job(now - 100, now + 60 * 60_000);
    t.job = Some(j.clone());
    let text = section(&[t.clone()], now).unwrap();
    assert!(text.contains("COUNT NOW"), "{text}");
    apply_forecast(&mut j, 20, now);
    t.job = Some(j);
    let text = section(&[t], now + 1).unwrap();
    assert!(!text.contains("COUNT NOW"), "{text}");
}

/* 3. cards at 25% left and at the deadline, no turn */

#[test]
fn a_quarter_of_the_time_given_before_the_deadline_is_the_warning() {
    // 2 hours given at 15:00 for 17:00: the mark is 16:30.
    let (set, due) = (900 * 60_000, 1_020 * 60_000);
    let j = job(set, due);
    assert_eq!(warn_at(&j), due - 30 * 60_000);
    assert!(marks(&j, warn_at(&j) - 1).is_empty());
    assert_eq!(marks(&j, warn_at(&j)), vec![Mark::Warn]);
    assert_eq!(marks(&j, due - 1), vec![Mark::Warn]);
}

#[test]
fn the_deadline_itself_posts_once_and_a_miss_is_never_left_for_the_user_to_ask() {
    let (set, due) = (0, 120 * 60_000);
    let mut j = job(set, due);
    assert_eq!(marks(&j, due), vec![Mark::Due]);
    // Hours later, nobody asked: still it comes.
    assert_eq!(marks(&j, due + 9 * 3_600_000), vec![Mark::Due]);
    settle(&mut j, &[Mark::Due], due);
    assert!(marks(&j, due + 1).is_empty(), "once");
    // The warning never follows the deadline's own card.
    let mut late = job(set, due);
    settle(&mut late, &[Mark::Due], due);
    late.warned_at = 0;
    assert!(marks(&late, due + 5).is_empty());
    // The warning once sent is not sent twice.
    let mut w = job(set, due);
    settle(&mut w, &[Mark::Warn], due - 1);
    assert!(marks(&w, due - 1).is_empty());
}

#[test]
fn the_deadline_card_covers_a_miss_so_a_wont_make_never_doubles_it() {
    let mut j = job(0, 60_000);
    apply_forecast(&mut j, 90, 10_000);
    assert_eq!(marks(&j, 61_000), vec![Mark::Due]);
}

#[test]
fn a_job_without_a_given_time_gets_no_cards() {
    let j = Job {
        due_at: 1_000,
        ..Job::default()
    };
    assert!(marks(&j, 9_999_999).is_empty());
}

#[test]
fn the_card_says_not_done_with_a_time_that_shows_its_basis_or_that_it_is_not_sized() {
    let now = 15 * 3_600_000;
    let j = job(now - 3_600_000, now + 3_600_000);
    let none = card_text(Mark::Due, "Maverick", &j, now);
    assert!(none.contains("Not done"), "{none}");
    assert!(none.contains("Not sized yet; count by"), "{none}");
    assert!(!none.contains("Honest time"), "{none}");
    let mut f = j.clone();
    sized(&mut f, now);
    let said = card_text(Mark::Warn, "Maverick", &f, now);
    assert!(said.contains("Honest time:"), "{said}");
    assert!(said.contains("Basis: 60 rows open, 15 per hour"), "{said}");
    assert!(said.contains("Not done yet"), "{said}");
    let miss = card_text(Mark::WontMake, "Maverick", &f, now);
    assert!(miss.contains("won’t make"), "{miss}");
}
#[test]
fn the_card_carries_three_buttons_and_valid_blocks() {
    let now = 15 * 3_600_000;
    let mut j = job(now - 3_600_000, now + 3_600_000);
    sized(&mut j, now);
    let opts = card_options("Maverick", &j, now);
    let labels: Vec<&str> = opts.iter().map(|o| o["label"].as_str().unwrap()).collect();
    assert_eq!(labels, ["Keep going", "Done", "Stop"]);
    let keep = opts[0]["reply"].as_str().unwrap();
    assert!(keep.contains("by "), "{keep}");
    assert!(super::super::keep_going::says_keep_going(keep));
    assert!(super::super::keep_going::names_task(keep, "Maverick"));
    let text = card_text(Mark::Due, "Maverick", &j, now);
    assert!(card_blocks(&text, opts).is_some());
}
#[test]
fn a_finished_job_gets_a_done_line_not_a_not_done_card() {
    let j = job(0, 100_000);
    assert!(done_line("Maverick", &j, 90_000, 100_000).contains("was done before"));
    assert!(done_line("Maverick", &j, 130_000, 140_000).contains("was done after"));
    let k = src("deadline.rs");
    assert!(k.contains("let line = done_line(&t.title, &job, t.updated_at, now)"));
}

#[test]
fn the_cards_come_from_the_schedule_tick_with_no_model_turn() {
    assert!(src("schedule.rs").contains("super::deadline::tick(app);"));
    let k = src("deadline.rs");
    // Marks are written to the job before the card goes out.
    let settle_at = k
        .find("tasks::update_job(&agent.id, &t.id, |j| settle(j, &due, now))")
        .unwrap();
    let post_at = k
        .find("post(app, &agent.id, &t.title, &job, *m, now)")
        .unwrap();
    assert!(settle_at < post_at);
    // The tick itself never waits on quiet hours: only the nudge turn does.
    let tick = &k[k.find("pub fn tick").unwrap()..];
    assert!(tick.contains("may_wake(&agent.id)"));
    assert!(!tick[..tick.find("for m in &due").unwrap()].contains("holding_now"));
}

/* 4. the deadline stays in the briefing until the line closes */

fn tasks_task(id: &str, title: &str) -> Task {
    serde_json::from_value(serde_json::json!({
        "id": id, "title": title, "source": "user", "state": "doing",
        "createdAt": 0, "updatedAt": 0
    }))
    .unwrap()
}

#[test]
fn an_open_deadline_is_in_the_agents_briefing_and_a_plain_job_is_not() {
    let now = 5_000_000;
    let mut with = tasks_task("a1", "Maverick");
    with.job = Some(job(now - 1_000, now + 7_200_000));
    let mut plain = tasks_task("b2", "Other");
    plain.job = Some(Job::default());
    let text = section(&[with.clone(), plain], now).unwrap();
    assert!(text.contains("[a1] Maverick"), "{text}");
    assert!(!text.contains("Other"), "{text}");
    assert!(text.contains("due "), "{text}");
    assert!(section(&[tasks_task("c3", "No job")], now).is_none());
}

#[test]
fn a_passed_deadline_stays_in_the_briefing_until_closed() {
    let now = 5_000_000;
    let mut t = tasks_task("a1", "Maverick");
    t.job = Some(job(0, now - 60_000));
    assert!(section(&[t], now).unwrap().contains("PASSED"));
}

#[test]
fn the_briefing_and_the_chiefs_team_view_both_carry_it() {
    assert!(src("tasks.rs").contains("super::deadline::section(&open, now)"));
    assert!(src("runner/prompt.rs").contains("crate::agents::deadline::team_section("));
}

#[test]
fn only_lines_that_still_need_the_app_are_scanned() {
    let k = src("tasks.rs");
    assert!(k.contains("j.deadline && (t.state.is_open()"));
}

/* 5. a promised time needs a basis */

#[test]
fn with_no_count_the_only_honest_answer_is_not_sized_yet() {
    let now = 15 * 3_600_000;
    let j = job(now - 1_000, now + 7_200_000);
    let line = basis_line(&j, now);
    assert!(line.starts_with("Not sized yet; count by "), "{line}");
    assert_eq!(j.forecast_set_at, 0);
    assert!(!honest_line(&j, now).contains("Honest time"));
}

#[test]
fn a_first_count_gives_the_count_and_no_time() {
    let now = 15 * 3_600_000;
    let mut j = job(now - 1_000, now + 7_200_000);
    apply_counts(&mut j, 90, 122, "rows", now);
    assert_eq!((j.forecast_at, j.forecast_set_at), (0, 0));
    let line = basis_line(&j, now);
    assert!(
        line.contains("90 rows open; no rate measured yet, so no time"),
        "{line}"
    );
    assert!(line.contains("Count again by"), "{line}");
}

#[test]
fn two_counts_give_the_measured_rate_and_a_time_that_is_the_sum() {
    let now = 20 * 3_600_000;
    let mut j = job(now - 3 * 3_600_000, now + 3_600_000);
    sized(&mut j, now);
    assert_eq!(rate(&j, now), Some(15.0));
    assert_eq!(j.forecast_at, now + 4 * 3_600_000, "60 open at 15 an hour");
    assert_eq!(j.forecast_set_at, now);
    let line = basis_line(&j, now);
    assert_eq!(
        line,
        "60 rows open, 15 per hour closed over the last 2h 00m, so about 4 h."
    );
}

#[test]
fn no_progress_or_counts_too_close_or_too_old_make_no_rate() {
    let now = 20 * 3_600_000;
    let mut flat = job(0, now);
    apply_counts(&mut flat, 60, 122, "rows", now - 3_600_000);
    apply_counts(&mut flat, 60, 122, "rows", now);
    assert_eq!(rate(&flat, now), None, "nothing closed");
    assert_eq!(flat.forecast_set_at, 0);
    let mut close = job(0, now);
    apply_counts(&mut close, 90, 122, "rows", now - 5 * 60_000);
    apply_counts(&mut close, 60, 122, "rows", now);
    assert_eq!(rate(&close, now), None, "five minutes apart says nothing");
    let mut old = job(0, now);
    apply_counts(&mut old, 90, 122, "rows", now - 5 * 3_600_000);
    apply_counts(&mut old, 60, 122, "rows", now - 4 * 3_600_000);
    assert_eq!(rate(&old, now), None, "outside the last three hours");
}

#[test]
fn a_time_the_agent_states_is_not_taken() {
    let mut j = job(0, 100);
    j.forecast_at = 0;
    assert_eq!(j.forecast_set_at, 0);
    // The only writer of a forecast from the agent's side is the count.
    let k = src("deadline.rs");
    assert!(k.contains("pub fn from_update"));
    assert!(!k.contains("pub fn forecast("));
}

#[test]
fn a_zero_open_count_is_done_work_at_once() {
    let now = 5_000_000;
    let mut j = job(0, now + 1);
    apply_counts(&mut j, 0, 27, "screens", now);
    assert_eq!(j.forecast_at, now);
}

/* 6. every status leads with the number for the thing asked for */

#[test]
fn the_number_for_what_was_asked_for_leads_the_card() {
    let now = 15 * 3_600_000;
    let mut j = job(now - 3_600_000, now + 3_600_000);
    apply_counts(&mut j, 26, 27, "screens matching the prototype", now);
    assert_eq!(
        lead_line(&j).as_deref(),
        Some("Screens matching the prototype: 1 of 27.")
    );
    let card = card_text(Mark::Warn, "Maverick", &j, now);
    assert!(
        card.starts_with("Screens matching the prototype: 1 of 27. "),
        "{card}"
    );
    assert_eq!(lead_line(&job(0, 1)), None, "no count, no number");
}

#[test]
fn the_agent_and_the_chief_are_told_to_lead_every_status_with_it() {
    let now = 5_000_000;
    let mut t = tasks_task("a1", "Maverick");
    let mut j = job(0, now + 3_600_000);
    apply_counts(&mut j, 26, 27, "screens matching the prototype", now);
    t.job = Some(j);
    let text = section(&[t], now).unwrap();
    assert!(
        text.contains("Lead every status with: Screens matching the prototype: 1 of 27."),
        "{text}"
    );
    assert!(text.contains("before any process check"), "{text}");
    let k = src("deadline.rs");
    assert!(k.contains(
        "Every status leads with the number for what they asked for, before any process check"
    ));
    assert!(k.contains("Lead the status with the number for what they asked for (N of M), before any process check"));
}

/* 7. moving a time says the old time, the new one and why */

#[test]
fn a_move_needs_a_measured_rate_a_late_pace_and_a_reason() {
    let now = 20 * 3_600_000;
    let mut j = job(now - 3 * 3_600_000, now + 3_600_000);
    assert!(
        move_to_forecast(&mut j, "more rows", now).is_err(),
        "no count"
    );
    sized(&mut j, now); // pace gives now + 4h, past the deadline
    assert!(move_to_forecast(&mut j, "  ", now).is_err(), "no reason");
    let mut fits = job(now - 3 * 3_600_000, now + 6 * 3_600_000);
    sized(&mut fits, now);
    assert!(move_to_forecast(&mut fits, "x", now).is_err(), "pace fits");
    let mut plain = Job::default();
    assert!(
        move_to_forecast(&mut plain, "x", now).is_err(),
        "no deadline"
    );
}

#[test]
fn a_move_takes_the_counted_time_and_keeps_the_old_one_and_the_reason() {
    let now = 20 * 3_600_000;
    let old = now + 3_600_000;
    let mut j = job(now - 3 * 3_600_000, old);
    sized(&mut j, now);
    j.warned_at = 5;
    move_to_forecast(&mut j, "122 rows were only counted at 23:49", now).unwrap();
    assert_eq!(
        j.due_at,
        now + 4 * 3_600_000,
        "the time the counts give, not a chosen one"
    );
    let m = j.moved.clone().unwrap();
    assert_eq!((m.from, m.to), (old, j.due_at));
    assert_eq!(j.warned_at, 0, "its marks start over");
    let line = moved_line("Maverick", &m, now);
    assert!(line.contains("was "), "{line}");
    assert!(line.contains(", now "), "{line}");
    assert!(
        line.contains("Why: 122 rows were only counted at 23:49"),
        "{line}"
    );
}

#[test]
fn a_moved_time_is_posted_before_anything_else_and_cleared_so_it_posts_once() {
    let k = src("deadline.rs");
    let clear = k
        .find("tasks::update_job(&agent.id, &t.id, |j| j.moved = None)")
        .unwrap();
    let post = k.find("moved_line(&t.title, &m, now)").unwrap();
    assert!(clear < post);
    assert!(k.contains("MessageKind::Agent, moved_line(&t.title, &m, now)"));
    // A new time from the user is told the same way.
    assert!(k.contains("why: \"you gave a new time.\".into()"));
}

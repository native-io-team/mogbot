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
    j.paced = 50;
    apply_forecast(&mut j, 30, 60_000);
    assert_eq!(marks(&j, 61_000), vec![Mark::WontMake]);
    settle(&mut j, &[Mark::WontMake], 61_000);
    assert!(marks(&j, 62_000).is_empty(), "told once for that forecast");
    // A newer forecast that still misses is told again.
    apply_forecast(&mut j, 45, 120_000);
    assert_eq!(marks(&j, 121_000), vec![Mark::WontMake]);
    // A forecast inside the deadline says nothing.
    let mut ok = job(0, 60 * 60_000);
    ok.paced = 50;
    apply_forecast(&mut ok, 10, 60_000);
    assert!(marks(&ok, 61_000).is_empty());
}

#[test]
fn the_time_comes_from_the_agents_counts_through_task_update_never_its_own_say_so() {
    let t = src("tasks.rs");
    assert!(t.contains("\"open_count\""));
    assert!(t.contains("\"total_count\""));
    assert!(
        !t.contains("\"move_to_forecast\""),
        "the agent can't move the user's time"
    );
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
    let mut j = job(set, due);
    j.paced = 50;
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
    w.paced = 50;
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
    assert!(
        said.contains("Basis: 60 left of 122 rows, 15 per hour"),
        "{said}"
    );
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
        line.contains("90 left of 122 rows; no rate measured yet, so no time"),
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
        "60 left of 122 rows, 15 per hour closed over the last 2h 00m, so about 4 h."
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

/* 8. the early pace check: 10% into the time, a miss acts at once */

/// 10 hours given: the early mark is one hour in. Two counts, 90 then 60 two
/// hours apart, give 15 an hour; 60 left needs 4 hours.
fn early_job(due_hours: i64) -> (Job, i64) {
    let set = 20 * 3_600_000;
    let due = set + due_hours * 3_600_000;
    let mut j = job(set, due);
    let now = set + 3_600_000;
    sized(&mut j, now);
    (j, now)
}

#[test]
fn the_early_check_is_at_ten_percent_of_the_time_given() {
    let (set, due) = (0, 10 * 3_600_000);
    let j = job(set, due);
    assert_eq!(early_mark(&j), 3_600_000);
    assert!(marks(&j, early_mark(&j) - 1).is_empty());
    assert_eq!(marks(&j, early_mark(&j)), vec![Mark::Pace(10)]);
    let mut done = j.clone();
    settle(&mut done, &[Mark::Pace(10)], early_mark(&j));
    assert!(marks(&done, early_mark(&j) + 1).is_empty(), "once");
    let mut moved = j.clone();
    apply_due(&mut moved, due, 5);
    assert_eq!(
        moved.paced, 0,
        "a time the user gives starts the check over"
    );
}

#[test]
fn a_projected_miss_wakes_the_chief_with_the_managers_steps() {
    let (mut j, now) = early_job(2);
    j.due_at = now + 90 * 60_000;
    let miss = projected_miss(&j, now).unwrap();
    let text = manager_prompt(
        "Maverick Layout Dev",
        "Match the prototype",
        &j,
        miss,
        now,
        false,
    );
    let due = when_label(j.due_at, now);
    for step in [
        "Re-forecast from the measured pace only",
        "Name the bottleneck",
        "do whatever it takes to hit",
        "Split the work so it runs in parallel, and put more agents on it wherever the pieces don't touch the same files",
        "Push Maverick Layout Dev harder",
        "Before adding work, check forecast_usage",
        "If the added work won't fit before the refill, don't add it: ask with deadline_ask (step 8), use_more set to what it needs",
        "Ask the user only for what only they can give, early, at this check",
        "a block that is theirs (an OK, a login), or a scope cut",
        "Never cut scope yourself: a cut is their call, so it is a button on the card (step 8), not a step",
        "call deadline_ask now, once, with the reason and the numbers",
        "Done means checked: the goal closes only at 122 of 122 with a result card holding the proof",
        "Never move it; only the user does, by typing a new time",
    ] {
        assert!(text.contains(step), "{step}: {text}");
    }
    assert!(
        text.contains(&format!(
            "Off pace for {due}: projected {}. On it: <what you changed>.",
            when_label(miss, now)
        )),
        "{text}"
    );
    assert!(
        !text.contains("Cut scope the goal doesn't need"),
        "a cut is the user's call"
    );
    assert!(text.contains("60 left of 122 rows"), "{text}");
    let tick = src("deadline.rs");
    assert!(tick.contains("let save = super::usage_plan::mode().0 == super::usage_plan::Mode::Save && !job.spend_ok; let mut text = manager_prompt(&agent.name, &t.title, &job, miss_at, now, save); if job.team_time { text.insert_str(0, TEAM_TIME_NOTE); }"));
    assert!(tick.contains("super::runner::enqueue(app, &chief, text, super::runner::From::App)"));
    assert!(tick.contains("matches!(m, Mark::Pace(_) | Mark::Warn)"));
}

#[test]
fn a_projected_miss_wakes_the_chief_even_when_the_owner_is_busy_but_not_in_quiet_hours() {
    let t = src("deadline.rs");
    assert!(t.contains("fn may_wake_chief() -> bool { !super::quiet::holding_now() }"));
    assert!(t.contains(
        "let chief = chief_id() .filter(|_| chief_hears_miss(&job, checked, miss.is_some()) && may_wake_chief());"
    ));
}

#[test]
fn save_my_limits_still_wakes_the_chief_but_it_adds_no_agents_and_asks_about_usage() {
    let (j, now) = off_pace();
    let miss = projected_miss(&j, now).unwrap();
    let save = manager_prompt("A", "T", &j, miss, now, true);
    assert!(
        save.contains("The user chose Save my limits: add no agents and start no extra work. Ask instead, now, with deadline_ask (step 8), use_more set to what forecast_usage says hitting it needs."),
        "{save}"
    );
    let normal = manager_prompt("A", "T", &j, miss, now, false);
    assert!(!normal.contains("add no agents"), "{normal}");
    // Save is no longer silence: the wake check doesn't read the usage mode.
    let t = src("deadline.rs");
    let wake = &t[t.find("fn may_wake_chief()").unwrap()..];
    let wake = &wake[..wake.find('}').unwrap()];
    assert!(!wake.contains("Mode::Save"), "{wake}");
}

#[test]
fn a_job_on_pace_stays_quiet_at_the_early_check() {
    // 10 hours given: 4 hours of work fits.
    let (j, now) = early_job(10);
    assert_eq!(projected_miss(&j, now), None);
    assert_eq!(marks(&j, now), vec![Mark::Pace(10)], "the check runs");
    assert_eq!(says(Mark::Pace(10), false, true, false), Says::Line);
    assert_eq!(says(Mark::Pace(10), false, false, false), Says::Nothing);
    // No count, no rate: nothing to project, so nothing to move.
    let blank = job(0, 10 * 3_600_000);
    assert_eq!(projected_miss(&blank, 3_600_000), None);
}

#[test]
fn the_manager_prompt_refuses_an_agent_for_work_that_clashes_in_the_same_files() {
    let (j, now) = early_job(1);
    let text = manager_prompt("A", "T", &j, now + 4 * 3_600_000, now, false);
    assert!(
        text.contains("If two pieces would touch the same files, don't add an agent for them"),
        "{text}"
    );
}

/* 9. the card is plain buttons; a time given to the Chief lands on the agent's line */

#[test]
fn the_deadline_card_is_plain_buttons_with_no_heading_and_no_other_row() {
    let now = 15 * 3_600_000;
    let j = job(now - 3_600_000, now + 3_600_000);
    let blocks = card_blocks("x", card_options("Maverick", &j, now)).unwrap();
    let c = &blocks["items"][0];
    assert_eq!(c["kind"], "choices");
    assert_eq!(c["bare"], true);
    assert!(c.get("question").is_none(), "{c}");
    assert!(src("deadline.rs").contains("\"bare\": true"));
}

#[test]
fn a_time_given_to_the_chief_about_one_named_agent_lands_on_that_agents_line() {
    let mut t = tasks_task("t9", "Match the prototype");
    t.job = Some(Job::default());
    let named = vec![
        (
            "a1".to_string(),
            "Maverick Layout Dev".to_string(),
            vec![t.clone()],
        ),
        (
            "a2".to_string(),
            "Native Builder".to_string(),
            vec![tasks_task("t2", "Other")],
        ),
    ];
    let got = pick_foreign("Maverick Layout Dev needs this by 5pm", &named).unwrap();
    assert_eq!((got.0.as_str(), got.2.id.as_str()), ("a1", "t9"));
    // Two agents named, or none, or an agent with no job line: no guess.
    assert!(pick_foreign("Maverick Layout Dev and Native Builder by 5pm", &named).is_none());
    assert!(pick_foreign("get it done by 5pm", &named).is_none());
    assert!(pick_foreign("Native Builder by 5pm", &named).is_none());
    assert!(src("deadline.rs")
        .contains("if let Some((owner, owner_name, task)) = foreign_line(agent_id, text)"));
}

/* 10. the Chief as a manager: pace checks at 10, 25, 50 and 75% */

#[test]
fn the_pace_is_checked_at_ten_twenty_five_and_fifty_percent_and_the_card_at_seventy_five() {
    // 10 hours given: checks at 1h, 2h30, 5h; the warning card at 7h30.
    let (set, due) = (0, 10 * 3_600_000);
    let mut j = job(set, due);
    assert_eq!(PACE_CHECKS, [10, 25, 50]);
    assert_eq!(pace_mark(&j, 25), 9_000_000);
    assert_eq!(pace_mark(&j, 50), 18_000_000);
    assert_eq!(marks(&j, 3_600_000), vec![Mark::Pace(10)]);
    settle(&mut j, &[Mark::Pace(10)], 3_600_000);
    assert!(marks(&j, 9_000_000 - 1).is_empty());
    assert_eq!(marks(&j, 9_000_000), vec![Mark::Pace(25)]);
    settle(&mut j, &[Mark::Pace(25)], 9_000_000);
    assert_eq!(marks(&j, 18_000_000), vec![Mark::Pace(50)]);
    settle(&mut j, &[Mark::Pace(50)], 18_000_000);
    assert!(marks(&j, 18_000_001).is_empty(), "each once");
    assert_eq!(marks(&j, warn_at(&j)), vec![Mark::Warn], "75% is the card");
    // A late tick runs the latest check once, never a pile, and none after 75%.
    let fresh = job(set, due);
    assert_eq!(marks(&fresh, 20_000_000), vec![Mark::Pace(50)]);
    assert_eq!(marks(&fresh, warn_at(&fresh)), vec![Mark::Warn]);
}

#[test]
fn on_pace_at_a_check_is_one_quiet_line_and_no_turn() {
    // 10 hours given, 25% in, 4 hours of counted work: on pace.
    let set = 20 * 3_600_000;
    let now = set + 9_000_000;
    let mut j = job(set, set + 10 * 3_600_000);
    j.paced = 10;
    sized(&mut j, now);
    assert_eq!(projected_miss(&j, now), None);
    assert_eq!(marks(&j, now), vec![Mark::Pace(25)]);
    let line = card_text(Mark::Pace(25), "Match the prototype", &j, now);
    assert!(
        line.starts_with("Rows: 62 of 122."),
        "the number leads: {line}"
    );
    assert!(line.contains("60 left of 122 rows"), "{line}");
    assert!(line.contains("is 25% into its time. On pace for"), "{line}");
    // The line is a note, and the Chief is woken only on a miss.
    assert_eq!(says(Mark::Pace(25), false, true, true), Says::Line);
    let t = src("deadline.rs");
    assert!(t.contains("Says::Line => { let line = card_text(*m, &t.title, &job, now); let msg = super::runner::new_message(&agent.id, MessageKind::Note, line);"));
    assert!(t.contains("if let (Some(miss_at), Some(chief)) = (miss, chief) {"));
}

#[test]
fn a_goal_handed_off_with_no_time_gets_a_check_in_from_the_chief() {
    let line = follow_up_line("Maverick Layout Dev");
    assert!(
        line.contains("set a check-in for it now with schedule_check_in"),
        "{line}"
    );
    assert!(
        line.contains("Maverick Layout Dev's first result"),
        "{line}"
    );
    assert!(
        line.contains("follow it up until it's done or the user drops it"),
        "{line}"
    );
    let d = src("deadline.rs");
    // Only the Chief, only with no time on the line or in the message.
    assert!(d.contains("if !is_main { return String::new(); }"));
    assert!(d.contains(".is_some_and(|j| j.deadline) || local_at(store::now_ms()).is_some_and(|now| parse_due(body, now).is_some());"));
    let m = src("mcp.rs");
    assert!(m.contains(
        "let follow = super::deadline::check_in_hint(caller.is_main, &target.id, &ask_id, body);"
    ));
    assert!(m.contains("don't wait for it.{plan}{dup}{follow}\""));
}

/* 11. the user's time stays the target; only their word moves it */

/// 2 hours given, 12 minutes in (10%); the counted pace says 4 more hours.
fn off_pace() -> (Job, i64) {
    let (mut j, now) = early_job(2);
    j.set_at = now - 12 * 60_000;
    j.due_at = j.set_at + 2 * 3_600_000;
    (j, now)
}

#[test]
fn a_miss_at_a_pace_check_leaves_the_users_time_untouched() {
    let (mut j, now) = off_pace();
    let target = j.due_at;
    assert_eq!(projected_miss(&j, now), Some(now + 4 * 3_600_000));
    assert_eq!(
        marks(&j, now),
        vec![Mark::Pace(10)],
        "one card, not a second won't-make"
    );
    settle(&mut j, &[Mark::Pace(10)], now);
    assert_eq!(j.due_at, target, "the user's time stays the target");
    assert_eq!(j.miss_told_for, j.forecast_set_at, "told once");
    assert!(marks(&j, now + 1).is_empty());
    let d = src("deadline.rs");
    assert!(
        !d.contains("fn move_to_forecast"),
        "nothing moves it on its own"
    );
    assert!(
        !d.contains("job.due_at = job.forecast_at"),
        "never to the projection"
    );
}

#[test]
fn a_miss_says_off_pace_against_the_users_time_with_the_count_and_rate() {
    let (j, now) = off_pace();
    let text = card_text(Mark::Pace(10), "Maverick", &j, now);
    let due = when_label(j.due_at, now);
    let proj = when_label(now + 4 * 3_600_000, now);
    assert!(
        text.contains(&format!("Off pace for {due}: projected {proj} (60 left of 122, 15 per hour over the last 2h 00m).")),
        "{text}"
    );
    assert!(
        text.starts_with("Rows: 62 of 122."),
        "the number leads: {text}"
    );
    // The Chief is woken on it.
    let t = src("deadline.rs");
    assert!(
        t.contains("let checked = due.iter().any(|m| matches!(m, Mark::Pace(_) | Mark::Warn));")
    );
}

#[test]
fn later_checks_report_against_the_original_time() {
    // By 50% the Chief's changes pulled it back: on pace, against the same time.
    let (mut j, now) = off_pace();
    let target = j.due_at;
    settle(&mut j, &[Mark::Pace(10)], now);
    let later = j.set_at + 3_600_000;
    apply_counts(&mut j, 40, 122, "rows", later - 30 * 60_000);
    apply_counts(&mut j, 10, 122, "rows", later);
    assert_eq!(j.due_at, target);
    assert_eq!(projected_miss(&j, later), None);
    let text = card_text(Mark::Pace(50), "Maverick", &j, later);
    assert!(text.contains("On pace for"), "{text}");
    assert!(text.contains("inside the deadline"), "{text}");
}

#[test]
fn no_deadline_button_carries_a_time() {
    // Off pace people want the time hit, not a later one to pick (Julian, 1
    // Dec 2026): a button with a time on it is the old question again.
    let now = ms_of(at(18, 5)).unwrap();
    let (off, off_now) = off_pace();
    let mut tomorrow = job(now - 3_600_000, now + 3_600_000);
    tomorrow.forecast_at = ms_of(at(9, 0) + Duration::days(1)).unwrap();
    tomorrow.forecast_set_at = now;
    for (j, at_ms) in [(off, off_now), (tomorrow, now)] {
        let opts = card_options("Maverick", &j, at_ms);
        let labels: Vec<&str> = opts.iter().map(|o| o["label"].as_str().unwrap()).collect();
        assert_eq!(labels, ["Keep going", "Done", "Stop"]);
        let base = local_at(at_ms).unwrap();
        for o in &opts {
            for k in ["label", "reply"] {
                let words = o[k].as_str().unwrap();
                assert_eq!(parse_due(words, base), None, "a time on a button: {words}");
            }
        }
    }
}

#[test]
fn an_off_pace_check_posts_no_question_card() {
    for pct in PACE_CHECKS {
        // Off pace: never a card. The Chief's own line follows; when it
        // can't be woken (quiet hours) the app posts the plain line.
        assert_eq!(says(Mark::Pace(pct), true, true, true), Says::Nothing);
        assert_eq!(says(Mark::Pace(pct), true, true, false), Says::Line);
        assert_ne!(says(Mark::Pace(pct), true, false, false), Says::Card);
    }
    // The 75% warning and the deadline keep their plain-button card.
    assert_eq!(says(Mark::Warn, true, true, true), Says::Card);
    assert_eq!(says(Mark::Due, true, true, true), Says::Card);
    // The tick posts a card only through says().
    let t = src("deadline.rs");
    let tick = &t[t.find("pub fn tick").unwrap()..];
    assert!(tick.contains(
        "match for_time( says(*m, miss.is_some(), rated, chief.is_some()), job.team_time, ) {"
    ));
    assert_eq!(tick.matches("post(app,").count(), 1);
    assert!(tick.contains("Says::Card => post(app, &agent.id, &t.title, &job, *m, now),"));
    // The plain line says nothing the Chief hasn't done.
    let (j, now) = off_pace();
    let line = card_text(Mark::Pace(10), "Maverick", &j, now);
    assert!(!line.contains("the Chief is on it"), "{line}");
}

#[test]
fn a_typed_weekday_is_read_only_next_to_by_or_on() {
    // Monday 30 Nov, 6:05 PM.
    let now = at(18, 5);
    assert_eq!(
        parse_due("Friday by 9am", now),
        Some(at(9, 0) + Duration::days(4))
    );
    assert_eq!(
        parse_due("by Friday", now),
        Some(at(17, 0) + Duration::days(4))
    );
    assert_eq!(
        parse_due("tomorrow by 9am", now),
        Some(at(9, 0) + Duration::days(1))
    );
    // A weekday in passing doesn't move the day; "sat" is a word.
    assert_eq!(
        parse_due("send the monday report by 9pm", now),
        Some(at(21, 0))
    );
    assert_eq!(parse_due("it sat on my desk by 9pm", now), Some(at(21, 0)));
}

#[test]
fn the_moved_line_names_the_day_when_it_differs() {
    let now = ms_of(at(18, 5)).unwrap();
    let line = moved_line(
        "Maverick",
        &tasks::Moved {
            from: ms_of(at(17, 0)).unwrap(),
            to: ms_of(at(9, 0) + Duration::days(1)).unwrap(),
            why: "you gave a new time.".into(),
        },
        now,
    );
    assert!(
        line.contains("was 5:00 PM, now tomorrow 9:00 AM."),
        "{line}"
    );
}

#[test]
fn a_time_moves_only_on_the_users_word_and_then_says_old_new_and_why() {
    let d = src("deadline.rs");
    // The agent's ask to move is refused, said plainly.
    assert!(d.contains("Not moved: only the user moves their time, by typing a new one."));
    // The user's typed time moves it,
    // and that is when old, new and why are posted.
    assert!(d.contains(
        "tasks::update_job(agent_id, &t.id, |j| { asked = j.ask_open.clone(); apply_due(j, due, now) });"
    ));
    // Nothing else in the app moves it: the two typed-time paths and a
    // time given just before the line existed (`take_pending`), no more.
    assert_eq!(d.matches("apply_due(j, due, now)").count(), 2);
    assert_eq!(
        d.matches("apply_due(").count(),
        4,
        "the fn, two typed paths, take_pending"
    );
    assert!(d.contains("why: \"you gave a new time.\".into()"));
    let mut j = job(0, 17 * 3_600_000);
    j.paced = 10;
    apply_due(&mut j, 21 * 3_600_000, 15 * 3_600_000);
    assert_eq!(
        (j.due_at, j.paced),
        (21 * 3_600_000, 0),
        "its checks start over"
    );
}

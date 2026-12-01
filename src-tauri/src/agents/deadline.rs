//! A time the user gave ("by 5pm", "in 2 hours", "tonight") kept as a
//! deadline on the job it belongs to, so a miss can never first surface when
//! they ask.
//!
//! 1. The app records the time when the user types it ([`user_said`]).
//! 2. Whenever the user speaks again the forecast is stale ([`apply_scope`]);
//!    the agent's briefing says to re-forecast first, and a forecast past the
//!    deadline reaches the user at once ([`Mark::WontMake`]).
//! 3. At the deadline minus 25% and at the deadline the app posts one card,
//!    done or not done and the honest new time, with no model turn ([`tick`]).
//! 4. The deadline stays in the agent's briefing, and the Chief's for the
//!    whole team, until the line is closed ([`section`], [`team_section`]).

use chrono::{Duration, Local, NaiveDateTime, NaiveTime, TimeZone};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::sync::Mutex;
use tauri::AppHandle;

use super::store::{self, MessageKind};
use super::tasks::{self, Job, Source, Task};

/// A time given before the agent had made the line, kept for its `task_add`.
static PENDING: Mutex<Option<HashMap<String, (i64, i64)>>> = Mutex::new(None);
const PENDING_MS: i64 = 30 * 60_000;
const MAX_MINUTES: i64 = 7 * 24 * 60;

/* ------------------------------------------------------------- the words */

/// The time the words ask for, on local time, or none. Only "by/before/until
/// <time>", "in <n> hours/minutes", "tonight", "end of day" and "tomorrow"
/// count: a bare "at 5pm" or "by 5" is never guessed. Pure.
pub fn parse_due(text: &str, now: NaiveDateTime) -> Option<NaiveDateTime> {
    let lower = text
        .to_lowercase()
        .replace("a.m.", "am")
        .replace("p.m.", "pm");
    let w: Vec<&str> = lower
        .split(|c: char| !(c.is_alphanumeric() || c == ':' || c == '.'))
        .map(|s| s.trim_matches(['.', ':']))
        .filter(|s| !s.is_empty())
        .collect();
    let at = |i: usize| w.get(i).copied().unwrap_or("");
    // In n hours / minutes.
    for i in 0..w.len() {
        if w[i] != "in" {
            continue;
        }
        let unit = |s: &str| {
            if s.starts_with("hour") || s == "hr" || s == "hrs" {
                Some(60.0)
            } else if s.starts_with("min") {
                Some(1.0)
            } else {
                None
            }
        };
        let mins = if let Ok(n) = at(i + 1).parse::<f64>() {
            unit(at(i + 2)).map(|u| n * u)
        } else if matches!(at(i + 1), "an" | "a") {
            unit(at(i + 2)).filter(|u| *u == 60.0)
        } else if at(i + 1) == "half" && at(i + 2) == "an" {
            unit(at(i + 3)).filter(|u| *u == 60.0).map(|_| 30.0)
        } else {
            None
        };
        if let Some(m) = mins.filter(|m| *m >= 1.0 && *m <= MAX_MINUTES as f64) {
            return Some(now + Duration::minutes(m.round() as i64));
        }
    }
    let clock_after = |from: &[&str]| -> Option<NaiveTime> {
        (0..w.len())
            .filter(|&i| from.contains(&w[i]))
            .find_map(|i| clock_at(&w, i + 1))
    };
    if w.contains(&"tomorrow") {
        let day = now.date() + Duration::days(1);
        let time = clock_after(&["by", "before", "until", "till", "at"]).unwrap_or_else(|| {
            let h = if w.contains(&"morning") { 9 } else { 17 };
            NaiveTime::from_hms_opt(h, 0, 0).unwrap()
        });
        return Some(day.and_time(time));
    }
    if let Some(t) = clock_after(&["by", "before", "until", "till"]) {
        let today = now.date().and_time(t);
        return Some(if today <= now {
            today + Duration::days(1)
        } else {
            today
        });
    }
    if w.contains(&"tonight") {
        let nine = now.date().and_hms_opt(21, 0, 0).unwrap();
        let late = now.date().and_hms_opt(23, 59, 0).unwrap();
        return [nine, late].into_iter().find(|t| *t > now);
    }
    let eod = w.contains(&"eod")
        || w.windows(3).any(|x| x == ["end", "of", "day"])
        || w.windows(4).any(|x| x == ["end", "of", "the", "day"]);
    if eod {
        let five = now.date().and_hms_opt(17, 0, 0).unwrap();
        return (five > now).then_some(five);
    }
    None
}

/// A clock time at `w[i]` ("5pm", "5:30", "pm" next, "17:00", "noon",
/// "midnight"). A bare "5" is no time. Pure.
fn clock_at(w: &[&str], i: usize) -> Option<NaiveTime> {
    let tok = *w.get(i)?;
    match tok {
        "noon" => return NaiveTime::from_hms_opt(12, 0, 0),
        "midnight" => return NaiveTime::from_hms_opt(23, 59, 0),
        _ => {}
    }
    let next = w.get(i + 1).copied().unwrap_or("");
    let (num, mer) = if let Some(n) = tok.strip_suffix("am") {
        (n, Some(false))
    } else if let Some(n) = tok.strip_suffix("pm") {
        (n, Some(true))
    } else if next == "am" || next == "pm" {
        (tok, Some(next == "pm"))
    } else {
        (tok, None)
    };
    let (h, m) = match num.split_once(':') {
        Some((h, m)) => (h.parse::<u32>().ok()?, m.parse::<u32>().ok()?),
        None => (num.parse::<u32>().ok()?, 0),
    };
    if m > 59 {
        return None;
    }
    let h = match mer {
        Some(pm) if (1..=12).contains(&h) => h % 12 + if pm { 12 } else { 0 },
        Some(_) => return None,
        // 24-hour only with a colon: "17:00".
        None if tok.contains(':') && h <= 23 && (h >= 13 || h == 0) => h,
        None => return None,
    };
    NaiveTime::from_hms_opt(h, m, 0)
}

pub fn local_at(ms: i64) -> Option<NaiveDateTime> {
    Local
        .timestamp_millis_opt(ms)
        .single()
        .map(|d| d.naive_local())
}

fn ms_of(local: NaiveDateTime) -> Option<i64> {
    Local
        .from_local_datetime(&local)
        .earliest()
        .map(|d| d.timestamp_millis())
}

/// "5:00 PM", "tomorrow 9:00 AM" or "Mon 9:00 AM", for a card. Pure on the
/// two moments.
pub fn when_label(at_ms: i64, now_ms: i64) -> String {
    let (Some(at), Some(now)) = (local_at(at_ms), local_at(now_ms)) else {
        return String::new();
    };
    let clock = at.format("%-I:%M %p").to_string();
    let days = (at.date() - now.date()).num_days();
    match days {
        0 => clock,
        1 => format!("tomorrow {clock}"),
        _ => format!("{} {clock}", at.format("%a")),
    }
}

/// "1h 12m" / "25 min".
pub fn left_label(ms: i64) -> String {
    let m = (ms.max(0) + 30_000) / 60_000;
    if m >= 60 {
        format!("{}h {:02}m", m / 60, m % 60)
    } else {
        format!("{m} min")
    }
}

/* ---------------------------------------------------- the job's own state */

/// The user gave a time: it is this job's deadline, and its marks start over.
/// Pure.
pub fn apply_due(job: &mut Job, due_at: i64, now: i64) {
    job.due_at = due_at;
    job.deadline = true;
    job.set_at = now;
    job.scope_at = now;
    job.warned_at = 0;
    job.due_posted_at = 0;
    job.miss_told_for = 0;
    job.stalled = None;
}

/// The user spoke again about a job with a deadline: the forecast is stale.
/// Pure.
pub fn apply_scope(job: &mut Job, now: i64) {
    if job.deadline {
        job.scope_at = now;
    }
}

/// The agent's honest finish time. Pure.
pub fn apply_forecast(job: &mut Job, minutes: i64, now: i64) {
    job.forecast_at = now + minutes.clamp(1, MAX_MINUTES) * 60_000;
    job.forecast_set_at = now;
}

/// The forecast is missing or older than the user's last word.
pub fn needs_forecast(job: &Job) -> bool {
    job.deadline && job.forecast_set_at < job.scope_at.max(job.set_at)
}

/// The 25% mark: a quarter of the time given, before the deadline. Pure.
pub fn warn_at(job: &Job) -> i64 {
    job.due_at - (job.due_at - job.set_at).max(0) / 4
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Mark {
    /// A quarter of the time is left.
    Warn,
    /// The deadline itself.
    Due,
    /// The agent's own forecast is past the deadline.
    WontMake,
}

/// Which cards are due now for an open job. The deadline's own card covers a
/// miss, so a "won't make it" never doubles it. Pure.
pub fn marks(job: &Job, now: i64) -> Vec<Mark> {
    if !job.deadline {
        return Vec::new();
    }
    if job.due_posted_at == 0 && now >= job.due_at {
        return vec![Mark::Due];
    }
    let mut out = Vec::new();
    if job.forecast_at > job.due_at && job.miss_told_for < job.forecast_set_at {
        out.push(Mark::WontMake);
    }
    if job.warned_at == 0 && job.due_posted_at == 0 && now >= warn_at(job) && now < job.due_at {
        out.push(Mark::Warn);
    }
    out
}

/// What the marks leave written on the job. Pure.
pub fn settle(job: &mut Job, marks: &[Mark], now: i64) {
    for m in marks {
        match m {
            Mark::Warn => job.warned_at = now,
            Mark::Due => {
                job.due_posted_at = now;
                job.miss_told_for = job.forecast_set_at;
            }
            Mark::WontMake => job.miss_told_for = job.forecast_set_at,
        }
    }
}

/* ------------------------------------------------------------ the card */

/// The honest-time sentence: the agent's own estimate, never the app's guess.
pub fn honest_line(job: &Job, now: i64) -> String {
    if job.forecast_set_at == 0 || job.forecast_at == 0 {
        return "No new time from the agent yet; it has been asked for one.".to_string();
    }
    let when = when_label(job.forecast_at, now);
    let said = when_label(job.forecast_set_at, now);
    if job.forecast_at > job.due_at {
        format!("Honest time: {when} (its own estimate, given {said}).")
    } else {
        format!("Its own estimate: {when}, inside the deadline (given {said}).")
    }
}

/// The card's words for one mark. Pure.
pub fn card_text(mark: Mark, title: &str, job: &Job, now: i64) -> String {
    let due = when_label(job.due_at, now);
    let honest = honest_line(job, now);
    match mark {
        Mark::Warn => format!(
            "“{title}” is due {due} ({} left). Not done yet. {honest}",
            left_label(job.due_at - now)
        ),
        Mark::Due => format!("“{title}” was due {due}. Not done. {honest}"),
        Mark::WontMake => format!("“{title}” won’t make {due}. {honest}"),
    }
}

/// The three buttons, as the user's own words when pressed. "Keep going"
/// carries the agent's honest time as the new deadline when it has one.
pub fn card_options(title: &str, job: &Job, now: i64) -> Vec<Value> {
    let keep = if job.forecast_at > now && job.forecast_set_at > 0 {
        let at = local_at(job.forecast_at)
            .map(|d| d.format("%-I:%M %p").to_string())
            .unwrap_or_default();
        format!("Keep going on “{title}”, by {at}.")
    } else {
        format!("Keep going on “{title}”.")
    };
    vec![
        json!({"label": "Keep going", "reply": keep, "recommended": true}),
        json!({"label": "Done", "reply": format!("“{title}” is done; close it.")}),
        json!({"label": "Stop", "reply": format!("Stop “{title}”; drop it.")}),
    ]
}

/// The card as the blocks a message carries (drawn alike on desk and phone).
pub fn card_blocks(text: &str, options: Vec<Value>) -> Option<Value> {
    let set = super::blocks::parse(&json!({
        "text": text,
        "blocks": [{"kind": "choices", "question": "What now?", "options": options}],
    }))
    .ok()?;
    serde_json::to_value(set).ok()
}

/* ------------------------------------------------------- the briefing */

fn briefing_line(t: &Task, job: &Job, now: i64) -> String {
    let due = when_label(job.due_at, now);
    let state = if now >= job.due_at {
        format!("PASSED at {due}, not closed")
    } else {
        format!("due {due} ({} left)", left_label(job.due_at - now))
    };
    let forecast = if job.forecast_set_at == 0 {
        "no forecast from you yet".to_string()
    } else {
        format!("your forecast: {}", when_label(job.forecast_at, now))
    };
    let stale = if needs_forecast(job) {
        " RE-FORECAST NOW: the user has spoken since your last forecast. Before other work, call task_update on it with forecast_in_minutes; if that is past the deadline, tell the user straight away, with that time."
    } else {
        ""
    };
    format!("\n- [{}] {} — {state}; {forecast}.{stale}", t.id, t.title)
}

/// The agent's own deadlines, kept in its briefing until the line closes.
pub fn section(open: &[Task], now: i64) -> Option<String> {
    let lines: Vec<String> = open
        .iter()
        .filter_map(|t| {
            t.job
                .as_ref()
                .filter(|j| j.deadline)
                .map(|j| briefing_line(t, j, now))
        })
        .collect();
    if lines.is_empty() {
        return None;
    }
    Some(format!(
        "## Deadlines the user gave\n\nTimes in the user's own words, kept by the app. The app posts a card at a quarter of the time left and at the deadline whatever you do. Never let a time live only in chat: give an honest forecast with task_update, and tell the user at once if you will miss it.{}",
        lines.concat()
    ))
}

/// Every agent's open deadlines, for the Chief's briefing.
pub fn team_section(now: i64) -> Option<String> {
    let mut lines = Vec::new();
    for a in store::list()
        .unwrap_or_default()
        .iter()
        .filter(|a| !a.hidden)
    {
        for t in tasks::open_of(&a.id) {
            if let Some(j) = t.job.as_ref().filter(|j| j.deadline) {
                let due = when_label(j.due_at, now);
                let fc = if j.forecast_set_at == 0 {
                    "no forecast".to_string()
                } else {
                    format!("forecast {}", when_label(j.forecast_at, now))
                };
                lines.push(format!("\n- {} · {} · due {due} · {fc}", a.name, t.title));
            }
        }
    }
    if lines.is_empty() {
        return None;
    }
    lines.sort();
    Some(format!(
        "## Team deadlines (the user's own times)\n\nAn open line here is a promise: check each against its forecast whenever the scope changes, and tell the user at once, with an honest time, if one will miss.{}",
        lines.concat()
    ))
}

/* ------------------------------------------------- recording, with the app */

fn targets(open: &[Task]) -> Option<&Task> {
    let mine = |t: &&Task| matches!(t.source, Source::User | Source::Assigned) && t.job.is_some();
    let with: Vec<&Task> = open
        .iter()
        .filter(|t| t.job.as_ref().is_some_and(|j| j.deadline))
        .collect();
    if with.len() == 1 {
        return with.first().copied();
    }
    open.iter().filter(mine).max_by_key(|t| t.created_at)
}

/// A message the user typed to `agent_id`: a time in it becomes the deadline
/// of the job it is about; any other word on a job with a deadline marks the
/// forecast stale.
pub fn user_said(app: &AppHandle, agent_id: &str, text: &str) {
    let now = store::now_ms();
    let open = tasks::open_of(agent_id);
    let due = local_at(now)
        .and_then(|l| parse_due(text, l))
        .and_then(ms_of);
    match (due, targets(&open)) {
        (Some(due), Some(t)) => {
            tasks::update_job(agent_id, &t.id, |j| apply_due(j, due, now));
            let line = format!(
                "Deadline noted: {} for “{}”. The app will post where it stands at a quarter of the time left and at the deadline.",
                when_label(due, now),
                t.title
            );
            let m = super::runner::new_message(agent_id, MessageKind::Note, line);
            let _ = super::runner::record(app, m);
        }
        (Some(due), None) => {
            PENDING
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .get_or_insert_with(HashMap::new)
                .insert(agent_id.to_string(), (due, now));
        }
        (None, _) if !super::keep_going::says_keep_going(text) => {
            for t in open
                .iter()
                .filter(|t| t.job.as_ref().is_some_and(|j| j.deadline))
            {
                tasks::update_job(agent_id, &t.id, |j| apply_scope(j, now));
            }
        }
        _ => {}
    }
}

/// The agent made the line after the user gave a time: it carries the time.
pub fn take_pending(agent_id: &str, id: &str, now: i64) {
    let got = PENDING
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .as_mut()
        .and_then(|m| m.remove(agent_id))
        .filter(|(_, at)| now - at < PENDING_MS);
    if let Some((due, at)) = got {
        tasks::update_job(agent_id, id, |j| apply_due(j, due, at));
    }
}

/// `task_update` with `forecast_in_minutes`.
pub fn forecast(agent_id: &str, id: &str, minutes: i64, now: i64) {
    tasks::update_job(agent_id, id, |j| apply_forecast(j, minutes, now));
}

/* --------------------------------------------------------------- the tick */

fn post(app: &AppHandle, agent_id: &str, title: &str, job: &Job, mark: Mark, now: i64) {
    let text = card_text(mark, title, job, now);
    let blocks = card_blocks(&text, card_options(title, job, now));
    let mut m = super::runner::new_message(agent_id, MessageKind::Agent, text);
    m.blocks = blocks;
    let _ = super::runner::record(app, m);
}

/// The words a done line gets at the deadline. Pure.
pub fn done_line(title: &str, job: &Job, finished_at: i64, now: i64) -> String {
    let due = when_label(job.due_at, now);
    if finished_at <= job.due_at {
        format!("“{title}” was done before {due}.")
    } else {
        format!(
            "“{title}” was done after {due}, at {}.",
            when_label(finished_at, now)
        )
    }
}

/// Every schedule tick, no model turn: the cards that are due. A mark is
/// written to the job before its card goes out, so a card never repeats.
pub fn tick(app: &AppHandle) {
    let now = store::now_ms();
    for agent in store::list()
        .unwrap_or_default()
        .iter()
        .filter(|a| !a.hidden)
    {
        for t in tasks::deadline_lines(&agent.id) {
            let Some(job) = t.job.clone() else { continue };
            if !t.state.is_open() {
                if now >= job.due_at && job.due_posted_at == 0 {
                    tasks::update_job(&agent.id, &t.id, |j| j.due_posted_at = now);
                    let line = done_line(&t.title, &job, t.updated_at, now);
                    let m = super::runner::new_message(&agent.id, MessageKind::Note, line);
                    let _ = super::runner::record(app, m);
                }
                continue;
            }
            let due = marks(&job, now);
            if due.is_empty() {
                continue;
            }
            tasks::update_job(&agent.id, &t.id, |j| settle(j, &due, now));
            for m in &due {
                post(app, &agent.id, &t.title, &job, *m, now);
            }
            let asks = due.iter().any(|m| matches!(m, Mark::Warn | Mark::Due));
            if asks && needs_forecast(&job) && may_wake(&agent.id) {
                let text = format!(
                    "[Deadline: the app] “{}” is due {}. Record your honest finish time now: task_update on {} with forecast_in_minutes. If it is past {}, tell the user right away with that time. Don't start other work first.",
                    t.title,
                    when_label(job.due_at, now),
                    t.id,
                    when_label(job.due_at, now)
                );
                super::runner::enqueue(app, &agent.id, text, super::runner::From::App);
            }
        }
    }
}

fn may_wake(agent_id: &str) -> bool {
    !super::quiet::holding_now()
        && super::usage_plan::mode().0 != super::usage_plan::Mode::Save
        && !super::runner::driven(agent_id)
        && !super::runner::queued(agent_id)
        && super::runner::status_of(agent_id).state == "idle"
}

#[cfg(test)]
#[path = "deadline_tests.rs"]
mod tests;

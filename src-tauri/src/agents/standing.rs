//! Standing jobs: "do X every day" kept until the user drops it.
//!
//! A standing job is a task line whose [`Job`] carries a [`Standing`] record,
//! plus the routine (`schedule`) that runs it. It is never displaced:
//!
//! - **Done records a run, it doesn't close the line.** The agent marks it
//!   done after each run with its one-line report; the line stays open
//!   (`tasks::set_in`). Only the user drops it, which also cancels its routine.
//! - **Nothing else closes it or nags about it:** keep-going doesn't carry
//!   it on (its routine does), it isn't chased, it doesn't count as stale
//!   load, and task hygiene never proposes it.
//! - **Every turn carries it** ([`context_for`]): the agent's standing jobs
//!   and how each last run went, ahead of whatever else it was asked.
//! - **A missed run is said the same day** ([`missed`], [`check_missed`]):
//!   paused, held for usage, failed, skipped, or not run at all, once per
//!   missed run, in the agent's chat. Never skipped quietly.

use chrono::{Datelike, TimeZone};
use regex::Regex;
use serde::{Deserialize, Serialize};
use std::sync::OnceLock;

use super::runs::Outcome;
use super::schedule::{self, CheckIn, Repeat};
use super::store;
use super::tasks::{self, Job, Source, State, Task};

/// How long after its time a run may still be starting before it counts as
/// missed.
pub const GRACE_MS: i64 = 30 * 60_000;
/// The standing block in a turn's context, at most.
pub const CONTEXT_CAP: usize = 900;
const REPORT_CHARS: usize = 140;

/// What makes a job standing. Only the app writes it.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Standing {
    /// The routine that runs it.
    pub routine_id: String,
    /// "every day at 9:00 AM", as the routine describes itself.
    pub every: String,
    /// Runs the agent reported (marked done).
    #[serde(default)]
    pub runs: u32,
    #[serde(default)]
    pub last_run_at: i64,
    /// The last run's one line.
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub last_report: String,
    /// The due time of the last missed run the user was told about.
    #[serde(default)]
    pub missed_told: i64,
}

pub fn is_standing(t: &Task) -> bool {
    t.job.as_ref().is_some_and(|j| j.standing.is_some())
}

/// The agent marked it done: one run, recorded; the line stays open. Pure.
pub fn record_run(t: &mut Task, report: Option<&str>, now: i64) {
    if let Some(s) = t.job.as_mut().and_then(|j| j.standing.as_mut()) {
        s.runs += 1;
        s.last_run_at = now;
        s.last_report = clip(report.unwrap_or("").trim(), REPORT_CHARS);
    }
    t.state = State::Next;
}

/// `every` in a turn the user didn't start: someone else's words never plant
/// a standing job.
pub const NOT_USERS: &str = "Only the user's own ask makes a standing job. Add it as a one-off, or ask the user whether it should repeat.";

/// What an agent is told when it tries to drop a standing line.
pub fn drop_refused(title: &str) -> String {
    format!("\"{title}\" is a standing job: it stays until the user drops it. Marking it done records today's run and keeps it. If it should stop, ask the user.")
}

/* -------------------------------------------------------------- asking */

fn every_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(r"(?i)\b(?:(?:every|each)\s+(day|morning|weekday|week|monday|tuesday|wednesday|thursday|friday|saturday|sunday)s?|(daily|weekly))\b")
            .expect("every pattern")
    })
}

fn time_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(r"(?i)\bat\s+(\d{1,2}(?::\d{2})?\s*(?:am|pm)?)").expect("time pattern")
    })
}

/// The routine phrase an ask means, when it asks for something on a
/// standing basis ("focus on AEO every day" → "every day at 9:00"); none
/// for a one-off. Pure.
pub fn parse_ask(text: &str) -> Option<String> {
    let caps = every_re().captures(text)?;
    let unit = caps.get(1).or_else(|| caps.get(2))?.as_str().to_lowercase();
    let at = time_re()
        .captures(text)
        .and_then(|c| c.get(1))
        .map(|m| m.as_str().replace(' ', "").to_lowercase())
        .unwrap_or_else(|| "9:00".to_string());
    let day = match unit.as_str() {
        "day" | "morning" | "daily" => "day",
        "week" | "weekly" => "monday",
        other => other,
    };
    Some(format!("every {day} at {at}"))
}

/// The routine's own note: what each run does.
pub fn routine_note(title: &str) -> String {
    format!("Standing job: {title}. Do this run now, then tell the user in a line or two what was done since the last run, with numbers where there are any, and mark the standing line done with task_update (that records the run; the line stays open).")
}

/// A standing line on a list already held: an open one alike in words is
/// kept (its routine is updated by the caller), not doubled. Returns its id
/// and whether it was already there. Pure.
pub fn add_in(tasks: &mut Vec<Task>, title: &str, standing: Standing, now: i64) -> (String, bool) {
    if let Some(t) = tasks.iter_mut().find(|t| {
        t.state.is_open() && is_standing(t) && tasks::likeness(&t.title, title) >= tasks::SAME
    }) {
        return (t.id.clone(), true);
    }
    let (id, _) = tasks::add_in(tasks, tasks::title_of(title), Source::User, None, now);
    if let Some(t) = tasks.iter_mut().find(|t| t.id == id) {
        t.job = Some(Job {
            standing: Some(standing),
            set_at: now,
            ..Job::default()
        });
    }
    (id, false)
}

/// "Do X every day": the routine and the line. `when` is the routine phrase,
/// else read from the ask ([`parse_ask`]). Returns what to tell the agent.
pub fn start(agent_id: &str, ask: &str, when: Option<&str>) -> Result<String, String> {
    let title = tasks::title_of(ask);
    if title.is_empty() {
        return Err("Say what the standing job is.".into());
    }
    if let Some(t) = tasks::open_of(agent_id)
        .into_iter()
        .find(|t| is_standing(t) && tasks::likeness(&t.title, &title) >= tasks::SAME)
    {
        return Ok(format!(
            "\"{}\" is already a standing job (task {}): nothing added.",
            t.title, t.id
        ));
    }
    let when = when
        .map(str::to_string)
        .or_else(|| parse_ask(ask))
        .ok_or_else(|| {
            "Say how often, e.g. \"every day at 9:00\" or \"every monday at 8am\".".to_string()
        })?;
    let created =
        schedule::create(agent_id, &when, &routine_note(&title)).map_err(|e| e.to_string())?;
    let every = created
        .check_in
        .repeat
        .as_ref()
        .map(schedule::describe)
        .unwrap_or_else(|| when.clone());
    let standing = Standing {
        routine_id: created.check_in.id.clone(),
        every: every.clone(),
        ..Standing::default()
    };
    let now = store::now_ms();
    let (id, _) = tasks::edit_list(agent_id, |list| add_in(list, &title, standing, now));
    Ok(format!(
        "Standing job set: \"{title}\", {every} (task {id}, routine {}). It stays on your list, whatever else you're asked, until the user drops it. Each run: do it, tell the user what was done since the last run, then task_update done with a one-line report (the line stays open). Tell the user now who owns it and that the first report comes {every}. {}",
        created.check_in.id, created.summary
    ))
}

/* --------------------------------------------------------------- missed */

/// Today's due time of a daily or weekly routine, if it ran today. Pure.
fn due_today<Tz: TimeZone>(tz: &Tz, repeat: &Repeat, now: i64) -> Option<i64> {
    let Repeat::Days { days, hour, minute } = repeat else {
        return None;
    };
    let today = tz.timestamp_millis_opt(now).single()?.date_naive();
    if !days.contains(&(today.weekday().num_days_from_sunday() as u8)) {
        return None;
    }
    schedule::resolve(tz, today, *hour, *minute)
}

/// Whether today's run of a standing job was missed, and why in plain
/// words: its due time and the reason. None while it can still start, when
/// it ran, or on a day it doesn't run. Pure.
pub fn missed<Tz: TimeZone>(
    tz: &Tz,
    standing: &Standing,
    routine: Option<&CheckIn>,
    now: i64,
) -> Option<(i64, String)> {
    let c = routine?;
    let due = due_today(tz, c.repeat.as_ref()?, now)?;
    if now < due + GRACE_MS || standing.last_run_at >= due - 60_000 {
        return None;
    }
    let detail = |r: &super::runs::Run| {
        r.detail
            .as_deref()
            .map(|d| clip(d, 120))
            .filter(|d| !d.is_empty())
    };
    let why = match c.runs.iter().rfind(|r| r.at >= due - 60_000) {
        Some(r) => match r.outcome {
            Outcome::Ran | Outcome::Running | Outcome::Retrying | Outcome::Waiting => return None,
            Outcome::Unknown => return None,
            Outcome::Failed => match detail(r) {
                Some(d) => format!("it failed: {d}"),
                None => "it failed".into(),
            },
            Outcome::Held => match detail(r) {
                Some(d) => format!("it was held for usage: {d}"),
                None => "it was held: out of usage".into(),
            },
            Outcome::Skipped => detail(r).unwrap_or_else(|| "it was skipped".into()),
            Outcome::Declined => "its next step wasn't OKed".into(),
        },
        None if c.paused => "its routine is paused".into(),
        None => "it didn't run (the app was closed or busy at that time)".into(),
    };
    Some((due, why))
}

/// The line the user gets for a missed run. Pure.
pub fn missed_line(agent: &str, title: &str, every: &str, why: &str) -> String {
    format!("Missed today: {agent}'s standing job \"{title}\" ({every}): {why}. It stays on the list and runs again next time; say \"run it now\" to catch up.")
}

/// A missed run not yet told: tell it once. Pure.
pub fn to_tell(standing: &Standing, due: i64) -> bool {
    standing.missed_told < due
}

/// From the task tick: each agent's missed standing runs, said once each in
/// its chat and marked told.
pub fn check_missed(app: &tauri::AppHandle, now: i64) {
    let tz = chrono::Local;
    for agent in store::list()
        .unwrap_or_default()
        .iter()
        .filter(|a| !a.hidden)
    {
        for t in tasks::open_of(&agent.id) {
            let Some(s) = t.job.as_ref().and_then(|j| j.standing.clone()) else {
                continue;
            };
            let routine = agent.check_ins.iter().find(|c| c.id == s.routine_id);
            let Some((due, why)) = missed(&tz, &s, routine, now) else {
                continue;
            };
            if !to_tell(&s, due) {
                continue;
            }
            tasks::update_job(&agent.id, &t.id, |j| {
                if let Some(s) = j.standing.as_mut() {
                    s.missed_told = due;
                }
            });
            let line = super::runner::new_message(
                &agent.id,
                store::MessageKind::Note,
                missed_line(&agent.name, &t.title, &s.every, &why),
            );
            let _ = super::runner::record(app, line);
            tracing::info!(agent = %agent.id, task = %t.id, "[Agents] standing run missed, said");
        }
    }
}

/* -------------------------------------------------------------- context */

fn clip(s: &str, n: usize) -> String {
    let flat = s.split_whitespace().collect::<Vec<_>>().join(" ");
    if flat.chars().count() <= n {
        return flat;
    }
    format!(
        "{}…",
        flat.chars().take(n - 1).collect::<String>().trim_end()
    )
}

fn when_label<Tz: TimeZone>(tz: &Tz, ms: i64, now: i64) -> String
where
    Tz::Offset: std::fmt::Display,
{
    let (Some(at), Some(today)) = (
        tz.timestamp_millis_opt(ms).single(),
        tz.timestamp_millis_opt(now).single(),
    ) else {
        return String::new();
    };
    if at.date_naive() == today.date_naive() {
        format!("today {}", at.format("%-I:%M %p"))
    } else {
        at.format("%a %-d %b").to_string()
    }
}

/// The standing block every turn carries: each standing job and how its
/// last run went, capped at [`CONTEXT_CAP`]. Empty when there are none. Pure.
pub fn context<Tz: TimeZone>(tz: &Tz, open: &[Task], routines: &[CheckIn], now: i64) -> String
where
    Tz::Offset: std::fmt::Display,
{
    let standing: Vec<(&Task, &Standing)> = open
        .iter()
        .filter(|t| t.state.is_open())
        .filter_map(|t| Some((t, t.job.as_ref()?.standing.as_ref()?)))
        .collect();
    if standing.is_empty() {
        return String::new();
    }
    let mut out = String::from("Standing jobs (yours until the user drops them; new asks never replace them; each run: do it, report one line, mark it done and it stays open):\n");
    let mut shown = 0;
    for (t, s) in &standing {
        let routine = routines.iter().find(|c| c.id == s.routine_id);
        let status = if let Some((_, why)) = missed(tz, s, routine, now) {
            format!("missed today: {why}")
        } else if routine.is_none() {
            "its routine is gone: tell the user".to_string()
        } else if s.last_run_at > 0 {
            let report = if s.last_report.is_empty() {
                String::new()
            } else {
                format!(": \"{}\"", s.last_report)
            };
            format!("last ran {}{report}", when_label(tz, s.last_run_at, now))
        } else {
            "not run yet".to_string()
        };
        let line = format!("- {} ({}), {}: {status}\n", t.title, t.id, s.every);
        if out.chars().count() + line.chars().count() > CONTEXT_CAP - 40 {
            break;
        }
        out.push_str(&line);
        shown += 1;
    }
    if shown < standing.len() {
        out.push_str(&format!(
            "(+{} more standing: `tasks list`)\n",
            standing.len() - shown
        ));
    }
    out
}

/// [`context`] for an agent now: what its turn carries.
pub fn context_for(agent_id: &str) -> String {
    let routines = store::get(agent_id)
        .map(|a| a.check_ins)
        .unwrap_or_default();
    context(
        &chrono::Local,
        &tasks::open_of(agent_id),
        &routines,
        store::now_ms(),
    )
}

#[cfg(test)]
#[path = "standing_tests.rs"]
mod tests;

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
//!    At 10%, 25% and 50% into the time given the app also checks the
//!    counted pace ([`pace_due`], [`projected_miss`]): a projected miss moves
//!    the time at once with its reason and wakes the Chief with the manager's
//!    steps ([`manager_prompt`]), as a miss at the 75% card does; on pace is
//!    one quiet line and no turn.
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
    job.paced = 0;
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

/// Counts older than this don't make the rate.
pub const WINDOW_MS: i64 = 3 * 3_600_000;
/// Two counts closer than this say nothing about a rate.
pub const MIN_SPAN_MS: i64 = 15 * 60_000;

/// The agent counted what is still open. The finish time is worked out here
/// from the counts and the measured rate, never taken from the agent's
/// word: no rate yet means no time. Pure.
pub fn apply_counts(job: &mut Job, open: u32, total: u32, unit: &str, now: i64) {
    let unit: String = unit.trim().chars().take(80).collect();
    if !unit.is_empty() {
        job.unit = unit;
    }
    job.total = job.total.max(total).max(open);
    let same = job
        .counts
        .last()
        .is_some_and(|(at, o)| *o == open && now - *at < 60_000);
    if !same {
        job.counts.push((now, open));
    }
    if job.counts.len() > 12 {
        job.counts.remove(0);
    }
    match rate(job, now) {
        Some(per_hour) => {
            let hours = open as f64 / per_hour;
            job.forecast_at = now + (hours * 3_600_000.0) as i64;
            job.forecast_set_at = now;
        }
        None if open == 0 => {
            job.forecast_at = now;
            job.forecast_set_at = now;
        }
        None => {
            job.forecast_at = 0;
            job.forecast_set_at = 0;
        }
    }
}

/// Items closed per hour over the counts of the last [`WINDOW_MS`], or none
/// when there are fewer than two counts a quarter hour apart, or nothing
/// closed. Pure.
pub fn rate(job: &Job, now: i64) -> Option<f64> {
    let recent: Vec<&(i64, u32)> = job
        .counts
        .iter()
        .filter(|(at, _)| now - *at <= WINDOW_MS)
        .collect();
    let (first, last) = (recent.first()?, recent.last()?);
    if last.0 - first.0 < MIN_SPAN_MS || first.1 <= last.1 {
        return None;
    }
    Some((first.1 - last.1) as f64 / ((last.0 - first.0) as f64 / 3_600_000.0))
}

/// When the next count is due, a real time on the card.
pub fn count_by(job: &Job, now: i64) -> i64 {
    let base = job.counts.last().map(|c| c.0).unwrap_or(job.set_at);
    (base + MIN_SPAN_MS).max(now + 10 * 60_000)
}

fn per_hour_label(r: f64) -> String {
    if r >= 10.0 {
        format!("{}", r.round() as i64)
    } else {
        format!("{:.1}", r).trim_end_matches(".0").to_string()
    }
}

/// "about 15 h" or "about 40 min".
fn about_label(ms: i64) -> String {
    if ms >= 2 * 3_600_000 {
        format!("about {} h", (ms as f64 / 3_600_000.0).round() as i64)
    } else {
        format!("about {}", left_label(ms))
    }
}

/// The line that makes a promised time believable: the count, the measured
/// rate and the sum, or that it isn't sized yet and when to count. Pure.
pub fn basis_line(job: &Job, now: i64) -> String {
    let Some(&(_, open)) = job.counts.last() else {
        return format!(
            "Not sized yet; count by {}.",
            when_label(count_by(job, now), now)
        );
    };
    let unit = job.unit.trim();
    let left = match (job.total > open, unit.is_empty()) {
        (true, true) => format!("{open} left of {}", job.total),
        (true, false) => format!("{open} left of {} {unit}", job.total),
        (false, true) => format!("{open} left"),
        (false, false) => format!("{open} {unit} left"),
    };
    match rate(job, now) {
        Some(r) => {
            let span = job
                .counts
                .iter()
                .filter(|(at, _)| now - *at <= WINDOW_MS)
                .map(|c| c.0)
                .fold((i64::MAX, 0), |(lo, hi), at| (lo.min(at), hi.max(at)));
            format!(
                "{left}, {} per hour closed over the last {}, so {}.",
                per_hour_label(r),
                left_label(span.1 - span.0),
                about_label((open as f64 / r * 3_600_000.0) as i64)
            )
        }
        None if open == 0 => "Nothing left.".to_string(),
        None => format!(
            "{left}; no rate measured yet, so no time. Count again by {}.",
            when_label(count_by(job, now), now)
        ),
    }
}

/// "Screens matching the prototype: 1 of 27." The number for what was asked
/// for, which every status leads with. None before a count. Pure.
pub fn lead_line(job: &Job) -> Option<String> {
    let &(_, open) = job.counts.last()?;
    let total = job.total.max(open);
    let unit = if job.unit.is_empty() {
        "Done"
    } else {
        &job.unit
    };
    let mut chars = unit.chars();
    let unit = chars
        .next()
        .map(|c| c.to_uppercase().collect::<String>() + chars.as_str())
        .unwrap_or_default();
    Some(format!("{unit}: {} of {total}.", total - open))
}

/// Move the deadline to the time the counts give. Refused without a measured
/// rate, when the pace fits the time already given, or without a reason. Pure.
pub fn move_to_forecast(job: &mut Job, why: &str, now: i64) -> Result<(), String> {
    if !job.deadline {
        return Err("there is no deadline to move.".into());
    }
    if job.forecast_set_at == 0 || rate(job, now).is_none() {
        return Err("a time needs a count and a measured rate first; count again.".into());
    }
    if job.forecast_at <= job.due_at {
        return Err("your pace fits the time already given.".into());
    }
    let why: String = why.trim().chars().take(240).collect();
    if why.is_empty() {
        return Err(
            "say why in `why`: the user is told the old time, the new one and the reason.".into(),
        );
    }
    job.moved = Some(tasks::Moved {
        from: job.due_at,
        to: job.forecast_at,
        why,
    });
    job.due_at = job.forecast_at;
    job.set_at = now;
    job.warned_at = 0;
    job.due_posted_at = 0;
    job.miss_told_for = 0;
    Ok(())
}

/// The sentence for a moved time. Pure.
pub fn moved_line(title: &str, m: &tasks::Moved, now: i64) -> String {
    format!(
        "Time moved on “{title}”: was {}, now {}. Why: {}",
        when_label(m.from, now),
        when_label(m.to, now),
        m.why
    )
}

/// The forecast is missing or older than the user's last word.
pub fn needs_forecast(job: &Job) -> bool {
    job.deadline && job.forecast_set_at < job.scope_at.max(job.set_at)
}

/// The pace checks, as a percent of the time given. The 75% one is the
/// warning card ([`warn_at`]), so it isn't here.
pub const PACE_CHECKS: [u8; 3] = [10, 25, 50];

/// When a pace check falls: `pct`% into the time the user gave. Pure.
pub fn pace_mark(job: &Job, pct: u8) -> i64 {
    job.set_at + (job.due_at - job.set_at).max(0) * i64::from(pct) / 100
}

/// The early pace check: 10% into the time the user gave. Pure.
pub fn early_mark(job: &Job) -> i64 {
    pace_mark(job, 10)
}

/// The pace check due now, if any: the latest one passed and not yet run,
/// before the warning card (a late tick runs one check, never a pile). Pure.
pub fn pace_due(job: &Job, now: i64) -> Option<u8> {
    if now >= warn_at(job) || now >= job.due_at {
        return None;
    }
    PACE_CHECKS
        .iter()
        .rev()
        .find(|&&p| p > job.paced && now >= pace_mark(job, p))
        .copied()
}

/// The time the counted pace gives when it is past the deadline, else none.
/// Never the agent's word: it needs a count and a measured rate. Pure.
pub fn projected_miss(job: &Job, now: i64) -> Option<i64> {
    if !job.deadline || job.forecast_set_at == 0 || rate(job, now).is_none() {
        return None;
    }
    (job.forecast_at > job.due_at).then_some(job.forecast_at)
}

/// The 25% mark: a quarter of the time given, before the deadline. Pure.
pub fn warn_at(job: &Job) -> i64 {
    job.due_at - (job.due_at - job.set_at).max(0) / 4
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Mark {
    /// 10%, 25% or 50% into the time given: the pace is checked, no card.
    Pace(u8),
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
    let pace = pace_due(job, now);
    if let Some(pct) = pace {
        out.push(Mark::Pace(pct));
    }
    // A pace check moves a projected miss itself; the card would repeat it.
    let moved_now = pace.is_some() && projected_miss(job, now).is_some();
    if job.forecast_at > job.due_at && job.miss_told_for < job.forecast_set_at && !moved_now {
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
            Mark::Pace(pct) => job.paced = job.paced.max(*pct),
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

/// The honest-time sentence: a time only with its basis, otherwise that it
/// isn't sized yet. Never the agent's say-so, never the app's guess.
pub fn honest_line(job: &Job, now: i64) -> String {
    let basis = basis_line(job, now);
    if job.forecast_set_at == 0 || job.forecast_at == 0 || rate(job, now).is_none() {
        return basis;
    }
    let when = when_label(job.forecast_at, now);
    if job.forecast_at > job.due_at {
        format!("Honest time: {when}. Basis: {basis}")
    } else {
        format!("On pace for {when}, inside the deadline. Basis: {basis}")
    }
}

/// The card's words for one mark. Pure.
pub fn card_text(mark: Mark, title: &str, job: &Job, now: i64) -> String {
    let due = when_label(job.due_at, now);
    let honest = honest_line(job, now);
    let lead = lead_line(job).map(|l| format!("{l} ")).unwrap_or_default();
    match mark {
        Mark::Pace(pct) => format!("{lead}“{title}” is {pct}% into its time. {honest}"),
        Mark::Warn => format!(
            "{lead}“{title}” is due {due} ({} left). Not done yet. {honest}",
            left_label(job.due_at - now)
        ),
        Mark::Due => format!("{lead}“{title}” was due {due}. Not done. {honest}"),
        Mark::WontMake => format!("{lead}“{title}” won’t make {due}. {honest}"),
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
        "blocks": [{"kind": "choices", "bare": true, "options": options}],
    }))
    .ok()?;
    serde_json::to_value(set).ok()
}

/// The Chief's prompt when the counted pace misses the time at a pace check
/// (10, 25 or 50%) or the 75% warning: what a human manager does. The app has already worked the new
/// time out; the Chief acts on it. Pure.
pub fn manager_prompt(owner: &str, title: &str, job: &Job, miss_at: i64, now: i64) -> String {
    let lead = lead_line(job).map(|l| format!("{l} ")).unwrap_or_default();
    format!(
        "[Deadline: the app] {lead}{owner}’s “{title}” was promised for {}, and its counted pace misses it: {} Act now as a manager would, without waiting for {owner} to report:\n1. Re-forecast from the measured pace only (the counted time is {}); never from a hope.\n2. Name the bottleneck: what is slowing the count.\n3. Add or move agents only where the work splits without clashing. If two pieces would touch the same files, don't add an agent for them: they clash, and the work stays with one.\n4. Cut scope the goal doesn't need, and say what you cut.\n5. Tell the user the new forecast and what was cut, leading with the number (N of M) and the new time before anything else.",
        when_label(job.due_at, now),
        basis_line(job, now),
        when_label(miss_at, now),
    )
}

/// The Chief may be woken for a projected miss even while the owning agent is
/// busy; quiet hours and Save my limits still hold. Pure over the app's state.
fn may_wake_chief() -> bool {
    !super::quiet::holding_now() && super::usage_plan::mode().0 != super::usage_plan::Mode::Save
}

/// The words for a Chief's hand-off of a goal with no time: a manager
/// follows it up anyway. Pure.
pub fn follow_up_line(name: &str) -> String {
    format!(" No time on this from the user: set a check-in for it now with schedule_check_in, at the time you'd expect {name}'s first result, and follow it up until it's done or the user drops it.")
}

/// Said back to the Chief when it hands a teammate work: none when the
/// sender isn't the Chief, the line already has a deadline, or the message
/// itself names a time.
pub fn check_in_hint(is_main: bool, target_id: &str, ask_id: &str, body: &str) -> String {
    if !is_main {
        return String::new();
    }
    let has_time = tasks::find(target_id, ask_id)
        .and_then(|t| t.job)
        .is_some_and(|j| j.deadline)
        || local_at(store::now_ms()).is_some_and(|now| parse_due(body, now).is_some());
    if has_time {
        return String::new();
    }
    let name = store::get(target_id)
        .map(|a| a.name)
        .unwrap_or_else(|_| "them".to_string());
    follow_up_line(&name)
}

/* ------------------------------------------------------- the briefing */

fn briefing_line(t: &Task, job: &Job, now: i64) -> String {
    let due = when_label(job.due_at, now);
    let state = if now >= job.due_at {
        format!("PASSED at {due}, not closed")
    } else {
        format!("due {due} ({} left)", left_label(job.due_at - now))
    };
    let forecast = if job.forecast_set_at == 0 || rate(job, now).is_none() {
        format!("no time yet. {}", basis_line(job, now))
    } else {
        format!(
            "the app's time from your counts: {}. {}",
            when_label(job.forecast_at, now),
            basis_line(job, now)
        )
    };
    let lead = lead_line(job)
        .map(|l| format!(" Lead every status with: {l}"))
        .unwrap_or_default();
    let stale = if needs_forecast(job) {
        " COUNT NOW: before other work, count what is still open and call task_update on it with open_count, total_count and unit; if the time that gives is past the deadline, tell the user straight away."
    } else {
        ""
    };
    format!(
        "\n- [{}] {} — {state}; {forecast}{lead}{stale}",
        t.id, t.title
    )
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
        "## Deadlines the user gave\n\nTimes in the user's own words, kept by the app. The app checks the counted pace 10% into the time and posts a card at a quarter of the time left and at the deadline whatever you do; a pace that misses it is told to the Chief at once. Never state a time you can't show: count what is still open with task_update (open_count, total_count, unit) and the app works the time out from your rate; with no count the honest answer is \"not sized yet, count by HH:MM\". Every status you give leads with the number for what the user asked for (\"screens matching the prototype: 1 of 27\") before any process check. To move a time, use move_to_forecast with the reason; the user is told the old time, the new one and why.{}",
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
                let fc = if j.forecast_set_at == 0 || rate(j, now).is_none() {
                    "not sized yet".to_string()
                } else {
                    format!("pace gives {}", when_label(j.forecast_at, now))
                };
                let n = lead_line(j).map(|l| format!(" · {l}")).unwrap_or_default();
                lines.push(format!(
                    "\n- {} · {} · due {due} · {fc}{n}",
                    a.name, t.title
                ));
            }
        }
    }
    if lines.is_empty() {
        return None;
    }
    lines.sort();
    Some(format!(
        "## Team deadlines (the user's own times)\n\nAn open line here is a promise. A time you give the user must come from counted remaining work times the measured rate, and you show that line (\"90 rows open, 6 per hour closed in the last 3 hours, so about 15 h\"); with no count the only honest answer is \"not sized yet, count by HH:MM\". Every status leads with the number for what they asked for, before any process check. Moving a time tells them the old time, the new one and why.{}",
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

/// Which other agent's open line a word to the Chief is about: only when the
/// text names exactly one agent, and that agent has an open line with a job
/// (its newest). Only for the Chief. Pure over `named` = (id, name, open lines).
pub fn pick_foreign(
    text: &str,
    named: &[(String, String, Vec<Task>)],
) -> Option<(String, String, Task)> {
    let lower = text.to_lowercase();
    let hits: Vec<&(String, String, Vec<Task>)> = named
        .iter()
        .filter(|(_, name, _)| {
            !name.trim().is_empty() && lower.contains(&name.trim().to_lowercase())
        })
        .collect();
    if hits.len() != 1 {
        return None;
    }
    let (id, name, open) = hits[0];
    open.iter()
        .filter(|t| t.job.is_some())
        .max_by_key(|t| t.created_at)
        .map(|t| (id.clone(), name.clone(), t.clone()))
}

fn foreign_line(agent_id: &str, text: &str) -> Option<(String, String, Task)> {
    let list = store::list().ok()?;
    if !list.iter().any(|a| a.id == agent_id && a.is_main) {
        return None;
    }
    let named: Vec<(String, String, Vec<Task>)> = list
        .iter()
        .filter(|a| !a.hidden && a.id != agent_id)
        .map(|a| (a.id.clone(), a.name.clone(), tasks::open_of(&a.id)))
        .collect();
    pick_foreign(text, &named)
}

/// A message the user typed to `agent_id`: a time in it becomes the deadline
/// of the job it is about; any other word on a job with a deadline marks the
/// forecast stale.
pub fn user_said(app: &AppHandle, agent_id: &str, text: &str) {
    let now = store::now_ms();
    let due = local_at(now)
        .and_then(|l| parse_due(text, l))
        .and_then(ms_of);
    // A time given to the Chief about another agent's work lands on that
    // agent's line, and the card goes to that agent's chat.
    if let Some(due) = due {
        if let Some((owner, owner_name, task)) = foreign_line(agent_id, text) {
            tasks::update_job(&owner, &task.id, |j| apply_due(j, due, now));
            let line = format!(
                "Deadline noted: {} for “{}” on {}’s line. The app checks the pace at 10%, 25% and halfway, and posts where it stands in {}’s chat with a quarter of the time left and at the deadline.",
                when_label(due, now),
                task.title,
                owner_name,
                owner_name
            );
            let m = super::runner::new_message(agent_id, MessageKind::Note, line);
            let _ = super::runner::record(app, m);
            return;
        }
    }
    let open = tasks::open_of(agent_id);
    match (due, targets(&open)) {
        (Some(due), Some(t)) => {
            let before = t.job.as_ref().filter(|j| j.deadline).map(|j| j.due_at);
            tasks::update_job(agent_id, &t.id, |j| apply_due(j, due, now));
            let line = match before.filter(|b| *b != due) {
                Some(from) => moved_line(
                    &t.title,
                    &tasks::Moved {
                        from,
                        to: due,
                        why: "you gave a new time.".into(),
                    },
                    now,
                ),
                None => format!(
                    "Deadline noted: {} for “{}”. The app checks the pace at 10%, 25% and halfway, and posts where it stands with a quarter of the time left and at the deadline.",
                    when_label(due, now),
                    t.title
                ),
            };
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

/// `task_update` with counts and/or a move. The text it adds to the answer:
/// what was worked out, or why a time was refused.
pub fn from_update(agent_id: &str, id: &str, args: &Value, now: i64) -> String {
    let int = |k: &str| {
        args.get(k)
            .and_then(|v| v.as_i64())
            .filter(|n| *n >= 0)
            .map(|n| n.min(u32::MAX as i64) as u32)
    };
    let text = |k: &str| {
        args.get(k)
            .and_then(|v| v.as_str())
            .map(str::trim)
            .filter(|v| !v.is_empty())
    };
    let (open, total, unit) = (int("open_count"), int("total_count"), text("unit"));
    let want_move = args.get("move_to_forecast").and_then(|v| v.as_bool()) == Some(true);
    let why = text("why").unwrap_or("").to_string();
    let mut said = String::new();
    tasks::update_job(agent_id, id, |j| {
        if let Some(open) = open {
            apply_counts(j, open, total.unwrap_or(0), unit.unwrap_or(""), now);
            said.push_str(&format!(" Counted: {}", basis_line(j, now)));
        }
        if want_move {
            match move_to_forecast(j, &why, now) {
                Ok(()) => said.push_str(
                    " Deadline moved; the user is told the old time, the new one and why.",
                ),
                Err(e) => said.push_str(&format!(" Not moved: {e}")),
            }
        }
    });
    if open.is_none() && !want_move && args.get("forecast_in_minutes").is_some() {
        said.push_str(" A time you state isn't recorded: count the open work (open_count, total_count, unit) and the app works the time out from your rate.");
    }
    said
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
            if let Some(m) = job.moved.clone() {
                tasks::update_job(&agent.id, &t.id, |j| j.moved = None);
                let msg = super::runner::new_message(
                    &agent.id,
                    MessageKind::Agent,
                    moved_line(&t.title, &m, now),
                );
                let _ = super::runner::record(app, msg);
            }
            let due = marks(&job, now);
            if due.is_empty() {
                continue;
            }
            let miss = projected_miss(&job, now);
            tasks::update_job(&agent.id, &t.id, |j| settle(j, &due, now));
            for m in &due {
                if let Mark::Pace(pct) = *m {
                    // On pace: one quiet line, no turn. No count yet: the
                    // count nudge below. A projected miss says so now, with its reason.
                    if miss.is_none() {
                        if rate(&job, now).is_some() {
                            let line = card_text(*m, &t.title, &job, now);
                            let msg =
                                super::runner::new_message(&agent.id, MessageKind::Note, line);
                            let _ = super::runner::record(app, msg);
                        }
                    } else {
                        let why = format!(
                            "{pct}% into the time, the counted pace misses it. {}",
                            basis_line(&job, now)
                        );
                        let mut moved = None;
                        tasks::update_job(&agent.id, &t.id, |j| {
                            if move_to_forecast(j, &why, now).is_ok() {
                                moved = j.moved.take();
                            }
                        });
                        if let Some(mv) = moved {
                            let msg = super::runner::new_message(
                                &agent.id,
                                MessageKind::Agent,
                                moved_line(&t.title, &mv, now),
                            );
                            let _ = super::runner::record(app, msg);
                        }
                    }
                    continue;
                }
                post(app, &agent.id, &t.title, &job, *m, now);
            }
            let checked = due.iter().any(|m| matches!(m, Mark::Pace(_) | Mark::Warn));
            if let (true, Some(miss_at), Some(chief)) = (checked, miss, chief_id()) {
                if may_wake_chief() {
                    let text = manager_prompt(&agent.name, &t.title, &job, miss_at, now);
                    super::runner::enqueue(app, &chief, text, super::runner::From::App);
                }
            }
            let asks = due
                .iter()
                .any(|m| matches!(m, Mark::Pace(_) | Mark::Warn | Mark::Due));
            if asks && needs_forecast(&job) && may_wake(&agent.id) {
                let text = format!(
                    "[Deadline: the app] “{}” is due {}. Count what is still open now: task_update on {} with open_count, total_count and unit. The app works the time out from your counts; don't state one yourself. If it is past {}, tell the user right away. Lead the status with the number for what they asked for (N of M), before any process check. Don't start other work first.",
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

fn chief_id() -> Option<String> {
    store::list()
        .ok()?
        .into_iter()
        .find(|a| a.is_main)
        .map(|a| a.id)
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

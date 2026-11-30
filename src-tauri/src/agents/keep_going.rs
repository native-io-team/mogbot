//! Jobs that keep going: "get this done, then send it back" actually happens.
//!
//! A turn ends, the drain loop sees an empty inbox and stops, and nothing in
//! the app knew the ask was still open. Now, after a turn that finished in
//! the agent's own chat ([`after_turn`], called from `runner::drain` right
//! after `return_results`), the app looks at the agent's list. An open
//! **job** (a user's or an assigned task that carries a [`Job`]) with nothing
//! stopping it gets one more hidden turn, started by the app, that says what
//! is owed and to do the next step now. The drain loop carries on by itself.
//!
//! [`decide`] is pure and holds every rule; [`after_turn`] only gathers the
//! facts from the app's own record and acts on the answer.
//!
//! **It stops, and says so, when:**
//! - the job is done, delivered or dropped (it isn't open any more);
//! - the turn wasn't the agent's own chat answering the user (a routine, a
//!   room, outside text, another agent's request: never carried on);
//! - a card or a question waits on the user, or the turn handed work to a
//!   teammate or scheduled its own check-in (it waits on those);
//! - the agent is paused, or the usage mode is "Save my limits";
//! - [`IDLE_STOP`] turns in a row changed nothing the app can see (a real
//!   step beyond reading, a result, a changed file): the task goes to
//!   Waiting on the user with one quiet line;
//! - [`CAP`] carry-ons are used, or [`DAY_CAP`] in a day for one job (the
//!   runaway guard): one quiet line naming both numbers, and "Keep going"
//!   (+[`CAP`]) or a word from the user restarts it.
//!
//! Quiet hours hold notifications, never work: nothing here reads them.
//! Progress is the app's own record, never the agent's word: its chat text,
//! a "still working" line or its own `task_update` don't count.
//!
//! A turn that failed never carries on (the failure line says why, and an
//! out-of-usage engine waits for its refill instead of polling). Chasing
//! (`tasks::due_chase`) stays as the backstop; a carry-on counts as movement.

use tauri::AppHandle;

use super::store::{self, MessageKind};
use super::tasks::{self, Job, Source, Stall, State, Task};
use std::collections::HashMap;
use std::sync::{LazyLock, Mutex};

/// When each agent's last browser action ran (ms): progress the app saw.
static ACTS: LazyLock<Mutex<HashMap<String, i64>>> = LazyLock::new(Default::default);

/// A browser call by its full tool name that does something. Reading the
/// page (`read_page`, `find`, `get_text`, `tabs`, `scroll`, `wait_for`) doesn't.
pub fn browser_acts(full: &str) -> bool {
    let Some(rest) = full.strip_prefix("mcp__") else {
        return false;
    };
    let (server, tool) = rest.split_once("__").unwrap_or(("", rest));
    (server == crate::agent_browser::tools::SERVER_KEY
        || server == crate::user_chrome::tools::SERVER_KEY)
        && matches!(
            tool,
            "click" | "type" | "press" | "navigate" | "open" | "attach_image" | "close_tab"
        )
}

/// A call that changes or sends something, by its full tool name: an edit,
/// a real send (`message_agent`, `share_file`, `share_result`,
/// `bring_to_user`, `request_login`) or a browser action. A Bash command is
/// decided on its own ([`bash_acts`]); reading, looking up and listing
/// teammates never counts.
pub fn tool_acts(full: &str) -> bool {
    if matches!(full, "Edit" | "Write" | "MultiEdit" | "NotebookEdit") {
        return true;
    }
    let ours = format!("mcp__{}__", super::prompts::SERVER_KEY);
    if let Some(tool) = full.strip_prefix(&ours) {
        return matches!(
            tool,
            "message_agent" | "share_file" | "share_result" | "bring_to_user" | "request_login"
        );
    }
    browser_acts(full)
}

/// A Bash command that isn't a known read, for this agent's own setup.
/// Unknown counts as no progress.
pub fn bash_acts(agent_id: &str, command: &str) -> bool {
    let Ok(agent) = store::get(agent_id) else {
        return false;
    };
    let Some(ctx) = super::autoallow::Ctx::for_agent(&agent) else {
        return false;
    };
    super::autoallow::classify_command(command, &ctx) != super::autoallow::Class::Read
}

pub fn note_act(agent_id: &str, now: i64) {
    ACTS.lock()
        .unwrap_or_else(|e| e.into_inner())
        .insert(agent_id.to_string(), now);
}

fn acted_since(agent_id: &str, since: i64) -> bool {
    ACTS.lock()
        .unwrap_or_else(|e| e.into_inner())
        .get(agent_id)
        .is_some_and(|at| *at >= since)
}

/// The user spoke in this agent's own chat. Any word picks up a job that
/// stopped for no progress; one that hit its cap or the day's guard picks up
/// only on "keep going" (or the card's button, `text: None`) or a message that
/// names it.
pub fn user_spoke(agent_id: &str, text: Option<&str>) {
    let n = tasks::restart_jobs(agent_id, text);
    if n > 0 {
        tracing::info!(agent = %agent_id, jobs = n, "[Agents] stalled jobs picked up on the user's word");
    }
}

/// Whether the words ask for more turns: "keep going", "carry on", "go on".
/// Pure.
pub fn says_keep_going(text: &str) -> bool {
    let t = text.to_lowercase();
    ["keep going", "keep at it", "carry on", "go on", "continue"]
        .iter()
        .any(|p| t.contains(p))
}

/// Whether the words name this task: its title, or most of its words.
/// Pure.
pub fn names_task(text: &str, title: &str) -> bool {
    let (t, title) = (text.to_lowercase(), title.to_lowercase());
    !title.trim().is_empty() && (t.contains(title.trim()) || tasks::likeness(&t, &title) >= 0.6)
}

/// Whether a finished turn was the agent's own chat. A turn answering another
/// agent's request is (an assigned job carries on after it); outside text, a
/// room's and a ticketed turn aren't. A carry-on turn is one too, so the
/// chain goes on. Pure.
pub fn own_turn(no_tickets: bool, outside: bool, in_room: bool) -> bool {
    no_tickets && !outside && !in_room
}

/// Carry-on turns one job gets before it asks.
pub const CAP: u32 = 12;
/// Finished turns in a row that changed nothing before it stops.
pub const IDLE_STOP: u32 = 2;
/// Carry-ons one job gets in a day, whatever else: the runaway guard.
pub const DAY_CAP: u32 = 40;
const DAY_MS: i64 = 24 * 60 * 60 * 1000;

/// What the app knows after a finished turn. Everything is read from the
/// app's own record, never from what the agent said it did.
#[derive(Debug, Clone, Default)]
pub struct Facts {
    /// An open job of the user's is on the list.
    pub open_job: bool,
    /// The turn was this agent's own chat answering the user or a carry-on:
    /// no routine, room, outside text or owed answer.
    pub own_chat: bool,
    pub paused: bool,
    pub save_limits: bool,
    /// A card (approval) is open.
    pub card_open: bool,
    /// The reply ends on a question to the user.
    pub asked_user: bool,
    /// The turn handed work to a teammate or scheduled a check-in.
    pub waiting_on_other: bool,
    /// The turn did something real: a step beyond reading, a result, a
    /// changed file.
    pub progressed: bool,
    pub turns: u32,
    pub idle_turns: u32,
    /// Carry-ons in the last day.
    pub day_turns: u32,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Decision {
    /// Nothing to do here: not a job, not this kind of turn, or held.
    Leave,
    /// Waiting on someone or something that isn't a turn; the idle count is kept.
    Hold { idle_turns: u32 },
    /// Start the next turn.
    CarryOn { idle_turns: u32 },
    /// Stop, say so once.
    Stall { why: Stall, idle_turns: u32 },
}

/// Every rule, in order. Pure.
pub fn decide(f: &Facts) -> Decision {
    if !f.open_job || !f.own_chat || f.paused || f.save_limits {
        return Decision::Leave;
    }
    let idle = if f.progressed { 0 } else { f.idle_turns + 1 };
    if f.card_open || f.asked_user || f.waiting_on_other {
        return Decision::Hold {
            idle_turns: f.idle_turns,
        };
    }
    if idle >= IDLE_STOP {
        return Decision::Stall {
            why: Stall::NoProgress,
            idle_turns: idle,
        };
    }
    if f.turns >= CAP {
        return Decision::Stall {
            why: Stall::Cap,
            idle_turns: idle,
        };
    }
    if f.day_turns >= DAY_CAP {
        return Decision::Stall {
            why: Stall::DayCap,
            idle_turns: idle,
        };
    }
    Decision::CarryOn { idle_turns: idle }
}

/// The hidden note the next turn starts from. Names the job, when it is
/// done, when the user hears back and how many carry-ons are used.
pub fn carry_on_text(t: &Task, job: &Job, now: i64) -> String {
    let done = if job.done_when.trim().is_empty() {
        "you've shown the user the result, or asked them one question"
    } else {
        job.done_when.trim()
    };
    let due = if job.due_at > now {
        format!(" The user hears back by {}.", clock(job.due_at))
    } else {
        " The time to hear back has passed: finish it or say what is left.".to_string()
    };
    format!(
        "[Keep going: the app is carrying this job on] \"{}\" is still open. It is done when: {}.{} \
         Do the next step now; don't announce it. If it's done, call share_result and mark it done. \
         If you need the user, ask one question. If you wait on a teammate, say so. \
         (Carry-on {} of {}.)",
        t.title,
        done,
        due,
        job.turns + 1,
        CAP
    )
}

/// 12-hour local time with AM/PM ("3:30 PM").
pub fn clock(ms: i64) -> String {
    use chrono::TimeZone;
    chrono::Local
        .timestamp_millis_opt(ms)
        .single()
        .map(|d| d.format("%-I:%M %p").to_string())
        .unwrap_or_default()
}

/// When the user hears back if the ask named no time: the top of the hour
/// after the next one, inside 9 AM to 6 PM; outside that, 9:30 the next
/// working morning (today's, before 9). Pure on local time.
pub fn default_due(now: chrono::NaiveDateTime) -> chrono::NaiveDateTime {
    use chrono::{Datelike, Duration, NaiveTime, Timelike};
    let morning = |d: chrono::NaiveDate| d.and_time(NaiveTime::from_hms_opt(9, 30, 0).unwrap());
    if now.hour() < 9 {
        return morning(now.date());
    }
    let next_top = now.date().and_hms_opt(now.hour(), 0, 0).unwrap() + Duration::hours(1);
    let due = next_top + Duration::hours(1);
    let next_day = || {
        let mut d = now.date() + Duration::days(1);
        while matches!(d.weekday(), chrono::Weekday::Sat | chrono::Weekday::Sun) {
            d += Duration::days(1);
        }
        morning(d)
    };
    if due.date() != now.date() || due.hour() > 18 || (due.hour() == 18 && due.minute() > 0) {
        return next_day();
    }
    due
}

/// Local now, then [`default_due`], in ms.
pub fn default_due_ms(now_ms: i64) -> i64 {
    use chrono::TimeZone;
    let Some(local) = chrono::Local.timestamp_millis_opt(now_ms).single() else {
        return now_ms + 4 * 60 * 60 * 1000;
    };
    let due = default_due(local.naive_local());
    chrono::Local
        .from_local_datetime(&due)
        .earliest()
        .map(|d| d.timestamp_millis())
        .unwrap_or(now_ms + 4 * 60 * 60 * 1000)
}

/// The open job to carry on: a user's or assigned task in Doing or Next that
/// carries a [`Job`] not stalled; the one due soonest.
pub fn pick(open: &[Task], now: i64) -> Option<&Task> {
    open.iter()
        .filter(|t| matches!(t.source, Source::User | Source::Assigned))
        .filter(|t| matches!(t.state, State::Doing | State::Next))
        .filter(|t| {
            t.job.as_ref().is_some_and(|j| {
                j.stalled.is_none() || (j.stalled == Some(Stall::DayCap) && day_rolled(j, now))
            })
        })
        .min_by_key(|t| t.job.as_ref().map(|j| j.due_at).unwrap_or(i64::MAX))
}

/// The day's guard ran out on an earlier day.
pub fn day_rolled(job: &Job, now: i64) -> bool {
    now - job.day_start >= DAY_MS
}

/// Whether a turn did something the app can see. Pure. Not counted: the
/// agent's own text, a "still working" line, its own `task_update`, and
/// anything that only reads (a `ls`, a `git status`, a team lookup).
pub fn progress_of(acted: bool, result: bool, files: bool, user: bool) -> bool {
    acted || result || files || user
}

fn progressed_since(agent_id: &str, since: i64) -> bool {
    let log: Vec<_> = store::messages(agent_id, 40)
        .unwrap_or_default()
        .into_iter()
        .filter(|m| m.ts >= since && m.room.is_none())
        .collect();
    progress_of(
        acted_since(agent_id, since),
        log.iter().any(|m| m.result.is_some()),
        log.iter()
            .any(|m| matches!(m.kind, MessageKind::Changes | MessageKind::Session)),
        log.iter().any(|m| m.kind == MessageKind::User),
    )
}

/// Carry-ons in the last day.
    pub day_turns: u32,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Decision {
    /// Nothing to do here: not a job, not this kind of turn, or held.
    Leave,
    /// Waiting on someone or something that isn't a turn; the idle count is kept.
    Hold { idle_turns: u32 },
    /// Start the next turn.
    CarryOn { idle_turns: u32 },
    /// Stop, say so once.
    Stall { why: Stall, idle_turns: u32 },
}

/// Every rule, in order. Pure.
pub fn decide(f: &Facts) -> Decision {
    if !f.open_job || !f.own_chat || f.paused || f.save_limits {
        return Decision::Leave;
    }
    let idle = if f.progressed { 0 } else { f.idle_turns + 1 };
    if f.card_open || f.asked_user || f.waiting_on_other {
        return Decision::Hold {
            idle_turns: f.idle_turns,
        };
    }
    if idle >= IDLE_STOP {
        return Decision::Stall {
            why: Stall::NoProgress,
            idle_turns: idle,
        };
    }
    if f.turns >= CAP {
        return Decision::Stall {
            why: Stall::Cap,
            idle_turns: idle,
        };
    }
    if f.day_turns >= DAY_CAP {
        return Decision::Stall {
            why: Stall::DayCap,
            idle_turns: idle,
        };
    }
    Decision::CarryOn { idle_turns: idle }
}

/// The hidden note the next turn starts from. Names the job, when it is
/// done, when the user hears back and how many carry-ons are used.
pub fn carry_on_text(t: &Task, job: &Job, now: i64) -> String {
    let done = if job.done_when.trim().is_empty() {
        "you've shown the user the result, or asked them one question"
    } else {
        job.done_when.trim()
    };
    let due = if job.due_at > now {
        format!(" The user hears back by {}.", clock(job.due_at))
    } else {
        " The time to hear back has passed: finish it or say what is left.".to_string()
    };
    format!(
        "[Keep going: the app is carrying this job on] \"{}\" is still open. It is done when: {}.{} \
         Do the next step now; don't announce it. If it's done, call share_result and mark it done. \
         If you need the user, ask one question. If you wait on a teammate, say so. \
         (Carry-on {} of {}.)",
        t.title,
        done,
        due,
        job.turns + 1,
        CAP
    )
}

/// 12-hour local time with AM/PM ("3:30 PM").
pub fn clock(ms: i64) -> String {
    use chrono::TimeZone;
    chrono::Local
        .timestamp_millis_opt(ms)
        .single()
        .map(|d| d.format("%-I:%M %p").to_string())
        .unwrap_or_default()
}

/// When the user hears back if the ask named no time: the top of the hour
/// after the next one, inside 9 AM to 6 PM; outside that, 9:30 the next
/// working morning (today's, before 9). Pure on local time.
pub fn default_due(now: chrono::NaiveDateTime) -> chrono::NaiveDateTime {
    use chrono::{Datelike, Duration, NaiveTime, Timelike};
    let morning = |d: chrono::NaiveDate| d.and_time(NaiveTime::from_hms_opt(9, 30, 0).unwrap());
    if now.hour() < 9 {
        return morning(now.date());
    }
    let next_top = now.date().and_hms_opt(now.hour(), 0, 0).unwrap() + Duration::hours(1);
    let due = next_top + Duration::hours(1);
    let next_day = || {
        let mut d = now.date() + Duration::days(1);
        while matches!(d.weekday(), chrono::Weekday::Sat | chrono::Weekday::Sun) {
            d += Duration::days(1);
        }
        morning(d)
    };
    if due.date() != now.date() || due.hour() > 18 || (due.hour() == 18 && due.minute() > 0) {
        return next_day();
    }
    due
}

/// Local now, then [`default_due`], in ms.
pub fn default_due_ms(now_ms: i64) -> i64 {
    use chrono::TimeZone;
    let Some(local) = chrono::Local.timestamp_millis_opt(now_ms).single() else {
        return now_ms + 4 * 60 * 60 * 1000;
    };
    let due = default_due(local.naive_local());
    chrono::Local
        .from_local_datetime(&due)
        .earliest()
        .map(|d| d.timestamp_millis())
        .unwrap_or(now_ms + 4 * 60 * 60 * 1000)
}

/// The open job to carry on: a user's or assigned task in Doing or Next that
/// carries a [`Job`] not stalled; the one due soonest.
pub fn pick(open: &[Task]) -> Option<&Task> {
    open.iter()
        .filter(|t| !matches!(t.source, Source::Own))
        .filter(|t| matches!(t.state, State::Doing | State::Next))
        .filter(|t| t.job.as_ref().is_some_and(|j| j.stalled.is_none()))
        .min_by_key(|t| t.job.as_ref().map(|j| j.due_at).unwrap_or(i64::MAX))
}

/// Whether a turn did something the app can see. Pure. Not counted: the
/// agent's own text, a "still working" line, its own `task_update`.
pub fn progress_of(steps: &[super::work::StepKind], result: bool, files: bool, user: bool) -> bool {
    result || files || user || steps.iter().any(real_step)
}

fn progressed_since(agent_id: &str, since: i64) -> bool {
    let log: Vec<_> = store::messages(agent_id, 40)
        .unwrap_or_default()
        .into_iter()
        .filter(|m| m.ts >= since && m.room.is_none())
        .collect();
    let mut steps = Vec::new();
    for m in log.iter().filter(|m| m.kind == MessageKind::Agent) {
        if let Some(w) = super::work::load(agent_id, &m.id) {
            steps.extend(w.steps.into_iter().map(|s| s.kind));
        }
    }
    progress_of(
        &steps,
        log.iter().any(|m| m.result.is_some()),
        log.iter()
            .any(|m| matches!(m.kind, MessageKind::Changes | MessageKind::Session)),
        log.iter().any(|m| m.kind == MessageKind::User),
    ) || acted_since(agent_id, since)
}

/// Carry-ons in the last day.
fn day_count(job: &Job, now: i64) -> u32 {
    if now - job.day_start < DAY_MS {
        job.day_turns
    } else {
        0
    }
}

/// After a finished turn in the agent's own chat: carry the job on, hold, or
/// stop and say so. `own_chat`: the turn wasn't a routine, a room, outside
/// text or an answer owed to another agent.
pub fn after_turn(app: &AppHandle, agent_id: &str, since: i64, own_chat: bool) {
    let open = tasks::open_of(agent_id);
    let now = store::now_ms();
    let Some(task) = pick(&open, now) else { return };
    let Some(mut job) = task.job.clone() else { return };
    // The day rolled over a stop on the day's guard: it carries on.
    if job.stalled == Some(Stall::DayCap) {
        tasks::update_job(agent_id, &task.id, |j| {
            j.stalled = None;
            j.day_turns = 0;
            j.day_start = now;
        });
        job.stalled = None;
        job.day_turns = 0;
        job.day_start = now;
    }
    let Ok(agent) = store::get(agent_id) else {
        return;
    };
    let log: Vec<_> = store::messages(agent_id, 40)
        .unwrap_or_default()
        .into_iter()
        .filter(|m| m.ts >= since && m.room.is_none())
        .collect();
    let last = log.iter().rev().find(|m| m.kind == MessageKind::Agent);
    let facts = Facts {
        open_job: true,
        own_chat,
        paused: agent.paused,
        save_limits: super::usage_plan::mode().0 == super::usage_plan::Mode::Save,
        card_open: agent.pending_approvals > 0,
        asked_user: last.is_some_and(|m| m.text.trim_end().ends_with('?')),
        waiting_on_other: log.iter().any(|m| m.kind == MessageKind::SentToAgent)
            || agent
                .check_ins
                .iter()
                .any(|c| c.created_at >= since && !c.follow_up),
        progressed: progressed_since(agent_id, since),
        turns: job.turns,
        idle_turns: job.idle_turns,
        day_turns: day_count(&job, store::now_ms()),
    };
    match decide(&facts) {
        Decision::Leave => {}
        Decision::Hold { idle_turns } => {
            tasks::update_job(agent_id, &task.id, |j| j.idle_turns = idle_turns);
        }
        Decision::CarryOn { idle_turns } => {
            let text = carry_on_text(task, &job, now);
            tasks::update_job(agent_id, &task.id, |j| {
                if now - j.day_start >= DAY_MS {
                    j.day_start = now;
                    j.day_turns = 0;
                }
                j.day_turns += 1;
                j.turns += 1;
                j.idle_turns = idle_turns;
                j.last_turn_at = now;
            });
            tracing::info!(agent = %agent_id, task = %task.id, "[Agents] job carried on");
            super::runner::enqueue(app, agent_id, text, super::runner::From::App);
        }
        Decision::Stall { why, idle_turns } => {
            tasks::update_job(agent_id, &task.id, |j| {
                j.idle_turns = idle_turns;
                j.stalled = Some(why.clone());
            });
            if why == Stall::NoProgress {
                let _ = tasks::set(agent_id, &task.id, State::Waiting, Some("the user"));
            }
            let line = stall_line(&task.title, &why);
            let m = super::runner::new_message(agent_id, MessageKind::Note, line);
            let _ = super::runner::record(app, m);
        }
    }
}

/// The one quiet line a stop leaves.
pub fn stall_line(title: &str, why: &Stall) -> String {
    match why {
        Stall::NoProgress => format!(
            "Stopped carrying on “{title}”: two turns in a row changed nothing. It waits on you."
        ),
        Stall::Cap => format!(
            "Used all {CAP} carry-ons on “{title}” (most it gets is {DAY_CAP} a day). Say keep going to give it {CAP} more."
        ),
        Stall::DayCap => format!(
            "Used {DAY_CAP} carry-ons today on “{title}” (it gets {CAP} at a time). It picks up tomorrow, or say keep going."
        ),
    }
}

#[cfg(test)]
#[path = "keep_going_tests.rs"]
mod tests;

//! The Chief's own cadence: the app looks at every open goal every few
//! minutes, so the team is managed without the Chief chaining one-shot
//! check-ins (which die when one run forgets to book the next).
//!
//! Observed (Julian's Mac, Nov 28 – Dec 1 2026): the Chief kept the team
//! going with a 10-minute chain of one-time check-ins, re-booked by each
//! run; a run that didn't re-book ended the chain, owners sat idle for hours
//! on goals with a time, and the Chief reported "work is happening" instead
//! of numbers. Routines can't run more often than every 30 minutes
//! (`schedule::MIN_EVERY_MINUTES`), and a model turn every 10 minutes would
//! spend the user's limits on "nothing changed".
//!
//! **The check is the app's, never a model turn** ([`gather`], [`decide`],
//! pure). Every [`Settings::every_min`] minutes (10 by default; 5, 10, 15 or
//! 30; 0 is off) it reads each agent's open jobs (a user's or an assigned
//! line carrying a `Job`) and finds:
//!
//! - **An owner that stopped.** Open, not waiting on the user, not held, the
//!   owner not working, nothing queued for it and no check-in of its own
//!   coming, and no movement (a change to the line, a carry-on turn, a
//!   count) for [`Settings::idle_min`] (45 by default). The app wakes the
//!   owner itself, once per quiet stretch ([`Step::WakeOwner`]). A wake can't
//!   die silently: if it is still quiet [`STILL_QUIET_MS`] after that wake,
//!   the Chief hears it ([`Kind::Stalled`]).
//! - **A done waiting on the Chief's check** for [`CHECK_WAIT_MS`]
//!   ([`Kind::Checking`]): nothing is done until the Chief passes it.
//! - **A time passed with the goal still open** ([`Kind::Overdue`]).
//! - **A goal with no written bar** ([`Kind::NoBar`]): carried along in a
//!   wake, never a reason to wake on its own.
//!
//! The Chief is woken (one hidden turn, `From::App`) only when there is
//! something it hasn't been told within [`RETELL_MS`], never while it is
//! working or driven, at most [`MAX_CHIEF_WAKES_PER_HOUR`] times an hour.
//! In "Save my limits" no turn starts: the same facts go to the Chief's
//! chat as one quiet line. Quiet hours hold notifications, never work:
//! nothing here reads them (as `keep_going`). The wake leads with numbers
//! and asks for action (chase, reassign, send back, tell the user with the
//! number), never "work is happening".

use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::sync::Mutex;

use super::store::{self, MessageKind};
use super::tasks::{self, State, Task};
use crate::errors::CommandError;

const FILE: &str = "orchestra.json";
const STATE_FILE: &str = "orchestra-state.json";

/// The cadences offered; 0 is off.
pub const EVERY_CHOICES: [u32; 5] = [0, 5, 10, 15, 30];
pub const DEFAULT_EVERY_MIN: u32 = 10;
pub const DEFAULT_IDLE_MIN: u32 = 45;
/// After the app woke a quiet owner, this long with still no movement and
/// the Chief hears it.
pub const STILL_QUIET_MS: i64 = 20 * 60_000;
/// A done in Checking this long and the Chief is reminded to check it.
pub const CHECK_WAIT_MS: i64 = 10 * 60_000;
/// The same fact is told to the Chief again at most this often.
pub const RETELL_MS: i64 = 2 * 3_600_000;
pub const MAX_CHIEF_WAKES_PER_HOUR: usize = 4;
/// Most facts named in one wake.
const MAX_FACTS: usize = 8;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Settings {
    /// Minutes between the app's checks; 0 is off.
    pub every_min: u32,
    /// Minutes with no movement before an owner counts as stopped.
    pub idle_min: u32,
}

impl Default for Settings {
    fn default() -> Self {
        Settings {
            every_min: DEFAULT_EVERY_MIN,
            idle_min: DEFAULT_IDLE_MIN,
        }
    }
}

impl Settings {
    /// Only the offered cadences, and an idle wait of 15 minutes to a day.
    pub fn clamped(self) -> Settings {
        let every_min = if EVERY_CHOICES.contains(&self.every_min) {
            self.every_min
        } else {
            DEFAULT_EVERY_MIN
        };
        Settings {
            every_min,
            idle_min: self.idle_min.clamp(15, 24 * 60),
        }
    }
}

/// What the app remembers between checks.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Memo {
    pub last_check_at: i64,
    /// Fact key → when the Chief was told it.
    pub told: HashMap<String, i64>,
    /// Owner line key (`agent/task`) → when the app woke the owner for it.
    pub woken: HashMap<String, i64>,
    /// When the Chief was woken, the last hour's.
    pub chief_wakes: Vec<i64>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Kind {
    Stalled,
    Checking,
    Overdue,
    NoBar,
}

impl Kind {
    /// A fact that is worth a Chief turn by itself.
    pub fn wakes(self) -> bool {
        !matches!(self, Kind::NoBar)
    }
}

/// One open goal as the check sees it. Gathered from the app's own records.
#[derive(Debug, Clone, PartialEq)]
pub struct Goal {
    pub agent_id: String,
    pub agent: String,
    pub task: Task,
    /// The owner is working, queued or driven by the user.
    pub owner_busy: bool,
    /// The owner has a check-in of its own due within the idle wait.
    pub owner_booked: bool,
}

#[derive(Debug, Clone, PartialEq)]
pub struct Fact {
    pub kind: Kind,
    pub key: String,
    pub line: String,
}

#[derive(Debug, Clone, PartialEq)]
pub enum Step {
    /// Wake a stopped owner (agent id, task id, the text).
    WakeOwner(String, String, String),
    /// Wake the Chief with these facts.
    WakeChief(Vec<Fact>),
    /// Save my limits: the facts as one line in the Chief's chat.
    NoteChief(Vec<Fact>),
}

/// The latest movement the app saw on a line: a change to it, a carry-on
/// turn, a count. Pure.
pub fn moved_at(t: &Task) -> i64 {
    let job = t.job.as_ref();
    let counted = job
        .and_then(|j| j.counts.last().map(|(at, _)| *at))
        .unwrap_or(0);
    t.updated_at
        .max(job.map(|j| j.last_turn_at).unwrap_or(0))
        .max(counted)
}

fn line_key(g: &Goal) -> String {
    format!("{}/{}", g.agent_id, g.task.id)
}

fn mins(ms: i64) -> i64 {
    (ms / 60_000).max(1)
}

/// The facts about one goal, and whether its owner should be woken. Pure.
pub fn facts_of(g: &Goal, s: &Settings, memo: &Memo, now: i64) -> (Vec<Fact>, bool) {
    let mut out = Vec::new();
    let t = &g.task;
    let Some(job) = t.job.as_ref() else {
        return (out, false);
    };
    if !tasks::is_ask(t)
        || !matches!(t.state, State::Next | State::Doing | State::Stuck)
        || job.held
    {
        return (out, false);
    }
    let key = line_key(g);
    let title = &t.title;
    if job.checking_at > 0 {
        if now - job.checking_at >= CHECK_WAIT_MS {
            out.push(Fact {
                kind: Kind::Checking,
                key: format!("checking:{key}:{}", job.checking_at),
                line: format!(
                    "{} said “{title}” is done {} min ago and it waits on your check against its bar (task_update with owner {}, id {}: done passes it, doing sends it back with the fault in note).",
                    g.agent,
                    mins(now - job.checking_at),
                    g.agent,
                    t.id
                ),
            });
        }
        // In Checking the owner waits on the Chief: not stopped.
        return (out, false);
    }
    if job.deadline && now > job.due_at {
        out.push(Fact {
            kind: Kind::Overdue,
            key: format!("overdue:{key}:{}", job.due_at),
            line: format!(
                "{}’s “{title}” was due {} min ago and is still open{}.",
                g.agent,
                mins(now - job.due_at),
                counted(job)
            ),
        });
    }
    if job.done_when.trim().is_empty() {
        out.push(Fact {
            kind: Kind::NoBar,
            key: format!("nobar:{key}"),
            line: format!(
                "{}’s “{title}” has no written bar: say what done means (done_when) so it can be checked.",
                g.agent
            ),
        });
    }
    let idle_ms = s.idle_min as i64 * 60_000;
    let quiet = now - moved_at(t);
    let mut wake = false;
    if !g.owner_busy && !g.owner_booked && quiet >= idle_ms {
        match memo.woken.get(&key) {
            // Woken since it last moved and still quiet: the Chief hears it.
            Some(&at) if at >= moved_at(t) => {
                if now - at >= STILL_QUIET_MS {
                    out.push(Fact {
                        kind: Kind::Stalled,
                        key: format!("stalled:{key}:{at}"),
                        line: format!(
                            "{}: no movement in {} min on “{title}”, woken by the app {} min ago and still nothing{}.",
                            g.agent,
                            mins(quiet),
                            mins(now - at),
                            counted(job)
                        ),
                    });
                }
            }
            _ => wake = true,
        }
    }
    (out, wake)
}

fn counted(job: &tasks::Job) -> String {
    match job.counts.last() {
        Some((_, open)) if job.total > 0 => {
            let done = job.total.saturating_sub(*open);
            let unit = if job.unit.is_empty() { "" } else { " " };
            format!(" ({done} of {}{unit}{} done)", job.total, job.unit)
        }
        _ => String::new(),
    }
}

/// What a stopped owner is told. Pure.
pub fn owner_text(t: &Task, quiet_ms: i64) -> String {
    let bar = t
        .job
        .as_ref()
        .map(|j| j.done_when.trim())
        .filter(|b| !b.is_empty())
        .map(|b| format!(" It's done when: {b}."))
        .unwrap_or_default();
    format!(
        "[The app] No movement in {} min on “{}” ({}).{bar} Do the next step now, or say exactly what blocks you and mark the line waiting. Lead any status with the number done of the total.",
        mins(quiet_ms),
        t.title,
        t.id
    )
}

/// What the Chief is told: numbers first, then what to do. Pure.
pub fn chief_text(facts: &[Fact]) -> String {
    let mut out = String::from(
        "[The app's team check] Open goals that need you, from the app's own records:",
    );
    for f in facts.iter().take(MAX_FACTS) {
        out.push_str("\n- ");
        out.push_str(&f.line);
    }
    if facts.len() > MAX_FACTS {
        out.push_str(&format!(
            "\n- …and {} more (tasks board).",
            facts.len() - MAX_FACTS
        ));
    }
    out.push_str(
        "\nAct on each now, as a manager: check a done against its bar and pass it or send it back with the fault; chase a stopped owner, or hand its work to another agent, or split it; for a goal past its time, re-forecast from the counts and tell the user the number and the new honest time. Then one line to the user only if something changed for them, leading with the number. Never report that work is happening without a number.",
    );
    out
}

/// Every step this check takes. Pure: the caller acts on it and records it
/// in the memo ([`settle`]).
pub fn decide(
    goals: &[Goal],
    s: &Settings,
    memo: &Memo,
    chief_busy: bool,
    save: bool,
    now: i64,
) -> Vec<Step> {
    let mut steps = Vec::new();
    let mut facts = Vec::new();
    let mut woke: Vec<&str> = Vec::new();
    for g in goals {
        let (f, wake) = facts_of(g, s, memo, now);
        facts.extend(f);
        // One wake per owner per check, its oldest quiet line.
        if wake && !save && !woke.contains(&g.agent_id.as_str()) {
            woke.push(&g.agent_id);
            steps.push(Step::WakeOwner(
                g.agent_id.clone(),
                g.task.id.clone(),
                owner_text(&g.task, now - moved_at(&g.task)),
            ));
        }
    }
    let fresh: Vec<Fact> = facts
        .into_iter()
        .filter(|f| {
            memo.told
                .get(&f.key)
                .is_none_or(|&at| now - at >= RETELL_MS)
        })
        .collect();
    if !fresh.iter().any(|f| f.kind.wakes()) {
        return steps;
    }
    if save {
        steps.push(Step::NoteChief(fresh));
        return steps;
    }
    let recent = memo
        .chief_wakes
        .iter()
        .filter(|&&at| now - at < 3_600_000)
        .count();
    if chief_busy || recent >= MAX_CHIEF_WAKES_PER_HOUR {
        return steps;
    }
    steps.push(Step::WakeChief(fresh));
    steps
}

/// The memo after acting on `steps`. Pure.
pub fn settle(memo: &mut Memo, steps: &[Step], now: i64) {
    memo.last_check_at = now;
    for s in steps {
        match s {
            Step::WakeOwner(agent, task, _) => {
                memo.woken.insert(format!("{agent}/{task}"), now);
            }
            Step::WakeChief(facts) | Step::NoteChief(facts) => {
                for f in facts {
                    memo.told.insert(f.key.clone(), now);
                }
                if matches!(s, Step::WakeChief(_)) {
                    memo.chief_wakes.push(now);
                }
            }
        }
    }
    memo.chief_wakes.retain(|&at| now - at < 3_600_000);
    memo.told.retain(|_, &mut at| now - at < 2 * RETELL_MS);
    memo.woken
        .retain(|_, &mut at| now - at < 7 * 24 * 3_600_000);
}

/// A check is due. Pure.
pub fn due(s: &Settings, memo: &Memo, now: i64) -> bool {
    s.every_min > 0 && now - memo.last_check_at >= s.every_min as i64 * 60_000
}

/* ------------------------------------------------------------ the app */

static LOCK: Mutex<()> = Mutex::new(());

fn read<T: serde::de::DeserializeOwned + Default>(name: &str, what: &str) -> T {
    store::agents_root()
        .ok()
        .and_then(|r| super::survive::read_kept(&r.join(name), what))
        .unwrap_or_default()
}

fn write<T: Serialize>(name: &str, v: &T) -> Result<(), CommandError> {
    let json = serde_json::to_vec_pretty(v).map_err(super::err_other)?;
    store::write_atomic(&store::agents_root()?.join(name), &json)
}

pub fn settings() -> Settings {
    read::<Settings>(FILE, "the team check settings").clamped()
}

pub fn set_settings(s: Settings) -> Result<Settings, CommandError> {
    let s = s.clamped();
    let _g = LOCK.lock().unwrap_or_else(|e| e.into_inner());
    write(FILE, &s)?;
    Ok(s)
}

/// The open goals across the team, with whether each owner is busy or has
/// its own wake coming.
fn gather(s: &Settings, now: i64) -> Vec<Goal> {
    let idle_ms = s.idle_min as i64 * 60_000;
    let mut goals = Vec::new();
    for agent in store::list().unwrap_or_default() {
        if agent.hidden || agent.paused {
            continue;
        }
        let owner_busy = super::runner::driven(&agent.id)
            || super::runner::queued(&agent.id)
            || super::runner::status_of(&agent.id).state != "idle";
        let owner_booked = agent.check_ins.iter().any(|c| {
            !c.paused && c.watch.is_none() && c.next_at > now && c.next_at - now <= idle_ms
        });
        for task in tasks::open_of(&agent.id) {
            if task.job.is_some() {
                goals.push(Goal {
                    agent_id: agent.id.clone(),
                    agent: agent.name.clone(),
                    task,
                    owner_busy,
                    owner_booked,
                });
            }
        }
    }
    goals
}

/// From the scheduler's tick: run the team check when it is due.
pub fn tick(app: &tauri::AppHandle) {
    let now = store::now_ms();
    let s = settings();
    let _g = LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let mut memo: Memo = read(STATE_FILE, "the team check state");
    if !due(&s, &memo, now) {
        return;
    }
    let Some(chief) = store::list()
        .unwrap_or_default()
        .into_iter()
        .find(|a| a.is_main)
    else {
        return;
    };
    let goals = gather(&s, now);
    let chief_busy = super::runner::driven(&chief.id)
        || super::runner::queued(&chief.id)
        || super::runner::status_of(&chief.id).state != "idle"
        || chief.paused;
    let save = super::usage_plan::mode().0 == super::usage_plan::Mode::Save;
    let steps = decide(&goals, &s, &memo, chief_busy, save, now);
    for step in &steps {
        match step {
            Step::WakeOwner(agent, task, text) => {
                tracing::info!(agent = %agent, task = %task, "[Agents] team check woke a stopped owner");
                super::runner::enqueue(app, agent, text.clone(), super::runner::From::App);
            }
            Step::WakeChief(facts) => {
                tracing::info!(facts = facts.len(), "[Agents] team check woke the Chief");
                super::runner::enqueue(app, &chief.id, chief_text(facts), super::runner::From::App);
            }
            Step::NoteChief(facts) => {
                let line = format!(
                    "Team check (Save my limits, no turn started): {}",
                    facts
                        .iter()
                        .map(|f| f.line.as_str())
                        .collect::<Vec<_>>()
                        .join(" ")
                );
                let _ = super::runner::record(
                    app,
                    super::runner::new_message(&chief.id, MessageKind::Note, line),
                );
            }
        }
    }
    settle(&mut memo, &steps, now);
    if let Err(e) = write(STATE_FILE, &memo) {
        tracing::warn!(error = %e, "team check state not saved");
    }
}

#[cfg(test)]
#[path = "orchestra_tests.rs"]
mod tests;

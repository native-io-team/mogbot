//! The away plan: when the user goes to bed or away, every open initiative
//! gets a target before they go, not only the hot ones.
//!
//! Observed (Julian, Nov 28 – Dec 1 2026): the Chief's bedtime plans covered
//! the two or three initiatives in the news and the rest sat untouched till
//! morning; "work is happening" came back instead of results.
//!
//! `away_plan` (the Chief's) takes when the user is back and one target per
//! open goal: its bar (`done_when`, what will be true) and its time. The app
//! lists the open goals itself ([`is_open_goal`]: a user's or an assigned
//! line with a job, open and not waiting on the user, not held, any agent)
//! and **refuses the plan while one has no target** ([`missing`]), naming
//! each, so nothing is left out by the model's choice. A line that already
//! has a bar and a time counts. A time only fills in where the line has none
//! (a user's time is never moved), as the team's own target (`team_time`).
//! On success each target is written on its line (`tasks::set_goal`: the pace
//! checks and the Chief's check against the bar follow from there), the
//! window is kept in `away.json`, and the plan is one line in the Chief's
//! chat with every row. The team check (`orchestra`) runs all night either
//! way.

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use super::store::{self, MessageKind};
use super::tasks::{self, Goal, Source, State, Task};

pub const TOOL: &str = "away_plan";
pub const DESCRIPTION: &str = "When the user goes to bed or away: set a target on EVERY open goal of the team before they go, not only the hot ones. `back_in_minutes` (when they're back), `targets`: one per open goal {owner (agent name), task (its line id), done_when (the bar: what will be true by then, with the number), due_in_minutes (else it's due when they're back)}. The app lists the open goals itself and refuses the plan while any has no target, naming each; a line that already has a bar and a time counts. Accepted, each target goes on its line (pace checks and your check against the bar follow) and the plan is posted in your chat. Then tell the user in one short line, leading with how many goals have targets.";

const FILE: &str = "away.json";
const MAX_ROWS: usize = 40;

pub fn schema() -> Value {
    json!({
        "type": "object",
        "properties": {
            "back_in_minutes": { "type": "integer", "description": "Minutes until the user is back." },
            "targets": {
                "type": "array",
                "items": {
                    "type": "object",
                    "properties": {
                        "owner": { "type": "string" },
                        "task": { "type": "string" },
                        "done_when": { "type": "string" },
                        "due_in_minutes": { "type": "integer" }
                    },
                    "required": ["owner", "task", "done_when"]
                }
            }
        },
        "required": ["back_in_minutes", "targets"]
    })
}

/// One open goal on someone's list.
#[derive(Debug, Clone, PartialEq)]
pub struct Row {
    pub agent_id: String,
    pub agent: String,
    pub task: Task,
}

/// One target the Chief gave.
#[derive(Debug, Clone, PartialEq, Deserialize)]
pub struct Target {
    pub owner: String,
    pub task: String,
    #[serde(default)]
    pub done_when: String,
    #[serde(default)]
    pub due_in_minutes: Option<i64>,
}

/// The window kept while the user is away.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Away {
    pub set_at: i64,
    pub back_at: i64,
    pub goals: usize,
}

/// A line that is an open goal worth a target. A line waiting on the user
/// isn't: the user is the one leaving, so nobody can move it. Pure.
pub fn is_open_goal(t: &Task) -> bool {
    matches!(t.source, Source::User | Source::Assigned)
        && matches!(t.state, State::Next | State::Doing | State::Stuck)
        && t.job.as_ref().is_some_and(|j| !j.held)
}

/// The line already carries a target: a bar and a time. Pure.
pub fn has_target(t: &Task) -> bool {
    t.job
        .as_ref()
        .is_some_and(|j| !j.done_when.trim().is_empty() && j.deadline)
}

fn names(r: &Row, owner: &str, task: &str) -> bool {
    let task = task.trim();
    r.agent.eq_ignore_ascii_case(owner.trim())
        && (r.task.id == task || (task.len() >= 4 && r.task.id.starts_with(task)))
}

/// The open goals the targets leave without one, as lines to say. A target
/// is a bar (its time is the one given, else when the user is back); a line
/// already carrying a bar and a time counts. Pure.
pub fn missing(rows: &[Row], targets: &[Target]) -> Vec<String> {
    rows.iter()
        .filter(|r| {
            // A target's time defaults to when the user is back.
            let given = targets
                .iter()
                .any(|t| names(r, &t.owner, &t.task) && !t.done_when.trim().is_empty());
            !given && !has_target(&r.task)
        })
        .map(|r| {
            let j = r.task.job.as_ref();
            let lacks = match (
                j.is_some_and(|j| !j.done_when.trim().is_empty()),
                j.is_some_and(|j| j.deadline),
            ) {
                (false, false) => "no bar, no time",
                (false, true) => "no bar",
                _ => "no time",
            };
            format!("{}’s “{}” ({}): {lacks}", r.agent, r.task.title, r.task.id)
        })
        .collect()
}

/// Targets that name no open goal (a typo, a closed line). Pure.
pub fn unknown(rows: &[Row], targets: &[Target]) -> Vec<String> {
    targets
        .iter()
        .filter(|t| !rows.iter().any(|r| names(r, &t.owner, &t.task)))
        .map(|t| format!("{} {}", t.owner, t.task))
        .collect()
}

/// The plan as one line per goal, for the Chief's chat. Pure.
pub fn plan_text(rows: &[Row], back_at: i64, now: i64) -> String {
    let mut out = format!(
        "Away plan: {} open goals, each with a target, until {}.",
        rows.len(),
        super::deadline::when_label(back_at, now)
    );
    for r in rows.iter().take(MAX_ROWS) {
        let j = r.task.job.as_ref();
        let bar = j.map(|j| j.done_when.trim()).unwrap_or("");
        let due = j
            .filter(|j| j.deadline)
            .map(|j| super::deadline::when_label(j.due_at, now))
            .unwrap_or_default();
        out.push_str(&format!(
            "\n- {}: “{}” — {bar} by {due}",
            r.agent, r.task.title
        ));
    }
    if rows.len() > MAX_ROWS {
        out.push_str(&format!("\n- …and {} more", rows.len() - MAX_ROWS));
    }
    out
}

fn rows_now() -> Vec<Row> {
    let mut rows = Vec::new();
    for a in store::list().unwrap_or_default() {
        if a.hidden {
            continue;
        }
        for task in tasks::open_of(&a.id) {
            if is_open_goal(&task) {
                rows.push(Row {
                    agent_id: a.id.clone(),
                    agent: a.name.clone(),
                    task,
                });
            }
        }
    }
    rows
}

/// `away_plan`.
pub fn run(app: &tauri::AppHandle, caller: &store::Agent, args: &Value) -> Result<String, String> {
    let (text, line) = plan(caller, args)?;
    let _ = super::runner::record(
        app,
        super::runner::new_message(&caller.id, MessageKind::Note, line),
    );
    let _ = tauri::Emitter::emit(app, super::runner::EVENT_REGISTRY, ());
    Ok(text)
}

/// Everything `away_plan` does but the chat line: (the tool's answer, the
/// line). Writes the targets and the window.
pub fn plan(caller: &store::Agent, args: &Value) -> Result<(String, String), String> {
    if !caller.is_main {
        return Err("The away plan is the Chief's.".into());
    }
    let back = args
        .get("back_in_minutes")
        .and_then(Value::as_i64)
        .filter(|m| *m > 0)
        .ok_or("`back_in_minutes` is required: when the user is back.")?;
    let targets: Vec<Target> =
        serde_json::from_value(args.get("targets").cloned().unwrap_or(json!([]))).map_err(|e| {
            format!("`targets` is a list of {{owner, task, done_when, due_in_minutes}}: {e}")
        })?;
    let rows = rows_now();
    let lacking = missing(&rows, &targets);
    if !lacking.is_empty() {
        return Err(format!(
            "Not set: {} of {} open goals have no target yet. Every one gets a bar and a time before the user goes, not only the hot ones:\n- {}\nAdd a target for each (or drop a line that's no longer wanted, with its reason) and call away_plan again.",
            lacking.len(),
            rows.len(),
            lacking.join("\n- ")
        ));
    }
    let now = store::now_ms();
    for t in &targets {
        if let Some(r) = rows.iter().find(|r| names(r, &t.owner, &t.task)) {
            let goal = Goal {
                done_when: t.done_when.clone(),
                due_in_minutes: t.due_in_minutes.or(Some(back)),
            };
            tasks::update_job(&r.agent_id, &r.task.id, |j| tasks::set_goal(j, &goal, now));
        }
    }
    let back_at = now + back.min(7 * 24 * 60) * 60_000;
    let away = Away {
        set_at: now,
        back_at,
        goals: rows.len(),
    };
    if let Ok(root) = store::agents_root() {
        if let Ok(json) = serde_json::to_vec_pretty(&away) {
            let _ = store::write_atomic(&root.join(FILE), &json);
        }
    }
    let fresh = rows_now();
    let line = plan_text(&fresh, back_at, now);
    let stray = unknown(&rows, &targets);
    let tail = if stray.is_empty() {
        String::new()
    } else {
        format!(
            " These named no open goal and were skipped: {}.",
            stray.join(", ")
        )
    };
    Ok((
        format!(
            "Set: {} open goals, each with a target. The plan is in your chat; the app checks the team all night and wakes you on a stall, a done to check or a missed time.{tail} Tell the user in one short line, leading with the number.",
            fresh.len()
        ),
        line,
    ))
}

#[cfg(test)]
#[path = "away_tests.rs"]
mod tests;

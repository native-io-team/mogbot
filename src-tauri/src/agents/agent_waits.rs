//! A wait between agents, told to the Chief once.
//!
//! A line in Waiting whose `waiting_on` names a teammate (not the user) is
//! one agent waiting on another. After [`AFTER_MS`] the Chief's chat gets one
//! line saying who waits on whom, for what and how long: once per wait (a
//! line set to Waiting again is a new wait), never to the user, never twice.
//! The waiting-on-user re-raise skips these lines ([`waits_on_teammate`]).
//!
//! What was told is kept in `agent-waits-told.json` beside the agents, keyed
//! by agent, line and the moment it went Waiting, so a restart never tells
//! it again.

use serde::{Deserialize, Serialize};
use std::collections::BTreeSet;
use std::path::PathBuf;

use super::store;
use super::tasks::{self, State, Task};

/// How long a wait between agents runs before the Chief hears of it.
pub const AFTER_MS: i64 = 4 * 3_600_000;
/// Told keys kept, newest last.
const KEEP: usize = 500;
const FILE: &str = "agent-waits-told.json";

/// A teammate, as the check needs it.
#[derive(Debug, Clone, PartialEq)]
pub struct Mate {
    pub id: String,
    pub name: String,
}

/// Words that make a wait the user's, whoever else it names.
const USER_WORDS: &[&str] = &["user", "you", "your"];

fn whole(hay: &str, word: &str, fold: bool) -> bool {
    let (hay, word) = if fold {
        (hay.to_lowercase(), word.to_lowercase())
    } else {
        (hay.to_string(), word.to_string())
    };
    let bytes = hay.as_bytes();
    let mut from = 0;
    while let Some(at) = hay[from..].find(&word) {
        let start = from + at;
        let end = start + word.len();
        let before = start == 0 || !bytes[start - 1].is_ascii_alphanumeric();
        let after = end >= bytes.len() || !bytes[end].is_ascii_alphanumeric();
        if before && after {
            return true;
        }
        from = end;
    }
    false
}

/// The teammate a waiting line waits on, when it names one (as written,
/// so "Access" the agent isn't "access to Stripe") and not the user. Pure.
pub fn waits_on_teammate<'a>(t: &Task, me: &str, team: &'a [Mate]) -> Option<&'a Mate> {
    if t.state != State::Waiting {
        return None;
    }
    let on = t.waiting_on.as_deref()?.trim();
    if on.is_empty() || USER_WORDS.iter().any(|w| whole(on, w, true)) {
        return None;
    }
    team.iter()
        .filter(|m| m.id != me && !m.name.trim().is_empty())
        .find(|m| whole(on, m.name.trim(), false))
}

/// The key one wait is told under. Pure.
pub fn key(agent_id: &str, t: &Task) -> String {
    format!("{agent_id}:{}:{}", t.id, t.updated_at)
}

/// The Chief's line. Pure.
pub fn line(waiter: &str, on: &str, title: &str, waited_ms: i64) -> String {
    format!(
        "{waiter} has been waiting {} on {on} for \"{title}\". Worth a nudge to {on}, or a word with {waiter}.",
        tasks::age(waited_ms)
    )
}

/// The waits to tell now from one agent's open lines: (key, line). Pure.
pub fn due(
    waiter: &Mate,
    open: &[Task],
    team: &[Mate],
    told: &BTreeSet<String>,
    now: i64,
) -> Vec<(String, String)> {
    open.iter()
        .filter(|t| now - t.updated_at >= AFTER_MS)
        .filter_map(|t| {
            let on = waits_on_teammate(t, &waiter.id, team)?;
            let k = key(&waiter.id, t);
            (!told.contains(&k)).then(|| {
                (
                    k,
                    line(&waiter.name, &on.name, &t.title, now - t.updated_at),
                )
            })
        })
        .collect()
}

#[derive(Debug, Default, Serialize, Deserialize)]
struct Told {
    #[serde(default)]
    keys: Vec<String>,
}

fn told_path() -> Option<PathBuf> {
    Some(store::agents_root().ok()?.join(FILE))
}

fn read_told() -> Vec<String> {
    told_path()
        .and_then(|p| std::fs::read_to_string(p).ok())
        .and_then(|s| serde_json::from_str::<Told>(&s).ok())
        .map(|t| t.keys)
        .unwrap_or_default()
}

fn write_told(keys: &[String]) {
    let Some(path) = told_path() else { return };
    let start = keys.len().saturating_sub(KEEP);
    let body = serde_json::to_vec(&Told {
        keys: keys[start..].to_vec(),
    })
    .unwrap_or_default();
    let tmp = path.with_extension("json.tmp");
    if store::write_private(&tmp, &body).is_ok() {
        let _ = std::fs::rename(&tmp, &path);
    }
}

/// From the task tick: each agent-to-agent wait past [`AFTER_MS`], told to
/// the Chief once. The told mark is written before the line goes out, so a
/// crash can drop a line but never repeat one.
pub fn tell_chief(app: &tauri::AppHandle, now: i64) {
    let agents = store::list().unwrap_or_default();
    let Some(chief) = agents.iter().find(|a| a.is_main) else {
        return;
    };
    let team: Vec<Mate> = agents
        .iter()
        .filter(|a| !a.hidden)
        .map(|a| Mate {
            id: a.id.clone(),
            name: a.name.clone(),
        })
        .collect();
    let mut keys = read_told();
    let told: BTreeSet<String> = keys.iter().cloned().collect();
    let mut lines = Vec::new();
    for waiter in team.iter().filter(|m| m.id != chief.id) {
        for (k, l) in due(waiter, &tasks::open_of(&waiter.id), &team, &told, now) {
            keys.push(k);
            lines.push(l);
        }
    }
    if lines.is_empty() {
        return;
    }
    write_told(&keys);
    for l in lines {
        let msg = super::runner::new_message(&chief.id, store::MessageKind::Note, l);
        let _ = super::runner::record(app, msg);
    }
    tracing::info!("[Agents] told the Chief about waits between agents");
}

#[cfg(test)]
#[path = "agent_waits_tests.rs"]
mod tests;

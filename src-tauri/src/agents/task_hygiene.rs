//! Task hygiene: old open lines the app proposes to close, by plain rules,
//! with one tap to close them and one Undo that puts each back exactly.
//!
//! Only lines open longer than [`OLD_MS`] are looked at, never one the user
//! put on hold. A line is proposed when it was delivered (its own delivered
//! message, or a result card after it that names it or says the same),
//! replaced (a newer open line says the same thing, unless the older one
//! carries the user's own time or bar), or never started (nothing moved it in
//! a day, it isn't waiting on the user, and it isn't the user's own ask: an
//! untouched user ask is a miss the Chief's board shows as stale, never
//! something to drop quietly, and a line with a time still ahead isn't
//! late). Nothing here closes a line
//! on its own: the user's tap does ([`close`]), and [`undo`] restores every
//! line still as the close left it (a line changed since is left alone).

use serde::{Deserialize, Serialize};

use super::tasks::{self, likeness, Source, State, Task, SAME};

/// How long a line must be open before hygiene looks at it.
pub const OLD_MS: i64 = 24 * 3_600_000;
/// A newer line this alike replaces an older one.
pub const REPLACED_LIKENESS: f32 = 0.8;

/// Why a line is proposed for closing.
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq, PartialOrd, Ord)]
#[serde(rename_all = "snake_case")]
pub enum Why {
    /// A result card or reply after it names it: closed as done.
    Delivered,
    /// A newer open line says the same: dropped.
    Replaced,
    /// Open a day and nothing moved it: dropped.
    NeverStarted,
}

impl Why {
    /// The state a close leaves the line in.
    pub fn closes_as(self) -> State {
        match self {
            Why::Delivered => State::Done,
            Why::Replaced | Why::NeverStarted => State::Dropped,
        }
    }
    /// The reason written on the closed line.
    pub fn note(self) -> &'static str {
        match self {
            Why::Delivered => "Closed by hygiene: delivered",
            Why::Replaced => "Closed by hygiene: replaced by a newer line",
            Why::NeverStarted => "Closed by hygiene: never started",
        }
    }
}

/// One line proposed, with the version it was read at.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Pick {
    pub id: String,
    pub title: String,
    pub why: Why,
    pub version: u32,
}

/// What the agent showed after a line was added: a result card's title or a
/// reply's text, with when (ms).
#[derive(Debug, Clone)]
pub struct Said {
    pub at: i64,
    pub text: String,
    /// A result card's title. Only result cards deliver: a reply naming the
    /// id may only be "starting <id>".
    pub result: bool,
}

/// Whether `said` delivered `t`. Pure.
fn delivered(t: &Task, said: &[Said]) -> bool {
    t.delivered_msg.is_some()
        || said
            .iter()
            .filter(|s| s.result && s.at > t.created_at)
            .any(|s| s.text.contains(&t.id) || likeness(&s.text, &t.title) >= SAME)
}

/// The user's own time (not one the team set) or bar on the line.
fn carries_users_terms(t: &Task) -> bool {
    t.job
        .as_ref()
        .is_some_and(|j| (j.deadline && !j.team_time) || !j.done_when.trim().is_empty())
}

/// A time on the line that hasn't come yet.
fn due_ahead(t: &Task, now: i64) -> bool {
    t.job.as_ref().is_some_and(|j| j.due_at > now)
}

/// The open lines hygiene would close, in list order. Pure.
pub fn picks(open: &[Task], said: &[Said], now: i64) -> Vec<Pick> {
    open.iter()
        .filter(|t| t.state.is_open() && now - t.created_at >= OLD_MS)
        .filter(|t| !t.job.as_ref().is_some_and(|j| j.held))
        // A standing job ends only when the user drops it by hand.
        .filter(|t| !super::standing::is_standing(t))
        .filter_map(|t| {
            let why = if delivered(t, said) {
                Why::Delivered
            } else if !carries_users_terms(t)
                && open.iter().any(|n| {
                    n.id != t.id
                        && n.state.is_open()
                        && n.created_at > t.created_at
                        && likeness(&n.title, &t.title) >= REPLACED_LIKENESS
                })
            {
                Why::Replaced
            } else if t.source != Source::User
                && !due_ahead(t, now)
                && t.state != State::Waiting
                && t.state != State::Doing
                && now - t.updated_at >= OLD_MS
                && t.updated_at == t.created_at
            {
                Why::NeverStarted
            } else {
                return None;
            };
            Some(Pick {
                id: t.id.clone(),
                title: t.title.clone(),
                why,
                version: t.current_version(),
            })
        })
        .collect()
}

/// "Close 12 old lines? 8 delivered, 3 replaced by newer ones, 1 never
/// started.", then each line's title and why, so the user can judge each
/// one, not a number. `None` when there is nothing to propose. Pure.
pub fn proposal_text(picks: &[Pick]) -> Option<String> {
    if picks.is_empty() {
        return None;
    }
    let n = |w: Why| picks.iter().filter(|p| p.why == w).count();
    let parts: Vec<String> = [
        (n(Why::Delivered), "delivered"),
        (n(Why::Replaced), "replaced by newer ones"),
        (n(Why::NeverStarted), "never started"),
    ]
    .into_iter()
    .filter(|(c, _)| *c > 0)
    .map(|(c, w)| format!("{c} {w}"))
    .collect();
    let lines = if picks.len() == 1 { "line" } else { "lines" };
    let each: Vec<String> = picks
        .iter()
        .map(|p| {
            let why = match p.why {
                Why::Delivered => "delivered",
                Why::Replaced => "replaced by a newer line",
                Why::NeverStarted => "never started",
            };
            format!("\n- {} ({why})", p.title)
        })
        .collect();
    Some(format!(
        "Close {} old {lines}? {}.{}",
        picks.len(),
        parts.join(", "),
        each.concat()
    ))
}

/// What a close changed: each line as it was before, and the version the
/// close left it at, so [`undo`] puts back only what nobody touched since.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Closed {
    pub before: Task,
    pub closed_version: u32,
}

/// Close `picks` on a list. A line that changed since it was picked (another
/// version) or is no longer open is skipped. Pure over the list.
pub fn close_in(list: &mut [Task], picks: &[Pick], now: i64) -> Vec<Closed> {
    let mut out = Vec::new();
    for p in picks {
        let Some(t) = list.iter_mut().find(|t| t.id == p.id) else {
            continue;
        };
        if !t.state.is_open() || t.current_version() != p.version {
            continue;
        }
        let before = t.clone();
        t.state = p.why.closes_as();
        t.note = Some(p.why.note().to_string());
        t.waiting_on = None;
        t.updated_at = now;
        t.version = t.current_version() + 1;
        out.push(Closed {
            before,
            closed_version: t.version,
        });
    }
    out
}

/// Put back what [`close_in`] closed, each line exactly as before, unless it
/// changed since the close. Returns how many came back. Pure over the list.
pub fn undo_in(list: &mut [Task], closed: &[Closed]) -> usize {
    let mut n = 0;
    for c in closed {
        if let Some(t) = list.iter_mut().find(|t| t.id == c.before.id) {
            if t.current_version() == c.closed_version {
                let next = c.closed_version + 1;
                *t = c.before.clone();
                // Still counts up: an update made on the closed line is stale.
                t.version = next;
                n += 1;
            }
        }
    }
    n
}

/// [`close_in`] on an agent's saved list.
pub fn close(agent_id: &str, picks: &[Pick]) -> Vec<Closed> {
    let now = super::store::now_ms();
    tasks::edit_list(agent_id, |list| close_in(list, picks, now))
}

/// [`undo_in`] on an agent's saved list.
pub fn undo(agent_id: &str, closed: &[Closed]) -> usize {
    tasks::edit_list(agent_id, |list| undo_in(list, closed))
}

#[cfg(test)]
#[path = "task_hygiene_tests.rs"]
mod tests;

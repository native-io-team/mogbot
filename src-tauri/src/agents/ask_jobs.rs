//! Every ask is a tracked job, and it carries on by itself.
//!
//! When the user's own message starts a turn (the gate of
//! `done_status::begin`: the agent's own chat, never a routine, a room, a
//! pick-up, another agent or outside text), the app puts the ask on the
//! agent's list as a line of the user's (`tasks::Source::User`) carrying a
//! `tasks::Job`: set when the user gave it, due by the default rule
//! (`keep_going::default_due_ms`), which is also when it is next woken if
//! nothing else moves it (the chase, `tasks::tick`). `keep_going` then
//! carries it on turn after turn until it is done or waits on the user.
//!
//! - **Made before the turn, not after.** The line is there when the turn
//!   ends, so the first carry-on never misses it (the old way, `tasks_keep`,
//!   found missed asks after the turn with a capped call; it stays as the
//!   backstop for asks made mid-turn).
//! - **Its bar follows.** The sealed done-check (`checker::write_bar_if_ask`)
//!   lands a few seconds later and becomes the job's `done_when`
//!   ([`set_bar`]), unless one was already set (the Chief's bar wins).
//! - **No line for a "thanks" or a "yes".** A plain acknowledgement is
//!   skipped at once ([`is_ack`]); anything else the writer says asks for
//!   nothing ("none") is taken off again if this turn made it ([`not_an_ask`]).
//! - **Never twice.** An open line of the user's alike in words
//!   (`tasks::likeness` ≥ `tasks::SAME`) is the same ask: it is bumped and
//!   its scope marked as changed, not doubled.
//!
//! The ledger of what each check spent stays in `jobs` (by message line).

use super::keep_going;
use super::store;
use super::tasks::{self, Job, Source, State, Task};

/// What [`open`] did: the line, and whether this turn made it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Opened {
    pub id: String,
    pub fresh: bool,
}

/// Words that only acknowledge, never ask. Lower-case, no punctuation.
const ACKS: [&str; 28] = [
    "thanks",
    "thank you",
    "thx",
    "ty",
    "ok",
    "okay",
    "k",
    "yes",
    "yep",
    "yeah",
    "no",
    "nope",
    "sure",
    "great",
    "perfect",
    "nice",
    "cool",
    "got it",
    "sounds good",
    "awesome",
    "love it",
    "good",
    "lol",
    "haha",
    "👍",
    "🙏",
    "ok thanks",
    "thanks!",
];

/// A message that only acknowledges ("thanks", "ok", "yes", "👍"). Pure.
pub fn is_ack(text: &str) -> bool {
    let t: String = text
        .trim()
        .to_lowercase()
        .chars()
        .filter(|c| !matches!(c, '.' | '!' | ',' | '?'))
        .collect();
    let t = t.split_whitespace().collect::<Vec<_>>().join(" ");
    t.is_empty() || ACKS.contains(&t.as_str())
}

/// [`open`] on a list already held. Pure on the list.
pub fn open_in(tasks: &mut Vec<Task>, msg_id: &str, text: &str, now: i64) -> Option<Opened> {
    if is_ack(text) {
        return None;
    }
    let title = tasks::title_of(text);
    if title.is_empty() {
        return None;
    }
    let (id, bumped) = tasks::add_in(tasks, title, Source::User, None, now);
    let t = tasks.iter_mut().find(|t| t.id == id)?;
    if t.asked_msg.is_none() {
        t.asked_msg = Some(msg_id.to_string());
    }
    // A line from before every ask was a job gets one now.
    let j = t.job.get_or_insert_with(|| Job {
        due_at: keep_going::default_due_ms(now),
        ..Job::default()
    });
    if j.set_at == 0 {
        j.set_at = now;
    }
    if j.due_at == 0 {
        j.due_at = keep_going::default_due_ms(now);
    }
    if bumped {
        // The user spoke again on it: what is wanted may have changed.
        j.scope_at = now;
        if t.state == State::Waiting {
            t.state = State::Next;
            t.waiting_on = None;
        }
    }
    Some(Opened { id, fresh: !bumped })
}

/// Put the user's ask (their message `msg_id`) on the agent's list as a job,
/// or bump the open line that is already that ask. `None` for a plain
/// acknowledgement.
pub fn open(agent_id: &str, msg_id: &str, text: &str) -> Option<Opened> {
    if store::is_gone(agent_id) {
        return None;
    }
    let now = store::now_ms();
    let opened = tasks::edit_list(agent_id, |list| open_in(list, msg_id, text, now));
    if let Some(o) = &opened {
        tracing::info!(agent = %agent_id, task = %o.id, fresh = o.fresh, "[Agents] the user's ask is a job");
    }
    opened
}

/// The done-check as the job's bar, unless it has one. Pure on the list.
pub fn set_bar_in(tasks: &mut [Task], id: &str, bar: &str) -> bool {
    let bar = bar.trim();
    let Some(j) = tasks
        .iter_mut()
        .find(|t| t.id == id && t.state.is_open())
        .and_then(|t| t.job.as_mut())
    else {
        return false;
    };
    if bar.is_empty() || !j.done_when.trim().is_empty() {
        return false;
    }
    j.done_when = bar.chars().take(200).collect();
    true
}

/// The written done-check arrived: it becomes the job's `done_when`.
pub fn set_bar(agent_id: &str, id: &str, bar: &str) -> bool {
    tasks::edit_list(agent_id, |list| set_bar_in(list, id, bar))
}

/// Take off a line this turn made when the writer says the message asks for
/// nothing: only while nobody has touched it since (same version, still
/// open, no bar). A bumped line was an ask before and stays. Pure on the list.
pub fn not_an_ask_in(tasks: &mut Vec<Task>, opened: &Opened) -> bool {
    if !opened.fresh {
        return false;
    }
    let before = tasks.len();
    tasks.retain(|t| {
        !(t.id == opened.id
            && t.state.is_open()
            && t.current_version() == 1
            && t.job
                .as_ref()
                .is_none_or(|j| j.done_when.trim().is_empty() && j.turns == 0))
    });
    tasks.len() != before
}

/// [`not_an_ask_in`] on the agent's list.
pub fn not_an_ask(agent_id: &str, opened: &Opened) -> bool {
    tasks::edit_list(agent_id, |list| not_an_ask_in(list, opened))
}

#[cfg(test)]
#[path = "ask_jobs_tests.rs"]
mod tests;

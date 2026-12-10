//! An answer picks its job back up.
//!
//! A card is answered when the user gets to it, often long after the turn
//! that raised it ended, and a teammate's answer often lands while the agent
//! that asked is busy with something else. Both used to arrive with nothing
//! saying which job they belonged to: a late Allow woke the agent to make one
//! call and "carry on with what you were doing" (by then, something else), a
//! late Deny woke nothing, and a teammate's reply was one more message.
//!
//! Now:
//!
//! - **A card keeps its job.** When a card is written to an agent's chat
//!   (`store::append_message`), the line that agent is working (its `doing`
//!   task, `tasks.rs`) is recorded against the card's request id
//!   ([`stamp_card`], `<home>/card-jobs.json`). Allow / Deny cards already
//!   stay open through their turn ending and a restart (`expiry::verdict`);
//!   Stop still withdraws them and three days still closes them.
//! - **A late answer re-queues that job** ([`late_note`]): the job's line is
//!   set back to `doing` (and a no-progress stall cleared: an answer is
//!   progress), and the agent's next turn is told which job, what was
//!   answered, and what to do. An Allow grants exactly the call, as before
//!   (`mcp::answer_late`). A Deny says so and says not to run it or work
//!   around it; it never runs the action.
//! - **A teammate's answer wakes the job that asked** ([`note_asked`] when a
//!   `message_agent` request goes out, [`on_reply`] when its answer comes
//!   back): the asker's line goes back to `doing` and the answer is headed
//!   with the job, queued behind the turn in progress like any message.
//!
//! The answer gate is untouched: one answer per card (`answer_gate`), and a
//! turn answering outside text is capped exactly as before; nothing here
//! answers, allows or grants anything.

use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::Mutex;

use super::store::{self, Approval};
use super::tasks::{self, Stall, State, Task};

/// Card → job links kept per agent; the oldest go first.
const KEEP_CARDS: usize = 200;
/// Asker → helper → job links kept in all.
const KEEP_ASKS: usize = 400;

static LOCK: Mutex<()> = Mutex::new(());

fn read_map(path: &PathBuf) -> Vec<(String, String)> {
    std::fs::read_to_string(path)
        .ok()
        .and_then(|t| serde_json::from_str(&t).ok())
        .unwrap_or_default()
}

fn write_map(path: &PathBuf, map: &[(String, String)]) {
    if !store::may_write_root() {
        return;
    }
    let Ok(body) = serde_json::to_string(map) else {
        return;
    };
    if let Some(dir) = path.parent() {
        let _ = std::fs::create_dir_all(dir);
    }
    let tmp = path.with_extension("json.tmp");
    if std::fs::write(&tmp, body).is_ok() {
        let _ = std::fs::rename(&tmp, path);
    }
}

fn put(path: &PathBuf, key: &str, value: &str, keep: usize) {
    let _g = LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let mut map = read_map(path);
    map.retain(|(k, _)| k != key);
    map.push((key.to_string(), value.to_string()));
    if map.len() > keep {
        let cut = map.len() - keep;
        map.drain(..cut);
    }
    write_map(path, &map);
}

fn get(path: &PathBuf, key: &str) -> Option<String> {
    let _g = LOCK.lock().unwrap_or_else(|e| e.into_inner());
    read_map(path)
        .into_iter()
        .rev()
        .find(|(k, _)| k == key)
        .map(|(_, v)| v)
}

fn cards_path(agent_id: &str) -> Option<PathBuf> {
    store::agent_home(agent_id)
        .ok()
        .map(|h| h.join("card-jobs.json"))
}

fn asks_path() -> Option<PathBuf> {
    store::agents_root().ok().map(|r| r.join("ask-jobs.json"))
}

/// The line `agent_id` is working now: its open `doing` task.
pub fn doing_job(agent_id: &str) -> Option<Task> {
    tasks::open_of(agent_id)
        .into_iter()
        .find(|t| t.state == State::Doing)
}

/// A card is being written to `agent_id`'s chat: record the job it belongs
/// to, once (a card shown again keeps its first job).
pub fn stamp_card(agent_id: &str, card: &Approval) {
    if card.status != store::ApprovalStatus::Pending {
        return;
    }
    let Some(path) = cards_path(agent_id) else {
        return;
    };
    if get(&path, &card.request_id).is_some() {
        return;
    }
    if let Some(job) = doing_job(agent_id) {
        put(&path, &card.request_id, &job.id, KEEP_CARDS);
    }
}

/// The job a card was raised in, if one was recorded.
pub fn job_of_card(agent_id: &str, request_id: &str) -> Option<String> {
    get(&cards_path(agent_id)?, request_id)
}

/// Put job `id` back in front: `doing`, a no-progress stall cleared (an
/// answer is progress). `None` when it isn't open any more: a job finished
/// or dropped since is never revived by an old answer.
pub fn reopen(agent_id: &str, id: &str) -> Option<Task> {
    let open = tasks::find(agent_id, id).filter(|t| t.state.is_open())?;
    if open.state != State::Doing {
        tasks::set(agent_id, id, State::Doing, None).ok()?;
    }
    tasks::edit_list(agent_id, |list| {
        if let Some(t) = list.iter_mut().find(|t| t.id == id) {
            if let Some(j) = t.job.as_mut() {
                if j.stalled == Some(Stall::NoProgress) {
                    j.stalled = None;
                    j.idle_turns = 0;
                }
            }
        }
    });
    tasks::find(agent_id, id)
}

fn what_of(card: &Approval) -> String {
    match card.summary.as_deref().filter(|s| !s.trim().is_empty()) {
        Some(s) if card.detail.trim().is_empty() => s.to_string(),
        _ => card.detail.clone(),
    }
}

/// The note the agent's next turn opens with when `card`, raised in an
/// open job, is answered after nobody waits on it any more; the job is put
/// back in front. `None` when the card has no open job (the answer then
/// does what it did before).
pub fn late_note(
    agent_id: &str,
    card: &Approval,
    allow: bool,
    note: Option<&str>,
) -> Option<String> {
    let id = job_of_card(agent_id, &card.request_id)?;
    let job = reopen(agent_id, &id)?;
    let said = note
        .map(str::trim)
        .filter(|n| !n.is_empty())
        .map(|n| format!(" They said: \"{n}\"."))
        .unwrap_or_default();
    let head = format!("[Back to your job {} “{}”.", job.id, job.title);
    Some(if allow && card.plan.is_some() {
        // The plan's own line says what it covers (`plan_grant::late_line`).
        format!("{head} It is what that plan was for: carry on with this job.{said}]")
    } else if allow {
        format!(
            "{head} The user has now allowed what you asked on its card: {} — {}. Do exactly that now (the same call goes through without another card; nothing else is covered), then carry on with this job.{said}]",
            card.title,
            what_of(card)
        )
    } else {
        format!(
            "{head} The user said no to what you asked on its card: {} — {}.{said} Don't run it, don't retry it and don't work around it. Carry on with this job without it, or with what they said instead; if it can't go on, say what's left in one line and stop.]",
            card.title,
            what_of(card)
        )
    })
}

/// `asker` sent `helper` a request: remember the job it was working, so
/// the answer wakes that job.
pub fn note_asked(asker: &str, helper: &str) {
    let (Some(path), Some(job)) = (asks_path(), doing_job(asker)) else {
        return;
    };
    put(&path, &format!("{asker}>{helper}"), &job.id, KEEP_ASKS);
}

/// `helper`'s answer to `asker` is being queued: the job that asked goes
/// back in front and the answer is headed with it. The text is unchanged
/// when no open job asked.
pub fn on_reply(asker: &str, helper: &str, text: String) -> String {
    let Some(path) = asks_path() else {
        return text;
    };
    let Some(id) = get(&path, &format!("{asker}>{helper}")) else {
        return text;
    };
    let Some(job) = reopen(asker, &id) else {
        return text;
    };
    format!(
        "[This answers what you asked for your job {} “{}”: carry on with that job.]\n{text}",
        job.id, job.title
    )
}

/// Every card → job link of one agent (for tests and the desk).
pub fn card_links(agent_id: &str) -> HashMap<String, String> {
    cards_path(agent_id)
        .map(|p| read_map(&p).into_iter().collect())
        .unwrap_or_default()
}

#[cfg(test)]
#[path = "job_resume_tests.rs"]
mod tests;

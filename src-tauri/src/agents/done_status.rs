//! "Done means" under the reply: what the user will see when an ask is done,
//! and whether the agent only says so.
//!
//! When the user's own message starts a turn (in the agent's own chat; never
//! a routine, a room, another agent or outside text), the app writes its
//! done-check in a sealed call beside the turn (`checker::write_bar_if_ask`):
//! one line naming the thing (a link, a picture, a file, a number, a date and
//! its owner). A message that asks for nothing (thanks, a yes, chit-chat)
//! gets none. The record is a job (`jobs`) on the line `msg:<message id>`.
//! The ask itself goes on the agent's list as a job that carries on by
//! itself (`ask_jobs`), opened before the done-check is written; the
//! done-check becomes its bar.
//!
//! - **Running** while the turn runs; **Claimed** when it finished: the agent
//!   says it's done and nothing independent has checked. Nothing here says
//!   **Verified**: no checker runs (the reply checker failed its eval, 9 Dec;
//!   `docs/agents.md`, "Done means"). A turn that failed or was stopped
//!   leaves no line: its error says what happened.
//! - **Shown, never stored in the log:** added to the user's message on read
//!   ([`apply`], through `as_shown`, desk and phone alike), and sent again as
//!   that message when it changes. The clients draw it under the last reply
//!   after that message.
//! - **Cost:** one sealed call per such turn, on Claude Code's default model
//!   (or Codex's read-only sandbox); an estimate from the eval, whose sealed
//!   check calls ran about $0.01 and 4 s each. What each call spent is kept
//!   on the job (`jobs::spend_summary`).

use std::collections::HashMap;
use std::sync::Mutex;

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter};

use super::checker;
use super::jobs::{self, Job, Status};
use super::store::{self, AgentMessage, MessageKind};

/// The job line a message's done-check is kept on.
pub const TASK_PREFIX: &str = "msg:";
/// How far back the ask and its chat lines are read.
const LOOK_BACK: usize = 40;

/// Where the ask stands, as the user sees it.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum DoneState {
    /// The turn answering it is still running.
    Running,
    /// The turn finished: the agent says it's done; nothing checked it.
    Claimed,
}

/// The done-check on a user's message.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DoneCheck {
    pub text: String,
    pub state: DoneState,
}

/// The turn running for an agent: the message it answers, and how it ended
/// when it ended before the done-check was written (`Some(true)`: finished).
struct Turn {
    ask: AgentMessage,
    ended: Option<bool>,
}

static TURNS: Mutex<Option<HashMap<String, Turn>>> = Mutex::new(None);

fn with_turns<T>(f: impl FnOnce(&mut HashMap<String, Turn>) -> T) -> T {
    let mut g = TURNS.lock().unwrap_or_else(|e| e.into_inner());
    f(g.get_or_insert_with(HashMap::new))
}

pub fn task_id(message_id: &str) -> String {
    format!("{TASK_PREFIX}{message_id}")
}

/// The user's newest message in a chat page, and the chat lines before it
/// ("User: …", "<agent>: …", the newest `checker::MAX_BEFORE`, oldest
/// first). `None` when there is none, it says nothing, or a reply already
/// follows it. Pure.
pub fn ask_and_before(
    page: &[AgentMessage],
    agent_name: &str,
) -> Option<(AgentMessage, Vec<String>)> {
    let i = page
        .iter()
        .rposition(|m| m.kind == MessageKind::User && m.room.is_none())?;
    let ask = page[i].clone();
    // Already answered: this turn isn't the one answering it.
    if ask.text.trim().is_empty() || page[i + 1..].iter().any(|m| m.is_reply()) {
        return None;
    }
    let before: Vec<String> = page[..i]
        .iter()
        .filter(|m| {
            matches!(m.kind, MessageKind::User | MessageKind::Agent)
                && m.room.is_none()
                && !m.text.trim().is_empty()
        })
        .map(|m| match m.kind {
            MessageKind::User => format!("User: {}", m.text),
            _ => format!("{agent_name}: {}", m.text),
        })
        .collect();
    let from = before.len().saturating_sub(checker::MAX_BEFORE);
    Some((ask, before[from..].to_vec()))
}

/// The done-check a job shows. Pure.
pub fn shown(job: &Job) -> DoneCheck {
    DoneCheck {
        text: job.done_check.clone(),
        state: if job.status.is_closed() {
            DoneState::Claimed
        } else {
            DoneState::Running
        },
    }
}

/// Give each of the user's messages in a chat page its done-check.
pub fn apply(agent_id: &str, page: &mut [AgentMessage]) {
    if !page.iter().any(|m| m.kind == MessageKind::User) {
        return;
    }
    apply_jobs(&jobs::list(agent_id), page);
}

/// [`apply`] with the jobs read. Pure.
pub fn apply_jobs(jobs: &[Job], page: &mut [AgentMessage]) {
    if jobs.is_empty() {
        return;
    }
    let by_msg: HashMap<&str, &Job> = jobs
        .iter()
        .filter_map(|j| j.ask_msg.as_deref().map(|m| (m, j)))
        .collect();
    for m in page.iter_mut().filter(|m| m.kind == MessageKind::User) {
        if let Some(j) = by_msg.get(m.id.as_str()) {
            m.done_check = Some(shown(j));
        }
    }
}

fn emit(app: &AppHandle, mut ask: AgentMessage, job: &Job) {
    ask.done_check = Some(shown(job));
    let _ = app.emit(super::runner::EVENT_MESSAGE, &ask);
}

/// A turn on the user's own words starts: write the done-check of the
/// message it answers, beside the turn.
pub fn begin(app: &AppHandle, agent_id: &str, conversation: Option<&str>) {
    let Ok(agent) = store::get(agent_id) else {
        return;
    };
    let page = match conversation {
        Some(c) => store::conversation_page(agent_id, c, LOOK_BACK, None, None),
        None => store::messages(agent_id, LOOK_BACK),
    }
    .unwrap_or_default();
    let Some((ask, before)) = ask_and_before(&page, &agent.name) else {
        return;
    };
    with_turns(|t| {
        t.insert(
            agent_id.to_string(),
            Turn {
                ask: ask.clone(),
                ended: None,
            },
        )
    });
    // A turn picked back up already has its line.
    if jobs::get(agent_id, &task_id(&ask.id)).is_some() {
        return;
    }
    // The ask goes on the list as a job now, before the turn can end
    // (`ask_jobs`): its bar follows from the writer below.
    let opened = super::ask_jobs::open(agent_id, &ask.id, &ask.text);
    let app = app.clone();
    let id = agent_id.to_string();
    let engine = agent.engine;
    tauri::async_runtime::spawn(async move {
        let Some(setup) = checker::setup(engine).await else {
            return;
        };
        let Some((bar, source, spends)) =
            checker::write_bar_if_ask(&setup, &before, &ask.text).await
        else {
            // It asks for nothing: the line this turn made comes off.
            if let Some(o) = &opened {
                super::ask_jobs::not_an_ask(&id, o);
            }
            return;
        };
        if let Some(o) = &opened {
            super::ask_jobs::set_bar(&id, &o.id, &bar);
        }
        let now = store::now_ms();
        let mut job = Job::new(&id, &task_id(&ask.id), &ask.text, &bar, source, now);
        job.ask_msg = Some(ask.id.clone());
        job.bar_spend = spends;
        // The turn may have ended while the line was written.
        let ended = with_turns(|t| match t.get(&id) {
            Some(turn) if turn.ask.id == ask.id => turn.ended,
            // A newer turn began: this one is over.
            _ => Some(true),
        });
        match ended {
            Some(false) => return,
            Some(true) => {
                job.status = Status::Claimed;
                job.closed_at = Some(now);
            }
            None => {}
        }
        if let Err(e) = jobs::record(job.clone()) {
            tracing::warn!("[Jobs] Couldn't keep a done-check: {e}");
            return;
        }
        emit(&app, ask, &job);
    });
}

/// The turn ended: `finished` closes its done-check **Claimed**; a failed or
/// stopped turn's line goes (its error says what happened). Not for an
/// interrupted turn, which carries on.
pub fn end(app: &AppHandle, agent_id: &str, finished: bool) {
    let Some(ask) = with_turns(|t| {
        let turn = t.get_mut(agent_id)?;
        if turn.ended.is_some() {
            return None;
        }
        turn.ended = Some(finished);
        Some(turn.ask.clone())
    }) else {
        return;
    };
    let line = task_id(&ask.id);
    if finished {
        if let Ok(Some(job)) = jobs::close_claimed(agent_id, &line, store::now_ms()) {
            emit(app, ask, &job);
        }
    } else if jobs::remove(agent_id, &line) == Ok(true) {
        let mut ask = ask;
        ask.done_check = None;
        let _ = app.emit(super::runner::EVENT_MESSAGE, &ask);
    }
}

#[cfg(test)]
#[path = "done_status_tests.rs"]
mod tests;

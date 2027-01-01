//! `handoffs.jsonl`: what an agent asked a teammate and stopped waiting for.
//!
//! One file per asker, in its home. A line is written by the runner (never by
//! a model) when a `message_agent` call stops waiting without the answer (the
//! window passed, the user wrote, the turn was stopped), and settled by the
//! teammate's turn that answers it, however that turn ends. Append-only, so a
//! restart loses nothing: an open hand-off stays open until the teammate's
//! turn ends, which the inbox carries across a restart.
//!
//! It is what the sidebar's "Working on X for {asker}" and the phone's open
//! asks read, in place of the old task list.

use crate::agents::store::{self, AgentRef};
use serde::{Deserialize, Serialize};
use std::io::Write;
use std::path::PathBuf;

pub const FILE: &str = "handoffs.jsonl";

/// How long a settled hand-off is kept before the file is trimmed.
const KEEP_SETTLED_MS: i64 = 7 * 24 * 60 * 60 * 1000;

/// One hand-off, folded from its lines.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Handoff {
    /// The request's inbox id (the call's id).
    pub id: String,
    /// Who asked (the file's owner).
    pub asker: AgentRef,
    /// Where the user asked. Older hand-offs only knew the pair of agents.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub conversation: Option<String>,
    /// Who has it.
    pub to: AgentRef,
    /// What was asked, its first line, short.
    pub what: String,
    pub at: i64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub settled_at: Option<i64>,
    /// "answered", "failed" or "stopped".
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub outcome: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", tag = "line")]
enum Line {
    Open(Handoff),
    Settled {
        id: String,
        settled_at: i64,
        outcome: String,
    },
}

fn path(asker: &str) -> Option<PathBuf> {
    store::agent_home(asker).ok().map(|h| h.join(FILE))
}

/// What was asked, as the sidebar shows it: its first line, at most 80 characters.
pub fn short(what: &str) -> String {
    let first = what.trim().lines().next().unwrap_or("").trim();
    let mut out: String = first.chars().take(80).collect();
    if first.chars().count() > 80 {
        out.push('…');
    }
    out
}

/// Each file as last read, by path: the overview reads every agent's on
/// every registry event, and only this process writes them.
static CACHE: std::sync::LazyLock<
    std::sync::Mutex<std::collections::HashMap<PathBuf, Vec<Handoff>>>,
> = std::sync::LazyLock::new(Default::default);

fn forget(p: &std::path::Path) {
    CACHE.lock().unwrap_or_else(|e| e.into_inner()).remove(p);
}

fn append(asker: &str, line: &Line) {
    let Some(p) = path(asker) else { return };
    forget(&p);
    let Ok(json) = serde_json::to_string(line) else {
        return;
    };
    let wrote = std::fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(&p)
        .and_then(|mut f| writeln!(f, "{json}"));
    if let Err(e) = wrote {
        tracing::warn!(asker, "[Agents] couldn't write a hand-off: {e}");
    }
}

/// `asker` stopped waiting on call `id` to `to`.
pub fn open(id: &str, asker: &AgentRef, to: &AgentRef, what: &str) {
    let conversation = super::conversations::asked_in(&asker.id, &to.id);
    open_in(id, asker, to, what, conversation);
}

pub(super) fn open_in(
    id: &str,
    asker: &AgentRef,
    to: &AgentRef,
    what: &str,
    conversation: Option<String>,
) {
    append(
        &asker.id,
        &Line::Open(Handoff {
            id: id.to_string(),
            asker: asker.clone(),
            conversation,
            to: to.clone(),
            what: short(what),
            at: store::now_ms(),
            settled_at: None,
            outcome: None,
        }),
    );
}

/// The teammate's turn answering call `id` ended. A call that was never
/// written down (it was answered while waited on) settles nothing.
pub fn settle(asker: &str, id: &str, outcome: &str) {
    if !read(asker)
        .iter()
        .any(|h| h.id == id && h.settled_at.is_none())
    {
        return;
    }
    append(
        asker,
        &Line::Settled {
            id: id.to_string(),
            settled_at: store::now_ms(),
            outcome: outcome.to_string(),
        },
    );
    trim(asker);
}

/// Every hand-off of `asker`, oldest first, folded.
pub fn read(asker: &str) -> Vec<Handoff> {
    let Some(p) = path(asker) else {
        return Vec::new();
    };
    if let Some(hit) = CACHE.lock().unwrap_or_else(|e| e.into_inner()).get(&p) {
        return hit.clone();
    }
    let all = std::fs::read_to_string(&p)
        .map(|text| fold(&text))
        .unwrap_or_default();
    CACHE
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .insert(p, all.clone());
    all
}

fn fold(text: &str) -> Vec<Handoff> {
    let mut out: Vec<Handoff> = Vec::new();
    for line in text.lines().filter(|l| !l.trim().is_empty()) {
        match serde_json::from_str::<Line>(line) {
            Ok(Line::Open(h)) => {
                if !out.iter().any(|o| o.id == h.id) {
                    out.push(h);
                }
            }
            Ok(Line::Settled {
                id,
                settled_at,
                outcome,
            }) => {
                if let Some(h) = out.iter_mut().find(|h| h.id == id) {
                    h.settled_at = Some(settled_at);
                    h.outcome = Some(outcome);
                }
            }
            // A line this build can't read (a newer app's) is skipped.
            Err(_) => {}
        }
    }
    out
}

/// Drop hand-offs settled more than a week ago, once the file has grown.
fn trim(asker: &str) {
    let Some(p) = path(asker) else { return };
    let Ok(meta) = std::fs::metadata(&p) else {
        return;
    };
    if meta.len() < 64 * 1024 {
        return;
    }
    let cut = store::now_ms() - KEEP_SETTLED_MS;
    let kept: Vec<Handoff> = read(asker)
        .into_iter()
        .filter(|h| h.settled_at.is_none_or(|t| t > cut))
        .collect();
    let mut text = String::new();
    for h in kept {
        let settled = h.settled_at.zip(h.outcome.clone());
        let id = h.id.clone();
        let mut open = h;
        open.settled_at = None;
        open.outcome = None;
        if let Ok(j) = serde_json::to_string(&Line::Open(open)) {
            text.push_str(&j);
            text.push('\n');
        }
        if let Some((settled_at, outcome)) = settled {
            if let Ok(j) = serde_json::to_string(&Line::Settled {
                id,
                settled_at,
                outcome,
            }) {
                text.push_str(&j);
                text.push('\n');
            }
        }
    }
    forget(&p);
    store::write_atomic(&p, text.as_bytes()).or_log("a trimmed handoffs.jsonl");
}

use crate::agents::store::OrLog;

/// The hand-offs still open that `asker` is waiting on.
pub fn open_for(asker: &str) -> Vec<Handoff> {
    read(asker)
        .into_iter()
        .filter(|h| h.settled_at.is_none())
        .collect()
}

/// The return address belongs to this call, even if the same two agents
/// have since spoken in a different conversation.
pub(super) fn destination(asker: &str, call: &str) -> Option<String> {
    open_for(asker)
        .into_iter()
        .find(|h| h.id == call)?
        .conversation
}

/// Every open hand-off across the team, from each agent's file.
pub fn open_all() -> Vec<Handoff> {
    store::list()
        .unwrap_or_default()
        .iter()
        .flat_map(|a| open_for(&a.id))
        .collect()
}

/// The open hand-offs `agent` has from teammates, newest first.
pub fn open_with(agent: &str) -> Vec<Handoff> {
    let mut all: Vec<Handoff> = open_all()
        .into_iter()
        .filter(|h| h.to.id == agent)
        .collect();
    all.sort_by_key(|h| std::cmp::Reverse(h.at));
    all
}

/* ------------------------------------------------ what the UI reads */

use crate::agents::tasks::{Counts, Load, Source, State, Task};

/// How long a settled hand-off stays in "recent".
const RECENT_MS: i64 = 3 * 24 * 60 * 60 * 1000;

fn as_task(h: &Handoff, state: State) -> Task {
    Task {
        id: h.id.clone(),
        title: h.what.clone(),
        source: Source::Agent,
        from: Some(h.asker.clone()),
        state,
        created_at: h.at,
        updated_at: h.settled_at.unwrap_or(h.at),
        waiting_on: None,
        note: h.outcome.clone(),
        chased: 0,
        last_chased_at: 0,
        version: 0,
        asked_msg: None,
        delivered_msg: None,
        seen: false,
        archived: false,
    }
}

/// The line under an agent's name: the teammate's job it holds ("Working on
/// {what} for {asker}"), else its status while it works; `None` when neither.
pub fn counts(agent_id: &str, working: Option<String>) -> Option<Counts> {
    let held = open_with(agent_id);
    match held.first() {
        Some(h) => Some(Counts {
            doing: Some(h.what.clone()),
            to_do: (held.len() - 1) as u32,
            waits: 0,
            for_agent: Some(h.asker.name.clone()),
        }),
        None => working.map(|w| Counts {
            doing: Some(w),
            to_do: 0,
            waits: 0,
            for_agent: None,
        }),
    }
}

/// One agent's jobs from teammates, in the old task list's shape (desk team
/// view, the phone's tasks screen): open ones (the newest is Doing), and
/// those settled in the last three days.
pub fn load_of(agent: &store::Agent, now: i64) -> Load {
    let mine: Vec<Handoff> = store::list()
        .unwrap_or_default()
        .iter()
        .flat_map(|a| read(&a.id))
        .filter(|h| h.to.id == agent.id)
        .collect();
    let mut open: Vec<&Handoff> = mine.iter().filter(|h| h.settled_at.is_none()).collect();
    open.sort_by_key(|h| std::cmp::Reverse(h.at));
    let mut recent: Vec<&Handoff> = mine
        .iter()
        .filter(|h| h.settled_at.is_some_and(|t| now - t <= RECENT_MS))
        .collect();
    recent.sort_by_key(|h| std::cmp::Reverse(h.settled_at));
    let status = super::status_of(&agent.id);
    Load {
        agent_id: agent.id.clone(),
        name: agent.name.clone(),
        role: agent.role.clone(),
        doing: open
            .first()
            .map(|h| format!("{} for {}", h.what, h.asker.name))
            .or_else(|| {
                (status.state != "idle")
                    .then(|| status.activity.clone())
                    .flatten()
            }),
        open: open
            .iter()
            .enumerate()
            .map(|(i, h)| as_task(h, if i == 0 { State::Doing } else { State::Next }))
            .collect(),
        recent: recent
            .iter()
            .map(|h| {
                let state = match h.outcome.as_deref() {
                    Some("answered") => State::Done,
                    _ => State::Dropped,
                };
                as_task(h, state)
            })
            .collect(),
        overloaded: false,
        overloaded_why: None,
        stuck: 0,
    }
}

/// Every agent's [`load_of`].
pub fn all_loads(now: i64) -> Vec<Load> {
    store::list()
        .unwrap_or_default()
        .iter()
        .map(|a| load_of(a, now))
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn r(id: &str) -> AgentRef {
        AgentRef {
            id: id.into(),
            name: id.to_uppercase(),
        }
    }

    #[test]
    fn a_handoff_opens_settles_and_survives_a_reread() {
        let _serial = store::tests_lock();
        let root = tempfile::tempdir().unwrap();
        store::set_root_for_tests(Some(root.path().to_path_buf()));
        std::fs::create_dir_all(store::agent_home("a").unwrap()).unwrap();
        open("c1", &r("a"), &r("b"), "Check the build\nand more");
        open("c2", &r("a"), &r("c"), "Draft the post");
        settle("a", "c1", "answered");
        settle("a", "zz", "answered");
        let all = read("a");
        store::set_root_for_tests(None);
        assert_eq!(all.len(), 2);
        assert_eq!(all[0].what, "Check the build");
        assert_eq!(all[0].outcome.as_deref(), Some("answered"));
        assert!(all[1].settled_at.is_none());
    }

    #[test]
    fn late_answers_keep_their_own_conversation_for_the_same_pair() {
        let _serial = store::tests_lock();
        let root = tempfile::tempdir().unwrap();
        store::set_root_for_tests(Some(root.path().to_path_buf()));
        std::fs::create_dir_all(store::agent_home("a").unwrap()).unwrap();
        open_in("c1", &r("a"), &r("b"), "First", Some("first".into()));
        open_in("c2", &r("a"), &r("b"), "Second", Some("second".into()));
        assert_eq!(destination("a", "c2").as_deref(), Some("second"));
        settle("a", "c2", "answered");
        assert_eq!(destination("a", "c1").as_deref(), Some("first"));
        assert_eq!(destination("a", "c2"), None);
        store::set_root_for_tests(None);
    }

    #[test]
    fn an_unreadable_line_is_skipped() {
        let text = "{\"line\":\"open\",\"id\":\"x\",\"asker\":{\"id\":\"a\",\"name\":\"A\"},\"to\":{\"id\":\"b\",\"name\":\"B\"},\"what\":\"w\",\"at\":1}\nnot json\n{\"line\":\"future\"}\n";
        let all = fold(text);
        assert_eq!(all.len(), 1);
    }
}

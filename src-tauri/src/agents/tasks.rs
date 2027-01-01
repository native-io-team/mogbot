//! Each agent's task list as the app kept it until 16 Dec 2026
//! (`<home>/tasks.jsonl`), now frozen: read-only, never written by the app.
//!
//! The app no longer keeps task lists: each engine keeps its own to-do list,
//! and what one agent asked another lives in `runner::handoffs`. What an
//! agent had open here is shown once, collapsed, as "N to-dos from before this
//! update" with Keep in memory / Clear (`old_todos`), which reads this file
//! and nothing else. The types stay because the desk and the phone still
//! carry them (`Load`, `Counts`), now built from hand-offs.

use serde::{Deserialize, Serialize};

use super::store::{self, AgentRef};

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum State {
    /// Being worked on now. One at a time per agent.
    Doing,
    Next,
    /// Blocked on someone or something (`waiting_on`).
    Waiting,
    /// Nudged and still open, or its turn ended in an error.
    Stuck,
    Done,
    Dropped,
}

impl State {
    pub fn is_open(self) -> bool {
        matches!(
            self,
            State::Doing | State::Next | State::Waiting | State::Stuck
        )
    }
}

/// Where an ask came from.
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum Source {
    /// The user, said in the agent's chat (added by the agent).
    User,
    /// Another agent's `message_agent` request.
    Agent,
    /// A line another agent put here with `task_assign`.
    Assigned,
    /// The agent's own step.
    Own,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Task {
    pub id: String,
    pub title: String,
    pub source: Source,
    /// The agent that asked, when it was one.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub from: Option<AgentRef>,
    pub state: State,
    pub created_at: i64,
    pub updated_at: i64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub waiting_on: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub note: Option<String>,
    #[serde(default)]
    pub chased: u32,
    #[serde(default)]
    pub last_chased_at: i64,
    /// Counted up with every change (1 when made; older lines read as 1).
    #[serde(default)]
    pub version: u32,
    /// The message that asked (the user's, or the one that brought it).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub asked_msg: Option<String>,
    /// The agent's message that delivered it, set when it is marked done.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub delivered_msg: Option<String>,
    /// The user has looked at it since it finished. Only the user sets it.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub seen: bool,
    /// Moved out of Done (after 3 days, or by hand). Never deleted.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub archived: bool,
}

/// What the desk and the Chief see of one agent's list.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Load {
    pub agent_id: String,
    pub name: String,
    pub role: String,
    /// What it is doing this moment, as its status says it, or none.
    pub doing: Option<String>,
    pub open: Vec<Task>,
    /// Finished or dropped in the last days, newest first.
    pub recent: Vec<Task>,
    pub overloaded: bool,
    /// Why, in words, when overloaded.
    pub overloaded_why: Option<String>,
    pub stuck: usize,
}

/// What the header's quiet line says of one agent ("Drafting intros · 5 to
/// do · 1 waits"), counted here once so the desk and the phone don't each
/// count.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Counts {
    /// What it is doing now: its status line while a turn runs, else the line marked Doing.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub doing: Option<String>,
    /// Lines still to do: Next and Stuck (the one in progress is `doing`).
    pub to_do: u32,
    /// Lines waiting on the user.
    pub waits: u32,
    /// The agent `doing` is for: a teammate's hand-off it holds
    /// (`runner::handoffs`), shown as "Working on {doing} for {forAgent}".
    /// Older phones ignore it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub for_agent: Option<String>,
}

fn path(agent_id: &str) -> Option<std::path::PathBuf> {
    Some(store::agent_home(agent_id).ok()?.join(FILE))
}

/// The frozen list's file name in an agent's home.
pub const FILE: &str = "tasks.jsonl";

fn read(agent_id: &str) -> Vec<Task> {
    let Some(p) = path(agent_id) else {
        return Vec::new();
    };
    std::fs::read_to_string(&p)
        .map(|raw| {
            raw.lines()
                .filter_map(|l| serde_json::from_str::<Task>(l).ok())
                .collect()
        })
        .unwrap_or_default()
}

/// The lines still open on an agent's frozen list, oldest first.
pub fn open_of(agent_id: &str) -> Vec<Task> {
    let mut v: Vec<Task> = read(agent_id)
        .into_iter()
        .filter(|t| t.state.is_open())
        .collect();
    v.sort_by_key(|t| t.created_at);
    v
}

/// A line on an agent's list as the old app wrote it: tests and the
/// overview's bench only, standing in for a list from before the update.
#[cfg(test)]
pub fn add(agent_id: &str, title: &str, source: Source, from: Option<AgentRef>) -> (String, bool) {
    use std::io::Write;
    let now = store::now_ms();
    let t = Task {
        id: store::new_id()[..8].to_string(),
        title: title.to_string(),
        source,
        from,
        state: State::Next,
        created_at: now,
        updated_at: now,
        waiting_on: None,
        note: None,
        chased: 0,
        last_chased_at: 0,
        version: 1,
        asked_msg: None,
        delivered_msg: None,
        seen: false,
        archived: false,
    };
    let Some(p) = path(agent_id) else {
        return (String::new(), false);
    };
    let mut f = std::fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(p)
        .unwrap();
    writeln!(f, "{}", serde_json::to_string(&t).unwrap()).unwrap();
    (t.id, false)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_list_from_before_the_update_is_read_and_never_written() {
        let _serial = store::tests_lock();
        let root = tempfile::tempdir().unwrap();
        store::set_root_for_tests(Some(root.path().to_path_buf()));
        let a = store::create(store::NewAgent {
            name: "Ledger".into(),
            role: String::new(),
            instructions: String::new(),
            shape: None,
            color: None,
            is_main: false,
        })
        .unwrap();
        assert!(open_of(&a.id).is_empty());
        add(&a.id, "Send the invoice", Source::User, None);
        let home = store::agent_home(&a.id).unwrap();
        let before = std::fs::read(home.join(FILE)).unwrap();
        let open = open_of(&a.id);
        assert_eq!(open.len(), 1);
        assert_eq!(open[0].title, "Send the invoice");
        assert_eq!(std::fs::read(home.join(FILE)).unwrap(), before);
        store::set_root_for_tests(None);
    }
}

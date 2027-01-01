//! To-dos from before this update: the old app-kept task list, frozen.
//!
//! Agents keep their own to-do lists now (their engine's), and what one asks
//! a teammate is recorded in `handoffs.jsonl`. An agent's `tasks.jsonl` is
//! never written again: its open lines are shown once, collapsed, as one
//! card in that agent's chat ("3 to-dos from before this update"), with
//! **Keep in memory** (one line in its memory naming them, so it knows) or
//! **Clear**. Either way the file is renamed to `tasks.before-update.jsonl`
//! and kept; nothing restarts on its own.

use super::store;
use super::tasks::{self, Task};
use crate::errors::CommandError;
use serde::Serialize;

/// Where the frozen file goes once the card is answered (kept, never deleted).
pub const ANSWERED_FILE: &str = "tasks.before-update.jsonl";

/// What the card shows.
#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct OldTodos {
    pub count: usize,
    /// The open lines' titles, oldest first.
    pub titles: Vec<String>,
}

/// The card for `agent_id`, while its old list has open lines and the card
/// hasn't been answered.
pub fn card(agent_id: &str) -> Option<OldTodos> {
    let open: Vec<Task> = tasks::open_of(agent_id);
    (!open.is_empty()).then(|| OldTodos {
        count: open.len(),
        titles: open.into_iter().map(|t| t.title).collect(),
    })
}

/// The words the card is titled with.
pub fn title(count: usize) -> String {
    match count {
        1 => "1 to-do from before this update".to_string(),
        n => format!("{n} to-dos from before this update"),
    }
}

/// The memory line Keep in memory adds.
pub fn memory_line(titles: &[String]) -> String {
    let mut list: Vec<String> = titles.iter().take(12).cloned().collect();
    if titles.len() > list.len() {
        list.push(format!("and {} more", titles.len() - list.len()));
    }
    format!(
        "Open to-dos kept from before the app's December 2026 update (not started again; ask the user before picking one up): {}",
        list.join("; ")
    )
}

/// Answer the card: `keep` puts one line in the agent's memory first. The
/// old file is renamed, not deleted.
pub fn answer(agent_id: &str, keep: bool) -> Result<(), CommandError> {
    let home = store::agent_home(agent_id)?;
    let from = home.join("tasks.jsonl");
    if !from.exists() {
        return Ok(());
    }
    if keep {
        if let Some(c) = card(agent_id) {
            super::memory::change(
                agent_id,
                &super::memory::Change::Add {
                    text: memory_line(&c.titles),
                    group: None,
                    after: None,
                    before: None,
                    raw: None,
                },
            )?;
        }
    }
    std::fs::rename(&from, home.join(ANSWERED_FILE)).map_err(super::err_io)?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_card_counts_open_lines_and_its_answer_keeps_the_file() {
        let _serial = store::tests_lock();
        let root = tempfile::tempdir().unwrap();
        store::set_root_for_tests(Some(root.path().to_path_buf()));
        let a = store::create(store::NewAgent {
            name: "Old".into(),
            role: String::new(),
            instructions: "Do things.".into(),
            shape: None,
            color: None,
            is_main: false,
        })
        .unwrap();
        tasks::add(&a.id, "Send the invoice", tasks::Source::User, None);
        tasks::add(&a.id, "Book the venue", tasks::Source::User, None);
        let c = card(&a.id).unwrap();
        assert_eq!(c.count, 2);
        assert_eq!(title(c.count), "2 to-dos from before this update");
        answer(&a.id, true).unwrap();
        assert!(card(&a.id).is_none(), "answered once");
        let home = store::agent_home(&a.id).unwrap();
        assert!(home.join(ANSWERED_FILE).exists(), "kept, renamed");
        let md = std::fs::read_to_string(home.join("CLAUDE.md")).unwrap();
        store::set_root_for_tests(None);
        assert!(md.contains("Send the invoice; Book the venue"));
    }
}

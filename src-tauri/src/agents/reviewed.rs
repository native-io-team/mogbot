//! "Looks good" on a result card: the user has seen that version, so it no
//! longer waits on them (the desk's activity panel lists a finished result
//! under "Needs you" until then).
//!
//! The chat log is append-only, so the mark is kept beside it
//! (`<home>/results-reviewed.json`: result id → the newest version marked)
//! and laid over the cards when a page is read (`agents::as_shown`), the way
//! an approval's answer is. A later version of the same result is not
//! covered: it waits again. Nothing here runs a turn or reaches an agent.

use super::results::ResultCard;
use super::store::{self, AgentMessage};
use crate::errors::CommandError;
use std::collections::HashMap;
use std::path::PathBuf;

/// More than a chat could hold; past it the oldest marks are dropped.
const MAX_MARKS: usize = 2000;

fn path(agent_id: &str) -> Result<PathBuf, CommandError> {
    Ok(store::agent_home(agent_id)?.join("results-reviewed.json"))
}

fn read(agent_id: &str) -> HashMap<String, u32> {
    path(agent_id)
        .and_then(|p| store::read_text(&p))
        .ok()
        .and_then(|raw| serde_json::from_str(&raw).ok())
        .unwrap_or_default()
}

/// Whether `card` is covered by what was marked.
fn covers(marks: &HashMap<String, u32>, card: &ResultCard) -> bool {
    marks.get(&card.id).is_some_and(|v| *v >= card.version)
}

/// Lay the marks over the result cards among `page`.
pub fn apply(agent_id: &str, page: &mut [AgentMessage]) {
    if !page.iter().any(|m| m.result.is_some()) {
        return;
    }
    let marks = read(agent_id);
    if marks.is_empty() {
        return;
    }
    for card in page.iter_mut().filter_map(|m| m.result.as_mut()) {
        card.reviewed = covers(&marks, card);
    }
}

/// Mark `result_id` reviewed up to `version`. Only a result that is in this
/// agent's chat, at a version it has reached, can be marked. Answers the
/// lines that now read as reviewed, for the caller to show.
pub fn mark(
    agent_id: &str,
    result_id: &str,
    version: u32,
) -> Result<Vec<AgentMessage>, CommandError> {
    let log = store::messages(agent_id, 2000)?;
    let newest = log
        .iter()
        .filter_map(|m| m.result.as_ref())
        .filter(|c| c.id == result_id)
        .map(|c| c.version)
        .max()
        .ok_or_else(|| super::err_invalid("resultId", "that result isn't in this chat"))?;
    if version == 0 || version > newest {
        return Err(super::err_invalid("version", "that version doesn't exist"));
    }
    let mut marks = read(agent_id);
    if marks.get(result_id).is_none_or(|v| *v < version) {
        if marks.len() >= MAX_MARKS {
            marks.clear();
        }
        marks.insert(result_id.to_string(), version);
        let bytes = serde_json::to_vec(&marks).map_err(super::err_io)?;
        store::write_atomic(&path(agent_id)?, &bytes)?;
    }
    let mut lines: Vec<AgentMessage> = log
        .into_iter()
        .filter(|m| m.result.as_ref().is_some_and(|c| c.id == result_id))
        .collect();
    apply(agent_id, &mut lines);
    Ok(lines)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::agents::runner;
    use crate::agents::store::MessageKind;

    fn scratch(f: impl FnOnce(&str)) {
        let _serial = store::tests_lock();
        let dir = tempfile::tempdir().unwrap();
        store::set_root_for_tests(Some(dir.path().to_path_buf()));
        let agent = store::create(store::NewAgent {
            name: "QA".into(),
            role: String::new(),
            instructions: String::new(),
            shape: None,
            color: None,
            is_main: false,
        })
        .unwrap();
        f(&agent.id);
        store::set_root_for_tests(None);
    }

    fn share(agent_id: &str, card_id: &str, version: u32) -> AgentMessage {
        let mut m = runner::new_message(agent_id, MessageKind::Agent, "Here it is.");
        m.result = Some(ResultCard {
            id: card_id.into(),
            version,
            title: "Checkout test report".into(),
            summary: "All 42 pass.".into(),
            items: Vec::new(),
            checked: Vec::new(),
            not_verified: Vec::new(),
            changes: None,
            project: None,
            test: None,
            checkpoint: false,
            reviewed: false,
        });
        store::append_message(&m).unwrap();
        m
    }

    fn shown(agent_id: &str) -> Vec<(u32, bool)> {
        let mut page = store::messages(agent_id, 50).unwrap();
        crate::agents::as_shown(agent_id, &mut page);
        page.iter()
            .filter_map(|m| m.result.as_ref())
            .map(|c| (c.version, c.reviewed))
            .collect()
    }

    #[test]
    fn looks_good_marks_the_version_and_the_chat_reads_it_back() {
        scratch(|id| {
            share(id, "r1", 1);
            assert_eq!(shown(id), [(1, false)]);
            let lines = mark(id, "r1", 1).unwrap();
            assert_eq!(lines.len(), 1);
            assert!(lines[0].result.as_ref().unwrap().reviewed);
            assert_eq!(shown(id), [(1, true)]);
            // The log itself is untouched: the mark lives beside it.
            let raw =
                std::fs::read_to_string(store::agent_home(id).unwrap().join("messages.jsonl"))
                    .unwrap();
            assert!(!raw.contains("reviewed"));
        });
    }

    #[test]
    fn a_later_version_waits_again() {
        scratch(|id| {
            share(id, "r1", 1);
            mark(id, "r1", 1).unwrap();
            share(id, "r1", 2);
            assert_eq!(shown(id), [(1, true), (2, false)]);
            mark(id, "r1", 2).unwrap();
            assert_eq!(shown(id), [(1, true), (2, true)]);
            // Marking an older version again never takes the newer mark back.
            mark(id, "r1", 1).unwrap();
            assert_eq!(shown(id), [(1, true), (2, true)]);
        });
    }

    #[test]
    fn only_a_result_in_this_chat_at_a_version_it_reached() {
        scratch(|id| {
            share(id, "r1", 1);
            assert!(mark(id, "nope", 1).is_err());
            assert!(mark(id, "r1", 2).is_err());
            assert!(mark(id, "r1", 0).is_err());
            assert!(mark("../etc", "r1", 1).is_err());
            assert_eq!(shown(id), [(1, false)]);
        });
    }

    #[test]
    fn one_results_mark_leaves_the_others_waiting() {
        scratch(|id| {
            share(id, "r1", 1);
            share(id, "r2", 1);
            mark(id, "r2", 1).unwrap();
            let page = {
                let mut page = store::messages(id, 50).unwrap();
                apply(id, &mut page);
                page
            };
            let by_id: Vec<(String, bool)> = page
                .iter()
                .filter_map(|m| m.result.as_ref())
                .map(|c| (c.id.clone(), c.reviewed))
                .collect();
            assert_eq!(by_id, [("r1".to_string(), false), ("r2".to_string(), true)]);
        });
    }

    #[test]
    fn an_old_card_without_the_field_reads_as_not_reviewed() {
        let card: ResultCard =
            serde_json::from_str(r#"{"id":"r1","version":1,"title":"T","summary":"s"}"#).unwrap();
        assert!(!card.reviewed);
        assert!(!serde_json::to_string(&card).unwrap().contains("reviewed"));
    }
}

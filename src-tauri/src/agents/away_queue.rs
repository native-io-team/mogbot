//! Work that needs the screen, kept for when the user is away (`presence`).
//!
//! At the desk an agent may not open a window or take focus. What needs the
//! screen (a headed browser, the Simulator, a screen recording) goes on this
//! list with `queue_for_away`, or is put there when the command gate refuses
//! it. When the status turns Away each agent with items gets one message
//! listing them, so it runs them then; the welcome back says what ran.
//!
//! Kept in `away-queue.json` (survives a restart), at most [`PER_AGENT`] per
//! agent, oldest dropped first, and items older than [`MAX_AGE_MS`] dropped.

use serde::{Deserialize, Serialize};
use std::sync::Mutex;

use crate::errors::CommandError;

const FILE: &str = "away-queue.json";
pub const PER_AGENT: usize = 10;
pub const MAX_AGE_MS: i64 = 3 * 24 * 3_600_000;
const WHAT_MAX: usize = 300;

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Item {
    pub agent_id: String,
    pub what: String,
    pub at: i64,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Saved {
    #[serde(default)]
    items: Vec<Item>,
    /// What the last release handed out, for the welcome back.
    #[serde(default)]
    released: Vec<Item>,
}

static LOCK: Mutex<()> = Mutex::new(());

fn path() -> Result<std::path::PathBuf, CommandError> {
    Ok(super::store::agents_root()?.join(FILE))
}

fn load() -> Saved {
    path()
        .ok()
        .and_then(|p| super::survive::read_kept(&p, "Work waiting for you to be away"))
        .unwrap_or_default()
}

fn save(saved: &Saved) -> Result<(), CommandError> {
    let json = serde_json::to_vec_pretty(saved).map_err(super::err_other)?;
    super::store::write_atomic(&path()?, &json)
}

/// `items` with `item` added: trimmed, a repeat of the same words kept once,
/// at most [`PER_AGENT`] for its agent (oldest out), nothing too old. Pure.
pub fn added(mut items: Vec<Item>, item: Item) -> Vec<Item> {
    items.retain(|i| item.at - i.at < MAX_AGE_MS);
    items.retain(|i| !(i.agent_id == item.agent_id && i.what == item.what));
    items.push(item.clone());
    let mine = items.iter().filter(|i| i.agent_id == item.agent_id).count();
    let mut drop = mine.saturating_sub(PER_AGENT);
    items.retain(|i| {
        if drop > 0 && i.agent_id == item.agent_id {
            drop -= 1;
            return false;
        }
        true
    });
    items
}

pub fn add(agent_id: &str, what: &str, now: i64) -> Result<usize, CommandError> {
    let what: String = what.trim().chars().take(WHAT_MAX).collect();
    if what.is_empty() {
        return Err(CommandError::expected("Say what needs the screen."));
    }
    let _guard = LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let mut saved = load();
    saved.items = added(
        std::mem::take(&mut saved.items),
        Item {
            agent_id: agent_id.to_string(),
            what,
            at: now,
        },
    );
    let mine = saved
        .items
        .iter()
        .filter(|i| i.agent_id == agent_id)
        .count();
    save(&saved)?;
    Ok(mine)
}

/// What this agent has waiting for the user to step away, oldest first
/// (the Tasks panel's "Waiting for you to step away" rows).
pub fn waiting(agent_id: &str, now: i64) -> Vec<Item> {
    let _guard = LOCK.lock().unwrap_or_else(|e| e.into_inner());
    mine(load().items, agent_id, now)
}

/// `items` for one agent, too-old ones left out. Pure.
pub fn mine(items: Vec<Item>, agent_id: &str, now: i64) -> Vec<Item> {
    items
        .into_iter()
        .filter(|i| i.agent_id == agent_id && now - i.at < MAX_AGE_MS)
        .collect()
}

/// One agent's items, as the message it gets when the user goes away. Pure.
pub fn wake_text(items: &[&Item]) -> String {
    let list: Vec<String> = items.iter().map(|i| format!("- {}", i.what)).collect();
    format!(
        "[The user is away from their desk now, so you may use the screen. Work you queued for this:\n{}\nDo it now, one item at a time; if they come back first, stop opening windows and queue the rest again.]",
        list.join("\n")
    )
}

/// Everything queued, grouped by agent in the order first queued. Pure.
pub fn by_agent(items: &[Item]) -> Vec<(String, Vec<&Item>)> {
    let mut out: Vec<(String, Vec<&Item>)> = Vec::new();
    for item in items {
        match out.iter_mut().find(|(id, _)| *id == item.agent_id) {
            Some((_, list)) => list.push(item),
            None => out.push((item.agent_id.clone(), vec![item])),
        }
    }
    out
}

/// The user went away: each agent with items gets one message, and the list
/// is emptied. Agents that are gone are skipped.
pub fn release(app: &tauri::AppHandle, now: i64) {
    let taken = {
        let _guard = LOCK.lock().unwrap_or_else(|e| e.into_inner());
        let mut saved = load();
        let mut items = std::mem::take(&mut saved.items);
        items.retain(|i| now - i.at < MAX_AGE_MS);
        saved.released = items.clone();
        if let Err(e) = save(&saved) {
            tracing::warn!(error = %e, "away queue");
            return;
        }
        items
    };
    for (agent_id, items) in by_agent(&taken) {
        if super::store::is_gone(&agent_id) {
            continue;
        }
        super::runner::enqueue(app, &agent_id, wake_text(&items), super::runner::From::App);
    }
}

/// What the last release handed out, taken once (for the welcome back).
pub fn take_released() -> Vec<Item> {
    let _guard = LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let mut saved = load();
    let out = std::mem::take(&mut saved.released);
    if !out.is_empty() {
        let _ = save(&saved);
    }
    out
}

/* ------------------------------------------------------------ the tool */

pub const TOOL: &str = "queue_for_away";

pub const DESCRIPTION: &str = "Keep work that needs the screen (a visible window, a headed browser, the Simulator, bringing an app forward) for when the user is away from their desk: `what` says it in a line. While they're at their desk you may not open windows or take focus; when they go away you get a message listing what you queued, and you do it then. Say in one line that it waits for them to step away.";

pub fn schema() -> serde_json::Value {
    serde_json::json!({
        "type": "object",
        "properties": {
            "what": { "type": "string", "description": "The work, in a line." }
        },
        "required": ["what"]
    })
}

pub fn call(agent_id: &str, args: &serde_json::Value, now: i64) -> Result<String, String> {
    let what = args
        .get("what")
        .and_then(serde_json::Value::as_str)
        .unwrap_or("");
    let n = add(agent_id, what, now).map_err(|e| e.to_string())?;
    Ok(
        if super::presence::now().status == super::presence::Status::Away {
            format!("Queued ({n} waiting). The user is away already, so you may do it now instead.")
        } else {
            format!("Queued ({n} waiting); you get it back when the user steps away. Tell them in one line.")
        },
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    fn item(agent: &str, what: &str, at: i64) -> Item {
        Item {
            agent_id: agent.into(),
            what: what.into(),
            at,
        }
    }

    #[test]
    fn an_agent_sees_only_its_own_items_and_none_too_old() {
        let now = MAX_AGE_MS + 1_000;
        let items = vec![
            item("lead", "old", 500),
            item("fin", "theirs", 2_000),
            item("lead", "send intros", 3_000),
        ];
        let got = mine(items, "lead", now);
        assert_eq!(got, vec![item("lead", "send intros", 3_000)]);
    }

    #[test]
    fn the_same_words_twice_are_kept_once() {
        let items = added(
            vec![item("a", "open the simulator", 1)],
            item("a", "open the simulator", 2),
        );
        assert_eq!(items, vec![item("a", "open the simulator", 2)]);
    }

    #[test]
    fn an_agent_keeps_at_most_ten_oldest_out_and_others_untouched() {
        let mut items = vec![item("b", "theirs", 0)];
        for n in 0..12 {
            items = added(items, item("a", &format!("job {n}"), n));
        }
        let mine: Vec<&str> = items
            .iter()
            .filter(|i| i.agent_id == "a")
            .map(|i| i.what.as_str())
            .collect();
        assert_eq!(mine.len(), PER_AGENT);
        assert_eq!(mine[0], "job 2");
        assert!(items.iter().any(|i| i.agent_id == "b"));
    }

    #[test]
    fn old_items_drop_out() {
        let items = added(vec![item("a", "old", 0)], item("a", "new", MAX_AGE_MS));
        assert_eq!(items, vec![item("a", "new", MAX_AGE_MS)]);
    }

    #[test]
    fn each_agent_gets_one_message_with_its_items() {
        let items = vec![
            item("a", "one", 1),
            item("b", "two", 2),
            item("a", "three", 3),
        ];
        let groups = by_agent(&items);
        assert_eq!(groups.len(), 2);
        assert_eq!(groups[0].0, "a");
        let text = wake_text(&groups[0].1);
        assert!(text.contains("- one\n- three"));
        assert!(text.contains("away from their desk"));
    }
}

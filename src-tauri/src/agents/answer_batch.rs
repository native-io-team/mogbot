//! Answers that need no action wait and arrive together.
//!
//! An admin (the Chief) used to be started once per answer from another
//! agent. Over two days, 140 of those turns ended "nothing new for you":
//! each one spent the Chief's context, which is what drives its long
//! conversations to reset. An answer is still shown in the asker's chat the
//! moment it comes (`give_answer`); only the *turn* waits. Answers that
//! look like they need something (a question, a block, a failure, a
//! request for a decision) start the turn at once, as ever, and carry what
//! was held with them.
//!
//! The held answers live in memory: after a restart the chat lines are
//! still there, the turn they would have started is not. Never for outside
//! text (its taint travels with the one answer, so it is never merged).

use super::store::AgentRef;
use std::collections::HashMap;
use std::sync::Mutex;

/// How long the first held answer waits before the turn starts.
pub const WINDOW_MS: i64 = 10 * 60 * 1000;
/// This many held answers start the turn at once.
pub const MAX_HELD: usize = 8;
/// A longer answer is a report, not an "ok": it starts the turn.
const QUIET_MAX_CHARS: usize = 600;

/// Whole words (or phrases) an answer uses when it wants something done.
const ACTION_WORDS: &[&str] = &[
    "blocked",
    "blocker",
    "need",
    "needs",
    "approve",
    "approval",
    "decide",
    "decision",
    "failed",
    "failure",
    "error",
    "can't",
    "cannot",
    "unable",
    "waiting on",
    "please",
    "urgent",
    "your call",
    "should i",
    "want me",
    "confirm",
    "card",
];

/// Whether an answer can wait for the next batch: short, no question, and
/// none of the words an answer uses when it wants something done.
pub fn quiet(text: &str) -> bool {
    if text.chars().count() > QUIET_MAX_CHARS || text.contains('?') {
        return false;
    }
    let lower = text.to_lowercase();
    let words: Vec<&str> = lower
        .split(|c: char| !(c.is_alphanumeric() || c == '\''))
        .filter(|w| !w.is_empty())
        .collect();
    !ACTION_WORDS.iter().any(|phrase| {
        let want: Vec<&str> = phrase.split(' ').collect();
        words.windows(want.len()).any(|w| w == want.as_slice())
    })
}

/// Whether an answer may wait: only an admin's, never outside text, and never
/// the answer to something that agent asked for itself (it is waiting on it).
pub fn batchable(outside: bool, asked_for: bool, admin: bool) -> bool {
    admin && !outside && !asked_for
}

#[derive(Debug, Clone)]
struct Held {
    sender: AgentRef,
    text: String,
    hop: u8,
    at: i64,
}

static HELD: Mutex<Option<HashMap<String, Vec<Held>>>> = Mutex::new(None);

/// What an answer does: start the turn (carrying anything held, as one
/// text), or wait.
#[derive(Debug, Clone, PartialEq)]
pub enum Verdict {
    Hold,
    Start {
        sender: AgentRef,
        text: String,
        hop: u8,
    },
}

/// An answer for `asker` has come. `batchable` is the caller's word that
/// the asker may wait (an admin, no outside text).
pub fn offer(
    asker: &str,
    sender: &AgentRef,
    text: &str,
    hop: u8,
    batchable: bool,
    now: i64,
) -> Verdict {
    let mut guard = HELD.lock().unwrap_or_else(|e| e.into_inner());
    let map = guard.get_or_insert_with(HashMap::new);
    let held = map.entry(asker.to_string()).or_default();
    if batchable && quiet(text) {
        held.push(Held {
            sender: sender.clone(),
            text: text.to_string(),
            hop,
            at: now,
        });
        if held.len() < MAX_HELD {
            return Verdict::Hold;
        }
    } else {
        held.push(Held {
            sender: sender.clone(),
            text: text.to_string(),
            hop,
            at: now,
        });
    }
    let all = std::mem::take(held);
    map.remove(asker);
    merged(all)
}

/// Asker ids whose first held answer has waited past the window, each with
/// its merged turn. Taken out as they are returned.
pub fn due(now: i64) -> Vec<(String, Verdict)> {
    let mut guard = HELD.lock().unwrap_or_else(|e| e.into_inner());
    let Some(map) = guard.as_mut() else {
        return Vec::new();
    };
    let ids: Vec<String> = map
        .iter()
        .filter(|(_, v)| v.first().is_some_and(|h| now - h.at >= WINDOW_MS))
        .map(|(k, _)| k.clone())
        .collect();
    ids.into_iter()
        .filter_map(|id| map.remove(&id).map(|v| (id, merged(v))))
        .collect()
}

/// How many answers are waiting for `asker`.
pub fn count(asker: &str) -> usize {
    HELD.lock()
        .unwrap_or_else(|e| e.into_inner())
        .as_ref()
        .and_then(|m| m.get(asker))
        .map_or(0, Vec::len)
}

fn merged(all: Vec<Held>) -> Verdict {
    let hop = all.iter().map(|h| h.hop).max().unwrap_or(0);
    let sender = all
        .last()
        .map(|h| h.sender.clone())
        .unwrap_or(AgentRef {
            id: String::new(),
            name: String::new(),
        });
    let text = if all.len() == 1 {
        all[0].text.clone()
    } else {
        let mut out = format!("{} answers came in together:\n", all.len());
        for h in &all {
            out.push_str(&format!("\n— {}: {}\n", h.sender.name, h.text));
        }
        out
    };
    Verdict::Start { sender, text, hop }
}

#[cfg(test)]
#[path = "answer_batch_tests.rs"]
mod tests;

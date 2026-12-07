//! A send the hop cap refused waits instead of failing.
//!
//! `message_agent` from a turn already at the cap (`runner::MAX_HOPS`) used to
//! answer "Not sent" and the work was lost: agents worked round it with files
//! and scheduled resends, which cost hours. Now the message is kept here and
//! goes out at the start of the same agent's next turn or routine run that
//! has room (the user's message, a routine, or an answer that starts a fresh
//! chain), with a line saying so. In memory only, capped, and dropped after a
//! day. Never from a turn answering outside text: that stays refused.

use std::collections::HashMap;
use std::sync::{LazyLock, Mutex};

/// Held sends per agent; past it the refusal stands.
pub const MAX_HELD: usize = 10;
const FORGET_MS: i64 = 24 * 60 * 60 * 1000;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Held {
    pub target_id: String,
    pub body: String,
    pub summary: Option<String>,
    pub at: i64,
}

static HELD: LazyLock<Mutex<HashMap<String, Vec<Held>>>> =
    LazyLock::new(|| Mutex::new(HashMap::new()));

fn lock() -> std::sync::MutexGuard<'static, HashMap<String, Vec<Held>>> {
    HELD.lock().unwrap_or_else(|e| e.into_inner())
}

/// Keep a refused send for `sender`'s next turn. `false` when it can't be
/// kept (the agent already holds [`MAX_HELD`]); the same message to the same
/// agent twice is kept once.
pub fn hold(sender: &str, target_id: &str, body: &str, summary: Option<&str>, now: i64) -> bool {
    let mut held = lock();
    let list = held.entry(sender.to_string()).or_default();
    list.retain(|h| now - h.at <= FORGET_MS);
    if list
        .iter()
        .any(|h| h.target_id == target_id && h.body == body)
    {
        return true;
    }
    if list.len() >= MAX_HELD {
        return false;
    }
    list.push(Held {
        target_id: target_id.to_string(),
        body: body.to_string(),
        summary: summary.map(str::to_string),
        at: now,
    });
    true
}

/// What `sender` holds, oldest first, and now holds no longer.
pub fn take(sender: &str, now: i64) -> Vec<Held> {
    let mut held = lock();
    let mut list = held.remove(sender).unwrap_or_default();
    list.retain(|h| now - h.at <= FORGET_MS);
    list
}

/// How many `sender` holds.
pub fn count(sender: &str) -> usize {
    lock().get(sender).map_or(0, Vec::len)
}

#[cfg(test)]
#[path = "held_sends_tests.rs"]
mod tests;

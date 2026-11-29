//! Who asked whom, so an answer can always come back.
//!
//! The hop cap (`runner::MAX_HOPS`) stops agents ping-ponging, and it counts
//! every message in a chain. Counted that way it also stopped the one thing
//! that must never stop: the answer to something an agent asked for itself.
//! Over two days 34 answers reached the Chief and never started a turn.
//!
//! Each ask an agent sends (`message_agent`, from a turn or a routine's
//! check-in) is noted here, per asker and helper. The helper's answer to it
//! starts the asker's turn whatever the chain's depth, **once per ask**: the
//! ask is used up by the answer. The turn it starts is carried at the cap
//! (never past it), so it may answer whoever asked it in turn, but a new
//! `message_agent` from it is held (`held_sends`), not sent. A chain of asks
//! and answers between two agents still gains a hop on every message and
//! ends at the cap, as before. In memory only: after a restart an answer
//! falls back to the plain cap.

use std::collections::HashMap;
use std::sync::{LazyLock, Mutex};

use super::runner::MAX_HOPS;

/// Asks of one agent to another that nothing has answered yet. Beyond this
/// the oldest are forgotten, so a helper that never answers can't bank a
/// pile of free turns.
const MAX_OPEN: u8 = 4;
/// An ask nobody answered for this long is forgotten.
const FORGET_MS: i64 = 24 * 60 * 60 * 1000;

#[derive(Debug, Clone, Copy)]
struct Open {
    count: u8,
    at: i64,
}

static OPEN: LazyLock<Mutex<HashMap<(String, String), Open>>> =
    LazyLock::new(|| Mutex::new(HashMap::new()));

fn lock() -> std::sync::MutexGuard<'static, HashMap<(String, String), Open>> {
    OPEN.lock().unwrap_or_else(|e| e.into_inner())
}

/// `asker` has asked `helper` for something.
pub fn note(asker: &str, helper: &str, now: i64) {
    let mut open = lock();
    let e = open
        .entry((asker.to_string(), helper.to_string()))
        .or_insert(Open { count: 0, at: now });
    e.count = e.count.saturating_add(1).min(MAX_OPEN);
    e.at = now;
}

fn is_open(open: &HashMap<(String, String), Open>, asker: &str, helper: &str, now: i64) -> bool {
    open.get(&(asker.to_string(), helper.to_string()))
        .is_some_and(|e| e.count > 0 && now - e.at <= FORGET_MS)
}

/// The hop an answer from `helper` (a turn at `hop`) to `asker` travels at,
/// or `None` when it may not start a turn. An answer to an open ask always
/// can, at the cap at most; any other follows the plain cap. Doesn't use the
/// ask up: [`take`] does, when the answer is really sent.
pub fn answer_hop(asker: &str, helper: &str, hop: u8, now: i64) -> Option<u8> {
    let next = hop.saturating_add(1);
    if is_open(&lock(), asker, helper, now) {
        Some(next.min(MAX_HOPS))
    } else {
        (next <= MAX_HOPS).then_some(next)
    }
}

/// An answer to one ask is going out: it's used up. `false` when there was
/// none open (the answer was unasked for).
pub fn take(asker: &str, helper: &str, now: i64) -> bool {
    let mut open = lock();
    let key = (asker.to_string(), helper.to_string());
    let Some(e) = open.get_mut(&key) else {
        return false;
    };
    let fresh = e.count > 0 && now - e.at <= FORGET_MS;
    e.count = e.count.saturating_sub(1);
    if e.count == 0 {
        open.remove(&key);
    }
    fresh
}

#[cfg(test)]
#[path = "ask_ledger_tests.rs"]
mod tests;

//! "Push nothing until morning": a hold on outward actions for one run of
//! the app, with nothing stored.
//!
//! Started with `<SLUG>_HOLD_OUTWARD=1` in its environment (`MOGBOT_HOLD_OUTWARD`
//! for this brand, [`var_name`]), the app caps every agent's effective level
//! at Bold for as long as the process lives: pushing, `gh` writes, publishing,
//! production deploys, sending mail or messages, payments and network writes
//! off this Mac ask on an ordinary card, whatever the agent's own level, for
//! every engine and every path that decides (`policy::chosen_level`, so
//! routines and hand-offs too). Neither a plan grant (`ask_plan`) nor a
//! remembered "you can always do those" gets past it for those actions
//! (`mcp::plan_blocked`). Local edits and commits still run.
//!
//! Nothing on disk changes: no agent's stored level, no setting. A launch
//! without the variable is exactly as before. While it's on, the Chief's chat
//! gets one plain line at start ([`LINE`]).

use std::sync::atomic::{AtomicU8, Ordering};
use std::sync::LazyLock;

use serde_json::Value;

use super::independence::Level;
use super::store;

/// The line in the Chief's chat when the app starts with the hold on.
pub const LINE: &str =
    "Pushing, publishing and sending are waiting for your OK until the app is restarted.";

/// The environment variable that turns it on: the brand's slug in capitals,
/// then `_HOLD_OUTWARD` (`MOGBOT_HOLD_OUTWARD`).
pub fn var_name() -> String {
    format!(
        "{}_HOLD_OUTWARD",
        crate::brand::SLUG.to_uppercase().replace('-', "_")
    )
}

/// Read once, when the process first asks: the environment it started with.
static FROM_ENV: LazyLock<bool> =
    LazyLock::new(|| std::env::var(var_name()).is_ok_and(|v| v.trim() == "1"));

/// Tests only: 0 = the environment's answer, 1 = off, 2 = on.
static FOR_TESTS: AtomicU8 = AtomicU8::new(0);

/// Whether this run of the app holds outward actions.
pub fn on() -> bool {
    match FOR_TESTS.load(Ordering::SeqCst) {
        1 => false,
        2 => true,
        _ => *FROM_ENV,
    }
}

#[cfg(test)]
pub fn set_for_tests(hold: Option<bool>) {
    FOR_TESTS.store(
        match hold {
            None => 0,
            Some(false) => 1,
            Some(true) => 2,
        },
        Ordering::SeqCst,
    );
}

/// `level`, no higher than Bold while the hold is on.
pub fn cap(level: Level) -> Level {
    if on() && level == Level::FullSend {
        Level::GoHard
    } else {
        level
    }
}

/// Whether the hold keeps this call on a card even past a plan grant or a
/// remembered permission: what Bold itself would ask for (its ask list).
/// Off, never.
pub fn holds(caller: &store::Agent, tool: &str, input: &Value) -> bool {
    if !on() {
        return false;
    }
    match super::autoallow::Ctx::for_agent(caller) {
        Some(ctx) => super::autoallow::auto(Level::GoHard, false, tool, input, &ctx).is_none(),
        // No context to judge by: the card.
        None => true,
    }
}

/// At launch, with the hold on: the one line in the Chief's chat.
pub fn announce(app: &tauri::AppHandle) {
    if !on() {
        return;
    }
    tracing::info!(
        "[Agents] {} is set: outward actions wait for a card this run",
        var_name()
    );
    let Some(chief) = store::list()
        .ok()
        .and_then(|l| l.into_iter().find(|a| a.is_main))
    else {
        return;
    };
    let _ = super::runner::record(
        app,
        super::runner::new_message(&chief.id, store::MessageKind::Note, LINE),
    );
}

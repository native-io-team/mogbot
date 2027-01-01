//! Keeping a long conversation healthy: the engines' own compaction, on and
//! tuned for every turn.
//!
//! **Every turn.** Claude Code gets `autoCompactEnabled: true` through
//! `--settings` (command-line settings outrank the user's own files), its
//! threshold lowered to [`ENGINE_PERCENT`] of the window with
//! `CLAUDE_AUTOCOMPACT_PCT_OVERRIDE` (which can only lower it), and neither
//! `DISABLE_AUTO_COMPACT` nor `DISABLE_COMPACT` from this app's environment.
//! Codex gets `compact_prompt` (what its summary keeps) and, once a reading
//! has told us the model's window, `model_auto_compact_token_limit` at the
//! same share of it. These are the safety net mid-turn.
//!
//! **Between turns** the app no longer runs tidy turns of its own (16 Dec
//! 2026): the engine compacts its own conversation, as it does outside the
//! app. [`LINE`], [`ACTIVITY`] and the quiet-turn marks stay for a project
//! copy's quiet turn and a fresh start.
//!
//! Observed versus assumed: docs/agents.md, "Keeping context healthy".

use std::collections::{HashMap, HashSet};
use std::sync::{LazyLock, Mutex};

/// The share at which the engine compacts on its own, mid-turn, when the
/// agent has no limit of its own.
pub const ENGINE_PERCENT: u64 = 85;

/// The range of a limit an agent may set (`Agent::context_limit_percent`).
pub const LIMIT_MIN: u64 = 20;
pub const LIMIT_MAX: u64 = 95;

/// The share an agent's engine compacts at: its own limit, clamped to
/// [`LIMIT_MIN`]..=[`LIMIT_MAX`], else [`ENGINE_PERCENT`].
pub fn percent_for(limit: Option<u8>) -> u64 {
    limit.map_or(ENGINE_PERCENT, |p| u64::from(p).clamp(LIMIT_MIN, LIMIT_MAX))
}

/// The chat's line for a tidy.
pub const LINE: &str = "Tidied this conversation's memory — nothing lost";

/// The working line while a tidy runs.
pub const ACTIVITY: &str = "Tidying its memory";

/// What any summary of the conversation keeps: the engine's compaction
/// instructions, on both engines.
pub const KEEP: &str = "Keep, in this order: the task in progress and exactly where it stands; \
decisions made and why; open asks (what the user or another agent is waiting on, and what you \
are waiting on); every file, folder, branch, PR, URL and project touched, by full path or link; \
and that your instructions and memory are in your home's CLAUDE.md. Drop greetings, tool output \
you've already acted on, and anything already in your memory.";

/// Codex's `compact_prompt`, which replaces its own summary prompt.
const CODEX_COMPACT: &str = "You are compacting this conversation so it can continue in a \
smaller context. Write a hand-off summary for yourself, in plain prose and short lists, that \
lets you carry on without asking again.";

/// What "Compact now" sends as the turn's prompt: Claude Code's own
/// `/compact`, given what the summary keeps. Codex ignores the words: its
/// compaction is asked with `thread/compact/start` (see [`request_compaction`]).
pub fn compact_prompt() -> String {
    format!("/compact {KEEP}")
}

/// The `--settings` a Claude Code turn gets.
pub fn claude_settings() -> String {
    serde_json::json!({ "autoCompactEnabled": true }).to_string()
}

/// Variables of this app's environment that would turn compaction off.
pub const CLAUDE_ENV_OFF: [&str; 2] = ["DISABLE_AUTO_COMPACT", "DISABLE_COMPACT"];

/// The variables a Claude Code turn gets. `limit`: the agent's own
/// `context_limit_percent`, if it has one.
pub fn claude_env(limit: Option<u8>) -> [(&'static str, String); 1] {
    [(
        "CLAUDE_AUTOCOMPACT_PCT_OVERRIDE",
        percent_for(limit).to_string(),
    )]
}

/// The `-c` overrides a Codex turn gets. `window`: the model's context
/// window from the agent's last reading, when there is one. `limit`: the
/// agent's own `context_limit_percent`, if it has one.
pub fn codex_config(window: Option<u64>, limit: Option<u8>) -> Vec<String> {
    let prompt = format!("{CODEX_COMPACT} {KEEP}");
    let mut out = vec![format!("compact_prompt={}", super::codex::toml(&prompt))];
    if let Some(window) = window.filter(|w| *w > 0) {
        out.push(format!(
            "model_auto_compact_token_limit={}",
            window * percent_for(limit) / 100
        ));
    }
    out
}

/// A quiet turn in progress: the app's own, whose words don't reach the chat.
#[derive(Debug, Clone, Copy, Default)]
struct Quiet {
    /// This one compacts (Codex: `thread/compact/start` instead of a turn).
    compacting: bool,
    /// The engine said it compacted.
    compacted: bool,
}

static QUIET: LazyLock<Mutex<HashMap<String, Quiet>>> = LazyLock::new(Default::default);

fn quiet_map() -> std::sync::MutexGuard<'static, HashMap<String, Quiet>> {
    QUIET.lock().unwrap_or_else(|e| e.into_inner())
}

/// Held for one quiet turn.
pub struct QuietTurn(String);

impl QuietTurn {
    pub fn begin(agent_id: &str, compacting: bool) -> Self {
        quiet_map().insert(
            agent_id.to_string(),
            Quiet {
                compacting,
                compacted: false,
            },
        );
        Self(agent_id.to_string())
    }

    /// Whether the engine said it compacted during this turn.
    pub fn compacted(&self) -> bool {
        quiet_map().get(&self.0).is_some_and(|q| q.compacted)
    }
}

impl Drop for QuietTurn {
    fn drop(&mut self) {
        quiet_map().remove(&self.0);
    }
}

/// "Compact now" was asked for this agent's next turn. Codex is asked to
/// compact its thread then (`thread/compact/start`), not given a prompt; the
/// flag is taken by that turn, once.
static COMPACT_NEXT: LazyLock<Mutex<HashSet<String>>> = LazyLock::new(Default::default);

pub fn request_compaction(agent_id: &str) {
    COMPACT_NEXT
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .insert(agent_id.to_string());
}

/// Taken by the turn that compacts: true once per request.
pub fn take_compaction_request(agent_id: &str) -> bool {
    COMPACT_NEXT
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .remove(agent_id)
}

/// The agent's turn in progress is the app's own.
pub fn is_quiet(agent_id: &str) -> bool {
    quiet_map().contains_key(agent_id)
}

/// The agent's turn in progress is a compaction.
pub fn is_compacting(agent_id: &str) -> bool {
    quiet_map().get(agent_id).is_some_and(|q| q.compacting)
}

/// The engine said the conversation was compacted. Outside a quiet turn it
/// is the engine's own, mid-turn: only logged.
pub fn note_compacted(agent_id: &str) {
    match quiet_map().get_mut(agent_id) {
        Some(q) => q.compacted = true,
        None => tracing::info!("[Agents] {agent_id}'s engine compacted its conversation mid-turn"),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn compaction_keeps_the_work_the_asks_and_the_memory_pointer() {
        for needed in [
            "task in progress",
            "decisions",
            "open asks",
            "branch",
            "URL",
            "CLAUDE.md",
        ] {
            assert!(KEEP.contains(needed), "{needed}");
        }
    }

    #[test]
    fn engines_are_told_to_compact_whatever_the_users_config_says() {
        assert_eq!(claude_settings(), r#"{"autoCompactEnabled":true}"#);
        assert_eq!(claude_env(None)[0].1, "85");
        let codex = codex_config(Some(200_000), None);
        assert!(codex[0].starts_with("compact_prompt=\"You are compacting"));
        assert_eq!(codex[1], "model_auto_compact_token_limit=170000");
        // No reading yet: Codex's own threshold, with our instructions.
        assert_eq!(codex_config(None, None).len(), 1);
    }

    #[test]
    fn a_set_limit_moves_the_threshold_and_none_keeps_the_engine_percent() {
        assert_eq!(percent_for(None), ENGINE_PERCENT);
        assert_eq!(claude_env(None)[0].1, "85");
        assert_eq!(claude_env(Some(60))[0].1, "60");
        // Out of range is clamped, never refused at read time.
        assert_eq!(claude_env(Some(5))[0].1, "20");
        assert_eq!(claude_env(Some(250))[0].1, "95");
        let codex = codex_config(Some(200_000), Some(60));
        assert_eq!(codex[1], "model_auto_compact_token_limit=120000");
        assert_eq!(
            codex_config(Some(200_000), None)[1],
            "model_auto_compact_token_limit=170000"
        );
    }

    #[test]
    fn a_compaction_request_is_taken_once() {
        let id = "compact-request-test-agent";
        request_compaction(id);
        assert!(take_compaction_request(id));
        assert!(!take_compaction_request(id));
        assert!(compact_prompt().starts_with("/compact Keep"));
    }

    /// The `compact_boundary` a real `/compact` in `--print` printed on
    /// Claude Code 2.1.318 (ids shortened).
    #[test]
    fn claude_codes_compact_boundary_is_a_compaction() {
        let line = serde_json::json!({"type": "system", "subtype": "compact_boundary",
            "session_id": "s1", "compact_metadata": {"trigger": "manual",
            "pre_tokens": 29470, "post_tokens": 9602}});
        let steps = super::super::stream::claude_steps(&line, 1);
        assert!(steps.contains(&super::super::stream::Step::Compacted));
        let status = serde_json::json!({"type": "system", "subtype": "status",
            "status": "compacting", "session_id": "s1"});
        assert!(!super::super::stream::claude_steps(&status, 1)
            .contains(&super::super::stream::Step::Compacted));
    }

    #[test]
    fn a_quiet_turn_is_marked_only_while_it_runs() {
        let id = "tidy-test-agent";
        assert!(!is_quiet(id));
        {
            let turn = QuietTurn::begin(id, true);
            assert!(is_quiet(id) && is_compacting(id));
            assert!(!turn.compacted());
            note_compacted(id);
            assert!(turn.compacted());
        }
        assert!(!is_quiet(id));
        // The engine's own, mid-turn: nothing to mark.
        note_compacted(id);
        assert!(!is_quiet(id));
    }
}

#[cfg(test)]
mod limit_tests {
    use super::*;

    #[test]
    fn a_limit_sets_the_share_and_none_keeps_the_engines_own() {
        assert_eq!(percent_for(None), ENGINE_PERCENT);
        assert_eq!(percent_for(Some(60)), 60);
        assert_eq!(percent_for(Some(5)), LIMIT_MIN);
        assert_eq!(percent_for(Some(99)), LIMIT_MAX);
        assert_eq!(claude_env(Some(60))[0].1, "60");
        assert_eq!(claude_env(None)[0].1, ENGINE_PERCENT.to_string());
    }
}

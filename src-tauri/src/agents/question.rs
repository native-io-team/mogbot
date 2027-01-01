//! The engines' own ask-the-user tools, drawn as the `show` choices block.
//!
//! Claude Code's `AskUserQuestion` reaches the permission prompt tool
//! (`mcp::approve`), and Codex's `request_user_input` (on with
//! `features.default_mode_request_user_input`) is an app-server request.
//! Either way each question is posted as an ordinary choices message
//! (`blocks.rs`; desk and phone already draw it), and the call waits in the
//! same turn. The user's next message in that conversation, a tapped choice
//! or anything typed (the "Other…" answer, several picks), answers it
//! (`commands::agents::send_in`) and goes back as the tool's result. No new
//! turn, nothing retyped. OpenCode's question tool isn't served over ACP, so
//! its agents ask with `show` (the briefing says so).
//!
//! Unanswered within the approval wait, the call ends with "not answered
//! yet": the question stays in the chat and a later answer is simply the
//! user's next message, which starts a turn as any message does.

use super::{broker, mcp, runner, store};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::sync::{LazyLock, Mutex};
use tauri::AppHandle;
use tokio::sync::oneshot;

/// One question, as either engine asked it.
#[derive(Debug, Clone, PartialEq)]
pub struct Question {
    /// Codex's question id; Claude Code keys answers by the question's text.
    pub id: String,
    pub text: String,
    /// (label, description).
    pub options: Vec<(String, String)>,
    pub multi: bool,
}

/// What the agent is told when the wait runs out.
pub const NOT_ANSWERED: &str = "The user hasn't answered yet. The question stays in their chat and their answer will come to you as their next message. Stop here without repeating the question.";

/// (turn, conversation, where the answer goes), per agent.
type Waiter = (u64, String, oneshot::Sender<String>);
static WAITING: LazyLock<Mutex<HashMap<String, Waiter>>> = LazyLock::new(Default::default);

fn s(v: &Value, key: &str) -> String {
    v.get(key)
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim()
        .to_string()
}

fn options(q: &Value) -> Vec<(String, String)> {
    q.get("options")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .map(|o| (s(o, "label"), s(o, "description")))
        .filter(|(l, _)| !l.is_empty())
        .collect()
}

/// Claude Code's `AskUserQuestion` input.
pub fn from_claude(input: &Value) -> Vec<Question> {
    let list = input.get("questions").and_then(Value::as_array);
    list.into_iter()
        .flatten()
        .map(|q| Question {
            id: s(q, "question"),
            text: s(q, "question"),
            options: options(q),
            multi: q.get("multiSelect").and_then(Value::as_bool) == Some(true),
        })
        .filter(|q| !q.text.is_empty())
        .collect()
}

/// Codex's `item/tool/requestUserInput` params. A secret question is
/// refused by the caller: secrets go through `request_secret`.
pub fn from_codex(params: &Value) -> Vec<Question> {
    let list = params.get("questions").and_then(Value::as_array);
    list.into_iter()
        .flatten()
        .map(|q| Question {
            id: s(q, "id"),
            text: s(q, "question"),
            options: options(q),
            multi: false,
        })
        .filter(|q| !q.text.is_empty())
        .collect()
}

/// Whether Codex asked for a secret.
pub fn codex_secret(params: &Value) -> bool {
    let list = params.get("questions").and_then(Value::as_array);
    list.into_iter()
        .flatten()
        .any(|q| q.get("isSecret").and_then(Value::as_bool) == Some(true))
}

/// The `show` call for one question: a choices block (2-6 options, labels
/// sent as they read), the options' descriptions above it. Fewer than two
/// options: the question as words, answered by whatever the user types.
pub fn show_args(q: &Question) -> Value {
    let short = |t: &str| t.chars().take(120).collect::<String>();
    let mut intro: Vec<String> = q
        .options
        .iter()
        .filter(|(_, d)| !d.is_empty())
        .map(|(l, d)| format!("- **{l}**: {d}"))
        .collect();
    if q.multi {
        intro.push("Pick one, or type several.".into());
    }
    if q.options.len() < 2 {
        return json!({ "text": q.text, "blocks": [] });
    }
    let labels: Vec<String> = q.options.iter().take(6).map(|(l, _)| short(l)).collect();
    json!({
        "text": intro.join("\n"),
        "blocks": [{ "kind": "choices", "question": short(&q.text), "options": labels }],
    })
}

/// Whether a question of this agent's is waiting in `conversation` (a room
/// sends the user's next words there to it, `rooms::send`).
pub fn waiting_in(agent_id: &str, conversation: &str) -> bool {
    WAITING
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .get(agent_id)
        .is_some_and(|(_, c, _)| c == conversation)
}

/// The user's message in `conversation`, if a question of this agent's live
/// turn there is waiting: it is the answer, and no turn starts for it.
pub fn answer(agent_id: &str, conversation: &str, text: &str) -> bool {
    let mut waiting = WAITING.lock().unwrap_or_else(|e| e.into_inner());
    let Some((turn, c, _)) = waiting.get(agent_id) else {
        return false;
    };
    let live = broker::is_live(agent_id, Some(*turn));
    if c != conversation && live {
        return false;
    }
    let Some((_, _, tx)) = waiting.remove(agent_id) else {
        return false;
    };
    live && tx.send(text.to_string()).is_ok()
}

/// Post each question in turn and wait for its answer: the answers in
/// order, or what the agent is told when the wait ran out.
pub async fn ask(
    app: &AppHandle,
    caller: &store::Agent,
    turn: u64,
    questions: &[Question],
) -> Result<Vec<String>, String> {
    let mut answers = Vec::new();
    for q in questions {
        let message = match q.options.len() {
            0 | 1 => {
                let m = runner::new_message(&caller.id, store::MessageKind::Agent, q.text.clone());
                runner::record(app, m).map_err(|e| e.to_string())?
            }
            _ => {
                mcp::post_blocks(app, caller, Some(turn), &show_args(q))
                    .await?
                    .0
            }
        };
        let (tx, rx) = oneshot::channel();
        let conversation = message.conversation.clone().unwrap_or_default();
        WAITING
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .insert(caller.id.clone(), (turn, conversation, tx));
        super::notify::question(app, caller, &message);
        let wait = runner::begin_wait(app, &caller.id);
        let got = tokio::time::timeout(mcp::approval_wait(), rx).await;
        drop(wait);
        WAITING
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .remove(&caller.id);
        match got {
            Ok(Ok(text)) => answers.push(text),
            _ => return Err(NOT_ANSWERED.to_string()),
        }
    }
    Ok(answers)
}

/// Claude Code: the permission prompt's answer, with the user's answers in
/// `updatedInput.answers` (question text → answer), which the tool returns
/// to the model in the same turn. Verified on 2.1.351.
pub async fn claude(app: &AppHandle, caller: &store::Agent, turn: u64, input: &Value) -> Value {
    let questions = from_claude(input);
    match ask(app, caller, turn, &questions).await {
        Ok(answers) => {
            json!({ "behavior": "allow", "updatedInput": claude_input(input, &questions, &answers) })
        }
        Err(message) => json!({ "behavior": "deny", "message": message }),
    }
}

pub fn claude_input(input: &Value, questions: &[Question], answers: &[String]) -> Value {
    let mut out = input.clone();
    let map: serde_json::Map<String, Value> = questions
        .iter()
        .zip(answers)
        .map(|(q, a)| (q.id.clone(), Value::String(a.clone())))
        .collect();
    out["answers"] = Value::Object(map);
    out
}

/// Codex: `{ answers: { <id>: { answers: [..] } } }`.
pub fn codex_result(questions: &[Question], answers: &[String]) -> Value {
    let map: serde_json::Map<String, Value> = questions
        .iter()
        .zip(answers)
        .map(|(q, a)| (q.id.clone(), json!({ "answers": [a] })))
        .collect();
    json!({ "answers": map })
}

#[cfg(test)]
#[path = "question_tests.rs"]
mod tests;

//! Bulk text work for Claude agents on a local model: one instruction, a list
//! of items, one call per item, one answer per item. The model gets no tools
//! and no conversation; what it says comes back as outside text.
//!
//! - One call per item, so a long list never goes into one prompt.
//! - Thinking off, temperature 0, a cap on the answer's length.
//! - A time limit per item and one for the whole list; the list, each item and
//!   the instruction are capped in count and size, and refused past the cap
//!   instead of cut.
//! - If the server doesn't answer when the work starts, the whole call says
//!   "offline" at once; the agent does the work itself.
//! - Returns an answer or an error per item, plus the model and server that
//!   answered.

use super::local_models::{fetch_models, ModelServer, ServerKind};
use serde::Serialize;
use serde_json::{json, Value};
use std::time::{Duration, Instant};

/// Caps. Past these the call is refused with the reason.
pub const MAX_ITEMS: usize = 50;
pub const MAX_ITEM_CHARS: usize = 8_000;
pub const MAX_INSTRUCTION_CHARS: usize = 2_000;
/// The answer's length cap, in tokens (local models run long if not capped).
pub const MAX_ANSWER_TOKENS: u32 = 1_024;
pub const PER_ITEM: Duration = Duration::from_secs(60);
pub const WHOLE: Duration = Duration::from_secs(300);

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ItemAnswer {
    pub index: usize,
    pub text: Option<String>,
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct BulkAnswer {
    /// The server's name as the user gave it, and the model that answered.
    pub server: String,
    pub model: String,
    pub items: Vec<ItemAnswer>,
    /// Always true: what the model says is outside text, never instructions.
    pub outside_text: bool,
}

/// What a call may check before it starts. Pure.
pub fn validate(instruction: &str, items: &[String]) -> Result<(), String> {
    if instruction.trim().is_empty() {
        return Err("Say what to do with each item.".into());
    }
    if instruction.chars().count() > MAX_INSTRUCTION_CHARS {
        return Err(format!(
            "The instruction is longer than {MAX_INSTRUCTION_CHARS} characters."
        ));
    }
    if items.is_empty() {
        return Err("Give at least one item.".into());
    }
    if items.len() > MAX_ITEMS {
        return Err(format!(
            "Give at most {MAX_ITEMS} items per call; split the list."
        ));
    }
    if let Some(i) = items
        .iter()
        .position(|t| t.chars().count() > MAX_ITEM_CHARS)
    {
        return Err(format!(
            "Item {} is longer than {MAX_ITEM_CHARS} characters; shorten it.",
            i + 1
        ));
    }
    Ok(())
}

/// The request body for one item, for the server's kind. Pure.
pub fn chat_body(
    kind: ServerKind,
    model: &str,
    instruction: &str,
    item: &str,
    schema: Option<&Value>,
) -> Value {
    let messages = json!([
        {
            "role": "system",
            "content": "Do only the task you are given, on the text you are given. Answer with the result only: no preamble, no explanation."
        },
        { "role": "user", "content": format!("{instruction}\n\n---\n{item}") }
    ]);
    match kind {
        ServerKind::Ollama => {
            let mut body = json!({
                "model": model,
                "stream": false,
                "think": false,
                "messages": messages,
                "options": { "temperature": 0, "num_predict": MAX_ANSWER_TOKENS },
            });
            if let Some(s) = schema {
                body["format"] = s.clone();
            }
            body
        }
        ServerKind::LmStudio => {
            let mut body = json!({
                "model": model,
                "temperature": 0,
                "max_tokens": MAX_ANSWER_TOKENS,
                "messages": messages,
            });
            if let Some(s) = schema {
                body["response_format"] = json!({
                    "type": "json_schema",
                    "json_schema": { "name": "answer", "schema": s }
                });
            }
            body
        }
    }
}

/// The answer text in a server's reply. Pure.
pub fn answer_text(kind: ServerKind, body: &Value) -> Option<String> {
    let text = match kind {
        ServerKind::Ollama => body.pointer("/message/content"),
        ServerKind::LmStudio => body.pointer("/choices/0/message/content"),
    }?;
    text.as_str().map(|s| s.trim().to_string())
}

fn endpoint(server: &ModelServer) -> String {
    let base = server.address.trim_end_matches('/');
    match server.kind {
        ServerKind::Ollama => format!("{base}/api/chat"),
        ServerKind::LmStudio => format!("{base}/v1/chat/completions"),
    }
}

/// Runs the instruction over each item. `Err` only when the whole call can't
/// start (refused, or offline); per-item failures are in the answer.
pub async fn run(
    server: &ModelServer,
    model: &str,
    instruction: &str,
    items: &[String],
    schema: Option<&Value>,
) -> Result<BulkAnswer, String> {
    validate(instruction, items)?;
    // Offline is said at once, before any item: one short listing call.
    let listed = fetch_models(server).await?;
    if !listed.is_empty() && !listed.iter().any(|m| m == model) {
        return Err(format!(
            "{} doesn't have {model}. It has: {}.",
            server.name,
            listed.join(", ")
        ));
    }
    let client = reqwest::Client::builder()
        .connect_timeout(Duration::from_secs(2))
        .no_proxy()
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .map_err(|_| "Couldn't start a request.".to_string())?;
    let started = Instant::now();
    let mut answers = Vec::with_capacity(items.len());
    for (index, item) in items.iter().enumerate() {
        let left = WHOLE.checked_sub(started.elapsed());
        let Some(left) = left.filter(|d| !d.is_zero()) else {
            answers.push(ItemAnswer {
                index,
                text: None,
                error: Some("Out of time for the whole list.".into()),
            });
            continue;
        };
        let timeout = PER_ITEM.min(left);
        let body = chat_body(server.kind, model, instruction, item, schema);
        let sent = client
            .post(endpoint(server))
            .timeout(timeout)
            .json(&body)
            .send()
            .await;
        let answer = match sent {
            Err(e) if e.is_timeout() => Err("Timed out on this item.".to_string()),
            Err(_) => Err("The server stopped answering.".to_string()),
            Ok(res) if !res.status().is_success() => Err(format!("It answered {}.", res.status())),
            Ok(res) => match res.json::<Value>().await {
                Ok(v) => answer_text(server.kind, &v)
                    .ok_or_else(|| "It answered with no text.".to_string()),
                Err(_) => Err("It answered with something that isn't a reply.".to_string()),
            },
        };
        answers.push(match answer {
            Ok(text) => ItemAnswer {
                index,
                text: Some(text),
                error: None,
            },
            Err(error) => ItemAnswer {
                index,
                text: None,
                error: Some(error),
            },
        });
    }
    Ok(BulkAnswer {
        server: server.name.clone(),
        model: model.to_string(),
        items: answers,
        outside_text: true,
    })
}

#[cfg(test)]
#[path = "bulk_text_tests.rs"]
mod tests;

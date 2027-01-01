//! A reply while it is being written.
//!
//! With `--include-partial-messages` Claude Code interleaves raw API stream
//! events (`stream_event`) with its usual complete `assistant` events. The
//! text deltas of a top-level text block become a *draft*: the UI shows it
//! growing, and the complete block that follows is recorded under the
//! draft's id, so the finished message takes the draft's place instead of
//! appearing beside it. Sub-agent (Task) output streams too, tagged with a
//! `parent_tool_use_id`; it stays internal, exactly as its complete form does.
//!
//! Observed order (claude 2.1, `testdata/stream-partial.jsonl`):
//! `content_block_start` → `content_block_delta`… → the complete `assistant`
//! event for that one block → `content_block_stop`.

use serde_json::Value;

use super::capabilities::Capabilities;
use super::usage::UsageTotals;

/// One thing a turn's output said, whichever engine wrote it. Claude Code's
/// stream-json and Codex's JSONL (`super::codex::steps`) both map onto these,
/// so the runner treats every engine's turn the same way.
#[derive(Debug, Clone, PartialEq)]
pub enum Step {
    /// The session this turn runs in, to resume next time.
    Session(String),
    Capabilities(Capabilities),
    /// A complete top-level text block: a message to the user.
    Reply(String),
    /// What it's doing right now, for the line under its name, when that
    /// isn't a tool call ("Reconnecting to Codex").
    Activity(String),
    /// A tool call: a step of the turn's timeline (`super::work`), and what
    /// the line under its name says while it runs.
    Action(super::work::Action),
    /// What became of a tool call, matched to its step by id.
    Result(super::work::CallResult),
    /// More of what a running command printed (Codex's app server streams
    /// it; Claude Code doesn't), for the live step's "Show output".
    Output {
        id: String,
        text: String,
    },
    Usage(UsageTotals),
    /// How much of the plan is left, as the engine reported it (`super::quota`).
    Quota(super::quota::Quota),
    /// How full the conversation is, as the engine reported it.
    Context(super::context::ContextFill),
    /// The engine compacted the conversation (`super::tidy`).
    Compacted,
    /// The model the turn runs on, as the engine itself said (Claude Code's
    /// `init` event, Codex's `thread/start`), for "What it did".
    Model(String),
    /// The turn ended in an error, in the engine's words.
    Failed(String),
    /// The turn's result is in.
    Done,
    /// Something the engine said along the way that explains a turn which
    /// then ends without a result.
    Detail(String),
    /// The engine's own API error, which it wrote as if it were a reply
    /// (Claude Code's synthetic "API Error: …" message, [`engine_error`]).
    /// Never a chat bubble: a failed step in "What it did", and the turn's
    /// failure only when it was all the turn said.
    EngineError(String),
}

/// One line of Claude Code's stream-json (other than `stream_event`, which
/// feeds [`Drafts`]), as turn steps.
pub fn claude_steps(value: &Value, now: i64) -> Vec<Step> {
    let mut out = Vec::new();
    match value.get("type").and_then(Value::as_str) {
        Some("system") => {
            out.extend(super::capabilities::from_init(value, now).map(Step::Capabilities));
            // Observed on 2.1.318, for `/compact` in `--print` and for its own.
            if value.get("subtype").and_then(Value::as_str) == Some("compact_boundary") {
                out.push(Step::Compacted);
            }
            if let Some(sid) = value.get("session_id").and_then(Value::as_str) {
                out.push(Step::Session(sid.to_string()));
            }
            if value.get("subtype").and_then(Value::as_str) == Some("init") {
                if let Some(model) = value.get("model").and_then(Value::as_str) {
                    out.push(Step::Model(model.to_string()));
                }
            }
        }
        Some("assistant") => {
            if let Some(text) = engine_error(value) {
                out.push(Step::EngineError(text));
                return out;
            }
            // Sub-agent (Task) chatter is internal; only top-level text is a reply.
            if top_level(value) {
                let blocks = value.pointer("/message/content").and_then(Value::as_array);
                for block in blocks.into_iter().flatten() {
                    if block.get("type").and_then(Value::as_str) == Some("text") {
                        let text = block.get("text").and_then(Value::as_str).unwrap_or("");
                        out.push(Step::Reply(text.trim().to_string()));
                    }
                }
            }
            out.extend(
                super::work::claude_actions(value)
                    .into_iter()
                    .map(Step::Action),
            );
        }
        Some("user") => {
            out.extend(
                super::work::claude_results(value)
                    .into_iter()
                    .map(Step::Result),
            );
        }
        Some("rate_limit_event") => {
            out.extend(super::quota::from_claude(value, now).map(Step::Quota));
        }
        Some("result") => {
            out.extend(super::usage::from_result(value).map(Step::Usage));
            if value.get("is_error").and_then(Value::as_bool) == Some(true) {
                out.push(Step::Failed(super::runner::result_error_text(value)));
            }
            out.push(Step::Done);
        }
        _ => {}
    }
    out
}

/// The text of an API error Claude Code wrote into the conversation as an
/// assistant message of its own (model `<synthetic>`, its transcript marks it
/// `isApiErrorMessage`), e.g. "API Error: an image in the conversation could
/// not be processed and was removed. …" (2.1.351, 17 Dec 2026). The engine
/// may carry on after one (it dropped the image and asked again), or end
/// the turn on it: either way it is the engine talking, not the agent.
/// Its other synthetic messages (the usage limit's) are not this.
pub fn engine_error(value: &Value) -> Option<String> {
    let message = value.get("message")?;
    let synthetic = message.get("model").and_then(Value::as_str) == Some("<synthetic>")
        || value.get("isApiErrorMessage").and_then(Value::as_bool) == Some(true);
    if !synthetic {
        return None;
    }
    let text: Vec<&str> = message
        .get("content")?
        .as_array()?
        .iter()
        .filter(|b| b.get("type").and_then(Value::as_str) == Some("text"))
        .filter_map(|b| b.get("text").and_then(Value::as_str))
        .collect();
    let text = text.join("\n").trim().to_string();
    (text.starts_with("API Error") || (top_level(value) && expired_login(&text))).then_some(text)
}

/// Claude reports a terminal login expiry as synthetic assistant text. Do
/// not treat a general 401 from a tool or a model quoting it as a login event.
pub fn expired_login(text: &str) -> bool {
    text.starts_with(
        "Failed to authenticate: this login reached its time limit and cannot be renewed",
    )
}

/// Whether an event belongs to the agent's own conversation rather than a sub-agent's.
pub fn top_level(value: &Value) -> bool {
    value.get("parent_tool_use_id").is_none_or(|p| p.is_null())
}

#[derive(Debug)]
struct Draft {
    id: String,
    /// The block's index within its API message; deltas name it.
    index: u64,
    text: String,
}

/// The one text block being streamed, and whether the UI has seen its latest text.
#[derive(Debug, Default)]
pub struct Drafts {
    current: Option<Draft>,
    dirty: bool,
}

impl Drafts {
    /// Fold in a `stream_event` line. A new text block opens a draft (with a
    /// fresh id from `new_id`); a text delta for it grows the draft.
    pub fn on_stream_event(&mut self, value: &Value, new_id: impl FnOnce() -> String) {
        if !top_level(value) {
            return;
        }
        let Some(event) = value.get("event") else {
            return;
        };
        let index = event.get("index").and_then(Value::as_u64);
        match event.get("type").and_then(Value::as_str) {
            Some("content_block_start") => {
                let is_text =
                    event.pointer("/content_block/type").and_then(Value::as_str) == Some("text");
                if let (true, Some(index)) = (is_text, index) {
                    self.current = Some(Draft {
                        id: new_id(),
                        index,
                        text: String::new(),
                    });
                }
            }
            Some("content_block_delta") => {
                let Some(draft) = self.current.as_mut().filter(|d| Some(d.index) == index) else {
                    return;
                };
                if event.pointer("/delta/type").and_then(Value::as_str) != Some("text_delta") {
                    return;
                }
                if let Some(text) = event.pointer("/delta/text").and_then(Value::as_str) {
                    if !text.is_empty() {
                        draft.text.push_str(text);
                        self.dirty = true;
                    }
                }
            }
            _ => {}
        }
    }

    /// A new reply started streaming (Codex's `item/started agentMessage`).
    pub fn open(&mut self, id: String) {
        self.current = Some(Draft {
            id,
            index: 0,
            text: String::new(),
        });
    }

    /// More of the reply that's streaming (Codex's `item/agentMessage/delta`).
    pub fn grow(&mut self, text: &str) {
        if let Some(draft) = self.current.as_mut().filter(|_| !text.is_empty()) {
            draft.text.push_str(text);
            self.dirty = true;
        }
    }

    /// Changed since the last `flush`.
    pub fn dirty(&self) -> bool {
        self.dirty
    }

    /// The reply streaming now (id, text so far), changed or not: what is
    /// saved so a cut-off turn keeps it.
    pub fn current(&self) -> Option<(&str, &str)> {
        self.current
            .as_ref()
            .map(|d| (d.id.as_str(), d.text.as_str()))
    }

    /// The draft to show (id, text so far), if it changed since last time.
    pub fn flush(&mut self) -> Option<(&str, &str)> {
        if !std::mem::take(&mut self.dirty) {
            return None;
        }
        self.current
            .as_ref()
            .filter(|d| !d.text.trim().is_empty())
            .map(|d| (d.id.as_str(), d.text.as_str()))
    }

    /// A complete text block arrived: the id it should be recorded under, if
    /// it is the block that was streaming. Anything else gets a fresh id.
    pub fn finish(&mut self, complete: &str) -> Option<String> {
        let draft = self.current.as_ref()?;
        if !complete.trim().starts_with(draft.text.trim()) {
            return None;
        }
        self.dirty = false;
        self.current.take().map(|d| d.id)
    }

    /// The turn ended with a block still open (stopped, or the process
    /// died): what was written of it, to keep.
    pub fn take(&mut self) -> Option<(String, String)> {
        self.dirty = false;
        self.current
            .take()
            .map(|d| (d.id, d.text.trim().to_string()))
            .filter(|(_, text)| !text.is_empty())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const SAMPLE: &str = include_str!("testdata/stream-partial.jsonl");
    /// Claude Code 2.1.351's API error, as its transcript recorded it (17
    /// Dec 2026, trimmed), then the real answer the turn went on to give.
    const API_ERROR: &str = include_str!("testdata/claude-api-error.jsonl");

    #[test]
    fn the_engines_api_error_is_never_a_reply() {
        let mut lines = API_ERROR
            .lines()
            .map(|l| serde_json::from_str::<Value>(l).unwrap());
        let error = lines.next().unwrap();
        let steps = claude_steps(&error, 0);
        assert!(
            matches!(steps.as_slice(), [Step::EngineError(t)] if t.starts_with("API Error: an image")),
            "{steps:?}"
        );
        // As stream-json carries it (no transcript fields): the model says it.
        let mut bare = error.clone();
        for key in [
            "isApiErrorMessage",
            "apiError",
            "apiErrorParams",
            "errorDetails",
        ] {
            bare.as_object_mut().unwrap().remove(key);
        }
        assert!(matches!(
            claude_steps(&bare, 0).as_slice(),
            [Step::EngineError(_)]
        ));
        // The answer after it is a reply as ever.
        let answer = claude_steps(&lines.next().unwrap(), 0);
        assert!(matches!(answer.as_slice(), [Step::Reply(t)] if t == "Tally is ready to try."));
        // The agent writing those words itself, or the engine's usage-limit
        // message (its own handling), stays as it was.
        let said = serde_json::json!({"type":"assistant","message":{"model":"claude-fable-5-2","content":[{"type":"text","text":"API Error: 529 is what it said."}]}});
        assert!(matches!(
            claude_steps(&said, 0).as_slice(),
            [Step::Reply(_)]
        ));
        let limit = serde_json::json!({"type":"assistant","message":{"model":"<synthetic>","content":[{"type":"text","text":"You've hit your session limit · resets 4:40pm"}]}});
        assert!(matches!(
            claude_steps(&limit, 0).as_slice(),
            [Step::Reply(_)]
        ));
    }

    #[test]
    fn expired_login_is_an_engine_event_not_an_answer() {
        let text = "Failed to authenticate: this login reached its time limit and cannot be renewed. Run claude auth login to sign in again.";
        let mut event = serde_json::json!({"type":"assistant","message":{"model":"<synthetic>","content":[{"type":"text","text":text}]}});
        assert!(
            matches!(claude_steps(&event,0).as_slice(), [Step::EngineError(s)] if expired_login(s))
        );
        event["parent_tool_use_id"] = "subtask".into();
        assert!(claude_steps(&event, 0).is_empty());
        event["parent_tool_use_id"] = serde_json::Value::Null;
        event["message"]["model"] = "opus".into();
        assert!(matches!(
            claude_steps(&event, 0).as_slice(),
            [Step::Reply(_)]
        ));
        assert!(!expired_login(
            "Failed to authenticate: external tool returned 401"
        ));
    }

    fn ids() -> impl FnMut() -> String {
        let mut n = 0;
        move || {
            n += 1;
            format!("d{n}")
        }
    }

    /// What the runner does, minus the UI: every draft shown, and every
    /// complete text block with the id it is recorded under.
    type Pairs = Vec<(String, String)>;

    fn replay(sample: &str) -> (Pairs, Pairs) {
        let mut drafts = Drafts::default();
        let mut next = ids();
        let (mut shown, mut recorded) = (Vec::new(), Vec::new());
        for line in sample.lines() {
            let value: Value = serde_json::from_str(line).unwrap();
            match value.get("type").and_then(Value::as_str) {
                Some("stream_event") => {
                    drafts.on_stream_event(&value, &mut next);
                    if let Some((id, text)) = drafts.flush() {
                        shown.push((id.to_string(), text.to_string()));
                    }
                }
                Some("assistant") if top_level(&value) => {
                    for block in value["message"]["content"].as_array().unwrap() {
                        if block["type"] == "text" {
                            let text = block["text"].as_str().unwrap();
                            let id = drafts.finish(text).unwrap_or_else(&mut next);
                            recorded.push((id, text.to_string()));
                        }
                    }
                }
                _ => {}
            }
        }
        (shown, recorded)
    }

    #[test]
    fn a_real_stream_grows_a_draft_that_the_complete_block_replaces() {
        let (shown, recorded) = replay(SAMPLE);
        // Two text blocks either side of a Bash call; the tool input never streams as text.
        assert_eq!(recorded.len(), 2);
        let (first_id, first_text) = &recorded[0];
        assert!(first_text.starts_with("Hello there!"));
        let first: Vec<_> = shown.iter().filter(|(id, _)| id == first_id).collect();
        assert!(first.len() > 1, "the first block streamed in pieces");
        assert!(first.windows(2).all(|w| w[1].1.starts_with(&w[0].1)));
        assert_eq!(&first.last().unwrap().1, first_text);
        assert!(shown.iter().all(|(_, text)| !text.contains("command")));
        // The final block streamed too, and kept its draft's id.
        assert!(shown
            .iter()
            .any(|(id, t)| id == &recorded[1].0 && t == "done"));
        assert_ne!(recorded[0].0, recorded[1].0);
    }

    #[test]
    fn a_claude_turn_maps_onto_steps() {
        let steps: Vec<Step> = SAMPLE
            .lines()
            .filter_map(|l| serde_json::from_str::<Value>(l).ok())
            .flat_map(|v| claude_steps(&v, 0))
            .collect();
        let replies = steps.iter().filter(|s| matches!(s, Step::Reply(_))).count();
        assert_eq!(replies, 2);
        assert!(steps
            .iter()
            .any(|s| matches!(s, Step::Action(a) if a.label == "Printed a message")));
        assert!(steps.iter().any(|s| matches!(s, Step::Session(_))));
        assert_eq!(steps.last(), Some(&Step::Done));
    }

    #[test]
    fn sub_agent_text_never_streams() {
        let line = |event: &str| {
            serde_json::from_str::<Value>(&format!(
                r#"{{"type":"stream_event","parent_tool_use_id":"toolu_1","event":{event}}}"#
            ))
            .unwrap()
        };
        let mut drafts = Drafts::default();
        drafts.on_stream_event(
            &line(r#"{"type":"content_block_start","index":0,"content_block":{"type":"text","text":""}}"#),
            || "d1".into(),
        );
        drafts.on_stream_event(
            &line(r#"{"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"internal"}}"#),
            || "d2".into(),
        );
        assert!(!drafts.dirty());
        assert!(drafts.take().is_none());
    }

    #[test]
    fn a_stopped_reply_keeps_what_streamed() {
        let mut drafts = Drafts::default();
        let mut next = ids();
        // Everything up to the first block's third delta, then Stop.
        for line in SAMPLE.lines().take(7) {
            let value: Value = serde_json::from_str(line).unwrap();
            if value["type"] == "stream_event" {
                drafts.on_stream_event(&value, &mut next);
            }
        }
        let (id, text) = drafts.take().unwrap();
        assert_eq!(id, "d1");
        assert_eq!(text, "Hello there! I'm here and ready to help you");
        assert!(drafts.take().is_none());
    }

    #[test]
    fn deltas_are_batched_until_flushed() {
        let mut drafts = Drafts::default();
        let mut next = ids();
        let mut flushes = 0;
        for line in SAMPLE.lines().take(9) {
            let value: Value = serde_json::from_str(line).unwrap();
            if value["type"] == "stream_event" {
                drafts.on_stream_event(&value, &mut next);
            }
        }
        while drafts.flush().is_some() {
            flushes += 1;
        }
        assert_eq!(flushes, 1, "five deltas, one update");
    }
}

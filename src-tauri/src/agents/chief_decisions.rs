//! The Chief's decisions, one at a time (Julian, 26 Nov: "the Chief of Staff
//! gives you simple stuff with images and multiple choice questions").
//!
//! The Chief lines up what only the user can decide with `queue_decisions`:
//! for each, the agent that owns it, a plain-words explanation, the real
//! pictures, and one question whose options carry the Chief's pick first,
//! marked, with a one-line `why`. The app shows them one at a time: a quiet
//! "1 of 5" line, then one message (the words, the pictures, one choices
//! card naming its owner). A pick, or words typed or dictated into the card,
//! go to the owner as the user's own words (`commands::agents::send_in`), and
//! the Chief's chat gets a quiet "Sent to <agent>" line. "Not now" parks it:
//! nothing is sent and nothing is picked, whatever it is about (a send, a
//! post, a payment), and the next one shows. A parked card stays open.
//!
//! The queue is a file in the Chief's folder; every change goes through one
//! lock. The steps are pure ([`add`], [`next_to_show`], [`answered`],
//! [`later`]) and tested; the effects ([`queue`], [`show_next`]) only read,
//! write and post.

use std::sync::Mutex;

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tauri::AppHandle;

use super::answered;
use super::blocks::{self, Body, Choice};
use super::store::{self, Agent, AgentMessage, AgentRef, MessageKind};

pub const TOOL: &str = "queue_decisions";

pub const DESCRIPTION: &str = "Line up decisions only the user can make, for other agents' work: the app shows them ONE at a time (\"1 of 5\"), each as your plain words, the real pictures, then one question with your pick first. Use it whenever you bring the user more than a passing yes/no on someone else's work. Each item: `owner` (the agent whose work it is, from list_agents; never yourself), `explanation` (two or three plain sentences: what it is, a concrete example, why it matters now; no jargon), `pictures` (optional, up to 4: files in your own folder (copy a teammate's shot there first), each {path, label}, e.g. the screenshot the owner shared), `question` (ONE short question per item: never two decisions in one card), `options` (2-4: {label, example (one line showing what picking it looks like; EVERY option has one), why (one short line, on your pick only), recommended (true on your pick)}). Exactly one option is your pick, with a `why`; the app puts it first and marks it \"Chief's pick\", and adds an \"Other\" box last, so don't write an Other option yourself. The user's tap, or what they type or dictate on the card, goes straight to the owner as their own words, and your chat shows \"Sent to <agent>\"; don't relay it yourself. \"Not now\" parks a question and never picks: nothing is sent, published or spent until they pick. After queueing, end your turn with no more text.";

pub fn schema() -> Value {
    json!({
        "type": "object",
        "properties": {
            "items": {
                "type": "array",
                "minItems": 1,
                "maxItems": MAX_ITEMS,
                "items": {
                    "type": "object",
                    "properties": {
                        "owner": { "type": "string", "description": "The agent whose work it is: its name or id." },
                        "explanation": { "type": "string", "description": "Two or three plain sentences, with a concrete example." },
                        "pictures": {
                            "type": "array",
                            "maxItems": MAX_PICTURES,
                            "items": {
                                "type": "object",
                                "properties": {
                                    "path": { "type": "string" },
                                    "label": { "type": "string", "description": "A few words under it (\"A · Chat width at Wide (#89)\")." }
                                },
                                "required": ["path"]
                            }
                        },
                        "question": { "type": "string" },
                        "reask": { "type": "string", "description": "Only to ask something the user already answered, on purpose: what has changed since. Shown on the card. Check answered_questions first." },
                        "options": {
                            "type": "array",
                            "minItems": 2,
                            "maxItems": 4,
                            "items": {
                                "type": "object",
                                "properties": {
                                    "label": { "type": "string" },
                                    "reply": { "type": "string", "description": "What picking it sends the owner, as the user; default the label." },
                                    "description": { "type": "string" },
                                    "example": { "type": "string", "description": "One line showing what picking it looks like. Every option has one." },
                                    "why": { "type": "string" },
                                    "recommended": { "type": "boolean" }
                                },
                                "required": ["label", "example"]
                            }
                        }
                    },
                    "required": ["owner", "explanation", "question", "options"]
                }
            }
        },
        "required": ["items"]
    })
}

pub const MAX_ITEMS: usize = 8;
pub const MAX_PICTURES: usize = 4;
const MAX_EXPLANATION: usize = 600;
/// Open (queued, shown or parked) at most: a long line of questions is a
/// sign the Chief should decide more itself.
pub const MAX_OPEN: usize = 12;

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum State {
    /// Waiting its turn.
    Queued,
    /// On screen, waiting on the user.
    Shown,
    /// "Not now": still open on its card, nothing sent.
    Parked,
    /// Picked or typed: sent to its owner.
    Answered,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct Picture {
    pub path: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub label: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct Item {
    pub id: String,
    pub owner: AgentRef,
    pub explanation: String,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub pictures: Vec<Picture>,
    pub question: String,
    /// The pick first, as `blocks` checked them.
    pub options: Vec<Choice>,
    /// "`at` of `of`" within the call that queued it.
    pub at: usize,
    pub of: usize,
    pub state: State,
    /// The message its card is on, once shown.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub card: Option<String>,
    /// Its question's key, made by the app (`answered`), never the Chief's.
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub key: String,
    /// Asking again on purpose: what changed since the user answered.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reask: Option<String>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
pub struct Queue {
    #[serde(default)]
    pub items: Vec<Item>,
}

fn text_of<'a>(v: &'a Value, key: &str) -> &'a str {
    v.get(key)
        .and_then(Value::as_str)
        .map(str::trim)
        .unwrap_or("")
}

/// Check a `queue_decisions` call: each item's owner on the team (not the
/// Chief), its words short and plain, its options through `blocks`' own
/// checks, exactly one pick with a `why`, moved first. Pure.
pub fn parse(
    args: &Value,
    team: &[Agent],
    mut new_id: impl FnMut() -> String,
) -> Result<Vec<Item>, String> {
    let list = args
        .get("items")
        .and_then(Value::as_array)
        .ok_or("`items` is a list of decisions.")?;
    if list.is_empty() || list.len() > MAX_ITEMS {
        return Err(format!("`items`: 1 to {MAX_ITEMS} decisions."));
    }
    let of = list.len();
    let mut out = Vec::with_capacity(of);
    for (i, raw) in list.iter().enumerate() {
        let at = |e: String| format!("items[{i}]: {e}");
        let owner_said = text_of(raw, "owner");
        if owner_said.is_empty() {
            return Err(at("`owner` names the agent whose work it is.".into()));
        }
        let owner = team
            .iter()
            .find(|a| a.id == owner_said || a.name.eq_ignore_ascii_case(owner_said))
            .ok_or_else(|| {
                at(format!(
                    "no agent called {owner_said} on the team. Use one from list_agents."
                ))
            })?;
        if owner.is_main {
            return Err(at(
                "`owner` is another agent, never you: decide your own work yourself.".into(),
            ));
        }
        let explanation = text_of(raw, "explanation");
        if explanation.is_empty() {
            return Err(at("`explanation` says what it is, in plain words.".into()));
        }
        if explanation.chars().count() > MAX_EXPLANATION {
            return Err(at(format!(
                "`explanation` is at most {MAX_EXPLANATION} characters: two or three sentences."
            )));
        }
        let question = text_of(raw, "question");
        if question.is_empty() {
            return Err(at("`question` is the one thing to decide.".into()));
        }
        let pictures: Vec<Picture> = match raw.get("pictures") {
            None | Some(Value::Null) => Vec::new(),
            Some(v) => serde_json::from_value(v.clone())
                .map_err(|_| at("`pictures` is a list of {path, label}.".into()))?,
        };
        if pictures.len() > MAX_PICTURES {
            return Err(at(format!("at most {MAX_PICTURES} `pictures`.")));
        }
        let mut options = raw.get("options").cloned().unwrap_or(Value::Null);
        // The older shape put the example in `description` ("Example: …").
        if let Some(list) = options.as_array_mut() {
            for o in list {
                let Some(map) = o.as_object_mut() else {
                    continue;
                };
                if map.get("example").is_none() {
                    let moved = map
                        .get("description")
                        .and_then(Value::as_str)
                        .and_then(|d| d.trim().strip_prefix("Example:"))
                        .map(|e| e.trim().to_string());
                    if let Some(e) = moved {
                        map.remove("description");
                        map.insert("example".into(), Value::String(e));
                    }
                }
            }
        }
        if options.as_array().is_some_and(|o| o.len() > 4) {
            return Err(at("2 to 4 `options`: the user picks one.".into()));
        }
        // The same checks as a choice the user sees anywhere.
        let set = blocks::parse(
            &json!({ "blocks": [{ "kind": "choices", "question": question, "options": options }] }),
        )
        .map_err(&at)?;
        let Some(Body::Choices(choices)) = set.items.into_iter().next().map(|b| b.body) else {
            return Err(at("`options` didn't read as a choice.".into()));
        };
        let mut options = choices.options;
        if let Some(n) = options
            .iter()
            .position(|o| o.example.as_deref().is_none_or(|e| e.trim().is_empty()))
        {
            return Err(at(format!(
                "options[{n}] needs an `example`: one line showing what picking it looks like. Every option has one."
            )));
        }
        let pick = options.iter().position(|o| o.recommended).ok_or_else(|| {
            at("mark your pick with `recommended: true`: the user sees it first.".into())
        })?;
        if options[pick]
            .why
            .as_deref()
            .is_none_or(|w| w.trim().is_empty())
        {
            return Err(at("your pick needs a `why`: one short line.".into()));
        }
        // Only the pick says why: the others are just what they are.
        let chosen = options.remove(pick);
        for o in &mut options {
            o.why = None;
        }
        options.insert(0, chosen);
        out.push(Item {
            id: new_id(),
            owner: AgentRef {
                id: owner.id.clone(),
                name: owner.name.clone(),
            },
            explanation: explanation.to_string(),
            pictures,
            question: question.to_string(),
            options,
            at: i + 1,
            of,
            state: State::Queued,
            card: None,
            key: String::new(),
            reask: Some(text_of(raw, "reask").to_string()).filter(|r| !r.is_empty()),
        });
    }
    Ok(out)
}

/// Drop the items whose question the user already answered (unless the item
/// says what changed with `reask`), and give the rest their key. Pure: `book`
/// is what was answered. Returns what stays and what was refused.
pub fn split_answered(
    items: Vec<Item>,
    book: &answered::Book,
    now: i64,
) -> (Vec<Item>, Vec<answered::Repeat>) {
    let mut kept = Vec::with_capacity(items.len());
    let mut refused = Vec::new();
    for mut item in items {
        let q = answered::asked(&item.owner.name, &item.question, &item.explanation);
        if item.reask.is_none() {
            if let Some(hit) = answered::similar(book, &q, now) {
                refused.push(answered::Repeat {
                    line: answered::already_line(hit, now),
                    told: answered::refusal(hit, now),
                });
                continue;
            }
        }
        item.key = q.key;
        kept.push(item);
    }
    (kept, refused)
}

/// Add checked items behind the ones already waiting. Refused past
/// [`MAX_OPEN`] open ones.
pub fn add(queue: &mut Queue, items: Vec<Item>) -> Result<(), String> {
    let open = queue
        .items
        .iter()
        .filter(|i| i.state != State::Answered)
        .count();
    if open + items.len() > MAX_OPEN {
        return Err(format!(
            "{open} questions are already open for the user. Decide what you can yourself, or wait for answers."
        ));
    }
    // Answered ones are history: keep the file small.
    queue.items.retain(|i| i.state != State::Answered);
    queue.items.extend(items);
    Ok(())
}

/// Which item to show now: none while one is on screen (one at a time),
/// else the first still waiting.
pub fn next_to_show(queue: &Queue) -> Option<usize> {
    if queue.items.iter().any(|i| i.state == State::Shown) {
        return None;
    }
    queue.items.iter().position(|i| i.state == State::Queued)
}

/// The item whose card is `card`.
fn on_card<'a>(queue: &'a mut Queue, card: &str) -> Option<&'a mut Item> {
    queue
        .items
        .iter_mut()
        .find(|i| i.card.as_deref() == Some(card))
}

/// The user picked or typed on `card`: it's done. Whether it was one of ours.
pub fn answered(queue: &mut Queue, card: &str) -> bool {
    match on_card(queue, card) {
        Some(item) => {
            item.state = State::Answered;
            true
        }
        None => false,
    }
}

/// "Not now" on `card`: parked, open, nothing sent or picked. Whether it
/// was one on screen or already parked (answered ones stay answered).
pub fn later(queue: &mut Queue, card: &str) -> bool {
    match on_card(queue, card) {
        Some(item) if item.state != State::Answered => {
            item.state = State::Parked;
            true
        }
        _ => false,
    }
}

/// The show-args for an item's message: its words, its pictures, one
/// choices card naming its owner. Goes through `blocks::parse` like any
/// agent's.
pub fn message_args(item: &Item) -> Value {
    let mut list: Vec<Value> = item
        .pictures
        .iter()
        .map(|p| json!({ "kind": "image", "path": p.path, "caption": p.label }))
        .collect();
    list.push(json!({
        "kind": "choices",
        "question": item.question,
        "options": item.options,
        "owner": item.owner.id,
        "decision": item.id,
        "reask": item.reask,
    }));
    json!({ "text": item.explanation, "blocks": list })
}

/// The quiet line above an item: "1 of 5". One item alone has none.
pub fn step_line(item: &Item) -> Option<String> {
    (item.of > 1).then(|| format!("{} of {}", item.at, item.of))
}

/// The quiet line in the Chief's chat after a pick went to its owner.
pub fn sent_line(owner: &str, said: &str) -> String {
    let said = said.trim();
    let short: String = said.chars().take(200).collect();
    let more = if short.len() < said.len() { "…" } else { "" };
    format!("Sent to {owner}: “{short}{more}”")
}

/// The agent a card in the Chief's chat was asked for: the `owner` of its
/// choices block, when that agent is still on the team. Pure.
pub fn owner_of(log: &[AgentMessage], card: &str, team: &[Agent]) -> Option<AgentRef> {
    let message = log
        .iter()
        .rev()
        .find(|m| m.id == card && m.kind == MessageKind::Agent)?;
    let blocks = message.blocks.as_ref()?;
    let owner = blocks
        .get("items")?
        .as_array()?
        .iter()
        .filter(|b| b.get("kind").and_then(Value::as_str) == Some("choices"))
        .find_map(|b| b.get("owner").and_then(Value::as_str))?;
    team.iter()
        .find(|a| a.id == owner && !a.is_main)
        .map(|a| AgentRef {
            id: a.id.clone(),
            name: a.name.clone(),
        })
}

// ---- effects ----

static LOCK: Mutex<()> = Mutex::new(());

fn path(chief_id: &str) -> Result<std::path::PathBuf, String> {
    store::agent_home(chief_id)
        .map(|home| home.join("chief-decisions.json"))
        .map_err(|e| e.to_string())
}

pub fn read(chief_id: &str) -> Queue {
    path(chief_id)
        .ok()
        .and_then(|p| std::fs::read(p).ok())
        .and_then(|bytes| serde_json::from_slice(&bytes).ok())
        .unwrap_or_default()
}

fn write(chief_id: &str, queue: &Queue) -> Result<(), String> {
    let bytes = serde_json::to_vec_pretty(queue).map_err(|e| e.to_string())?;
    store::write_atomic(&path(chief_id)?, &bytes).map_err(|e| e.to_string())
}

/// Change the queue under its lock.
pub fn change<T>(chief_id: &str, f: impl FnOnce(&mut Queue) -> T) -> Result<T, String> {
    let _held = LOCK.lock().unwrap_or_else(|p| p.into_inner());
    let mut queue = read(chief_id);
    let out = f(&mut queue);
    write(chief_id, &queue)?;
    Ok(out)
}

/// The tool: check, add, and show the next one if none is on screen.
pub async fn queue(app: &AppHandle, chief: &Agent, args: &Value) -> Result<String, String> {
    if !chief.is_main {
        return Err("Only the Chief of Staff queues decisions for the user.".into());
    }
    // Words from outside never become a card whose tap speaks for the user.
    if super::runner::from_outside(&chief.id) {
        return Err(
            "Not while answering outside text: tell the user in your reply instead.".into(),
        );
    }
    let team = store::list().map_err(|e| e.to_string())?;
    let items = parse(args, &team, store::new_id)?;
    // Never the same question twice: what the user already answered, in any
    // chat, isn't queued again; the chat gets one quiet line for each.
    let (items, refused) = split_answered(items, &answered::read(), store::now_ms());
    for repeat in &refused {
        let note = super::runner::new_message(&chief.id, MessageKind::Note, repeat.line.clone());
        let _ = super::runner::record_quietly(app, note);
    }
    if items.is_empty() {
        return Err(refused
            .iter()
            .map(|r| r.told.clone())
            .collect::<Vec<_>>()
            .join("\n"));
    }
    let count = items.len();
    change(&chief.id, |q| add(q, items))??;
    let shown = show_next(app, chief).await?;
    Ok(match shown {
        true => format!("Queued {count}. The first is on screen; the rest follow one at a time as the user answers. End your turn now."),
        false => format!("Queued {count} behind the question on screen. End your turn now."),
    } + &match refused.len() {
        0 => String::new(),
        n => format!(" {n} not asked: already answered. {}", refused.iter().map(|r| r.line.clone()).collect::<Vec<_>>().join("; ")),
    })
}

/// Show the next waiting item, if none is on screen. Whether one was shown.
pub async fn show_next(app: &AppHandle, chief: &Agent) -> Result<bool, String> {
    let chief_id = chief.id.as_str();
    let Some(item) = change(chief_id, |q| {
        next_to_show(q).map(|i| {
            q.items[i].state = State::Shown;
            q.items[i].clone()
        })
    })?
    else {
        return Ok(false);
    };
    if let Some(step) = step_line(&item) {
        let line = super::runner::new_message(chief_id, MessageKind::Note, step);
        let _ = super::runner::record_quietly(app, line);
    }
    match super::mcp::post_blocks(app, chief, None, &message_args(&item)).await {
        Ok(message) => {
            let id = item.id.clone();
            change(chief_id, |q| {
                if let Some(it) = q.items.iter_mut().find(|i| i.id == id) {
                    it.card = Some(message.id.clone());
                }
            })?;
            Ok(true)
        }
        Err(e) => {
            // It couldn't be drawn (a picture gone): dropped, never answered.
            let id = item.id.clone();
            change(chief_id, |q| q.items.retain(|i| i.id != id))?;
            Err(e)
        }
    }
}

#[cfg(test)]
#[path = "chief_decisions_tests.rs"]
mod tests;

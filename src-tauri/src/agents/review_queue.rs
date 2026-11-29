//! The Chief's review queue: one file the app keeps beside `answered.json`,
//! so a tidy, a new conversation or a lost session never costs the Chief
//! what it already served. Each item: what was shown, where it stands
//! (shown, answered, live, sent back), the user's exact words, and the
//! commit or link that proves it.
//!
//! Who writes what: the app writes `shown` (when the Chief's card posts) and
//! `answered` plus the user's words (when they answer it, on any device),
//! never the Chief. The Chief marks an answered item `live` or `sent back`,
//! and only with a commit or a link. The text goes into every Chief turn's
//! briefing and, word for word, into every recap (`runner::recap`).
//! Docs: docs/agents.md, "The review queue".

use super::store;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::path::PathBuf;
use std::sync::Mutex;

pub const TOOL: &str = "review_queue";

pub const DESCRIPTION: &str = "The review queue the app keeps for you: every item you showed the user, whether they answered it, whether it is live or sent back, their exact words and the commit or link. Read it BEFORE serving any item: never show again what is answered or live, and never call something live without its commit or link. `action: list` (default) reads it. `action: shown` (`title`, optional `reference`) writes down an item you served in words, not on a card. `action: mark` (`id`, `status`: live or sent_back, `reference`: a commit (7+ hex) or an http(s) link) moves an answered item on. Their words and the answered state are the app's: you can't set them.";

pub fn schema() -> Value {
    json!({
        "type": "object",
        "properties": {
            "action": { "type": "string", "enum": ["list", "shown", "mark"] },
            "title": { "type": "string", "description": "shown: what the item is, in a line." },
            "id": { "type": "string", "description": "mark: the item's id from list." },
            "status": { "type": "string", "enum": ["live", "sent_back"] },
            "reference": { "type": "string", "description": "A commit (7-40 hex) or an http(s) link that shows it." }
        }
    })
}

/// Items kept, newest first, and for how long.
const KEEP_ITEMS: usize = 200;
const KEEP_MS: i64 = 30 * 24 * 3600 * 1000;

/// What the briefing and what a recap carry of it, in characters. Whole
/// items only: the oldest drop first, never the words of one.
pub const BRIEFING_CAP: usize = 1_800;
pub const RECAP_CAP: usize = 8_000;
/// One item's own words, so one long answer can't push the rest out.
const WORDS_CAP: usize = 600;
const TITLE_CAP: usize = 160;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Status {
    Shown,
    Answered,
    Live,
    SentBack,
}

impl Status {
    fn label(self) -> &'static str {
        match self {
            Status::Shown => "shown, not answered",
            Status::Answered => "answered",
            Status::Live => "live",
            Status::SentBack => "sent back",
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct Item {
    /// The question's key (`answered::key_for`) for a card; a slug of the
    /// title for an item served in words.
    pub id: String,
    pub title: String,
    pub status: Status,
    /// The user's own words, as they gave them. Written only from their answer.
    #[serde(default)]
    pub words: Option<String>,
    /// The commit or link that shows it.
    #[serde(default)]
    pub reference: Option<String>,
    pub shown_at: i64,
    pub updated_at: i64,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
pub struct Queue {
    #[serde(default)]
    pub items: Vec<Item>,
}

/* ------------------------------------------------------------- the model */

fn clip(s: &str, max: usize) -> String {
    let s = s.trim();
    if s.chars().count() <= max {
        return s.to_string();
    }
    let mut out: String = s.chars().take(max.saturating_sub(1)).collect();
    out.push('…');
    out
}

/// A commit (7 to 40 hex) or an http(s) link: the only proof an item takes.
pub fn reference_ok(r: &str) -> bool {
    let r = r.trim();
    let hex = (7..=40).contains(&r.len()) && r.chars().all(|c| c.is_ascii_hexdigit());
    let link = (r.starts_with("https://") || r.starts_with("http://"))
        && r.len() > 12
        && !r.chars().any(char::is_whitespace);
    hex || link
}

/// A slug for an item served in words.
pub fn id_for(title: &str) -> String {
    let words: Vec<String> = title
        .to_lowercase()
        .split(|c: char| !c.is_alphanumeric())
        .filter(|w| !w.is_empty())
        .take(8)
        .map(str::to_string)
        .collect();
    format!("said/{}", words.join("-"))
}

/// An item was put in front of the user. A second showing of the same id
/// never moves it back from where it got to.
pub fn shown(q: &mut Queue, id: &str, title: &str, reference: Option<&str>, now: i64) {
    let reference = reference
        .filter(|r| reference_ok(r))
        .map(|r| r.trim().to_string());
    if let Some(item) = q.items.iter_mut().find(|i| i.id == id) {
        if item.reference.is_none() {
            item.reference = reference;
        }
        item.updated_at = now;
        return;
    }
    q.items.push(Item {
        id: id.to_string(),
        title: clip(title, TITLE_CAP),
        status: Status::Shown,
        words: None,
        reference,
        shown_at: now,
        updated_at: now,
    });
    prune(q, now);
}

/// The user answered it: their words, as they gave them. Only an item the
/// queue already holds (a question the Chief did not show isn't its item),
/// and never a step back from live or sent back.
pub fn answered(q: &mut Queue, id: &str, words: &str, now: i64) -> bool {
    let Some(item) = q.items.iter_mut().find(|i| i.id == id) else {
        return false;
    };
    item.words = Some(clip(words, WORDS_CAP));
    if item.status == Status::Shown {
        item.status = Status::Answered;
    }
    item.updated_at = now;
    true
}

/// The Chief moves an answered item on, with its proof.
pub fn mark(
    q: &mut Queue,
    id: &str,
    status: Status,
    reference: &str,
    now: i64,
) -> Result<(), String> {
    if !matches!(status, Status::Live | Status::SentBack) {
        return Err("Only live or sent_back: shown and answered are the app's.".into());
    }
    if !reference_ok(reference) {
        return Err("Give the commit (7+ hex characters) or the link that shows it.".into());
    }
    let Some(item) = q.items.iter_mut().find(|i| i.id == id) else {
        return Err("No item with that id: `list` shows them.".into());
    };
    if item.status == Status::Shown {
        return Err("The user hasn't answered that one yet.".into());
    }
    item.status = status;
    item.reference = Some(reference.trim().to_string());
    item.updated_at = now;
    Ok(())
}

pub fn prune(q: &mut Queue, now: i64) {
    q.items.retain(|i| now - i.updated_at <= KEEP_MS);
    if q.items.len() > KEEP_ITEMS {
        q.items.sort_by_key(|i| std::cmp::Reverse(i.updated_at));
        q.items.truncate(KEEP_ITEMS);
    }
}

/* ------------------------------------------------------------ the words */

fn line_of(i: &Item, now: i64) -> String {
    let mut line = format!("- [{}] {} (id {})", i.status.label(), i.title, i.id);
    if let Some(w) = &i.words {
        line.push_str(&format!(" · they said: “{w}”"));
    }
    if let Some(r) = &i.reference {
        line.push_str(&format!(" · {r}"));
    }
    line.push_str(&format!(
        " · {}",
        super::answered::when_text(i.updated_at, now)
    ));
    line
}

/// The queue as lines, newest first, whole items only within `cap`.
pub fn render(q: &Queue, cap: usize, now: i64) -> String {
    let mut items: Vec<&Item> = q.items.iter().collect();
    items.sort_by_key(|i| std::cmp::Reverse(i.updated_at));
    let mut out = String::new();
    for i in items {
        let line = line_of(i, now);
        if !out.is_empty() && out.chars().count() + line.chars().count() + 1 > cap {
            break;
        }
        if !out.is_empty() {
            out.push('\n');
        }
        out.push_str(&line);
    }
    out
}

const RULE: &str = "Read it BEFORE serving any item. Never show again what is answered, live or sent back; never call something live without the commit or link here; a recap of this chat never replaces it. `review_queue` marks items.";

/// What every Chief turn's briefing carries. Nothing for anyone else, and
/// nothing while the queue is empty.
pub fn briefing(q: &Queue, is_chief: bool, now: i64) -> Option<String> {
    if !is_chief || q.items.is_empty() {
        return None;
    }
    Some(format!(
        "[Review queue, kept by the app]\n{RULE}\n{}",
        render(q, BRIEFING_CAP, now)
    ))
}

/// What a recap carries, word for word: the queue as the app holds it.
pub fn recap_block(q: &Queue, now: i64) -> Option<String> {
    if q.items.is_empty() {
        return None;
    }
    Some(format!(
        "[Review queue, kept by the app: word for word]\n{RULE}\n{}",
        render(q, RECAP_CAP, now)
    ))
}

/* ------------------------------------------------------------------ file */

static LOCK: Mutex<()> = Mutex::new(());

fn path() -> Result<PathBuf, String> {
    store::agents_root()
        .map(|root| root.join("review-queue.json"))
        .map_err(|e| e.to_string())
}

pub fn read() -> Queue {
    path()
        .ok()
        .and_then(|p| std::fs::read(p).ok())
        .and_then(|bytes| serde_json::from_slice(&bytes).ok())
        .unwrap_or_default()
}

fn write(q: &Queue) -> Result<(), String> {
    let bytes = serde_json::to_vec_pretty(q).map_err(|e| e.to_string())?;
    store::write_atomic(&path()?, &bytes).map_err(|e| e.to_string())
}

pub fn change<T>(f: impl FnOnce(&mut Queue) -> T) -> Result<T, String> {
    let _held = LOCK.lock().unwrap_or_else(|p| p.into_inner());
    let mut q = read();
    let out = f(&mut q);
    write(&q)?;
    Ok(out)
}

/// A card posted in the Chief's chat. Never fails the post: a file that
/// can't be written is logged.
pub fn record_shown(id: &str, title: &str, reference: Option<&str>) {
    let now = store::now_ms();
    if let Err(e) = change(|q| shown(q, id, title, reference, now)) {
        tracing::warn!(error = %e, "[Agents] the review queue couldn't be written");
    }
}

/// Every choices block in a set the Chief is posting, keyed as stamped.
pub fn shown_from(set: &super::blocks::BlockSet) {
    for block in &set.items {
        let super::blocks::Body::Choices(c) = &block.body else {
            continue;
        };
        let Some(key) = c.key.as_deref() else {
            continue;
        };
        let question = super::answered::question_of(c);
        let reference = super::answered::refs_of(&question)
            .into_iter()
            .find(|r| reference_ok(r));
        record_shown(key, &question, reference.as_deref());
    }
}

/// The user answered `id`, in these words, anywhere.
pub fn record_answered(id: &str, words: &str) {
    let now = store::now_ms();
    if let Err(e) = change(|q| answered(q, id, words, now)) {
        tracing::warn!(error = %e, "[Agents] the review queue couldn't be written");
    }
}

/// The tool: the Chief's, list / shown / mark. The answer is text.
pub fn run(args: &Value) -> Result<String, String> {
    let arg = |k: &str| args.get(k).and_then(Value::as_str).map(str::trim);
    let now = store::now_ms();
    match arg("action").unwrap_or("list") {
        "list" => {
            let q = read();
            Ok(if q.items.is_empty() {
                "Nothing in the queue yet.".to_string()
            } else {
                render(&q, RECAP_CAP, now)
            })
        }
        "shown" => {
            let title = arg("title")
                .filter(|t| !t.is_empty())
                .ok_or("`title` is needed.")?;
            let id = id_for(title);
            record_shown(&id, title, arg("reference"));
            Ok(format!("Written down as {id}."))
        }
        "mark" => {
            let id = arg("id").ok_or("`id` is needed: `list` shows them.")?;
            let status = match arg("status") {
                Some("live") => Status::Live,
                Some("sent_back") => Status::SentBack,
                _ => return Err("`status` is live or sent_back.".into()),
            };
            let reference = arg("reference").unwrap_or("");
            change(|q| mark(q, id, status, reference, now))??;
            Ok(format!("{id} is now {}.", status.label()))
        }
        _ => Err("`action` is list, shown or mark.".into()),
    }
}

#[cfg(test)]
#[path = "review_queue_tests.rs"]
mod tests;

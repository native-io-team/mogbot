//! Never ask the same question twice (Julian, 27 Nov: "WE HAVE ALREADY BEEN
//! OVER THIS QUESTION 4 TIMES").
//!
//! Every question put to the user (a `queue_decisions` item, a `show`
//! choices block) has a **key** the app derives itself: the asking side
//! (the owner of the work, else the agent asking), a slug of what is being
//! decided, and any commit or issue named (`phone/inline-images-111@d428dae`).
//! An agent can't dodge it by rewording: the key is made from the question's
//! plain words, and a near-identical question with the same references also
//! counts ([`similar`]).
//!
//! Every answer is written to one file, `answered.json` in the app's agents
//! folder, whichever chat the card was answered in ([`record`]). A repeat is
//! refused with the earlier answer ([`check`]), unless the asker names what
//! changed (`reask`). Entries are kept 30 days. `answered_questions` reads
//! the file; the briefing carries the latest few ([`briefing`]).
//!
//! The steps are pure and tested; the file is read and written under one lock.

use std::path::PathBuf;
use std::sync::Mutex;

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use super::store;

pub const TOOL: &str = "answered_questions";
pub const RECORD_TOOL: &str = "record_answer";

pub const DESCRIPTION: &str = "What the user has already answered, in any chat: the question's key, their pick in their words, when and where. Check it BEFORE asking the user anything (queue_decisions, show, or plain words): an answered question is never asked again; act on the answer. `owner` (an agent's name) and `topic` (a word from the question) narrow it. Newest first.";

pub const RECORD_DESCRIPTION: &str = "Only when the user, in their own message just now, answered a question you or a teammate asked in words rather than on a card: record it so nobody asks again. `key` is the question's key from answered_questions or a refused ask; `pick` is their answer in their words. Never for a guess or an answer someone else gave.";

pub fn schema() -> Value {
    json!({
        "type": "object",
        "properties": {
            "owner": { "type": "string", "description": "An agent's name: only answers about its work." },
            "topic": { "type": "string", "description": "A word or two from the question." }
        }
    })
}

pub fn record_schema() -> Value {
    json!({
        "type": "object",
        "properties": {
            "key": { "type": "string", "description": "The question's key." },
            "question": { "type": "string", "description": "The question as it was asked, when there is no key yet." },
            "owner": { "type": "string", "description": "The agent whose work it was about, when there is no key yet." },
            "pick": { "type": "string", "description": "The user's answer, in their words." },
            "item": { "type": "string", "description": "Chief only: the review queue id (said/...) of an item you served in words, so their words are kept with it." }
        },
        "required": ["pick"]
    })
}

/// How long an answer is kept.
pub const KEEP_MS: i64 = 30 * 24 * 3600 * 1000;
/// How far back a reworded question still counts as the same.
pub const SIMILAR_MS: i64 = 7 * 24 * 3600 * 1000;
/// The share of significant words two questions must have in common.
const SIMILAR_AT: f64 = 0.6;
/// The briefing: the last answers, in at most this many characters.
pub const BRIEFING_CAP: usize = 600;
const BRIEFING_COUNT: usize = 10;
const SLUG_WORDS: usize = 4;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct Entry {
    pub key: String,
    /// The asking side's name as a slug (the owner of the work, else the asking agent).
    pub owner: String,
    /// The owner's name, as it was then.
    #[serde(default)]
    pub owner_name: String,
    /// The question's significant words, for matching a reworded repeat.
    pub words: Vec<String>,
    /// Commits and issues the question named (`d428dae`, `#111`).
    #[serde(default)]
    pub refs: Vec<String>,
    /// The user's pick, in their words.
    pub pick: String,
    pub at: i64,
    /// The chat it was answered in (an agent's name).
    #[serde(default)]
    pub chat: String,
    #[serde(default)]
    pub card: Option<String>,
    /// `desk` or `phone`, when known.
    #[serde(default)]
    pub device: Option<String>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
pub struct Book {
    #[serde(default)]
    pub entries: Vec<Entry>,
}

/* ------------------------------------------------------------------ keys */

const STOP: &[&str] = &[
    "the", "a", "an", "is", "are", "was", "were", "be", "to", "of", "and", "or", "for", "on", "in",
    "at", "it", "its", "this", "that", "do", "does", "did", "you", "your", "we", "our", "i", "me",
    "my", "should", "would", "could", "can", "will", "shall", "want", "like", "which", "what",
    "how", "with", "as", "by", "from", "so", "if", "now", "then", "ok", "okay", "please", "just",
    "one", "or", "not", "no", "yes",
];

/// The question's significant words: lower-cased, letters and digits only,
/// without filler, each once, in order.
pub fn words_of(question: &str) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    for raw in question.split(|c: char| !c.is_alphanumeric()) {
        let w = raw.to_lowercase();
        if w.is_empty() || STOP.contains(&w.as_str()) || is_ref_like(&w) {
            continue;
        }
        if !out.contains(&w) {
            out.push(w);
        }
    }
    out
}

/// A hex run of 7 to 40 characters with a digit and a letter in it: a commit.
fn is_sha(w: &str) -> bool {
    (7..=40).contains(&w.len())
        && w.chars().all(|c| c.is_ascii_hexdigit())
        && w.chars().any(|c| c.is_ascii_digit())
        && w.chars().any(|c| c.is_ascii_alphabetic())
}

fn is_ref_like(w: &str) -> bool {
    is_sha(w)
}

/// Commits and issues the text names, as `d428dae` (first 7) and `#111`,
/// sorted, each once.
pub fn refs_of(text: &str) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    let lower = text.to_lowercase();
    for (i, c) in lower.char_indices() {
        if c == '#' {
            let digits: String = lower[i + 1..]
                .chars()
                .take_while(|d| d.is_ascii_digit())
                .collect();
            if !digits.is_empty() {
                out.push(format!("#{digits}"));
            }
        }
    }
    for raw in lower.split(|c: char| !c.is_ascii_alphanumeric()) {
        if is_sha(raw) {
            out.push(raw.chars().take(7).collect());
        }
    }
    out.sort();
    out.dedup();
    out
}

fn slug_of(name: &str) -> String {
    let mut s = String::new();
    for c in name.to_lowercase().chars() {
        if c.is_ascii_alphanumeric() {
            s.push(c);
        } else if !s.ends_with('-') && !s.is_empty() {
            s.push('-');
        }
    }
    s.trim_end_matches('-').to_string()
}

/// The key for a question: `owner/first-words@refs`. Made from the owner and
/// the question's words and references only, so rewording the filler, the
/// punctuation or the order of the pictures changes nothing.
pub fn key_for(owner: &str, question: &str, extra: &str) -> String {
    let mut words = words_of(question);
    // The same words in any order are the same question.
    words.sort();
    words.truncate(SLUG_WORDS);
    let mut refs = refs_of(question);
    refs.extend(refs_of(extra));
    refs.sort();
    refs.dedup();
    let mut key = format!("{}/{}", slug_of(owner), words.join("-"));
    if !refs.is_empty() {
        key.push('@');
        key.push_str(&refs.join(","));
    }
    key
}

/// How alike two word lists are, 0 to 1 (shared over the smaller).
pub fn overlap(a: &[String], b: &[String]) -> f64 {
    if a.is_empty() || b.is_empty() {
        return 0.0;
    }
    let shared = a.iter().filter(|w| b.contains(w)).count() as f64;
    shared / a.len().min(b.len()) as f64
}

/* ------------------------------------------------------------ the checks */

/// One question as the app reads it: the key, whose it is, its words and the
/// commits and issues it names.
#[derive(Debug, Clone, PartialEq)]
pub struct Asked {
    pub key: String,
    pub owner: String,
    pub owner_name: String,
    pub words: Vec<String>,
    pub refs: Vec<String>,
}

/// Read a question: `owner_name` is whose work it is (else who asks), `extra`
/// the words around it (the explanation) that may name a commit or issue.
pub fn asked(owner_name: &str, question: &str, extra: &str) -> Asked {
    let mut refs = refs_of(question);
    refs.extend(refs_of(extra));
    refs.sort();
    refs.dedup();
    Asked {
        key: key_for(owner_name, question, extra),
        owner: slug_of(owner_name),
        owner_name: owner_name.to_string(),
        words: words_of(question),
        refs,
    }
}

/// The question a choices block asks, for its key: the one `question`, or
/// the pages' questions together.
pub fn question_of(c: &super::blocks::Choices) -> String {
    let mut parts: Vec<&str> = Vec::new();
    if let Some(q) = c.question.as_deref() {
        parts.push(q);
    }
    parts.extend(c.questions.iter().map(|q| q.question.as_str()));
    parts.join(" ")
}

/// The earlier answer to this question, if there is one: the same key, else
/// (within [`SIMILAR_MS`]) the same owner, the same references and a question
/// [`SIMILAR_AT`] alike. A question naming something new (another commit or
/// issue) never matches an older one.
pub fn similar<'a>(book: &'a Book, q: &Asked, now: i64) -> Option<&'a Entry> {
    if let Some(hit) = book
        .entries
        .iter()
        .rev()
        .find(|e| e.key == q.key && now - e.at <= KEEP_MS)
    {
        return Some(hit);
    }
    book.entries.iter().rev().find(|e| {
        e.owner == q.owner
            && now - e.at <= SIMILAR_MS
            && e.refs == q.refs
            && overlap(&e.words, &q.words) >= SIMILAR_AT
    })
}

/// "Already answered: <pick> (<when>, in <chat>)": the one quiet line, and
/// what a refused ask is told.
pub fn already_line(e: &Entry, now: i64) -> String {
    let chat = if e.chat.is_empty() {
        String::new()
    } else {
        format!(", in {}", e.chat)
    };
    format!(
        "Already answered: {} ({}{chat})",
        e.pick,
        when_text(e.at, now)
    )
}

/// "today", "yesterday", "3 days ago".
pub fn when_text(at: i64, now: i64) -> String {
    let days = ((now - at).max(0)) / (24 * 3600 * 1000);
    match days {
        0 => "today".into(),
        1 => "yesterday".into(),
        n => format!("{n} days ago"),
    }
}

/// What a refused ask is told: the earlier answer, and how to ask again for a
/// real reason.
pub fn refusal(e: &Entry, now: i64) -> String {
    format!(
        "{}. The user already decided this: act on it instead of asking again. If something has really changed since, ask again with `reask` saying what changed.",
        already_line(e, now)
    )
}

/// Drop what's older than [`KEEP_MS`].
pub fn prune(book: &mut Book, now: i64) {
    book.entries.retain(|e| now - e.at <= KEEP_MS);
}

/// Add an answer; the same key replaces its older one.
pub fn add(book: &mut Book, entry: Entry, now: i64) {
    book.entries.retain(|e| e.key != entry.key);
    book.entries.push(entry);
    prune(book, now);
}

/// Answers for `owner` (an agent's name or id) and `topic`, newest first.
pub fn matching<'a>(book: &'a Book, owner: Option<&str>, topic: Option<&str>) -> Vec<&'a Entry> {
    let owner = owner
        .map(|o| o.trim().to_lowercase())
        .filter(|o| !o.is_empty());
    let topic = topic
        .map(|t| t.trim().to_lowercase())
        .filter(|t| !t.is_empty());
    let mut out: Vec<&Entry> = book
        .entries
        .iter()
        .filter(|e| match &owner {
            Some(o) => e.owner_name.to_lowercase().contains(o) || e.owner.contains(&slug_of(o)),
            None => true,
        })
        .filter(|e| match &topic {
            Some(t) => e.key.contains(t.as_str()) || e.words.iter().any(|w| w.contains(t.as_str())),
            None => true,
        })
        .collect();
    out.reverse();
    out
}

fn line_of(e: &Entry, now: i64) -> String {
    format!("{}: {} ({})", e.key, e.pick, when_text(e.at, now))
}

/// The tool's answer.
pub fn render(book: &Book, owner: Option<&str>, topic: Option<&str>, now: i64) -> String {
    let hits = matching(book, owner, topic);
    if hits.is_empty() {
        return "Nothing answered yet on that. Ask the user, once.".into();
    }
    hits.iter()
        .take(20)
        .map(|e| line_of(e, now))
        .collect::<Vec<_>>()
        .join("\n")
}

/// The briefing line for every agent, with the Chief's latest answers: capped
/// at [`BRIEFING_CAP`]. `None` with nothing answered, for any agent.
pub fn briefing(book: &Book, is_chief: bool, now: i64) -> Option<String> {
    if book.entries.is_empty() {
        return None;
    }
    let mut out = String::from(
        "## Already answered\n\nBefore asking the user anything, check answered_questions: an answered question is never asked again; act on the answer.",
    );
    if is_chief {
        out.push_str(" Latest:");
        for e in matching(book, None, None).into_iter().take(BRIEFING_COUNT) {
            let line = format!("\n- {}", line_of(e, now));
            if out.chars().count() + line.chars().count() > BRIEFING_CAP {
                break;
            }
            out.push_str(&line);
        }
    }
    Some(out)
}

/// A repeat that was refused: the quiet line for the chat, and what the
/// asking agent is told.
#[derive(Debug, Clone, PartialEq)]
pub struct Repeat {
    pub line: String,
    pub told: String,
}

/// Give every choices block its key, and refuse one the user already
/// answered (unless it carries a `reask`). The key is the app's: whatever the
/// agent wrote there is replaced. Pure but for reading the book it is handed.
pub fn stamp(
    set: &mut super::blocks::BlockSet,
    asker: &str,
    book: &Book,
    now: i64,
) -> Result<(), Repeat> {
    let intro = set.intro.clone().unwrap_or_default();
    for block in &mut set.items {
        let super::blocks::Body::Choices(c) = &mut block.body else {
            continue;
        };
        let whose = c.owner_name.clone().unwrap_or_else(|| asker.to_string());
        let q = asked(&whose, &question_of(c), &intro);
        c.key = Some(q.key.clone());
        if c.reask.is_some() {
            continue;
        }
        if let Some(hit) = similar(book, &q, now) {
            return Err(Repeat {
                line: already_line(hit, now),
                told: refusal(hit, now),
            });
        }
    }
    Ok(())
}

/// The choices a card asked, as the question its answer is recorded under:
/// from the key the app stamped on it, so the answer lands on the same key
/// the ask was checked against.
pub fn asked_on_card(c: &super::blocks::Choices, fallback_owner: &str, intro: &str) -> Asked {
    let whose = c
        .owner_name
        .clone()
        .unwrap_or_else(|| fallback_owner.to_string());
    let mut a = asked(&whose, &question_of(c), intro);
    if let Some(k) = &c.key {
        a.key = k.clone();
    }
    a
}

/// The question a `record_answer` call names: by `question` (and `owner`),
/// else by the key alone (then only that key matches it).
pub fn asked_from_args(args: &Value, asker: &str) -> Option<Asked> {
    let text = |k: &str| {
        args.get(k)
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|t| !t.is_empty())
    };
    let given = text("key");
    let mut a = match text("question") {
        Some(q) => asked(text("owner").unwrap_or(asker), q, ""),
        None => {
            let key = given?;
            let owner = key.split('/').next().unwrap_or("").to_string();
            Asked {
                key: key.to_string(),
                owner: owner.clone(),
                owner_name: owner,
                words: Vec::new(),
                refs: refs_of(key),
            }
        }
    };
    if let Some(k) = given {
        a.key = k.to_string();
    }
    Some(a)
}

/// The question a card in `log` asked, as its answer is recorded: the card's
/// first choices block. `None` for a card that asks nothing.
pub fn from_card(message: &store::AgentMessage, asker: &str) -> Option<Asked> {
    let set: super::blocks::BlockSet = serde_json::from_value(message.blocks.clone()?).ok()?;
    let intro = set.intro.clone().unwrap_or_default();
    set.items.iter().find_map(|b| match &b.body {
        super::blocks::Body::Choices(c) => Some(asked_on_card(c, asker, &intro)),
        _ => None,
    })
}

/// The user answered `card` in `log` with `pick`: write it down under the key
/// the card was asked with. Whether the card asked anything (an approval or a
/// plain message asks nothing and writes nothing).
pub fn record_from_log(log: &[store::AgentMessage], card: &str, pick: &str, chat: &str) -> bool {
    let Some(asked) = log
        .iter()
        .rev()
        .find(|m| m.id == card && m.kind == store::MessageKind::Agent)
        .and_then(|m| from_card(m, chat))
    else {
        return false;
    };
    record(&asked, pick, chat, Some(card), None);
    true
}

/// `record_answer` needs the user's own typed words in this turn: the one
/// rule `remember_permission` uses, here with the pick quoted from them.
pub fn typed_pick_ok(said: Option<&str>, pick: &str) -> Result<(), &'static str> {
    let Some(said) = said else {
        return Err("Only when the user just answered you in their own message in this chat.");
    };
    let (said, pick) = (said.to_lowercase(), pick.trim().to_lowercase());
    if pick.is_empty() {
        return Err("Say what they answered.");
    }
    // Their words, not a paraphrase: some word of the pick is in what they typed.
    if pick
        .split_whitespace()
        .any(|w| w.len() > 2 && said.contains(w))
    {
        Ok(())
    } else {
        Err("That isn't in what the user typed just now.")
    }
}

/* ------------------------------------------------------------------ file */

static LOCK: Mutex<()> = Mutex::new(());

fn path() -> Result<PathBuf, String> {
    store::agents_root()
        .map(|root| root.join("answered.json"))
        .map_err(|e| e.to_string())
}

pub fn read() -> Book {
    path()
        .ok()
        .and_then(|p| std::fs::read(p).ok())
        .and_then(|bytes| serde_json::from_slice(&bytes).ok())
        .unwrap_or_default()
}

fn write(book: &Book) -> Result<(), String> {
    let bytes = serde_json::to_vec_pretty(book).map_err(|e| e.to_string())?;
    store::write_atomic(&path()?, &bytes).map_err(|e| e.to_string())
}

/// Change the book under its lock.
pub fn change<T>(f: impl FnOnce(&mut Book) -> T) -> Result<T, String> {
    let _held = LOCK.lock().unwrap_or_else(|p| p.into_inner());
    let mut book = read();
    let out = f(&mut book);
    write(&book)?;
    Ok(out)
}

/// Write one answer, wherever it was given. Never fails the answer itself:
/// a file that can't be written is logged and the answer still goes.
pub fn record(q: &Asked, pick: &str, chat: &str, card: Option<&str>, device: Option<&str>) {
    let now = store::now_ms();
    let entry = Entry {
        key: q.key.clone(),
        owner: q.owner.clone(),
        owner_name: q.owner_name.clone(),
        words: q.words.clone(),
        refs: q.refs.clone(),
        pick: pick.trim().to_string(),
        at: now,
        chat: chat.to_string(),
        card: card.map(str::to_string),
        device: device.map(str::to_string),
    };
    if let Err(e) = change(|b| add(b, entry, now)) {
        tracing::warn!(error = %e, "[Agents] an answer couldn't be written to answered.json");
    }
    // The Chief's review queue keeps their words with the item, from a card
    // answer only: a typed answer comes through `mcp::record_answer`, which
    // checks it is the Chief's and the user's own words.
    if card.is_some() {
        super::review_queue::record_answered(&q.key, pick);
    }
}

/// The earlier answer to a question about to be asked, and what a refused
/// ask is told. Read now.
pub fn find(q: &Asked) -> Option<(Entry, String)> {
    let now = store::now_ms();
    let book = read();
    similar(&book, q, now).map(|e| (e.clone(), refusal(e, now)))
}

#[cfg(test)]
#[path = "answered_tests.rs"]
mod tests;

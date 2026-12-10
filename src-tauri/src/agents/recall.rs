//! `recall`: an agent searching its own memory and archive.
//!
//! The playbook (`super::playbook`) rides in every turn; everything else an
//! agent once noted sits in its archive. `recall("a few words")` finds it:
//! both the archive and the memory section as it stands now (so a line that
//! didn't fit the playbook's budget is still found), ranked by how well the
//! words match (BM25 over the agent's own lines, a whole-phrase bonus, newer
//! first on a tie), each hit cited by where it lives, the answer capped.
//!
//! It reads only the agent's own files: nothing here is outside text.

use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};
use std::path::Path;

use super::memory::{self, Entry};
use super::playbook::{self, Archived};
use super::store;
use crate::errors::CommandError;

pub const TOOL: &str = "recall";
pub const DESCRIPTION: &str = "Search your own memory and its archive: older notes, past work, dates, ids, who said what. Your playbook (the memory in every turn) is the short part; the rest is here. Give a few words, the way the note would have said it. Answers the best matches, cited as [memory N] or [archive N, filed DATE], capped. Check here before asking the user something you may already have been told.";

/// At most this many hits in one answer.
pub const MAX_HITS: usize = 6;
/// The answer's whole length, header and citations included.
pub const MAX_CHARS: usize = 1_500;
/// One hit's text, before it's clipped.
pub const MAX_HIT_CHARS: usize = 300;
/// Query words used; the rest are ignored.
const MAX_TERMS: usize = 12;

pub fn schema() -> Value {
    json!({
        "type": "object",
        "properties": {
            "query": { "type": "string", "description": "A few words to look for: \"cargo slot\", \"draft-mac tip\", \"who reviews releases\"." },
            "limit": { "type": "integer", "minimum": 1, "maximum": MAX_HITS, "description": "At most this many matches (default and cap 6)." }
        },
        "required": ["query"]
    })
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Source {
    Memory,
    Archive,
}

/// One line that can be found, from either place.
#[derive(Debug, Clone, PartialEq)]
pub struct Doc {
    pub source: Source,
    /// 1-based, in its own place's order.
    pub number: usize,
    pub text: String,
    /// When an archived line was filed.
    pub filed: Option<String>,
}

#[derive(Debug, Clone, PartialEq)]
pub struct Hit {
    pub doc: Doc,
    pub score: f64,
}

const STOP: &[&str] = &[
    "the", "a", "an", "and", "or", "of", "to", "in", "on", "at", "for", "is", "it", "its", "be",
    "was", "are", "with", "by", "as", "from", "that", "this", "what", "who", "when", "where",
    "how", "my", "me", "i", "we", "our", "you", "your", "did", "do", "does", "about", "any",
];

fn words(text: &str) -> Vec<String> {
    text.to_lowercase()
        .split(|c: char| !(c.is_alphanumeric() || c == '-' || c == '_' || c == '.'))
        .map(|w| w.trim_matches(|c| c == '-' || c == '_' || c == '.'))
        .filter(|w| w.chars().count() >= 2)
        .map(str::to_string)
        .collect()
}

fn terms(query: &str) -> Vec<String> {
    let mut seen = HashSet::new();
    words(query)
        .into_iter()
        .filter(|w| !STOP.contains(&w.as_str()))
        .filter(|w| seen.insert(w.clone()))
        .take(MAX_TERMS)
        .collect()
}

/// How often `term` occurs in `doc_words`: an exact word counts 1, a longer
/// word it starts (term of 4+ letters: "build" in "builds") counts 0.6.
fn frequency(term: &str, doc_words: &[String]) -> f64 {
    doc_words
        .iter()
        .map(|w| {
            if w == term {
                1.0
            } else if term.chars().count() >= 4 && w.starts_with(term) {
                0.6
            } else {
                0.0
            }
        })
        .sum()
}

/// The ranked matches for `query` among `docs`, best first.
pub fn search(docs: &[Doc], query: &str) -> Vec<Hit> {
    let terms = terms(query);
    if terms.is_empty() || docs.is_empty() {
        return Vec::new();
    }
    let tokenised: Vec<Vec<String>> = docs.iter().map(|d| words(&d.text)).collect();
    let n = docs.len() as f64;
    let avg = tokenised.iter().map(|t| t.len()).sum::<usize>() as f64 / n;
    let df: HashMap<&str, f64> = terms
        .iter()
        .map(|t| {
            let count = tokenised.iter().filter(|w| frequency(t, w) > 0.0).count();
            (t.as_str(), count as f64)
        })
        .collect();
    let phrase = query.trim().to_lowercase();
    let phrase_counts = phrase.split_whitespace().count() >= 2;
    let (k1, b) = (1.2, 0.75);

    let mut hits: Vec<Hit> = docs
        .iter()
        .zip(&tokenised)
        .filter_map(|(doc, dw)| {
            let len = dw.len() as f64;
            let mut score = 0.0;
            let mut matched = 0;
            for t in &terms {
                let f = frequency(t, dw);
                if f == 0.0 {
                    continue;
                }
                matched += 1;
                let d = df[t.as_str()];
                let idf = ((n - d + 0.5) / (d + 0.5) + 1.0).ln();
                score += idf * f * (k1 + 1.0) / (f + k1 * (1.0 - b + b * len / avg.max(1.0)));
            }
            if matched == 0 {
                return None;
            }
            // Lines matching more of the words beat lines repeating one.
            score *= 1.0 + matched as f64 / terms.len() as f64;
            if phrase_counts && doc.text.to_lowercase().contains(&phrase) {
                score += 1.5;
            }
            Some(Hit {
                doc: doc.clone(),
                score,
            })
        })
        .collect();
    // Best first; on a tie, what's in memory now, then the newer line.
    hits.sort_by(|a, b| {
        b.score
            .partial_cmp(&a.score)
            .unwrap_or(std::cmp::Ordering::Equal)
            .then_with(|| (a.doc.source == Source::Archive).cmp(&(b.doc.source == Source::Archive)))
            .then_with(|| b.doc.number.cmp(&a.doc.number))
    });
    hits
}

fn citation(doc: &Doc) -> String {
    match (doc.source, &doc.filed) {
        (Source::Memory, _) => format!("[memory {}]", doc.number),
        (Source::Archive, Some(when)) => format!("[archive {}, filed {when}]", doc.number),
        (Source::Archive, None) => format!("[archive {}]", doc.number),
    }
}

fn clip(text: &str, max: usize) -> String {
    let flat = text.split_whitespace().collect::<Vec<_>>().join(" ");
    if flat.chars().count() <= max {
        return flat;
    }
    flat.chars()
        .take(max - 1)
        .collect::<String>()
        .trim_end()
        .to_string()
        + "…"
}

/// The answer the agent reads: a header, then one cited line per hit, never
/// over [`MAX_CHARS`].
pub fn render(query: &str, hits: &[Hit], limit: usize) -> String {
    let q = clip(query, 80);
    if hits.is_empty() {
        return format!("Nothing in your memory or archive matches \"{q}\". Try other words, or it was never noted.");
    }
    let limit = limit.clamp(1, MAX_HITS);
    let shown = hits.len().min(limit);
    let mut out = format!("{shown} of {} matches for \"{q}\":\n", hits.len());
    let mut used = 0;
    for hit in hits.iter().take(limit) {
        let line = format!(
            "- {} {}\n",
            citation(&hit.doc),
            clip(&hit.doc.text, MAX_HIT_CHARS)
        );
        let tail_room = 60;
        if out.chars().count() + line.chars().count() + tail_room > MAX_CHARS {
            break;
        }
        out.push_str(&line);
        used += 1;
    }
    if used < hits.len() {
        out.push_str(&format!(
            "({} more not shown: use more specific words.)",
            hits.len() - used
        ));
    }
    out.trim_end().to_string()
}

/// The lines `recall` searches: memory as it stands, then the archive.
pub fn docs(memory: &[Entry], archive: &[Archived]) -> Vec<Doc> {
    let mut out: Vec<Doc> = memory
        .iter()
        .enumerate()
        .map(|(i, e)| Doc {
            source: Source::Memory,
            number: i + 1,
            text: e.text.clone(),
            filed: None,
        })
        .collect();
    out.extend(archive.iter().enumerate().map(|(i, a)| Doc {
        source: Source::Archive,
        number: i + 1,
        text: a.text.clone(),
        filed: Some(a.filed.clone()).filter(|f| !f.is_empty()),
    }));
    out
}

/// `recall` in an agent's own home.
pub fn answer_in(home: &Path, args: &Value) -> String {
    let query = args
        .get("query")
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim();
    if terms(query).is_empty() {
        return "Say what to look for: a few words, the way the note would have said it."
            .to_string();
    }
    let limit = args
        .get("limit")
        .and_then(Value::as_u64)
        .map(|n| n as usize)
        .unwrap_or(MAX_HITS);
    let raw = std::fs::read_to_string(home.join("CLAUDE.md")).unwrap_or_default();
    let all = docs(&memory::entries(&raw), &playbook::read_archive(home));
    render(query, &search(&all, query), limit)
}

/// `recall` for an agent: what the bridge answers its tool call with.
pub fn answer(agent_id: &str, args: &Value) -> Result<String, CommandError> {
    store::get(agent_id)?;
    Ok(answer_in(&store::agent_home(agent_id)?, args))
}

#[cfg(test)]
#[path = "recall_tests.rs"]
mod tests;

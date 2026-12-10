//! The memory diet: an agent's playbook, and the one-time split that makes it.
//!
//! An agent's `## Memory` grew into a diary: standing rules mixed with dated
//! status lines, all of it riding in every turn. The playbook is the part
//! worth carrying every time (standing rules, who's who, where things live),
//! held to [`BUDGET_TOKENS`]; the rest goes to the agent's archive
//! (`memory-archive.jsonl` in its home), which it reads with `recall`
//! (`super::recall`), ranked, cited and capped.
//!
//! The split is shown before it is written ([`preview`]) and written only
//! against the exact file that was shown ([`apply`], by fingerprint). It never
//! drops a line: every entry lands in the playbook or the archive, and
//! [`apply`] checks that before it touches CLAUDE.md. The archive is written
//! first, so a failure part-way leaves a line in both places, never in none.
//!
//! Sorting is by rule, not by a model: a line is archived when it reads as
//! the status of some work (in progress, waiting on, a branch tip, commit
//! ids) or as a dated event with no standing rule in it; everything else stays.
//! If what stays is still over budget, the lines that read least like a rule
//! move to the archive too, each with its reason.

use regex::Regex;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::path::{Path, PathBuf};
use std::sync::OnceLock;

use super::memory::{self, Change, Entry};
use super::store;
use crate::errors::CommandError;

/// The playbook's size in every turn: an estimate, four characters a token.
pub const BUDGET_TOKENS: usize = 2_000;
/// The archive file in the agent's home.
pub const ARCHIVE_FILE: &str = "memory-archive.jsonl";

/// Tokens a text costs, estimated as one per four characters, rounded up.
pub fn estimate_tokens(text: &str) -> usize {
    text.chars().count().div_ceil(4)
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Place {
    Playbook,
    Archive,
}

/// Why a line went where it went, in the words the preview shows.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Why {
    StandingRule,
    WhereSomethingIs,
    NoDateOrStatus,
    StatusOfWork,
    DatedEvent,
    OverBudget,
}

impl Why {
    pub fn words(self) -> &'static str {
        match self {
            Why::StandingRule => "a standing rule",
            Why::WhereSomethingIs => "where something lives",
            Why::NoDateOrStatus => "no date or status in it",
            Why::StatusOfWork => "the status of some work",
            Why::DatedEvent => "a dated event",
            Why::OverBudget => "over the playbook's 2k-token budget",
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Placed {
    /// Its position among the memory's entries.
    pub index: usize,
    pub entry: Entry,
    pub place: Place,
    pub why: Why,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Split {
    /// Of the whole CLAUDE.md the split was made from; [`apply`] refuses any other.
    pub fingerprint: String,
    /// Every entry, in memory order, each with its place.
    pub lines: Vec<Placed>,
    /// The playbook's estimated size after the split.
    pub playbook_tokens: usize,
}

impl Split {
    pub fn playbook(&self) -> impl Iterator<Item = &Placed> {
        self.lines.iter().filter(|p| p.place == Place::Playbook)
    }
    pub fn archive(&self) -> impl Iterator<Item = &Placed> {
        self.lines.iter().filter(|p| p.place == Place::Archive)
    }
}

/* ------------------------------------------------------------- sorting */

fn date_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        let month = r"(?:jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*";
        Regex::new(&format!(
            r"(?i)\b(?:\d{{1,2}}(?:st|nd|rd|th)?\s+{month}|{month}\s+\d{{1,2}}(?:st|nd|rd|th)?|\d{{4}}-\d{{2}}-\d{{2}})\b"
        ))
        .expect("date pattern")
    })
}

fn sha_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"\b[0-9a-f]{7,40}\b").expect("sha pattern"))
}

fn path_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(r"(?:~/|/Users/|https?://|\b[\w.-]+/[\w.-]+\.\w{1,5}\b)").expect("path pattern")
    })
}

/// Words that mark a line as the state of some work rather than a rule.
const STATUS: &[&str] = &[
    "in progress",
    "waiting on",
    "waits on",
    " tip ",
    "parked",
    "(done",
    "done:",
    " done ",
    "done.",
    "merged",
    "not done",
    "proof run",
    "sent to",
    "tonight",
    "yesterday",
];

/// Words that mark a standing rule. Matched as whole words.
const RULE: &[&str] = &[
    "never",
    "always",
    "don't",
    "do not",
    "must",
    "only",
    "rule",
    "rules",
    "prefer",
    "use",
    "lesson",
    "avoid",
    "before every",
    "wants",
    "default",
    "instead of",
];

fn whole_word(hay: &str, word: &str) -> bool {
    let bytes = hay.as_bytes();
    let mut from = 0;
    while let Some(at) = hay[from..].find(word) {
        let start = from + at;
        let end = start + word.len();
        let before = start == 0 || !bytes[start - 1].is_ascii_alphanumeric();
        let after = end >= bytes.len() || !bytes[end].is_ascii_alphanumeric();
        if before && after {
            return true;
        }
        from = start + word.len().max(1);
    }
    false
}

#[derive(Debug, Clone, Copy)]
struct Signals {
    status: usize,
    rule: usize,
    dated: bool,
    place_ref: bool,
}

fn signals(text: &str) -> Signals {
    let lower = format!(" {} ", text.to_lowercase());
    let shas = sha_re()
        .find_iter(&lower)
        .filter(|m| {
            let s = m.as_str();
            s.bytes().any(|b| b.is_ascii_digit()) && s.bytes().any(|b| b.is_ascii_alphabetic())
        })
        .count();
    let mut status = STATUS.iter().filter(|w| lower.contains(*w)).count();
    if shas >= 2 {
        status += 1;
    }
    if lower
        .trim_start()
        .trim_start_matches(['*', '-', ' '])
        .starts_with("in progress")
    {
        status += 2;
    }
    Signals {
        status,
        rule: RULE.iter().filter(|w| whole_word(&lower, w)).count(),
        dated: date_re().is_match(text),
        place_ref: path_re().is_match(text),
    }
}

/// Where one entry belongs, before the budget is applied.
pub fn classify(text: &str) -> (Place, Why) {
    let s = signals(text);
    if s.status > s.rule {
        (Place::Archive, Why::StatusOfWork)
    } else if s.dated && s.rule == 0 {
        (Place::Archive, Why::DatedEvent)
    } else if s.rule > 0 {
        (Place::Playbook, Why::StandingRule)
    } else if s.place_ref {
        (Place::Playbook, Why::WhereSomethingIs)
    } else {
        (Place::Playbook, Why::NoDateOrStatus)
    }
}

/// How much a line reads like something worth every turn; the budget moves
/// the lowest first.
fn keep_score(text: &str) -> i64 {
    let s = signals(text);
    2 * s.rule as i64 + s.place_ref as i64 - s.status as i64 - s.dated as i64
}

/// One entry as the playbook shows it: a list item, continuation lines indented.
fn as_line(entry: &Entry) -> String {
    let mut out = String::from("- ");
    for (i, l) in entry.text.lines().enumerate() {
        if i > 0 {
            out.push_str("\n  ");
        }
        out.push_str(l);
    }
    out
}

fn tokens_of<'a>(entries: impl Iterator<Item = &'a Entry>) -> usize {
    entries.map(|e| estimate_tokens(&as_line(e)) + 1).sum()
}

pub fn fingerprint(raw: &str) -> String {
    hex::encode(Sha256::digest(raw.as_bytes()))[..16].to_string()
}

/// The split of a CLAUDE.md's memory, made in memory only.
pub fn plan(raw: &str) -> Split {
    plan_with_budget(raw, BUDGET_TOKENS)
}

pub fn plan_with_budget(raw: &str, budget: usize) -> Split {
    let mut lines: Vec<Placed> = memory::entries(raw)
        .into_iter()
        .enumerate()
        .map(|(index, entry)| {
            let (place, why) = classify(&entry.text);
            Placed {
                index,
                entry,
                place,
                why,
            }
        })
        .collect();
    // Over budget: move the lines that read least like a rule, the longest
    // first among equals, until what stays fits.
    let mut order: Vec<usize> = (0..lines.len())
        .filter(|&i| lines[i].place == Place::Playbook)
        .collect();
    order.sort_by_key(|&i| {
        (
            keep_score(&lines[i].entry.text),
            std::cmp::Reverse(lines[i].entry.text.chars().count()),
            std::cmp::Reverse(i),
        )
    });
    let mut moving = order.into_iter();
    while tokens_of(
        lines
            .iter()
            .filter(|p| p.place == Place::Playbook)
            .map(|p| &p.entry),
    ) > budget
    {
        let Some(i) = moving.next() else { break };
        lines[i].place = Place::Archive;
        lines[i].why = Why::OverBudget;
    }
    let playbook_tokens = tokens_of(
        lines
            .iter()
            .filter(|p| p.place == Place::Playbook)
            .map(|p| &p.entry),
    );
    Split {
        fingerprint: fingerprint(raw),
        lines,
        playbook_tokens,
    }
}

/// The split as the user and the agent read it before it's written.
pub fn render(split: &Split) -> String {
    let keep: Vec<&Placed> = split.playbook().collect();
    let moved: Vec<&Placed> = split.archive().collect();
    let mut out = format!(
        "Playbook, in every turn: {} lines, about {} tokens (estimate, of {}).\n",
        keep.len(),
        split.playbook_tokens,
        BUDGET_TOKENS
    );
    for p in &keep {
        out.push_str(&format!("{}  ({})\n", as_line(&p.entry), p.why.words()));
    }
    out.push_str(&format!(
        "\nArchive, found with recall: {} lines.\n",
        moved.len()
    ));
    for p in &moved {
        out.push_str(&format!("{}  ({})\n", as_line(&p.entry), p.why.words()));
    }
    out.push_str(&format!(
        "\nNothing is dropped: {} + {} = {} lines.",
        keep.len(),
        moved.len(),
        split.lines.len()
    ));
    out
}

/* ------------------------------------------------------------ archive */

/// One archived line, as stored.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Archived {
    pub text: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub group: Option<String>,
    /// When it was filed (YYYY-MM-DD).
    pub filed: String,
    /// Why it was filed, in the preview's words.
    #[serde(default)]
    pub why: String,
}

pub fn archive_path(home: &Path) -> PathBuf {
    home.join(ARCHIVE_FILE)
}

/// Every archived line, oldest first. A line that doesn't parse is skipped,
/// never an error: the archive must always be readable.
pub fn read_archive(home: &Path) -> Vec<Archived> {
    let Ok(raw) = std::fs::read_to_string(archive_path(home)) else {
        return Vec::new();
    };
    raw.lines()
        .filter(|l| !l.trim().is_empty())
        .filter_map(|l| serde_json::from_str(l).ok())
        .collect()
}

fn write_archive(home: &Path, all: &[Archived]) -> Result<(), CommandError> {
    let mut body = String::new();
    for a in all {
        body.push_str(&serde_json::to_string(a).map_err(super::err_io)?);
        body.push('\n');
    }
    let path = archive_path(home);
    let tmp = path.with_extension("jsonl.tmp");
    store::write_private(&tmp, body.as_bytes()).map_err(super::err_io)?;
    std::fs::rename(&tmp, &path).map_err(super::err_io)
}

/* ------------------------------------------------------------- on disk */

/// What [`apply`] did.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Applied {
    pub kept: usize,
    pub archived: usize,
    pub playbook_tokens: usize,
}

fn refused(why: &str) -> CommandError {
    CommandError::expected(why.to_string())
}

/// The split of this agent's memory, to show before it's written.
pub fn preview(agent_id: &str) -> Result<Split, CommandError> {
    store::get(agent_id)?;
    let home = store::agent_home(agent_id)?;
    Ok(plan(&read_claude_md(&home)?))
}

/// Writes the split that was shown, if CLAUDE.md is still exactly what it was.
pub fn apply(agent_id: &str, fingerprint: &str) -> Result<Applied, CommandError> {
    store::get(agent_id)?;
    apply_in(&store::agent_home(agent_id)?, fingerprint, &today())
}

fn today() -> String {
    chrono::Local::now().format("%Y-%m-%d").to_string()
}

fn read_claude_md(home: &Path) -> Result<String, CommandError> {
    match std::fs::read_to_string(home.join("CLAUDE.md")) {
        Ok(s) => Ok(s),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(String::new()),
        Err(e) => Err(super::err_io(e)),
    }
}

/// The split, written in `home`. Archive first, then CLAUDE.md, and only
/// after checking that every line is in exactly one of the two.
pub fn apply_in(home: &Path, fingerprint: &str, filed: &str) -> Result<Applied, CommandError> {
    let raw = read_claude_md(home)?;
    if self::fingerprint(&raw) != fingerprint {
        return Err(refused(
            "Memory changed since the split was shown. Show it again, then apply that one.",
        ));
    }
    let split = plan(&raw);
    let moving: Vec<&Placed> = split.archive().collect();

    // CLAUDE.md as it will be: the archived entries deleted, last first, so
    // the positions of the ones still to go don't shift.
    let mut next = raw.clone();
    for p in moving.iter().rev() {
        let change = Change::Delete {
            index: p.index,
            original: p.entry.text.clone(),
        };
        next = memory::apply(&next, &change)?.0;
    }

    // Never drop a line: what stays plus what's filed is exactly what was.
    let stays = memory::entries(&next);
    let kept: Vec<Entry> = split.playbook().map(|p| p.entry.clone()).collect();
    if stays != kept || stays.len() + moving.len() != split.lines.len() {
        return Err(refused(
            "The split didn't add up to the memory it came from, so nothing was written.",
        ));
    }

    if !moving.is_empty() {
        let mut all = read_archive(home);
        for p in &moving {
            if !all.iter().any(|a| a.text == p.entry.text) {
                all.push(Archived {
                    text: p.entry.text.clone(),
                    group: p.entry.group.clone(),
                    filed: filed.to_string(),
                    why: p.why.words().to_string(),
                });
            }
        }
        write_archive(home, &all)?;
        // The archive is on disk; only now does memory lose the lines.
        if read_claude_md(home)? != raw {
            return Err(refused(
                "Memory changed while the split was being written. The archive has the lines; show the split again.",
            ));
        }
        let path = home.join("CLAUDE.md");
        let tmp = path.with_extension("md.tmp");
        store::note_claude_md_write(&path);
        store::write_private(&tmp, next.as_bytes()).map_err(super::err_io)?;
        std::fs::rename(&tmp, &path).map_err(super::err_io)?;
    }
    Ok(Applied {
        kept: kept.len(),
        archived: moving.len(),
        playbook_tokens: split.playbook_tokens,
    })
}

/* ------------------------------------------------------- in every turn */

/// The playbook text for an agent, for its turn's prompt: its memory's
/// entries as they stand, held to [`BUDGET_TOKENS`], and one line saying the
/// archive is there when it has anything (or when lines didn't fit).
pub fn text(agent_id: &str) -> Result<String, CommandError> {
    let home = store::agent_home(agent_id)?;
    Ok(text_from(
        &read_claude_md(&home)?,
        read_archive(&home).len(),
    ))
}

/// [`text`] from a CLAUDE.md and the number of archived lines.
pub fn text_from(raw: &str, archived: usize) -> String {
    let mut out = String::new();
    let mut used = 0;
    let mut left_out = 0;
    for entry in memory::entries(raw) {
        let line = as_line(&entry);
        let cost = estimate_tokens(&line) + 1;
        if left_out > 0 || used + cost > BUDGET_TOKENS {
            left_out += 1;
            continue;
        }
        used += cost;
        out.push_str(&line);
        out.push('\n');
    }
    if left_out > 0 {
        out.push_str(&format!(
            "({left_out} more memory lines didn't fit here; recall(\"a few words\") finds them, and anything in your archive.)\n"
        ));
    } else if archived > 0 {
        out.push_str(&format!(
            "(Your archive holds {archived} older lines; recall(\"a few words\") finds them.)\n"
        ));
    }
    out
}

#[cfg(test)]
#[path = "playbook_tests.rs"]
mod tests;

//! Search across every agent's conversation.
//!
//! A plain scan of each `messages.jsonl`: at the scale one person's agents
//! reach (tens of agents, thousands of lines) reading them is faster than
//! keeping an index honest. Matching is case-insensitive and every word of the
//! query must appear in the message; hits are newest first. Each log is read
//! newest line first, without its lock (it is append-only), raw lines that
//! can't hold every word are skipped before parsing, and an agent stops once
//! it has [`MAX_HITS`]. 100 agents × 10k messages: well under 500 ms.

use serde::Serialize;

use super::store::{self, AgentMessage, MessageKind};
use crate::errors::CommandError;

/// Most hits returned. Past this a search is too vague to scroll through.
pub const MAX_HITS: usize = 50;
/// Characters of context kept before the first match in a snippet.
const LEAD: usize = 40;
/// Total snippet length, in characters, before ellipses.
const SNIPPET_LEN: usize = 140;

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SearchHit {
    pub agent_id: String,
    pub agent_name: String,
    pub agent_color: String,
    pub message_id: String,
    pub ts: i64,
    pub kind: MessageKind,
    /// The other agent, for agent-to-agent lines.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub peer_name: Option<String>,
    /// The text around the first match, whitespace collapsed, with `…` where cut.
    pub snippet: String,
    /// Said in a room: the hit opens the room, not the agent's chat. The
    /// agent fields are then who said it (empty for the user's own line).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub room_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub room_name: Option<String>,
    /// The agent's conversation it was said in (`conversations::of`): the
    /// hit opens that conversation before scrolling to it. Absent for a
    /// room's line.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub conversation: Option<String>,
}

/// The words of a query, lowercased. Empty when there's nothing to search for.
fn terms(query: &str) -> Vec<Vec<char>> {
    query
        .split_whitespace()
        .map(lower_chars)
        .filter(|w| !w.is_empty())
        .collect()
}

/// Lowercase one char to one char, so positions in the lowered text are
/// positions in the original. The few chars that lowercase to several (İ)
/// are kept as they are.
fn lower_char(c: char) -> char {
    let mut lower = c.to_lowercase();
    match (lower.next(), lower.next()) {
        (Some(l), None) => l,
        _ => c,
    }
}

fn lower_chars(s: &str) -> Vec<char> {
    s.chars().map(lower_char).collect()
}

fn find(haystack: &[char], needle: &[char]) -> Option<usize> {
    if needle.is_empty() || needle.len() > haystack.len() {
        return None;
    }
    haystack.windows(needle.len()).position(|w| w == needle)
}

/// What the user saw, minus the markdown punctuation and line breaks that
/// would make a one-line snippet unreadable.
fn plain(text: &str) -> Vec<char> {
    let mut out = String::with_capacity(text.len());
    for line in text.lines() {
        let line = line.trim_start().trim_start_matches('#').trim_start();
        out.push_str(&line.replace("**", "").replace('`', ""));
        out.push(' ');
    }
    let mut chars = Vec::with_capacity(out.len());
    let mut last_space = true;
    for c in out.chars() {
        let space = c.is_whitespace();
        if space && last_space {
            continue;
        }
        chars.push(if space { ' ' } else { c });
        last_space = space;
    }
    while chars.last() == Some(&' ') {
        chars.pop();
    }
    chars
}

/// The searchable text of a message, or `None` for lines that aren't
/// conversation (approval cards, errors).
fn searchable(message: &AgentMessage) -> Option<&str> {
    match message.kind {
        MessageKind::User
        | MessageKind::Agent
        | MessageKind::SentToAgent
        | MessageKind::FromAgent
        // A fired check-in's text is the note it was scheduled with.
        | MessageKind::CheckIn
        // What was sent to a project session, and its reply.
        | MessageKind::Session => Some(&message.text),
        MessageKind::Approval | MessageKind::Error | MessageKind::Note | MessageKind::Changes => None,
    }
}

/// A snippet around `at` (a char index into `text`), cut on word boundaries
/// where one is close.
fn snippet(text: &[char], at: usize) -> String {
    if text.len() <= SNIPPET_LEN {
        return text.iter().collect();
    }
    let mut start = at.saturating_sub(LEAD);
    // Don't start mid-word if a space is near.
    if start > 0 {
        if let Some(space) = text[start..at].iter().position(|c| *c == ' ') {
            start += space + 1;
        }
    }
    let mut end = (start + SNIPPET_LEN).min(text.len());
    if end < text.len() {
        if let Some(space) = text[start..end].iter().rposition(|c| *c == ' ') {
            if space > (end - start) / 2 {
                end = start + space;
            }
        }
    }
    let mut out = String::new();
    if start > 0 {
        out.push('…');
    }
    out.extend(text[start..end].iter());
    if end < text.len() {
        out.push('…');
    }
    out
}

/// Whether every term is in the message; if so, the snippet around the
/// earliest one.
fn match_message(message: &AgentMessage, terms: &[Vec<char>]) -> Option<String> {
    let text = plain(searchable(message)?);
    let lowered: Vec<char> = text.iter().copied().map(lower_char).collect();
    let mut first = usize::MAX;
    for term in terms {
        first = first.min(find(&lowered, term)?);
    }
    Some(snippet(&text, first))
}

/// Whether a raw log line (lowered, ASCII only, so offsets stay put) may hold
/// every term, before it is parsed. Exact as a filter for what
/// [`match_message`] matches, which is in the line's own text lowered the
/// same way, except where markdown it drops (`**`, a backtick) joins words
/// (those lines are checked with it dropped), a char is JSON-escaped (a term
/// with a quote, backslash or control char isn't used to filter; a line with
/// a `\u` escape, or JSON's optional `\/`, is let through), a non-ASCII char
/// lowers to an ASCII one (the Kelvin sign is `k`: such a line is let
/// through), or a term isn't ASCII (left to the parse).
/// U+212A KELVIN SIGN, the one char outside ASCII that lowercases into it
/// (to `k`). (U+0130's lowercase starts with `i` but carries a combining dot,
/// so it never matches an ASCII term in the parse either.)
const KELVIN: char = '\u{212A}';

struct Prefilter {
    terms: Vec<String>,
}

impl Prefilter {
    fn new(terms: &[Vec<char>]) -> Self {
        let usable = |t: &&Vec<char>| {
            t.iter()
                .all(|c| c.is_ascii() && !matches!(c, '"' | '\\') && !c.is_control())
        };
        Prefilter {
            terms: terms
                .iter()
                .filter(usable)
                .map(|t| t.iter().collect())
                .collect(),
        }
    }

    fn may_match(&self, lowered: &str) -> bool {
        let all = |line: &str| self.terms.iter().all(|t| line.contains(t.as_str()));
        if self.terms.is_empty()
            || all(lowered)
            || lowered.contains("\\u")
            || lowered.contains("\\/")
            || lowered.contains(KELVIN)
        {
            return true;
        }
        (lowered.contains("**") || lowered.contains('`'))
            && all(&lowered.replace("**", "").replace('`', ""))
    }
}

/// One agent's hits, newest first, at most `limit`. The log is read from its
/// end in growing chunks, only as far back as it takes, and without its lock:
/// it is only ever appended to, and a line torn by an append in progress just
/// doesn't parse.
fn search_agent(
    agent: &store::Agent,
    rooms: &[String],
    terms: &[Vec<char>],
    limit: usize,
) -> Result<Vec<SearchHit>, CommandError> {
    let path = store::agent_home(&agent.id)?.join("messages.jsonl");
    // A line said in a room is found in the room (its copy there), once;
    // here only when that room is gone, with nowhere else to find it.
    scan_log(&path, terms, limit, |message, snippet| {
        let elsewhere = message.room.as_ref().is_some_and(|r| rooms.contains(r));
        (!elsewhere).then(|| SearchHit {
            agent_id: agent.id.clone(),
            agent_name: agent.name.clone(),
            agent_color: agent.color.clone(),
            peer_name: message.peer.as_ref().map(|p| p.name.clone()),
            message_id: message.id.clone(),
            ts: message.ts,
            kind: message.kind,
            snippet,
            room_id: None,
            room_name: None,
            conversation: Some(super::conversations::of(message).to_string()),
        })
    })
}

/// One room's hits, newest first, at most `limit`: the user's lines and
/// what its members said there.
fn search_room(
    room: &super::rooms::Room,
    agents: &[store::Agent],
    terms: &[Vec<char>],
    limit: usize,
) -> Result<Vec<SearchHit>, CommandError> {
    let path = super::rooms::rooms_root()?
        .join(&room.id)
        .join("messages.jsonl");
    scan_log(&path, terms, limit, |message, snippet| {
        let speaker = agents.iter().find(|a| a.id == message.agent_id);
        Some(SearchHit {
            agent_id: message.agent_id.clone(),
            agent_name: speaker.map(|a| a.name.clone()).unwrap_or_default(),
            agent_color: speaker.map(|a| a.color.clone()).unwrap_or_default(),
            peer_name: message.peer.as_ref().map(|p| p.name.clone()),
            message_id: message.id.clone(),
            ts: message.ts,
            kind: message.kind,
            snippet,
            room_id: Some(room.id.clone()),
            room_name: Some(room.name.clone()),
            conversation: None,
        })
    })
}

/// Lines of an agent's own CLAUDE.md (its instructions and `## Memory`)
/// holding every word of `query`, in file order, at most `limit`. For
/// `search_my_chat` across the team: what an agent remembers is often the
/// answer ("the F150 is in the shop until Friday") before any chat is.
pub fn memory_lines(home: &std::path::Path, query: &str, limit: usize) -> Vec<String> {
    let terms = terms(query);
    if terms.is_empty() {
        return Vec::new();
    }
    std::fs::read_to_string(home.join("CLAUDE.md"))
        .unwrap_or_default()
        .lines()
        .map(str::trim)
        .filter(|l| !l.is_empty())
        .filter(|l| {
            let lowered = lower_chars(l);
            terms.iter().all(|t| find(&lowered, t).is_some())
        })
        .take(limit)
        .map(|l| l.chars().take(500).collect())
        .collect()
}

/// The messages in one agent's own chat that hold every word of `query`,
/// whole, newest first (`search_my_chat`: an agent reading back what it and
/// the user already said, instead of asking).
pub fn own_messages(
    agent_id: &str,
    query: &str,
    limit: usize,
) -> Result<Vec<AgentMessage>, CommandError> {
    let terms = terms(query);
    if terms.is_empty() {
        return Ok(Vec::new());
    }
    let path = store::agent_home(agent_id)?.join("messages.jsonl");
    scan_log(&path, &terms, limit, |message, _| Some(message.clone()))
}

/// The messages around one in an agent's log, oldest first: up to `before`
/// ahead of it, the message itself, and up to `after` behind it. `None` when
/// the id isn't in the log. The read-back half of search (`read_my_chat`):
/// a hit is a pointer, this is the verbatim stretch it points into, so
/// nothing has to be summarised at write time.
pub fn window(
    agent_id: &str,
    around: &str,
    before: usize,
    after: usize,
) -> Result<Option<Vec<AgentMessage>>, CommandError> {
    let mut page = store::messages_page(agent_id, before, Some(around), None)?;
    let rest = store::messages_where(agent_id, &|m| m.id == around)?;
    let Some(target) = rest.into_iter().next() else {
        return Ok(None);
    };
    let ts = target.ts;
    let ahead: std::collections::HashSet<String> = page.iter().map(|m| m.id.clone()).collect();
    // ponytail: a same-millisecond twin older than the `before` window shows
    // up after the target; log positions would fix it if it ever matters.
    let later = store::messages_where(agent_id, &|m| {
        m.ts >= ts && m.id != around && !ahead.contains(&m.id)
    })?;
    page.push(target);
    page.extend(later.into_iter().take(after));
    Ok(Some(page))
}

/// An agent's messages from `from` up to (not including) `to`, in ms since
/// the epoch, oldest first, at most `limit` (the earliest ones).
pub fn between(
    agent_id: &str,
    from: i64,
    to: i64,
    limit: usize,
) -> Result<Vec<AgentMessage>, CommandError> {
    let mut found = store::messages_where(agent_id, &|m| m.ts >= from && m.ts < to)?;
    found.truncate(limit);
    Ok(found)
}

/// Hits in one log, newest first, read from its end in growing chunks.
fn scan_log<T>(
    path: &std::path::Path,
    terms: &[Vec<char>],
    limit: usize,
    hit: impl Fn(&AgentMessage, String) -> Option<T>,
) -> Result<Vec<T>, CommandError> {
    use std::io::{Read, Seek, SeekFrom};
    let mut file = match std::fs::File::open(path) {
        Ok(f) => f,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(Vec::new()),
        Err(e) => return Err(super::err_io(e.to_string())),
    };
    let mut end = file.metadata().map_err(super::err_io)?.len();
    let filter = Prefilter::new(terms);
    let mut hits = Vec::new();
    let mut chunk: u64 = 256 * 1024;
    // The start of a later chunk's first line, cut by the chunk edge.
    let mut carry: Vec<u8> = Vec::new();
    while end > 0 && hits.len() < limit {
        let from = end.saturating_sub(chunk);
        let mut buf = vec![0u8; (end - from) as usize];
        file.seek(SeekFrom::Start(from))
            .and_then(|_| file.read_exact(&mut buf))
            .map_err(super::err_io)?;
        buf.extend_from_slice(&carry);
        end = from;
        let whole_from = if from == 0 {
            0
        } else {
            match buf.iter().position(|b| *b == b'\n') {
                Some(at) => at + 1,
                None => {
                    carry = buf;
                    chunk = chunk.saturating_mul(2);
                    continue;
                }
            }
        };
        carry = buf[..whole_from].to_vec();
        let text = String::from_utf8_lossy(&buf[whole_from..]);
        let lowered = text.to_ascii_lowercase();
        for (low, line) in lowered.split('\n').rev().zip(text.split('\n').rev()) {
            if hits.len() >= limit {
                break;
            }
            if line.trim().is_empty() || !filter.may_match(low) {
                continue;
            }
            let Ok(message) = serde_json::from_str::<AgentMessage>(line) else {
                continue;
            };
            if let Some(found) =
                match_message(&message, terms).and_then(|snippet| hit(&message, snippet))
            {
                hits.push(found);
            }
        }
        chunk = chunk.saturating_mul(2).min(8 * 1024 * 1024);
    }
    Ok(hits)
}

/// Search the given agents' conversations. Separate from [`search`] so tests
/// can run it over a fixed set. An agent whose log can't be read is left
/// out, not the whole search.
pub fn search_in(
    agents: &[store::Agent],
    query: &str,
    limit: usize,
) -> Result<Vec<SearchHit>, CommandError> {
    let terms = terms(query);
    if terms.is_empty() {
        return Ok(Vec::new());
    }
    let rooms: Vec<String> = super::rooms::list()
        .unwrap_or_default()
        .into_iter()
        .map(|r| r.id)
        .collect();
    let rooms = &rooms;
    // Each agent's newest `limit` are all that could make the cut; agents are
    // read a few at a time, in order, so the merge below is deterministic.
    let threads = std::thread::available_parallelism()
        .map_or(4, |n| n.get())
        .clamp(1, 8);
    let per = agents.len().div_ceil(threads).max(1);
    let terms = &terms;
    let found: Vec<Vec<SearchHit>> = std::thread::scope(|scope| {
        let workers: Vec<_> = agents
            .chunks(per)
            .map(|group| {
                scope.spawn(move || {
                    let mut hits = Vec::new();
                    for agent in group {
                        match search_agent(agent, rooms, terms, limit) {
                            Ok(mut found) => hits.append(&mut found),
                            Err(e) => tracing::warn!("[Agents] search skipped {}: {e}", agent.id),
                        }
                    }
                    hits
                })
            })
            .collect();
        workers
            .into_iter()
            .map(|w| w.join().unwrap_or_default())
            .collect()
    });
    let mut hits: Vec<SearchHit> = found.into_iter().flatten().collect();
    // Newest first. Each agent's hits came newest first already, so a
    // stable sort keeps same-millisecond lines newest-in-log first.
    hits.sort_by(|a, b| b.ts.cmp(&a.ts));
    hits.truncate(limit);
    Ok(hits)
}

pub fn search(query: &str) -> Result<Vec<SearchHit>, CommandError> {
    let agents = store::list()?;
    let mut hits = search_in(&agents, query, MAX_HITS)?;
    let rooms = super::rooms::list().unwrap_or_default();
    hits.extend(search_rooms_in(&rooms, &agents, query, MAX_HITS)?);
    hits.sort_by(|a, b| b.ts.cmp(&a.ts));
    hits.truncate(MAX_HITS);
    Ok(hits)
}

/// Search the given rooms' threads, newest first. A room whose thread can't
/// be read is left out.
pub fn search_rooms_in(
    rooms: &[super::rooms::Room],
    agents: &[store::Agent],
    query: &str,
    limit: usize,
) -> Result<Vec<SearchHit>, CommandError> {
    let terms = terms(query);
    if terms.is_empty() {
        return Ok(Vec::new());
    }
    let mut hits = Vec::new();
    for room in rooms {
        match search_room(room, agents, &terms, limit) {
            Ok(mut found) => hits.append(&mut found),
            Err(e) => tracing::warn!("[Agents] search skipped room {}: {e}", room.id),
        }
    }
    hits.sort_by(|a, b| b.ts.cmp(&a.ts));
    hits.truncate(limit);
    Ok(hits)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::agents::store::{
        append_message, create, set_root_for_tests, tests_lock, AgentRef, NewAgent,
    };

    fn with_root<F: FnOnce()>(f: F) {
        let _serial = tests_lock();
        let dir = tempfile::tempdir().unwrap();
        set_root_for_tests(Some(dir.path().to_path_buf()));
        f();
        set_root_for_tests(None);
    }

    fn agent(name: &str) -> store::Agent {
        create(NewAgent {
            name: name.into(),
            role: String::new(),
            instructions: String::new(),
            shape: None,
            color: None,
            is_main: false,
        })
        .unwrap()
    }

    fn say(agent: &store::Agent, kind: MessageKind, ts: i64, text: &str) -> String {
        let id = store::new_id();
        append_message(&AgentMessage {
            id: id.clone(),
            agent_id: agent.id.clone(),
            ts,
            kind,
            text: text.into(),
            peer: None,
            approval: None,
            attachments: Vec::new(),
            check_in: None,
            stopped: false,
            mentions: Vec::new(),
            failure: None,
            changes: None,
            session: None,
            client_id: None,
            work: None,
            fresh: false,
            result: None,
            revises: None,
            reply_to: None,
            takeover: false,
            room: None,
            decide: Vec::new(),
            local_links: Vec::new(),
            blocks: None,
            remembered: None,
            via: None,
            fix: None,
            conversation: None,
        })
        .unwrap();
        id
    }

    #[test]
    fn every_word_must_match_in_any_case_and_order() {
        with_root(|| {
            let finance = agent("Finance");
            let hit = say(
                &finance,
                MessageKind::Agent,
                1,
                "Northwind owes $4,200 on the INVOICE.",
            );
            say(&finance, MessageKind::Agent, 2, "Globex paid the invoice.");
            let found = search_in(&store::list().unwrap(), "invoice northwind", 50).unwrap();
            assert_eq!(found.len(), 1);
            assert_eq!(found[0].message_id, hit);
            assert!(search_in(&store::list().unwrap(), "   ", 50)
                .unwrap()
                .is_empty());
        });
    }

    #[test]
    fn newest_first_across_agents_and_capped() {
        with_root(|| {
            let a = agent("Finance");
            let b = agent("Acme Site");
            say(&a, MessageKind::User, 10, "deploy please");
            let newest = say(&b, MessageKind::Agent, 30, "deploy is green");
            say(&a, MessageKind::Agent, 20, "deploy started");
            let all = store::list().unwrap();
            let found = search_in(&all, "deploy", 50).unwrap();
            assert_eq!(
                found.iter().map(|h| h.ts).collect::<Vec<_>>(),
                vec![30, 20, 10]
            );
            assert_eq!(found[0].message_id, newest);
            assert_eq!(found[0].agent_name, "Acme Site");
            assert_eq!(search_in(&all, "deploy", 2).unwrap().len(), 2);
        });
    }

    #[test]
    fn skips_approval_cards_and_errors_and_names_the_peer() {
        with_root(|| {
            let a = agent("Chief");
            say(&a, MessageKind::Error, 1, "deploy failed");
            say(&a, MessageKind::Approval, 2, "deploy");
            append_message(&AgentMessage {
                id: store::new_id(),
                agent_id: a.id.clone(),
                ts: 3,
                kind: MessageKind::SentToAgent,
                text: "Check the deploy".into(),
                peer: Some(AgentRef {
                    id: "x".into(),
                    name: "Acme Site".into(),
                }),
                approval: None,
                attachments: Vec::new(),
                check_in: None,
                stopped: false,
                mentions: Vec::new(),
                failure: None,
                changes: None,
                session: None,
                client_id: None,
                work: None,
                fresh: false,
                result: None,
                revises: None,
                reply_to: None,
                takeover: false,
                room: None,
                decide: Vec::new(),
                local_links: Vec::new(),
                blocks: None,
                remembered: None,
                via: None,
                fix: None,
                conversation: None,
            })
            .unwrap();
            let found = search_in(&store::list().unwrap(), "deploy", 50).unwrap();
            assert_eq!(found.len(), 1);
            assert_eq!(found[0].peer_name.as_deref(), Some("Acme Site"));
        });
    }

    #[test]
    fn the_raw_prefilter_never_hides_a_match() {
        with_root(|| {
            let a = agent("Finance");
            // Joined by dropped markdown, quoted, non-ASCII case, multi-line.
            say(&a, MessageKind::Agent, 1, "Pay **north**wind now");
            say(&a, MessageKind::Agent, 2, "He said \"MÜLLER\" owes us");
            say(&a, MessageKind::Agent, 3, "line one\nInvoice two");
            let all = store::list().unwrap();
            assert_eq!(search_in(&all, "northwind", 50).unwrap().len(), 1);
            assert_eq!(search_in(&all, "\"müller\"", 50).unwrap().len(), 1);
            assert_eq!(search_in(&all, "müller", 50).unwrap().len(), 1);
            assert_eq!(search_in(&all, "invoice", 50).unwrap().len(), 1);
            assert!(search_in(&all, "globex", 50).unwrap().is_empty());
        });
    }

    #[test]
    fn an_unreadable_log_leaves_out_one_agent_not_the_search() {
        with_root(|| {
            let a = agent("Finance");
            let b = agent("Broken");
            say(&a, MessageKind::Agent, 1, "deploy done");
            say(&b, MessageKind::Agent, 2, "deploy done");
            let log = store::agent_home(&b.id).unwrap().join("messages.jsonl");
            std::fs::remove_file(&log).unwrap();
            std::fs::create_dir(&log).unwrap(); // can't be read as a file
            let found = search_in(&store::list().unwrap(), "deploy", 50).unwrap();
            assert_eq!(found.len(), 1);
            assert_eq!(found[0].agent_id, a.id);
        });
    }

    #[test]
    fn each_agent_stops_at_the_cap_keeping_its_newest() {
        with_root(|| {
            let a = agent("Finance");
            for ts in 0..30 {
                say(&a, MessageKind::Agent, ts, "invoice");
            }
            let found = search_in(&store::list().unwrap(), "invoice", 5).unwrap();
            assert_eq!(
                found.iter().map(|h| h.ts).collect::<Vec<_>>(),
                vec![29, 28, 27, 26, 25]
            );
        });
    }

    #[test]
    fn read_back_windows_around_a_hit_and_between_days() {
        with_root(|| {
            let a = agent("Finance");
            let ids: Vec<String> = (0..10)
                .map(|ts| say(&a, MessageKind::Agent, ts * 1000, &format!("line {ts}")))
                .collect();
            let got = window(&a.id, &ids[5], 2, 3).unwrap().unwrap();
            assert_eq!(
                got.iter().map(|m| m.text.as_str()).collect::<Vec<_>>(),
                vec!["line 3", "line 4", "line 5", "line 6", "line 7", "line 8"]
            );
            assert!(window(&a.id, "nope", 2, 2).unwrap().is_none());
            let edge = window(&a.id, &ids[0], 5, 0).unwrap().unwrap();
            assert_eq!(edge.len(), 1);
            let span = between(&a.id, 2000, 5000, 60).unwrap();
            assert_eq!(
                span.iter().map(|m| m.ts).collect::<Vec<_>>(),
                vec![2000, 3000, 4000]
            );
            assert_eq!(between(&a.id, 0, 10_000, 2).unwrap().len(), 2);
        });
    }

    #[test]
    fn short_messages_are_the_whole_snippet_without_markdown() {
        let text = plain("## Done\n\nThe **pricing** table uses `grid`.\n");
        assert_eq!(
            text.iter().collect::<String>(),
            "Done The pricing table uses grid."
        );
    }

    #[test]
    fn long_messages_are_cut_around_the_first_match_on_word_boundaries() {
        let before = "alpha ".repeat(30);
        let after = " omega".repeat(30);
        let text: Vec<char> = format!("{before}needle{after}").chars().collect();
        let at = find(
            &lower_chars(&text.iter().collect::<String>()),
            &lower_chars("needle"),
        )
        .unwrap();
        let s = snippet(&text, at);
        assert!(s.starts_with('…') && s.ends_with('…'), "{s}");
        assert!(s.contains("needle"));
        // Cut between words, not through them.
        assert!(s.starts_with("…alpha"), "{s}");
        assert!(s.trim_end_matches('…').ends_with("omega"), "{s}");
        assert!(s.chars().count() <= SNIPPET_LEN + 2);
        // The match sits near the front, with some lead-in.
        let pos = s.find("needle").unwrap();
        assert!(pos > 10 && pos <= LEAD + 4, "{pos}");
    }

    #[test]
    fn a_match_at_the_very_start_has_no_leading_ellipsis() {
        let text: Vec<char> = format!("needle {}", "word ".repeat(60)).chars().collect();
        let s = snippet(&text, 0);
        assert!(s.starts_with("needle"));
        assert!(s.ends_with('…'));
    }

    #[test]
    fn matching_handles_non_ascii_case() {
        let message = AgentMessage {
            id: "m".into(),
            agent_id: "a".into(),
            ts: 0,
            kind: MessageKind::User,
            text: "Rechnung für MÜLLER".into(),
            peer: None,
            approval: None,
            attachments: Vec::new(),
            check_in: None,
            stopped: false,
            mentions: Vec::new(),
            failure: None,
            changes: None,
            session: None,
            client_id: None,
            work: None,
            fresh: false,
            result: None,
            revises: None,
            reply_to: None,
            takeover: false,
            room: None,
            decide: Vec::new(),
            local_links: Vec::new(),
            blocks: None,
            remembered: None,
            via: None,
            fix: None,
            conversation: None,
        };
        assert!(match_message(&message, &terms("müller")).is_some());
        assert!(match_message(&message, &terms("müller schmidt")).is_none());
    }
}

#[cfg(test)]
#[path = "review_search_tests.rs"]
mod review_search_tests;

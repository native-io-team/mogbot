//! Promises kept: a reply that says "I'll run it next" and then stops gets
//! run, by the app, as a follow-up.
//!
//! Observed (2026-11-07/08): agents ended replies with "I'll check Slack for
//! that thread next" or "I'll run the audit now" and the turn ended there.
//! Nothing woke them again until the user wrote, so a Slack check promised
//! one day hadn't started the next. The prompt already says to do the work
//! rather than announce it; this is the mechanism for when that slips.
//!
//! After a turn in the agent's own chat finishes ([`after_turn`]), its last
//! reply is read:
//!
//! - **An unkept promise** ([`promise`]): the reply ends with an explicit
//!   first-person commitment to act now or next ("I'll check…", "Let me
//!   run…", "Next I'll…"), and no tool call came after it. Not a question,
//!   not conditional on someone else ("once you send it", "when Finance
//!   replies"), not for a stated later time (that's `schedule_check_in`'s),
//!   not a report-back promise ("I'll let you know").
//! - **A "can't" the app knows is wrong** ([`cant_reach`] checked against
//!   `team_reach`): "I can't read Gmail" while this agent, or another on the
//!   team, has a way in.
//! - **A "can't" with nothing tried** ([`untried_cant`]): "I can't open a
//!   PR, I only have read access" from a turn that tried no other route and
//!   names no honest reason (not signed in, the floor). Its note names the
//!   routes (its tools, a command here, a fork, the user's Chrome, a
//!   teammate) and asks for the real reason if it's still blocked.
//!
//! Either becomes one **follow-up**: a one-time check-in a minute out,
//! marked `follow_up`, so it shows under "Scheduled next" in What's in
//! flight and fires through the scheduler like any other (retries, quiet
//! hours, the take-over rule). Its wake quotes the reply and says to do it
//! now, or answer `[nothing new]` when it's done or no longer wanted.
//!
//! **Bounded.** Only after a turn that answered the user or an agent's reply
//! in the agent's own chat: never a routine's, a check-in's or a follow-up's
//! own turn (no loops), never a room, never outside text, never a turn that
//! answered another agent's request (its answer goes back to them). Never
//! when the turn handed work to another agent or scheduled its own check-in
//! (it's waiting on those). At most one waiting per agent, and
//! [`MAX_PER_DAY`] a day. The user writing first folds it into their turn
//! instead ([`fold_into_user_turn`]). With "Save my limits" nothing runs on
//! its own: the agent's next turn is told instead, and a quiet line says so.

use crate::agents::store::OrLog;
use std::collections::HashMap;
use std::sync::{LazyLock, Mutex};
use tauri::{AppHandle, Emitter};

use super::agency::sentences;
use super::logins::Service;
use super::schedule::CheckIn;
use super::store::{self, AgentMessage, MessageKind};

/// How long after the turn the follow-up fires: the next tick or two.
pub const DELAY_MS: i64 = 60_000;
/// Follow-ups one agent can get in a day.
pub const MAX_PER_DAY: usize = 3;
const DAY_MS: i64 = 24 * 60 * 60 * 1000;

fn norm(s: &str) -> String {
    s.to_lowercase().replace(['’', '‘'], "'")
}

/// Commitments, as the sentence says them (lowercased, straight quotes).
const COMMITS: &[&str] = &[
    "i'll ",
    "i will ",
    "i'm going to ",
    "i am going to ",
    "let me ",
    "i'm about to ",
    "next up: ",
];

/// Words between the commitment and its verb ("I'll go ahead and run…").
const FILLER: &[&str] = &[
    "now",
    "next",
    "then",
    "also",
    "just",
    "go",
    "ahead",
    "and",
    "quickly",
    "first",
    "right",
    "immediately",
    "straight",
    "away",
    "actually",
    "properly",
    "kick",
    "off",
    "start",
];

/// Verbs of work the agent can do itself, now.
const ACTIONS: &[&str] = &[
    "check",
    "run",
    "rerun",
    "re-run",
    "look",
    "pull",
    "do",
    "draft",
    "fix",
    "review",
    "open",
    "read",
    "search",
    "build",
    "test",
    "try",
    "retry",
    "dig",
    "grab",
    "write",
    "update",
    "ask",
    "message",
    "scan",
    "sweep",
    "handle",
    "take",
    "finish",
    "continue",
    "investigate",
    "verify",
    "go",
    "compile",
    "prepare",
    "put",
    "find",
    "fetch",
    "restart",
    "sort",
    "clean",
    "triage",
    "summarize",
    "summarise",
    "confirm",
    "reach",
    "ping",
    "contact",
    "post",
    "send",
    "file",
    "create",
    "add",
    "make",
    "set",
    "get",
    "audit",
    "work",
    "start",
    "kick",
    "dive",
    "chase",
    "rebuild",
    "deploy",
    "push",
    "merge",
    "publish",
    "redo",
    "move",
];

/// In the sentence: it waits on someone or something else, a later time,
/// or it only promises to report.
const NOT_NOW: &[&str] = &[
    "?",
    "once you",
    "when you",
    "if you",
    "after you",
    "as soon as",
    "once they",
    "when they",
    "if they",
    "once it",
    "when it",
    "once that",
    "replies",
    "responds",
    "hear back",
    "gets back",
    "comes back",
    "when that",
    "once i hear",
    "when i hear",
    "until",
    "unless",
    "if needed",
    "if anything",
    "if that",
    "tomorrow",
    "tonight",
    "later",
    "this afternoon",
    "this evening",
    "next week",
    "in the morning",
    "monday",
    "tuesday",
    "wednesday",
    "thursday",
    "friday",
    "saturday",
    "sunday",
    "minutes",
    "hours",
    "every ",
    "let you know",
    "report back",
    "get back to you",
    "keep you posted",
    "keep you updated",
    "update you",
    "circle back",
    "follow up",
    "won't",
    "will not",
    "not ",
    "remember",
    "keep an eye",
    "wait",
    "stand by",
    "hold off",
    "leave it",
    "stop",
    // An offer waiting on the user's go-ahead. Observed (2026-11-08): "Say
    // the word and I'll run it next." became a follow-up, and the agent ran
    // a check nobody had said yes to.
    "say the word",
    "your word",
    "your go",
    "your ok",
    "you'd like",
    "you want",
    "want me to",
    "happy to",
    "say so",
    "say yes",
    "give me the",
    "if so",
];

/// The sentence of `text` that promises work it then didn't start, from the
/// reply's last two sentences (see the module docs). `None` when there's no
/// such promise. Pure.
pub fn promise(text: &str) -> Option<String> {
    let all = sentences(text);
    let tail = &all[all.len().saturating_sub(2)..];
    tail.iter()
        .rev()
        .find(|s| commits(&norm(s)))
        .map(|s| s.chars().take(200).collect())
}

fn commits(lower: &str) -> bool {
    // "at 9", "at 14:30", "at noon": a stated time is a check-in's job.
    let timed = lower.match_indices(" at ").any(|(i, _)| {
        lower[i + 4..].starts_with(|c: char| c.is_ascii_digit())
            || lower[i + 4..].starts_with("noon")
    });
    if timed || NOT_NOW.iter().any(|w| lower.contains(w)) {
        return false;
    }
    COMMITS.iter().any(|c| {
        let mut from = 0;
        while let Some(at) = lower[from..].find(c) {
            let start = from + at;
            from = start + c.len();
            // At a word's start: "i'll", not "nil'll".
            let ok_before = start == 0
                || lower[..start]
                    .chars()
                    .last()
                    .is_some_and(|ch| !ch.is_alphanumeric() && ch != '\'');
            if !ok_before {
                continue;
            }
            let words: Vec<&str> = lower[from..]
                .split(|ch: char| !(ch.is_alphanumeric() || ch == '-'))
                .filter(|w| !w.is_empty())
                .take(5)
                .collect();
            // "I'll go ahead and run…", "Let me now check…": the first word
            // that isn't filler is the verb, and it's work.
            let verb = words
                .iter()
                .find(|w| ACTIONS.contains(*w) || !FILLER.contains(*w));
            if verb.is_some_and(|v| ACTIONS.contains(v)) {
                return true;
            }
        }
        false
    })
}

/// "Can't" in the first person or the team's.
const CANT: &[&str] = &[
    "i can't",
    "i cannot",
    "i can not",
    "i'm unable",
    "i am unable",
    "i'm not able",
    "i am not able",
    "i don't have access",
    "i do not have access",
    "i have no access",
    "i have no way",
    "i don't have a way",
    "i don't have any way",
    "we can't",
    "we cannot",
    "we don't have access",
    "the team can't",
    "nobody on the team can",
    "no one on the team can",
    "none of us can",
    "i'm not connected",
    "i am not connected",
    "isn't connected",
    "is not connected",
    "not connected here",
];

/// What a "can't" is about: reading or getting at something, not sending.
const REACH_VERBS: &[&str] = &[
    "read",
    "access",
    "see",
    "check",
    "open",
    "reach",
    "search",
    "get into",
    "get to",
    "look",
    "pull",
    "view",
    "use",
    "connect",
    "into",
    "connected",
];

/// Reported speech: the sentence passes on another agent's finding.
/// Observed: an agent passed on the Chief's report that a third agent
/// couldn't read a chat app because the user's Chrome wasn't connected; it
/// was sent back to check, and told the user its own correct line was wrong.
const REPORTED: &[&str] = &[
    " reports that",
    " reported that",
    " told me",
    "according to ",
];

/// A "can't" about the browser itself ("Chrome isn't connected", "signed out
/// in the agents' browser"): the app knows only that a browser is switched
/// on for the agent, not that it's connected or signed in, so its browser
/// ways don't contradict it.
pub fn about_the_browser(sentence: &str) -> bool {
    let lower = norm(sentence);
    ["chrome", "browser", "extension"]
        .iter()
        .any(|w| lower.contains(w))
}

/// The sentences of `text` that say this agent (or the team) can't reach a
/// service the app knows by name, with that service. Pure.
pub fn cant_reach(text: &str) -> Vec<(String, &'static Service)> {
    sentences(text)
        .into_iter()
        .filter_map(|s| {
            let lower = norm(&s);
            let cant = CANT.iter().any(|c| lower.contains(c));
            let reach = REACH_VERBS.iter().any(|v| lower.contains(v));
            if !cant || !reach || lower.contains("without") || lower.contains('?') {
                return None;
            }
            // Passing on what someone else found isn't this agent's claim.
            if REPORTED.iter().any(|r| lower.contains(r)) {
                return None;
            }
            let service = super::logins::match_service(&s)?;
            Some((s.chars().take(200).collect(), service))
        })
        .collect()
}

/// "Can't" in the first person, waiting on what it's about.
const CANT_FIRST: &[&str] = &[
    "i can't",
    "i cannot",
    "i can not",
    "i'm unable",
    "i am unable",
    "i'm not able",
    "i am not able",
    "we can't",
    "we cannot",
];

/// A first-person "no access" that says what it's about by itself.
const NO_ACCESS: &[&str] = &[
    "i don't have access",
    "i do not have access",
    "i have no access",
    "i have no way",
    "i don't have a way",
    "i don't have any way",
    "i don't have permission",
    "i do not have permission",
    "i have no permission",
    "i'm not allowed",
    "i am not allowed",
    "i'm not connected",
    "i am not connected",
    "we don't have access",
];

/// What makes a "can't" about access, not about the work ("I can't find…").
const ACCESS: &[&str] = &[
    "access",
    "permission",
    "read-only",
    "read only",
    "allowed",
    "rights",
    // Not "tool" alone: "I can't tell from the tool output…" is about the work.
    "no tool",
    "a tool",
    "the tool for",
    "from here",
    "connected",
    "no way",
    "forbidden",
    "403",
    "scope",
];

/// The honest reasons, or the floor: a reply naming these anywhere stands
/// (with [`STANDS_WORDS`], matched as whole words, and a price).
/// Observed reasons from "Getting access": not signed in, or the sign-in
/// expired; and money, passwords and codes are never the agent's. A refusal
/// that follows a rule the user set, a card or their OK is never pushed
/// around it (the CTO's read of #117: those were the worst false hits).
const STANDS: &[&str] = &[
    "?",
    "without your",
    // Rules, cards and someone's OK.
    "approv",
    "your ok",
    "'s ok",
    "not mine",
    "production",
    // Signing in.
    "sign in",
    "sign-in",
    "sign-up",
    "signed in",
    "signed out",
    "log in",
    "login",
    "logged in",
    "logged out",
    "expired",
    "api key",
    "oauth",
    "verification",
    "connect ",
    "password",
    "passkey",
    "2fa",
    "captcha",
    "credential",
    // Money.
    "spend",
    "money",
    "purchas",
    "billing",
    "subscri",
];

/// Short words that stand only as whole words: as substrings they are in
/// "domain", "maintain", "email"-adjacent replies, "discard", every project
/// session, "settings" anywhere and any price talk (Builder's read of
/// f7a23e444).
const STANDS_WORDS: &[&str] = &[
    "main", "card", "cards", "rule", "rules", "setting", "settings", "for me", "session",
    "sessions", "token", "tokens", "buy", "cost", "costs", "charge", "charges", "pay", "paid",
    "payment", "payments",
];

/// `phrase` in `text` with no letter or digit right before or after it.
fn has_word(text: &str, phrase: &str) -> bool {
    text.match_indices(phrase).any(|(i, m)| {
        let before = text[..i].chars().next_back();
        let after = text[i + m.len()..].chars().next();
        !before.is_some_and(char::is_alphanumeric) && !after.is_some_and(char::is_alphanumeric)
    })
}

/// A price: "$" next to a digit ("$20", "20$"), not any "$".
fn has_price(text: &str) -> bool {
    let c: Vec<char> = text.chars().collect();
    c.iter().enumerate().any(|(i, &ch)| {
        ch == '$'
            && (c.get(i + 1).is_some_and(char::is_ascii_digit)
                || i.checked_sub(1)
                    .and_then(|j| c.get(j))
                    .is_some_and(char::is_ascii_digit))
    })
}

/// Whether the reply gives an honest reason or the floor anywhere.
fn stands(all: &str) -> bool {
    STANDS.iter().any(|w| all.contains(w))
        || STANDS_WORDS.iter().any(|w| has_word(all, w))
        || has_price(all)
}

/// A reply that says what it tried already gave the real reason.
const TRIED: &[&str] = &["tried", "attempt"];

/// The sentence of `text` that says this agent can't do something for want
/// of access ("I can't open a PR, I only have read access"), when the reply
/// says nothing it tried and names no honest reason (see [`STANDS`]). Pure.
/// Observed (#117, 2 Dec 2026): an agent said it couldn't open a PR on a
/// read-only repo, though forking was allowed and a PR from the fork was
/// possible.
pub fn untried_cant(text: &str) -> Option<String> {
    let all = norm(text);
    if TRIED.iter().any(|t| all.contains(t)) || stands(&all) {
        return None;
    }
    sentences(text)
        .into_iter()
        .find(|s| {
            let lower = norm(s);
            let cant = NO_ACCESS.iter().any(|c| lower.contains(c))
                || (CANT_FIRST.iter().any(|c| lower.contains(c))
                    && ACCESS.iter().any(|a| lower.contains(a)));
            cant && !REPORTED.iter().any(|r| lower.contains(r))
        })
        .map(|s| s.chars().take(200).collect())
}

/// The note for a "can't" with nothing tried: the routes it has.
pub fn untried_note(said: &str) -> String {
    format!(
        "Said “{said}” without trying another way. Try the routes you have: your tools, a command on this Mac (a read-only repo can be forked), the user's Chrome, a teammate who can reach it. Still blocked: say the real reason and what you tried. Never around a rule the user set, a card, or the floor."
    )
}

/* ------------------------------------------- asked before looking */

/// Asking the user for a decision, never a fact it could look up.
const DECIDING: &[&str] = &[
    "should i",
    "shall i",
    "do you want",
    "would you like",
    "want me to",
    "ok to",
    "okay to",
    "ok if",
    "okay if",
    "go ahead",
    "prefer",
    "rather",
    "approve",
    "happy with",
    "sound good",
    "sounds good",
    "look right",
    "which one do you",
    "which option",
    "which way",
];

/// Asking the user for something that may already be written down.
const LOOKUPS: &[&str] = &[
    "where is",
    "where's",
    "where are",
    "where can i find",
    "where do i find",
    "where would i find",
    "which account",
    "which email",
    "which inbox",
    "which address",
    "what is the",
    "what's the",
    "what was the",
    "what is your",
    "what's your",
    "who is",
    "who's the",
    "who was",
    "do you have",
    "do you know",
    "do you remember",
    "can you send",
    "could you send",
    "can you share",
    "could you share",
    "can you paste",
    "could you paste",
    "can you forward",
    "could you forward",
    "can you tell me",
    "could you tell me",
    "send me",
    "point me to",
    "remind me",
];

/// The question that ends `text`, when it asks the user for a fact (an
/// address, an account, a name, a thread) rather than a decision. Pure.
/// Observed (6 Dec 2026, the ski barons): an agent searched one Gmail,
/// asked the user where the thread was, and it was in their personal Gmail,
/// which their Chrome could open.
pub fn lookup_question(text: &str) -> Option<String> {
    sentences(text)
        .into_iter()
        .last()
        .filter(|s| s.trim_end().ends_with('?'))
        .filter(|s| {
            let lower = norm(s);
            !DECIDING.iter().any(|d| lower.contains(d))
                && LOOKUPS.iter().any(|l| has_word(&lower, l))
        })
        .map(|s| s.chars().take(200).collect())
}

/// Where the user's things may be, for [`unsearched`]: what the app knows
/// this agent can open, as plain words.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct Sources {
    /// Each way into mail (`team_reach::ways` for Gmail): "connected: Gmail
    /// (jo@work.example)", "the user's own Chrome, on mail.google.com".
    pub mail: Vec<String>,
    /// Each Chrome profile connected now, by its label ("Personal").
    pub chrome_profiles: Vec<String>,
}

/// The sources this turn didn't search, given its steps (kind, label), in
/// the order a person would look. Chat and files are always there. Pure.
pub fn unsearched(sources: &Sources, steps: &[(super::work::StepKind, String)]) -> Vec<String> {
    use super::work::{StepKind, YOUR_CHROME};
    let label = |p: &dyn Fn(&StepKind, &str) -> bool| steps.iter().any(|(k, l)| p(k, &norm(l)));
    let chrome_used = label(&|_, l| l.starts_with(&format!("used {}", norm(YOUR_CHROME))));
    let chat = label(&|_, l| l == "looked back through the chat" || l == "checked the team");
    let files = label(&|k, l| {
        matches!(k, StepKind::Read | StepKind::Search)
            && l != "looked back through the chat"
            && l != "checked the team"
    });
    let mut out = Vec::new();
    for way in &sources.mail {
        let w = norm(way);
        let tried = if super::team_reach::is_browser_way(way) {
            label(&|_, l| {
                l.starts_with(&format!("used {}", norm(YOUR_CHROME))) && l.contains("mail.")
            })
        } else {
            // "connected: Gmail (jo@work.example)": that account by name;
            // without one, any mail step.
            match w.split_once('(').and_then(|(_, a)| a.split_once(')')) {
                Some((account, _)) => label(&|_, l| l.contains(account)),
                None => label(&|_, l| l.contains("mail")),
            }
        };
        if !tried {
            out.push(format!("mail: {way}"));
        }
    }
    match (chrome_used, sources.chrome_profiles.len()) {
        (_, 0) => {}
        (false, _) => out.push(format!(
            "the user's Chrome (profiles: {})",
            sources.chrome_profiles.join(", ")
        )),
        (true, 1) => {}
        (true, _) => out.push(format!(
            "each of the user's Chrome profiles, not just one ({})",
            sources.chrome_profiles.join(", ")
        )),
    }
    if !chat {
        out.push("your chat and the team's (search them)".to_string());
    }
    if !files {
        out.push(concat!("files on this ", crate::computer::noun!()).to_string());
    }
    out
}

/// The note for a question it could have looked up: where to look first.
pub fn lookup_note(said: &str, unsearched: &[String]) -> String {
    format!(
        "Asked “{said}” before looking everywhere. Not searched yet: {}. Search them first; ask only if none has it, and then say where you looked.",
        unsearched.join("; ")
    )
}

/* --------------------------------------------------------- the decision */

/// What a finished turn left, as far as the decision needs.
#[derive(Debug, Default, Clone)]
pub struct Turn<'a> {
    /// Its last line in the chat, when that is a reply.
    pub last_reply: Option<&'a str>,
    /// A tool call came after that reply was written.
    pub acted_after: bool,
    /// It handed work to another agent (`message_agent`) or scheduled its
    /// own check-in: it's waiting on those.
    pub waiting: bool,
    /// A card it raised is still waiting on the user.
    pub card_open: bool,
    /// Where it could have looked and didn't ([`unsearched`]).
    pub unsearched: Vec<String>,
}

/// What the app does about a turn.
#[derive(Debug, Clone, PartialEq)]
pub enum Decision {
    Nothing,
    /// One follow-up, with the note it carries (what What's in flight shows).
    FollowUp(String),
}

/// A "can't" and who can, for [`decide`]: (the sentence, the service, the
/// ways the app knows: "Inbox: the Gmail connector…").
pub type Contradicted = (String, &'static Service, Vec<String>);

/// The note for a promise: what What's in flight shows under the agent.
pub fn promise_note(said: &str) -> String {
    format!("Said it would: “{said}”")
}

/// The note for a "can't" the app knows is wrong.
pub fn cant_note(said: &str, ways: &[String]) -> String {
    format!(
        "Said “{said}”, but the app knows a way in: {}",
        ways.join("; ")
    )
}

/// Pure: what to do about `turn`, given what the app knows contradicts.
pub fn decide(turn: &Turn, contradicted: &[Contradicted]) -> Decision {
    let Some(reply) = turn.last_reply else {
        return Decision::Nothing;
    };
    if let Some((said, _, ways)) = contradicted.first() {
        return Decision::FollowUp(cant_note(said, ways));
    }
    if turn.acted_after || turn.waiting || turn.card_open {
        return Decision::Nothing;
    }
    if let Some(said) = untried_cant(reply) {
        return Decision::FollowUp(untried_note(&said));
    }
    if !turn.unsearched.is_empty() {
        if let Some(asked) = lookup_question(reply) {
            return Decision::FollowUp(lookup_note(&asked, &turn.unsearched));
        }
    }
    promise(reply).map_or(Decision::Nothing, |s| Decision::FollowUp(promise_note(&s)))
}

/// Whether another follow-up may be recorded for an agent with these
/// check-ins, given its follow-ups' times so far. Pure.
pub fn room_for_one(check_ins: &[CheckIn], recent: &[i64], now: i64) -> bool {
    !check_ins.iter().any(|c| c.follow_up)
        && recent.iter().filter(|t| now - **t < DAY_MS).count() < MAX_PER_DAY
}

/* ------------------------------------------------------------ the app */

/// Follow-ups recorded per agent this run, for [`MAX_PER_DAY`].
static RECENT: LazyLock<Mutex<HashMap<String, Vec<i64>>>> = LazyLock::new(Default::default);

/// The quiet line when "Save my limits" keeps it from running on its own.
pub fn saved_line(note: &str) -> String {
    format!("{note} · not started, to save your limits; it's picked up when you next write")
}

/// The hidden note a later turn gets for a follow-up it didn't run.
pub fn nudge(note: &str) -> String {
    format!("[A note from the app, not the user: {note}. If that's still wanted, do it as part of this turn. Don't mention this note.]\n\n")
}

/// After a finished turn in the agent's own chat. `eligible`: the turn
/// answered the user or an agent's reply (not a routine, check-in,
/// follow-up, request, room or outside text). Returns the hidden note the
/// next turn should get instead, when it can't run on its own.
pub fn after_turn(app: &AppHandle, agent_id: &str, since: i64, eligible: bool) -> Option<String> {
    if !eligible {
        return None;
    }
    let agent = store::get(agent_id).ok()?;
    let log: Vec<AgentMessage> = store::messages(agent_id, 40)
        .unwrap_or_default()
        .into_iter()
        .filter(|m| m.ts >= since && m.room.is_none())
        .collect();
    let last = log.last().filter(|m| m.kind == MessageKind::Agent)?;
    let acted_after = super::work::load(agent_id, &last.id).is_some_and(|w| {
        w.steps.iter().any(|s| {
            s.at > last.ts
                && !matches!(
                    s.kind,
                    super::work::StepKind::Note | super::work::StepKind::Project
                )
        })
    });
    let waiting = log.iter().any(|m| m.kind == MessageKind::SentToAgent)
        || agent
            .check_ins
            .iter()
            .any(|c| c.created_at >= since && !c.follow_up);
    let card_open = agent.pending_approvals > 0;
    let contradicted: Vec<Contradicted> = cant_reach(&last.text)
        .into_iter()
        .filter_map(|(said, service)| {
            let browser = about_the_browser(&said);
            let rows = super::team_reach::team(&agent, service);
            let ways: Vec<String> = rows
                .iter()
                .map(|(name, w)| {
                    let w: Vec<String> = w
                        .iter()
                        .filter(|w| !(browser && super::team_reach::is_browser_way(w)))
                        .cloned()
                        .collect();
                    (name, w)
                })
                .filter(|(_, w)| !w.is_empty())
                .map(|(name, w)| {
                    if *name == agent.name {
                        format!("you: {}", w.join(", "))
                    } else {
                        format!("{name}: {}", w.join(", "))
                    }
                })
                .collect();
            (!ways.is_empty()).then_some((said, service, ways))
        })
        .collect();
    // Asked the user for a fact: where it could have looked and didn't.
    let unsearched = if lookup_question(&last.text).is_some() {
        let steps: Vec<(super::work::StepKind, String)> = super::work::load(agent_id, &last.id)
            .map(|w| w.steps.into_iter().map(|s| (s.kind, s.label)).collect())
            .unwrap_or_default();
        unsearched(&sources_for(&agent), &steps)
    } else {
        Vec::new()
    };
    let turn = Turn {
        last_reply: Some(&last.text),
        acted_after,
        waiting,
        card_open,
        unsearched,
    };
    let Decision::FollowUp(note) = decide(&turn, &contradicted) else {
        return None;
    };
    let now = store::now_ms();
    let recent = RECENT
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .get(agent_id)
        .cloned()
        .unwrap_or_default();
    if !room_for_one(&agent.check_ins, &recent, now) {
        return None;
    }
    if super::usage_plan::mode().0 == super::usage_plan::Mode::Save {
        let line = super::runner::new_message(agent_id, MessageKind::Note, saved_line(&note));
        let _ = super::runner::record(app, line);
        return Some(nudge(&note));
    }
    record(agent_id, &note, now).ok()?;
    RECENT
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .entry(agent_id.to_string())
        .or_default()
        .push(now);
    tracing::info!(agent = %agent_id, "[Agents] follow-up recorded");
    let _ = app.emit(super::runner::EVENT_REGISTRY, ());
    None
}

/// What `agent` could search for the user's things, now: its ways into
/// mail, and the Chrome profiles connected when it may use the user's Chrome.
pub fn sources_for(agent: &store::Agent) -> Sources {
    let mail = super::team_reach::service_named("gmail")
        .map(|s| super::team_reach::ways(&super::team_reach::facts(agent, s), s))
        .unwrap_or_default();
    let chrome_profiles = if super::browser::for_turn(agent, false) {
        let mut labels: Vec<String> = crate::user_chrome::registry()
            .conns()
            .iter()
            .map(|c| c.profile_label.trim().to_string())
            .filter(|l| !l.is_empty())
            .collect();
        labels.dedup();
        labels
    } else {
        Vec::new()
    };
    Sources {
        mail,
        chrome_profiles,
    }
}

/// Add the follow-up check-in.
fn record(agent_id: &str, note: &str, now: i64) -> Result<(), crate::errors::CommandError> {
    let check_in = CheckIn {
        id: store::new_id()[..8].to_string(),
        note: note.to_string(),
        repeat: None,
        next_at: now + DELAY_MS,
        created_at: now,
        paused: false,
        paused_on_import: false,
        runs: Vec::new(),
        retry: None,
        watch: None,
        usage: Default::default(),
        follow_up: true,
        then: Vec::new(),
        waiting: None,
        model: None,
        extra: Default::default(),
    };
    store::update(agent_id, |a| {
        if !a.check_ins.iter().any(|c| c.follow_up) {
            a.check_ins.push(check_in);
        }
    })
    .map(|_| ())
}

/// The user wrote before a follow-up fired: it goes into their turn as a
/// hidden note instead of running on its own afterwards. Returns the note.
pub fn fold_into_user_turn(agent_id: &str) -> Option<String> {
    let mut notes = Vec::new();
    store::update(agent_id, |a| {
        a.check_ins.retain(|c| {
            if c.follow_up && c.runs.is_empty() && c.retry.is_none() {
                notes.push(c.note.clone());
                false
            } else {
                true
            }
        });
    })
    .or_log("the follow-ups taken off an agent");
    (!notes.is_empty()).then(|| notes.iter().map(|n| nudge(n)).collect())
}

#[cfg(test)]
#[path = "follow_up_tests.rs"]
mod tests;

//! Cards expire. An Allow / Deny card, a sign-in or a secure input never sits
//! in a chat asking forever:
//!
//! - **An Allow / Deny card** (a tool call, a push, the app's own "OK?")
//!   never stops the work: the call waits a short grace
//!   (`mcp::PARK_GRACE_SECS`) for a user at the desk, then is answered with
//!   [`STILL_WAITING`] ("parked, not refused") and the turn carries on. The
//!   card stays up, through the turn ending and an app restart, for
//!   [`CARD_STAYS_SECS`]. A late Allow grants exactly that call once and
//!   starts a turn in the same conversation to run it; a late Deny starts
//!   one to adjust (`mcp::answer_late`). Unanswered past it, it expires with
//!   a line the agent's next turn is told ([`expired_line`]).
//! - **Sign-ins and secure input** don't block a turn, so they close after
//!   [`CARD_EXPIRY_SECS`] as "Maybe later", and are never raised again on
//!   their own.
//!
//! - **A plan** ("Do these under your name?") stays until answered
//!   ([`stays_open`]) or [`CARD_STAYS_SECS`] old; a late Allow wakes the
//!   agent to do it.
//! - **A card asked again** (the same ask, by [`key_for`], from the same
//!   agent, still open) replaces the older one: only the newest counts.
//!
//! An expired ask isn't raised again in the same task (until the user next
//! writes to that agent): keyed by what it asks for ([`key_for`]).
//! Expired cards are `expired`, so no badge, bar or sidebar counts them.

use std::collections::{HashMap, HashSet};
use std::sync::{LazyLock, Mutex};

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter};

use super::store::{self, AgentMessage, Approval};

/// How long a card may wait for an answer. A card blocking a turn is also
/// bounded by the engine (Claude Code gives up on a tool call at 300s, so
/// its wait is `mcp::APPROVAL_WAIT_SECS`); anything still open past this is
/// closed by the sweep.
pub const CARD_EXPIRY_SECS: u64 = 600;

/// How long an Allow / Deny card nobody answered stays up: a night and the
/// day after. Past it the agent is told it expired (it asks again if it
/// still matters), rather than an Allow days later starting work nobody
/// remembers.
pub const CARD_STAYS_SECS: u64 = 24 * 3600;

/// The line a card that expired unanswered leaves, in the chat and for the
/// agent's next turn.
pub fn expired_line(what: &str) -> String {
    format!("Expired unanswered: {what}. Ask again if you still want it.")
}

/// How many expired asks the agent's next turn is told by name.
pub const TOLD_AT_MOST: usize = 5;

/// What one sweep's expired cards leave: ONE line per conversation (several
/// cards are "N requests expired unanswered" with the list under it, which
/// the chat folds: `expiredItems` in companion-protocol), and ONE note for
/// the agent's next turn, naming at most [`TOLD_AT_MOST`].
pub fn expired_notes(
    cards: &[(Option<String>, String)],
) -> (Vec<(Option<String>, String)>, String) {
    let mut by_chat: Vec<(Option<String>, Vec<&str>)> = Vec::new();
    for (chat, what) in cards {
        match by_chat.iter_mut().find(|(c, _)| c == chat) {
            Some((_, list)) => list.push(what),
            None => by_chat.push((chat.clone(), vec![what])),
        }
    }
    let lines = by_chat
        .into_iter()
        .map(|(chat, list)| match list.as_slice() {
            [one] => (chat, expired_line(one)),
            _ => {
                let rows: Vec<String> = list.iter().map(|w| format!("- {w}")).collect();
                let head = format!(
                    "{} requests expired unanswered. Ask again if you still want any.",
                    list.len()
                );
                (chat, format!("{head}\n{}", rows.join("\n")))
            }
        })
        .collect();
    let told = match cards {
        [(_, one)] => expired_line(one),
        _ => {
            let named: Vec<&str> = cards
                .iter()
                .take(TOLD_AT_MOST)
                .map(|(_, w)| w.as_str())
                .collect();
            let more = cards.len().saturating_sub(TOLD_AT_MOST);
            let more = if more > 0 {
                format!(" and {more} more")
            } else {
                String::new()
            };
            format!(
                "{} requests expired unanswered: {}{more}. Ask again if you still want any.",
                cards.len(),
                named.join(" · ")
            )
        }
    };
    (lines, told)
}

/// How often the sweep looks.
pub const SWEEP_EVERY_SECS: u64 = 60;

/// Why a card closed without an answer. Its status is `expired`.
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum Expiry {
    /// Its turn ended, or the app restarted: nothing waits on it any more.
    MovedOn,
    /// The wait ran out while the turn was still blocked on it.
    NoAnswer,
    /// A sign-in or secure input nobody answered.
    MaybeLater,
}

/// What the agent is told when its card expired, or when it asks again for
/// something that already expired in this task.
pub const TOLD: &str = "No answer — ask again later if it still matters. The request expired and nothing was done. Don't retry it, don't work around it, and don't ask for it again in this task. Carry on without it; if you can't, say what's left in one line and stop.";

/// What the agent is told when the wait on its card ran out: the card is
/// still up, and an Allow later wakes it to run exactly that.
pub const STILL_WAITING: &str = "Parked, not refused: this is waiting for the user's OK on its card. Carry on with everything else that doesn't need it. Don't retry it and don't work around it by another route (another tool, the API, a script or the browser). When they answer you're told in this conversation and can do it then, exactly this, without another card. End your reply with what's done, what's waiting on the user (list this under \"Waiting on you\") and what's left.";

/// What an agent is told when it asks again for a sign-in or secure input
/// that became "Maybe later" in this task.
pub fn told_maybe_later(what: &str) -> String {
    format!("You already asked for {what} and the user didn't answer, so it's \"Maybe later\". Don't ask again in this task. Carry on without it; if you can't, say what's left in one line and stop.")
}

/* ------------------------------------------------------------- the dedupe */

static EXPIRED: LazyLock<Mutex<HashMap<String, HashSet<String>>>> =
    LazyLock::new(|| Mutex::new(HashMap::new()));

/// What a card asks for, kind and target: the same ask gets the same key
/// however its wording around it varies.
pub fn key_for(a: &Approval) -> String {
    if let Some(s) = &a.secret {
        return secret_key(&s.name);
    }
    if let Some(l) = &a.login {
        return login_key(&l.service, &l.title);
    }
    if let Some(p) = &a.prompt {
        return format!("prompt:{}:{}", p.session_id, p.question);
    }
    match (&a.tool, &a.input) {
        (Some(tool), Some(input)) => tool_key(tool, input),
        // A card of words (`ask_user_prose`) has its words as its summary,
        // as `mcp::ask_inner` keys it.
        _ if a.detail.is_empty() => ask_key(&a.title, a.summary.as_deref().unwrap_or_default()),
        _ => ask_key(&a.title, &a.detail),
    }
}

/// Keyed on the exact inputs (without a Bash call's reworded `description`),
/// never the display text, which can omit arguments or cut a long message
/// short: two calls that differ anywhere are two asks.
pub fn tool_key(tool: &str, input: &serde_json::Value) -> String {
    format!("tool:{tool}:{}", super::mcp::what_runs(tool, input))
}

pub fn ask_key(title: &str, detail: &str) -> String {
    format!("ask:{title}\n{detail}")
}

pub fn secret_key(name: &str) -> String {
    format!("secret:{name}")
}

pub fn login_key(service: &str, title: &str) -> String {
    format!("login:{service}:{title}")
}

/// Remember that this ask expired unanswered in the agent's current task.
pub fn remember(agent_id: &str, key: String) {
    EXPIRED
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .entry(agent_id.to_string())
        .or_default()
        .insert(key);
}

/// Whether this ask already expired unanswered in the agent's current task.
pub fn already_expired(agent_id: &str, key: &str) -> bool {
    EXPIRED
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .get(agent_id)
        .is_some_and(|keys| keys.contains(key))
}

/// The user wrote to the agent: a new task, so it may ask again.
pub fn new_task(agent_id: &str) {
    EXPIRED
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .remove(agent_id);
}

/* -------------------------------------------------------------- the rules */

/// "Do these under your name?" (`ask_plan`) stays until it's answered (or
/// is [`CARD_STAYS_SECS`] old), after its wait runs out, its turn ends or the
/// app restarts: it is the user's own
/// ask more often than not (a pull request), typed from the phone just
/// before it went back in a pocket. Allow then grants the plan where it's
/// answered and wakes the agent to do it (`mcp::answer_late`).
pub fn stays_open(a: &Approval) -> bool {
    a.plan.is_some()
}

/// When the sweep looks.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Moment {
    /// The app just started: nothing that asked is still running.
    Launch,
    /// The agent's turn just ended.
    TurnEnded,
    /// The periodic look.
    Tick,
    /// The user pressed Stop: what the stopped turn asked for is withdrawn,
    /// so a late Allow can't start it again.
    Stopped,
}

/// What happens to one pending card. `age_ms` is how long it has been up,
/// `_waited_on` whether a tool call is still blocked on it (no card's fate
/// turns on it any more: one nobody waits on stays up for a late answer).
pub fn verdict(a: &Approval, age_ms: i64, _waited_on: bool, moment: Moment) -> Option<Expiry> {
    let overdue = age_ms >= (CARD_EXPIRY_SECS as i64) * 1000;
    // An import's own cards carry everything they show, and only exist
    // because the user started the import: they stay until answered.
    if a.connector.is_some() {
        return None;
    }
    // "Change these settings?" waits for the user: nothing blocks on it
    // (`propose_settings_change` returns at once), and Allow checks the
    // settings didn't change since (`policy_card::apply_proposal`).
    if a.settings.is_some() {
        return None;
    }
    // An outside assistant's handover carries everything it shows and
    // nothing waits on it (`agents/handoff.rs`): it stays until answered.
    if a.handoff.is_some() {
        return None;
    }
    // A routine's "OK to go on?" waits for the user however long they take:
    // nothing blocks on it, and its routine's next run closes it
    // (`agents/routine_steps.rs`).
    if a.gate.is_some() {
        return None;
    }
    // "Carry on with Codex until then?" is about the next turns, not a live
    // one: it stays until answered, or until the engine has room again
    // (`agents/crossover.rs`).
    if a.crossover.is_some() {
        return None;
    }
    // "Run turns on “Personal” first?": nothing waits on it, and the user
    // asked for the switch, so it stays until answered (`usage_tools`).
    if a.account_switch.is_some() {
        return None;
    }
    // "Reply in Slack?": nothing waits on it; it stays until answered.
    if a.slack_reply.is_some() {
        return None;
    }
    // "Save … as a skill?": nothing waits on it; it stays until answered.
    if a.skill.is_some() {
        return None;
    }
    let stale = age_ms >= (CARD_STAYS_SECS as i64) * 1000;
    // A plan nobody answered in [`CARD_STAYS_SECS`] is history like any
    // other card: an Allow days later would push a branch or deploy what
    // the work has long moved past. Observed: 28 plans 3–9 days old still
    // counted as "Needs your OK" on the Chief's row (17 Dec 2026).
    if stays_open(a) {
        return stale.then_some(Expiry::MovedOn);
    }
    if let Some(s) = &a.secret {
        // An import's old-style secure input (before sign-in cards, which
        // replaced it): nothing raises these any more and nothing waits on
        // them, so they close at once instead of counting as "needs your OK".
        if s.quiet {
            return Some(Expiry::MaybeLater);
        }
        // Nobody waits on a secure input: saving it later still works, until it's overdue.
        return overdue.then_some(Expiry::MaybeLater);
    }
    // A retired Step in card: nothing raises one and nothing can answer it,
    // so it closes at once instead of counting as "needs your OK".
    if a.step_in.is_some() {
        return Some(Expiry::MaybeLater);
    }
    if a.login.is_some() || a.front.is_some() {
        return (overdue || moment == Moment::Launch).then_some(Expiry::MaybeLater);
    }
    if a.prompt.is_some() {
        // A project session's question: the session may still be asking,
        // and can always be answered in its own tab.
        return match moment {
            Moment::Launch => Some(Expiry::MovedOn),
            _ => overdue.then_some(Expiry::NoAnswer),
        };
    }
    // A card a tool call (or the app's own confirmation) blocks on: it waits
    // for the user however long they take, through its turn ending and a
    // restart. Observed: about fifteen a week expired at four minutes, or
    // when the turn they stopped ended, before the user got to them; a late
    // Allow now runs exactly that call (`mcp::answer_late`). Stop withdraws
    // it: the user ended that work, and an Allow must not restart it. Days
    // later it's history ([`CARD_STAYS_SECS`]).
    (moment == Moment::Stopped || stale).then_some(Expiry::MovedOn)
}

/// Whether a card that aged out is one the agent asked for and waits on
/// (a call, a push, an "OK?", a plan), so its next turn is told.
pub fn stale_tells(a: &Approval) -> bool {
    a.secret.is_none()
        && a.login.is_none()
        && a.prompt.is_none()
        && a.connector.is_none()
        && a.front.is_none()
        && a.step_in.is_none()
}

/// Close what [`verdict`] says to in one agent's chat; returns every copy
/// changed (a session's question is closed in each chat holding it).
pub fn sweep_store(
    agent_id: &str,
    moment: Moment,
    now: i64,
    waited_on: &dyn Fn(&str) -> bool,
) -> Vec<AgentMessage> {
    let Ok(open) = store::pending_card_messages(agent_id) else {
        return Vec::new();
    };
    let mut changed = Vec::new();
    let superseded = superseded(&open, waited_on);
    for m in open {
        let Some(a) = m.approval.as_ref() else {
            continue;
        };
        let expiry = if superseded.contains(&a.request_id) {
            Some(Expiry::MovedOn)
        } else {
            verdict(a, now - m.ts, waited_on(&a.request_id), moment)
        };
        let Some(expiry) = expiry else {
            continue;
        };
        remember(agent_id, key_for(a));
        let chats = match &a.prompt {
            Some(p) if !p.chats.is_empty() => p.chats.clone(),
            _ => vec![agent_id.to_string()],
        };
        for chat in chats {
            if let Ok(Some(updated)) = store::expire_card(&chat, &a.request_id, expiry) {
                changed.push(updated);
            }
        }
    }
    changed
}

/// Open cards asked again since: the same ask ([`key_for`]) has a newer
/// open card in the same chat, so only that one counts and can be answered.
/// A card a tool call is still blocked on is never one of them, nor an
/// import's or a sign-in's (they carry their own state).
pub fn superseded(open: &[AgentMessage], waited_on: &dyn Fn(&str) -> bool) -> HashSet<String> {
    let mut newest: HashMap<String, (i64, &str)> = HashMap::new();
    for m in open {
        let Some(a) = m.approval.as_ref() else {
            continue;
        };
        if a.connector.is_some() || a.login.is_some() || a.secret.is_some() {
            continue;
        }
        let key = format!("{}\u{0}{}", super::conversations::of(m), key_for(a));
        let entry = newest.entry(key).or_insert((m.ts, &a.request_id));
        if m.ts >= entry.0 {
            *entry = (m.ts, &a.request_id);
        }
    }
    let keep: HashSet<&str> = newest.values().map(|(_, id)| *id).collect();
    open.iter()
        .filter_map(|m| m.approval.as_ref())
        .filter(|a| a.connector.is_none() && a.login.is_none() && a.secret.is_none())
        .filter(|a| !keep.contains(a.request_id.as_str()) && !waited_on(&a.request_id))
        .map(|a| a.request_id.clone())
        .collect()
}

/// [`sweep_store`], told to the app: the cards redraw and the badges recount.
pub fn sweep_agent(app: &AppHandle, agent_id: &str, moment: Moment) {
    let changed = sweep_store(agent_id, moment, store::now_ms(), &|id| {
        super::mcp::is_waited_on(id)
    });
    if moment == Moment::Launch {
        // A count left by an older build is recounted from the log.
        store::refresh_pending(agent_id);
    }
    if changed.is_empty() {
        return;
    }
    if matches!(moment, Moment::TurnEnded | Moment::Stopped) {
        // A tool call still parked on one of them is let go: its card is closed.
        for m in &changed {
            if let Some(a) = &m.approval {
                super::mcp::drop_waiter(&a.request_id);
            }
        }
    }
    for m in &changed {
        store::refresh_pending(&m.agent_id);
        let _ = app.emit(super::runner::EVENT_MESSAGE, m);
    }
    // Cards nobody answered in [`CARD_STAYS_SECS`]: one line per
    // conversation, and the agent hears so once.
    if matches!(moment, Moment::Tick | Moment::Launch) {
        let now = store::now_ms();
        let stale: Vec<(Option<String>, &Approval)> = changed
            .iter()
            .filter(|m| m.agent_id == agent_id && now - m.ts >= (CARD_STAYS_SECS as i64) * 1000)
            .filter_map(|m| m.approval.as_ref().map(|a| (m.conversation.clone(), a)))
            .filter(|(_, a)| stale_tells(a))
            .collect();
        if !stale.is_empty() {
            super::runner::tell_expired(app, agent_id, &stale);
        }
    }
    let _ = app.emit(super::runner::EVENT_REGISTRY, ());
    super::notify::refresh_badge(app);
}

/// Every agent's chat.
pub fn sweep_all(app: &AppHandle, moment: Moment) {
    let Ok(agents) = store::list() else { return };
    for agent in agents {
        sweep_agent(app, &agent.id, moment);
    }
    if moment == Moment::Launch {
        let _ = app.emit(super::runner::EVENT_REGISTRY, ());
        super::notify::refresh_badge(app);
    }
}

/// Look again every [`SWEEP_EVERY_SECS`], for as long as the app runs.
pub fn start(app: AppHandle) {
    tauri::async_runtime::spawn(async move {
        loop {
            // On the minute, with the other minute loops (one wake-up).
            crate::power::sleep_aligned(std::time::Duration::from_secs(SWEEP_EVERY_SECS)).await;
            let app = app.clone();
            let _ =
                tauri::async_runtime::spawn_blocking(move || sweep_all(&app, Moment::Tick)).await;
        }
    });
}

#[cfg(test)]
#[path = "expiry_tests.rs"]
mod tests;

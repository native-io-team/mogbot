//! A card never stops the work, and is never forgotten.
//!
//! A call that needs the user's OK waits a short grace (`mcp::PARK_GRACE_SECS`)
//! and is then parked: the engine is told so and carries on. The card stays
//! up (its record in the chat log is the parked state: the call, its plain
//! words, when, which conversation). What follows lives here:
//!
//! - The turn that parked something ends on it: a "Waiting on you" line under
//!   its reply, with Review ([`end_turn`]).
//! - A teammate working on a handed-off job never leaves the user a card to
//!   hunt for in its own chat: what it parked goes back up the hand-off with
//!   its answer, and the chat where the user asked ends on ONE go-live card
//!   listing every outward step left for that job, each named with the agent
//!   that prepared it. Allow there grants each step exactly as it was asked
//!   and hands it back to that agent, whose answer comes back to report
//!   ([`go_live`]).
//! - That go-live card is the only card such a step gets. A teammate's ask
//!   on a handed-off job is set aside the moment it is made
//!   ([`straight_to_go_live`], [`set_aside_now`]): no grace, no card waiting
//!   in its own chat, no "is waiting on your OK in its chat" line and no
//!   notification for it. The user is asked once, where they asked for the
//!   job (the owner, 18 Dec 2026: 13 of a day's 26 cards were the same ask
//!   shown a second time).
//! - A late Allow or No on a card starts a turn in the conversation it was
//!   raised in ([`enqueue_app_in`], `mcp::answer_late`); a card nobody
//!   answered in a day expires with a line the agent's next turn is told
//!   ([`tell_expired`]).

use super::*;

use serde_json::Value;

use super::super::plan_grant::{self, Kind, Plan, PlanAction};

/// Cards a turn's calls parked on, by agent: taken when the turn ends.
static PARKED: LazyLock<Mutex<HashMap<String, Vec<String>>>> =
    LazyLock::new(|| Mutex::new(HashMap::new()));

/// Steps teammates parked on a job this agent handed them, waiting for this
/// agent's turn to end (or go further up).
static FORWARDED: LazyLock<Mutex<HashMap<String, Vec<Parked>>>> =
    LazyLock::new(|| Mutex::new(HashMap::new()));

/// Steps a teammate asked for on a handed-off job, set aside the moment
/// they were asked ([`set_aside_now`]): taken with the rest when its turn
/// ends. In memory, like the turn itself: its card in the chat is already
/// closed, so a quit mid-turn leaves nothing asking (the agent was told
/// "parked", and asks again when it next needs it).
static SET_ASIDE: LazyLock<Mutex<HashMap<String, Vec<Parked>>>> =
    LazyLock::new(|| Mutex::new(HashMap::new()));

/// What a teammate's answer says about its parked steps, for its asker.
static TOLD_UP: LazyLock<Mutex<HashMap<String, String>>> =
    LazyLock::new(|| Mutex::new(HashMap::new()));

/// The file beside the chat holding each go-live card's steps.
pub const FILE: &str = "parked.jsonl";

/// One parked step: whose, which card, what it asks in plain words, and
/// exactly what its Allow grants.
#[derive(Debug, Clone, PartialEq, Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Parked {
    pub agent: AgentRef,
    pub request_id: String,
    pub words: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tool: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub input: Option<Value>,
    /// The ask's key (`expiry::key_for`), for a card with no call behind it.
    pub key: String,
    /// A plan the teammate asked for (`ask_plan`): granted whole.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub plan: Option<Plan>,
    pub kind: Kind,
    pub target: String,
}

#[derive(Debug, Clone, Serialize, serde::Deserialize)]
struct Line {
    card: String,
    items: Vec<Parked>,
}

macro_rules! lock {
    ($m:expr) => {
        $m.lock().unwrap_or_else(|e| e.into_inner())
    };
}

/// A call of the turn in progress parked on this card (`mcp::wait_on_card`).
pub fn note_parked(agent_id: &str, request_id: &str) {
    let mut map = lock!(PARKED);
    let list = map.entry(agent_id.to_string()).or_default();
    if !list.iter().any(|r| r == request_id) {
        list.push(request_id.to_string());
    }
}

fn take_parked(agent_id: &str) -> Vec<String> {
    lock!(PARKED).remove(agent_id).unwrap_or_default()
}

fn forward(asker: &str, items: Vec<Parked>) {
    let mut map = lock!(FORWARDED);
    let list = map.entry(asker.to_string()).or_default();
    for item in items {
        if !list.iter().any(|i| i.request_id == item.request_id) {
            list.push(item);
        }
    }
}

fn take_forwarded(agent_id: &str) -> Vec<Parked> {
    lock!(FORWARDED).remove(agent_id).unwrap_or_default()
}

/// Whom this turn's parked steps go up to: the first agent it owes an
/// answer that still exists. `None` for the user's own turn.
pub(crate) fn hands_up_to(agent_id: &str) -> Option<AgentRef> {
    let asker = lock!(RUNTIMES)
        .get(agent_id)
        .and_then(|r| r.owed.first().cloned());
    asker.filter(|a| store::get(&a.id).is_ok())
}

/// Whether an ask made now in this agent's turn skips its own chat and goes
/// straight to the go-live card: the turn answers another agent alone (none
/// of the user's own words in it, `delegated`) and its answer goes back up
/// to an agent that still exists. A turn the user is talking to keeps its
/// card and its grace: they are right there to tap it.
pub(crate) fn straight_to_go_live(agent_id: &str) -> bool {
    goes_straight_up(delegated(agent_id), hands_up_to(agent_id).is_some())
}

/// [`straight_to_go_live`], from what the turn is. Pure.
pub fn goes_straight_up(delegated: bool, has_asker: bool) -> bool {
    delegated && has_asker
}

/// Keep a step for this turn's go-live card. `false` when the same ask is
/// already kept (asked twice in one turn: still one step).
pub fn keep_set_aside(agent_id: &str, item: Parked) -> bool {
    let mut map = lock!(SET_ASIDE);
    let list = map.entry(agent_id.to_string()).or_default();
    if list.iter().any(|i| i.key == item.key) {
        return false;
    }
    list.push(item);
    true
}

/// Whether this turn already set aside an ask with this key.
pub fn set_aside_already(agent_id: &str, key: &str) -> bool {
    lock!(SET_ASIDE)
        .get(agent_id)
        .is_some_and(|l| l.iter().any(|i| i.key == key))
}

fn take_set_aside(agent_id: &str) -> Vec<Parked> {
    lock!(SET_ASIDE).remove(agent_id).unwrap_or_default()
}

/// A teammate on a handed-off job just raised this card (already written to
/// its chat, quietly): it becomes a step for the go-live card and its own
/// card closes at once, so the user is asked once, in the chat where they
/// asked. `false` when the card isn't one an Allow there could grant (it
/// then waits in the agent's own chat as before).
pub(crate) fn set_aside_now(
    app: &AppHandle,
    agent: &store::Agent,
    approval: &store::Approval,
) -> bool {
    // A browser step is one tap on what the page shows now: its card stays
    // where it was raised.
    if on_a_page(approval.tool.as_deref()) {
        return false;
    }
    let Some(item) = item_for(agent, approval) else {
        return false;
    };
    keep_set_aside(&agent.id, item);
    set_aside(app, &agent.id, &approval.request_id);
    true
}

/// What a teammate's answer says is waiting, and on which card. Pure.
pub fn told_up(me: &str, asker: &str, stay: &[Parked], go: &[Parked]) -> String {
    let words = |l: &[Parked]| {
        l.iter()
            .map(|i| i.words.as_str())
            .collect::<Vec<_>>()
            .join(" · ")
    };
    let mut parts = Vec::new();
    if !go.is_empty() {
        parts.push(format!(
            "Waiting on the user's OK (on one card in {asker}'s chat): {}",
            words(go)
        ));
    }
    if !stay.is_empty() {
        parts.push(format!(
            "Waiting on the user's OK (on its card in {me}'s chat): {}",
            words(stay)
        ));
    }
    parts.join("\n")
}

/// Whether a card is about a step in a browser.
pub fn on_a_page(tool: Option<&str>) -> bool {
    use crate::agents::browser_gate::{is_own_browser, SERVER};
    tool.is_some_and(|t| t.starts_with(SERVER) || is_own_browser(t))
}

/// The line a teammate's answer carries up about what it parked, once.
pub(super) fn take_told_up(agent_id: &str) -> Option<String> {
    lock!(TOLD_UP).remove(agent_id)
}

/// A card's ask in a few words: its plain line's first line, else its title.
pub(super) fn words_of(a: &store::Approval) -> String {
    // A browser step: what it clicks and where is its title; the summary's
    // first line alone ("Goes out under your name…") named nothing.
    let browser = a.tool.as_deref().is_some_and(|t| {
        t.starts_with(crate::agents::browser_gate::SERVER)
            || crate::agents::browser_gate::is_own_browser(t)
    });
    if browser && !a.title.trim().is_empty() {
        let line = crate::agents::browser_gate::step_line(&a.title, a.summary.as_deref());
        let mut out: String = line.chars().take(140).collect();
        if line.chars().count() > 140 {
            out.push('…');
        }
        return out;
    }
    let line = a
        .summary
        .as_deref()
        .and_then(|s| s.lines().find(|l| !l.trim().is_empty()))
        .map(str::trim)
        .unwrap_or("");
    let line = if line.is_empty() {
        a.title.trim()
    } else {
        line
    };
    let mut out: String = line.chars().take(140).collect();
    if line.chars().count() > 140 {
        out.push('…');
    }
    out
}

/// The parked step a still-open card is, if it is one an Allow can grant.
pub(super) fn item_for(agent: &store::Agent, a: &store::Approval) -> Option<Parked> {
    if a.status != store::ApprovalStatus::Pending {
        return None;
    }
    if a.plan.is_none() && mcp::late_grant(a).is_none() {
        return None;
    }
    let (kind, target) = match (&a.tool, &a.input, &a.plan) {
        (_, _, Some(plan)) => plan
            .actions
            .first()
            .map(|x| (x.kind, x.target.clone()))
            .unwrap_or((Kind::Request, String::new())),
        (Some(tool), Some(input), _) => {
            plan_grant::action_for(agent, tool, input).unwrap_or((Kind::Request, String::new()))
        }
        _ => (Kind::Request, String::new()),
    };
    Some(Parked {
        agent: AgentRef {
            id: agent.id.clone(),
            name: agent.name.clone(),
        },
        request_id: a.request_id.clone(),
        words: words_of(a),
        tool: a.tool.clone(),
        input: a.input.clone(),
        key: expiry::key_for(a),
        plan: a.plan.clone(),
        kind,
        target,
    })
}

/// A turn's own steps for its go-live card: those still on a card in its
/// chat, then those set aside as they were asked, each ask once.
pub fn join_steps(parked: &[Parked], early: &[Parked]) -> Vec<Parked> {
    let mut items = parked.to_vec();
    for item in early {
        if !items
            .iter()
            .any(|i| i.request_id == item.request_id || i.key == item.key)
        {
            items.push(item.clone());
        }
    }
    items
}

/// The go-live plan for a job's parked steps, as the card in the user's chat
/// lists them: each named with the agent that prepared it when it isn't
/// `root`'s own; a teammate's plan, step by step.
pub fn go_live_plan(root: &str, items: &[Parked]) -> Plan {
    let mut actions = Vec::new();
    for i in items {
        let who = |words: &str| {
            if i.agent.id == root {
                words.to_string()
            } else {
                format!("{}: {words}", i.agent.name)
            }
        };
        match &i.plan {
            Some(plan) => actions.extend(plan.actions.iter().map(|a| PlanAction {
                summary: who(&a.summary),
                ..a.clone()
            })),
            None => actions.push(PlanAction {
                kind: i.kind,
                target: i.target.clone(),
                summary: who(&i.words),
                text: None,
            }),
        }
    }
    Plan {
        actions,
        why: Some(
            "What's left to go live from this job. Allow, and each step is done by the agent that prepared it.".into(),
        ),
    }
}

/// "Waiting on you: a · b".
pub fn waiting_line(items: &[Parked]) -> String {
    let list: Vec<&str> = items.iter().map(|i| i.words.as_str()).collect();
    format!("Waiting on you: {}", list.join(" · "))
}

/// Take a card out of a teammate's chat: it is on the go-live card now.
fn set_aside(app: &AppHandle, agent_id: &str, request_id: &str) {
    mcp::drop_waiter(request_id);
    if let Ok(Some(m)) = store::expire_card(agent_id, request_id, expiry::Expiry::MovedOn) {
        let _ = app.emit(EVENT_MESSAGE, &m);
    }
    store::refresh_pending(agent_id);
}

/// The turn ended (finished, failed or stopped). What it parked, and what
/// teammates parked on jobs it handed them, either go back up with its
/// answer (it was answering another agent) or end the user's chat: a
/// "Waiting on you" line when it is all this agent's own cards, else one
/// go-live card for the lot.
pub(super) fn end_turn(app: &AppHandle, agent_id: &str) {
    let Ok(me) = store::get(agent_id) else { return };
    let mine: Vec<Parked> = take_parked(agent_id)
        .iter()
        .filter_map(|id| store::find_approval(agent_id, id).ok().flatten())
        .filter_map(|a| item_for(&me, &a))
        .collect();
    // Asks set aside the moment they were made (`set_aside_now`): their
    // cards are closed already.
    let early = take_set_aside(agent_id);
    let mut items = join_steps(&mine, &early);
    for item in take_forwarded(agent_id) {
        if !items.iter().any(|i| i.request_id == item.request_id) {
            items.push(item);
        }
    }
    if items.is_empty() {
        return;
    }
    let asker = lock!(RUNTIMES)
        .get(agent_id)
        .and_then(|r| r.owed.first().cloned());
    if let Some(asker) = asker.filter(|a| store::get(&a.id).is_ok()) {
        let (stay, items): (Vec<Parked>, Vec<Parked>) = items
            .into_iter()
            .partition(|i| on_a_page(i.tool.as_deref()));
        for i in mine.iter().filter(|i| !on_a_page(i.tool.as_deref())) {
            set_aside(app, agent_id, &i.request_id);
        }
        let told = told_up(&me.name, &asker.name, &stay, &items);
        lock!(TOLD_UP).insert(agent_id.to_string(), told);
        if !items.is_empty() {
            forward(&asker.id, items);
        }
        return;
    }
    // All its own cards, all still up in its chat: a line pointing at them.
    // A step whose card was closed early needs the go-live card to be asked
    // at all (its asker has gone since).
    if early.is_empty() && items.iter().all(|i| i.agent.id == agent_id) {
        let mut line = new_message(agent_id, MessageKind::Note, waiting_line(&items));
        line.fix = Some(store::NoteFix::Waiting);
        let _ = record_in_turn(app, line);
        return;
    }
    items.retain(|i| !on_a_page(i.tool.as_deref()));
    for i in mine.iter().filter(|i| !on_a_page(i.tool.as_deref())) {
        set_aside(app, agent_id, &i.request_id);
    }
    if items.is_empty() {
        return;
    }
    let plan = go_live_plan(agent_id, &items);
    let request_id = store::new_id();
    let mut approval = mcp::new_card(
        request_id.clone(),
        plan_grant::TITLE.to_string(),
        plan_grant::card_detail(&plan),
        None,
    );
    approval.summary = Some(plan_grant::plan_summary(&plan));
    approval.risk = Some(store::Risk::High);
    approval.plan = Some(plan);
    let mut card = new_message(agent_id, MessageKind::Approval, "");
    card.approval = Some(approval);
    save(agent_id, &request_id, &items);
    let _ = record_in_turn(app, card);
    store::refresh_pending(agent_id);
    notify::refresh_badge(app);
    let _ = app.emit(EVENT_REGISTRY, ());
}

fn path(agent_id: &str) -> Option<std::path::PathBuf> {
    store::agent_home(agent_id).ok().map(|h| h.join(FILE))
}

fn save(agent_id: &str, card: &str, items: &[Parked]) {
    let Some(p) = path(agent_id) else { return };
    let line = Line {
        card: card.to_string(),
        items: items.to_vec(),
    };
    let Ok(text) = serde_json::to_string(&line) else {
        return;
    };
    use std::io::Write;
    let written = std::fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(&p)
        .and_then(|mut f| writeln!(f, "{text}"));
    if let Err(e) = written {
        tracing::warn!(agent = agent_id, error = %e, "[Agents] couldn't keep a go-live card's steps");
    }
}

/// The steps behind go-live card `card` in this agent's chat, if it is one.
pub fn load(agent_id: &str, card: &str) -> Option<Vec<Parked>> {
    let text = std::fs::read_to_string(path(agent_id)?).ok()?;
    text.lines()
        .filter_map(|l| serde_json::from_str::<Line>(l).ok())
        .find(|l| l.card == card)
        .map(|l| l.items)
}

/// The user answered a go-live card (`mcp::answer_late`): each agent's steps
/// go back to it, granted exactly as each was asked (Allow) or refused (No);
/// a teammate's answer comes back here as a hand-off, so this agent reports.
/// `false` when the card isn't a go-live card.
pub fn go_live(app: &AppHandle, root_id: &str, card: &str, allow: bool) -> bool {
    let Some(items) = load(root_id, card) else {
        return false;
    };
    let Ok(root) = store::get(root_id) else {
        return true;
    };
    let root_ref = AgentRef {
        id: root.id.clone(),
        name: root.name.clone(),
    };
    let conversation = store::card(root_id, card).map(|m| conversations::of(&m).to_string());
    let mut agents: Vec<AgentRef> = Vec::new();
    for i in &items {
        if !agents.iter().any(|a| a.id == i.agent.id) {
            agents.push(i.agent.clone());
        }
    }
    let now = store::now_ms();
    for agent in agents {
        let mine: Vec<&Parked> = items.iter().filter(|i| i.agent.id == agent.id).collect();
        let list = mine
            .iter()
            .map(|i| i.words.as_str())
            .collect::<Vec<_>>()
            .join("; ");
        if allow {
            for i in &mine {
                match (&i.plan, &i.tool, &i.input) {
                    (Some(plan), _, _) => plan_grant::grant(&agent.id, plan, now),
                    (None, Some(tool), Some(input)) => {
                        mcp::grant_once(&agent.id, tool, input);
                        // A site it sends data to stays allowed for the turn
                        // this starts, as its card said (`data_out::carry`):
                        // only a site this card's step named to the user.
                        let shown = format!("{} {}", i.words, i.target);
                        let at = (agent.id == root_id)
                            .then_some(conversation.as_deref())
                            .flatten();
                        crate::agents::data_out::carry(&agent.id, at, tool, input, Some(&shown));
                    }
                    _ => mcp::grant_card_once(&agent.id, &i.key),
                }
            }
        }
        let text = go_live_prompt(&root.name, &list, allow);
        if agent.id == root_id {
            enqueue_app_in(app, root_id, text, conversation.clone());
        } else if store::get(&agent.id).is_ok() {
            let call = store::new_id();
            handoffs::open_in(&call, &root_ref, &agent, &list, conversation.clone());
            let cap = policy::chosen_level(&root);
            enqueue_call(
                app,
                &agent.id,
                &call,
                text,
                root_ref.clone(),
                1,
                false,
                cap,
                None,
            );
        }
    }
    true
}

/// What an agent is told when the user answered the go-live card.
pub fn go_live_prompt(root: &str, list: &str, allow: bool) -> String {
    if allow {
        format!("[The user allowed, on {root}'s go-live card: {list}. Do exactly those now: make the same calls and they go through without another card (nothing else is covered). Then report what is live.]")
    } else {
        format!("[The user said no, on {root}'s go-live card, to: {list}. Don't do them, and don't do them another way. Report what that leaves.]")
    }
}

/// Queue an app note (a late answer) in one of the agent's conversations
/// (`None`, or one since deleted: the one its engine has loaded).
pub fn enqueue_app_in(app: &AppHandle, agent_id: &str, text: String, conversation: Option<String>) {
    // A room the agent is still in counts: a late answer is told there.
    let conversation = conversation
        .filter(|c| conversations::exists(agent_id, c) || rooms::member_of(agent_id, c));
    super::inbox::push(
        app,
        agent_id,
        Inbound {
            call: None,
            cap: None,
            id: String::new(),
            text,
            from: From::App,
            reply: false,
            routine: false,
            ticket: None,
            room: None,
            outside: false,
            resume: 0,
            typed: None,
            conversation,
        },
    );
}

/// Cards nobody answered in `expiry::CARD_STAYS_SECS` expired in one sweep:
/// one line per conversation, and the agent's next turn is told once.
pub fn tell_expired(app: &AppHandle, agent_id: &str, cards: &[(Option<String>, &store::Approval)]) {
    let cards: Vec<(Option<String>, String)> = cards
        .iter()
        .map(|(c, a)| (c.clone(), words_of(a)))
        .collect();
    let (lines, told) = expiry::expired_notes(&cards);
    for (conversation, said) in lines {
        let mut line = new_message(agent_id, MessageKind::Note, said);
        line.conversation = conversation;
        let _ = record(app, line);
    }
    add_nudge(agent_id, &format!("[{told}]\n\n"));
}

#[cfg(test)]
#[path = "parked_tests.rs"]
mod tests;

//! "Can't make it": the one card the Chief posts when the user's time can't
//! be hit even after it added agents (Julian, 1 Dec 2026: "if the chief
//! realizes it's not possible it needs to say hey what do you want me to do?
//! Use usage faster, cut the scope, hold off").
//!
//! The Chief calls `deadline_ask` with the goal, the reason and what each
//! way out means; the app builds the card (it leads with the number, then
//! the reason) and posts it in the Chief's chat as an app-owned card, so it
//! counts as waiting on the user everywhere: the badge, Catch up, the phone
//! and its Lock Screen. Up to four buttons, each label the words it sends:
//!
//! - **Use more usage (~30% of this week's limit)**: only when spending more
//!   gets it done. The goal goes on and Save my limits doesn't hold it.
//! - **Cut to <named scope>**: the Chief's own proposed cut. The new scope
//!   and its count are written on the job, and the owner recounts.
//! - **Move to <day> <time>**: its honest projection, the day named. The only
//!   deadline button that carries a time.
//! - **Hold off**: the goal pauses with its time kept on record; no pace
//!   checks until the user gives a time again.
//!
//! One card per goal at a time: while one waits, the tool refuses a second
//! and the tick doesn't wake the Chief for another miss on that goal
//! ([`may_ask`]). The steps are pure and tested; [`post`] and [`answer`]
//! only read, write and post.

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tauri::AppHandle;

use chrono::{Datelike, Duration, NaiveDateTime};

use super::deadline::{clock_at, local_at, weekday_of, when_label};
use super::store::{self, AgentRef, ApprovalStatus, MessageKind};
use super::tasks::{self, Job, State};
use crate::errors::CommandError;

pub const TOOL: &str = "deadline_ask";

pub const DESCRIPTION: &str = "Only when a goal with the user's time can't be hit even after you re-planned and added agents: usage won't fit before the refill, a block only the user can clear, or more work than the time. The app posts ONE card in your chat that leads with the count and your reason, then the ways out as buttons, and it reaches the user everywhere (Catch up, the phone, its Lock Screen). `owner` (the agent whose goal it is, or yourself), `task` (its line id), `reason` (one sentence with the numbers: \"Even with 3 agents this lands 9:40 PM: usage runs out at 4:40 PM with 6 left, refill 8:40 PM.\"), `lands_at` (your honest projection from the measured pace, a day and time: \"tomorrow 9:40 PM\"; becomes Move to …), `use_more` (only when spending more limit gets it done: how much, from forecast_usage, \"~30% of this week's limit\"), `cut_to` + `cut_count` (only with a real cut you propose: the scope in the user's words, \"the 12 main screens\", and how many that is). Hold off is always offered. One card per goal: while it waits, don't ask again or post the question in words; you're woken with the answer. Never use it for a miss you can still recover: do the work instead.";

pub fn schema() -> Value {
    json!({
        "type": "object",
        "properties": {
            "owner": { "type": "string", "description": "The agent whose goal it is: name or id (yourself for your own)." },
            "task": { "type": "string", "description": "The goal's line id on its list." },
            "reason": { "type": "string", "description": "One sentence with the numbers: why it can't be hit, even with what you added." },
            "lands_at": { "type": "string", "description": "Your honest projection, a day and a time (\"tomorrow 9:40 PM\")." },
            "use_more": { "type": "string", "description": "Only when more usage gets it done: how much (\"~30% of this week's limit\")." },
            "cut_to": { "type": "string", "description": "Only with a cut you propose: the smaller scope in the user's words." },
            "cut_count": { "type": "integer", "minimum": 1, "description": "How many there are in the cut scope." }
        },
        "required": ["owner", "task", "reason", "lands_at"]
    })
}

/// What an answer does.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum Act {
    /// Keep going, spending what it takes: Save my limits doesn't hold it.
    UseMore { amount: String },
    /// The smaller scope, and how many are in it (the new M).
    Cut { scope: String, total: u32 },
    /// The honest time becomes the user's time.
    Move { at: i64 },
    /// Pause the goal; the time stays on record.
    Hold,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Choice {
    /// The button's words, which are also what the user says by pressing it.
    pub label: String,
    pub act: Act,
}

/// The card's own part of an app-owned approval.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Ask {
    /// The agent whose goal it is.
    pub owner: AgentRef,
    pub task_id: String,
    pub title: String,
    /// "2 of 27. Even with 3 agents …": the number and the reason only.
    pub text: String,
    pub options: Vec<Choice>,
}

const MAX_REASON: usize = 300;
const MAX_WORDS: usize = 80;

fn clip(s: &str, n: usize) -> String {
    let s = s.split_whitespace().collect::<Vec<_>>().join(" ");
    if s.chars().count() <= n {
        s
    } else {
        s.chars().take(n - 1).collect::<String>() + "…"
    }
}

/// A time on the Move button: the day always named. Pure.
pub fn day_label(at: i64, now: i64) -> String {
    let label = when_label(at, now);
    let same_day = match (local_at(at), local_at(now)) {
        (Some(a), Some(n)) => a.date() == n.date(),
        _ => false,
    };
    if same_day {
        format!("today {label}")
    } else {
        label
    }
}

/// The Chief's projection in words: "tomorrow 9:40 PM", "Friday 10 AM",
/// "9:40 PM" (today, or tomorrow once past). A clock is required; the day is
/// today, tomorrow or a whole weekday name (the next one). Pure.
pub fn read_lands_at(text: &str, now: NaiveDateTime) -> Option<NaiveDateTime> {
    let lower = text
        .to_lowercase()
        .replace("a.m.", "am")
        .replace("p.m.", "pm");
    let w: Vec<&str> = lower
        .split(|c: char| !(c.is_alphanumeric() || c == ':'))
        .map(|s| s.trim_matches(':'))
        .filter(|s| !s.is_empty())
        .collect();
    let time = (0..w.len()).find_map(|i| clock_at(&w, i))?;
    let day = if w.contains(&"tomorrow") {
        Some(now.date() + Duration::days(1))
    } else if w.contains(&"today") || w.contains(&"tonight") {
        Some(now.date())
    } else {
        w.iter().find_map(|x| weekday_of(x)).map(|wd| {
            let ahead = (7 + wd.num_days_from_monday() as i64
                - now.date().weekday().num_days_from_monday() as i64
                - 1)
                % 7
                + 1;
            now.date() + Duration::days(ahead)
        })
    };
    match day {
        Some(d) => Some(d.and_time(time)),
        None => {
            let today = now.date().and_time(time);
            Some(if today <= now {
                today + Duration::days(1)
            } else {
                today
            })
        }
    }
}

/// Whether the Chief may post a card for this goal now: it has the user's
/// time, isn't held, and no card for it is waiting. Pure.
pub fn may_ask(job: &Job) -> bool {
    job.deadline && !job.team_time && !job.held && job.checking_at == 0 && job.ask_open.is_empty()
}

/// The card from the Chief's words, checked against the job. Pure.
#[allow(clippy::too_many_arguments)]
pub fn build(
    owner: AgentRef,
    task_id: &str,
    title: &str,
    job: &Job,
    reason: &str,
    lands_at: Option<i64>,
    use_more: Option<&str>,
    cut: Option<(&str, u32)>,
    now: i64,
) -> Result<Ask, String> {
    if !job.deadline {
        return Err("That line has no time the user gave: there's nothing to miss.".into());
    }
    if job.held {
        return Err(
            "The user put that goal on hold: nothing to ask until they give a time.".into(),
        );
    }
    if !job.ask_open.is_empty() {
        return Err("A card for that goal is already waiting. Don't ask again or ask in words; you're woken with the answer.".into());
    }
    let reason = clip(reason, MAX_REASON);
    if reason.is_empty() {
        return Err("`reason` is empty: one sentence with the numbers.".into());
    }
    let at = lands_at
        .ok_or("`lands_at` isn't a time I can read: a day and a time, \"tomorrow 9:40 PM\".")?;
    if at <= job.due_at {
        return Err(format!(
            "`lands_at` ({}) isn't after the user's time ({}): if it lands in time there's nothing to ask.",
            when_label(at, now),
            when_label(job.due_at, now)
        ));
    }
    let mut options = Vec::new();
    if let Some(amount) = use_more
        .map(|a| clip(a, MAX_WORDS))
        .filter(|a| !a.is_empty())
    {
        options.push(Choice {
            label: format!("Use more usage ({amount})"),
            act: Act::UseMore { amount },
        });
    }
    if let Some((scope, total)) = cut {
        let scope = clip(scope, MAX_WORDS);
        if scope.is_empty() || total == 0 {
            return Err(
                "A cut needs `cut_to` (the scope, in the user's words) and `cut_count` (how many)."
                    .into(),
            );
        }
        if job.total > 0 && total >= job.total {
            return Err(format!(
                "`cut_count` {total} isn't smaller than all of it ({}): that's no cut.",
                job.total
            ));
        }
        options.push(Choice {
            label: format!("Cut to {scope}"),
            act: Act::Cut { scope, total },
        });
    }
    options.push(Choice {
        label: format!("Move to {}", day_label(at, now)),
        act: Act::Move { at },
    });
    options.push(Choice {
        label: "Hold off".into(),
        act: Act::Hold,
    });
    // The card's title says the time it can't make and its source names the
    // goal, so the body is only the number and the reason.
    let count = job
        .counts
        .last()
        .map(|&(_, open)| {
            let total = job.total.max(open);
            format!("{} of {total}. ", total - open)
        })
        .unwrap_or_default();
    Ok(Ask {
        owner,
        task_id: task_id.to_string(),
        title: title.to_string(),
        text: format!("{count}{reason}"),
        options,
    })
}

/// What an answer leaves written on the job. Pure.
pub fn apply(job: &mut Job, act: &Act, now: i64) {
    job.ask_open.clear();
    match act {
        Act::UseMore { .. } => job.spend_ok = true,
        Act::Cut { scope, total } => {
            job.scope_cut = scope.clone();
            job.total = *total;
            // The counts so far were of the whole; the owner recounts.
            job.scope_at = now;
        }
        Act::Move { at } => super::deadline::apply_due(job, *at, now),
        Act::Hold => job.held = true,
    }
}

/// The line the chats get, and what the Chief is told. `was`: the user's
/// time before the answer. Pure.
pub fn told(ask: &Ask, act: &Act, was: i64, now: i64) -> (String, String) {
    let t = &ask.title;
    match act {
        Act::UseMore { amount } => (
            format!("You chose to use more usage on “{t}” ({amount}). Save my limits doesn’t hold it."),
            format!("[Deadline: the user] Use more usage on “{t}” ({amount}). Add the agents and work it takes to hit the time; Save my limits doesn't hold this goal. Tell {} the per-hour number it must hit.", ask.owner.name),
        ),
        Act::Cut { scope, total } => (
            format!("You cut “{t}” to {scope} ({total}). The count starts again against that."),
            format!("[Deadline: the user] Cut “{t}” to {scope}: {total} in all now. Tell {} to recount against the cut (task_update with open_count and total_count {total}) and keep the time.", ask.owner.name),
        ),
        Act::Move { at } => (
            super::deadline::moved_line(
                t,
                &tasks::Moved {
                    from: was,
                    to: *at,
                    why: "you picked Move on the card.".into(),
                },
                now,
            ),
            format!("[Deadline: the user] Move “{t}” to {}. That is the user's time now; hit it.", day_label(*at, now)),
        ),
        Act::Hold => (
            format!("“{t}” is on hold; its time stays on record. No pace checks until you give a time again."),
            format!("[Deadline: the user] Hold off on “{t}”. Stop work on it and add none; the time stays on record. It picks up when the user gives a time again."),
        ),
    }
}

/* ---------------------------------------------------------- with the app */

fn find_owner(name_or_id: &str) -> Result<store::Agent, String> {
    let want = name_or_id.trim().to_lowercase();
    store::list()
        .map_err(|e| e.to_string())?
        .into_iter()
        .filter(|a| !a.hidden)
        .find(|a| a.id == name_or_id.trim() || a.name.to_lowercase() == want)
        .ok_or_else(|| format!("No agent called {name_or_id}: list_agents names them."))
}

/// `deadline_ask`: build the card and post it in the Chief's chat.
pub fn ask(app: &AppHandle, chief: &store::Agent, args: &Value) -> Result<String, String> {
    let s = |k: &str| {
        args.get(k)
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|v| !v.is_empty())
    };
    let owner = find_owner(s("owner").ok_or("`owner` is required.")?)?;
    let task_id = s("task").ok_or("`task` is required.")?;
    let task = tasks::find(&owner.id, task_id)
        .ok_or_else(|| format!("No line {task_id} on {}'s list.", owner.name))?;
    if !task.state.is_open() {
        return Err("That line is closed.".into());
    }
    let job = task
        .job
        .clone()
        .ok_or("That line has no time the user gave.")?;
    let now = store::now_ms();
    let lands = s("lands_at").and_then(|w| read_lands_at(w, local_at(now)?));
    let lands = lands.and_then(|l| {
        chrono::TimeZone::from_local_datetime(&chrono::Local, &l)
            .earliest()
            .map(|d| d.timestamp_millis())
    });
    let cut = match (s("cut_to"), args.get("cut_count").and_then(Value::as_u64)) {
        (Some(scope), Some(n)) => Some((scope, n.min(u32::MAX as u64) as u32)),
        (None, None) => None,
        _ => return Err("A cut needs both `cut_to` and `cut_count`.".into()),
    };
    let card = build(
        AgentRef {
            id: owner.id.clone(),
            name: owner.name.clone(),
        },
        &task.id,
        &task.title,
        &job,
        s("reason").unwrap_or(""),
        lands,
        s("use_more"),
        cut,
        now,
    )?;
    let request_id = store::new_id();
    // Claimed on the job before the card goes out, so a second can't slip in.
    let mut claimed = false;
    tasks::update_job(&owner.id, &task.id, |j| {
        if may_ask(j) {
            j.ask_open = request_id.clone();
            claimed = true;
        }
    });
    if !claimed {
        return Err("A card for that goal is already waiting. Don't ask again; you're woken with the answer.".into());
    }
    let mut m = super::runner::new_message(&chief.id, MessageKind::Approval, "");
    let mut approval = store::Approval::app_card(
        request_id,
        format!("Can’t make {}", when_label(job.due_at, now)),
        card.text.clone(),
    );
    approval.deadline = Some(card);
    m.approval = Some(approval);
    if let Err(e) = super::runner::record_own(app, m) {
        tasks::update_job(&owner.id, &task.id, |j| j.ask_open.clear());
        return Err(e.to_string());
    }
    store::refresh_pending(&chief.id);
    super::notify::refresh_badge(app);
    Ok("The card is in your chat and on the user's phone. Stop here; you're woken with their answer. Don't ask it again in words.".into())
}

/// What a card reads as once the user typed a new time while it waited.
pub const SET_ASIDE_NEW_TIME: &str = "Set aside: you gave a new time.";
/// What a card reads as once its goal's line closed while it waited.
pub const SET_ASIDE_CLOSED: &str = "Set aside: that goal is closed.";

/// The goal still waits on card `request_id`: its line is open and holds
/// that card. Pure.
pub fn still_waiting(line: Option<&tasks::Task>, request_id: &str) -> bool {
    line.filter(|t| t.state.is_open())
        .and_then(|t| t.job.as_ref())
        .is_some_and(|j| j.ask_open == request_id)
}

/// Why a card its goal no longer waits on was set aside. Pure.
pub fn stale_why(line: Option<&tasks::Task>) -> &'static str {
    if line.is_some_and(|t| t.state.is_open()) {
        SET_ASIDE_NEW_TIME
    } else {
        SET_ASIDE_CLOSED
    }
}

/// Cards set aside where no app was at hand (a line closed in the task
/// store), shown at the next tick.
static SET_ASIDE_SHOWN: std::sync::Mutex<Vec<store::AgentMessage>> =
    std::sync::Mutex::new(Vec::new());

/// Lines closed while their goal's card waited (`tasks::closed_cards`): each
/// card is set aside at once, so it leaves the count and can't act.
pub fn set_aside_closed(request_ids: &[String]) {
    if request_ids.is_empty() {
        return;
    }
    let Some(chief) = store::list()
        .ok()
        .and_then(|l| l.into_iter().find(|a| a.is_main))
    else {
        return;
    };
    for id in request_ids {
        if let Ok(Some(m)) = store::set_aside(&chief.id, id, SET_ASIDE_CLOSED) {
            SET_ASIDE_SHOWN
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .push(m);
        }
    }
    store::refresh_pending(&chief.id);
}

/// Show the cards [`set_aside_closed`] closed: the chat and the badge.
pub fn show_set_aside(app: &AppHandle) {
    let shown = std::mem::take(&mut *SET_ASIDE_SHOWN.lock().unwrap_or_else(|e| e.into_inner()));
    if shown.is_empty() {
        return;
    }
    for m in &shown {
        let _ = tauri::Emitter::emit(app, super::runner::EVENT_MESSAGE, m);
    }
    super::notify::refresh_badge(app);
}

/// The user typed a new time for a goal whose card was still waiting
/// (`request_id`, empty for none): the card is set aside, so a later tap on
/// it can't overwrite the typed time, and the goal may ask again.
pub fn set_aside_for_new_time(app: &AppHandle, request_id: &str) {
    if request_id.is_empty() {
        return;
    }
    let Some(chief) = store::list()
        .ok()
        .and_then(|l| l.into_iter().find(|a| a.is_main))
    else {
        return;
    };
    if let Ok(Some(m)) = store::set_aside(&chief.id, request_id, SET_ASIDE_NEW_TIME) {
        let _ = tauri::Emitter::emit(app, super::runner::EVENT_MESSAGE, &m);
    }
    store::refresh_pending(&chief.id);
    super::notify::refresh_badge(app);
}

/// The card `request_id` exists in the Chief's chat and is no longer
/// waiting. Unknown (no Chief, a read error) is not closed.
pub fn card_closed(request_id: &str) -> bool {
    let Some(chief) = store::list()
        .ok()
        .and_then(|l| l.into_iter().find(|a| a.is_main))
    else {
        return false;
    };
    match store::find_approval(&chief.id, request_id) {
        Ok(Some(a)) => a.status != ApprovalStatus::Pending,
        Ok(None) => true,
        Err(_) => false,
    }
}

/// The user picked option `choice` on a "can't make it" card.
pub fn answer(
    app: &AppHandle,
    chief_id: &str,
    request_id: &str,
    choice: Option<usize>,
    source: Option<super::answer_gate::Source>,
) -> Result<(), CommandError> {
    let card = store::find_approval(chief_id, request_id)?
        .ok_or_else(|| CommandError::expected("That card no longer exists."))?;
    let ask = card
        .deadline
        .ok_or_else(|| CommandError::expected("That isn't a deadline card."))?;
    let pick = choice
        .and_then(|i| ask.options.get(i))
        .cloned()
        .ok_or_else(|| CommandError::expected("Pick one of the card's answers."))?;
    let _claim = super::answer_gate::claim_from(chief_id, request_id, &pick.label, source)?;
    // A card the goal no longer waits on (a new time typed since, or its
    // line closed) acts on nothing: an old Move never overwrites a typed
    // time, and nothing reopens a closed goal.
    let line = tasks::find(&ask.owner.id, &ask.task_id);
    if !still_waiting(line.as_ref(), request_id) {
        let why = stale_why(line.as_ref());
        let _ = store::set_aside(chief_id, request_id, why);
        store::refresh_pending(chief_id);
        return Err(CommandError::expected(why));
    }
    if store::answer_prompt(chief_id, request_id, ApprovalStatus::Allowed, &pick.label)?.is_none() {
        return Err(super::answer_gate::lost(chief_id, request_id));
    }
    let now = store::now_ms();
    let mut was = 0;
    tasks::update_job(&ask.owner.id, &ask.task_id, |j| {
        was = j.due_at;
        apply(j, &pick.act, now)
    });
    if pick.act == Act::Hold {
        let _ = tasks::set(
            &ask.owner.id,
            &ask.task_id,
            State::Waiting,
            Some("on hold: the user's call"),
        );
    }
    store::refresh_pending(chief_id);
    super::notify::refresh_badge(app);
    let _ = tauri::Emitter::emit(app, super::runner::EVENT_REGISTRY, ());
    let (line, chief_text) = told(&ask, &pick.act, was, now);
    // Where the card was, and the owner's own chat when that's another agent.
    for chat in [chief_id, ask.owner.id.as_str()] {
        let note = super::runner::new_message(chat, MessageKind::Note, line.clone());
        let _ = super::runner::record(app, note);
        if ask.owner.id == chief_id {
            break;
        }
    }
    super::runner::enqueue(app, chief_id, chief_text, super::runner::From::App);
    Ok(())
}

#[cfg(test)]
#[path = "deadline_ask_tests.rs"]
mod tests;

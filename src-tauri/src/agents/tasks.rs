//! Each agent's own task list, so an ask never drops, and the Chief's view of
//! all of them (the board).
//!
//! Observed (2026-11-18 calls): an agent was asked something, got busy with
//! another thing, and the ask was simply gone; two agents with near-identical
//! jobs ("Apollo PM", "Apollo Finances") both got the same update; the user
//! couldn't tell who was overloaded or stuck.
//!
//! **One list per agent**, `<home>/tasks.jsonl` (one task a line, beside `messages.jsonl`), written only through
//! the `task_add` and `task_update` tools and the app's own hooks, kept by the app, not the
//! model: an ask from another agent (`message_agent`) lands on the helper's
//! list the moment it is delivered, and is settled when that helper's turn
//! answers it ([`answered`]) or ends in an error ([`failed`]). The agent adds
//! the user's asks it can't finish in one reply with the `tasks` tool, and
//! marks them done. Every turn's briefing says how many are open
//! ([`briefing_for`]), never the list itself, so a restart or a long chat
//! never loses one and an old ask never stands in front of the new message.
//!
//! **The Chief manages from it.** `tasks` `board` answers with the board ([`board`]):
//! each agent's job in a few words, how many asks are open and how old, who is
//! overloaded, what is stuck. [`similar_elsewhere`] tells it, as it hands out
//! work, that another agent already has the same thing open (the Apollo
//! problem). [`tick`] chases: an ask still open after [`CHASE_AFTER_MS`] is
//! nudged once more to its agent, at most [`MAX_CHASES`] times, never while
//! the agent is busy, driven by the user, in quiet hours or in "Save my
//! limits"; after the last nudge the Chief's chat gets a line saying it's
//! stuck, so nothing goes silent.
//!
//! "Overloaded" is a plain rule, shown as such: [`OVERLOAD_OPEN`] or more open
//! asks, or [`OVERLOAD_AGE_MS`] on the oldest with three or more open.

use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::sync::{LazyLock, Mutex};

use super::store::{self, AgentRef, OrLog};

/// Open asks at which an agent counts as overloaded.
pub const OVERLOAD_OPEN: usize = 10;
/// One open line this long with no movement counts as overloaded.
pub const OVERLOAD_AGE_MS: i64 = 24 * 3_600_000;
/// An ask from another agent is nudged when open this long (and again after
/// the same wait).
pub const CHASE_AFTER_MS: i64 = 3 * 3_600_000;
/// The user's own asks on an agent's list wait longer before a nudge.
pub const CHASE_USER_AFTER_MS: i64 = 8 * 3_600_000;
/// Nudges one task gets before it is called stuck.
pub const MAX_CHASES: u32 = 2;
/// A line is chased at most once a day.
pub const CHASE_AGAIN_MS: i64 = 24 * 3_600_000;
/// A user's ask with no movement this long is said once to the user and the
/// Chief ([`stale_due`]).
pub const STALE_AFTER_MS: i64 = 24 * 3_600_000;
/// "Waiting on you" is raised again this long after the wait began
/// ([`wait_reraise_due`]), then every [`WAIT_AGAIN_MS`] until answered.
pub const WAIT_FIRST_MS: i64 = 4 * 3_600_000;
pub const WAIT_AGAIN_MS: i64 = 24 * 3_600_000;
/// The agent's own steps (a line added in a turn nobody asked for) kept
/// open at once; a newer one drops the oldest, said so.
pub const OWN_OPEN: usize = 5;
/// Why an own step left when a newer one came.
pub const OWN_REPLACED: &str = "Replaced by newer steps";
/// Open asks at which the Chief's board flags an agent as over its cap: the
/// Chief clears it (chase, hand on, or drop with a reason).
pub const BOARD_OVER_CAP: usize = 25;
/// An open ask (not waiting on the user) this long with no movement is named
/// on the Chief's board with its id, apart from the app's own nudges.
pub const BOARD_STALE_MS: i64 = 6 * 3_600_000;
/// Stale lines named per agent on the board.
const BOARD_STALE_SHOWN: usize = 3;
/// Most tasks kept per agent (done and dropped ones age out first).
const KEEP: usize = 60;
/// A finished task stays listed this long.
const DONE_KEEP_MS: i64 = 3 * 24 * 3_600_000;
/// Longest title, in characters.
const TITLE_CHARS: usize = 160;
/// The board's most characters in a briefing.
pub const BOARD_CAP: usize = 1_400;
/// An agent's own list's most characters in its briefing.
pub const OWN_CAP: usize = 900;
const TICK_EVERY_MS: i64 = 5 * 60_000;

pub const TOOL: &str = "tasks";

pub const DESCRIPTION: &str = "Read task lists, kept by the app so an ask never drops. `action`: `list` (yours, open first; give `agent` for a teammate's) or `board` (every agent's open lines and who is busy). Add and change lines with `task_add` and `task_update`. Check `board` before handing work out, so two agents don't do the same thing.";

pub const ADD_TOOL: &str = "task_add";
pub const UPDATE_TOOL: &str = "task_update";
pub const ASSIGN_TOOL: &str = "task_assign";

/// Open lines one agent may have on another's list at once.
pub const MAX_ASSIGNED: usize = 5;

pub const ADD_DESCRIPTION: &str = "Put an ask on your task list before you reply: one line in the user's words (a user ask you can't finish in this reply). Asks other agents send you are added for you; don't add your own small steps. A line added in a turn the user didn't start is kept as yours (at most 5 open) or as the asking agent's, never as the user's.";
pub const UPDATE_DESCRIPTION: &str = "Move one of your task lines: `state` doing (one at a time), next, waiting (it waits on the user: say what in `note`), done, or dropped (`note` says why: a line is never removed without a reason). Mark an ask `done` once you've delivered it. A goal with the user's time goes to Checking on done: it stays open until the Chief's check passes it.";

pub const ASSIGN_DESCRIPTION: &str = "Put a task on a teammate's list (it lands in their Next with \"from you\", and their chat says so; they aren't woken). Use it to hand over a job they own without messaging them; use `message_agent` when you need an answer. `agent` is their name, `title` the job in one line, `note` optional context. Not for yourself (use `task_add`); at most 5 open on one teammate. They can hand it back with a reason, which comes to you as a message.";

pub fn assign_schema() -> serde_json::Value {
    serde_json::json!({
        "type": "object",
        "properties": {
            "agent": { "type": "string", "description": "The teammate's name." },
            "title": { "type": "string", "description": "The job, one line." },
            "note": { "type": "string", "description": "Optional context for them." },
            "done_when": { "type": "string", "description": "The bar, one line: what must be true for it to count as done (the Chief must give it). Their done waits on your check against it." },
            "due_in_minutes": { "type": "integer", "description": "Minutes from now it's due (the user's time, when they gave one). It gets the pace checks." }
        },
        "required": ["agent", "title"]
    })
}

pub fn schema() -> serde_json::Value {
    serde_json::json!({
        "type": "object",
        "properties": {
            "action": { "type": "string", "enum": ["list", "board"] },
            "agent": { "type": "string", "description": "For list: a teammate's name." }
        },
        "required": ["action"]
    })
}

pub fn add_schema() -> serde_json::Value {
    serde_json::json!({
        "type": "object",
        "properties": {
            "title": { "type": "string", "description": "What's owed, in the user's words, one line." },
            "done_when": { "type": "string", "description": "For a job the user wants done and sent back: one line, when it counts as done. The app then carries it on turn after turn until it is." },
            "due_in_minutes": { "type": "integer", "description": "For a job: minutes from now until the user hears back (when they named a time). Leave out for the default." },
            "every": { "type": "string", "description": "When the user asks for it on a standing basis (\"every day\", \"each Monday\", \"weekly\", \"always be doing X\"): how often, as a routine phrase (\"every day at 9:00\", \"every monday at 8am\"). It becomes a standing job: its own routine, and a line that stays open, whatever else you're asked, until the user drops it. Each run reports to the user what was done." }
        },
        "required": ["title"]
    })
}

pub fn update_schema() -> serde_json::Value {
    serde_json::json!({
        "type": "object",
        "properties": {
            "id": { "type": "string", "description": "The line's id from list." },
            "state": { "type": "string", "enum": ["doing", "next", "waiting", "done", "dropped"] },
            "note": { "type": "string", "description": "For waiting: what it waits on. For dropped: why." },
            "delivered_msg": { "type": "string", "description": "With state done: the id of the message of yours that delivered it (default: your last one)." },
            "archived": { "type": "boolean", "description": "Archive one of your finished lines (a Done or Dropped one)." },
            "version": { "type": "integer", "description": "The line's version as `tasks list` showed it; a changed line refuses a stale update." },
            "open_count": { "type": "integer", "description": "How many of what the user asked for are still not done, counted now (screens matching, rows open). The app works the finish time out from your counts over time; you never state a time yourself." },
            "total_count": { "type": "integer", "description": "How many there are in all." },
            "unit": { "type": "string", "description": "What is counted, in the user's words (\"screens matching the prototype\")." },
            "owner": { "type": "string", "description": "Chief only: the teammate whose line in Checking you checked. state done passes it; state doing with `note` sends it back." }
        },
        "required": ["id", "state"]
    })
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum State {
    /// Being worked on now. One at a time per agent.
    Doing,
    Next,
    /// Blocked on someone or something (`waiting_on`).
    Waiting,
    /// Nudged [`MAX_CHASES`] times and still open, or its turn ended in an error.
    Stuck,
    Done,
    Dropped,
}

impl State {
    pub fn is_open(self) -> bool {
        matches!(
            self,
            State::Doing | State::Next | State::Waiting | State::Stuck
        )
    }
}

/// Where an ask came from.
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum Source {
    /// The user, said in the agent's chat (added by the agent).
    User,
    /// Another agent's `message_agent` request.
    Agent,
    /// A line another agent put here with `task_assign`: never closed by
    /// answering that agent (`settle`), and counted apart from its asks.
    Assigned,
    /// The agent's own step.
    Own,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Task {
    pub id: String,
    pub title: String,
    pub source: Source,
    /// The agent that asked, when it was one.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub from: Option<AgentRef>,
    pub state: State,
    pub created_at: i64,
    pub updated_at: i64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub waiting_on: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub note: Option<String>,
    #[serde(default)]
    pub chased: u32,
    #[serde(default)]
    pub last_chased_at: i64,
    /// Counts up with every change (1 when made; older lines read as 1). An
    /// update that names an older one is refused (`set_checked`).
    #[serde(default)]
    pub version: u32,
    /// The message that asked (the user's, or the one that brought it).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub asked_msg: Option<String>,
    /// The agent's message that delivered it, set when it is marked done.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub delivered_msg: Option<String>,
    /// The user has looked at it since it finished. Only the user sets it.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub seen: bool,
    /// Moved out of Done (after 3 days, or by hand). Never deleted.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub archived: bool,
    /// A job: an ask the app keeps going until it is done (`keep_going`).
    /// Only the app writes the counters; the agent states `done_when` and `due`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub job: Option<Job>,
}

/// Why a job stopped carrying on by itself. Shown as the row's reason.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Stall {
    /// Two carry-on turns in a row changed nothing.
    NoProgress,
    /// All [`crate::agents::keep_going::CAP`] carry-ons are used.
    Cap,
    /// The day's [`crate::agents::keep_going::DAY_CAP`] is used.
    DayCap,
}

/// What makes a task a job (all counted by the app, from its own record).
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct Job {
    /// One line: when this counts as done.
    #[serde(default)]
    pub done_when: String,
    /// When the user hears back (ms since the epoch).
    #[serde(default)]
    pub due_at: i64,
    /// Carry-on turns the app started for it.
    #[serde(default)]
    pub turns: u32,
    /// Carry-on turns in a row that changed nothing.
    #[serde(default)]
    pub idle_turns: u32,
    /// Carry-ons since `day_start` (the runaway guard).
    #[serde(default)]
    pub day_turns: u32,
    #[serde(default)]
    pub day_start: i64,
    #[serde(default)]
    pub last_turn_at: i64,
    /// The last "where it stands" the user was given (ms).
    #[serde(default)]
    pub last_report_at: i64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub stalled: Option<Stall>,
    /// `due_at` is a time the user gave (`deadline`), not the app's default.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub deadline: bool,
    /// When the user gave it (ms); the 25% mark counts from here.
    #[serde(default)]
    pub set_at: i64,
    /// The agent's own honest finish time (ms), 0 until it states one.
    #[serde(default)]
    pub forecast_at: i64,
    /// When it stated it (ms).
    #[serde(default)]
    pub forecast_set_at: i64,
    /// The last time the user spoke while this was open: what is wanted may
    /// have changed, so the forecast is stale until a newer one.
    #[serde(default)]
    pub scope_at: i64,
    /// When the 25% card went out (ms), 0 before.
    #[serde(default)]
    pub warned_at: i64,
    /// The latest pace check run, as a percent of the time given (10, 25 or
    /// 50; the 75% one is the warning card), 0 before. A moved time keeps
    /// it: each check runs once per time the user gave.
    #[serde(default)]
    pub paced: u8,
    /// When the deadline's own card went out (ms), 0 before.
    #[serde(default)]
    pub due_posted_at: i64,
    /// The `forecast_set_at` the user was last told "won't make it" about.
    #[serde(default)]
    pub miss_told_for: i64,
    /// What the user asked for, counted ("screens matching the prototype").
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub unit: String,
    /// How many of it there are in all, as last counted.
    #[serde(default)]
    pub total: u32,
    /// Counts of what is still open, newest last: (ms, open). A promised
    /// time is worked out from these and nothing else.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub counts: Vec<(i64, u32)>,
    /// The "can't make it" card waiting on the user for this goal (its
    /// request id), empty when none: one at a time (`deadline_ask`).
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub ask_open: String,
    /// The user chose Use more usage: Save my limits doesn't hold this goal.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub spend_ok: bool,
    /// The user chose Hold off: no pace checks or cards until they give a
    /// time again; the time stays on record.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub held: bool,
    /// The scope the user cut it to, in their words; `total` is its count.
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub scope_cut: String,
    /// Checking: the owner said done with its proof (ms), 0 when not. The
    /// line stays open, with no carry-ons or pace cards, until the Chief's
    /// check passes it (done) or sends it back.
    #[serde(default)]
    pub checking_at: i64,
    /// Times the Chief's check sent it back, and the latest fault in its
    /// words: kept in the owner's briefing until it passes.
    #[serde(default)]
    pub sent_back: u32,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub fault: String,
    /// The time is the Chief's (or a teammate's) target, not one the user
    /// gave: it gets the pace checks, but a miss goes to the Chief, never a
    /// card asking the user to move it. A time the user gives clears it.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub team_time: bool,
    /// The app asked for the next step and its owner once since the last
    /// real progress (`keep_going`): a second turn with none ends in a line
    /// to the user.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub next_step_asked: bool,
    /// When the user and the Chief were last told this ask hadn't moved in
    /// [`STALE_AFTER_MS`] (ms), 0 never: once per still stretch.
    #[serde(default, skip_serializing_if = "is_zero")]
    pub stale_told_at: i64,
    /// Times "waiting on you" was raised again for this wait, and the last (ms).
    #[serde(default, skip_serializing_if = "is_zero_u32")]
    pub wait_raised: u32,
    #[serde(default, skip_serializing_if = "is_zero")]
    pub wait_raised_at: i64,
    /// A standing job ("do X every day", `standing`): done records a run and
    /// the line stays open until the user drops it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub standing: Option<super::standing::Standing>,
}

fn is_zero(v: &i64) -> bool {
    *v == 0
}

fn is_zero_u32(v: &u32) -> bool {
    *v == 0
}

/// A deadline the user moved: the old time, the new one and why.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct Moved {
    pub from: i64,
    pub to: i64,
    pub why: String,
}

impl Task {
    /// The version an update must name: lines from before versions are 1.
    pub fn current_version(&self) -> u32 {
        self.version.max(1)
    }
    fn bump(&mut self) {
        self.version = self.current_version() + 1;
    }
}

/// What the desk and the Chief see of one agent's list.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Load {
    pub agent_id: String,
    pub name: String,
    pub role: String,
    /// What it is doing this moment, as its status says it, or none.
    pub doing: Option<String>,
    pub open: Vec<Task>,
    /// Finished or dropped in the last days, newest first.
    pub recent: Vec<Task>,
    pub overloaded: bool,
    /// Why, in words, when overloaded.
    pub overloaded_why: Option<String>,
    pub stuck: usize,
}

static LOCK: Mutex<()> = Mutex::new(());

fn path(agent_id: &str) -> Option<std::path::PathBuf> {
    Some(store::agent_home(agent_id).ok()?.join("tasks.jsonl"))
}

/// Each agent's list as last parsed, kept while its file is that version:
/// the overview counts every agent's open lines on every registry event (each
/// chat line), and the files rarely change between two of those.
static PARSED: LazyLock<Mutex<HashMap<std::path::PathBuf, (store::FileStamp, Vec<Task>)>>> =
    LazyLock::new(Default::default);

fn read(agent_id: &str) -> Vec<Task> {
    let Some(p) = path(agent_id) else {
        return Vec::new();
    };
    // Stamped before reading: a write in between leaves an older stamp.
    let Some(stamp) = store::FileStamp::of(&p) else {
        PARSED.lock().unwrap_or_else(|e| e.into_inner()).remove(&p);
        return Vec::new();
    };
    if let Some((s, tasks)) = PARSED.lock().unwrap_or_else(|e| e.into_inner()).get(&p) {
        if *s == stamp {
            return tasks.clone();
        }
    }
    let tasks: Vec<Task> = std::fs::read_to_string(&p)
        .map(|raw| {
            raw.lines()
                .filter_map(|l| serde_json::from_str::<Task>(l).ok())
                .collect()
        })
        .unwrap_or_default();
    PARSED
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .insert(p, (stamp, tasks.clone()));
    tasks
}

fn write(agent_id: &str, tasks: &[Task]) {
    if store::is_gone(agent_id) {
        return;
    }
    let Some(p) = path(agent_id) else { return };
    let lines: Vec<String> = tasks
        .iter()
        .filter_map(|t| serde_json::to_string(t).ok())
        .collect();
    let mut raw = lines.join("\n");
    raw.push('\n');
    store::write_atomic(&p, raw.as_bytes()).or_log("an agent's task list");
}

fn edit<T>(agent_id: &str, f: impl FnOnce(&mut Vec<Task>) -> T) -> T {
    let (out, cards) = {
        let _g = LOCK.lock().unwrap_or_else(|e| e.into_inner());
        let mut tasks = read(agent_id);
        let out = f(&mut tasks);
        let cards = closed_cards(&mut tasks);
        prune(&mut tasks, store::now_ms());
        write(agent_id, &tasks);
        (out, cards)
    };
    // Outside the list's lock: the card lives in the Chief's chat.
    super::deadline_ask::set_aside_closed(&cards);
    out
}

/// Change an agent's saved list under its lock (task hygiene's close and
/// undo).
pub fn edit_list<T>(agent_id: &str, f: impl FnOnce(&mut Vec<Task>) -> T) -> T {
    edit(agent_id, f)
}

/// Lines no longer open whose goal still holds a "can't make it" card,
/// however they closed (the Chief's pass, a done, a drop): the claim goes
/// and its card's id is returned to be set aside. Pure.
pub fn closed_cards(tasks: &mut [Task]) -> Vec<String> {
    tasks
        .iter_mut()
        .filter(|t| !t.state.is_open())
        .filter_map(|t| t.job.as_mut())
        .filter(|j| !j.ask_open.is_empty())
        .map(|j| std::mem::take(&mut j.ask_open))
        .collect()
}

/// Old finished tasks leave; the list stays bounded. Pure.
pub fn prune(tasks: &mut Vec<Task>, now: i64) {
    tasks.retain(|t| t.state.is_open() || now - t.updated_at < DONE_KEEP_MS);
    if tasks.len() > KEEP {
        // Oldest finished first.
        let mut finished: Vec<(i64, String)> = tasks
            .iter()
            .filter(|t| !t.state.is_open())
            .map(|t| (t.updated_at, t.id.clone()))
            .collect();
        finished.sort();
        let mut over = tasks.len() - KEEP;
        for (_, id) in finished {
            if over == 0 {
                break;
            }
            tasks.retain(|t| t.id != id);
            over -= 1;
        }
    }
}

/// A title from a free-text ask: its first sentence or line, one line,
/// clipped. Pure.
pub fn title_of(text: &str) -> String {
    let line = text
        .lines()
        .map(str::trim)
        .find(|l| !l.is_empty())
        .unwrap_or("");
    let first = line
        .split_inclusive(['.', '?', '!'])
        .next()
        .unwrap_or(line)
        .trim();
    clip(first, TITLE_CHARS)
}

fn clip(s: &str, n: usize) -> String {
    let t = s.trim();
    if t.chars().count() <= n {
        return t.to_string();
    }
    let kept: String = t.chars().take(n.saturating_sub(1)).collect();
    format!("{}…", kept.trim_end())
}

fn words(s: &str) -> std::collections::HashSet<String> {
    const STOP: &[&str] = &[
        "the", "a", "an", "to", "of", "for", "and", "on", "in", "it", "is", "this", "that", "with",
        "please", "can", "you", "your", "i", "we", "me", "my", "be", "at", "up", "as", "or",
    ];
    s.to_lowercase()
        .split(|c: char| !c.is_alphanumeric())
        .filter(|w| w.len() > 1 && !STOP.contains(w))
        .map(str::to_string)
        .collect()
}

/// How alike two asks are, 0..=1: the share of words they have in common
/// out of the shorter one. Pure.
pub fn likeness(a: &str, b: &str) -> f32 {
    let (wa, wb) = (words(a), words(b));
    let shorter = wa.len().min(wb.len());
    if shorter < 2 {
        return 0.0;
    }
    wa.intersection(&wb).count() as f32 / shorter as f32
}

/// At or above this, two asks are the same ask.
pub const SAME: f32 = 0.7;

/// A line for tests in other modules.
#[cfg(test)]
pub fn new_task_for_tests(title: &str, state: State) -> Task {
    let mut t = new_task(title.to_string(), Source::User, None, 0);
    t.state = state;
    t
}

fn new_task(title: String, source: Source, from: Option<AgentRef>, now: i64) -> Task {
    Task {
        id: store::new_id()[..8].to_string(),
        title,
        source,
        from,
        state: State::Next,
        created_at: now,
        updated_at: now,
        waiting_on: None,
        note: None,
        chased: 0,
        last_chased_at: 0,
        version: 1,
        asked_msg: None,
        delivered_msg: None,
        seen: false,
        archived: false,
        job: None,
    }
}

/// Add an ask to `agent_id`'s list. An open one that is already the same
/// ask from the same sender is bumped, not doubled; returns its id and
/// whether it was already there.
pub fn add(agent_id: &str, title: &str, source: Source, from: Option<AgentRef>) -> (String, bool) {
    let title = title_of(title);
    if title.is_empty() {
        return (String::new(), false);
    }
    let now = store::now_ms();
    edit(agent_id, |tasks| add_in(tasks, title, source, from, now))
}

/// [`add`] on a list already held: an open line of the same kind from the
/// same sender and alike in words is bumped, not doubled.
pub(super) fn add_in(
    tasks: &mut Vec<Task>,
    title: String,
    source: Source,
    from: Option<AgentRef>,
    now: i64,
) -> (String, bool) {
    if let Some(t) = tasks.iter_mut().find(|t| {
        t.state.is_open()
            && t.source == source
            && t.from.as_ref().map(|f| &f.id) == from.as_ref().map(|f| &f.id)
            && likeness(&t.title, &title) >= SAME
    }) {
        t.updated_at = now;
        if t.state == State::Stuck {
            t.state = State::Next;
        }
        t.bump();
        return (t.id.clone(), true);
    }
    let mut t = new_task(title, source, from, now);
    // Every ask of the user's and every assigned line is a job: the app keeps
    // it going. A teammate's `message_agent` ask is not (its answer closes it).
    if matches!(t.source, Source::User | Source::Assigned) {
        t.job = Some(Job {
            due_at: super::keep_going::default_due_ms(now),
            ..Job::default()
        });
    }
    let id = t.id.clone();
    let own = t.source == Source::Own;
    tasks.push(t);
    if own {
        cap_own(tasks, now);
    }
    (id, false)
}

/// Past [`OWN_OPEN`] open own steps, the oldest are dropped with a reason.
/// Pure.
pub fn cap_own(tasks: &mut [Task], now: i64) {
    let mut own: Vec<(i64, usize)> = tasks
        .iter()
        .enumerate()
        .filter(|(_, t)| t.source == Source::Own && t.state.is_open() && t.state != State::Waiting)
        .map(|(i, t)| (t.created_at, i))
        .collect();
    if own.len() <= OWN_OPEN {
        return;
    }
    own.sort();
    let over = own.len() - OWN_OPEN;
    for (_, i) in own.into_iter().take(over) {
        let t = &mut tasks[i];
        t.state = State::Dropped;
        t.note = Some(OWN_REPLACED.to_string());
        t.updated_at = now;
        t.bump();
    }
}

/// A goal with the user's time or a written bar: an owner's done on it
/// waits in Checking until the Chief passes it against the bar. The Chief's
/// own done closes it. Pure.
pub fn goes_to_checking(job: &Job, by_chief: bool) -> bool {
    !by_chief && (job.deadline || !job.done_when.trim().is_empty())
}

/// A real ask (the user's, a teammate's, or assigned), not the agent's own
/// step: what counts toward load, chasing and the header's to-do. Pure.
pub fn is_ask(t: &Task) -> bool {
    t.source != Source::Own
}

/// The app's own counters on a job (never the agent's). The line's version
/// is left alone, so the agent's next update isn't refused as stale.
pub fn update_job(agent_id: &str, id: &str, f: impl FnOnce(&mut Job)) {
    edit(agent_id, |tasks| {
        if let Some(j) = tasks
            .iter_mut()
            .find(|t| t.id == id)
            .and_then(|t| t.job.as_mut())
        {
            f(j);
        }
    })
}

/// The user spoke in this agent's own chat. A stop for no progress picks up
/// on any word; a stop on the cap or the day's guard only on `text` that says
/// keep going or names the task, or `None` (the card's button). Returns how
/// many picked up.
pub fn restart_jobs(agent_id: &str, text: Option<&str>) -> usize {
    let now = store::now_ms();
    edit(agent_id, |tasks| {
        tasks
            .iter_mut()
            .map(|t| {
                let explicit = text.is_none_or(|w| {
                    super::keep_going::says_keep_going(w)
                        || super::keep_going::names_task(w, &t.title)
                });
                restart(t, now, explicit)
            })
            .filter(|b| *b)
            .count()
    })
}

/// [`restart_jobs`] on one line. `explicit`: they said keep going, named it,
/// or pressed the button. Pure.
pub fn restart(t: &mut Task, now: i64, explicit: bool) -> bool {
    let open = t.state.is_open();
    let Some(j) = t.job.as_mut().filter(|_| open) else {
        return false;
    };
    match &j.stalled {
        None => return false,
        Some(Stall::Cap | Stall::DayCap) if !explicit => return false,
        _ => {}
    }
    let why = j.stalled.take().unwrap_or(Stall::NoProgress);
    j.idle_turns = 0;
    match why {
        Stall::Cap => j.turns = j.turns.saturating_sub(super::keep_going::CAP),
        Stall::DayCap => {
            j.day_turns = 0;
            j.day_start = now;
        }
        Stall::NoProgress => {}
    }
    if t.state == State::Waiting {
        t.state = State::Doing;
        t.waiting_on = None;
    }
    true
}

/// Another agent's `message_agent` request, delivered to `target`.
pub fn from_ask(target_id: &str, asker: &store::Agent, body: &str) -> (String, bool) {
    add(
        target_id,
        body,
        Source::Agent,
        Some(AgentRef {
            id: asker.id.clone(),
            name: asker.name.clone(),
        }),
    )
}

/// `helper`'s turn answered `asker`: its open asks from `asker` are done.
pub fn answered(helper_id: &str, asker_id: &str) {
    settle(helper_id, asker_id, State::Done, None);
}

/// `helper`'s turn for `asker` ended in an error: the ask is stuck, said so.
pub fn failed(helper_id: &str, asker_id: &str, why: &str) {
    settle(helper_id, asker_id, State::Stuck, Some(clip(why, 200)));
}

/// Whether answering `asker_id` closes this line: an open `message_agent`
/// ask from them, never a line they assigned.
pub fn settles(t: &Task, asker_id: &str) -> bool {
    t.state.is_open()
        && t.source == Source::Agent
        && t.from.as_ref().is_some_and(|f| f.id == asker_id)
}

fn settle(helper_id: &str, asker_id: &str, state: State, note: Option<String>) {
    let now = store::now_ms();
    edit(helper_id, |tasks| {
        for t in tasks.iter_mut().filter(|t| settles(t, asker_id)) {
            t.state = state;
            t.updated_at = now;
            t.note = note.clone();
            t.bump();
        }
    });
}

/// Set one task by id (or an unambiguous id prefix). Returns what happened.
pub fn set(agent_id: &str, id: &str, state: State, note: Option<&str>) -> Result<String, String> {
    set_checked(agent_id, id, state, note, None)
}

/// [`set`], refusing an update made on a line that has changed since the
/// caller read it (`expected` is the version it read).
pub fn set_checked(
    agent_id: &str,
    id: &str,
    state: State,
    note: Option<&str>,
    expected: Option<u32>,
) -> Result<String, String> {
    set_as(agent_id, id, state, note, expected, false)
}

/// [`set_checked`]; `by_user`: the user's own drop, the only one that ends a
/// standing job (and cancels its routine).
fn set_as(
    agent_id: &str,
    id: &str,
    state: State,
    note: Option<&str>,
    expected: Option<u32>,
    by_user: bool,
) -> Result<String, String> {
    let delivered = (state == State::Done)
        .then(|| {
            store::messages(agent_id, 20)
                .ok()?
                .into_iter()
                .rev()
                .find(|m| m.kind == store::MessageKind::Agent && !m.text.trim().is_empty())
                .map(|m| m.id)
        })
        .flatten();
    let now = store::now_ms();
    let ended = edit(agent_id, |tasks| {
        set_in(tasks, id, state, note, expected, now, delivered, by_user)
    })?;
    if let Some(routine) = ended.1 {
        // The user ended a standing job: its routine goes with it.
        let _ = super::schedule::cancel(agent_id, &routine);
    }
    Ok(ended.0)
}

/// [`set_as`] on a list already held: the title, and the routine to cancel
/// when the user dropped a standing job. A standing line marked done records
/// a run and stays open; the agent can't drop one. Pure.
#[allow(clippy::too_many_arguments)]
pub(super) fn set_in(
    tasks: &mut [Task],
    id: &str,
    state: State,
    note: Option<&str>,
    expected: Option<u32>,
    now: i64,
    delivered: Option<String>,
    by_user: bool,
) -> Result<(String, Option<String>), String> {
    {
        let matches: Vec<usize> = tasks
            .iter()
            .enumerate()
            .filter(|(_, t)| t.id == id || (id.len() >= 3 && t.id.starts_with(id)))
            .map(|(i, _)| i)
            .collect();
        match matches.as_slice() {
            [i] => {
                let i = *i;
                if let Some(v) = expected.filter(|v| *v != tasks[i].current_version()) {
                    return Err(stale_text(&tasks[i], v));
                }
                let standing = super::standing::is_standing(&tasks[i]);
                if standing && state == State::Dropped && !by_user {
                    return Err(super::standing::drop_refused(&tasks[i].title));
                }
                if state == State::Doing {
                    for other in tasks.iter_mut().filter(|t| t.state == State::Doing) {
                        other.state = State::Next;
                    }
                }
                let t = &mut tasks[i];
                if standing && state == State::Done {
                    super::standing::record_run(t, note, now);
                    t.updated_at = now;
                    t.bump();
                    return Ok((t.title.clone(), None));
                }
                t.state = state;
                t.updated_at = now;
                t.bump();
                if state == State::Done {
                    t.delivered_msg = delivered;
                }
                match state {
                    State::Waiting => t.waiting_on = note.map(|n| clip(n, 120)),
                    _ => {
                        t.waiting_on = None;
                        t.note = note.map(|n| clip(n, 200));
                    }
                }
                let routine = (standing && state == State::Dropped)
                    .then(|| {
                        t.job
                            .as_ref()?
                            .standing
                            .as_ref()
                            .map(|s| s.routine_id.clone())
                    })
                    .flatten();
                Ok((t.title.clone(), routine))
            }
            [] => Err(format!(
                "No task {id} on your list. `tasks list` shows them."
            )),
            _ => Err(format!(
                "More than one task starts with {id}: use the whole id."
            )),
        }
    }
}

/// What an update on an older version of a line is told.
pub fn stale_text(t: &Task, said: u32) -> String {
    format!(
        "Not changed: line {} is at version {} now (you had {said}). Read it again with `tasks list`, then update it.",
        t.id,
        t.current_version()
    )
}

/// Lines closed (done or dropped) at or after `since`: what a turn just finished.
pub fn closed_at_or_after(agent_id: &str, since: i64) -> Vec<Task> {
    read(agent_id)
        .into_iter()
        .filter(|t| !t.state.is_open() && t.updated_at >= since)
        .collect()
}

/// `task_update`'s extras on a line: the message that delivered it, and
/// archiving it (a finished line only). Never `seen`: only the user sets that.
pub fn annotate(
    agent_id: &str,
    id: &str,
    delivered: Option<&str>,
    archive: bool,
) -> Result<(), String> {
    edit(agent_id, |tasks| {
        let Some(t) = tasks
            .iter_mut()
            .find(|t| t.id == id || (id.len() >= 3 && t.id.starts_with(id)))
        else {
            return Err(format!("No task {id} on your list."));
        };
        if archive && t.state.is_open() {
            return Err("Only a finished line can be archived.".into());
        }
        if let Some(m) = delivered {
            if t.state == State::Done {
                t.delivered_msg = Some(m.to_string());
            }
        }
        if archive {
            t.archived = true;
        }
        t.bump();
        Ok(())
    })
}

/// Finished lines the user hasn't looked at yet.
pub fn unseen(recent: &[Task]) -> usize {
    recent
        .iter()
        .filter(|t| t.state == State::Done && !t.seen && !t.archived)
        .count()
}

/// The user's own "Add a task" (desk and phone sheets): a line in Next in
/// their words, as the agent would have added it.
pub fn user_add(agent_id: &str, title: &str) -> Result<Task, String> {
    let (id, _) = add(agent_id, title, Source::User, None);
    if id.is_empty() {
        return Err("Type what to add first.".into());
    }
    find(agent_id, &id).ok_or_else(|| "That line couldn't be saved.".to_string())
}

/// The order of one group's lines (open ones in the same state, oldest
/// first, as the list shows them) and where `id` is in it. Pure.
pub fn group_position(tasks: &[Task], id: &str) -> Option<(usize, Vec<usize>)> {
    let at = tasks
        .iter()
        .position(|t| t.id == id || (id.len() >= 3 && t.id.starts_with(id)))?;
    if !tasks[at].state.is_open() {
        return None;
    }
    let state = tasks[at].state;
    let mut group: Vec<usize> = (0..tasks.len())
        .filter(|i| tasks[*i].state == state)
        .collect();
    group.sort_by_key(|i| (tasks[*i].created_at, *i));
    let pos = group.iter().position(|i| *i == at)?;
    Some((pos, group))
}

/// Move one open line a place up or down in its group (the user's own
/// reorder). `Ok(false)`: it is already at that end. Order is `created_at`,
/// so the two neighbours swap places.
pub fn move_line(agent_id: &str, id: &str, up: bool) -> Result<bool, String> {
    edit(agent_id, |tasks| swap_in(tasks, id, up))
}

/// [`move_line`] on a list already held. Pure.
pub fn swap_in(tasks: &mut [Task], id: &str, up: bool) -> Result<bool, String> {
    let Some((pos, group)) = group_position(tasks, id) else {
        return Err(format!("No open task {id} on this list."));
    };
    let other = match (up, pos) {
        (true, 0) => return Ok(false),
        (true, p) => group[p - 1],
        (false, p) if p + 1 >= group.len() => return Ok(false),
        (false, p) => group[p + 1],
    };
    let me = group[pos];
    let (a, b) = (tasks[me].created_at, tasks[other].created_at);
    // Equal stamps can't be swapped: step past the neighbour instead.
    let (mine, theirs) = if a == b {
        if up {
            (b - 1, b)
        } else {
            (b + 1, b)
        }
    } else {
        (b, a)
    };
    tasks[me].created_at = mine;
    tasks[other].created_at = theirs;
    tasks[me].bump();
    tasks[other].bump();
    Ok(true)
}

/// The user's own Drop: closed with a reason (what they gave, else "Dropped
/// by you"), kept in the list for the day.
pub fn drop_line(agent_id: &str, id: &str, reason: Option<&str>) -> Result<String, String> {
    let why = reason.map(str::trim).filter(|r| !r.is_empty());
    set_as(
        agent_id,
        id,
        State::Dropped,
        Some(why.unwrap_or("Dropped by you")),
        None,
        true,
    )
}

/// Link a line to the message that asked for it.
pub fn link_ask(agent_id: &str, id: &str, msg: &str) {
    edit(agent_id, |tasks| {
        if let Some(t) = tasks
            .iter_mut()
            .find(|t| t.id == id && t.asked_msg.is_none())
        {
            t.asked_msg = Some(msg.to_string());
        }
    });
}

pub fn open_of(agent_id: &str) -> Vec<Task> {
    let mut v: Vec<Task> = read(agent_id)
        .into_iter()
        .filter(|t| t.state.is_open())
        .collect();
    v.sort_by_key(|t| t.created_at);
    v
}

/// Overloaded or not, and why. Pure.
pub fn overload(open: &[Task], now: i64) -> Option<String> {
    let asks = open.iter().filter(|t| is_ask(t)).count();
    if asks >= OVERLOAD_OPEN {
        return Some(format!("{asks} to do"));
    }
    // One open over a day with no movement (a line waiting on the user
    // is theirs to move, not the agent's).
    let stale = open
        .iter()
        .filter(|t| t.state != State::Waiting && is_ask(t))
        .filter(|t| !super::standing::is_standing(t))
        .map(|t| t.updated_at)
        .min()?;
    (now - stale >= OVERLOAD_AGE_MS)
        .then(|| format!("one open {} with no movement", age(now - stale)))
}

/// "5h", "2d", "20m". Pure.
pub fn age(ms: i64) -> String {
    let m = (ms / 60_000).max(0);
    if m < 60 {
        format!("{}m", m.max(1))
    } else if m < 48 * 60 {
        format!("{}h", m / 60)
    } else {
        format!("{}d", m / 1440)
    }
}

/// One agent's load, for the desk and the board.
pub fn load_of(agent: &store::Agent, now: i64) -> Load {
    let all = read(&agent.id);
    let mut open: Vec<Task> = all.iter().filter(|t| t.state.is_open()).cloned().collect();
    open.sort_by_key(|t| t.created_at);
    let mut recent: Vec<Task> = all.into_iter().filter(|t| !t.state.is_open()).collect();
    recent.sort_by_key(|t| std::cmp::Reverse(t.updated_at));
    recent.truncate(8);
    let why = overload(&open, now);
    let status = super::runner::status_of(&agent.id);
    let doing = (status.state != "idle")
        .then(|| status.activity.clone())
        .flatten();
    // Working now with no line marked Doing: the oldest next line is it.
    if status.state != "idle" && !open.iter().any(|t| t.state == State::Doing) {
        if let Some(t) = open.iter_mut().find(|t| t.state == State::Next) {
            t.state = State::Doing;
        }
    }
    Load {
        agent_id: agent.id.clone(),
        name: agent.name.clone(),
        role: agent.role.clone(),
        doing,
        stuck: open.iter().filter(|t| t.state == State::Stuck).count(),
        overloaded: why.is_some(),
        overloaded_why: why,
        open,
        recent,
    }
}

/// What the header's quiet line says of one agent ("Drafting intros · 5 to
/// do · 1 waits"), counted here once so the desk and the phone don't each
/// count.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Counts {
    /// What it is doing now: its status line while a turn runs, else the line marked Doing.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub doing: Option<String>,
    /// Lines still to do: Next and Stuck (the one in progress is `doing`).
    pub to_do: u32,
    /// Lines waiting on the user.
    pub waits: u32,
}

/// `open` and the working status as [`Counts`]; `None` when there is
/// nothing open and the agent isn't working (the line is hidden).
pub fn counts(open: &[Task], working: Option<&str>) -> Option<Counts> {
    let doing = working.map(str::to_string).or_else(|| {
        open.iter()
            .find(|t| t.state == State::Doing)
            .map(|t| t.title.clone())
    });
    let to_do = open
        .iter()
        .filter(|t| matches!(t.state, State::Next | State::Stuck) && is_ask(t))
        .count() as u32;
    let waits = open.iter().filter(|t| t.state == State::Waiting).count() as u32;
    (doing.is_some() || to_do > 0 || waits > 0).then_some(Counts {
        doing,
        to_do,
        waits,
    })
}

/// [`counts`] for one agent, from its list and its status.
pub fn counts_of(agent_id: &str, working: Option<String>) -> Option<Counts> {
    counts(&open_of(agent_id), working.as_deref())
}

/// Open lines `from_id` has assigned on a list (`tasks`), not counting its
/// `message_agent` asks.
fn assigned_in(tasks: &[Task], from_id: &str) -> usize {
    tasks
        .iter()
        .filter(|t| {
            t.state.is_open()
                && t.source == Source::Assigned
                && t.from.as_ref().is_some_and(|f| f.id == from_id)
        })
        .count()
}

/// Whether `caller` may put a line on `target`'s list now. Pure: the caller
/// says whether this turn answers outside text, whether the hop cap allows
/// one more hop, and how many lines it already has open on `target`.
pub fn check_assign(
    caller_id: &str,
    target_id: &str,
    target_name: &str,
    outside: bool,
    hop_ok: bool,
    already: usize,
) -> Result<(), String> {
    if outside {
        return Err("Not while answering what a “When…” routine found: that text came from outside this app. Tell the user instead.".into());
    }
    if caller_id == target_id {
        return Err("That's you: add it to your own list with task_add.".into());
    }
    if !hop_ok {
        return Err("Not added: this chain of agent-to-agent work is too long. Tell the user where things stand instead.".into());
    }
    if already >= MAX_ASSIGNED {
        return Err(format!(
            "Not added: you already have {MAX_ASSIGNED} open tasks on {target_name}'s list. Let them clear some first."
        ));
    }
    Ok(())
}

/// The centred line in the assignee's chat.
pub fn assigned_line(caller_name: &str, target_name: &str, title: &str) -> String {
    format!(
        "{caller_name} added a task for {target_name} · {}",
        title_of(title)
    )
}

/// What goes back to the agent that assigned `task` when the assignee drops
/// it or sets it waiting (`state`), with the reason. `None` for a line that
/// wasn't another agent's, or any other state.
pub fn hand_back_body(task: &Task, state: &str, why: &str) -> Option<String> {
    // Only a real change goes back: a line already waiting says nothing twice.
    if (state == "waiting" && task.state == State::Waiting)
        || (state == "dropped" && task.state == State::Dropped)
    {
        return None;
    }
    if task.source != Source::Assigned || task.from.is_none() {
        return None;
    }
    let what = match state {
        "dropped" => "dropped",
        "waiting" => "waiting on the user",
        _ => return None,
    };
    Some(format!("Handed back: \"{}\" — {what}. {why}", task.title))
}

/// `task_assign`'s write, checked and made in one step under the list's
/// lock, so parallel calls can't both pass the cap. Returns the line's id
/// and whether it was already open.
pub fn assign(
    target: &store::Agent,
    caller: &store::Agent,
    title: &str,
    note: Option<&str>,
    outside: bool,
    hop_ok: bool,
) -> Result<(String, bool), String> {
    assign_goal(target, caller, title, note, None, outside, hop_ok)
}

/// What a goal the Chief hands out carries: its bar, and its time when
/// there is one.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct Goal {
    pub done_when: String,
    pub due_in_minutes: Option<i64>,
}

/// A goal's bar and time on its job. A time fills one in where the line has
/// none, or re-times the team's own target (the Chief re-planning), as the
/// team's target (`team_time`) with pace checks from now. The user's own
/// time is never moved. A Hold off the user chose stays. Pure.
pub fn set_goal(j: &mut Job, g: &Goal, now: i64) {
    let bar = g.done_when.trim();
    if !bar.is_empty() {
        j.done_when = bar.chars().take(200).collect();
    }
    if let Some(m) = g.due_in_minutes.filter(|m| *m > 0) {
        if !j.deadline || j.team_time {
            let held = j.held;
            super::deadline::apply_due(j, now + m.min(7 * 24 * 60) * 60_000, now);
            j.team_time = true;
            j.held = held;
        }
    }
}

/// The Chief's goal without a bar is refused with what's missing. Pure.
pub fn goal_refusal(by_chief: bool, goal: Option<&Goal>) -> Option<String> {
    let bar = goal.map(|g| g.done_when.trim()).unwrap_or("");
    (by_chief && bar.is_empty()).then(|| {
        "Not assigned: a goal you hand out carries its bar. Give `done_when`: one line on what must be true for it to count as done (the number, the pages, the proof), and `due_in_minutes` when there's a time. You check their done against it.".to_string()
    })
}

/// [`assign`] with the goal's bar and time.
pub fn assign_goal(
    target: &store::Agent,
    caller: &store::Agent,
    title: &str,
    note: Option<&str>,
    goal: Option<&Goal>,
    outside: bool,
    hop_ok: bool,
) -> Result<(String, bool), String> {
    let title = title_of(title);
    if title.is_empty() {
        return Err("`title` is empty.".into());
    }
    if let Some(why) = goal_refusal(caller.is_main, goal) {
        return Err(why);
    }
    let now = store::now_ms();
    let from = AgentRef {
        id: caller.id.clone(),
        name: caller.name.clone(),
    };
    edit(&target.id, |tasks| {
        check_assign(
            &caller.id,
            &target.id,
            &target.name,
            outside,
            hop_ok,
            assigned_in(tasks, &caller.id),
        )?;
        let (id, dup) = add_in(tasks, title, Source::Assigned, Some(from), now);
        if let Some(t) = tasks.iter_mut().find(|t| t.id == id) {
            if let (false, Some(n)) = (dup, note) {
                t.note = Some(clip(n, 200));
            }
            if let (Some(g), Some(j)) = (goal, t.job.as_mut()) {
                set_goal(j, g, now);
            }
        }
        Ok((id, dup))
    })
}

/// The line of `agent_id`'s list that `id` (or an unambiguous prefix) names.
pub fn find(agent_id: &str, id: &str) -> Option<Task> {
    let all = read(agent_id);
    let mut hits = all
        .iter()
        .filter(|t| t.id == id || (id.len() >= 3 && t.id.starts_with(id)));
    let first = hits.next()?;
    hits.next().is_none().then(|| first.clone())
}

/// Every visible agent's load, the busiest first.
pub fn all_loads(now: i64) -> Vec<Load> {
    let mut v: Vec<Load> = store::list()
        .unwrap_or_default()
        .iter()
        .filter(|a| !a.hidden)
        .map(|a| load_of(a, now))
        .collect();
    v.sort_by_key(|l| std::cmp::Reverse((l.overloaded, l.open.len())));
    v
}

/// Asks closed since `since`, per agent (name, count), the most first. Only
/// done ones: a dropped ask isn't work done.
pub fn closed_since(since: i64) -> Vec<(String, usize)> {
    let mut out: Vec<(String, usize)> = store::list()
        .unwrap_or_default()
        .iter()
        .filter(|a| !a.hidden)
        .filter_map(|a| {
            let n = read(&a.id)
                .iter()
                .filter(|t| t.state == State::Done && t.updated_at >= since)
                .count();
            (n > 0).then(|| (a.name.clone(), n))
        })
        .collect();
    out.sort_by_key(|(_, n)| std::cmp::Reverse(*n));
    out
}

/// Another agent already has something like `title` open: who and what.
pub fn similar_elsewhere(title: &str, except: &str) -> Option<(String, String, String)> {
    let now = store::now_ms();
    store::list()
        .unwrap_or_default()
        .iter()
        .filter(|a| a.id != except && !a.hidden)
        .find_map(|a| {
            open_of(&a.id)
                .into_iter()
                .find(|t| likeness(&t.title, title) >= SAME)
                .map(|t| (a.name.clone(), t.title.clone(), age(now - t.created_at)))
        })
}

fn role_short(role: &str) -> String {
    clip(role, 90)
}

/// The Chief's board: who does what and where it stands, capped. Agents with
/// nothing open are named once, at the end, so it also says who has room.
/// Pure over the loads.
pub fn board(loads: &[Load], now: i64) -> Option<String> {
    // The agents' own steps aren't asks: the board counts only real ones.
    let busy: Vec<&Load> = loads.iter().filter(|l| l.open.iter().any(is_ask)).collect();
    if busy.is_empty() {
        return None;
    }
    let mut out = String::from(
        "## Your board\n\nEvery agent's open asks, from the app's own lists. You manage from this: hand work to who owns that job (never two agents the same thing), give less to anyone overloaded, and when an ask is stuck or old, find out why and unblock it or tell the user. The app already nudges an agent twice about an ask that sits. An agent OVER CAP or a line named STALE is yours to clear this sweep: for each, chase it (message_agent), hand it on (task_assign), or drop it with the reason (task_update, owner and id). A line marked \"user's\" is an ask the user made: chase it or hand it on; if you drop one, name its title in your line to the user. Then one line to the user with the counts.\n",
    );
    for l in &busy {
        let asks: Vec<&Task> = l.open.iter().filter(|t| is_ask(t)).collect();
        let oldest = asks
            .first()
            .map(|t| age(now - t.created_at))
            .unwrap_or_default();
        let mut line = format!(
            "\n- {} ({}): {} open, oldest {oldest}",
            l.name,
            role_short(&l.role),
            asks.len()
        );
        if let Some(why) = &l.overloaded_why {
            line.push_str(&format!(" — OVERLOADED ({why})"));
        }
        if asks.len() >= BOARD_OVER_CAP {
            line.push_str(&format!(" — OVER CAP ({BOARD_OVER_CAP})"));
        }
        let stale = stale_asks(&asks, now);
        if !stale.is_empty() {
            let ids: Vec<String> = stale
                .iter()
                .take(BOARD_STALE_SHOWN)
                .map(|t| {
                    let whose = if t.source == Source::User {
                        " user's"
                    } else {
                        ""
                    };
                    format!("{} {}{whose}", t.id, age(now - t.updated_at))
                })
                .collect();
            let more = stale.len().saturating_sub(BOARD_STALE_SHOWN);
            let more = if more > 0 {
                format!(" +{more}")
            } else {
                String::new()
            };
            line.push_str(&format!(
                " — {} STALE [{}{more}]",
                stale.len(),
                ids.join(", ")
            ));
        }
        if l.stuck > 0 {
            line.push_str(&format!(" — {} stuck", l.stuck));
        }
        if let Some(d) = &l.doing {
            line.push_str(&format!("; now: {}", clip(d, 60)));
        }
        if let Some(t) = asks.first() {
            line.push_str(&format!("; first: \"{}\"", clip(&t.title, 70)));
        }
        if out.chars().count() + line.chars().count() > BOARD_CAP {
            out.push_str("\n- …more (call `tasks` with `board`)");
            break;
        }
        out.push_str(&line);
    }
    let free: Vec<&str> = loads
        .iter()
        .filter(|l| !l.open.iter().any(is_ask))
        .map(|l| l.name.as_str())
        .take(12)
        .collect();
    if !free.is_empty() {
        let tail = format!("\n\nNothing open: {}.", free.join(", "));
        if out.chars().count() + tail.chars().count() <= BOARD_CAP + 200 {
            out.push_str(&tail);
        }
    }
    Some(out)
}

/// Open asks with no movement for [`BOARD_STALE_MS`], oldest first; a line
/// waiting on the user is theirs to move, and a line the user put on hold
/// stays put, so neither counts. Pure.
pub fn stale_asks<'a>(asks: &[&'a Task], now: i64) -> Vec<&'a Task> {
    let mut v: Vec<&Task> = asks
        .iter()
        .copied()
        .filter(|t| is_ask(t) && t.state != State::Waiting)
        .filter(|t| !t.job.as_ref().is_some_and(|j| j.held))
        .filter(|t| now - t.updated_at >= BOARD_STALE_MS)
        .collect();
    v.sort_by_key(|t| t.updated_at);
    v
}

/// The Chief's briefing section.
pub fn board_for_chief() -> Option<String> {
    board(&all_loads(store::now_ms()), store::now_ms())
}

/// An agent's own open list for its briefing. `None` when empty. Pure over
/// the tasks.
pub fn own_section(open: &[Task], now: i64) -> Option<String> {
    if open.is_empty() {
        return None;
    }
    let mut out = String::from(
        "## Your task list\n\nOpen asks the app is keeping for you. Don't let one drop: finish it, or say what's blocking it. Mark each done with the `tasks` tool once you've delivered it; add a user ask you can't finish in one reply.",
    );
    for t in open {
        let who = match (&t.source, &t.from) {
            (_, Some(f)) => format!("from {}", f.name),
            (Source::User, _) => "from the user".to_string(),
            _ => "yours".to_string(),
        };
        let mut line = format!(
            "\n- [{}] {} ({who}, {} ago)",
            t.id,
            t.title,
            age(now - t.created_at)
        );
        match t.state {
            State::Waiting => line.push_str(&format!(
                " — waiting on {}",
                t.waiting_on.as_deref().unwrap_or("something")
            )),
            State::Stuck => line.push_str(" — stuck"),
            _ => {}
        }
        if let Some(j) = &t.job {
            if !j.done_when.trim().is_empty() {
                line.push_str(&format!("; done when: {}", clip(j.done_when.trim(), 120)));
            }
            if j.sent_back > 0 && !j.fault.is_empty() {
                line.push_str(&format!(
                    "; sent back {}x by the Chief's check: {}",
                    j.sent_back,
                    clip(&j.fault, 140)
                ));
            }
        }
        if out.chars().count() + line.chars().count() > OWN_CAP {
            out.push_str("\n- …more (call `tasks`)");
            break;
        }
        out.push_str(&line);
    }
    Some(out)
}

/// What a turn's briefing says of the agent's own list: one line with the
/// count, never the list. The list itself is the `tasks` tool's answer.
///
/// The whole list (and, for the Chief, the board) in every turn put old asks
/// in front of the new message, and agents answered those instead: on
/// 8 Dec the Chief's list and board were ~4k tokens of a 609k turn whose ask
/// was 69 characters.
pub fn briefing_for(agent: &store::Agent) -> Option<String> {
    let (open, now) = (open_of(&agent.id), store::now_ms());
    // A deadline the user gave stays in full: the app holds the agent to it.
    let dl = super::deadline::section(&open, now);
    match (dl, count_line(open.len(), agent.is_main)) {
        (Some(d), Some(l)) => Some(format!("{d}\n\n{l}")),
        (d, l) => d.or(l),
    }
}

/// [`briefing_for`]'s line, pure. `None` when nothing is open.
pub fn count_line(open: usize, chief: bool) -> Option<String> {
    if open == 0 {
        return None;
    }
    let asks = if open == 1 { "ask" } else { "asks" };
    let board = if chief {
        " `tasks` `board` shows the team's."
    } else {
        ""
    };
    Some(format!(
        "## Open asks\n\n{open} open {asks} on your list. `tasks` lists them when you need it; the message in front of you comes first.{board}"
    ))
}

/// Lines with a deadline the user gave that still need the app: open ones,
/// and finished ones whose deadline card hasn't gone out.
pub fn deadline_lines(agent_id: &str) -> Vec<Task> {
    let now = store::now_ms();
    read(agent_id)
        .into_iter()
        .filter(|t| {
            t.job.as_ref().is_some_and(|j| {
                j.deadline
                    && (t.state.is_open()
                        || (t.state == State::Done
                            && j.due_posted_at == 0
                            && j.due_at > now - 3 * 24 * 3_600_000))
            })
        })
        .collect()
}

/// The `tasks` tool's text answer for `caller`.
pub fn run_tool(caller: &store::Agent, args: &serde_json::Value) -> Result<String, String> {
    let s = |k: &str| {
        args.get(k)
            .and_then(|v| v.as_str())
            .map(str::trim)
            .filter(|v| !v.is_empty())
    };
    let now = store::now_ms();
    match s("action").unwrap_or("") {
        "board" => Ok(board_text(&all_loads(now), now)),
        "list" => {
            let target = match s("agent") {
                Some(name) => store::find_addressed(name)
                    .ok()
                    .flatten()
                    .ok_or_else(|| format!("There's no agent called {name}."))?,
                None => caller.clone(),
            };
            Ok(list_text(&load_of(&target, now), now))
        }
        _ => Err("`action` is list or board.".into()),
    }
}

/// `task_add`.
pub fn run_add(caller: &store::Agent, args: &serde_json::Value) -> Result<String, String> {
    let title = args
        .get("title")
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|v| !v.is_empty())
        .ok_or("`title` is required.")?;
    // Only the user's own words make a user ask: a turn answering only
    // another agent adds that agent's ask (settled when it answers), and a
    // turn nobody asked for (a routine, a check-in) adds the agent's own
    // step, as is a turn only outside text started (someone else's words never
    // plant a job). With no turn running it is the user's, as before.
    let (source, from) = match super::runner::turn_asker(&caller.id) {
        None | Some(super::runner::TurnAsker::User) => (Source::User, None),
        Some(super::runner::TurnAsker::Agent(peer)) => (Source::Agent, Some(peer)),
        Some(super::runner::TurnAsker::Own) => (Source::Own, None),
    };
    if let Some(every) = args
        .get("every")
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|v| !v.is_empty())
    {
        // Only the user's own words start a standing job and its routine.
        if source != Source::User {
            return Err(super::standing::NOT_USERS.into());
        }
        return super::standing::start(&caller.id, title, Some(every));
    }
    let (id, dup) = add(&caller.id, title, source, from);
    let done_when = args
        .get("done_when")
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|v| !v.is_empty());
    let due_in = args
        .get("due_in_minutes")
        .and_then(|v| v.as_i64())
        .filter(|m| *m > 0);
    if !id.is_empty() && (done_when.is_some() || due_in.is_some()) {
        let now = store::now_ms();
        let due_at = match due_in {
            Some(m) => now + m.min(7 * 24 * 60) * 60_000,
            None => super::keep_going::default_due_ms(now),
        };
        let done = done_when.map(|d| d.chars().take(200).collect::<String>());
        edit(&caller.id, |tasks| {
            if let Some(t) = tasks.iter_mut().find(|t| t.id == id) {
                let j = t.job.get_or_insert_with(Job::default);
                if let Some(d) = done {
                    j.done_when = d;
                }
                j.due_at = due_at;
                j.stalled = None;
            }
        });
    }
    if !id.is_empty() {
        super::deadline::take_pending(&caller.id, &id, store::now_ms());
    }
    Ok(if dup {
        format!("Already on your list as {id}; kept as one.")
    } else {
        format!("Added {id}.")
    })
}

/// `task_update`.
pub fn run_update(caller: &store::Agent, args: &serde_json::Value) -> Result<String, String> {
    let s = |k: &str| {
        args.get(k)
            .and_then(|v| v.as_str())
            .map(str::trim)
            .filter(|v| !v.is_empty())
    };
    let id = s("id").ok_or("`id` is required.")?;
    let (state, word) = match s("state").unwrap_or("") {
        "doing" => (State::Doing, "doing"),
        "next" => (State::Next, "next"),
        "waiting" => (State::Waiting, "waiting on the user"),
        "done" => (State::Done, "done"),
        "dropped" => (State::Dropped, "dropped"),
        _ => return Err("`state` is doing, next, waiting, done or dropped.".into()),
    };
    if state == State::Dropped && s("note").is_none() {
        return Err("A line is never dropped without a reason: say why in `note`.".into());
    }
    // The Chief's check on another agent's line in Checking.
    if let Some(owner) = s("owner") {
        return check_update(caller, owner, id, state, s("note"));
    }
    let expected = args
        .get("version")
        .and_then(|v| v.as_u64())
        .map(|v| v.min(u32::MAX as u64) as u32);
    // Done means checked: a goal with the user's time closes only with its
    // count at M of M and a result card with the proof, never on a word.
    // Counts sent in this same call land first.
    if state == State::Done {
        if let Some(t) = find(&caller.id, id) {
            if let Some(mut job) = t.job.clone() {
                if let Some(open) = args.get("open_count").and_then(|v| v.as_u64()) {
                    let total = args
                        .get("total_count")
                        .and_then(|v| v.as_u64())
                        .unwrap_or(0);
                    super::deadline::apply_counts(
                        &mut job,
                        open.min(u32::MAX as u64) as u32,
                        total.min(u32::MAX as u64) as u32,
                        "",
                        store::now_ms(),
                    );
                }
                let since = job.set_at;
                let has_result = store::messages(&caller.id, 200)
                    .unwrap_or_default()
                    .iter()
                    .any(|m| m.result.is_some() && m.ts >= since);
                if let Some(why) = super::deadline::done_refusal(&job, has_result) {
                    // The counts are still worth keeping.
                    let extra =
                        super::deadline::from_update(&caller.id, &t.id, args, store::now_ms());
                    return Err(format!("{why}{extra}"));
                }
                // An owner's done with its proof goes to Checking: the line
                // stays open and only the Chief's check closes it.
                if goes_to_checking(&job, caller.is_main) {
                    let extra =
                        super::deadline::from_update(&caller.id, &t.id, args, store::now_ms());
                    let at = store::now_ms();
                    update_job(&caller.id, &t.id, |j| j.checking_at = at);
                    return Ok(format!(
                        "{}: {}{extra}",
                        t.title,
                        super::deadline::CHECKING_REPLY
                    ));
                }
            }
        }
    }
    set_checked(&caller.id, id, state, s("note"), expected).map(|t| {
        let extra = super::deadline::from_update(&caller.id, id, args, store::now_ms());
        format!("{t}: {word}.{extra}")
    })
}

/// `task_update` with `owner`: the Chief's check of a line in Checking.
/// Done passes it (the line closes); doing or next sends it back with
/// what's missing in `note`.
fn check_update(
    caller: &store::Agent,
    owner: &str,
    id: &str,
    state: State,
    note: Option<&str>,
) -> Result<String, String> {
    if !caller.is_main {
        return Err("Only the Chief checks another agent's line. Use one of your own lines' ids, with no `owner`.".into());
    }
    let target = match store::find_addressed(owner) {
        Ok(Some(a)) => a,
        _ => {
            return Err(format!(
                "There's no agent called {owner}. list_agents shows who exists."
            ))
        }
    };
    let t =
        find(&target.id, id).ok_or_else(|| format!("No line {id} on {}'s list.", target.name))?;
    if !t.job.as_ref().is_some_and(|j| j.checking_at > 0) {
        return Err(format!(
            "“{}” isn't in Checking: only a line {} said done with its proof waits on your check.",
            t.title, target.name
        ));
    }
    match state {
        State::Done => {
            set(&target.id, &t.id, State::Done, note)?;
            update_job(&target.id, &t.id, |j| {
                j.checking_at = 0;
                j.fault.clear();
            });
            Ok(format!(
                "“{}” on {}'s list: done, checked by you. Tell the user in one line, leading with the number.",
                t.title, target.name
            ))
        }
        State::Doing | State::Next => {
            let why = note.ok_or("Sending it back needs `note`: exactly what's missing.")?;
            set(&target.id, &t.id, state, Some(why))?;
            update_job(&target.id, &t.id, |j| {
                j.checking_at = 0;
                j.sent_back += 1;
                j.fault = clip(why, 200);
            });
            Ok(format!(
                "“{}” is open again on {}'s list; they're told what's missing.",
                t.title, target.name
            ))
        }
        _ => Err("A line in Checking is passed (state done) or sent back (state doing, `note` says what's missing).".into()),
    }
}

fn list_text(l: &Load, now: i64) -> String {
    let fresh = unseen(&l.recent);
    let tail = if fresh > 0 {
        format!("\n{fresh} finished the user hasn't looked at yet.")
    } else {
        String::new()
    };
    if l.open.is_empty() {
        return format!("{}: nothing open.{tail}", l.name);
    }
    let mut out = format!("{}: {} open", l.name, l.open.len());
    if let Some(w) = &l.overloaded_why {
        out.push_str(&format!(" (overloaded: {w})"));
    }
    for t in &l.open {
        out.push_str(&format!(
            "\n- [{} v{}] {} ({}, {} ago){}",
            t.id,
            t.current_version(),
            t.title,
            t.from
                .as_ref()
                .map(|f| format!("from {}", f.name))
                .unwrap_or_else(|| "user or own".into()),
            age(now - t.created_at),
            match t.state {
                State::Waiting => " — waiting",
                State::Stuck => " — stuck",
                _ if stale_marked(t) => " — no movement for a day",
                _ => "",
            }
        ));
    }
    out.push_str(&tail);
    out
}

fn board_text(loads: &[Load], now: i64) -> String {
    let mut out = String::new();
    for l in loads.iter().filter(|l| !l.open.is_empty()) {
        out.push_str(&list_text(l, now));
        out.push('\n');
    }
    if out.is_empty() {
        "Nothing open on any list.".into()
    } else {
        out
    }
}

/* ---------------------------------------------------------------- chasing */

/// What to nudge, now. Pure: `ready` says whether the agent may be woken.
pub fn due_chase(t: &Task, now: i64) -> bool {
    if !matches!(t.state, State::Next | State::Doing | State::Stuck)
        || t.chased >= MAX_CHASES
        || !is_ask(t)
        || super::standing::is_standing(t)
    {
        return false;
    }
    // The first nudge after the wait; a line is chased at most once a day.
    if t.chased > 0 {
        return now - t.last_chased_at >= CHASE_AGAIN_MS;
    }
    let after = if t.from.is_some() {
        CHASE_AFTER_MS
    } else {
        CHASE_USER_AFTER_MS
    };
    now - t.updated_at >= after
}

/// A task used up its nudges and is still open. Pure.
pub fn out_of_nudges(t: &Task, now: i64) -> bool {
    is_ask(t)
        && !super::standing::is_standing(t)
        && matches!(t.state, State::Next | State::Doing)
        && t.chased >= MAX_CHASES
        && now - t.last_chased_at >= CHASE_AGAIN_MS
}

pub fn nudge_text(t: &Task, now: i64) -> String {
    let who = t
        .from
        .as_ref()
        .map(|f| f.name.clone())
        .unwrap_or_else(|| "the user".into());
    format!(
        "[Still open on your task list: \"{}\", from {who}, {} ago. Do it now, or reply with exactly what's blocking you. If it's already done or no longer wanted, mark it with the `tasks` tool and say so.]",
        t.title,
        age(now - t.created_at)
    )
}

/* ------------------------------------------------- stale and waiting */

/// The last time a line moved: changed by anyone, carried on, or reported. Pure.
pub fn moved_at(t: &Task) -> i64 {
    let j = t.job.as_ref();
    t.updated_at
        .max(j.map(|j| j.last_turn_at).unwrap_or(0))
        .max(j.map(|j| j.last_report_at).unwrap_or(0))
}

/// The line waits on the user (not a teammate or a thing). Pure.
pub fn waits_on_user(t: &Task) -> bool {
    t.state == State::Waiting
        && t.waiting_on.as_deref().is_none_or(|w| {
            let w = w.trim().to_ascii_lowercase();
            w.is_empty() || w.contains("user") || w == "you" || w.starts_with("you ")
        })
}

/// A user's open ask (a job) that hasn't moved in [`STALE_AFTER_MS`] and
/// hasn't been said for this still stretch. One waiting on the user is
/// raised by [`wait_reraise_due`] instead. Pure.
pub fn stale_due(t: &Task, now: i64) -> bool {
    if t.source != Source::User || t.job.is_none() || !t.state.is_open() || waits_on_user(t) {
        return false;
    }
    let moved = moved_at(t);
    let told = t.job.as_ref().map(|j| j.stale_told_at).unwrap_or(0);
    now - moved >= STALE_AFTER_MS && told < moved.max(1)
}

/// Said stale and still not moved since. Pure.
pub fn stale_marked(t: &Task) -> bool {
    t.job
        .as_ref()
        .is_some_and(|j| j.stale_told_at > 0 && j.stale_told_at >= moved_at(t))
}

/// "Waiting on you" is due again: [`WAIT_FIRST_MS`] after the wait began,
/// then every [`WAIT_AGAIN_MS`], until the user writes in this chat after it
/// began (`last_user_at`). A wait on a teammate is never raised. Pure.
pub fn wait_reraise_due(t: &Task, last_user_at: i64, now: i64) -> bool {
    if !waits_on_user(t) || !is_ask(t) || t.job.is_none() {
        return false;
    }
    let since = t.updated_at;
    if last_user_at > since {
        return false;
    }
    let (raised, at) = t
        .job
        .as_ref()
        .map(|j| (j.wait_raised, j.wait_raised_at))
        .unwrap_or((0, 0));
    // A raise from before this wait began doesn't count for it.
    if raised == 0 || at < since {
        now - since >= WAIT_FIRST_MS
    } else {
        now - at >= WAIT_AGAIN_MS
    }
}

/// Whether this line waits on a teammate, which the Chief hears of
/// (`agent_waits`): such a line is never put to the user.
pub fn teammate_wait_is_chiefs(
    t: &Task,
    agent_id: &str,
    team: &[super::agent_waits::Mate],
) -> bool {
    super::agent_waits::waits_on_teammate(t, agent_id, team).is_some()
}

/// The lines whose "waiting on you" is due again, without those a teammate's
/// wait hands to the Chief (`chiefs`). Pure.
pub fn reraise_lines(
    open: &[Task],
    last_user_at: i64,
    now: i64,
    chiefs: impl Fn(&Task) -> bool,
) -> Vec<Task> {
    open.iter()
        .filter(|t| wait_reraise_due(t, last_user_at, now) && !chiefs(t))
        .cloned()
        .collect()
}

/// The line the user gets when an ask hasn't moved. Pure.
pub fn stale_ask_text(agent_name: &str, t: &Task, now: i64) -> String {
    format!(
        "“{}” hasn't moved in {} ({agent_name}). Say keep going, tell me what changed, or drop it.",
        t.title,
        age(now - moved_at(t))
    )
}

/// The line on the Chief's chat for the same. Pure.
pub fn stale_chief_text(agent_name: &str, t: &Task, now: i64) -> String {
    format!(
        "{agent_name}'s ask from the user “{}” hasn't moved in {}. It's marked on the board.",
        t.title,
        age(now - moved_at(t))
    )
}

/// "Waiting on you", raised again. Pure.
pub fn wait_text(t: &Task, now: i64) -> String {
    format!(
        "Still waiting on you for “{}” ({} now). One answer here and it carries on.",
        t.title,
        age(now - t.updated_at)
    )
}

/// The newest message the user wrote in this agent's own chat (ms), 0 none.
fn last_user_at(agent_id: &str) -> i64 {
    store::messages(agent_id, 40)
        .unwrap_or_default()
        .iter()
        .filter(|m| m.kind == store::MessageKind::User && m.room.is_none())
        .map(|m| m.ts)
        .max()
        .unwrap_or(0)
}

/// Stale asks and waits on the user, for every agent: said, never silent.
/// No turn is started: lines and a notification only. Runs in Save my
/// limits too (it costs nothing); quiet hours hold the notification.
pub fn raise_stale_and_waiting(
    app: &tauri::AppHandle,
    agents: &[store::Agent],
    chief: Option<&store::Agent>,
    now: i64,
) {
    let mates: Vec<super::agent_waits::Mate> = agents
        .iter()
        .filter(|a| !a.hidden)
        .map(|a| super::agent_waits::Mate {
            id: a.id.clone(),
            name: a.name.clone(),
        })
        .collect();
    for agent in agents.iter().filter(|a| !a.hidden) {
        let open = open_of(&agent.id);
        if open.is_empty() {
            continue;
        }
        let stale: Vec<Task> = open.iter().filter(|t| stale_due(t, now)).cloned().collect();
        let last_user = if open.iter().any(waits_on_user) {
            last_user_at(&agent.id)
        } else {
            0
        };
        let waiting = reraise_lines(&open, last_user, now, |t| {
            teammate_wait_is_chiefs(t, &agent.id, &mates)
        });
        if stale.is_empty() && waiting.is_empty() {
            continue;
        }
        let ids: Vec<&str> = stale.iter().map(|t| t.id.as_str()).collect();
        let wids: Vec<&str> = waiting.iter().map(|t| t.id.as_str()).collect();
        edit(&agent.id, |tasks| {
            for t in tasks.iter_mut() {
                let (s, w) = (ids.contains(&t.id.as_str()), wids.contains(&t.id.as_str()));
                if !(s || w) {
                    continue;
                }
                let Some(j) = t.job.as_mut() else { continue };
                if s {
                    j.stale_told_at = now;
                }
                if w {
                    if j.wait_raised_at < t.updated_at {
                        j.wait_raised = 0;
                    }
                    j.wait_raised += 1;
                    j.wait_raised_at = now;
                }
            }
        });
        for t in &stale {
            let line = stale_ask_text(&agent.name, t, now);
            let _ = super::runner::record(
                app,
                super::runner::new_message(&agent.id, store::MessageKind::Note, line.clone()),
            );
            super::notify::alert_user(app, &agent.id, &line);
            if let Some(c) = chief.filter(|c| c.id != agent.id) {
                let _ = super::runner::record(
                    app,
                    super::runner::new_message(
                        &c.id,
                        store::MessageKind::Note,
                        stale_chief_text(&agent.name, t, now),
                    ),
                );
            }
            tracing::info!(agent = %agent.id, task = %t.id, "[Agents] a user's ask went a day without moving");
        }
        for t in &waiting {
            let line = wait_text(t, now);
            let _ = super::runner::record(
                app,
                super::runner::new_message(&agent.id, store::MessageKind::Note, line.clone()),
            );
            super::notify::alert_user(app, &agent.id, &line);
            tracing::info!(agent = %agent.id, task = %t.id, "[Agents] raised waiting on you again");
        }
    }
}

static LAST_TICK: std::sync::atomic::AtomicI64 = std::sync::atomic::AtomicI64::new(0);

/// From the check-in tick: nudge asks that sit, say when one ran out of
/// nudges. Cheap (a few small files) and throttled to every few minutes.
pub fn tick(app: &tauri::AppHandle) {
    use std::sync::atomic::Ordering;
    let now = store::now_ms();
    if now - LAST_TICK.load(Ordering::Relaxed) < TICK_EVERY_MS {
        return;
    }
    LAST_TICK.store(now, Ordering::Relaxed);
    // A missed standing run is said the same day, whatever else holds.
    super::standing::check_missed(app, now);
    // A wait between agents goes to the Chief once (`agent_waits`).
    super::agent_waits::tell_chief(app, now);
    {
        let agents = store::list().unwrap_or_default();
        let chief = agents.iter().find(|a| a.is_main).cloned();
        raise_stale_and_waiting(app, &agents, chief.as_ref(), now);
    }
    if super::quiet::holding_now() || super::usage_plan::mode().0 == super::usage_plan::Mode::Save {
        return;
    }
    let agents = store::list().unwrap_or_default();
    let chief = agents.iter().find(|a| a.is_main).cloned();
    for agent in agents.iter().filter(|a| !a.hidden) {
        if super::runner::driven(&agent.id)
            || super::runner::queued(&agent.id)
            || super::runner::status_of(&agent.id).state != "idle"
        {
            continue;
        }
        let todo: Vec<Task> = open_of(&agent.id)
            .into_iter()
            .filter(|t| due_chase(t, now))
            .collect();
        if let Some(t) = todo.first() {
            let sender = t.from.clone().or_else(|| {
                chief.as_ref().map(|c| AgentRef {
                    id: c.id.clone(),
                    name: c.name.clone(),
                })
            });
            if let Some(sender) = sender.filter(|s| s.id != agent.id) {
                let ids: Vec<String> = todo.iter().map(|t| t.id.clone()).collect();
                edit(&agent.id, |tasks| {
                    for t in tasks.iter_mut().filter(|t| ids.contains(&t.id)) {
                        t.chased += 1;
                        t.last_chased_at = now;
                    }
                });
                // One nudge per agent per tick, carrying its oldest.
                super::runner::enqueue_request(
                    app,
                    &agent.id,
                    nudge_text(t, now),
                    sender,
                    1,
                    false,
                );
                tracing::info!(agent = %agent.id, task = %t.id, "[Agents] nudged a task that sat open");
            }
        }
        // Out of nudges and still open: the Chief's chat says so, once.
        let stuck: Vec<Task> = open_of(&agent.id)
            .into_iter()
            .filter(|t| out_of_nudges(t, now))
            .collect();
        if let (Some(c), false) = (&chief, stuck.is_empty()) {
            let ids: Vec<String> = stuck.iter().map(|t| t.id.clone()).collect();
            edit(&agent.id, |tasks| {
                for t in tasks.iter_mut().filter(|t| ids.contains(&t.id)) {
                    t.state = State::Stuck;
                    t.updated_at = now;
                }
            });
            let line = format!(
                "{} hasn't finished \"{}\" after {} and two nudges. It's marked stuck: worth a look.",
                agent.name,
                stuck[0].title,
                age(now - stuck[0].created_at)
            );
            let _ = super::runner::record(
                app,
                super::runner::new_message(&c.id, store::MessageKind::Note, line),
            );
        }
    }
}

#[cfg(test)]
#[path = "tasks_tests.rs"]
mod tests;

#[cfg(test)]
#[path = "stale_wait_tests.rs"]
mod stale_wait_tests;

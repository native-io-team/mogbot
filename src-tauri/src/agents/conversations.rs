//! Several conversations with one agent, sharing its memory.
//!
//! An agent used to have exactly one conversation: one engine session and
//! one chat, with Start fresh drawing a divider across it. Now it has a list
//! of them. Each has its own engine session and its own chat; its
//! instructions and `## Memory` (its CLAUDE.md, read by every turn) are the
//! agent's, so whatever it remembers in one it knows in all of them.
//!
//! - **The chat log stays one file.** Every line in `messages.jsonl` says
//!   which conversation it was said in (`AgentMessage::conversation`); a
//!   conversation's chat is its lines (`store::conversation_page`). A line
//!   written before there were several says nothing and is the first
//!   conversation's, so the existing chat *is* the first conversation and
//!   nothing moves: no migration step, nothing to lose, and an older build
//!   still reads the whole log (all conversations, interleaved). Cards,
//!   answers and search keep working on the one log as they did.
//! - **Sessions.** The agent's own session fields (`session_id`,
//!   `new_engine`, `context`, the session it has on another engine while
//!   `away`) belong to one conversation, the *loaded* one
//!   ([`Sessions::loaded`]); the others' are parked beside them
//!   ([`Parked`]). A turn for another conversation swaps them ([`swap`]) in
//!   one registry write, between turns, by the agent's own worker. Everything
//!   that already reads those fields (resume, crossover, take over, tidy,
//!   the context meter, what outside text it read, which is kept per
//!   session) then works per conversation without knowing there are several.
//! - **One turn at a time per agent**, as before. Two turns at once would
//!   share the agent's home and CLAUDE.md (both writing memory), its open
//!   project copy, its turn mark and inbox, its approval broker slot and a
//!   take-over: none of them per conversation. Engines would allow two
//!   sessions at once; this app's agent would not stay one agent. What
//!   arrives for another conversation waits in the queue, is never batched
//!   with what was said in a different one (`runner::same_place_prefix`),
//!   and runs in its own conversation's session when its turn comes.
//! - **Where a line goes.** The user's own messages go where they were sent
//!   (the conversation on screen). A line the app or the turn records
//!   without saying goes to the loaded conversation, which is the turn's
//!   while a turn runs ([`stamped`]). An answer another agent sends back
//!   goes to the conversation that asked it ([`note_asked`]); a routine
//!   runs in the conversation it was set up in (`CheckIn::conversation`).
//! - **The list.** `<home>/conversations.json`: titles, when each started and
//!   last moved, a preview line, and which one the user is in (`current`).
//!   Absent, the list is the first conversation alone, titled from the
//!   first thing the user said in it. A title comes from the first message
//!   of a conversation until the user renames it: a short sentence-case
//!   line, the ask without the pleasantries (`conversation_title`).

use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, HashMap};
use std::sync::Mutex;

use super::store::{self, Agent, AgentMessage, MessageKind};
use crate::errors::CommandError;

/// The first conversation's id: the chat every agent already had.
pub const FIRST: &str = "first";
/// Longest title the user may type, in characters. Automatic ones are
/// shorter (`conversation_title::AUTO_TITLE_CHARS`).
pub const TITLE_CHARS: usize = 60;
/// Most conversations kept per agent. Past it, creating one is refused
/// with a line saying so; nothing is ever dropped to make room.
pub const MAX_CONVERSATIONS: usize = 200;

/// The engine sessions of an agent's conversations, on the agent's registry
/// entry so a swap is one atomic write.
#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Sessions {
    /// The conversation the agent's own session fields belong to. `None`:
    /// the first one.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub loaded: Option<String>,
    /// The other conversations' sessions, until a turn loads one.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub parked: Vec<Parked>,
    /// First turn the native session missed, by conversation. Cleared when
    /// that conversation confirms its session back on the original engine.
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub missed_since: BTreeMap<String, i64>,
    /// An agent that works on several projects: each conversation's project
    /// (conversation id → its path). Empty: one project or none, the agent's
    /// own `project`, as always. Not empty: loading a conversation makes its
    /// project the agent's (`project`, and its copy there), so everything that
    /// reads those works per project without knowing there are several. A
    /// conversation not in it works in no project.
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub projects: BTreeMap<String, String>,
}

impl Sessions {
    pub fn is_empty(&self) -> bool {
        self.loaded.is_none()
            && self.parked.is_empty()
            && self.missed_since.is_empty()
            && self.projects.is_empty()
    }
}

/// A conversation's session while another one is loaded.
#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Parked {
    pub id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub session_id: Option<String>,
    /// Its next turn starts a session on a new engine and is handed a recap.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub new_engine: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub context: Option<super::context::ContextFill>,
    /// Its session on the engine the agent is carrying on with (`away`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub away_session: Option<String>,
    /// Its open copy of its own project, for an agent on several projects
    /// (`Sessions::projects`): kept until the user keeps or discards it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub copy: Option<super::task::TaskCopy>,
}

impl Parked {
    fn is_blank(&self) -> bool {
        self.session_id.is_none()
            && !self.new_engine
            && self.context.is_none()
            && self.away_session.is_none()
            && self.copy.is_none()
    }
}

/// Whether the agent works on several projects, one per conversation.
pub fn per_project(agent: &Agent) -> bool {
    !agent.conversations.projects.is_empty()
}

/// The project conversation `id` works in.
pub fn project_of<'a>(agent: &'a Agent, id: &str) -> Option<&'a str> {
    if per_project(agent) {
        agent.conversations.projects.get(id).map(String::as_str)
    } else {
        agent.project.as_deref()
    }
}

/// Every project the agent works on: its own, then the others its
/// conversations work in, each once.
pub fn projects(agent: &Agent) -> Vec<String> {
    let mut all: Vec<String> = agent.project.iter().cloned().collect();
    for p in agent.conversations.projects.values() {
        if !all.contains(p) {
            all.push(p.clone());
        }
    }
    all
}

/// Every copy the agent holds: the loaded conversation's, then those parked
/// with its other projects' conversations.
pub fn copies(agent: &Agent) -> Vec<&super::task::TaskCopy> {
    agent
        .copy
        .iter()
        .chain(
            agent
                .conversations
                .parked
                .iter()
                .filter_map(|p| p.copy.as_ref()),
        )
        .collect()
}

/// The conversation the agent's session fields belong to.
pub fn loaded(agent: &Agent) -> &str {
    agent.conversations.loaded.as_deref().unwrap_or(FIRST)
}

/// The conversation a line was said in.
pub fn of(message: &AgentMessage) -> &str {
    message.conversation.as_deref().unwrap_or(FIRST)
}

/// Load conversation `to`'s session into the agent's own fields, parking
/// the one that was there. Returns whether anything changed. Only the
/// agent's worker calls it, between turns (`runner`), or a take-over that
/// holds the agent (no turn can start).
pub fn swap(agent: &mut Agent, to: &str) -> bool {
    let from = loaded(agent).to_string();
    if from == to {
        return false;
    }
    let several = per_project(agent);
    let leaving = Parked {
        id: from.clone(),
        session_id: agent.session_id.take(),
        new_engine: std::mem::take(&mut agent.new_engine),
        context: agent.context.take(),
        away_session: agent.away.as_ref().and_then(|a| a.session_id.clone()),
        copy: if several { agent.copy.take() } else { None },
    };
    agent.conversations.parked.retain(|p| p.id != from);
    if !leaving.is_blank() {
        agent.conversations.parked.push(leaving);
    }
    let coming = agent
        .conversations
        .parked
        .iter()
        .position(|p| p.id == to)
        .map(|i| agent.conversations.parked.remove(i))
        .unwrap_or_default();
    agent.session_id = coming.session_id;
    agent.new_engine = coming.new_engine;
    agent.context = coming.context;
    if let Some(away) = agent.away.as_mut() {
        away.session_id = coming.away_session;
        away.fresh = false;
    }
    if several {
        agent.copy = coming.copy;
        agent.project = agent.conversations.projects.get(to).cloned();
    }
    agent.conversations.loaded = (to != FIRST).then(|| to.to_string());
    true
}

/// It moved engine: no conversation's session crosses with it. One that had
/// a session is handed a recap of its own chat on its next turn, as the
/// loaded one is (`Agent::switch_engine`).
pub fn engine_switched(agent: &mut Agent) {
    agent.conversations.missed_since.clear();
    for parked in &mut agent.conversations.parked {
        let had = parked.session_id.is_some() || parked.away_session.is_some() || parked.new_engine;
        parked.session_id = None;
        parked.away_session = None;
        parked.context = None;
        parked.new_engine = had;
    }
    agent.conversations.parked.retain(|p| !p.is_blank());
}

/// On return keep native sessions intact. Each chat catches up only on
/// its own next turn, even after a restart or another outage.
pub fn returned(agent: &mut Agent) {
    let Some(away) = agent.away.take() else {
        return;
    };
    let current = loaded(agent).to_string();
    let sessions = &mut agent.conversations;
    if !away.fresh && away.session_id.is_some() {
        sessions.missed_since.entry(current).or_insert(away.since);
    }
    for parked in &mut sessions.parked {
        if parked.away_session.take().is_some() {
            if parked.session_id.is_none() {
                parked.new_engine = true;
            } else {
                sessions
                    .missed_since
                    .entry(parked.id.clone())
                    .or_insert(away.since);
            }
        }
    }
    sessions.parked.retain(|p| !p.is_blank());
}

pub fn caught_up(agent: &mut Agent) {
    let id = agent.conversations.loaded.as_deref().unwrap_or(FIRST);
    agent.conversations.missed_since.remove(id);
}

/// Its model changed: a reading against the old model's window is no
/// reading (`Agent::set_model`), in any conversation.
pub fn forget_readings(agent: &mut Agent) {
    for parked in &mut agent.conversations.parked {
        parked.context = None;
    }
    agent.conversations.parked.retain(|p| !p.is_blank());
}

/// `message` with the conversation it belongs to when it doesn't say: the
/// one its agent's engine has loaded, which is the turn's while one runs.
/// An agent that is gone keeps it unsaid (the first conversation's).
pub fn stamped(message: &AgentMessage) -> AgentMessage {
    let mut message = message.clone();
    if message.conversation.is_none() {
        if let Ok(agent) = store::get(&message.agent_id) {
            message.conversation = Some(loaded(&agent).to_string());
        }
    }
    message
}

/* ------------------------------------------------------- the list itself */

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Conversation {
    pub id: String,
    /// From its first message until the user renames it; empty before that.
    #[serde(default)]
    pub title: String,
    /// The user named it: its first message no longer does.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub named: bool,
    pub created_at: i64,
    #[serde(default)]
    pub last_activity_at: i64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub preview: Option<String>,
    /// Where the user went back to (`rewind`): what came after each point,
    /// folded in the chat, never deleted. Oldest first.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub rewinds: Vec<Rewind>,
    /// A fork (`rewind::fork`): the conversation it came from and the
    /// message it was forked before.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub forked_from: Option<ForkedFrom>,
    /// A fork's history: the ids of the lines it was made with, from the
    /// conversation it came from, shown before its own. Never copied.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub inherited: Vec<String>,
}

/// "Rewind to here" (or Edit and resend): the conversation carries on from
/// just before `at`; `ids` are the lines from `at` on, folded under
/// "Rewound", in the log as they were.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Rewind {
    pub id: String,
    /// The user's message it went back to before.
    pub at: String,
    pub ts: i64,
    pub ids: Vec<String>,
}

/// Where a fork came from.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ForkedFrom {
    pub conversation: String,
    /// The user's message it was forked before.
    pub message: String,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct List {
    /// Where the user is: what a chat opens on, and where a message sent
    /// without naming one goes (an older phone's).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    current: Option<String>,
    #[serde(default)]
    items: Vec<Conversation>,
    /// Routine id → the conversation it was set up in (and runs in). A
    /// routine not here is the first conversation's.
    #[serde(default, skip_serializing_if = "HashMap::is_empty")]
    routines: HashMap<String, String>,
    /// Helper agent id → the conversation that last asked it something
    /// (`note_asked`), at most [`MAX_ASKED`].
    #[serde(default, skip_serializing_if = "HashMap::is_empty")]
    asked: HashMap<String, Asked>,
    /// Kept as written by a newer build.
    #[serde(flatten)]
    extra: serde_json::Map<String, serde_json::Value>,
}

/// Where a request to another agent was asked from, and when.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
struct Asked {
    conversation: String,
    at: i64,
}

/// One conversation as the switcher shows it.
#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ConversationView {
    pub id: String,
    pub title: String,
    pub named: bool,
    pub created_at: i64,
    pub last_activity_at: i64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub preview: Option<String>,
    /// The one the user is in.
    pub current: bool,
    /// Its session is the agent's loaded one: the turn in progress, if any, is its.
    pub loaded: bool,
    /// Cards in it waiting on the user.
    pub waiting: u32,
    /// How full it is, as its engine last said.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub context: Option<super::context::ContextFill>,
    /// Where the user went back to: the lines each fold, oldest first.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub rewinds: Vec<Rewind>,
    /// A fork: where it came from, and that one's title.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub forked_from: Option<ForkedFromView>,
    /// The project it works in, for an agent on several projects.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub project: Option<String>,
}

/// A fork's origin as the chat names it.
#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ForkedFromView {
    pub conversation: String,
    pub message: String,
    /// Empty when that one is gone.
    pub title: String,
}

/// Everything the list commands answer with.
#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Conversations {
    pub agent_id: String,
    pub current: String,
    /// Newest activity first.
    pub items: Vec<ConversationView>,
    /// Routine id → the conversation it runs in, for routines not in the
    /// first one.
    pub routines: HashMap<String, String>,
}

/// The list's own lock: reads and writes of every agent's list, never held
/// across the registry's or a log's.
static LOCK: Mutex<()> = Mutex::new(());

fn path(agent_id: &str) -> Result<std::path::PathBuf, CommandError> {
    Ok(store::agent_home(agent_id)?.join("conversations.json"))
}

fn read_raw(agent_id: &str) -> Result<Option<List>, CommandError> {
    let path = path(agent_id)?;
    match std::fs::read_to_string(&path) {
        Ok(raw) => Ok(serde_json::from_str(&raw).ok()),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(super::err_io(e.to_string())),
    }
}

fn write(agent_id: &str, list: &List) -> Result<(), CommandError> {
    let bytes = serde_json::to_vec_pretty(list).map_err(|e| super::err_other(e.to_string()))?;
    store::write_atomic(&path(agent_id)?, &bytes)
}

/// The list, with the first conversation always in it: made up from the
/// agent and its log when there is no file yet (or it is unreadable).
fn read(agent: &Agent) -> Result<List, CommandError> {
    let mut list = read_raw(&agent.id)?.unwrap_or_default();
    if !list.items.iter().any(|c| c.id == FIRST) {
        list.items.insert(
            0,
            Conversation {
                id: FIRST.to_string(),
                title: first_title(&agent.id),
                named: false,
                created_at: agent.created_at,
                last_activity_at: agent.last_activity_at,
                preview: agent.preview.clone(),
                rewinds: Vec::new(),
                forked_from: None,
                inherited: Vec::new(),
            },
        );
    }
    Ok(list)
}

/// The first thing the user said in the first conversation, as a title.
fn first_title(agent_id: &str) -> String {
    let Ok(home) = store::agent_home(agent_id) else {
        return String::new();
    };
    let Ok(raw) = std::fs::read_to_string(home.join("messages.jsonl")) else {
        return String::new();
    };
    raw.lines()
        .filter(|l| l.contains("\"user\""))
        .filter_map(|l| serde_json::from_str::<AgentMessage>(l).ok())
        .find(|m| m.kind == MessageKind::User && of(m) == FIRST && !m.text.trim().is_empty())
        .map(|m| title_from(&m.text))
        .unwrap_or_default()
}

/// A title from what the user said (`conversation_title::auto_title`).
pub fn title_from(text: &str) -> String {
    super::conversation_title::auto_title(text)
}

fn current_of(list: &List) -> String {
    list.current
        .clone()
        .filter(|c| list.items.iter().any(|i| &i.id == c))
        .unwrap_or_else(|| FIRST.to_string())
}

/// The agent's conversations, newest activity first.
pub fn list(agent_id: &str) -> Result<Conversations, CommandError> {
    let agent = store::get(agent_id)?;
    let list = {
        let _guard = LOCK.lock().unwrap_or_else(|e| e.into_inner());
        read(&agent)?
    };
    let mut waiting: HashMap<String, u32> = HashMap::new();
    for card in store::pending_card_messages(agent_id).unwrap_or_default() {
        *waiting.entry(of(&card).to_string()).or_default() += 1;
    }
    Ok(view(&agent, &list, &waiting))
}

fn view(agent: &Agent, list: &List, waiting: &HashMap<String, u32>) -> Conversations {
    let current = current_of(list);
    let on = loaded(agent).to_string();
    let mut items: Vec<ConversationView> = list
        .items
        .iter()
        .map(|c| ConversationView {
            id: c.id.clone(),
            // An automatic title from an older build (the whole first line)
            // is tidied on read; a name the user typed is theirs.
            title: if c.named {
                c.title.clone()
            } else {
                title_from(&c.title)
            },
            named: c.named,
            created_at: c.created_at,
            last_activity_at: c.last_activity_at.max(c.created_at),
            preview: c.preview.clone(),
            current: c.id == current,
            loaded: c.id == on,
            waiting: waiting.get(&c.id).copied().unwrap_or(0),
            context: if c.id == on {
                agent.context.clone()
            } else {
                agent
                    .conversations
                    .parked
                    .iter()
                    .find(|p| p.id == c.id)
                    .and_then(|p| p.context.clone())
            },
            rewinds: c.rewinds.clone(),
            forked_from: c.forked_from.as_ref().map(|f| ForkedFromView {
                conversation: f.conversation.clone(),
                message: f.message.clone(),
                title: list
                    .items
                    .iter()
                    .find(|i| i.id == f.conversation)
                    .map(|i| {
                        if i.named {
                            i.title.clone()
                        } else {
                            title_from(&i.title)
                        }
                    })
                    .unwrap_or_default(),
            }),
            project: per_project(agent)
                .then(|| agent.conversations.projects.get(&c.id).cloned())
                .flatten(),
        })
        .collect();
    items.sort_by(|a, b| {
        (b.last_activity_at, b.created_at).cmp(&(a.last_activity_at, a.created_at))
    });
    let routines = list
        .routines
        .iter()
        .filter(|(id, c)| {
            c.as_str() != FIRST
                && agent.check_ins.iter().any(|r| &r.id == *id)
                && list.items.iter().any(|i| &i.id == *c)
        })
        .map(|(id, c)| (id.clone(), c.clone()))
        .collect();
    Conversations {
        agent_id: agent.id.clone(),
        current,
        items,
        routines,
    }
}

/// Where the user is in this agent's chat.
pub fn current(agent_id: &str) -> String {
    let Ok(agent) = store::get(agent_id) else {
        return FIRST.to_string();
    };
    let _guard = LOCK.lock().unwrap_or_else(|e| e.into_inner());
    read(&agent)
        .map(|l| current_of(&l))
        .unwrap_or_else(|_| FIRST.to_string())
}

/// Whether the agent has a conversation with this id.
pub fn exists(agent_id: &str, id: &str) -> bool {
    if id == FIRST {
        return true;
    }
    let _guard = LOCK.lock().unwrap_or_else(|e| e.into_inner());
    read_raw(agent_id)
        .ok()
        .flatten()
        .is_some_and(|l| l.items.iter().any(|c| c.id == id))
}

/// "New conversation": a new one the user is now in. When the one they are
/// in has nothing said in it yet, that one is it (two empty ones help no
/// one). Never touches a session or a turn in progress: its first message
/// starts its session when its turn comes, with the agent's instructions
/// and memory and nothing else.
pub fn create(agent_id: &str) -> Result<Conversations, CommandError> {
    let agent = store::get(agent_id)?;
    {
        let _guard = LOCK.lock().unwrap_or_else(|e| e.into_inner());
        let mut list = read(&agent)?;
        let current = current_of(&list);
        let empty = list
            .items
            .iter()
            .find(|c| c.id == current)
            .is_some_and(|c| c.id != FIRST && c.title.is_empty() && c.preview.is_none());
        if !empty {
            if list.items.len() >= MAX_CONVERSATIONS {
                return Err(CommandError::expected(format!(
                    "{} already has {MAX_CONVERSATIONS} conversations. Carry on in one of them.",
                    agent.name
                )));
            }
            let now = store::now_ms();
            let id = format!("c{}", store::new_id());
            list.items.push(Conversation {
                id: id.clone(),
                title: String::new(),
                named: false,
                created_at: now,
                last_activity_at: now,
                preview: None,
                rewinds: Vec::new(),
                forked_from: None,
                inherited: Vec::new(),
            });
            list.current = Some(id.clone());
            write(agent_id, &list)?;
            drop(_guard);
            same_project_as(agent_id, &current, &id);
        }
    }
    list(agent_id)
}

/// A conversation made from `from` (New conversation, a fork) works where
/// `from` does, for an agent on several projects.
fn same_project_as(agent_id: &str, from: &str, made: &str) {
    let Ok(agent) = store::get(agent_id) else {
        return;
    };
    if !per_project(&agent) {
        return;
    }
    let project = agent.conversations.projects.get(from).cloned();
    let made = made.to_string();
    let _ = store::update(agent_id, |a| match &project {
        Some(p) => {
            a.conversations.projects.insert(made, p.clone());
        }
        None => {
            a.conversations.projects.remove(&made);
        }
    });
}

/// A new, empty conversation, made current. Never reuses an empty one: the
/// caller is about to say where it works.
fn new_blank(agent_id: &str) -> Result<String, CommandError> {
    let agent = store::get(agent_id)?;
    let _guard = LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let mut list = read(&agent)?;
    if list.items.len() >= MAX_CONVERSATIONS {
        return Err(CommandError::expected(format!(
            "{} already has {MAX_CONVERSATIONS} conversations. Carry on in one of them.",
            agent.name
        )));
    }
    let now = store::now_ms();
    let id = format!("c{}", store::new_id());
    list.items.push(Conversation {
        id: id.clone(),
        title: String::new(),
        named: false,
        created_at: now,
        last_activity_at: now,
        preview: None,
        rewinds: Vec::new(),
        forked_from: None,
        inherited: Vec::new(),
    });
    list.current = Some(id.clone());
    write(agent_id, &list)?;
    Ok(id)
}

/// The user opened this agent in `project` (a project's Session panel): its
/// conversation there, made current. An agent with no project is bound to
/// it, as from its editor. One bound elsewhere starts working on both: each
/// conversation it had stays in its old project, and a new one works here.
/// One already on several finds its newest conversation here, or starts one.
/// `same` says whether two project paths are the same folder.
pub fn for_project(
    agent_id: &str,
    project: &str,
    same: impl Fn(&str, &str) -> bool,
) -> Result<Conversations, CommandError> {
    let agent = store::get(agent_id)?;
    // The Chief works for the whole team: it is never bound to a project.
    if agent.is_main {
        return list(agent_id);
    }
    if per_project(&agent) {
        let listed = list(agent_id)?;
        if let Some(c) = listed
            .items
            .iter()
            .find(|c| c.project.as_deref().is_some_and(|p| same(p, project)))
        {
            if c.current {
                return Ok(listed);
            }
            let id = c.id.clone();
            return select(agent_id, &id);
        }
    } else {
        match agent.project.as_deref() {
            None => {
                super::runner::update_settings(agent_id, true, |a| {
                    a.project = Some(project.to_string());
                })?;
                return list(agent_id);
            }
            Some(p) if same(p, project) => return list(agent_id),
            Some(old) => {
                // Every conversation it has stays where it was.
                let old = old.to_string();
                let ids: Vec<String> = {
                    let _guard = LOCK.lock().unwrap_or_else(|e| e.into_inner());
                    read(&agent)?.items.into_iter().map(|c| c.id).collect()
                };
                store::update(agent_id, |a| {
                    for id in &ids {
                        a.conversations.projects.insert(id.clone(), old.clone());
                    }
                })?;
            }
        }
    }
    let id = new_blank(agent_id)?;
    let project = project.to_string();
    store::update(agent_id, |a| {
        a.conversations.projects.insert(id.clone(), project.clone());
    })?;
    list(agent_id)
}

/// The user opened one of the agent's conversations.
pub fn select(agent_id: &str, id: &str) -> Result<Conversations, CommandError> {
    let agent = store::get(agent_id)?;
    {
        let _guard = LOCK.lock().unwrap_or_else(|e| e.into_inner());
        let mut list = read(&agent)?;
        if !list.items.iter().any(|c| c.id == id) {
            return Err(CommandError::expected(
                "That conversation isn't there any more.",
            ));
        }
        if list.current.as_deref() != Some(id) {
            list.current = Some(id.to_string());
            write(agent_id, &list)?;
        }
    }
    list(agent_id)
}

/// The user named a conversation. Empty gives it back to its first message.
pub fn rename(agent_id: &str, id: &str, title: &str) -> Result<Conversations, CommandError> {
    let agent = store::get(agent_id)?;
    let title: String = title.split_whitespace().collect::<Vec<_>>().join(" ");
    if title.chars().count() > TITLE_CHARS {
        return Err(super::err_invalid(
            "title",
            format!("Keep it to {TITLE_CHARS} characters."),
        ));
    }
    {
        let _guard = LOCK.lock().unwrap_or_else(|e| e.into_inner());
        let mut list = read(&agent)?;
        let Some(item) = list.items.iter_mut().find(|c| c.id == id) else {
            return Err(CommandError::expected(
                "That conversation isn't there any more.",
            ));
        };
        if title.is_empty() {
            item.named = false;
            item.title = if id == FIRST {
                first_title(agent_id)
            } else {
                String::new()
            };
        } else {
            item.named = true;
            item.title = title;
        }
        write(agent_id, &list)?;
    }
    list(agent_id)
}

/// A line was recorded: its conversation moved. The first thing the user
/// says in one names it, until they rename it. Returns whether the list
/// changed in a way the switcher shows (a title).
pub fn touch(message: &AgentMessage, preview: Option<&str>) -> bool {
    if message.agent_id.is_empty() || message.room.is_some() {
        return false;
    }
    let Ok(agent) = store::get(&message.agent_id) else {
        return false;
    };
    let id = of(message).to_string();
    let _guard = LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let Ok(mut list) = read(&agent) else {
        return false;
    };
    let Some(item) = list.items.iter_mut().find(|c| c.id == id) else {
        return false;
    };
    item.last_activity_at = item.last_activity_at.max(message.ts);
    if let Some(p) = preview {
        item.preview = Some(p.to_string());
    }
    let mut titled = false;
    if message.kind == MessageKind::User && !item.named && item.title.is_empty() {
        item.title = title_from(&message.text);
        titled = !item.title.is_empty();
    }
    let _ = write(&message.agent_id, &list);
    titled
}

/// A routine was just set up for the agent: it belongs to the conversation
/// its turn is in when one is running (the agent set it up there), else the
/// one the user is in (they set it up from that chat).
pub fn note_routine(agent_id: &str, routine_id: &str) {
    let Ok(agent) = store::get(agent_id) else {
        return;
    };
    let _guard = LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let Ok(mut list) = read(&agent) else {
        return;
    };
    let id = if super::runner::in_turn(agent_id) {
        loaded(&agent).to_string()
    } else {
        current_of(&list)
    };
    // Nothing to write while there is only the first conversation.
    if id == FIRST && read_raw(agent_id).ok().flatten().is_none() {
        return;
    }
    list.routines
        .retain(|r, _| agent.check_ins.iter().any(|c| &c.id == r));
    list.routines.insert(routine_id.to_string(), id);
    let _ = write(agent_id, &list);
}

/// The user moved a routine to another of the agent's conversations: its
/// firing line and its turn go there from its next run.
pub fn move_routine(
    agent_id: &str,
    routine_id: &str,
    to: &str,
) -> Result<Conversations, CommandError> {
    let agent = store::get(agent_id)?;
    if !agent.check_ins.iter().any(|c| c.id == routine_id) {
        return Err(CommandError::expected("That routine isn't there any more."));
    }
    {
        let _guard = LOCK.lock().unwrap_or_else(|e| e.into_inner());
        let mut list = read(&agent)?;
        if !list.items.iter().any(|c| c.id == to) {
            return Err(CommandError::expected(
                "That conversation isn't there any more.",
            ));
        }
        list.routines
            .retain(|r, _| agent.check_ins.iter().any(|c| &c.id == r));
        // A routine not in the map is the first's: nothing to keep for it.
        if to == FIRST {
            list.routines.remove(routine_id);
        } else {
            list.routines.insert(routine_id.to_string(), to.to_string());
        }
        write(agent_id, &list)?;
    }
    list(agent_id)
}

/// The conversation a routine runs in: the one it was set up in, while
/// that is still there; otherwise the first.
pub fn routine_in(agent_id: &str, routine_id: &str) -> String {
    let _guard = LOCK.lock().unwrap_or_else(|e| e.into_inner());
    read_raw(agent_id)
        .ok()
        .flatten()
        .and_then(|l| {
            let c = l.routines.get(routine_id)?.clone();
            l.items.iter().any(|i| i.id == c).then_some(c)
        })
        .unwrap_or_else(|| FIRST.to_string())
}

/* ------------------------------------------- rewinds and forks (`rewind`) */

/// What a conversation's chat is made of beyond its own lines: a fork's
/// history (ids from the conversation it came from) and what was rewound.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct PageSpec {
    /// Lines from elsewhere in the log shown before its own (a fork's).
    pub inherited: std::collections::HashSet<String>,
    /// Lines folded under "Rewound": in the chat, not in what the agent
    /// is handed again (a recap).
    pub rewound: std::collections::HashSet<String>,
}

/// [`PageSpec`] for one conversation. Read under the list's lock alone,
/// before a log's is taken.
pub fn page_spec(agent_id: &str, conversation: &str) -> PageSpec {
    let _guard = LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let Some(item) = read_raw(agent_id)
        .ok()
        .flatten()
        .and_then(|l| l.items.into_iter().find(|c| c.id == conversation))
    else {
        return PageSpec::default();
    };
    PageSpec {
        inherited: item.inherited.into_iter().collect(),
        rewound: item.rewinds.into_iter().flat_map(|r| r.ids).collect(),
    }
}

/// The conversation's title as the switcher shows it (empty before its
/// first message).
pub fn title_of(agent_id: &str, id: &str) -> String {
    list(agent_id)
        .ok()
        .and_then(|l| l.items.into_iter().find(|c| c.id == id))
        .map(|c| c.title)
        .unwrap_or_default()
}

/// The conversation's engine session goes: its next turn starts one of its
/// own (from a branch point, `rewind`). Loaded or parked alike; the
/// transcript stays on disk.
pub fn forget_session(agent: &mut Agent, id: &str) {
    agent.conversations.missed_since.remove(id);
    if loaded(agent) == id {
        agent.session_id = None;
        agent.new_engine = false;
        agent.context = None;
        if let Some(away) = agent.away.as_mut() {
            away.session_id = None;
        }
    } else {
        agent.conversations.parked.retain(|p| p.id != id);
    }
}

/// Fold `ids` (from `at` on) in conversation `id`. Returns the rewind's id.
pub fn add_rewind(
    agent_id: &str,
    id: &str,
    at: &str,
    ids: Vec<String>,
) -> Result<String, CommandError> {
    let agent = store::get(agent_id)?;
    let _guard = LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let mut list = read(&agent)?;
    let Some(item) = list.items.iter_mut().find(|c| c.id == id) else {
        return Err(CommandError::expected(
            "That conversation isn't there any more.",
        ));
    };
    let rewind = Rewind {
        id: format!("r{}", store::new_id()),
        at: at.to_string(),
        ts: store::now_ms(),
        ids,
    };
    let rid = rewind.id.clone();
    item.rewinds.push(rewind);
    item.last_activity_at = item.last_activity_at.max(store::now_ms());
    write(agent_id, &list)?;
    Ok(rid)
}

/// A new conversation made from `from`'s lines before `message`
/// (`inherited`), which the user is now in. Its title is the one it came
/// from, as a fork of it, until they rename it.
pub fn add_fork(
    agent_id: &str,
    from: &str,
    message: &str,
    inherited: Vec<String>,
) -> Result<String, CommandError> {
    let agent = store::get(agent_id)?;
    let _guard = LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let mut list = read(&agent)?;
    if list.items.len() >= MAX_CONVERSATIONS {
        return Err(CommandError::expected(format!(
            "{} already has {MAX_CONVERSATIONS} conversations. Carry on in one of them.",
            agent.name
        )));
    }
    let Some(source) = list.items.iter().find(|c| c.id == from) else {
        return Err(CommandError::expected(
            "That conversation isn't there any more.",
        ));
    };
    let shown = if source.named {
        source.title.clone()
    } else {
        title_from(&source.title)
    };
    let title = fork_title(&shown);
    let now = store::now_ms();
    let id = format!("c{}", store::new_id());
    list.items.push(Conversation {
        id: id.clone(),
        named: !title.is_empty(),
        title,
        created_at: now,
        last_activity_at: now,
        preview: source.preview.clone(),
        rewinds: Vec::new(),
        forked_from: Some(ForkedFrom {
            conversation: from.to_string(),
            message: message.to_string(),
        }),
        inherited,
    });
    list.current = Some(id.clone());
    write(agent_id, &list)?;
    drop(_guard);
    same_project_as(agent_id, from, &id);
    Ok(id)
}

/// "Fork of <title>", within [`TITLE_CHARS`]; empty for an untitled one.
pub fn fork_title(title: &str) -> String {
    if title.trim().is_empty() {
        return String::new();
    }
    let prefix = "Fork of ";
    let room = TITLE_CHARS - prefix.chars().count();
    let mut t: String = title.chars().take(room).collect();
    if title.chars().count() > room {
        t = t.trim_end().to_string();
        t.pop();
        t.push('…');
    }
    format!("{prefix}{t}")
}

/* ---------------------------------------------- answers to where they were asked */

/// Most helpers remembered per asker. Past it, the oldest ask is
/// forgotten: its answer goes where the asker's engine is, as one from
/// before this was kept did.
pub const MAX_ASKED: usize = 64;

/// `asker` sent `helper` a request: its answer belongs in the conversation
/// the asker's turn is in now. Kept in the asker's `conversations.json`, one
/// entry per helper (the latest ask), so an answer that lands after a
/// restart still goes back where it was asked.
pub fn note_asked(asker: &str, helper: &str) {
    let Ok(agent) = store::get(asker) else {
        return;
    };
    let _guard = LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let Ok(mut list) = read(&agent) else {
        return;
    };
    list.asked.insert(
        helper.to_string(),
        Asked {
            conversation: loaded(&agent).to_string(),
            at: store::now_ms(),
        },
    );
    while list.asked.len() > MAX_ASKED {
        let Some(oldest) = list
            .asked
            .iter()
            .min_by_key(|(id, a)| (a.at, (*id).clone()))
            .map(|(id, _)| id.clone())
        else {
            break;
        };
        list.asked.remove(&oldest);
    }
    let _ = write(asker, &list);
}

/// The conversation of `asker`'s that last asked `helper` something, while
/// it is still there. `None`: wherever the asker is now.
pub fn asked_in(asker: &str, helper: &str) -> Option<String> {
    let _guard = LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let list = read_raw(asker).ok().flatten()?;
    let c = list.asked.get(helper)?.conversation.clone();
    (c == FIRST || list.items.iter().any(|i| i.id == c)).then_some(c)
}

#[cfg(test)]
#[path = "conversations_tests.rs"]
mod tests;

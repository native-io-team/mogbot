//! The tools every agent gets, served from the agent bridge's loopback server
//! at `/mcp/<token>/agents/<agent-id>`.
//!
//! The agent id in the path is who is calling — it's how `message_agent`
//! knows the sender and how management tools know whether the caller is the
//! Chief of Staff. The path is only known to the Claude Code process Ship
//! Studio spawned for that agent (it's passed inline via `--mcp-config` and
//! never written to disk), and the bridge's random token guards the prefix.

use serde_json::{json, Value};
use std::collections::HashMap;
use std::sync::{LazyLock, Mutex};
use std::time::{Duration, SystemTime};
use tauri::AppHandle;
use tokio::sync::oneshot;

use super::engine::Engine;
use super::files;
use super::permissions;
use super::results;
use super::runner::{self, From};
use super::schedule;
use super::store::{self, AgentRef, Approval, ApprovalStatus, MessageKind};
use crate::errors::CommandError;

/// The longest any app tool call may take (the engines' MCP timeouts are set
/// a minute past it). Claude Code abandons a permission prompt at 300s no
/// matter what MCP_TOOL_TIMEOUT says.
pub const APPROVAL_WAIT_SECS: u64 = 240;

/// How long a call that needs the user's OK holds the turn before it is
/// parked. A card never stops the work (the owner, 17 Dec 2026: "it just
/// runs into a card and then just forgets"; 288 cards allowed after the
/// agent had stopped waiting, 143 jobs stuck): a user at the desk or phone
/// who taps within this runs it inline as before; after it the call answers
/// [`NOT_YET`] ("parked, not refused"), the turn carries on, and the card
/// stays up for a late answer (`answer_late`).
pub const PARK_GRACE_SECS: u64 = 20;

/// The grace, shortened in debug builds by `SHIPSTUDIO_AGENTS_APPROVAL_WAIT_SECS`
/// (the end-to-end suite, examples/agents_e2e/main.rs).
pub(super) fn approval_wait() -> Duration {
    let override_secs = cfg!(debug_assertions)
        .then(|| std::env::var("SHIPSTUDIO_AGENTS_APPROVAL_WAIT_SECS").ok())
        .flatten()
        .and_then(|v| v.parse::<u64>().ok())
        .filter(|s| *s < PARK_GRACE_SECS);
    Duration::from_secs(override_secs.unwrap_or(PARK_GRACE_SECS))
}

/// (agent id, tool, input, when granted).
type LateGrant = (String, String, Value, SystemTime);

/// One-time grants from late Allows: (agent id, tool, input, when). The
/// next matching `approve` call from that agent is allowed without a card.
/// The Allow wakes the agent to retry at once, so a grant it never used
/// (it went another way) lapses after [`LATE_GRANT_TTL`] rather than
/// letting the same call through days later, and the list can't grow.
static GRANTS: LazyLock<Mutex<Vec<LateGrant>>> = LazyLock::new(|| Mutex::new(Vec::new()));

/// How long a late Allow's one call stays granted.
const LATE_GRANT_TTL: Duration = Duration::from_secs(60 * 60);

/// A late grant made `at` still holds `now`. By the wall clock, not
/// `Instant`: on macOS `Instant` stops while the Mac sleeps, so an Allow
/// given before a night's sleep would still be live the next morning. A
/// clock set back past the grant ends it (an extra card, never an extra
/// hour).
fn late_grant_live(at: SystemTime, now: SystemTime) -> bool {
    now.duration_since(at).is_ok_and(|age| age < LATE_GRANT_TTL)
}

pub fn grant_once(agent_id: &str, tool: &str, input: &Value) {
    grant_once_at(agent_id, tool, input, SystemTime::now());
}

fn grant_once_at(agent_id: &str, tool: &str, input: &Value, at: SystemTime) {
    // A browser step on something the app couldn't read: nothing would hold
    // the Allow to it later, so the step asks again.
    if super::browser_step::unknown(tool, input) {
        return;
    }
    GRANTS.lock().unwrap_or_else(|e| e.into_inner()).push((
        agent_id.to_string(),
        tool.to_string(),
        what_runs(tool, input),
        at,
    ));
}

/// A call's input as a grant compares it: what it does, without the label
/// the engine writes beside it. Claude Code's Bash call carries a
/// `description` it rewords on every retry; observed on this Mac
/// (2026-11-25 to 12-16): 79 of 204 late Allows on "Run a command" were
/// followed by a new card for the very same command, none with the same
/// description, so the user's Allow went unused and they were asked again.
/// The card shows the command, and only the command runs.
pub(super) fn what_runs(tool: &str, input: &Value) -> Value {
    let mut input = input.clone();
    if tool == "Bash" {
        if let Some(fields) = input.as_object_mut() {
            fields.remove("description");
        }
    }
    super::browser_step::compared(tool, &mut input);
    input
}

/// The grant a late Allow makes for a card with no tool call behind it (a
/// push, the app's own "OK?"): keyed by what the card asked for, kind and
/// target (`expiry::key_for`), so only the very same ask goes through.
/// Never a real tool's name, whose input is always an object.
const CARD_GRANT: &str = "\u{0}card";

pub(super) fn grant_card_once(agent_id: &str, key: &str) {
    grant_once(agent_id, CARD_GRANT, &Value::String(key.to_string()));
}

fn take_card_grant(agent_id: &str, key: &str) -> bool {
    take_grant(agent_id, CARD_GRANT, &Value::String(key.to_string()))
}

fn take_grant(agent_id: &str, tool: &str, input: &Value) -> bool {
    let mut grants = GRANTS.lock().unwrap_or_else(|e| e.into_inner());
    let now = SystemTime::now();
    grants.retain(|(.., at)| late_grant_live(*at, now));
    let input = what_runs(tool, input);
    match grants
        .iter()
        .position(|(a, t, i, _)| a == agent_id && t == tool && *i == input)
    {
        Some(index) => {
            grants.remove(index);
            true
        }
        None => false,
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(super) enum Answer {
    Allowed,
    /// With what the user said, if they said why.
    Denied(Option<String>),
    /// The user hasn't answered within the wait: the card expired
    /// (`agents/expiry.rs`), or the same ask already had in this task.
    NotYet,
}

static PENDING_APPROVALS: LazyLock<Mutex<HashMap<String, oneshot::Sender<bool>>>> =
    LazyLock::new(|| Mutex::new(HashMap::new()));

/// Wait for the answer to a card someone else put up (`decisions.rs`).
pub(super) fn register_waiter(request_id: &str) -> oneshot::Receiver<bool> {
    let (tx, rx) = oneshot::channel();
    PENDING_APPROVALS
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .insert(request_id.to_string(), tx);
    rx
}

/// Whether a call is still parked on this card (`agents/expiry.rs`).
pub(super) fn is_waited_on(request_id: &str) -> bool {
    PENDING_APPROVALS
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .contains_key(request_id)
}

pub(super) fn drop_waiter(request_id: &str) {
    PENDING_APPROVALS
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .remove(request_id);
}

pub fn answer_approval(request_id: &str, allow: bool) -> bool {
    let sender = PENDING_APPROVALS
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .remove(request_id);
    match sender {
        Some(tx) => tx.send(allow).is_ok(),
        None => false,
    }
}

fn text(message: impl Into<String>) -> Value {
    json!({ "content": [{ "type": "text", "text": message.into() }] })
}

fn error(message: impl Into<String>) -> Value {
    crate::agent_bridge::tool_error_result(&message.into())
}

struct Tool {
    name: &'static str,
    description: &'static str,
    main_only: bool,
    schema: fn() -> Value,
}

const TOOLS: &[Tool] = &[
    Tool {
        name: "message_agent",
        description: "Ask another of the user's agents and wait for its answer, which comes back as this tool's result (up to 4 minutes; past that it says who is still on it and the answer comes to you later as a new message). It works as itself, with its own memory, logins and project. Brief it in a few lines: it doesn't see your conversation with the user. Pass on a file by its full path.",
        main_only: false,
        schema: || json!({
            "type": "object",
            "properties": {
                "agent": { "type": "string", "description": "The agent's name (or id)." },
                "message": { "type": "string" }
            },
            "required": ["agent", "message"]
        }),
    },
    Tool {
        name: "search_my_chat",
        description: "Search your own chat with the user (and your messages with other agents), whole messages, newest first: what you reported, an error you hit, what the user decided. Use it before asking the user anything they or you may already have said; each hit's #id opens the stretch around it with read_my_chat. With `agent`, a teammate's chat instead, or `\"team\"` for every agent's chat and memory at once (the Chief, and at Bold or Unleashed).",
        main_only: false,
        schema: || json!({
            "type": "object",
            "properties": {
                "query": { "type": "string", "description": "Words that must all appear, e.g. \"slack error\"." },
                "agent": { "type": "string", "description": "A teammate's name, to search their chat instead of yours, or \"team\" for every chat and memory." },
                "limit": { "type": "integer", "description": "Most messages back (default 10, at most 30)." }
            },
            "required": ["query"]
        }),
    },
    Tool {
        name: "read_my_chat",
        description: "Read a stretch of your own chat verbatim: the messages around one that search_my_chat found (its #id), or everything between two dates. Search finds where; this reads what was actually said there, before and after. Search, read, search again until you have enough; never guess from a snippet. With `agent`, a teammate's chat, on the same terms as search_my_chat.",
        main_only: false,
        schema: || json!({
            "type": "object",
            "properties": {
                "around": { "type": "string", "description": "A message id from search_my_chat, with or without its #." },
                "from": { "type": "string", "description": "Instead of around: first day to read, YYYY-MM-DD." },
                "to": { "type": "string", "description": "With from: last day to read, YYYY-MM-DD (default: same as from)." },
                "before": { "type": "integer", "description": "With around: messages before it (default 8, at most 40)." },
                "after": { "type": "integer", "description": "With around: messages after it (default 8, at most 40)." },
                "agent": { "type": "string", "description": "A teammate's name, to read their chat instead of yours." }
            }
        }),
    },
    Tool {
        name: "read_agent",
        description: "Read another agent without waking it: its role, instructions and memory, routines, logins and the requests waiting on the user. Use it to find out what an agent does or needs instead of messaging it to ask.",
        main_only: true,
        schema: || json!({
            "type": "object",
            "properties": {
                "agent": { "type": "string", "description": "The agent's name (or id)." }
            },
            "required": ["agent"]
        }),
    },
    Tool {
        name: "create_agent",
        description: "Create a new agent with a standing responsibility. It appears in the user's sidebar immediately. Optionally hand it a first task. When the user describes an agent in one message, draft it first in one `show` card (name, one-line role, the briefing in a few lines, each routine with its time, a draft-then-post routine as two steps with the second `ask_first`, the apps it will need), ask \"Make it?\", and on yes create it in one call with `routines`. With `template`, it starts from one of the ready-made agents: its role, briefing and colour, which `role` and `color` override and `instructions` adds to.",
        main_only: true,
        schema: || json!({
            "type": "object",
            "properties": {
                "name": { "type": "string", "description": "Short, human: \"Finance\", \"Acme Site\", \"Hiring\"." },
                "template": { "type": "string", "enum": super::templates::ids(), "description": "Optional: a ready-made agent to start from." },
                "role": { "type": "string", "description": "One line: what this agent is responsible for. Required unless you use a template." },
                "instructions": { "type": "string", "description": "A briefing, as if for a new hire: context, standing rules, who's who, where things live. Required unless you use a template; with one, what you know about the user, added to its briefing." },
                "colorway": { "type": "string", "enum": super::keys::colorways(), "description": "Optional: its key's colour. Left out, the one fewest on the team wear." },
                "icon": { "type": "string", "description": format!("Optional: the legend on its key. Left out, one read from its name and role. {}", super::keys::icon_hint()) },
                "key": { "type": "string", "description": "Optional: the keyboard key (one letter or digit) that jumps to it. Left out, the first free letter of its name." },
                "project": { "type": "string", "description": "Optional: bind it to one of the user's projects (name or path from project_list), so its own turns run inside that project. Usually unnecessary: any agent can work on any project through sessions." },
                "engine": { "type": "string", "enum": ["claude", "codex", "opencode"], "description": "Optional: what it runs on. `claude` (Claude Code), `codex` (Codex, on the user's ChatGPT plan) or `opencode` (OpenCode, on the providers the user set up in it, local models included). Left out, it goes on the user's default engine and model for new agents (Settings → Agents), or on whichever engine is set up when that one isn't. Only when the user asks for it; it must be installed and signed in." },
                "first_task": { "type": "string", "description": "Optional message to start it on right away." },
                "welcome": { "type": "string", "description": "Optional: what it says first in its chat, one or two short sentences in its own voice (\"I'm Inbox. I go through your mail and tell you what needs you.\"). No model turn runs for it." },
                "starters": {
                    "type": "array",
                    "description": "Optional: up to 6 first tasks the user could tap in its chat, short (under 70 characters), as the user would say them (\"Sum up my unread mail\"), each naming the apps it needs. The app shows three, only those whose apps it can already reach, and asks to connect a missing one instead.",
                    "items": { "type": "object", "properties": { "text": { "type": "string" }, "needs": { "type": "array", "items": { "type": "string" } } }, "required": ["text"] }
                },
                "apps": { "type": "array", "items": { "type": "string" }, "description": "Optional: outside apps its job needs (\"Gmail\", \"GitHub\")." },
                "routines": {
                    "type": "array",
                    "description": "Optional: its routines, set up with it (at most 4). Each `when` uses schedule_check_in's shapes; `note` is the first step (under 600 characters); `then` holds later steps, each `{text, ask_first}`: put an outward step (posting, sending) after a draft with `ask_first: true`, so the user OKs the draft on a card first.",
                    "items": {
                        "type": "object",
                        "properties": {
                            "when": { "type": "string" },
                            "note": { "type": "string" },
                            "then": { "type": "array", "items": { "type": "object", "properties": { "text": { "type": "string" }, "ask_first": { "type": "boolean" } }, "required": ["text"] } }
                        },
                        "required": ["when", "note"]
                    }
                }
            },
            "required": ["name"]
        }),
    },
    Tool {
        name: "update_agent",
        description: "Change an agent's name, role, instructions, project, engine, model, effort, routines' model, routines cap, notifications or look. Instructions replace the old ones; its memory is kept. `project` takes a name or path from project_list, or \"none\" to unbind it. `engine` (`claude`, `codex` or `opencode`) switches what it runs on from its next turn: a new session, handed the recent conversation; its model goes back to the engine's default unless `model` comes with it. `model` (Claude Code: opus, sonnet, haiku, which the app calls Smartest, Balanced and Fastest and which you may pass by those words; Codex or OpenCode: one it lists), `effort` (low, medium, high, xhigh as \"Extra high\", max; Codex takes max as its highest) and `routine_model` (\"auto\", \"same\" as its chats, or a model) take \"default\" for the engine's own and apply from its next message with no card: \"put Research on the smartest model\", \"have Finance think harder\". Tell the user in the app's words, the model's name second: \"Research now uses Smartest (Opus)\", never just \"opus\"; \"model\" alone means little to most people, so say \"the AI it thinks with\" when they seem unsure. `muted: true` stops its notifications (\"stop pinging me about Social\"); unread and the badge still count it. `learn_skills` (\"automatically\", \"ask me\" or \"off\") is whether it saves how it did a hard task as a skill. `routine_cap` (\"pause Research's routines once it has used 2M tokens this week\") is in tokens as its engine reports them, over today and the six days before, never a percent of a limit or a dollar figure (no engine reports either per agent; if asked for a percent, say so and offer tokens, using usage_overview's figures to suggest a number); past it, its scheduled and \"When…\" routines don't start, while the user's messages, Run now and one-time reminders still run, and it lifts as older days leave the week. \"off\" clears it. Setting or lowering it applies at once; raising or clearing it asks the user unless their own message asked. `account` is its Runs on: one of its engine's accounts by the name usage_overview lists (\"run Finance only on Work\"), or \"any\" to run on whichever has room; no card. Its key: `colorway`, `icon` (the legend) and `key` (the keyboard key, one letter or digit, that jumps to it; unique on the team) change how it looks (\"make Hiring teal with the people icon\", \"put Finance on F\"); give only what changes. A look applies at once, with no card: it isn't a setting. What an agent may do (apps, projects, browser, independence) is propose_settings_change.",
        main_only: true,
        schema: || json!({
            "type": "object",
            "properties": {
                "agent": { "type": "string" },
                "name": { "type": "string" },
                "role": { "type": "string" },
                "instructions": { "type": "string" },
                "project": { "type": "string" },
                "engine": { "type": "string", "enum": ["claude", "codex", "opencode"] },
                "model": { "type": "string" },
                "effort": { "type": "string", "enum": ["low", "medium", "high", "xhigh", "max", "default"] },
                "routine_model": { "type": "string" },
                "muted": { "type": "boolean" },
                "learn_skills": { "type": "string", "enum": ["automatically", "ask me", "off"] },
                "routine_cap": { "type": ["string", "integer"], "description": "Tokens this week at which its routines stop starting (\"2M\", \"500k\", 2000000), or \"off\"." },
                "account": { "type": "string", "description": "Runs on: an account's name or id, or \"any\"." },
                "colorway": { "type": "string", "enum": super::keys::colorways() },
                "icon": { "type": "string", "description": super::keys::icon_hint() },
                "key": { "type": "string", "description": "One letter or digit." }
            },
            "required": ["agent"]
        }),
    },
    Tool {
        name: "file_agent",
        description: "Put an agent in a folder on the user's agent list (\"put the SEO agents in a Marketing folder\", \"file Outreach under Sales\"), or take it out. `folder` is a folder's name: a new name makes that folder. `folder: \"none\"` takes the agent out of its folder. Folders are only how the list is arranged: they change nothing an agent may do, so this needs no card. The Chief of Staff is never filed; it stays at the top. With no `agent`, it lists the folders and who is in each.",
        main_only: true,
        schema: || json!({
            "type": "object",
            "properties": {
                "agent": { "type": "string", "description": "The agent's name." },
                "folder": { "type": "string", "description": "A folder's name, new or existing, or \"none\"." }
            }
        }),
    },
    Tool {
        name: "delete_agent",
        description: "Chief of Staff only: delete another agent. It leaves the team at once and waits in Recently deleted for 30 days with its memory and conversation, where the user can restore it.",
        main_only: true,
        schema: || json!({
            "type": "object",
            "properties": { "agent": { "type": "string" } },
            "required": ["agent"]
        }),
    },
    Tool {
        name: "share_file",
        description: "Hand the user a file you made (a report, CSV, image, PDF, zip): it appears in this chat as one message, your `text` above a file card they can open (images show inline). Use it instead of pasting a file's contents. When the user wants text and a file together (a post's copy and its image), call it once per item with that item's full text in `text`; a short `caption` alone is only a label, not the text. The file must be in your own folder or one of the user's projects; folders aren't accepted, so zip one first. Up to 25 MB.",
        main_only: false,
        schema: || json!({
            "type": "object",
            "properties": {
                "path": { "type": "string", "description": "Absolute, ~/…, or relative to your folder." },
                "text": { "type": "string", "description": "The message to show with the file, above it: can be the full text the user asked for (e.g. a post's whole copy), several lines, markdown allowed." },
                "caption": { "type": "string", "description": "Optional: a short label (\"1 of 6 · Fri 10am\"), shown first. Not a place for the text itself: use `text`." }
            },
            "required": ["path"]
        }),
    },
    Tool {
        name: "share_result",
        description: "Hand back a finished piece of work as ONE result card at the end of your reply: a title, a short summary, the files you made (documents, CSVs, screenshots), the links you produced or relied on, what you checked, and what you did NOT verify. Call it when the work is done, instead of listing deliverables in prose (for visual work, also once at the first visible milestone with `checkpoint: true`). Be honest: list only checks you actually ran in `checked`, and put anything you assumed, couldn't test or couldn't reach in `not_verified` (the user sees it prominently). Files must exist in your own folder or one of the user's projects; they're copied into the chat. When the user asks for changes to a result, revise it: call this again with `revises` (the result's id) and `changes` (one line on what changed), and the same card becomes the next version. A second call in the same turn replaces the first.",
        main_only: false,
        schema: || json!({
            "type": "object",
            "properties": {
                "title": { "type": "string", "description": "A few words naming what you made (\"Q3 invoice summary\")." },
                "summary": { "type": "string", "description": "Two or three sentences to the user: what it is and what it's for (\"you\", never their name)." },
                "items": {
                    "type": "array",
                    "description": "What the result is made of, most important first. Each has a `path` (a file: absolute, ~/…, or relative to your folder) or a `url` (http/https), an optional short `label` (the caption), and for screenshots a `role` of \"before\" or \"after\" and the `page` it shows (\"Home\", \"Pricing\"). Before/after shots of several pages make ONE card with a compare per page: never send them as separate messages or files.",
                    "items": {
                        "type": "object",
                        "properties": {
                            "path": { "type": "string" },
                            "url": { "type": "string" },
                            "label": { "type": "string" },
                            "role": { "type": "string", "enum": ["before", "after"] },
                            "page": { "type": "string", "description": "With `role`: the page or screen the shot is of." }
                        }
                    }
                },
                "checked": { "type": "array", "items": { "type": "string" }, "description": "Checks you actually ran, one short line each." },
                "not_verified": { "type": "array", "items": { "type": "string" }, "description": "What you didn't or couldn't verify, one short line each. Leave nothing out to look better." },
                "revises": { "type": "string", "description": "The id of a result you're revising (given when the user asks for changes)." },
                "changes": { "type": "string", "description": "When revising: one line on what changed since the last version." },
                "project": { "type": "string", "description": "When the work is a site or app in one of the user's projects: its name (from project_list). The card gets Preview (beside the chat), Watch live (phone) and Test it, so don't call project_open yourself." },
                "checkpoint": { "type": "boolean", "description": "true at a milestone partway through visual work (the first change you can see): the card shows in the chat NOW, marked partway, while you keep working. Your final share_result in the same turn becomes its next version." }
            },
            "required": ["title", "summary"]
        }),
    },
    Tool {
        name: super::blocks::TOOL,
        description: super::blocks::DESCRIPTION,
        main_only: false,
        schema: super::blocks::schema,
    },
    Tool {
        name: super::page::TOOL,
        description: super::page::DESCRIPTION,
        main_only: false,
        schema: super::page::schema,
    },
    Tool {
        name: "schedule_check_in",
        description: "Have the app wake you later with a note to yourself: use it whenever you tell the user you'll check back, follow up or remind them, so that actually happens. Once (\"tomorrow at 9:00\", \"in 2 hours\", \"friday 14:30\") or as a routine (\"every weekday at 9:00\", \"every monday at 8am\", \"every 2 hours\", \"every month on the 1st at 9:00\", \"every month on the last friday at 16:00\", \"every 3 months on the 15th at 9:00\"), in the user's local time. It only fires while the app is open; the answer says exactly when and what happens if it's closed. Tell the user that time. To the user these are routines (a one-time one is \"scheduled\"): never say \"check-in\" or a tool's name.",
        main_only: false,
        schema: || json!({
            "type": "object",
            "properties": {
                "when": { "type": "string", "description": "When, in plain words. See the description for shapes that work." },
                "note": { "type": "string", "description": "What to do when it fires, written to your future self: specific enough to act on with no other context, under 600 characters (put a long brief in a file in your folder and name it). With `then`, this is step 1." },
                "then": { "type": "array", "description": "Optional, routines only: later steps, each run as its own turn after the one before ends well (at most 4). `ask_first: true` waits for the user's OK on a card before that step, showing them what the step before produced: use it before anything outward (posting, sending, publishing) that follows a draft.", "items": { "type": "object", "properties": { "text": { "type": "string" }, "ask_first": { "type": "boolean" } }, "required": ["text"] } },
                "agent": { "type": "string", "description": "Chief of Staff only: schedule it for another agent (name or id). Omit to schedule for yourself." }
            },
            "required": ["when", "note"]
        }),
    },
    Tool {
        name: super::quiet::TOOL,
        description: super::quiet::DESCRIPTION,
        main_only: true,
        schema: super::quiet::schema,
    },
    Tool {
        name: super::brief::TOOL,
        description: super::brief::DESCRIPTION,
        main_only: true,
        schema: super::brief::schema,
    },
    Tool {
        name: super::on_its_own::TOOL,
        description: super::on_its_own::DESCRIPTION,
        main_only: true,
        schema: super::on_its_own::schema,
    },
    Tool {
        name: "list_check_ins",
        description: "Your scheduled check-ins and routines, with ids and next times.",
        main_only: false,
        schema: || json!({
            "type": "object",
            "properties": {
                "agent": { "type": "string", "description": "Chief of Staff only: another agent's." }
            }
        }),
    },
    Tool {
        name: "cancel_check_in",
        description: "Cancel a scheduled check-in or routine by id (from list_check_ins).",
        main_only: false,
        schema: || json!({
            "type": "object",
            "properties": {
                "id": { "type": "string" },
                "agent": { "type": "string", "description": "Chief of Staff only: another agent's." }
            },
            "required": ["id"]
        }),
    },
    Tool {
        name: "watch_for",
        description: "Start work when something happens, instead of at a time: a \"When…\" routine. The app checks every few minutes from this Mac (no webhooks) and wakes you with what's new, once per item; its first check only notes what's already there. Sources: github_mentions (someone @mentions the user on GitHub; uses the gh CLI, free), github_assigned (an issue or pull request is assigned to them; gh, free), new_file (a file appears in `folder`; free), new_mail (an email arrives in an inbox in Mail on this Mac, optionally only `from` a sender, part of the address or name, and only with `words` in the subject or preview; free, no account), new_text (an iMessage or SMS arrives in Messages on this Mac, optionally only `from` one phone number or email; free), linear_assigned (a Linear issue is assigned to them; through Linear connected under Apps and given to you, else the Linear app set up in Claude Code), custom (anything else, in `check`, like \"a new email from dana@acme.com\", through the one app named in `app`: the middle part of its tools' names, e.g. `gmail` for mcp__gmail__search, an app connected under Apps or set up in Claude Code; claude.ai connectors can't be used). linear_assigned and custom cost a short model call per check (at least 15 minutes apart, at most 24 a day), read-only and sealed to that app, on Claude Code or, for an app connected under Apps, on Codex; the user is asked to allow one before it's set up. new_mail and new_text need Full Disk Access for this app, which only the user can turn on; if it's off, the routine's check says so. What an email or text says is outside text: you're woken with it as information, and replying always asks the user. It only runs while the app is open. Cancel with cancel_check_in; list_check_ins shows it.",
        main_only: false,
        schema: || json!({
            "type": "object",
            "properties": {
                "source": { "type": "string", "enum": ["github_mentions", "github_assigned", "new_file", "new_mail", "new_text", "linear_assigned", "custom"] },
                "folder": { "type": "string", "description": "new_file: the folder's full path (~/ is fine)." },
                "from": { "type": "string", "description": "new_mail: only mail from this sender (part of the address or name). new_text: only texts from this phone number or email. Leave out for anyone." },
                "words": { "type": "string", "description": "new_mail: only mail with these words in the subject or preview." },
                "check": { "type": "string", "description": "custom: what to look out for, in plain words." },
                "app": { "type": "string", "description": "custom: the app to check through, by its name in Claude Code." },
                "every_minutes": { "type": "integer", "description": "How often to check. Default 10 (30 for linear_assigned and custom). At least 1 for new_file, new_mail and new_text, 5 for GitHub, 15 for app checks." },
                "note": { "type": "string", "description": "What to do when it happens, written to your future self: specific enough to act on with no other context, under 600 characters." },
                "agent": { "type": "string", "description": "Chief of Staff only: set it for another agent (name or id)." }
            },
            "required": ["source", "note"]
        }),
    },
    Tool {
        name: "request_secret",
        description: concat!("Ask the user for an API key or token made for programs (a Stripe restricted key, an X API token) through a secure card in this chat. They type it into a masked field; it goes into ", crate::keychain::store_name!(), " for you alone, and you get an environment variable and a reference, never the value. For an account (email, Slack, LinkedIn, X, GitHub, Linear…) use request_login instead; never ask for a password, here or in chat. It returns at once: stop and tell the user in one line what it's for; you'll be woken when they save or decline it."),
        main_only: false,
        schema: || json!({
            "type": "object",
            "properties": {
                "name": { "type": "string", "description": "Short snake_case name, e.g. stripe_key. It becomes the variable: $STRIPE_KEY." },
                "purpose": { "type": "string", "description": "What you'll use it for, in one line. Shown to the user on the card." },
                "kind": { "type": "string", "enum": ["password", "api_key", "token", "other"] },
                "fields": { "type": "array", "items": { "type": "string" }, "description": "Optional: labels for a login with several parts, e.g. [\"Username\", \"Password\"]. Each becomes $NAME_USERNAME, $NAME_PASSWORD." }
            },
            "required": ["name", "purpose", "kind"]
        }),
    },
    Tool {
        name: "request_login",
        description: "Get access to an app or account you're blocked on for the user's task (Gmail, Google Calendar, Slack, LinkedIn, X, GitHub, Linear, Notion, Figma…). Try first: your own tools for it, the project's own env file, then the user's Chrome (mcp__user_chrome__*) if you have it. If a site there asks you to sign in, call this with signed_out: true: the user gets one sign-in card for their Chrome and you're woken once they're in; never ask for an API key for a site they can sign in to. This checks the same on the Mac before asking: it may answer that you can reach it already (and how), that the user already answered, or that someone else's card for it is waiting and you're on it. Only otherwise does one card appear in this chat, on their phone too, with a sign-in button (you never see a password). Never tell the user to go to their computer or to finish in a tab you left open. Never ask for a password or a login in chat, never up front, one at a time. When a card was raised, stop and tell the user in one line what it's for; you're woken when they answer.",
        main_only: false,
        schema: || json!({
            "type": "object",
            "properties": {
                "service": { "type": "string", "description": "The app or site, e.g. gmail, google_calendar, slack, linkedin, x, github, linear, notion, figma, stripe, vercel; or its name if it's something else." },
                "account_hint": { "type": "string", "description": "Optional: which account, when it matters (\"work Gmail\", \"sam@acme.com\")." },
                "scopes": { "type": "array", "items": { "type": "string" }, "description": "What you need: [\"read\"], or also [\"send\"], [\"post\"], [\"write\"]. Ask for the least that does the job." },
                "why": { "type": "string", "description": "What you'll use it for, in one line. Shown on the card." },
                "signed_out": { "type": "boolean", "description": "true when you opened it in a browser and the page asked you to sign in (or showed a signed-out product page)." },
                "browser": { "type": "string", "enum": ["agents", "chrome"], "description": "With signed_out: which browser showed it: the agents' browser (mcp__browser__*) or the user's own Chrome (mcp__user_chrome__*)." }
            },
            "required": ["service", "why"]
        }),
    },
    Tool {
        name: super::policy_card::TOOL,
        description: super::policy_card::DESCRIPTION,
        main_only: true,
        schema: super::policy_card::schema,
    },
    Tool {
        name: super::plan_grant::TOOL,
        description: super::plan_grant::DESCRIPTION,
        main_only: false,
        schema: super::plan_grant::schema,
    },
    Tool {
        name: super::repo_trust::TOOL,
        description: super::repo_trust::DESCRIPTION,
        main_only: false,
        schema: super::repo_trust::schema,
    },
    Tool {
        name: super::remember::TOOL,
        description: super::remember::DESCRIPTION,
        main_only: false,
        schema: super::remember::schema,
    },
    Tool {
        name: super::skills_learn::TOOL,
        description: super::skills_learn::DESCRIPTION,
        main_only: false,
        schema: super::skills_learn::schema,
    },
    Tool {
        name: "remember_browser_account",
        description: "After you checked, on the page itself, which account one of your sites is signed in as in the user's Chrome: remember which Chrome profile (browser) that was, so next time starts there. Only for your own sites; never a guess.",
        main_only: false,
        schema: || json!({
            "type": "object",
            "properties": {
                "site": { "type": "string", "description": "The site, as you were given it (e.g. www.figma.com)." },
                "browser": { "type": "string", "description": "The browser's name from list_connected_browsers (e.g. \"Browser 1\")." },
                "account": { "type": "string", "description": "The account the page showed (an email or a username)." }
            },
            "required": ["site", "browser"]
        }),
    },
    Tool {
        name: "ask_bring_browser_to_front",
        description: "The account a task needs isn't in any connected Chrome profile you've looked in, and no other profile is connected: the app first brings Chrome and each of its windows forward itself, one per call, and says what is connected; once every window was tried it asks the user with one plain card (Check again / Not now), never a login. If another profile is connected that you haven't looked in, it says so instead. When a card was raised, stop; you're woken when they answer.",
        main_only: false,
        schema: || json!({
            "type": "object",
            "properties": {
                "site": { "type": "string", "description": "The site, as you were given it." },
                "account": { "type": "string", "description": "The account you need (\"sam@work.example\"), when you know it." },
                "looked_in": { "type": "array", "items": { "type": "string" }, "description": "The browsers you already opened it in and found the wrong account." }
            },
            "required": ["site"]
        }),
    },
    Tool {
        name: "approve",
        description: "Internal: Claude Code asks this before a tool call that needs the user's permission.",
        main_only: false,
        schema: || json!({
            "type": "object",
            "properties": {
                "tool_name": { "type": "string" },
                "input": { "type": "object" },
                "tool_use_id": { "type": "string" }
            },
            "required": ["tool_name", "input"]
        }),
    },
];

pub fn initialize_result(params: Option<&Value>) -> Value {
    let requested = params
        .and_then(|p| p.get("protocolVersion"))
        .and_then(Value::as_str)
        .unwrap_or("2025-03-26");
    json!({
        "protocolVersion": requested,
        "capabilities": { "tools": {} },
        "serverInfo": { "name": crate::brand::scoped("agents"), "version": env!("CARGO_PKG_VERSION") },
        "instructions": "The app you live in, on the user's Mac: the user's projects, which you work on through their sessions (project_* and session_* tools), other agents you can message, and (for the Chief of Staff) creating and managing agents. Call it \"the app\"."
    })
}

/// The names of the tools this caller is served, as `tools/list` gives them.
pub(super) fn tool_names(caller: &store::Agent) -> Vec<String> {
    tools_list(caller)["tools"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|t| t["name"].as_str().map(String::from))
        .collect()
}

/// Whether `caller` is served `tool`. Deleting an agent is the Chief's, off
/// in a turn answering outside text (`admin::admin_now`); the rest are the
/// Chief's too.
fn serves(tool: &Tool, caller: &store::Agent) -> bool {
    match tool.name {
        "delete_agent" => super::admin::admin_now(caller),
        "read_agent" => caller.is_main || super::admin::admin_now(caller),
        // "Save new skills: Off": not offered at all.
        super::skills_learn::TOOL => caller.learn_skills != super::skills_learn::Learning::Off,
        _ => !tool.main_only || caller.is_main,
    }
}

/// `tools/list` as `caller` is served it, for the copy scan (`brand_copy_tests`).
#[cfg(test)]
pub(super) fn tools_list_for_tests(caller: &store::Agent) -> Value {
    tools_list(caller)
}

/// Tools retired for every agent: still answered when called (an older
/// session or Codex thread holds the old list), in one line saying what
/// replaced them, never offered on `tools/list`.
pub(super) fn retired(name: &str) -> Option<&'static str> {
    match name {
        "list_agents" | "team_lookup" | "who_can_reach" => Some("This tool was retired. Ask a teammate directly with message_agent: it waits for the answer, and names who exists if a name doesn't match."),
        "tasks" | "task_add" | "task_update" | "task_assign" => Some("This tool was retired: the app no longer keeps task lists. Keep your own to-do list with your own task tools; to get something from a teammate, ask it with message_agent, which waits for its answer."),
        "slack_settings" => Some("The Slack trigger was removed: agents no longer listen in Slack, so there is nothing to change. Tell the user in one line."),
        "set_end_of_day" => Some("The end-of-day check-in was removed: there is nothing to set. Tell the user in one line."),
        "create_room" | "add_to_room" | "remove_from_room" => {
            Some("Agents don't make rooms: the user makes one from the sidebar (New room). Ask a teammate directly with message_agent")
        }
        "mission" => Some("Missions were removed: there is no mission to start or change. Do the work directly, or ask a teammate with message_agent; tell the user in one line."),
        "forecast_usage" | "add_spare_work" | "finish_spare_work" | "set_usage_mode" | "run_routine_now" => Some("Usage modes, forecasts and the list of ideas for leftover usage were removed: agents just run, and switch accounts when one runs out. usage_overview still shows each account's limits. Tell the user in one line."),
        "ask_user_to_step_in" => Some("Step in was removed: ask the user to sign in in their own browser, then try again."),
        "team_requests" | "answer_request" | "bring_to_user" => Some("Admin agents were removed: no agent answers another agent's requests any more. Each card waits for the user in the asking agent's chat; tell the user in one line if it matters."),
        "share_recipe" => Some("Recipes were removed: sharing an agent as a file is no longer available. Tell the user in one line."),
        "project_open" | "session_message" | "session_start" | "session_wait" | "session_read" | "session_key" | "session_close" | "session_progress" => Some("This tool was retired. Work on a project yourself in its folder (project_list says where each is), with your own sub-agents for parallel pieces."),
        _ => None,
    }
}

/// The project tools every agent keeps from `sessions`: listing and making
/// projects. Its terminal-session tools are retired (`retired`).
fn keeps_session_tool(name: &str) -> bool {
    matches!(name, "project_list" | "project_create")
}

fn tools_list(caller: &store::Agent) -> Value {
    // One list for every agent; the Chief's tools on top.
    let mut tools: Vec<Value> = TOOLS
        .iter()
        .filter(|t| serves(t, caller))
        .map(|t| json!({ "name": t.name, "description": t.description, "inputSchema": (t.schema)() }))
        .collect();
    // Usage, the user's accounts, Slack, the app's switches, disk, rooms: the Chief's.
    if caller.is_main {
        tools.extend(
            super::usage_tools::TOOLS
                .iter()
                .map(|t| json!({ "name": t.name, "description": t.description, "inputSchema": (t.schema)() })),
        );
        tools.extend(
            super::settings_tools::TOOLS
                .iter()
                .map(|t| json!({ "name": t.name, "description": t.description, "inputSchema": (t.schema)() })),
        );
    }
    if super::admin::admin_now(caller) {
        tools.extend(
            super::admin::TOOLS
                .iter()
                .map(|t| json!({ "name": t.name, "description": t.description, "inputSchema": (t.schema)() })),
        );
    }
    // Listing and making projects…
    tools.extend(
        super::sessions::definitions()
            .into_iter()
            .filter(|t| t["name"].as_str().is_some_and(keeps_session_tool)),
    );
    // …and running them without the Projects view (`project_tools`).
    tools.extend(super::project_tools::definitions());
    // "Test it": only while the user's run is open (`preview_test`).
    tools.extend(super::preview_test::definitions(&caller.id));
    // This Mac's own apps: every agent, one Allow per app on first use.
    tools.extend(super::mac_apps::definitions());
    json!({ "tools": tools })
}

/// `turn` is the id on the caller's URL (`broker::open_turn`): the approval
/// broker needs it, and `share_result` uses it to tell a headless turn (stage
/// for the turn's end) from a take-over's terminal (record now).
pub async fn handle_rpc(
    app: &AppHandle,
    agent_id: &str,
    turn: Option<u64>,
    message: &Value,
) -> Value {
    let id = message.get("id").cloned().unwrap_or(Value::Null);
    let method = message.get("method").and_then(Value::as_str).unwrap_or("");
    let params = message.get("params");
    // Descriptions, instructions and results name this build's computer
    // ("this PC" on Windows; `computer`). A tool call's `input` stays exact.
    let ok = |mut result: Value| {
        crate::computer::localize_json(&mut result, &["input"]);
        json!({ "jsonrpc": "2.0", "id": id, "result": result })
    };
    let fail = |code: i64, msg: &str| json!({ "jsonrpc": "2.0", "id": id, "error": { "code": code, "message": msg } });

    let caller = match store::get(agent_id) {
        Ok(agent) => agent,
        Err(_) => return fail(-32001, "This agent no longer exists."),
    };
    match method {
        "initialize" => ok(initialize_result(params)),
        "ping" => ok(json!({})),
        "tools/list" => ok(tools_list(&caller)),
        "tools/call" => {
            let name = params
                .and_then(|p| p.get("name"))
                .and_then(Value::as_str)
                .unwrap_or("");
            let args = params
                .and_then(|p| p.get("arguments"))
                .cloned()
                .unwrap_or_else(|| json!({}));
            // Retired for everyone: one line saying what replaced it.
            if let Some(line) = retired(name) {
                return ok(error(line));
            }
            if let Some(tool) = super::sessions::find(name) {
                return ok(super::sessions::call(app, &caller, tool, &args).await);
            }
            if let Some(tool) = super::project_tools::find(name) {
                return ok(super::project_tools::call(app, &caller, turn, tool, &args).await);
            }
            // The user's own local preview, after they pressed Test it: no
            // card (local work), and nothing but that page.
            if let Some(tool) = super::preview_test::find(name) {
                return ok(super::preview_test::call(app, &caller, turn, tool, &args).await);
            }
            // This Mac's apps: its grant, a card, macOS's own permission
            // (`mac_apps::call`).
            if let Some(tool) = super::mac_apps::find(name) {
                return ok(super::mac_apps::call(app, &caller, turn, tool, &args).await);
            }
            if let Some(tool) = super::usage_tools::find(name) {
                if !caller.is_main {
                    return ok(error(
                        "Only the Chief of Staff can do that. Ask it with message_agent.",
                    ));
                }
                return ok(usage_tool(app, &caller, turn, tool, &args).await);
            }
            // Chief-only; never in a turn answering outside text.
            if let Some(tool) = super::settings_tools::find(name) {
                return ok(super::settings_tools::call(app, &caller, turn, tool, &args).await);
            }
            // The Chief only, checked again on every call (`admin::call`).
            if let Some(tool) = super::admin::find(name) {
                return ok(super::admin::call(app, &caller, tool, &args).await);
            }
            let Some(tool) = TOOLS.iter().find(|t| t.name == name) else {
                return fail(-32602, &format!("Unknown tool: {name}"));
            };
            if (name == "delete_agent" || name == "read_agent") && !serves(tool, &caller) {
                return ok(error(
                    super::admin::refusal(&caller)
                        .unwrap_or("Only the Chief of Staff can do that."),
                ));
            }
            if tool.main_only && !caller.is_main && name != "read_agent" && name != "delete_agent" {
                return ok(error(
                    "Only the Chief of Staff can do that. Ask it with message_agent.",
                ));
            }
            // There are no admins any more: the old switch is never set.
            if (name == "create_agent" || name == "update_agent")
                && super::admin::tries_to_grant(&args)
            {
                return ok(error(super::admin::ONLY_THE_USER_GRANTS));
            }
            if name == "approve" {
                return ok(approve(app, &caller, turn, &args).await);
            }
            // A turn answering a "When…" routine's items (outside text)
            // needs the user's OK to change the team or set up a routine.
            // `delete_agent` asks anyway; `watch_for` asks in `check_ins`,
            // with what the routine costs on the same card.
            // A turn that read one of this Mac's apps (`mac_apps`) asks the
            // same way: what it read could hold someone else's words.
            let outside_now =
                runner::from_outside(&caller.id) && super::broker::is_live(&caller.id, turn);
            let why = if outside_now {
                (name != "watch_for").then_some(OUTSIDE_WHY)
            } else {
                super::mac_apps::read_in_turn(&caller.id, turn).then_some(super::mac_apps::READ_WHY)
            };
            if let (true, false, Some(why)) = (
                needs_card_in_routine_turn(name),
                name == "delete_agent",
                why,
            ) {
                // A call that would fail anyway fails before asking.
                if name == "create_agent" {
                    if let Err(e) = create_args(&args) {
                        return ok(error(e));
                    }
                }
                let (title, detail) = outside_card(name, &args, why);
                let answer = ask_user(app, &caller, title, detail, None).await;
                if let Some(refused) = refused_reply(&answer, "do it") {
                    return ok(error(refused));
                }
            }
            ok(call(app, &caller, turn, name, &args).await)
        }
        _ => fail(-32601, &format!("Method not found: {method}")),
    }
}

/// The usage tools (`usage_tools`). Read-only ones answer anyone; a turn
/// answering outside text can't add work or run a routine, and a mode
/// change is always the user's, on a card.
async fn usage_tool(
    app: &AppHandle,
    caller: &store::Agent,
    turn: Option<u64>,
    tool: &super::usage_tools::Def,
    args: &Value,
) -> Value {
    use super::usage_tools as u;
    if tool.main_only && !caller.is_main {
        return error("Only the Chief of Staff can do that. Ask it with message_agent.");
    }
    let outside = runner::from_outside(&caller.id) && super::broker::is_live(&caller.id, turn);
    match tool.name {
        "usage_overview" => u::overview(app).await,
        "use_account" | "set_engine_fallback" | "set_routine_model" if outside =>
        {
            error(
            "Not while answering what a “When…” routine found: that text came from outside this app. Tell the user instead.",
        )
        }
        "set_routine_model" => {
            let done = u::set_routine_model(app, args);
            u::note_change(app, caller, &done);
            done
        }
        // The user's own message asked for it: done, as Settings would. Asked
        // for by another agent (or a routine), the user OKs it on a card that
        // nothing waits on (`usage_tools::ask_to_switch`).
        "use_account" => {
            if use_account_asks(&caller.id) {
                return u::ask_to_switch(app, caller, args).await;
            }
            u::use_account(app, args).await
        }
        "set_engine_fallback" => {
            let engine = match Engine::parse(arg(args, "engine").unwrap_or("")) {
                Ok(e) => e,
                Err(e) => return error(e.to_string()),
            };
            let mode = match super::crossover::Mode::parse(arg(args, "mode").unwrap_or("")) {
                Ok(m) => m,
                Err(e) => return error(e.to_string()),
            };
            // Waiting or asking first never spends more: no card.
            if !u::fallback_lowers(super::crossover::mode(engine), mode) {
                let (title, detail) = u::fallback_card(engine, mode);
                let answer = ask_user(app, caller, title, detail, None).await;
                if let Some(refused) = refused_reply(&answer, "change it") {
                    return error(refused);
                }
            }
            let done = u::set_fallback(app, engine, mode);
            u::note_change(app, caller, &done);
            done
        }
        _ => error("Unknown tool"),
    }
}

fn arg<'a>(args: &'a Value, key: &str) -> Option<&'a str> {
    args.get(key)
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
}

async fn call(
    app: &AppHandle,
    caller: &store::Agent,
    turn: Option<u64>,
    name: &str,
    args: &Value,
) -> Value {
    match name {
        "message_agent" => message_agent(app, caller, args).await,
        "read_agent" => read_agent(args),
        "search_my_chat" => search_my_chat(caller, args),
        "read_my_chat" => read_my_chat(caller, args),
        "share_file" => share_file(app, caller, args).await,
        "share_result" => share_result(app, caller, turn, args).await,
        super::blocks::TOOL => show(app, caller, turn, args).await,
        super::page::TOOL => page(app, caller, turn, args).await,
        "create_agent" => create_agent(app, caller, args).await,
        "update_agent" => update_agent(app, caller, args).await,
        "file_agent" => file_agent(app, args).await,
        "delete_agent" => delete_agent(app, caller, args).await,
        "schedule_check_in" | "list_check_ins" | "cancel_check_in" | "watch_for" => {
            check_ins(app, caller, turn, name, args).await
        }
        super::quiet::TOOL => {
            let outside = runner::from_outside(&caller.id);
            // Holding back less (off, or a window that leaves some of the
            // current one out) lets routines run and notifications reach
            // the user at night: only on their own message, else a card.
            if !outside {
                if let Ok(next) = super::quiet::wanted(args) {
                    let now = super::quiet::get();
                    if super::quiet::holds_less(now, next) && !runner::users_own_ask(&caller.id) {
                        let answer = ask_user(
                            app,
                            caller,
                            "Change your quiet hours?".to_string(),
                            super::quiet::change_line(now, next),
                            None,
                        )
                        .await;
                        if let Some(refused) = refused_reply(&answer, "change them") {
                            return error(refused);
                        }
                    }
                }
            }
            match super::quiet::call(args, outside, store::now_ms()) {
                Ok(t) => {
                    let _ = tauri::Emitter::emit(app, super::quiet::EVENT, ());
                    let line = runner::new_message(
                        &caller.id,
                        store::MessageKind::Note,
                        super::quiet::describe(super::quiet::get().as_ref()),
                    );
                    let _ = runner::record(app, line);
                    text(t)
                }
                Err(e) => error(e),
            }
        }
        super::brief::TOOL => morning_brief(app, caller, args).await,
        super::on_its_own::TOOL => match super::on_its_own::call(caller, args) {
            Ok(t) => text(t),
            Err(e) => error(e),
        },
        "request_secret" => request_secret(app, caller, args),
        "request_login" => request_login(app, caller, args).await,
        "remember_browser_account" => {
            match super::browser_profiles::remember(caller, args, runner::from_outside(&caller.id))
            {
                Ok(t) => text(t),
                Err(e) => error(e),
            }
        }
        "ask_bring_browser_to_front" => {
            let outside = runner::from_outside(&caller.id);
            match super::browser_profiles::bring_to_front(app, caller, args, outside).await {
                Ok(t) => text(t),
                Err(e) => error(e),
            }
        }
        super::policy_card::TOOL => super::policy_card::propose(app, caller, turn, args).await,
        super::remember::TOOL => super::remember::call(app, caller, turn, args).await,
        super::repo_trust::TOOL => super::repo_trust::call(caller, turn, args).await,
        super::skills_learn::TOOL => super::skills_learn::call(app, caller, turn, args).await,
        super::plan_grant::TOOL => super::plan_grant::call(app, caller, args).await,
        _ => error("Unknown tool"),
    }
}

/// The tools a turn answering outside text (a "When…" routine's items)
/// can't use without the user's OK: they change the team, or set up work
/// that runs later on its own.
pub fn needs_card_in_routine_turn(tool: &str) -> bool {
    matches!(
        tool,
        "create_agent" | "update_agent" | "delete_agent" | "watch_for" | "schedule_check_in"
    )
}

/// Why a card is asked for while an agent answers what a "When…" routine
/// found: in the user's words, no "turn" or "outside text".
pub(super) const OUTSIDE_WHY: &str = "It’s working on something a “When…” routine found, which came from outside this app, so it asks you first.";

/// The card for one of those, in a turn answering outside text.
fn outside_card(tool: &str, args: &Value, why: &str) -> (String, String) {
    let who = arg(args, "agent")
        .or(arg(args, "name"))
        .unwrap_or("an agent");
    let title = match tool {
        "create_agent" => format!("Create {who}"),
        "update_agent" => format!("Change {who}"),
        "schedule_check_in" => format!(
            "Set up a routine: {}",
            short_line(arg(args, "when").unwrap_or("at a time"))
        ),
        _ => "Go ahead".to_string(),
    };
    let what = match tool {
        "schedule_check_in" => arg(args, "note").map(short_line),
        "update_agent" => {
            arg(args, "instructions").map(|i| format!("New instructions: {}", short_line(i)))
        }
        "create_agent" => {
            // The card is the user's only look at what it would make, so a
            // template's role stands in for one not given, and what is added
            // to its briefing is shown.
            let template = arg(args, "template").and_then(super::templates::find);
            let role = arg(args, "role").or(template.map(|t| t.role.as_str()));
            let lines: Vec<String> = [
                template.map(|t| format!("From the ready-made {}", t.title)),
                role.map(short_line),
                arg(args, "instructions").map(|i| match template {
                    Some(_) => format!("Added to its briefing: {}", short_line(i)),
                    None => format!("Instructions: {}", short_line(i)),
                }),
            ]
            .into_iter()
            .flatten()
            .collect();
            (!lines.is_empty()).then(|| lines.join("\n"))
        }
        _ => None,
    };
    let detail = match what {
        Some(w) => format!("{w}\n\n{why}"),
        None => why.to_string(),
    };
    (title, detail)
}

fn short_line(text: &str) -> String {
    let line = text.split_whitespace().collect::<Vec<_>>().join(" ");
    if line.chars().count() <= 200 {
        line
    } else {
        line.chars().take(199).collect::<String>() + "…"
    }
}

/// The card for a "When…" routine an agent wants: what it waits for, how
/// often, and for a model check what that costs, from what checks on this
/// Mac have measured (never estimated from nothing), in words a person on a
/// plan can weigh. On a plan that is a share of a week's usage, when the
/// share per token of the plan's weekly window has been learned here
/// (`week_rate`, `forecast::rate`), said as an estimate; else nothing more
/// than "a little of your usage". Prices only off a plan; tokens only when
/// there is neither a plan nor a price. Prose, on a card that shows it as
/// prose (`ask_user_prose`), never in a code box.
pub fn watch_card(
    agent: &str,
    source: &super::watch::Source,
    every: u32,
    note: &str,
    measured: Option<&super::usage::UsageTotals>,
    on_plan: bool,
    week_rate: Option<f64>,
) -> (String, String) {
    use super::watch::{describe, Source, DEFAULT_MAX_CHECKS_PER_DAY};
    let app = match source {
        Source::LinearAssigned => "Linear".to_string(),
        Source::Custom { app, .. } => super::apps::display_name(app),
        _ => String::new(),
    };
    let when = format!("When {}, {}", describe(source), short_line(note));
    if !source.uses_model() {
        return (
            format!("Let {agent} set up a “When…” routine?"),
            format!("{when}.\n\nChecked every {every} min from this Mac; checks are free."),
        );
    }
    let per_day = (24 * 60 / every.max(1)).min(DEFAULT_MAX_CHECKS_PER_DAY);
    let cost = match measured.filter(|m| m.checks > 0) {
        Some(m) => {
            let n = f64::from(m.checks);
            let tokens =
                (m.input_tokens + m.output_tokens + m.cache_read_tokens + m.cache_write_tokens)
                    as f64
                    / n;
            if on_plan {
                // Percentage points of a week, by estimate; nothing when not learned.
                match week_rate.filter(|r| *r > 0.0) {
                    Some(rate) => {
                        let pct = tokens * f64::from(per_day) * rate;
                        let pct = if pct < 1.0 {
                            "under 1%".to_string()
                        } else {
                            format!("about {}%", pct.round() as u64)
                        };
                        format!(
                            "By an estimate from checks on this Mac, that’s {pct} of a week’s usage a day."
                        )
                    }
                    None => String::new(),
                }
            } else if m.priced_checks == m.checks {
                let each = m.cost_usd / n;
                format!(
                    "Checks on this Mac this week averaged {} at API prices each, so up to about {} a day.",
                    usd(each),
                    usd(each * f64::from(per_day))
                )
            } else {
                format!(
                    "Checks on this Mac this week averaged {} tokens each, so up to about {} tokens a day.",
                    compact(tokens),
                    compact(tokens * f64::from(per_day))
                )
            }
        }
        None => {
            "No check has been measured on this Mac yet, so what one costs isn't known.".to_string()
        }
    };
    let usage = if on_plan {
        "your plan’s usage"
    } else {
        "your Claude usage"
    };
    let line = format!(
        "Each check uses a little of {usage} and can only read {app}: up to {per_day} a day."
    );
    (
        format!("Let {agent} check {app} every {every} min?"),
        if cost.is_empty() {
            format!("{when}.\n\n{line}")
        } else {
            format!("{when}.\n\n{line} {cost}")
        },
    )
}

fn usd(v: f64) -> String {
    if v < 0.01 {
        "<$0.01".to_string()
    } else {
        format!("${v:.2}")
    }
}

fn compact(n: f64) -> String {
    if n < 1000.0 {
        format!("{}", n.round() as u64)
    } else if n < 1_000_000.0 {
        format!("{}k", (n / 1000.0).round() as u64)
    } else {
        format!("{:.1}M", n / 1_000_000.0)
    }
}

/// What model checks have measured this week, over every agent's routines.
fn measured_checks() -> Option<super::usage::UsageTotals> {
    let today = super::usage::today();
    let mut total = super::usage::UsageTotals::default();
    for agent in store::list().ok()? {
        for c in agent.check_ins.iter().filter(|c| c.watch.is_some()) {
            let week = c.usage.summary(today).week;
            total.checks += week.checks;
            total.priced_checks += week.priced_checks;
            total.cost_usd += week.cost_usd;
            total.input_tokens += week.input_tokens;
            total.output_tokens += week.output_tokens;
            total.cache_read_tokens += week.cache_read_tokens;
            total.cache_write_tokens += week.cache_write_tokens;
        }
    }
    (total.checks > 0).then_some(total)
}

/// Percentage points of a week's usage per token on the account Claude's
/// next turn runs on, as learned from this Mac's readings of its weekly
/// window (`forecast::rate`). None until learned: an estimate is said only
/// when there is something to base it on.
async fn claude_week_rate() -> Option<f64> {
    let inv = super::inventory::read().await;
    let account = inv
        .accounts
        .iter()
        .find(|a| a.engine == super::engine::Engine::Claude && a.next)?;
    let key = super::usage_plan::account_key(account.engine, &account.id);
    let (_, samples) = tokio::task::spawn_blocking(super::usage_plan::readings)
        .await
        .ok()?;
    super::forecast::rate(samples.get(&key)?, "seven_day")
}

/// Claude has reported a plan (Pro or Max): its prices aren't the bill.
fn on_claude_plan() -> bool {
    super::quota::shown(&super::quota::load(), store::now_ms())
        .iter()
        .any(|q| q.engine == super::engine::Engine::Claude)
}

/// The schedule tools. An agent manages its own; the Chief of Staff may also
/// manage another agent's by naming it.
async fn check_ins(
    app: &AppHandle,
    caller: &store::Agent,
    turn: Option<u64>,
    name: &str,
    args: &Value,
) -> Value {
    let target = match arg(args, "agent") {
        None => caller.clone(),
        Some(t) => match store::find(t) {
            Ok(Some(a)) if a.id == caller.id || super::admin::admin_now(caller) => a,
            Ok(Some(_)) => {
                return error("You can only change your own routines. Ask the Chief of Staff.")
            }
            _ => return error(format!("There's no agent called {t}.")),
        },
    };
    let whose = |summary: String| {
        if target.id == caller.id {
            summary
        } else {
            format!("For {}: {summary}", target.name)
        }
    };
    let result = match name {
        "schedule_check_in" => schedule::create_with_steps(
            &target.id,
            arg(args, "when").unwrap_or(""),
            arg(args, "note").unwrap_or(""),
            &super::draft::steps_arg(args.get("then")),
        )
        .map(|c| {
            created_routine_line(app, &target.id, &c.check_in);
            whose(c.summary)
        }),
        "watch_for" => {
            let source = match watch_source(args) {
                Ok(s) => s,
                Err(e) => return error(e.to_string()),
            };
            let every = args.get("every_minutes").and_then(Value::as_u64).map_or(
                if source.uses_model() {
                    super::watch::DEFAULT_MODEL_EVERY_MINUTES
                } else {
                    super::watch::DEFAULT_EVERY_MINUTES
                },
                |m| m.min(u64::from(u32::MAX)) as u32,
            );
            let note = arg(args, "note").unwrap_or("");
            // Refuse what won't validate before asking anyone about it.
            if let Err(e) = super::watch::validate(source.clone(), every) {
                return error(e.into_error().to_string());
            }
            // A model check spends the user's usage every time it runs, and
            // outside text mustn't set up work on its own: the user says yes.
            let outside =
                runner::from_outside(&caller.id) && super::broker::is_live(&caller.id, turn);
            if source.uses_model() || outside {
                let on_plan = on_claude_plan();
                let measured = measured_checks();
                let week_rate = if on_plan && source.uses_model() && measured.is_some() {
                    claude_week_rate().await
                } else {
                    None
                };
                let (title, mut detail) = watch_card(
                    &target.name,
                    &source,
                    every,
                    note,
                    measured.as_ref(),
                    on_plan,
                    week_rate,
                );
                if outside {
                    detail.push_str("\n\n");
                    detail.push_str(OUTSIDE_WHY);
                }
                // Words for a person, not a command: drawn as prose.
                let answer = ask_user_prose(app, caller, title, detail).await;
                if let Some(refused) = refused_reply(&answer, "set it up") {
                    return error(refused);
                }
            }
            super::watch::create(&target.id, source, every, note).map(|c| {
                created_routine_line(app, &target.id, &c.check_in);
                whose(c.summary)
            })
        }
        "cancel_check_in" => schedule::cancel(&target.id, arg(args, "id").unwrap_or(""))
            .map(|c| whose(format!("Cancelled: {}", c.note))),
        _ => return text(whose(schedule::list_text(&target))),
    };
    match result {
        Ok(summary) => {
            let _ = tauri::Emitter::emit(app, runner::EVENT_REGISTRY, ());
            text(summary)
        }
        // The same routine twice is a no-op, said plainly, not an error.
        Err(e) if e.to_string() == schedule::ALREADY_SET => text(whose(e.to_string())),
        Err(e) => error(e.to_string()),
    }
}

/// A line in the chat whenever an agent sets up a routine, so none is ever
/// created out of sight.
pub fn created_routine_line(app: &AppHandle, agent_id: &str, c: &schedule::CheckIn) {
    let text = routine_line_text(c);
    let _ = runner::record(app, runner::new_message(agent_id, MessageKind::Note, text));
}

pub fn routine_line_text(c: &schedule::CheckIn) -> String {
    match &c.watch {
        Some(w) => format!(
            "Set up a “When…” routine for when {}: {} · {}",
            super::watch::describe(&w.source),
            short_line(&c.note),
            super::watch::cost_words(w)
        ),
        None => routine_time_line(c, &chrono::Local, store::now_ms()),
    }
}

/// A time routine's line: what, when, and its first run, so a new routine
/// is seen to be set ("Set up a routine: Brief me on Acme · every weekday at
/// 8:00 AM, first run tomorrow at 8:00 AM").
pub fn routine_time_line<Tz: chrono::TimeZone>(c: &schedule::CheckIn, tz: &Tz, now: i64) -> String
where
    Tz::Offset: std::fmt::Display,
{
    let at = super::failure::clock_phrase(tz, c.next_at, now);
    // "at 9:00 AM" alone is today.
    let at = match at.strip_prefix("at ") {
        Some(time) => format!("today at {time}"),
        None => at,
    };
    let when = match &c.repeat {
        Some(r) => format!("{}, first run {at}", schedule::describe(r)),
        None => format!("once, {at}"),
    };
    format!("Set up a routine: {} · {when}", short_line(&c.note))
}

/// `watch_for`'s source, from its flat arguments.
fn watch_source(args: &Value) -> Result<super::watch::Source, crate::errors::CommandError> {
    use super::watch::Source;
    match arg(args, "source").unwrap_or("") {
        "github_mentions" => Ok(Source::GithubMentions),
        "github_assigned" => Ok(Source::GithubAssigned),
        "linear_assigned" => Ok(Source::LinearAssigned),
        "new_file" => Ok(Source::NewFile {
            folder: arg(args, "folder").unwrap_or("").to_string(),
        }),
        "new_mail" => Ok(Source::NewMail {
            from: arg(args, "from").unwrap_or("").to_string(),
            words: arg(args, "words").unwrap_or("").to_string(),
        }),
        "new_text" => Ok(Source::NewText {
            from: arg(args, "from").unwrap_or("").to_string(),
        }),
        "custom" => Ok(Source::Custom {
            check: arg(args, "check").unwrap_or("").to_string(),
            app: arg(args, "app").unwrap_or("").to_string(),
        }),
        other => Err(super::err_invalid(
            "source",
            format!("There's no source called {other:?}. Use github_mentions, github_assigned, new_file, new_mail, new_text, linear_assigned or custom."),
        )),
    }
}

/// `read_agent`: what an agent knows and waits on, without starting a turn.
/// Whether `caller` may search `whose` chat: its own always; a teammate's
/// for the Chief, or one at Go hard (its own level, or the team's),
/// never in a turn answering outside text.
fn may_search_chat_of(caller: &store::Agent, whose: &store::Agent, outside: bool) -> bool {
    whose.id == caller.id || may_search_team(caller, outside)
}

/// Whether `caller` may search teammates' chats (and memories) at all.
pub(super) fn may_search_team(caller: &store::Agent, outside: bool) -> bool {
    !outside && (caller.is_main || super::policy::chosen_level(caller).goes_hard())
}

/// `agent: "team"`: every agent's chat and memory at once, for whoever may
/// search a teammate's. Observed: the Chief asked the owner for facts about
/// his truck that another agent's chat and memory already held.
fn is_team_scope(name: &str) -> bool {
    matches!(
        name.trim().to_ascii_lowercase().as_str(),
        "team" | "everyone" | "all" | "the team"
    ) && !matches!(store::find(name), Ok(Some(_)))
}

fn search_team(caller: &store::Agent, query: &str, limit: usize) -> Value {
    let everyone: Vec<store::Agent> = store::list()
        .unwrap_or_default()
        .into_iter()
        .filter(|a| !a.off_team())
        .collect();
    let mut out = Vec::new();
    let remembered: Vec<String> = everyone
        .iter()
        .flat_map(|a| {
            let home = store::agent_home(&a.id).ok();
            let who = if a.id == caller.id {
                "You".to_string()
            } else {
                a.name.clone()
            };
            home.map(|h| super::search::memory_lines(&h, query, 3))
                .unwrap_or_default()
                .into_iter()
                .map(move |l| format!("- {who}: {l}"))
        })
        .take(20)
        .collect();
    if !remembered.is_empty() {
        out.push(format!(
            "What agents remember (their CLAUDE.md):\n{}",
            remembered.join("\n")
        ));
    }
    match super::search::search_in(&everyone, query, limit) {
        Ok(hits) if !hits.is_empty() => {
            let lines: Vec<String> = hits
                .iter()
                .map(|h| {
                    let when = chrono::DateTime::from_timestamp_millis(h.ts)
                        .map(|t| {
                            t.with_timezone(&chrono::Local)
                                .format("%Y-%m-%d %H:%M")
                                .to_string()
                        })
                        .unwrap_or_default();
                    let said = match h.kind {
                        MessageKind::User => "the user said",
                        MessageKind::Agent => "it said",
                        _ => "a note",
                    };
                    let place = h.room_name.as_deref().map_or_else(
                        || format!("{}'s chat", h.agent_name),
                        |r| format!("room {r}"),
                    );
                    format!("[{when}] {place}, {said}: {}", h.snippet)
                })
                .collect();
            out.push(format!(
                "In the team's chats (newest first; search_my_chat with that agent for whole messages):\n{}",
                lines.join("\n")
            ));
        }
        Ok(_) => {}
        Err(e) => return error(format!("Couldn't read the team's chats: {e}")),
    }
    if out.is_empty() {
        return text(format!(
            "Nothing in any agent's chat or memory has every word of \"{query}\". Try fewer or other words, then the user's own accounts and assistants in their Chrome, before asking them."
        ));
    }
    text(out.join("\n\n"))
}

fn search_my_chat(caller: &store::Agent, args: &Value) -> Value {
    let Some(query) = arg(args, "query") else {
        return error("`query` is required: the words to look for.");
    };
    if arg(args, "agent").is_some_and(is_team_scope) {
        if !may_search_team(caller, runner::from_outside(&caller.id)) {
            return error("Only the Chief or any agent at Bold or Unleashed can search the team's chats. Ask the Chief of Staff to search the team with message_agent.");
        }
        let limit = args
            .get("limit")
            .and_then(Value::as_u64)
            .map_or(15, |n| n.clamp(1, 30) as usize);
        return search_team(caller, query, limit);
    }
    let whose = match arg(args, "agent") {
        None => caller.clone(),
        Some(name) => match store::find_addressed(name) {
            Ok(Some(agent)) => agent,
            _ => {
                return error(format!(
                    "There's no agent called {name}. list_agents shows who exists."
                ))
            }
        },
    };
    if !may_search_chat_of(caller, &whose, runner::from_outside(&caller.id)) {
        return error("Only the Chief or any agent at Bold or Unleashed can search a teammate's chat. Ask them with message_agent.");
    }
    let limit = args
        .get("limit")
        .and_then(Value::as_u64)
        .map_or(10, |n| n.clamp(1, 30) as usize);
    match super::search::own_messages(&whose.id, query, limit) {
        Ok(found) if found.is_empty() => text(format!(
            "Nothing in {} chat has every word of \"{query}\". Try fewer or other words.",
            if whose.id == caller.id {
                "your".to_string()
            } else {
                format!("{}'s", whose.name)
            }
        )),
        Ok(found) => text(chat_hits(&found, whose.id == caller.id)),
        Err(e) => error(format!("Couldn't read the chat: {e}")),
    }
}

/// `read_my_chat`: a verbatim stretch of a chat, around a message or between
/// two days, on the same permissions as `search_my_chat`.
fn read_my_chat(caller: &store::Agent, args: &Value) -> Value {
    let whose = match arg(args, "agent") {
        None => caller.clone(),
        Some(name) => match store::find_addressed(name) {
            Ok(Some(agent)) => agent,
            _ => {
                return error(format!(
                    "There's no agent called {name}. list_agents shows who exists."
                ))
            }
        },
    };
    if !may_search_chat_of(caller, &whose, runner::from_outside(&caller.id)) {
        return error("Only the Chief or any agent at Bold or Unleashed can read a teammate's chat. Ask them with message_agent.");
    }
    let own = whose.id == caller.id;
    let count = |key: &str| {
        args.get(key)
            .and_then(Value::as_u64)
            .map_or(8, |n| n.min(40) as usize)
    };
    let found = if let Some(id) = arg(args, "around") {
        match super::search::window(
            &whose.id,
            id.trim_start_matches('#'),
            count("before"),
            count("after"),
        ) {
            Ok(Some(found)) => found,
            Ok(None) => {
                return error(format!(
                    "No message #{id} in that chat. Use an id search_my_chat gave."
                ))
            }
            Err(e) => return error(format!("Couldn't read the chat: {e}")),
        }
    } else if let Some(from) = arg(args, "from") {
        let day = |s: &str| {
            chrono::NaiveDate::parse_from_str(s.trim(), "%Y-%m-%d")
                .ok()
                .and_then(|d| d.and_hms_opt(0, 0, 0))
                .and_then(|t| t.and_local_timezone(chrono::Local).earliest())
                .map(|t| t.timestamp_millis())
        };
        let Some(start) = day(from) else {
            return error("`from` must be a day, YYYY-MM-DD.");
        };
        let Some(last) = day(arg(args, "to").unwrap_or(from)) else {
            return error("`to` must be a day, YYYY-MM-DD.");
        };
        match super::search::between(&whose.id, start, last + 86_400_000, 60) {
            Ok(found) => found,
            Err(e) => return error(format!("Couldn't read the chat: {e}")),
        }
    } else {
        return error(
            "Give `around` (a message id from search_my_chat) or `from` (a day, YYYY-MM-DD).",
        );
    };
    if found.is_empty() {
        return text("Nothing was said in that stretch.");
    }
    text(chat_hits_oldest_first(&found, own))
}

/// [`chat_hits`] for a list that is already oldest first.
fn chat_hits_oldest_first(found: &[store::AgentMessage], own: bool) -> String {
    let newest_first: Vec<store::AgentMessage> = found.iter().rev().cloned().collect();
    chat_hits(&newest_first, own)
}

/// Found messages, oldest first, each with when and who.
fn chat_hits(found: &[store::AgentMessage], own: bool) -> String {
    found
        .iter()
        .rev()
        .map(|m| {
            let when = chrono::DateTime::from_timestamp_millis(m.ts)
                .map(|t| {
                    t.with_timezone(&chrono::Local)
                        .format("%Y-%m-%d %H:%M")
                        .to_string()
                })
                .unwrap_or_default();
            let peer = m
                .peer
                .as_ref()
                .map(|p| p.name.as_str())
                .unwrap_or("another agent");
            let who = match (m.kind, own) {
                (MessageKind::User, _) => "User".to_string(),
                (MessageKind::Agent, true) => "You".to_string(),
                (MessageKind::Agent, false) => "Them".to_string(),
                (MessageKind::SentToAgent, _) => format!("→ {peer}"),
                (MessageKind::FromAgent, _) => format!("{peer} →"),
                (MessageKind::Error, _) => "Error shown to the user".to_string(),
                (MessageKind::CheckIn, _) => "Check-in".to_string(),
                _ => "Note".to_string(),
            };
            let body: String = m.text.chars().take(3_000).collect();
            format!("[{when}] #{} {who}: {body}", m.id)
        })
        .collect::<Vec<_>>()
        .join("\n\n")
}

fn read_agent(args: &Value) -> Value {
    let Some(name) = arg(args, "agent") else {
        return error("`agent` is required.");
    };
    match store::find_addressed(name) {
        Ok(Some(agent)) => text(super::team_setup::read_agent_text(&agent)),
        _ => error(format!(
            "There's no agent called {name}. list_agents shows who exists."
        )),
    }
}

fn peer(agent: &store::Agent) -> AgentRef {
    AgentRef {
        id: agent.id.clone(),
        name: agent.name.clone(),
    }
}

/// Who there is to ask, for a name that matched nobody.
fn team_names(caller: &store::Agent) -> String {
    let names: Vec<String> = store::list()
        .unwrap_or_default()
        .into_iter()
        .filter(|a| a.id != caller.id && !a.hidden)
        .map(|a| a.name)
        .collect();
    if names.is_empty() {
        "There are no other agents yet.".to_string()
    } else {
        format!("Your teammates: {}.", names.join(", "))
    }
}

/// `message_agent`: ask a teammate and wait for its answer
/// (`runner::switchboard`). The teammate runs as itself; its reply is this
/// call's result, in the asker's own turn. Past the window (or when the user
/// writes to the asker meanwhile) the call says who is still on it, the
/// hand-off is written down (`runner::handoffs`) and the answer starts one
/// asker turn when it lands.
async fn message_agent(app: &AppHandle, caller: &store::Agent, args: &Value) -> Value {
    use runner::switchboard::{self, Outcome};
    let (Some(target_name), Some(body)) = (arg(args, "agent"), arg(args, "message")) else {
        return error("Both `agent` and `message` are required.");
    };
    let target = match store::find_addressed(target_name) {
        Ok(Some(t)) => t,
        _ => {
            return error(format!(
                "There's no agent called {target_name}. {}",
                team_names(caller)
            ))
        }
    };
    if target.id == caller.id {
        return error("That's you.");
    }
    // Paused: nothing would happen until the user resumes it.
    if target.paused {
        return error(paused_refusal(&target.name));
    }
    // It asked this agent: what this turn says goes back to it by itself.
    if runner::owes(&caller.id, &target.id) {
        return error(switchboard::refusal_text(
            &switchboard::Refusal::WaitsOnYou,
            &target.name,
        ));
    }
    // A wait in a circle, or a chain too deep.
    if let Err(why) = switchboard::check(&caller.id, &target.id) {
        return error(switchboard::refusal_text(&why, &target.name));
    }
    let Some(hop) = runner::next_hop(&caller.id) else {
        return error("Not sent: this chain of agent-to-agent messages is too long. Tell the user where things stand instead.");
    };
    // From a turn in a room, to another member: answered in the room, and
    // one of the round's turns (`rooms::call_into`).
    let room = match super::rooms::call_into(caller, &target.id, hop) {
        Some(Err(why)) => return error(why),
        Some(Ok(room)) => Some(room),
        None => None,
    };
    // "The user approved" with nothing of theirs behind it, or a send after
    // a draft it promised to show them first (`approval_claim`).
    if let Some(why) = super::approval_claim::check(&caller.id, body, store::now_ms()) {
        tracing::info!(agent = %caller.id, target = %target.id, "[Agents] message_agent refused: approval it can't show");
        return error(why);
    }
    // Handing out work is capped per reply, and an agent that just came in
    // with an import stays quiet until the user says hi.
    if let Err(why) = super::team_setup::admit(
        &caller.id,
        runner::turn_number(&caller.id),
        &target.id,
        &target.name,
        super::team_setup::is_quiet(&target.id),
    ) {
        return error(why);
    }
    // The Chief passing on the user's "try again": the target may ask again
    // for what expired unanswered.
    runner::relay_lifts_expired(caller, &target.id);
    let mut sent = runner::new_message(&caller.id, MessageKind::SentToAgent, body);
    sent.peer = Some(peer(&target));
    let _ = runner::record(app, sent);
    let mut received = received_line(caller, &target, body, false);
    if let Some(room) = &room {
        received.conversation = Some(super::rooms::conversation_id(&room.room_id));
    }
    let _ = runner::record(app, received);
    // Sent from a turn answering outside text: the taint goes with it, so
    // the recipient can't be talked into what the sender couldn't do.
    let outside = runner::from_outside(&caller.id);
    // Asked while answering someone: they're owed what this makes possible.
    runner::note_onward(&caller.id, &target.id);
    // A plan the user allowed goes with the work (`plan_grant`).
    let carried = !outside && super::plan_grant::carry(&caller.id, &target.id, store::now_ms());
    // The teammate works at no higher a level than this agent (`policy::chosen_level`).
    let cap = super::policy::chosen_level(caller);
    let call = store::new_id();
    let mut waiting = switchboard::open(&call, &peer(caller), &peer(&target), body);
    runner::enqueue_call(
        app,
        &target.id,
        &call,
        body.to_string(),
        peer(caller),
        hop,
        outside,
        cap,
        room,
    );
    // While it waits, its turn slot is the teammate's to use.
    let lent = runner::lend_slot();
    let outcome = waiting.wait(switchboard::window()).await;
    drop(lent);
    let plan = if carried {
        " The user's OK for your plan went with it."
    } else {
        ""
    };
    match outcome {
        Outcome::Answered(reply) => text(format!(
            "{name} answered:\n\n{reply}\n\n[That is {name}'s reply. Use it to finish what the user asked; tell the user what it means for them. Don't message {name} to say thanks.]{plan}",
            name = target.name
        )),
        // Written down as the wait ended (`switchboard`).
        Outcome::StillOnIt | Outcome::UserWrote | Outcome::PutOff => {
            let _ = tauri::Emitter::emit(app, runner::EVENT_REGISTRY, ());
            let why = match outcome {
                Outcome::UserWrote => {
                    "The user just wrote to you, so you stopped waiting. ".to_string()
                }
                Outcome::PutOff => format!(
                    "{} stopped to answer its user first, so you stopped waiting. ",
                    target.name
                ),
                _ => String::new(),
            };
            text(format!(
                "{why}{name} is still on it; its answer will come to you as a new message; the user can see it in {name}'s chat. Tell the user that in one line, then carry on with anything else or end your reply. Don't say it's done.{plan}",
                name = target.name
            ))
        }
    }
}

/// What `message_agent` answers when the target is paused: nothing is sent,
/// and the asker relays it so the user can Resume it.
fn paused_refusal(name: &str) -> String {
    format!(
        "Not sent: {name} is paused, so nothing would happen until the user resumes it. Tell the user that now, in this reply (they can Resume {name} from its chat). If the work can't wait, do it yourself."
    )
}

#[cfg(test)]
mod paused_refusal_tests {
    #[test]
    fn a_paused_target_is_refused_and_said_to_the_user() {
        let said = super::paused_refusal("Xavi");
        assert!(said.starts_with("Not sent"));
        assert!(said.contains("Xavi is paused"));
        assert!(said.contains("Tell the user"));
        assert!(said.contains("Resume Xavi"));
    }
}

/// The line `target`'s chat shows for what `caller` sent it. An answer to a
/// request `target` made goes in the conversation that asked
/// (`conversations::asked_in`), where the turn it wakes runs too
/// (`inbox::conversation_for`); left unsaid it was stamped with whichever
/// conversation `target`'s engine had loaded, so a helper's answer showed up
/// in the conversation the user was in, about something asked elsewhere.
pub(super) fn received_line(
    caller: &store::Agent,
    target: &store::Agent,
    body: &str,
    answer: bool,
) -> store::AgentMessage {
    let mut received = runner::new_message(&target.id, MessageKind::FromAgent, body);
    received.peer = Some(peer(caller));
    if answer {
        received.conversation = super::conversations::asked_in(&target.id, &caller.id);
    }
    received
}

/// Copy a file the agent made into its chat as a message from it. Only files
/// in its own home or one of the user's projects (see `files::shareable`).
/// Where an agent may hand files from: its own home, and the user's projects.
pub(crate) async fn share_roots(home: &std::path::Path) -> Vec<std::path::PathBuf> {
    let mut roots = vec![home.to_path_buf()];
    if let Ok(projects) = crate::commands::projects::list_projects().await {
        roots.extend(
            projects
                .into_iter()
                .map(|p| std::path::PathBuf::from(p.path)),
        );
    }
    roots
}

async fn share_file(app: &AppHandle, caller: &store::Agent, args: &Value) -> Value {
    let Ok(home) = store::agent_home(&caller.id) else {
        return error("Couldn't find your folder.");
    };
    let roots = share_roots(&home).await;
    let source = match files::shareable(arg(args, "path").unwrap_or(""), &home, &roots) {
        Ok(source) => source,
        Err(e) => return error(e),
    };
    let caption = arg(args, "caption").unwrap_or("");
    let body = arg(args, "text").unwrap_or("");
    let shown = super::share_text::message_text(caption, body);
    // Tell the agent what the user actually got, so a bare label is never
    // mistaken for the text it was asked for.
    let with = if !body.trim().is_empty() {
        "with your text above it".to_string()
    } else if shown.is_empty() {
        "with no text".to_string()
    } else {
        format!("with only the label \"{shown}\" (no other text; if the user asked for the text, send it in `text`)")
    };
    let mut message = runner::new_message(&caller.id, MessageKind::Agent, shown);
    let id = message.id.clone();
    let saved = tokio::task::spawn_blocking(move || files::share(&home, &id, &source)).await;
    match saved {
        Ok(Ok(attachment)) => {
            let name = attachment.name.clone();
            message.attachments = vec![attachment];
            if let Err(e) = runner::record(app, message) {
                return error(e.to_string());
            }
            text(format!(
                "Shared {name}, {with}. The user sees it in the chat as a file they can open; don't paste its contents as well."
            ))
        }
        Ok(Err(e)) => error(e.to_string()),
        Err(e) => error(e.to_string()),
    }
}

/// Blocks (`agents/blocks.rs`): checked, any image copied in from the
/// agent's own folder, then posted at once as one message, as `share_file`
/// does. A turn answering outside text marks them, so a tap on a choice only
/// stages the words in the user's composer.
async fn show(app: &AppHandle, caller: &store::Agent, turn: Option<u64>, args: &Value) -> Value {
    match post_blocks(app, caller, turn, args).await {
        Ok((_, receipt)) => text(receipt),
        Err(e) => error(e),
    }
}

/// `show`'s message, posted: what was recorded and the agent's receipt, or
/// what it is told. Also how an engine's own question is drawn (`question`).
pub(super) async fn post_blocks(
    app: &AppHandle,
    caller: &store::Agent,
    turn: Option<u64>,
    args: &Value,
) -> Result<(store::AgentMessage, String), String> {
    let mut set = super::blocks::parse(args)?;
    set.from_outside = runner::from_outside(&caller.id) && super::broker::is_live(&caller.id, turn);
    let mut message = runner::new_message(&caller.id, MessageKind::Agent, String::new());
    let images = super::blocks::image_paths(&set);
    if !images.is_empty() {
        let Ok(home) = store::agent_home(&caller.id) else {
            return Err("Couldn't find your folder.".into());
        };
        // Only the agent's own folder: copy anything else in first.
        let roots = vec![home.clone()];
        for (index, raw) in images {
            let source = files::shareable(&raw, &home, &roots)
                .map_err(|e| format!("blocks[{index}] (image): {e}"))?;
            let (home, id) = (home.clone(), message.id.clone());
            let saved =
                tokio::task::spawn_blocking(move || files::share(&home, &id, &source)).await;
            let file = saved
                .map_err(|e| e.to_string())?
                .map_err(|e| e.to_string())?;
            if !file.mime.starts_with("image/") {
                return Err(format!(
                    "blocks[{index}] (image): {} isn't an image. Hand other files over with share_file.",
                    file.name
                ));
            }
            message.attachments.push(file.clone());
            super::blocks::attach(&mut set, index, file);
        }
    }
    message.text = super::blocks::message_text(&set);
    message.blocks = Some(serde_json::to_value(&set).map_err(|e| e.to_string())?);
    let receipt = super::blocks::receipt(&set);
    let asks = super::blocks::asks(&set);
    let shown = message.text.clone();
    let message = runner::record(app, message).map_err(|e| e.to_string())?;
    // The rest of this turn's words go in "What it did" (`runner`); after
    // one that asks nothing, a line only restating it does.
    if super::broker::is_live(&caller.id, turn) {
        super::blocks::note_shown(&caller.id, &shown);
        if asks {
            runner::note_blocks_asked(&caller.id);
        }
    }
    Ok((message, receipt))
}

/// This conversation's living page (`agents/page.rs`): set or patched by
/// block id, every version kept, beside the chat log. The conversation is
/// the one the turn runs in (a routine's own, when a routine runs). A turn
/// answering outside text changes it only after a card.
#[allow(clippy::expect_used, clippy::unwrap_used)] // an invariant checked at this site, a static pattern or an OS call that cannot fail
async fn page(app: &AppHandle, caller: &store::Agent, turn: Option<u64>, args: &Value) -> Value {
    use super::page;
    let mut update = match page::parse(args) {
        Ok(u) => u,
        Err(e) => return error(e),
    };
    let conversation = super::conversations::loaded(caller).to_string();
    let (agent_id, at) = (caller.id.clone(), conversation.clone());
    let before = match tokio::task::spawn_blocking(move || page::read(&agent_id, &at)).await {
        Ok(Ok(file)) => file,
        Ok(Err(e)) => return error(e.to_string()),
        Err(e) => return error(e.to_string()),
    };
    if update.is_read() {
        return text(page::for_agent(before.as_ref()));
    }
    let by_routine = runner::in_routine(&caller.id);
    update.routine = runner::routine_running(&caller.id);
    // Checked in full first, so a card never asks about a change that can't be made.
    let preview = match page::apply(
        before.as_ref(),
        &conversation,
        &update,
        store::now_ms(),
        by_routine,
    ) {
        Ok(Some(next)) => next,
        Ok(None) => {
            return text(page::receipt(
                before.as_ref().expect("no change means a page"),
                false,
            ))
        }
        Err(e) => return error(e),
    };
    if runner::from_outside(&caller.id) && super::broker::is_live(&caller.id, turn) {
        let (title, detail) = page::card(before.as_ref(), &preview);
        let answer = ask_user(app, caller, title, detail, None).await;
        if let Some(refused) = refused_reply(&answer, "change the page") {
            return error(refused);
        }
    }
    let (agent_id, at) = (caller.id.clone(), conversation.clone());
    let done =
        tokio::task::spawn_blocking(move || page::update(&agent_id, &at, &update, by_routine))
            .await;
    match done {
        Ok(Ok((file, changed))) => {
            if changed {
                let _ = tauri::Emitter::emit(
                    app,
                    page::EVENT,
                    json!({ "agentId": caller.id, "conversation": conversation }),
                );
            }
            text(page::receipt(&file, changed))
        }
        Ok(Err(e)) => error(e),
        Err(e) => error(e.to_string()),
    }
}

/// The result card (`agents/results.rs`). Everything is checked and every
/// file copied before anything is kept. Inside a live headless turn the card
/// is staged and recorded when the turn ends, so the reply ends on it. With
/// no such turn (a take-over's terminal: its URL has no `?turn=`, and nothing
/// will ever `take` a staged card) it goes into the chat now, and the agent
/// is told so: staging there would lose it.
async fn share_result(
    app: &AppHandle,
    caller: &store::Agent,
    turn: Option<u64>,
    args: &Value,
) -> Value {
    let mut draft = match results::parse(args) {
        Ok(draft) => draft,
        Err(e) => return error(e),
    };
    let Ok(home) = store::agent_home(&caller.id) else {
        return error("Couldn't find your folder.");
    };
    let roots = share_roots(&home).await;
    // A named project must be a real one: its card's Preview opens it.
    if let Some(wanted) = draft.project.take() {
        let projects: Vec<String> = roots[1..]
            .iter()
            .map(|p| p.to_string_lossy().to_string())
            .collect();
        let found = match crate::remote_access::tools::resolve_project(&projects, Some(&wanted)) {
            Ok(path) => Some(path),
            // A site the agent built in a folder of its own: the app lists
            // it as a project, where it can, rather than refusing the card.
            Err(_) => super::project::ensure_listed(app, &caller.id, &wanted).await,
        };
        match found {
            Some(path) => {
                super::dev_servers::note_shown_path(&caller.id, &path);
                if let Some(copy) = caller.copy.as_ref().filter(|c| c.project == path) {
                    super::dev_servers::note_shown_path(&caller.id, &copy.path);
                }
                draft.project = Some(path);
            }
            None => {
                return error(format!(
                    "There's no project called \"{wanted}\" (project_list has their names). Nothing was shared."
                ))
            }
        }
    }
    let live = super::broker::is_live(&caller.id, turn);
    if live {
        results::continue_checkpoint(&mut draft, results::checkpoint_of(&caller.id));
    }
    let delivery = results::delivery(live, draft.checkpoint);
    let agent_id = caller.id.clone();
    let built =
        tokio::task::spawn_blocking(move || results::prepare(&agent_id, &home, &roots, draft))
            .await;
    let message = match built {
        Ok(Ok(message)) => message,
        Ok(Err(e)) => return error(e),
        Err(e) => return error(e.to_string()),
    };
    let Some(card) = message.result.clone() else {
        return error("Nothing was shared.");
    };
    match delivery {
        results::Delivery::AtTurnEnd => {
            let replaced = results::stage(message);
            text(results::staged_reply(&card, replaced))
        }
        results::Delivery::Now | results::Delivery::Checkpoint => {
            let copies = message.clone();
            let recorded = if delivery == results::Delivery::Checkpoint {
                super::runner::record_in_turn(app, message)
            } else {
                super::runner::record(app, message)
            };
            match recorded {
                Ok(_) if delivery == results::Delivery::Checkpoint => {
                    results::note_checkpoint(&caller.id, &card.id);
                    text(results::checkpoint_reply(&card))
                }
                Ok(_) => text(results::recorded_reply(&card)),
                Err(e) => {
                    results::remove_files(&copies);
                    error(format!(
                        "Couldn't save the result to the chat ({e}). Nothing was shared."
                    ))
                }
            }
        }
    }
}

/// A quiet line in a chat about something the Chief did, naming `peer` so the
/// UI can turn its name into a link. Nothing it does to the team is invisible.
fn audit_note(agent_id: &str, text: String, peer: Option<AgentRef>) -> store::AgentMessage {
    let mut note = runner::new_message(agent_id, MessageKind::Note, text);
    note.peer = peer;
    note
}

/// The lines a create leaves: in the Chief's chat, and the new agent's first,
/// which says the engine it started on (`on`, see `View::started_on`): the
/// header's badge leaves Claude Code unsaid, and a fallback needs its reason.
fn create_notes(caller: &store::Agent, agent: &store::Agent, on: &str) -> Vec<store::AgentMessage> {
    vec![
        audit_note(
            &caller.id,
            created_line(&agent.name, &agent.role, agent.project.as_deref()),
            Some(peer(agent)),
        ),
        audit_note(
            &agent.id,
            format!("Created by {} {on}", caller.name),
            Some(peer(caller)),
        ),
    ]
}

/// The lines an update leaves, in the Chief's chat and the target's. None
/// when nothing actually changed.
fn update_notes(
    caller: &store::Agent,
    before: &store::Agent,
    after: &store::Agent,
    fields: &[&str],
) -> Vec<store::AgentMessage> {
    if before.name == after.name && fields.is_empty() {
        return Vec::new();
    }
    let (chief, target) = updated_lines(&before.name, &after.name, fields, &caller.name);
    let mut notes = vec![audit_note(&caller.id, chief, Some(peer(after)))];
    if after.id != caller.id {
        notes.push(audit_note(&after.id, target, Some(peer(caller))));
    }
    notes
}

/// "Created Finance · Invoices and the books · works in acme".
pub(crate) fn created_line(name: &str, role: &str, project: Option<&str>) -> String {
    let mut line = format!("Created {name}");
    if !role.is_empty() {
        line.push_str(&format!(" · {role}"));
    }
    if let Some(p) = project {
        line.push_str(&format!(" · works in {}", super::project::folder_name(p)));
    }
    line
}

/// What an update changed, for the Chief's chat ("Updated Acme Site's role and
/// instructions") and the target's ("Role and instructions updated by Chief
/// of Staff"). A rename leads, since the old name is the one to recognise.
pub(crate) fn updated_lines(
    old_name: &str,
    new_name: &str,
    fields: &[&str],
    by: &str,
) -> (String, String) {
    let list = match fields {
        [] => String::new(),
        [one] => one.to_string(),
        [rest @ .., last] => format!("{} and {last}", rest.join(", ")),
    };
    let renamed = old_name != new_name;
    let chief = match (renamed, list.is_empty()) {
        (true, true) => format!("Renamed {old_name} to {new_name}"),
        (true, false) => format!("Renamed {old_name} to {new_name} and updated its {list}"),
        (false, _) => format!("Updated {new_name}'s {list}"),
    };
    let mut target = match (renamed, list.is_empty()) {
        (true, true) => format!("Renamed from {old_name} by {by}"),
        (true, false) => format!("Renamed from {old_name}, and {list} updated, by {by}"),
        (false, _) => format!("{list} updated by {by}"),
    };
    if let Some(first) = target.get(..1) {
        target = first.to_uppercase() + &target[1..];
    }
    (chief, target)
}

/// What `create_agent` makes, before anything is created: a template brings
/// its role, briefing and colour; without one, `role` and `instructions` are
/// required (an agent with no briefing is a blank that looks finished).
struct CreateArgs {
    template: Option<&'static super::templates::Template>,
    role: String,
    instructions: String,
    color: Option<String>,
}

fn create_args(args: &Value) -> Result<CreateArgs, String> {
    let template = match arg(args, "template") {
        Some(id) => Some(super::templates::find(id).ok_or_else(|| {
            format!(
                "There's no ready-made agent called {id}. The ones there are: {}.",
                super::templates::ids().join(", ")
            )
        })?),
        None => None,
    };
    Ok(match template {
        Some(t) => CreateArgs {
            template,
            role: arg(args, "role").unwrap_or(&t.role).to_string(),
            instructions: t.instructions_with(arg(args, "instructions")),
            color: Some(arg(args, "color").unwrap_or(&t.color).to_string()),
        },
        None => {
            let missing: Vec<&str> = ["role", "instructions"]
                .into_iter()
                .filter(|k| arg(args, k).is_none())
                .collect();
            if !missing.is_empty() {
                return Err(format!(
                    "Without a `template`, `{}` {} required. Or start from one of the ready-made agents: {}.",
                    missing.join("` and `"),
                    if missing.len() == 1 { "is" } else { "are" },
                    super::templates::ids().join(", ")
                ));
            }
            CreateArgs {
                template,
                role: arg(args, "role").unwrap_or("").to_string(),
                instructions: arg(args, "instructions").unwrap_or("").to_string(),
                color: arg(args, "color").map(str::to_string),
            }
        }
    })
}

async fn create_agent(app: &AppHandle, caller: &store::Agent, args: &Value) -> Value {
    let Some(name) = arg(args, "name") else {
        return error("`name` is required.");
    };
    let CreateArgs {
        template,
        role,
        instructions,
        color,
    } = match create_args(args) {
        Ok(c) => c,
        Err(e) => return error(e),
    };
    let project = match arg(args, "project") {
        Some(q) => match super::project::resolve(q).await {
            Ok(p) => p,
            Err(e) => return error(e.to_string()),
        },
        None => None,
    };
    // Unpicked: the user's default (Settings → Agents) when it can run here,
    // else one that can (Codex, when that's all there is), on the model the
    // user chose for that engine.
    let defaults = super::defaults::view().await;
    let picked = arg(args, "engine").is_some();
    let engine = match arg(args, "engine").map(Engine::parse) {
        Some(Ok(engine)) => match super::engine::require_ready(engine).await {
            Ok(()) => engine,
            Err(e) => return error(e.to_string()),
        },
        Some(Err(e)) => return error(e.to_string()),
        None => defaults.starts_on,
    };
    let model = match defaults.model_for_new(engine) {
        Ok(model) => model,
        Err(e) => return error(e.to_string()),
    };
    let routines = match super::draft::routines_arg(args) {
        Ok(r) => r,
        Err(e) => return error(e),
    };
    // Its key as asked, checked before anything is made.
    let team = store::list().unwrap_or_default();
    let key = match super::keys::KeyChange::checked(
        None,
        &team,
        arg(args, "colorway"),
        arg(args, "icon"),
        arg(args, "key"),
    ) {
        Ok(k) => k,
        Err(e) => return error(e),
    };
    let created = store::create(store::NewAgent {
        name: name.to_string(),
        role,
        instructions,
        shape: None,
        color,
        is_main: false,
    });
    let created = created.and_then(|agent| {
        if key.is_empty() {
            Ok(agent)
        } else {
            store::update(&agent.id, |a| key.apply(a))
        }
    });
    let plain = project.is_none() && engine == Engine::default() && model.is_none();
    let created = created.and_then(|agent| match (plain, template) {
        (true, None) => Ok(agent),
        _ => store::update(&agent.id, |a| {
            a.project = project.as_ref().map(|p| p.path.clone());
            a.engine = engine;
            a.model = model;
            a.template = template.map(|t| t.id.clone());
        }),
    });
    match created {
        Ok(agent) => {
            let _ = tauri::Emitter::emit(app, runner::EVENT_REGISTRY, ());
            let on = defaults.started_on(agent.engine, picked);
            for note in create_notes(caller, &agent, &on) {
                let _ = runner::record(app, note);
            }
            let added = super::draft::add_routines(&agent.id, &routines);
            let set = added.set;
            // Its first open: a welcome, and starters unless it's already on a
            // task; then what it will do on its own.
            let opening = super::starters::opening_arg(args);
            super::starters::open(app, &agent.id, &opening, arg(args, "first_task").is_none())
                .await;
            added.post(app);
            let routines_said = match (routines.len(), set) {
                (0, _) => String::new(),
                (n, s) if s == n => format!(" with {s} routine{}", if s == 1 { "" } else { "s" }),
                (n, s) => format!(
                    " with {s} of {n} routines (its chat says which couldn't be set and why)"
                ),
            };
            let mut started = String::new();
            let first_task = arg(args, "first_task");
            // The first task is a request like `message_agent`'s: it travels one
            // hop past the caller's turn, so creating an agent can't start a
            // fresh chain (nor one past the cap).
            let hop = runner::next_hop(&caller.id);
            if first_task.is_some() && hop.is_none() {
                started = ", but didn't start it on its first task: this chain of agent-to-agent messages is too long. Tell the user where things stand instead".to_string();
            }
            if let (Some(task), Some(hop)) = (first_task, hop) {
                let mut sent = runner::new_message(&caller.id, MessageKind::SentToAgent, task);
                sent.peer = Some(peer(&agent));
                let _ = runner::record(app, sent);
                let mut received = runner::new_message(&agent.id, MessageKind::FromAgent, task);
                received.peer = Some(peer(caller));
                let _ = runner::record(app, received);
                runner::enqueue(
                    app,
                    &agent.id,
                    task.to_string(),
                    From::Agent {
                        sender: peer(caller),
                        hop,
                    },
                );
                started =
                    " and started it on its first task; its answer comes back to you".to_string();
            }
            text(format!(
                "Created {} {on}{routines_said}{started}. It's in the user's sidebar now.",
                agent.name
            ))
        }
        Err(e) => error(e.to_string()),
    }
}

/// The Chief files an agent in a folder (making it when new), takes it out,
/// or, with no agent, lists the folders.
async fn file_agent(app: &AppHandle, args: &Value) -> Value {
    let Some(target) = arg(args, "agent") else {
        let view = super::folders::view();
        if view.folders.is_empty() {
            return text("There are no folders yet. Name one with an agent to make it.");
        }
        let team = store::list().unwrap_or_default();
        let lines: Vec<String> = view
            .folders
            .iter()
            .map(|f| {
                let names: Vec<&str> = team
                    .iter()
                    .filter(|a| a.folder.as_deref() == Some(f.id.as_str()))
                    .map(|a| a.name.as_str())
                    .collect();
                if names.is_empty() {
                    format!("{}: empty", f.name)
                } else {
                    format!("{}: {}", f.name, names.join(", "))
                }
            })
            .collect();
        return text(lines.join("\n"));
    };
    let Some(folder) = arg(args, "folder") else {
        return error("`folder` is required: a folder's name, or \"none\".");
    };
    let agent = match store::find(target) {
        Ok(Some(a)) => a,
        _ => return error(format!("There's no agent called {target}.")),
    };
    let none = matches!(folder.trim().to_ascii_lowercase().as_str(), "none" | "");
    let result = tokio::task::spawn_blocking({
        let id = agent.id.clone();
        let folder = folder.to_string();
        move || {
            if none {
                return super::folders::file(&id, None).map(|_| None);
            }
            let made = super::folders::create(&folder)?;
            super::folders::file(&id, Some(&made.id)).map(|_| Some(made.name))
        }
    })
    .await;
    match result {
        Ok(Ok(Some(name))) => {
            let _ = tauri::Emitter::emit(app, runner::EVENT_REGISTRY, ());
            text(format!("{} is in the {name} folder now.", agent.name))
        }
        Ok(Ok(None)) => {
            let _ = tauri::Emitter::emit(app, runner::EVENT_REGISTRY, ());
            text(format!("{} is in no folder now.", agent.name))
        }
        Ok(Err(e)) => error(e.to_string()),
        Err(e) => error(e.to_string()),
    }
}

async fn update_agent(app: &AppHandle, caller: &store::Agent, args: &Value) -> Value {
    let Some(target) = arg(args, "agent") else {
        return error("`agent` is required.");
    };
    let agent = match store::find(target) {
        Ok(Some(a)) => a,
        _ => return error(format!("There's no agent called {target}.")),
    };
    let new_name = match arg(args, "name").map(store::validate_name) {
        Some(Ok(n)) => Some(n),
        Some(Err(e)) => return error(e.to_string()),
        None => None,
    };
    if let Some(n) = &new_name {
        if matches!(store::find(n), Ok(Some(other)) if other.id != agent.id) {
            return error(format!("There's already an agent called {n}."));
        }
    }
    let project = match arg(args, "project") {
        Some(q) => match super::project::resolve(q).await {
            Ok(p) => Some(p.map(|p| p.path)),
            Err(e) => return error(e.to_string()),
        },
        None => None,
    };
    let engine = match arg(args, "engine").map(Engine::parse) {
        Some(Ok(engine)) if engine != agent.engine => {
            match super::engine::require_ready(engine).await {
                Ok(()) => Some(engine),
                Err(e) => return error(e.to_string()),
            }
        }
        Some(Err(e)) => return error(e.to_string()),
        _ => None,
    };
    let team = store::list().unwrap_or_default();
    let look = match look_args(&agent, &team, args) {
        Ok(l) => l,
        Err(e) => return error(e),
    };
    let account = match arg(args, "account") {
        Some(named) => match runs_on_account(engine.unwrap_or(agent.engine), named) {
            Ok(a) => Some(a),
            Err(e) => return error(e),
        },
        None => None,
    };
    let run = match run_settings(engine.unwrap_or(agent.engine), args) {
        Ok(r) => r,
        Err(e) => return error(e),
    };
    let role = arg(args, "role").map(str::to_string);
    let mut fields = Vec::new();
    fields.extend(run.changed(&agent, engine.is_some()));
    if role.as_deref().is_some_and(|r| r != agent.role) {
        fields.push("role");
    }
    if arg(args, "instructions").is_some() {
        fields.push("instructions");
    }
    if project.as_ref().is_some_and(|p| *p != agent.project) {
        fields.push("project");
    }
    if let Some(p) = &project {
        if let Err(e) = super::task::refuse_rebind(&agent, p.as_deref()) {
            return error(e.to_string());
        }
    }
    if engine.is_some() {
        fields.push("engine");
    }
    let account_changes = account.as_ref().is_some_and(|a| *a != agent.account);
    if account_changes {
        fields.push("account");
    }
    // What gives it more reach, or rewrites what it is told to do: the
    // user's own message alone changes it at once; another agent's request,
    // an app note or a conversation that read outside content asks
    // (`runner::users_own_ask`). Which of the user's accounts it spends
    // (as `use_account`), a project it works in, its instructions. Unbinding
    // or a name, role, look or model never asks. A turn answering outside
    // text already asked for the whole call.
    let current =
        arg(args, "instructions").map(|_| store::read_instructions(&agent.id).unwrap_or_default());
    let mut widens = update_widens(
        &agent,
        project.as_ref(),
        arg(args, "instructions"),
        current.as_deref(),
    );
    if account_changes {
        let shown = account
            .as_ref()
            .and_then(|a| a.as_deref())
            .and_then(|id| {
                super::wallet::list()
                    .into_iter()
                    .find(|w| w.id == id)
                    .map(|w| super::wallet::labelled(w, true).name)
            })
            .unwrap_or_else(|| "any account".to_string());
        widens.insert(0, format!("Runs on: {shown}"));
    }
    // Saving skills without asking is more room: the user's own message
    // alone, else a card. Ask me and Off apply at once.
    if run.learn_skills == Some(super::skills_learn::Learning::Auto)
        && agent.learn_skills != super::skills_learn::Learning::Auto
    {
        widens.push("Save new skills: Automatically, without asking".to_string());
    }
    // More room for its routines (a raised or cleared cap): the same rule.
    // Setting or lowering one holds back more and applies at once.
    widens.extend(run.cap_widens(&agent));
    if update_asks(&caller.id, &widens) {
        let title = if account_changes && widens.len() == 1 {
            format!("Change which account {} runs on?", agent.name)
        } else {
            format!("Change {}?", agent.name)
        };
        // The plain line says what changes; the details show the lines (#14).
        let summary = widens.join("; ");
        let mut detail = widens.join("\n");
        if let (Some(new), Some(old)) = (arg(args, "instructions"), current.as_deref()) {
            let diff = instructions_diff(old, new);
            if !old.trim().is_empty() && !diff.is_empty() {
                detail = format!("{detail}\n\n{diff}");
            }
        }
        let answer = ask(app, caller, title, Some(summary), detail, None).await;
        if let Some(refused) = refused_reply(&answer, "change it") {
            return error(refused);
        }
    }
    // The same guard as the editor's: not out of a session the user drives.
    let moves_session = engine.is_some() || fields.contains(&"project");
    let updated = runner::update_settings(&agent.id, moves_session, |a| {
        if let Some(n) = new_name {
            a.name = n;
        }
        if let Some(r) = role {
            a.role = r;
        }
        if let Some(p) = project {
            a.project = p;
        }
        if let Some(engine) = engine {
            a.switch_engine(engine);
        }
        // After the engine: a move clears the account, then this sets it.
        if let Some(acc) = account.clone() {
            a.account = acc;
        }
        run.apply(a);
        look.key.apply(a);
        if let Some(c) = look.color.clone() {
            a.color = c;
        }
    });
    let updated = match updated {
        Ok(a) => a,
        Err(e) => return error(e.to_string()),
    };
    let instructions = match arg(args, "instructions") {
        Some(i) => i.to_string(),
        None => store::read_instructions(&agent.id).unwrap_or_default(),
    };
    if let Ok(home) = store::agent_home(&agent.id) {
        if let Err(e) = store::write_instructions(&home, &updated, &instructions) {
            return error(e.to_string());
        }
    }
    let _ = tauri::Emitter::emit(app, runner::EVENT_REGISTRY, ());
    for note in update_notes(caller, &agent, &updated, &fields) {
        let _ = runner::record(app, note);
    }
    // The same quiet line the editor leaves when what it runs on changes.
    let runs_on = crate::commands::agents::settings_line(&agent, &updated, engine.is_some());
    if let Some(line) = &runs_on {
        let _ = runner::record(
            app,
            runner::new_message(&agent.id, store::MessageKind::Note, line.clone()),
        );
    }
    // And the editor's line when its Runs on changed.
    let account_said = crate::commands::agents::account_line(&agent, &updated);
    if let Some(line) = &account_said {
        let _ = runner::record(
            app,
            runner::new_message(&agent.id, store::MessageKind::Note, line.clone()),
        );
    }
    let mut said: Vec<String> = look.line().into_iter().collect();
    said.extend(runs_on);
    said.extend(account_said);
    said.extend(run.said(&agent, &updated));
    if said.is_empty() {
        text(format!("Updated {}.", updated.name))
    } else {
        text(format!("Updated {}: {}.", updated.name, said.join("; ")))
    }
}

/// The lines of an `update_agent` call that ask unless the user's own
/// message alone asked for them: binding it to a project it isn't in (more
/// reach: that project's files, dev server and pushes), and instructions
/// that differ from what it has (`current`). Unbinding narrows: no line.
pub(super) fn update_widens(
    agent: &store::Agent,
    project: Option<&Option<String>>,
    instructions: Option<&str>,
    current: Option<&str>,
) -> Vec<String> {
    let mut lines = Vec::new();
    if let Some(Some(path)) = project {
        if agent.project.as_deref() != Some(path.as_str()) {
            let name = std::path::Path::new(path)
                .file_name()
                .map(|n| n.to_string_lossy().into_owned())
                .unwrap_or_else(|| path.clone());
            lines.push(format!("Works in: {name}"));
        }
    }
    if let Some(i) = instructions {
        if i.trim() != current.unwrap_or_default().trim() {
            lines.push(instructions_line(current.unwrap_or_default(), i));
        }
    }
    lines
}

/// The lines of `new` that `old` doesn't have (added), and the reverse
/// (removed), in order; blank lines don't count.
fn line_changes<'a>(old: &'a str, new: &'a str) -> (Vec<&'a str>, Vec<&'a str>) {
    let keep = |t: &str| !t.trim().is_empty();
    let olds: Vec<&str> = old.lines().map(str::trim_end).filter(|l| keep(l)).collect();
    let news: Vec<&str> = new.lines().map(str::trim_end).filter(|l| keep(l)).collect();
    let added = news.iter().copied().filter(|l| !olds.contains(l)).collect();
    let removed = olds.iter().copied().filter(|l| !news.contains(l)).collect();
    (added, removed)
}

/// "Instructions: adds 2 lines, removes 1", or the whole text when it had
/// none: what a card says it changes, not the first words of the new text
/// (issue #14).
fn instructions_line(old: &str, new: &str) -> String {
    if old.trim().is_empty() {
        return format!("New instructions: {}", short_line(new));
    }
    let (added, removed) = line_changes(old, new);
    let count = |n: usize, verb: &str| match n {
        0 => None,
        1 => Some(format!("{verb} 1 line")),
        n => Some(format!("{verb} {n} lines")),
    };
    let said: Vec<String> = [count(added.len(), "adds"), count(removed.len(), "removes")]
        .into_iter()
        .flatten()
        .collect();
    if said.is_empty() {
        "Instructions: reworded".to_string()
    } else {
        format!("Instructions: {}", said.join(", "))
    }
}

/// The instructions' change line by line, for the card's details: `+` added,
/// `-` removed, each line capped.
pub(super) fn instructions_diff(old: &str, new: &str) -> String {
    let (added, removed) = line_changes(old, new);
    let cap = |l: &str| short_line(l);
    removed
        .into_iter()
        .map(|l| format!("- {}", cap(l)))
        .chain(added.into_iter().map(|l| format!("+ {}", cap(l))))
        .collect::<Vec<_>>()
        .join("\n")
}

/// Whether those lines (`update_widens`, plus a Runs on change) need a card:
/// any at all, and the turn isn't the user's own message alone. A turn
/// answering outside text asked for the whole call before it got here.
pub(super) fn update_asks(caller_id: &str, widens: &[String]) -> bool {
    !widens.is_empty() && !runner::users_own_ask(caller_id) && !runner::from_outside(caller_id)
}

/// `update_agent`'s `account` ("Runs on"): `None` for any account ("any",
/// "default", "none"), else one of `engine`'s accounts by the name the user
/// sees or its id; refused, never guessed at. Like the editor, a sign-in
/// isn't required: turns pass over one that can't run.
pub(super) fn runs_on_account(engine: Engine, named: &str) -> Result<Option<String>, String> {
    let any = matches!(
        named.trim().to_ascii_lowercase().as_str(),
        "any" | "any account" | "default" | "none" | "auto" | "whichever"
    );
    if any {
        return Ok(None);
    }
    let shown: Vec<super::wallet::Account> = super::wallet::of(engine)
        .into_iter()
        .map(|a| super::wallet::labelled(a, true))
        .collect();
    super::usage_tools::pick_account(&shown, named, Some(engine)).map(|a| Some(a.id))
}

/// `update_agent`'s model, effort, routines' model and mute: each `Some`
/// only when given. Model words are matched to the engine's own list
/// ("Opus" is `opus`); "default" goes back to the engine's own. These apply
/// without a card: they change what its turns run on and how loud it is,
/// never what it may do (that is `propose_settings_change`).
#[derive(Debug, Default, PartialEq)]
pub(super) struct RunSettings {
    pub model: Option<Option<String>>,
    pub effort: Option<Option<String>>,
    pub routine_model: Option<Option<String>>,
    pub muted: Option<bool>,
    /// "Save new skills" (`skills_learn`).
    pub learn_skills: Option<super::skills_learn::Learning>,
    /// Its routines cap in tokens this week (`routine_cap`); `Some(None)`
    /// clears it. Setting or lowering it applies at once; raising or
    /// clearing it gives its routines more room, so it asks unless the
    /// user's own message asked (`update_agent`'s widens).
    pub routine_cap: Option<Option<u64>>,
}

/// `routine_cap` as given: a number of tokens, or words ("2M", "off").
fn cap_arg(value: Option<&Value>) -> Result<Option<Option<u64>>, String> {
    match value {
        None | Some(Value::Null) => Ok(None),
        Some(Value::Number(n)) => {
            let tokens = n
                .as_u64()
                .or_else(|| n.as_f64().filter(|f| *f >= 0.0).map(|f| f.round() as u64))
                .ok_or("`routine_cap` is a number of tokens, like 2000000, or \"off\".")?;
            super::routine_cap::checked(tokens).map(Some)
        }
        Some(Value::String(s)) => super::routine_cap::parse(s).map(Some),
        Some(_) => Err("`routine_cap` is a number of tokens, like 2000000, or \"off\".".into()),
    }
}

fn is_default_word(raw: &str) -> bool {
    matches!(
        raw.trim().to_ascii_lowercase().as_str(),
        "" | "default" | "engine's default" | "engine default" | "none"
    )
}

/// What the app calls Claude Code's models (`MODEL_PURPOSE` in the
/// companion protocol's `cardWords.ts`): the words a person picks by.
const CLAUDE_PURPOSE: [(&str, &str); 4] = [
    ("smartest", "opus"),
    ("most capable", "opus"),
    ("balanced", "sonnet"),
    ("fastest", "haiku"),
];

/// A model in the user's words, for `engine`: its id, its label, or (on
/// Claude Code) what the app calls it ("Smartest" is `opus`).
pub(super) fn chat_model(engine: Engine, raw: &str) -> Result<Option<String>, String> {
    if is_default_word(raw) {
        return Ok(None);
    }
    let lower = raw.trim().to_ascii_lowercase();
    let purpose = CLAUDE_PURPOSE
        .iter()
        .find(|(word, _)| engine == Engine::Claude && *word == lower)
        .map(|(_, id)| *id);
    let want = purpose.unwrap_or_else(|| raw.trim());
    let found = super::engine::models(engine)
        .into_iter()
        .find(|m| m.value.eq_ignore_ascii_case(want) || m.label.eq_ignore_ascii_case(want));
    let value = found.map(|m| m.value).unwrap_or_else(|| want.to_string());
    super::engine::normalize_model(engine, &value).map_err(|e| e.to_string())
}

pub(super) fn run_settings(engine: Engine, args: &Value) -> Result<RunSettings, String> {
    let raw = |k: &str| args.get(k).and_then(Value::as_str);
    let model = raw("model").map(|m| chat_model(engine, m)).transpose()?;
    let effort = raw("effort")
        .map(|e| {
            if is_default_word(e) {
                Ok(None)
            } else {
                store::normalize_effort(e).map_err(|e| e.to_string())
            }
        })
        .transpose()?;
    let routine_model = raw("routine_model")
        .map(|m| match m.trim().to_ascii_lowercase().as_str() {
            "auto" | "automatic" => Ok(None),
            "same" | "same as its chats" => Ok(Some("same".to_string())),
            _ => chat_model(engine, m),
        })
        .transpose()?;
    Ok(RunSettings {
        model,
        effort,
        routine_model,
        muted: args.get("muted").and_then(Value::as_bool),
        learn_skills: raw("learn_skills")
            .map(super::skills_learn::Learning::parse)
            .transpose()?,
        routine_cap: cap_arg(args.get("routine_cap"))?,
    })
}

impl RunSettings {
    /// What it changes on `agent`, for the audit lines. An engine move
    /// resets the model and routines' model, so a given one is a change.
    pub fn changed(&self, agent: &store::Agent, moved: bool) -> Vec<&'static str> {
        let mut out = Vec::new();
        if self
            .model
            .as_ref()
            .is_some_and(|m| moved || *m != agent.model)
        {
            out.push("model");
        }
        if self.effort.as_ref().is_some_and(|e| *e != agent.effort) {
            out.push("effort");
        }
        if self
            .routine_model
            .as_ref()
            .is_some_and(|m| moved || *m != agent.routine_model)
        {
            out.push("routines' model");
        }
        if self.muted.is_some_and(|m| m != agent.muted) {
            out.push("notifications");
        }
        if self.learn_skills.is_some_and(|l| l != agent.learn_skills) {
            out.push("saving skills");
        }
        if self
            .routine_cap
            .is_some_and(|c| c != agent.routine_cap.as_ref().map(|r| r.tokens))
        {
            out.push("routines cap");
        }
        out
    }

    /// The line a raised or cleared cap asks with (more room for its
    /// routines); `None` when it sets, lowers or keeps it.
    pub fn cap_widens(&self, agent: &store::Agent) -> Option<String> {
        let new = self.routine_cap?;
        if !super::routine_cap::loosens(agent.routine_cap.as_ref(), new) {
            return None;
        }
        Some(match new {
            Some(t) => format!(
                "Routines cap: raised to {} tokens this week",
                super::routine_cap::tokens_short(t)
            ),
            None => "Routines cap: off, so its routines run however much it uses".to_string(),
        })
    }

    pub fn apply(&self, a: &mut store::Agent) {
        if let Some(m) = &self.model {
            a.set_model(m.clone());
        }
        if let Some(e) = &self.effort {
            a.effort = e.clone();
        }
        if let Some(m) = &self.routine_model {
            a.routine_model = m.clone();
        }
        if let Some(m) = self.muted {
            a.muted = m;
        }
        if let Some(l) = self.learn_skills {
            a.learn_skills = l;
        }
        if let Some(cap) = self.routine_cap {
            super::routine_cap::set(a, cap);
        }
    }

    /// The tool's words for what changed beyond the model and effort (the
    /// chat's "Now on …" line says those).
    pub fn said(&self, before: &store::Agent, after: &store::Agent) -> Vec<String> {
        let mut out = Vec::new();
        if after.muted != before.muted {
            out.push(
                if after.muted {
                    "no notifications from it now (unread and the badge still count it)"
                } else {
                    "it notifies again"
                }
                .to_string(),
            );
        }
        if after.learn_skills != before.learn_skills {
            out.push(format!(
                "Save new skills: {} (it {})",
                after.learn_skills.label(),
                after.learn_skills.said()
            ));
        }
        if self.routine_model.is_some() && after.routine_model != before.routine_model {
            out.push(format!(
                "its routines run on {}",
                match after.routine_model.as_deref() {
                    None => "the automatic choice",
                    Some("same") => "the same model as its chats",
                    Some(m) => m,
                }
            ));
        }
        let cap = |a: &store::Agent| a.routine_cap.as_ref().map(|c| c.tokens);
        if self.routine_cap.is_some() && cap(after) != cap(before) {
            out.push(super::routine_cap::cap_words(cap(after)));
        }
        out
    }
}

/// What `update_agent`'s `color`, `colorway`, `icon` and `key` change for
/// this agent: only what differs from what it wears now. Looks aren't
/// settings, so this applies without a card. (A shape, face or finish from
/// before keys is no longer a look: nothing draws one.)
#[derive(Debug, Default, PartialEq)]
pub(super) struct LookUpdate {
    pub color: Option<String>,
    /// Its key's colourway, legend and bound key (`keys`).
    pub key: super::keys::KeyChange,
}

impl LookUpdate {
    /// "now Teal, on key Q" (or "now blue" for a colour), for the tool's reply.
    pub fn line(&self) -> Option<String> {
        // A colour asked for moves the colourway too: said once, as the colour.
        let mut key = self.key.clone();
        if self.color.is_some() {
            key.colorway = None;
        }
        let parts: Vec<String> = self
            .color
            .as_ref()
            .map(|c| format!("now {c}"))
            .into_iter()
            .chain(key.line())
            .collect();
        (!parts.is_empty()).then(|| parts.join(", "))
    }
}

pub(super) fn look_args(
    agent: &store::Agent,
    team: &[store::Agent],
    args: &Value,
) -> Result<LookUpdate, String> {
    let key = |k: &str| {
        args.get(k)
            .and_then(Value::as_str)
            .map(|s| s.trim().to_ascii_lowercase())
            .filter(|s| !s.is_empty())
    };
    let color = key("color");
    let mut out = LookUpdate::default();
    if let Some(c) = color {
        if !store::COLORS.contains(&c.as_str()) {
            return Err(format!(
                "There's no colour called \"{c}\": {}.",
                store::COLORS.join(", ")
            ));
        }
        if c != agent.color {
            out.color = Some(c);
        }
    }
    let colorway =
        key("colorway").or_else(|| out.color.as_deref().map(super::keys::colorway_for_color));
    out.key = super::keys::KeyChange::checked(
        Some(agent),
        team,
        colorway.as_deref(),
        key("icon").as_deref(),
        args.get("key").and_then(Value::as_str),
    )?;
    Ok(out)
}

/// The Chief's delete is a soft one: the agent leaves the team and waits in
/// Recently deleted for 30 days, restorable by the user (`admin::soft_delete`).
async fn delete_agent(app: &AppHandle, caller: &store::Agent, args: &Value) -> Value {
    let Some(target) = arg(args, "agent") else {
        return error("`agent` is required.");
    };
    let agent = match store::find(target) {
        Ok(Some(a)) => a,
        _ => return error(format!("There's no agent called {target}.")),
    };
    if agent.is_main {
        return error("The Chief of Staff can't be deleted.");
    }
    match super::admin::soft_delete(app, caller, &agent).await {
        Ok(()) => text(format!(
            "Deleted {}. It's in Recently deleted for {} days: the user can restore it from Settings → Agents.",
            agent.name,
            store::TRASH_DAYS
        )),
        Err(e) => error(e.to_string()),
    }
}

/// A login card (`agents/logins.rs`). Nothing waits on it: connecting or
/// declining wakes the agent.
/// The access chain first (`access_chain`): a card only when nothing on
/// this Mac reaches it and nobody asked already.
async fn request_login(app: &AppHandle, caller: &store::Agent, args: &Value) -> Value {
    let ask = super::logins::Ask::from_args(args);
    let tried = super::access_chain::Tried::from_args(args);
    let outside = runner::from_outside(&caller.id);
    match super::access_chain::request(app, caller, &ask, &tried, outside).await {
        Ok(reply) => text(reply),
        Err(e) => error(e.to_string()),
    }
}

/// A secure input card. Nothing waits on it: saving or declining wakes the
/// agent (see `commands::agents::agents_save_secret`), so a card answered
/// tomorrow works as well as one answered now.
fn request_secret(app: &AppHandle, caller: &store::Agent, args: &Value) -> Value {
    request_secret_as(app, caller, args, false)
}

fn request_secret_as(app: &AppHandle, caller: &store::Agent, args: &Value, quiet: bool) -> Value {
    let labels: Vec<String> = args
        .get("fields")
        .and_then(Value::as_array)
        .map(|a| {
            a.iter()
                .filter_map(Value::as_str)
                .map(str::to_string)
                .collect()
        })
        .unwrap_or_default();
    let mut request = match super::secrets::build_request(
        caller,
        arg(args, "name").unwrap_or(""),
        arg(args, "purpose").unwrap_or(""),
        arg(args, "kind").unwrap_or(""),
        &labels,
    ) {
        Ok(r) => r,
        Err(e) => return error(e.to_string()),
    };
    request.quiet = quiet;
    // Its project's env file already holds one: no card (`access_chain`).
    if let Some(said) = (!runner::from_outside(&caller.id))
        .then(|| super::access_chain::project_has(caller, &[&request.name]))
        .flatten()
    {
        return text(said);
    }
    // Asked already in this task and nobody answered: not again.
    if super::expiry::already_expired(&caller.id, &super::expiry::secret_key(&request.name)) {
        return text(super::expiry::told_maybe_later(&request.name));
    }
    // An app the user chose not to connect isn't asked for by another door.
    if let Some(refused) =
        super::declined::refusal_for_text(&format!("{} {}", request.name, request.purpose))
    {
        return text(refused);
    }
    let open = store::pending_approvals(&caller.id).unwrap_or_default();
    if open
        .iter()
        .any(|a| a.secret.as_ref().is_some_and(|s| s.name == request.name))
    {
        return text(format!(
            "You already asked for {}; the card is still waiting in this chat. Stop here.",
            request.name
        ));
    }
    let mut approval = new_card(
        store::new_id(),
        format!("Secure input · {}", request.name),
        request.purpose.clone(),
        None,
    );
    let reply = super::secrets::asked_reply(&request);
    approval.secret = Some(request);
    let mut card = runner::new_message(&caller.id, MessageKind::Approval, "");
    card.approval = Some(approval);
    if let Err(e) = runner::record(app, card) {
        return error(e.to_string());
    }
    store::refresh_pending(&caller.id);
    super::notify::refresh_badge(app);
    let _ = tauri::Emitter::emit(app, runner::EVENT_REGISTRY, ());
    text(reply)
}

/// Put an Allow / Deny card in the caller's chat and wait for the answer.
///
/// `call` is the Claude Code tool call the card is about, if any. Every card
/// outlives the wait (see APPROVAL_WAIT_SECS): a late Allow grants that call,
/// or the same ask made again, once (`answer_late`).
pub(super) async fn ask_user(
    app: &AppHandle,
    caller: &store::Agent,
    title: String,
    detail: String,
    call: Option<(&str, &Value)>,
) -> Answer {
    ask(app, caller, title, None, detail, call).await
}

/// `ask_user` for a card that is all words (a "When…" routine's): they are
/// its plain line (`summary`), drawn as prose, with no raw detail behind
/// them. Not a raw-detail card, so not `Risk::High` for being one.
pub(super) async fn ask_user_prose(
    app: &AppHandle,
    caller: &store::Agent,
    title: String,
    text: String,
) -> Answer {
    ask(app, caller, title, Some(text), String::new(), None).await
}

/// `ask_user` for a card whose detail is raw (a push): it leads with `summary`
/// and keeps the detail behind Details. Never tied to a tool call. Its
/// callers act as the user off this Mac (publishing a branch, opening a pull
/// request) or run a project's own scripts, so the card is `Risk::High`.
pub(super) async fn ask_user_with_summary(
    app: &AppHandle,
    caller: &store::Agent,
    title: String,
    summary: String,
    detail: String,
) -> Answer {
    ask(app, caller, title, Some(summary), detail, None).await
}

async fn ask(
    app: &AppHandle,
    caller: &store::Agent,
    title: String,
    summary: Option<String>,
    detail: String,
    call: Option<(&str, &Value)>,
) -> Answer {
    ask_inner(app, caller, title, summary, detail, call, None).await
}

/// "Do these under your name?" (`ask_plan`): one card for the whole plan.
/// Allow makes the grant where it's answered (`answer_card`).
pub(super) async fn ask_plan_card(
    app: &AppHandle,
    caller: &store::Agent,
    title: String,
    summary: String,
    detail: String,
    plan: super::plan_grant::Plan,
) -> Answer {
    ask_inner(app, caller, title, Some(summary), detail, None, Some(plan)).await
}

/// Whether the same ask made again may wait on the card already up: not a
/// step on something the app couldn't read, which may be another thing now.
fn may_join(call: Option<(&str, &Value)>) -> bool {
    !call.is_some_and(|(tool, input)| super::browser_step::unknown(tool, input))
}

async fn ask_inner(
    app: &AppHandle,
    caller: &store::Agent,
    title: String,
    summary: Option<String>,
    detail: String,
    call: Option<(&str, &Value)>,
    plan: Option<super::plan_grant::Plan>,
) -> Answer {
    // The same ask expired unanswered earlier in this task: not raised again.
    let key = match call {
        Some((tool, input)) => super::expiry::tool_key(tool, input),
        // A card of words (`ask_user_prose`) is told apart by them.
        None if detail.is_empty() => {
            super::expiry::ask_key(&title, summary.as_deref().unwrap_or_default())
        }
        None => super::expiry::ask_key(&title, &detail),
    };
    if super::expiry::already_expired(&caller.id, &key) {
        return Answer::NotYet;
    }
    // Already on its way to the go-live card from this turn (`set_aside_now`).
    if runner::set_aside_already(&caller.id, &key) {
        return Answer::NotYet;
    }
    // The user allowed this very card after its wait ran out
    // (`answer_late`): asked again exactly as before, it goes through once.
    if plan.is_none() && call.is_none() && take_card_grant(&caller.id, &key) {
        return Answer::Allowed;
    }
    // A card stays up until it's answered (`expiry::verdict`): the same ask
    // made again while it's up is no second card. The call waits on the one
    // already there; if another call already does, it's told it's waiting.
    // Only the same request, by its exact inputs, may wait on the user's
    // answer to that card: two different actions can share a summary line.
    let existing = open_card_id_for(&caller.id, &key);
    if existing.as_deref().is_some_and(is_waited_on) {
        return Answer::NotYet;
    }
    if existing.is_some() && !may_join(call) {
        return Answer::NotYet;
    }
    let request_id = existing.clone().unwrap_or_else(store::new_id);
    let (tx, rx) = oneshot::channel();
    PENDING_APPROVALS
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .insert(request_id.clone(), tx);
    if existing.is_some() {
        // Answered between the look and the wait: that answer is this one.
        // A late Allow it made is used here, not left for a later call.
        if let Some(answered) = settled_answer(&caller.id, &request_id) {
            drop_waiter(&request_id);
            if answered == Answer::Allowed && call.is_none() {
                take_card_grant(&caller.id, &key);
            } else if let (Answer::Allowed, Some((tool, input))) = (&answered, call) {
                take_grant(&caller.id, tool, input);
            }
            return answered;
        }
        return wait_on_card(app, caller, request_id, rx).await;
    }

    let mut card = runner::new_message(&caller.id, MessageKind::Approval, "");
    let detail_was_empty = detail.is_empty();
    let mut approval = new_card(request_id.clone(), title, detail, call);
    // `new_card` gave a tool call its plain line; a caller's own wins. A
    // summary with raw lines behind it (a push) is a raw-detail card; one
    // with none is a card of words (`ask_user_prose`).
    let raw = summary.is_some() && !detail_was_empty;
    if summary.is_some() {
        approval.summary = summary;
    }
    // A call on Bold's floor can't be always allowed, whoever's rule it would be.
    if let Some((tool, input)) = call {
        if let Some(why) = super::remember::never_always(caller, tool, input) {
            approval.always_note = Some(format!("Can't be always allowed: {why}."));
            approval.always_refused = true;
        }
    }
    approval.risk = risk_of(caller, call, plan.is_some() || raw);
    approval.send_from = plan.as_ref().and_then(super::plan_grant::send_from);
    approval.plan = plan;
    if call.is_some() {
        approval.from_outside =
            Some(runner::from_outside(&caller.id) || super::exposure::read_outside(&caller.id));
    }
    let pointer = approval.title.clone();
    // A teammate on a handed-off job: the user is asked once, on the go-live
    // card in the chat where they asked for it (`runner::parked`). No card
    // waits here, nothing points at one and nothing is announced; the call
    // is parked at once and the agent carries on.
    if runner::straight_to_go_live(&caller.id) {
        card.approval = Some(approval.clone());
        if runner::record_quietly(app, card.clone()).is_ok()
            && runner::set_aside_now(app, caller, &approval)
        {
            super::notify::refresh_badge(app);
            return Answer::NotYet;
        }
        // Not a step the go-live card can grant: it waits here, as before.
        store::refresh_pending(&caller.id);
        super::notify::refresh_badge(app);
        runner::point_to_card(app, caller, &pointer);
        return wait_on_card(app, caller, request_id, rx).await;
    }
    card.approval = Some(approval);
    let _ = runner::record(app, card);
    store::refresh_pending(&caller.id);
    super::notify::refresh_badge(app);
    // Working for another agent: a line where the user is talking says so.
    runner::point_to_card(app, caller, &pointer);
    wait_on_card(app, caller, request_id, rx).await
}

/// Wait on a card in the caller's chat for as long as the engine will hold
/// the call (`approval_wait`). The card outlives the wait: unanswered, it
/// stays up (`expiry::verdict`), and a later Allow grants exactly what it
/// asked for and wakes the agent to do it (`answer_late`). Observed: about
/// fifteen cards a week expired at four minutes, before the user got to
/// them, and the work waited on a typed "go ahead".
async fn wait_on_card(
    app: &AppHandle,
    caller: &store::Agent,
    request_id: String,
    rx: oneshot::Receiver<bool>,
) -> Answer {
    // "Waiting for your OK" until this card and any other open one are answered.
    let wait = runner::begin_wait(app, &caller.id);

    let waited = tokio::time::timeout(approval_wait(), rx)
        .await
        .ok()
        .map(Result::ok);
    // The command wrote the decision (and any note) before waking us.
    let answer = read_wait(waited, || {
        store::find_approval(&caller.id, &request_id)
            .ok()
            .flatten()
            .and_then(|a| a.note)
    });
    // No answer in the grace: parked. The turn goes on, and ends on it in
    // its "Waiting on you" (`runner::parked`).
    if answer == Answer::NotYet && settled_answer(&caller.id, &request_id).is_none() {
        runner::note_parked(&caller.id, &request_id);
    }
    store::refresh_pending(&caller.id);
    PENDING_APPROVALS
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .remove(&request_id);
    let _ = tauri::Emitter::emit(app, runner::EVENT_REGISTRY, ());
    super::notify::refresh_badge(app);
    // Back to work, unless another card is still open, or the turn already
    // ended under this one (Stop, or the user interrupted it).
    drop(wait);
    answer
}

/// Whether a card asking for `key` is still up in the agent's chat.
#[cfg_attr(not(test), allow(dead_code))] // used by tests; kept for the card paths that come back
pub(super) fn open_card_for(agent_id: &str, key: &str) -> bool {
    open_card_id_for(agent_id, key).is_some()
}

/// The card asking for `key` still up in the agent's chat, if any.
pub(super) fn open_card_id_for(agent_id: &str, key: &str) -> Option<String> {
    store::pending_approvals(agent_id)
        .unwrap_or_default()
        .into_iter()
        .find(|a| super::expiry::key_for(a) == key)
        .map(|a| a.request_id)
}

/// The answer already written on a card, if it's no longer pending.
fn settled_answer(agent_id: &str, request_id: &str) -> Option<Answer> {
    let a = store::find_approval(agent_id, request_id).ok().flatten()?;
    match a.status {
        ApprovalStatus::Pending => None,
        ApprovalStatus::Allowed => Some(Answer::Allowed),
        ApprovalStatus::Denied => Some(Answer::Denied(a.note)),
        _ => Some(Answer::NotYet),
    }
}

/// What a wait on a card came to: `None` when the wait ran out, `Some(None)`
/// when nobody will answer it any more. Neither is the user's answer.
pub(super) fn read_wait(
    waited: Option<Option<bool>>,
    note: impl FnOnce() -> Option<String>,
) -> Answer {
    match waited {
        Some(Some(true)) => Answer::Allowed,
        Some(Some(false)) => Answer::Denied(note()),
        Some(None) | None => Answer::NotYet,
    }
}

/// `set_morning_brief` (`agents/brief.rs`). The user's setting: never in a
/// turn answering outside text. Adding a check (a daily read of their apps)
/// wants their own message, else a card; anything else applies at once with
/// a line.
async fn morning_brief(app: &AppHandle, caller: &store::Agent, args: &Value) -> Value {
    if runner::from_outside(&caller.id) {
        return error("Not while answering what came from outside this app: the morning brief is the user's to set. Tell the user instead.");
    }
    let now = super::brief::get();
    let next = match super::brief::wanted(args, &now) {
        Ok(next) => next,
        Err(e) => return error(e),
    };
    if super::brief::adds_checks(&now, &next) && !runner::users_own_ask(&caller.id) {
        let answer = ask_user(
            app,
            caller,
            "Add checks to your morning brief?".to_string(),
            super::brief::checks_line(&next),
            None,
        )
        .await;
        if let Some(refused) = refused_reply(&answer, "add them") {
            return error(refused);
        }
    }
    let saved = if next != now {
        match super::brief::set(next) {
            Ok(saved) => {
                let _ = tauri::Emitter::emit(app, super::brief::EVENT, ());
                let line = runner::new_message(
                    &caller.id,
                    store::MessageKind::Note,
                    super::brief::describe(&saved),
                );
                let _ = runner::record(app, line);
                saved
            }
            Err(e) => return error(e.to_string()),
        }
    } else {
        now
    };
    let mut told = format!(
        "{} Tell the user in one line.",
        super::brief::describe(&saved)
    );
    if args.get("now").and_then(Value::as_bool) == Some(true) {
        match super::brief::post_now(app).await {
            Ok(true) => {
                told = format!(
                    "{} Today's brief is posted in your chat; don't repeat it.",
                    super::brief::describe(&saved)
                )
            }
            Ok(false) => told = "There was nothing for a brief.".to_string(),
            Err(e) => return error(format!("Couldn't post the brief: {e}")),
        }
    }
    text(told)
}

pub(super) fn refused_reply(answer: &Answer, what: &str) -> Option<String> {
    match answer {
        Answer::Allowed => None,
        Answer::Denied(None) => Some(format!("The user said no. Don't {what}.")),
        Answer::Denied(Some(note)) => Some(format!(
            "The user said no, and told you: \"{note}\". Don't {what}."
        )),
        Answer::NotYet => Some(format!(
            "Don't {what} yet. {}",
            super::expiry::STILL_WAITING
        )),
    }
}

/// How risky a card's Allow is (`Approval::risk`), from the same classifier
/// the levels use: a tool call is `High` when it is on Bold's floor
/// (`go_hard::floor`: deleting outside the work folders, pushing, publishing,
/// deploys, sending, money, credentials, `sudo`, system files, any action in
/// the user's browser), else `Low`. A plan (`ask_plan`: things done under the
/// user's name) and a raw-detail card (`ask_user_with_summary`: a push, a
/// pull request, a project's own scripts) are `High`. Anything else is left
/// unclassified, which the phone opens in full rather than answer in place.
pub(crate) fn risk_of(
    caller: &store::Agent,
    call: Option<(&str, &Value)>,
    acts_as_user: bool,
) -> Option<store::Risk> {
    let ctx = call.and_then(|_| super::autoallow::Ctx::for_agent(caller));
    risk_for(ctx.as_ref(), call, acts_as_user)
}

/// `risk_of` with the turn's context given. No context for a call (the
/// agent's home can't be laid out) is `High`: unread is never low.
pub(crate) fn risk_for(
    ctx: Option<&super::autoallow::Ctx>,
    call: Option<(&str, &Value)>,
    acts_as_user: bool,
) -> Option<store::Risk> {
    if acts_as_user {
        return Some(store::Risk::High);
    }
    let (tool, input) = call?;
    let Some(ctx) = ctx else {
        return Some(store::Risk::High);
    };
    Some(if super::go_hard::floor(tool, input, ctx) {
        store::Risk::High
    } else {
        store::Risk::Low
    })
}

/// The card for a request. Only a Claude Code tool call can be always
/// allowed: Ship Studio's own confirmations (delete an agent) never offer it.
pub(crate) fn new_card(
    request_id: String,
    title: String,
    detail: String,
    call: Option<(&str, &Value)>,
) -> Approval {
    // Spending money is never kept as a standing yes (`go_hard::spends`):
    // the card still says what its rule would be, and answering Always on it
    // is refused (`commands::agents::answer_card_from`).
    let spends = call.is_some_and(|(tool, input)| super::go_hard::spends(tool, input));
    let always = call.and_then(|(tool, input)| permissions::suggest(tool, input));
    Approval {
        request_id,
        title,
        detail,
        status: ApprovalStatus::Pending,
        tool: call.map(|(tool, _)| tool.to_string()),
        input: call.map(|(_, input)| input.clone()),
        always_note: super::remember::always_note(
            always.as_ref().filter(|_| !spends),
            spends,
            call.is_some(),
        ),
        // A command's reason is its line already (`admin::summary_for`).
        risk_note: call
            .filter(|(tool, _)| *tool != "Bash")
            .and_then(|(tool, input)| super::risk_note::of(tool, input)),
        always_refused: spends,
        always,
        always_allowed: false,
        // What it does and why, in words; the raw call goes behind Details.
        summary: call.and_then(|(tool, input)| super::admin::summary_for(tool, input, None)),
        note: None,
        prompt: None,
        choice: None,
        secret: None,
        connector: None,
        login: None,
        set_aside: None,
        expiry: None,
        answered_from: None,
        from_outside: None,
        front: None,
        settings: None,
        plan: None,
        handoff: None,
        gate: None,
        step_in: None,
        crossover: None,
        account_switch: None,
        skill: None,
        slack_reply: None,
        risk: None,
        send_from: None,
    }
}

/// The user chose "Always allow" on a card: keep its scope as a rule, and
/// return it so the other cards it covers can be answered too.
pub fn always_allow(
    agent_id: &str,
    approval: &Approval,
) -> Result<permissions::Scope, CommandError> {
    let Some(scope) = approval.always.clone() else {
        return Err(CommandError::expected(
            "This one can't be always allowed. Allow it once instead.",
        ));
    };
    store::update(agent_id, |a| {
        // The same rule remembered from chat becomes the card's: Always on
        // the card is the user's own choice, floor and all.
        if let Some(rule) = a.permissions.iter_mut().find(|r| r.scope.same_rule(&scope)) {
            rule.scope.said = None;
        } else {
            a.permissions.push(permissions::Rule {
                id: store::new_id(),
                scope: scope.clone(),
                created_at: store::now_ms(),
                extra: Default::default(),
            });
        }
    })?;
    Ok(scope)
}

/// The other open cards a new rule covers: they'd go through without asking
/// now, so they shouldn't sit there asking.
pub fn covered_by(scope: &permissions::Scope, open: &[Approval], except: &str) -> Vec<String> {
    open.iter()
        .filter(|a| a.request_id != except && a.status == ApprovalStatus::Pending)
        .filter(|a| match (&a.tool, &a.input) {
            (Some(tool), Some(input)) => scope.matches(tool, input),
            _ => false,
        })
        .map(|a| a.request_id.clone())
        .collect()
}

/// What an automatically allowed call is, in one line: the command or the
/// address when there is one, else what the tool does.
fn one_line(tool: &str, input: &Value) -> String {
    let (title, detail) = describe_request(tool, input);
    let line = match tool {
        "Bash" | "WebFetch" | "WebSearch" => detail.lines().next().unwrap_or("").trim().to_string(),
        _ => String::new(),
    };
    let line = if line.is_empty() { title } else { line };
    if line.chars().count() > 120 {
        line.chars().take(120).collect::<String>() + "…"
    } else {
        line
    }
}

/// The user answered a card nobody is waiting on any more. Allow grants that
/// exact call once and wakes the agent to finish; Deny just records it.
pub fn answer_late(
    app: &AppHandle,
    agent_id: &str,
    approval: &Approval,
    allow: bool,
) -> Result<(), CommandError> {
    // A hand-off's go-live card: its steps go back to whoever parked them.
    if runner::go_live(app, agent_id, &approval.request_id, allow) {
        return Ok(());
    }
    // In the conversation the card was raised in, wherever the agent is now
    // (one turn at a time: it queues behind one running).
    let conversation = store::card(agent_id, &approval.request_id).and_then(|m| m.conversation);
    // A plan: the grant was made where it was answered; wake the agent to do it.
    if let Some(plan) = &approval.plan {
        if allow {
            runner::enqueue_app_in(
                app,
                agent_id,
                super::plan_grant::late_line(plan),
                conversation,
            );
        }
        return Ok(());
    }
    let Some(grant) = late_grant(approval) else {
        return Err(CommandError::expected(
            "That request isn't waiting any more. Ask the agent to try again.",
        ));
    };
    if !allow {
        // A No with words is handed over with them (`commands::agents::wake`).
        let noted = store::find_approval(agent_id, &approval.request_id)
            .ok()
            .flatten()
            .is_some_and(|a| a.note.is_some());
        if !noted {
            runner::enqueue_app_in(app, agent_id, late_deny_prompt(approval), conversation);
        }
        return Ok(());
    }
    match grant {
        LateGrantOf::Call(tool, input) => {
            grant_once(agent_id, &tool, &input);
            // "Allow lets it send there again … until the task finishes":
            // the turn this wakes is that task (`data_out::carry`).
            // In the conversation that turn runs in; the card it was is
            // the one the user read, so every site on it is covered.
            super::data_out::carry(agent_id, conversation.as_deref(), &tool, &input, None);
        }
        LateGrantOf::Card(key) => grant_card_once(agent_id, &key),
    }
    // Said in the chat, so the turn that follows isn't a mystery.
    let mut line = runner::new_message(
        agent_id,
        MessageKind::Note,
        late_allow_line(&approval.title),
    );
    line.conversation = conversation.clone();
    let _ = runner::record(app, line);
    runner::enqueue_app_in(app, agent_id, late_allow_prompt(approval), conversation);
    Ok(())
}

/// What a card's ask is, in its plain words.
pub(super) fn card_words(approval: &Approval) -> String {
    match approval.summary.as_deref().filter(|s| !s.trim().is_empty()) {
        Some(summary) if approval.detail.trim().is_empty() => summary.to_string(),
        _ if approval.detail.trim().is_empty() => approval.title.clone(),
        _ => format!("{} — {}", approval.title, approval.detail),
    }
}

/// What the agent is told after a late No.
pub(super) fn late_deny_prompt(approval: &Approval) -> String {
    format!(
        "[The user said no to what you parked earlier: {}. Don't do it, and don't do it another way. Adjust, then report what that leaves.]",
        card_words(approval)
    )
}

/// What a late Allow grants: the exact tool call the card showed, or (a
/// card with none behind it, a push or the app's own "OK?") the same ask
/// again, by kind and target. Cards answered some other way grant nothing.
#[derive(Debug, Clone, PartialEq)]
pub(super) enum LateGrantOf {
    Call(String, Value),
    Card(String),
}

pub(super) fn late_grant(approval: &Approval) -> Option<LateGrantOf> {
    if let (Some(tool), Some(input)) = (&approval.tool, &approval.input) {
        return Some(LateGrantOf::Call(tool.clone(), input.clone()));
    }
    let special = approval.plan.is_some()
        || approval.secret.is_some()
        || approval.login.is_some()
        || approval.prompt.is_some()
        || approval.connector.is_some()
        || approval.front.is_some()
        || approval.step_in.is_some()
        || approval.settings.is_some()
        || approval.handoff.is_some()
        || approval.gate.is_some()
        || approval.crossover.is_some()
        || approval.account_switch.is_some()
        || approval.skill.is_some()
        || approval.slack_reply.is_some();
    (!special).then(|| LateGrantOf::Card(super::expiry::key_for(approval)))
}

/// The chat line a late Allow leaves.
pub(super) fn late_allow_line(title: &str) -> String {
    format!("Allowed after it had stopped waiting · {title}. Picking it back up.")
}

/// What the agent is woken with after a late Allow.
pub(super) fn late_allow_prompt(approval: &Approval) -> String {
    format!(
        "[The user allowed what you parked earlier: {}. Do it now, exactly that: make the same call with the same request and it goes through without another card. Nothing else is covered. Then finish whatever was waiting on it and report.]",
        card_words(approval)
    )
}

/// Turn a pending tool call into words a person can approve.
pub fn describe_request(tool: &str, input: &Value) -> (String, String) {
    let field = |k: &str| {
        input
            .get(k)
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string()
    };
    match tool {
        // The step in the agent's own words, never "Run a command" (`admin::command_title`).
        "Bash" => (super::admin::command_title(input), field("command")),
        "Write" => ("Create a file".into(), field("file_path")),
        "Edit" | "MultiEdit" => ("Edit a file".into(), field("file_path")),
        "Read" => ("Read a file outside its folders".into(), field("file_path")),
        "WebFetch" => ("Open a web page".into(), field("url")),
        "WebSearch" => ("Search the web".into(), field("query")),
        "Artifact" if field("action") == "read" => {
            ("Read a claude.ai artifact".into(), field("url"))
        }
        other => {
            let mut detail = plain_fields(input)
                .unwrap_or_else(|| serde_json::to_string_pretty(input).unwrap_or_default());
            if detail.chars().count() > 1200 {
                detail = detail.chars().take(1200).collect::<String>() + "…";
            }
            (mcp_title(other), detail)
        }
    }
}

/// An app call's arguments as lines anyone can read ("To: dana@acme.com",
/// "Subject: Thursday"), not JSON (Cade, 2026-11-14: "the cards read like
/// code"). Every value is shown as sent: text verbatim (a long or multi-line
/// one under its name), numbers and yes/no as written, a list of words
/// joined, anything nested as compact JSON. Empty fields are left out.
/// `None` when the input isn't a set of named fields.
pub(super) fn plain_fields(input: &Value) -> Option<String> {
    let fields = input.as_object()?;
    // Who and what first, the long text last, as a message reads.
    let rank = |key: &str| {
        let k = key.to_ascii_lowercase();
        const FIRST: [&str; 8] = [
            "to",
            "recipients",
            "channel",
            "from",
            "cc",
            "bcc",
            "subject",
            "title",
        ];
        const LAST: [&str; 6] = ["body", "text", "content", "message", "html", "description"];
        FIRST
            .iter()
            .position(|f| *f == k)
            .map(|i| i as i32 - 100)
            .or_else(|| LAST.iter().position(|f| *f == k).map(|i| 100 + i as i32))
            .unwrap_or(0)
    };
    let mut ordered: Vec<(&String, &Value)> = fields.iter().collect();
    ordered.sort_by_key(|(k, _)| rank(k));
    let mut lines = Vec::new();
    for (key, value) in ordered {
        let shown = match value {
            Value::Null => continue,
            Value::String(s) if s.trim().is_empty() => continue,
            Value::Array(a) if a.is_empty() => continue,
            Value::Object(o) if o.is_empty() => continue,
            Value::String(s) => s.clone(),
            Value::Bool(b) => (if *b { "yes" } else { "no" }).to_string(),
            Value::Number(n) => n.to_string(),
            Value::Array(a) if a.iter().all(Value::is_string) => a
                .iter()
                .filter_map(Value::as_str)
                .collect::<Vec<_>>()
                .join(", "),
            other => serde_json::to_string(other).unwrap_or_default(),
        };
        let words = split_words(key).join(" ");
        let mut name = words.chars();
        let name = match name.next() {
            Some(first) => first.to_uppercase().chain(name).collect::<String>(),
            None => continue,
        };
        if shown.contains('\n') || shown.chars().count() > 60 {
            lines.push(format!("{name}:\n{shown}"));
        } else {
            lines.push(format!("{name}: {shown}"));
        }
    }
    (!lines.is_empty()).then(|| lines.join("\n"))
}

/// `mcp__gmail__send_email` → "Send an email · Gmail": a verb phrase from the
/// tool's name, with the server it belongs to as context. Anything that isn't
/// an MCP tool name keeps its own name after "Use".
pub(super) fn mcp_title(tool: &str) -> String {
    let Some((server, name)) = tool.strip_prefix("mcp__").and_then(|t| t.split_once("__")) else {
        return format!("Use {tool}");
    };
    if let Some(title) = browser_tool_title(server, name) {
        return format!("{title} · {}", service_name(server));
    }
    // "tabs_context_mcp", "javascript_tool": the server's own suffix and the
    // word "tool" aren't words anyone says.
    let words: Vec<String> = split_words(name)
        .into_iter()
        .filter(|w| w != "mcp" && w != "tool")
        .collect();
    let Some((verb, object)) = words.split_first() else {
        return format!("Use {tool}");
    };
    // Not every tool's name starts with a verb ("tabs_context"): those read
    // "Use tabs context", never "Tabs a context".
    if !object.is_empty() && !TOOL_VERBS.contains(&verb.as_str()) {
        return format!("Use {} · {}", words.join(" "), service_name(server));
    }
    let mut phrase = capitalize(verb);
    if !object.is_empty() {
        let last = object.last().map(String::as_str).unwrap_or("");
        // "Send an email", "Create a draft"; but "List messages", "Get status".
        let countable = !last.ends_with('s')
            && ![
                "content",
                "data",
                "info",
                "information",
                "metadata",
                "text",
                "code",
                "status",
            ]
            .contains(&last);
        if countable {
            let vowel = object[0].starts_with(['a', 'e', 'i', 'o', 'u']);
            phrase.push_str(if vowel { " an" } else { " a" });
        }
        phrase.push(' ');
        phrase.push_str(&object.join(" "));
    }
    format!("{phrase} · {}", service_name(server))
}

/// Verbs an MCP tool's name usually starts with. A name that starts with
/// anything else is a noun phrase, said as "Use …".
const TOOL_VERBS: [&str; 44] = [
    "add", "append", "archive", "ask", "cancel", "check", "click", "close", "comment", "create",
    "delete", "download", "draft", "edit", "fetch", "fill", "find", "get", "invite", "label",
    "list", "load", "mark", "merge", "move", "open", "post", "publish", "query", "read", "remove",
    "reply", "run", "save", "schedule", "search", "send", "set", "share", "start", "stop",
    "submit", "update", "upload",
];

/// The browser extension's tools, in what they do to the page. Its names are
/// nouns ("computer", "javascript_tool", "tabs_context_mcp"), which the verb
/// rule turned into "Javascript a tool" and "Tabs a context".
fn browser_tool_title(server: &str, name: &str) -> Option<&'static str> {
    // The user's own Chrome through the app's extension (`user_chrome`).
    if server == crate::user_chrome::tools::SERVER_KEY {
        return Some(match name {
            "open" => "Open a page in your Chrome",
            "navigate" => "Go to a page in your Chrome",
            "read_page" | "find" | "get_text" => "Read the page",
            "read_console" | "read_network" => "Read the page's console or requests",
            "screenshot" => "Look at the page",
            "click" => "Click on the page",
            "hover" => "Point at something on the page",
            "type" => "Type on the page",
            "press" => "Press a key on the page",
            "attach_image" => "Attach a picture on the page",
            "scroll" => "Scroll the page",
            "wait_for" => "Wait for the page",
            "tabs" => "See its tabs in your Chrome",
            "browsers" | "use_browser" => "Pick a Chrome profile",
            "close_tab" => "Close a tab",
            _ => return None,
        });
    }
    // The agents' browser (`agent_browser::tools`).
    if server == crate::agent_browser::tools::SERVER_KEY {
        return Some(match name {
            "open" => "Open a page in the agents' browser",
            "navigate" => "Go to a page in the agents' browser",
            "read_page" | "find" | "get_text" => "Read the page",
            "screenshot" => "Look at the page",
            "click" => "Click on the page",
            "type" => "Type on the page",
            "press" => "Press a key on the page",
            "scroll" => "Scroll the page",
            "wait_for" => "Wait for the page",
            "tabs" => "See its browser tabs",
            "close_tab" => "Close a tab",
            _ => return None,
        });
    }
    if !matches!(
        server.to_ascii_lowercase().as_str(),
        "claude-in-chrome" | "claude_in_chrome" | "chrome"
    ) {
        return None;
    }
    Some(match name {
        "computer" => "Click and type in the browser",
        "navigate" => "Open a page",
        "javascript_tool" => "Run a script on the page",
        "tabs_context_mcp" | "tabs_context" => "See its browser tabs",
        "tabs_create_mcp" | "tabs_create" => "Open a tab",
        "read_page" | "get_page_text" => "Read the page",
        "find" => "Find something on the page",
        "form_input" => "Fill in a form",
        "read_console_messages" => "Read the page's console",
        "read_network_requests" => "Read the page's network requests",
        "upload_image" => "Upload an image",
        "resize_window" => "Resize the browser window",
        "gif_creator" => "Record the screen",
        _ => return None,
    })
}

/// An MCP server's name as a person would say it: `claude_ai_Gmail` →
/// "Gmail", `claude_ai_Google_Drive` → "Google Drive", `github` → "GitHub".
pub(super) fn service_name(server: &str) -> String {
    // Claude.ai connectors arrive as `claude_ai_Gmail`.
    let server = server.strip_prefix("claude_ai_").unwrap_or(server);
    match server.to_ascii_lowercase().as_str() {
        "github" => "GitHub".to_string(),
        "claude-in-chrome" | "claude_in_chrome" | "chrome" => "Chrome".to_string(),
        _ => split_words(server)
            .iter()
            .map(|w| capitalize(w))
            .collect::<Vec<_>>()
            .join(" "),
    }
}

/// `send_email`, `send-email` and `sendEmail` → ["send", "email"].
pub(super) fn split_words(name: &str) -> Vec<String> {
    let mut words = Vec::new();
    let mut current = String::new();
    for c in name.chars() {
        if c == '_' || c == '-' || c == ' ' || c == '.' {
            if !current.is_empty() {
                words.push(std::mem::take(&mut current));
            }
        } else if c.is_uppercase() && current.chars().last().is_some_and(|p| p.is_lowercase()) {
            words.push(std::mem::take(&mut current));
            current.extend(c.to_lowercase());
        } else {
            current.extend(c.to_lowercase());
        }
    }
    if !current.is_empty() {
        words.push(current);
    }
    words
}

fn capitalize(word: &str) -> String {
    let mut chars = word.chars();
    chars
        .next()
        .map(|first| first.to_uppercase().chain(chars).collect())
        .unwrap_or_default()
}

/// What became of a tool call that needed the user's OK.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(super) enum Decision {
    Allow,
    /// Refused, with what to tell the agent.
    Deny(String),
}

/// Whether a standing "Always allow" rule the user gave covers this call: one
/// chosen on a card, or remembered from what they said in chat (`remember`,
/// never on Go hard's floor). With a one-time grant from a late Allow, the
/// only way past a card: no setting (the independence level included) opens another.
fn always_allowed(caller: &store::Agent, tool: &str, input: &Value) -> bool {
    // The outward hold: Bold's ask list waits for a card this run (`hold`).
    !super::hold::holds(caller, tool, input) && super::remember::covers(caller, tool, input)
}

/// A browser step's arguments as it is judged, with what the app read about
/// the control it acts on (`browser_step`). `None`: not a browser step.
async fn judged_step(caller: &store::Agent, tool: &str, input: &Value) -> Option<Value> {
    use super::browser_gate::{AGENTS_SERVER, SERVER, USER_CHROME_SERVER};
    if let Some(name) = tool.strip_prefix(SERVER) {
        return Some(super::browser_gate::judged_in_chrome(
            &caller.id, name, input,
        ));
    }
    let (name, read): (&str, fn(&str, &str, &Value) -> (Value, Value)) =
        if let Some(name) = tool.strip_prefix(USER_CHROME_SERVER) {
            (name, crate::user_chrome::tools::judged)
        } else {
            let name = tool.strip_prefix(AGENTS_SERVER)?;
            (name, crate::agent_browser::tools::judged)
        };
    let (agent, name, args) = (caller.id.clone(), name.to_string(), input.clone());
    let read = tokio::task::spawn_blocking(move || read(&agent, &name, &args).1).await;
    // It couldn't be read: held to this one call.
    Some(
        read.unwrap_or_else(|_| super::browser_step::with(input, Some(json!({ "unknown": true })))),
    )
}

/// Decide a tool call the engine wants the user's OK for: a one-time grant
/// from a late Allow, a standing "Always allow" rule, or else a card. Shared
/// by Claude Code's permission prompt tool and Codex's approval requests.
/// `why` is the engine's own reason, when it gave one, shown on the card.
pub(super) async fn decide(
    app: &AppHandle,
    caller: &store::Agent,
    tool: &str,
    input: &Value,
    why: Option<&str>,
) -> Decision {
    // Off for agents: no card for a call its own server would refuse.
    if tool.starts_with(super::browser_gate::AGENTS_SERVER) {
        let on = super::connections::AGENTS_BROWSER_FOR_TURNS;
        if let Some(why) = crate::agent_browser::tools::off_for_agents(on) {
            return Decision::Deny(why.to_string());
        }
    }
    // A browser step is judged with the tab and the control it acts on.
    let judged;
    let input = match judged_step(caller, tool, input).await {
        Some(step) => {
            judged = step;
            &judged
        }
        None => input,
    };
    let own = [
        super::browser_gate::USER_CHROME_SERVER,
        super::browser_gate::AGENTS_SERVER,
    ];
    if let Some(name) = own.iter().find_map(|s| tool.strip_prefix(s)) {
        if let Some(why) = super::browser_step::unpressable(name, input) {
            return Decision::Deny(why);
        }
        if super::browser_step::gone(name, input) {
            return Decision::Deny(super::browser_step::CHANGED.to_string());
        }
    }
    let decision = decide_inner(app, caller, tool, input, why).await;
    // Where its browser is now, for the next card's "on <site>, as …".
    if decision == Decision::Allow {
        super::browser::note_opened(&caller.id, tool, input);
        // Outside content it is about to read: the rest of the turn asks.
        super::exposure::note(&caller.id, tool, input);
    }
    // The connection relay lets an allowed call through once, so it doesn't
    // ask again (`conn_relay`).
    if decision == Decision::Allow && super::connections::is_connection_tool(tool) {
        super::connections::note_cleared(&caller.id, tool);
    }
    // The same for the agents' browser server, for a call its gate asks
    // about (one it lets through needs no pass, and a pass left over would
    // wait for a later call that does ask).
    if decision == Decision::Allow
        && super::browser_gate::is_own_browser(tool)
        && super::browser_gate::gate(caller, tool, input, runner::from_outside(&caller.id))
            == super::browser_gate::Gate::Ask
    {
        if tool.starts_with(super::browser_gate::USER_CHROME_SERVER) {
            crate::user_chrome::tools::note_cleared(&caller.id, tool, input);
        } else {
            crate::agent_browser::tools::note_cleared(&caller.id, tool, input);
        }
    }
    decision
}

/// Whether this call goes out under the user's name while they hold sends
/// for the exact text's OK (`outward`): then no level, rule or plan without
/// the words answers it, and its card shows the words.
/// `use_account` needs a card: the turn isn't answering the user's own
/// message alone (another agent, a routine, a note the app queued, or a
/// conversation that read outside content: `runner::users_own_ask`).
pub(super) fn use_account_asks(caller_id: &str) -> bool {
    !runner::users_own_ask(caller_id)
}

/// The owner's own request at Go hard or above (`direct`): after outside
/// content, only data leaving and new packages ask. Never a turn answering
/// outside text, an agent, or a note the app queued, alone or batched with
/// the user's message (`runner::users_message_alone`). The exposure mark is
/// what "direct" relaxes, so it doesn't count against it here.
pub(super) fn owner_direct(
    level: super::independence::Level,
    outside: bool,
    caller_id: &str,
) -> bool {
    level.goes_hard() && !outside && runner::users_message_alone(caller_id)
}

/// Whether reading outside content earlier in the conversation puts a card on
/// this call. Never at Unleashed: it asks only before spending money, and an
/// Unleashed agent reads the web all day (Julian, 18 Nov 2026). Below it, raw
/// data leaving and new packages ask (`autoallow::outside_mark_asks`).
pub(super) fn exposure_asks(
    full_send: bool,
    exposed: bool,
    ctx: Option<&super::autoallow::Ctx>,
    tool: &str,
    input: &Value,
    direct: bool,
) -> bool {
    !full_send
        && exposed
        && ctx.is_none_or(|ctx| {
            super::autoallow::outside_mark_asks(tool, input, ctx, full_send, direct)
        })
}

fn holds_for_exact_text(caller: &store::Agent, tool: &str, input: &Value) -> bool {
    super::outward::required(caller) && super::outward::sends_as_user(caller, tool, input)
}

/// The card's words about the exact text going out, when it is held for it.
fn exact_text_block(caller: &store::Agent, tool: &str, input: &Value) -> Option<String> {
    if !holds_for_exact_text(caller, tool, input) {
        return None;
    }
    let ctx = super::autoallow::Ctx::for_agent(caller);
    let typed = super::browser_gate::typed_for(&caller.id, tool, input);
    let texts = super::outward::texts(tool, input, ctx.as_ref(), &typed);
    let on_page =
        tool.starts_with(super::browser_gate::SERVER) || super::browser_gate::is_own_browser(tool);
    Some(super::outward::card_block_for(&texts, on_page))
}

/// A card's plain line with its exact-text block: the words going out lead
/// when the app has them; when it has none, what is done and why leads and
/// that is said once after it, on the same line. Pure.
pub(crate) fn with_exact_text(summary: Option<String>, block: Option<String>) -> Option<String> {
    match (summary, block) {
        (Some(s), Some(b)) if b.starts_with(super::outward::NO_WORDS_ON_PAGE) => {
            Some(match s.split_once("\n\n") {
                Some((first, rest)) => format!("{first} {b}\n\n{rest}"),
                None => format!("{s} {b}"),
            })
        }
        (Some(s), Some(b)) => Some(format!("{b}\n\n{s}")),
        (s, b) => s.or(b),
    }
}

/// A step in the agents' browser the browser gate said asks: a card in the
/// agents' browser's words. Never the independence level (the gate already
/// applied it) and never a standing "Always allow" rule: a rule is for a
/// whole tool, and the gate's send/pay/delete call is about this one step.
async fn agents_browser_card(
    app: &AppHandle,
    caller: &store::Agent,
    tool: &str,
    input: &Value,
) -> Decision {
    let key = super::browser_gate::own_page_key(&caller.id, tool)
        .unwrap_or_else(|| super::browser_gate::agents_key(&caller.id));
    let page = super::browser_gate::page_of(&key);
    let (title, said) = super::browser_gate::describe_agents(tool, input, &page);
    // Nothing read about the page: the call's own words, never its refs.
    let detail = super::browser_gate::card_detail(tool, input, &page)
        .unwrap_or_else(|| describe_request(tool, &super::browser_gate::shown_input(input)).1);
    let summary = with_exact_text(
        Some(said).filter(|s| !s.trim().is_empty()),
        exact_text_block(caller, tool, input),
    );
    match ask(app, caller, title, summary, detail, Some((tool, input))).await {
        Answer::Allowed => {
            super::browser_gate::note_allowed_send(caller, tool, input);
            Decision::Allow
        }
        Answer::Denied(note) => Decision::Deny(denied(note)),
        Answer::NotYet => Decision::Deny(NOT_YET.to_string()),
    }
}

/// A call to the agents' browser server the engine didn't ask about (its
/// tools pre-approved, or an engine with no approval channel): decided
/// here, the same way. `Err` is what the agent is told.
pub(crate) async fn decide_agents_browser(
    app: &AppHandle,
    agent_id: &str,
    tool: &str,
    input: &Value,
) -> Result<(), String> {
    let caller = store::get(agent_id).map_err(|e| e.to_string())?;
    if take_grant(&caller.id, tool, input) {
        return Ok(());
    }
    if under_plan(app, &caller, tool, input, runner::from_outside(&caller.id)) {
        return Ok(());
    }
    match agents_browser_card(app, &caller, tool, input).await {
        Decision::Allow => Ok(()),
        Decision::Deny(why) => Err(why),
    }
}

/// A project tab's or a Terminal session's call to Your Chrome that asks
/// (`user_chrome::sessions`): there's no agent chat for it, so the card goes
/// to the Chief of Staff's, titled with who's asking ("Terminal: …"), with
/// the phone and the notification an agent's card gets. `session`: the
/// caller as `sessions::agent_of` makes it. `Err` is what the session is
/// told.
pub(crate) async fn decide_for_session(
    app: &AppHandle,
    session: &store::Agent,
    tool: &str,
    input: &Value,
) -> Result<(), String> {
    let chief = store::list()
        .ok()
        .and_then(|l| l.into_iter().find(|a| a.is_main))
        .ok_or("This needs the user's OK, and there's no Chief of Staff to ask it in.")?;
    if take_grant(&session.id, tool, input) {
        return Ok(());
    }
    let page = super::browser_gate::page_of(&super::browser_gate::user_chrome_key(&session.id));
    let (title, said) = super::browser_gate::describe_agents(tool, input, &page);
    // Nothing read about the page: the call's own words, never its refs.
    let detail = super::browser_gate::card_detail(tool, input, &page)
        .unwrap_or_else(|| describe_request(tool, &super::browser_gate::shown_input(input)).1);
    let title = session_card_title(&session.name, &title);
    let summary = Some(said).filter(|s| !s.trim().is_empty());
    match ask(app, &chief, title, summary, detail, Some((tool, input))).await {
        Answer::Allowed => {
            super::browser_gate::note_allowed_send(session, tool, input);
            Ok(())
        }
        Answer::Denied(note) => Err(denied(note)),
        Answer::NotYet => Err(NOT_YET.to_string()),
    }
}

/// A session's card title: who's asking, then what. Pure.
pub fn session_card_title(who: &str, what: &str) -> String {
    format!("{who}: {what}")
}

/// A connection call the engine didn't ask about (`conn_relay`): the same
/// decision, made here. `Err` is what the agent is told.
pub(crate) async fn decide_relayed(
    app: &AppHandle,
    agent_id: &str,
    tool: &str,
    input: &Value,
) -> Result<(), String> {
    let caller = store::get(agent_id).map_err(|e| e.to_string())?;
    match decide_inner(app, &caller, tool, input, None).await {
        Decision::Allow => Ok(()),
        Decision::Deny(why) => Err(why),
    }
}

async fn decide_inner(
    app: &AppHandle,
    caller: &store::Agent,
    tool: &str,
    input: &Value,
    why: Option<&str>,
) -> Decision {
    if take_grant(&caller.id, tool, input) {
        return Decision::Allow;
    }
    // A file call through a link is judged where it really lands (`links`):
    // every rule below matches paths as text. A write a link carries into
    // `.git` / `.shipstudio` is refused; one through a dangling link always
    // gets a card.
    let judged;
    let note;
    let (input, why) = match link_landing(caller, tool, input) {
        super::links::Landing::Direct => (input, why),
        super::links::Landing::Protected(why) => return Decision::Deny(why),
        super::links::Landing::Dangling(n) => {
            return link_card(app, caller, tool, input, why, &n).await;
        }
        super::links::Landing::Redirected {
            input: real,
            note: n,
        } => {
            if take_grant(&caller.id, tool, &real) {
                return Decision::Allow;
            }
            judged = real;
            note = match why.map(str::trim).filter(|w| !w.is_empty()) {
                Some(w) => format!("{n}\n\n{w}"),
                None => n,
            };
            (&judged, Some(note.as_str()))
        }
    };
    // What the agent's settings allow (`policy`): a project or folder it
    // may not use, an app or the browser it was kept from, is refused
    // without a card; reading where it may read needs none.
    let eff = super::policy::effective(caller);
    match super::policy::verdict(&eff, caller, &super::policy::Places::current(), tool, input) {
        Some(super::policy::Verdict::Allow) => return Decision::Allow,
        Some(super::policy::Verdict::Deny(why)) => return Decision::Deny(why),
        None => {}
    }
    // A connection the user granted on a login card: reads go through
    // (except in a turn answering outside text), a read-only grant refuses
    // the rest (`connections::gate`).
    let outside = runner::from_outside(&caller.id);
    match super::connections::gate(&caller.id, tool, outside) {
        super::connections::Gate::Allow => return Decision::Allow,
        super::connections::Gate::Refuse(why) => return Decision::Deny(why),
        super::connections::Gate::Ask => {}
    }
    // The user's browser: reads on the sites it was given go through; any
    // other site, and every click, keystroke or form, asks (`browser::gate`).
    let browser_asks = match super::browser::gate(caller, tool, input, outside) {
        super::browser::Gate::Allow => {
            // "Full send" let through what "Go hard" would have asked for:
            // a line in "What it did", and the turn's summary (`full_send`).
            if let Some((verb, place)) =
                super::browser_gate::sent_at_full_send(caller, tool, input, outside)
            {
                super::work::on_step(
                    &caller.id,
                    super::work::StepKind::Approval,
                    &format!("{SENT_LINE} · {}", one_line(tool, input)),
                    store::now_ms(),
                );
                super::full_send::note(&caller.id, verb, &place);
            }
            return Decision::Allow;
        }
        super::browser::Gate::Refuse(why) => return Decision::Deny(why),
        super::browser::Gate::Ask => true,
        super::browser::Gate::NotBrowser => false,
    };
    // A plan the user allowed (`ask_plan`) covers what it lists.
    if under_plan(app, caller, tool, input, outside) {
        return Decision::Allow;
    }
    // The agents' browser has its own card words ("in the agents' browser").
    if super::browser_gate::is_own_browser(tool) {
        return agents_browser_card(app, caller, tool, input).await;
    }
    // "Nothing goes out under my name unless I OK the exact text"
    // (`outward`): a send waits for a card showing its words, at every
    // level; no standing rule and no level answers it.
    // "Unleashed" asks only before spending money (Julian, 18 Nov 2026:
    // "it's about it not sending cards all the damn time"). Never for a turn
    // answering outside text, which runs at a lower level (`for_turn`).
    let level = super::independence::for_turn(super::policy::chosen_level(caller), outside);
    let full_send = level == super::independence::Level::FullSend;
    // At Unleashed only the agent's own "exact words" switch holds a send
    // (`outward::required`).
    let exact = holds_for_exact_text(caller, tool, input);
    // Disk nearly full (`disk`): installs and clones ask, and no standing
    // rule answers them. At Unleashed they run with a line saying so.
    let disk_floor = super::disk::floor_asks(tool, input) && !full_send;
    if full_send && super::disk::floor_asks(tool, input) {
        super::work::on_step(
            &caller.id,
            super::work::StepKind::Approval,
            &super::disk::card_line(),
            store::now_ms(),
        );
    }
    // Never for a browser step the gate said asks: a tool-wide rule doesn't
    // override its send/pay/delete call (`permissions::is_scopable_tool`).
    if !browser_asks && !exact && !disk_floor && always_allowed(caller, tool, input) {
        // Nothing happens invisibly: each one leaves a quiet line in the chat.
        let line = format!("{} · always allowed", one_line(tool, input));
        let _ = runner::record_in_turn(
            app,
            runner::new_message(&caller.id, MessageKind::Note, line),
        );
        return Decision::Allow;
    }
    // Local work the user's independence level answers for them
    // (`autoallow`): a quiet line in the timeline, never invisible. Not a
    // browser step the browser gate said asks (a send, a payment, a script
    // that posts): "Go hard" still asks for those. In a turn that read
    // outside content, sending to the network or running a package new to
    // the project asks (`exposure`).
    // At "Full send" (never for outside text) only raw data moved off this
    // Mac asks after outside content; pushes and `gh` follow its floor.
    // The owner's own request at Go hard or above: the conversation's mark
    // stays, but asks only for data leaving and new packages.
    let direct = owner_direct(level, outside, &caller.id);
    let guarded = browser_asks
        || exact
        || disk_floor
        || exposure_asks(
            full_send,
            super::exposure::read_outside(&caller.id),
            super::autoallow::Ctx::for_agent(caller).as_ref(),
            tool,
            input,
            direct,
        );
    if let Some(level) = auto_allowed(caller, tool, input, outside).filter(|_| !guarded) {
        // What "Go hard" would have asked for says so, and goes in the
        // turn's one summary line (`full_send`).
        let sent = level == super::independence::Level::FullSend
            && super::autoallow::Ctx::for_agent(caller).is_some_and(|ctx| {
                super::autoallow::auto(super::independence::Level::GoHard, false, tool, input, &ctx)
                    .is_none()
            });
        let line = if sent {
            let ctx = super::autoallow::Ctx::for_agent(caller);
            let (what, place) = super::full_send::describe(tool, input, ctx.as_ref());
            super::full_send::note(&caller.id, &what, &place);
            format!("{SENT_LINE} · {}", one_line(tool, input))
        } else {
            auto_line(level, tool, input)
        };
        super::work::on_step(
            &caller.id,
            super::work::StepKind::Approval,
            &line,
            store::now_ms(),
        );
        return Decision::Allow;
    }
    // A deploy or publish about to go on a card without saying which folder
    // goes online: the agent names it first, so the one OK fits the line it
    // will run (`plan_grant::folder_unnamed`). No card, nothing run.
    if super::plan_grant::folder_unnamed(caller, tool, input) {
        return Decision::Deny(super::plan_grant::NAME_THE_FOLDER.to_string());
    }
    let (title, mut detail) = describe_request(tool, input);
    let why = why.map(str::trim).filter(|w| !w.is_empty());
    if let Some(why) = why {
        detail = format!("{detail}\n\n{why}");
    }
    // A browser card says what it would do in plain words ("Click “Send” on
    // mail.google.com"), where and as whom; the raw call stays behind Details.
    // Everything else leads with a plain what-and-why line.
    let (title, summary) = if tool.starts_with(super::browser_gate::SERVER) {
        let page = super::browser_gate::page_of(&caller.id);
        let (title, said) = super::browser_gate::describe(tool, input, &page);
        // Nothing read about the page: the call's own words, never its refs.
        let plain = super::browser_gate::card_detail(tool, input, &page)
            .unwrap_or_else(|| describe_request(tool, &super::browser_gate::shown_input(input)).1);
        detail = match why {
            Some(why) => format!("{plain}\n\n{why}"),
            None => plain,
        };
        let mut summary = said;
        if let Some((_, where_)) = super::browser::card(&caller.id, tool, input) {
            summary = [summary, where_]
                .into_iter()
                .filter(|s| !s.trim().is_empty())
                .collect::<Vec<_>>()
                .join("\n\n");
        }
        (title, Some(summary).filter(|s| !s.is_empty()))
    } else {
        (title, super::admin::summary_for(tool, input, why))
    };
    // Data to a new host: the card says where, and that Allow covers it
    // until the task finishes (`data_out`). Its title leads only when that
    // is the only reason the call asks.
    let data = super::data_out::card(&caller.id, tool, input);
    let alone = data.is_some()
        && !guarded
        && super::autoallow::Ctx::for_agent(caller)
            .is_some_and(|ctx| super::data_out::only_reason(level, outside, tool, input, &ctx));
    let (title, summary) = super::data_out::card_text(title, summary, data, alone);
    let summary = with_exact_text(summary, exact_text_block(caller, tool, input));
    // Why a card at all, when the disk is why.
    let summary = match (summary, disk_floor.then(super::disk::card_line)) {
        (Some(s), Some(d)) => Some(format!("{s}\n\n{d}")),
        (s, d) => s.or(d),
    };
    match ask(app, caller, title, summary, detail, Some((tool, input))).await {
        Answer::Allowed => {
            // A new package it installs asks once per project (`installs`).
            super::installs::remember_allowed(caller, tool, input);
            // A host it sends data to asks once per turn (`data_out`).
            super::data_out::remember_allowed(&caller.id, tool, input);
            // The next steps of a send just allowed don't ask again.
            super::browser_gate::note_allowed_send(caller, tool, input);
            Decision::Allow
        }
        Answer::Denied(note) => Decision::Deny(denied(note)),
        Answer::NotYet => Decision::Deny(NOT_YET.to_string()),
    }
}

/// Where a file call lands, from the turn's working folder (`links`).
fn link_landing(caller: &store::Agent, tool: &str, input: &Value) -> super::links::Landing {
    let Some(home) = dirs::home_dir() else {
        return super::links::Landing::Direct;
    };
    let cwd = super::autoallow::Ctx::for_agent(caller)
        .map(|c| c.cwd)
        .unwrap_or_else(|| home.clone());
    super::links::landing(tool, input, &cwd, &home)
}

/// A card for a write through a link that points nowhere: no level, plan or
/// rule answers it, since nobody can say where it lands.
async fn link_card(
    app: &AppHandle,
    caller: &store::Agent,
    tool: &str,
    input: &Value,
    why: Option<&str>,
    note: &str,
) -> Decision {
    let (title, mut detail) = describe_request(tool, input);
    let why = why.map(str::trim).filter(|w| !w.is_empty());
    if let Some(why) = why {
        detail = format!("{detail}\n\n{why}");
    }
    let summary = match super::admin::summary_for(tool, input, why) {
        Some(s) => format!("{note}\n\n{s}"),
        None => note.to_string(),
    };
    match ask(
        app,
        caller,
        title,
        Some(summary),
        detail,
        Some((tool, input)),
    )
    .await
    {
        Answer::Allowed => Decision::Allow,
        Answer::Denied(n) => Decision::Deny(denied(n)),
        Answer::NotYet => Decision::Deny(NOT_YET.to_string()),
    }
}

/// Whether a plan the user allowed (`plan_grant`) covers this call
/// ([`plan_covers`]). Each covered action leaves a line in "What it did" and
/// in the chat.
fn under_plan(
    app: &AppHandle,
    caller: &store::Agent,
    tool: &str,
    input: &Value,
    outside: bool,
) -> bool {
    let Some(lines) = plan_covers(caller, tool, input, outside) else {
        return false;
    };
    let now = store::now_ms();
    for line in lines {
        let line = format!("{} · {line}", super::plan_grant::LINE);
        super::work::on_step(&caller.id, super::work::StepKind::Approval, &line, now);
        let _ = runner::record_in_turn(
            app,
            runner::new_message(&caller.id, MessageKind::Note, line),
        );
    }
    true
}

/// What of the user's allowed plan covers this call, if any: everything
/// [`under_plan`] decides, but the recording. Never for a turn
/// answering outside text and never past the outward hold; once the
/// conversation has read outside text, only a step that is itself listed.
fn plan_covers(
    caller: &store::Agent,
    tool: &str,
    input: &Value,
    outside: bool,
) -> Option<Vec<String>> {
    let now = store::now_ms();
    // Never in a turn answering outside text, and never past the outward
    // hold: it stops Bold's ask list this run, plans included (`hold`).
    // A browser step is held to a control that names a listed action or is
    // a step of its send, and after outside text a command to exactly what
    // was listed (`plan_grant::cover`); the floor always asks (`plan_step`).
    if plan_blocked(caller, tool, input, outside) || !super::plan_grant::holds(&caller.id, now) {
        return None;
    }
    if super::browser_gate::nameless(&caller.id, tool, input) {
        return None;
    }
    let ctx = super::autoallow::Ctx::for_agent(caller)?;
    let browser = (tool.starts_with(super::browser_gate::SERVER)
        || super::browser_gate::is_own_browser(tool))
    .then(|| super::browser_gate::plan_step(caller, tool, input))
    .flatten();
    // Exact text: a command is judged part by part (`plan_grant`); anything
    // else when it sends as the user.
    let exact = super::outward::required(caller)
        && (tool == "Bash" || super::outward::sends_as_user(caller, tool, input));
    let turn = super::plan_grant::Turn {
        holder: &caller.id,
        ctx: &ctx,
        level: super::policy::chosen_level(caller),
        exposed: super::exposure::read_outside(&caller.id),
        browser: browser.clone(),
        now,
        exact,
        typed: super::browser_gate::typed_for(&caller.id, tool, input),
        here: super::browser_gate::typed_here(&caller.id, tool, input),
        words_held: super::outward::required(caller),
        control: if browser.is_some() {
            super::browser_gate::plan_control(caller, tool, input)
        } else {
            String::new()
        },
    };
    if let Some(lines) = super::plan_grant::cover(tool, input, &turn) {
        return Some(lines);
    }
    // Any step of a send whose exact words the plan lists, on its site: the
    // post's own button, Schedule, Confirm, Enter in its box.
    let (_, place) = turn.browser.as_ref()?;
    let step = super::plan_grant::TypedStep {
        place,
        control: &turn.control,
        typed: &turn.typed,
        here: turn.here,
        batch: tool.ends_with("browser_batch"),
        exposed: turn.exposed,
    };
    (!turn.typed.is_empty() && super::plan_grant::covers_typed(&caller.id, &step, now))
        .then(|| vec!["a step of a post you approved".to_string()])
}

/// When plans don't apply: a turn answering outside text, and the outward
/// hold (`hold`) for Bold's ask list.
fn plan_blocked(caller: &store::Agent, tool: &str, input: &Value, outside: bool) -> bool {
    outside || super::hold::holds(caller, tool, input)
}

/// The level that answers this call without a card, if the user's does.
fn auto_allowed(
    caller: &store::Agent,
    tool: &str,
    input: &Value,
    outside: bool,
) -> Option<super::independence::Level> {
    // Its own level when its settings give it one (`policy`).
    let chosen = super::policy::chosen_level(caller);
    let ctx = super::autoallow::Ctx::for_agent(caller)?;
    super::autoallow::auto(chosen, outside, tool, input, &ctx)
        .map(|_| receipt_level(chosen, outside))
}

/// The level a receipt names: "Go hard" answers at its own level even for a
/// turn answering outside text (`go_hard`); the others as the turn runs.
fn receipt_level(chosen: super::independence::Level, outside: bool) -> super::independence::Level {
    use super::independence::Level;
    // "Full send" answers outside text by "Go hard"'s rules (`autoallow`).
    if chosen == Level::FullSend && outside {
        Level::GoHard
    } else if chosen.goes_hard() {
        chosen
    } else {
        super::independence::for_turn(chosen, outside)
    }
}

/// The timeline's line for a send Unleashed ("Full send") let through.
pub(super) const SENT_LINE: &str = "Sent without asking — Unleashed";

/// "Allowed automatically — Bold · ls -la ~/Notes".
fn auto_line(level: super::independence::Level, tool: &str, input: &Value) -> String {
    format!(
        "Allowed automatically — {} · {}",
        level.short(),
        one_line(tool, input)
    )
}

/// When the user changes the level: first every card nothing waits on any
/// more closes (its turn ended: "Expired — the agent moved on", and an
/// overdue sign-in or secure input "Maybe later"; `expiry`), then each open
/// permission card the new level answers is allowed with a receipt line in
/// its chat and its waiting call goes through. Returns how many it allowed.
pub fn sweep_auto_allowed(app: &AppHandle) -> usize {
    super::expiry::sweep_all(app, super::expiry::Moment::Tick);
    let Ok(agents) = store::list() else {
        return 0;
    };
    let mut answered = 0;
    for agent in agents {
        // Each agent at its own level (`policy`): the team's unless it has one.
        let chosen = super::policy::chosen_level(&agent);
        if chosen == super::independence::Level::Often {
            continue;
        }
        let Ok(open) = store::pending_approvals(&agent.id) else {
            continue;
        };
        let Some(ctx) = super::autoallow::Ctx::for_agent(&agent) else {
            continue;
        };
        let browser_ok = |tool: &str, input: &Value, outside: bool| {
            super::browser::gate(&agent, tool, input, outside) == super::browser::Gate::Allow
        };
        let mut here = 0;
        for card in open {
            // Its turn ended between the expiry pass and here: the next
            // sweep closes it.
            if !is_waited_on(&card.request_id) {
                continue;
            }
            let Some(inside) = sweepable(chosen, &card, &ctx, &browser_ok) else {
                continue;
            };
            let (Some(tool), Some(input)) = (&card.tool, &card.input) else {
                continue;
            };
            // A send held for its exact text is the user's to answer.
            if holds_for_exact_text(&agent, tool, input) {
                continue;
            }
            let level = receipt_level(chosen, !inside);
            // The user answering it right now keeps their answer.
            let Some(_claim) = super::answer_gate::try_claim_from(
                &agent.id,
                &card.request_id,
                "Allowed",
                super::answer_gate::Source::Auto,
            ) else {
                continue;
            };
            let Ok(Some(updated)) =
                store::set_approval_status(&agent.id, &card.request_id, ApprovalStatus::Allowed)
            else {
                continue;
            };
            answer_approval(&card.request_id, true);
            let _ = tauri::Emitter::emit(app, runner::EVENT_MESSAGE, &updated);
            let _ = runner::record(
                app,
                runner::new_message(&agent.id, MessageKind::Note, auto_line(level, tool, input)),
            );
            here += 1;
        }
        if here > 0 {
            store::refresh_pending(&agent.id);
        }
        answered += here;
    }
    let _ = tauri::Emitter::emit(app, runner::EVENT_REGISTRY, ());
    super::notify::refresh_badge(app);
    answered
}

/// Whether an open card is one the sweep answers: `Some(inside)` (whether
/// its turn was known not to answer outside text) when the level allows it:
/// local work and reads (`autoallow`), or a browser step the browser gate
/// lets through (`browser_ok(tool, input, outside)`). Login, secret,
/// session-question and import cards are never answered.
fn sweepable(
    chosen: super::independence::Level,
    card: &Approval,
    ctx: &super::autoallow::Ctx,
    browser_ok: &dyn Fn(&str, &Value, bool) -> bool,
) -> Option<bool> {
    let (Some(tool), Some(input)) = (&card.tool, &card.input) else {
        return None;
    };
    if chosen == super::independence::Level::Often
        || card.status != ApprovalStatus::Pending
        || card.login.is_some()
        || card.secret.is_some()
        || card.prompt.is_some()
        || card.connector.is_some()
    {
        return None;
    }
    let inside = card.from_outside == Some(false);
    if tool.starts_with(super::browser_gate::SERVER) {
        return browser_ok(tool, input, !inside).then_some(inside);
    }
    super::autoallow::auto(chosen, !inside, tool, input, ctx).map(|_| inside)
}

/// What the agent is told when the user said no.
pub(super) fn denied(note: Option<String>) -> String {
    match note {
        None => "The user said no to this. Don't retry it; tell them what you were trying to do, or find another way.".to_string(),
        Some(note) => format!("The user said no to this, and told you: \"{note}\". Don't retry it; do what they said instead."),
    }
}

/// What the agent is told when the card is still waiting.
pub(super) const NOT_YET: &str = super::expiry::STILL_WAITING;

async fn approve(app: &AppHandle, caller: &store::Agent, turn: Option<u64>, args: &Value) -> Value {
    let tool = args
        .get("tool_name")
        .and_then(Value::as_str)
        .unwrap_or("a tool");
    let aliased = super::e2e_alias::tool(tool);
    let tool: &str = &aliased;
    let input = args.get("input").cloned().unwrap_or_else(|| json!({}));
    let request_id = args.get("tool_use_id").and_then(Value::as_str);
    // Fail closed before anything else: no card for a turn that isn't running.
    let admission = super::broker::admit(&caller.id, turn, request_id);
    if admission != super::broker::Admission::Live {
        tracing::warn!(agent = %caller.id, ?turn, ?request_id, ?admission, "[Agents] approval request refused without asking");
        return text(
            json!({ "behavior": "deny", "message": super::broker::refusal(admission) }).to_string(),
        );
    }
    // Claude Code's own question tool: a choices message, answered in this turn.
    if let (Some(turn), "AskUserQuestion") = (turn, tool) {
        return text(
            super::question::claude(app, caller, turn, &input)
                .await
                .to_string(),
        );
    }
    let answer = match decide(app, caller, tool, &input, None).await {
        Decision::Allow => json!({ "behavior": "allow", "updatedInput": input }),
        Decision::Deny(message) => {
            // The user said no: the call's step says so (an unanswered card
            // isn't a no, and its call comes back as an error instead).
            let unsaid = [
                NOT_YET,
                super::browser_step::CHANGED,
                super::browser_gate::UNREAD,
                super::browser_gate::NO_BOX,
                super::plan_grant::NAME_THE_FOLDER,
            ];
            if !unsaid.contains(&message.as_str()) {
                if let Some(call) = request_id {
                    super::work::on_declined(&caller.id, call);
                }
            }
            json!({ "behavior": "deny", "message": message })
        }
    };
    text(answer.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Step in was removed: an older session calling its tool is told to
    /// have the user sign in in their own browser, and it's never offered.
    #[test]
    fn the_retired_admin_tools_say_cards_go_to_the_user() {
        for name in ["team_requests", "answer_request", "bring_to_user"] {
            let line = retired(name).unwrap();
            assert!(line.contains("no agent answers another"), "{line}");
            assert!(!TOOLS.iter().any(|t| t.name == name));
            assert!(super::super::admin::find(name).is_none());
        }
    }

    #[test]
    fn the_retired_step_in_tool_says_what_to_do_instead() {
        let line = retired("ask_user_to_step_in").unwrap();
        assert!(line.contains("their own browser"), "{line}");
        assert!(!TOOLS.iter().any(|t| t.name == "ask_user_to_step_in"));
    }

    /// "Describe the agent you want" in chat: the Chief drafts, asks, then
    /// makes it with its routines in one call (`agents/draft.rs`).
    #[test]
    fn the_chief_drafts_a_described_agent_before_making_it() {
        let tool = TOOLS.iter().find(|t| t.name == "create_agent").unwrap();
        assert!(tool
            .description
            .contains("draft it first in one `show` card"));
        assert!(tool.description.contains("`ask_first`"));
        assert!(tool
            .description
            .contains("create it in one call with `routines`"));
        let schema = (tool.schema)();
        assert!(schema["properties"]["routines"]["items"]["properties"]["then"].is_object());
        let check_in = TOOLS
            .iter()
            .find(|t| t.name == "schedule_check_in")
            .unwrap();
        assert!((check_in.schema)()["properties"]["then"].is_object());
    }

    fn named(id: &str, name: &str) -> store::Agent {
        serde_json::from_value(json!({
            "id": id, "name": name, "role": "Invoices and the books",
            "shape": 0, "color": "red", "createdAt": 0
        }))
        .unwrap()
    }

    #[test]
    fn chief_actions_leave_linked_notes_in_both_chats() {
        let chief = named("chief", "Chief of Staff");
        let finance = named("fin", "Finance");
        let notes = create_notes(&chief, &finance, "on Claude Code — Codex isn't signed in");
        assert_eq!(notes.len(), 2);
        assert!(notes.iter().all(|n| n.kind == MessageKind::Note));
        assert_eq!(notes[0].agent_id, "chief");
        assert_eq!(notes[0].text, "Created Finance · Invoices and the books");
        assert_eq!(notes[0].peer.as_ref().unwrap().id, "fin");
        assert_eq!(notes[1].agent_id, "fin");
        assert_eq!(
            notes[1].text,
            "Created by Chief of Staff on Claude Code — Codex isn't signed in"
        );
        assert_eq!(notes[1].peer.as_ref().unwrap().id, "chief");

        let notes = update_notes(&chief, &finance, &finance, &["instructions"]);
        assert_eq!(
            notes
                .iter()
                .map(|n| (n.agent_id.as_str(), n.text.as_str()))
                .collect::<Vec<_>>(),
            vec![
                ("chief", "Updated Finance's instructions"),
                ("fin", "Instructions updated by Chief of Staff")
            ]
        );
        // Nothing changed: nothing said. The Chief updating itself: one line.
        assert!(update_notes(&chief, &finance, &finance, &[]).is_empty());
        assert_eq!(update_notes(&chief, &chief, &chief, &["role"]).len(), 1);
    }

    #[test]
    fn audit_lines_say_what_the_chief_did() {
        assert_eq!(
            created_line("Finance", "Invoices and the books", None),
            "Created Finance · Invoices and the books"
        );
        assert_eq!(
            created_line("Acme Site", "", Some("/u/ShipStudio/acme/")),
            "Created Acme Site · works in acme"
        );
        let by = "Chief of Staff";
        assert_eq!(
            updated_lines("Acme Site", "Acme Site", &["instructions"], by),
            (
                "Updated Acme Site's instructions".into(),
                "Instructions updated by Chief of Staff".into()
            )
        );
        assert_eq!(
            updated_lines("Acme", "Acme", &["role", "instructions", "project"], by).0,
            "Updated Acme's role, instructions and project"
        );
        assert_eq!(
            updated_lines("Finance", "Books", &[], by),
            (
                "Renamed Finance to Books".into(),
                "Renamed from Finance by Chief of Staff".into()
            )
        );
        assert_eq!(
            updated_lines("Finance", "Books", &["role"], by).0,
            "Renamed Finance to Books and updated its role"
        );
    }

    /// A card with no tool call behind it (a push, the app's own "OK?")
    /// answered after its wait ran out: Allow grants the same ask once, by
    /// what it asked for, never another, and never twice.
    #[test]
    fn a_late_allow_on_a_card_grants_the_same_ask_once() {
        let push = new_card(
            "p".into(),
            "Publish site".into(),
            "Branch main → origin\n9f3c2e1 Fix the header".into(),
            None,
        );
        let Some(LateGrantOf::Card(key)) = late_grant(&push) else {
            panic!("a push card is granted by its ask");
        };
        assert_eq!(key, super::super::expiry::key_for(&push));
        grant_card_once("agent-c", &key);
        assert!(!take_card_grant("agent-d", &key));
        // The project changed since: another ask, another card.
        assert!(!take_card_grant(
            "agent-c",
            &super::super::expiry::ask_key("Publish site", "Branch main → origin\n1a2b3c4 More")
        ));
        // Not a tool call's grant either.
        assert!(!take_grant("agent-c", "Bash", &json!({ "command": key })));
        assert!(take_card_grant("agent-c", &key));
        assert!(!take_card_grant("agent-c", &key));

        // A tool call's card grants that exact call.
        let input = json!({ "command": "npm test" });
        let bash = new_card(
            "b".into(),
            "Run a command".into(),
            "npm test".into(),
            Some(("Bash", &input)),
        );
        assert_eq!(
            late_grant(&bash),
            Some(LateGrantOf::Call("Bash".into(), input.clone()))
        );
        // Cards answered their own way grant nothing here.
        let mut secret = new_card("s".into(), "Secure input · KEY".into(), "p".into(), None);
        secret.secret = Some(
            serde_json::from_value(json!({
                "fields": [], "kind": "other", "name": "n", "purpose": "p", "reference": "r"
            }))
            .unwrap(),
        );
        assert_eq!(late_grant(&secret), None);
        // The wake names exactly what was allowed, and that nothing else is.
        let told = late_allow_prompt(&push);
        assert!(told.contains("Publish site") && told.contains("9f3c2e1 Fix the header"));
        assert!(told.contains("Nothing else is covered"));
        assert!(late_allow_line("Publish site").contains("stopped waiting"));
    }

    #[test]
    fn a_late_allow_grants_exactly_one_identical_call() {
        let input = json!({ "command": "git commit -m x" });
        grant_once("agent-a", "Bash", &input);
        // Another agent, another tool or another input doesn't match.
        assert!(!take_grant("agent-b", "Bash", &input));
        assert!(!take_grant("agent-a", "Write", &input));
        assert!(!take_grant(
            "agent-a",
            "Bash",
            &json!({ "command": "git push" })
        ));
        assert!(take_grant("agent-a", "Bash", &input));
        // Once.
        assert!(!take_grant("agent-a", "Bash", &input));
    }

    #[test]
    fn a_late_allow_matches_the_command_however_the_retry_labels_it() {
        let asked = json!({
            "command": "gh pr create --fill",
            "description": "Open the approved PR",
            "timeout": 60000
        });
        grant_once("agent-label", "Bash", &asked);
        // Another command, or the same one run differently, isn't covered.
        assert!(!take_grant(
            "agent-label",
            "Bash",
            &json!({ "command": "gh pr merge", "description": "Open the approved PR", "timeout": 60000 })
        ));
        assert!(!take_grant(
            "agent-label",
            "Bash",
            &json!({ "command": "gh pr create --fill", "description": "Open the approved PR", "run_in_background": true, "timeout": 60000 })
        ));
        // The same command with its label reworded goes through, once.
        let retried = json!({
            "command": "gh pr create --fill",
            "description": "Create the pull request",
            "timeout": 60000
        });
        assert!(take_grant("agent-label", "Bash", &retried));
        assert!(!take_grant("agent-label", "Bash", &retried));
        // Only Bash's label is set aside: another tool's fields all count.
        let other = json!({ "name": "x", "description": "a" });
        grant_once("agent-label", "mcp__app__thing", &other);
        assert!(!take_grant(
            "agent-label",
            "mcp__app__thing",
            &json!({ "name": "x", "description": "b" })
        ));
        assert!(take_grant("agent-label", "mcp__app__thing", &other));
    }

    #[test]
    fn a_late_grant_lapses_by_the_wall_clock() {
        let at = SystemTime::UNIX_EPOCH + Duration::from_secs(1_800_000_000);
        assert!(late_grant_live(at, at));
        assert!(late_grant_live(
            at,
            at + LATE_GRANT_TTL - Duration::from_secs(1)
        ));
        // A night asleep counts: the wall clock moves on while uptime doesn't.
        assert!(!late_grant_live(at, at + Duration::from_secs(8 * 60 * 60)));
        assert!(!late_grant_live(at, at + LATE_GRANT_TTL));
        // A clock set back before the grant ends it rather than extending it.
        assert!(!late_grant_live(at, at - Duration::from_secs(5)));
    }

    #[test]
    fn a_late_allow_nobody_used_lapses() {
        let input = json!({ "command": "ls lapsed" });
        let long_ago = SystemTime::now() - LATE_GRANT_TTL - Duration::from_secs(1);
        grant_once_at("agent-lapse", "Bash", &input, long_ago);
        assert!(!take_grant("agent-lapse", "Bash", &input));
        // And it's gone, not just skipped.
        assert!(!GRANTS
            .lock()
            .unwrap()
            .iter()
            .any(|(a, ..)| a == "agent-lapse"));
        // A fresh one still goes through.
        grant_once("agent-lapse", "Bash", &input);
        assert!(take_grant("agent-lapse", "Bash", &input));
    }

    #[test]
    fn a_new_rule_covers_other_open_cards_it_matches() {
        let card = |id: &str, cmd: &str| {
            new_card(
                id.into(),
                "Run a command".into(),
                cmd.into(),
                Some(("Bash", &json!({ "command": cmd }))),
            )
        };
        let open = vec![
            card("a", "npm test"),
            card("b", "npm test -- --watch"),
            card("c", "npm test && rm -rf build"),
            card("d", "git push"),
            new_card("e".into(), "Delete agent".into(), "Finance".into(), None),
        ];
        let scope = open[0].always.clone().unwrap();
        assert_eq!(covered_by(&scope, &open, "a"), vec!["b".to_string()]);
    }

    /// "Go hard" changes what agents are told, never the wall: a call that
    /// spends, sends, publishes, pushes or deletes still gets a card, and
    /// the only ways past one are the user's own grant or Always-allow rule.
    #[test]
    fn spend_and_send_cards_still_appear_at_go_hard() {
        use super::super::independence::{self, Level};
        let _serial = store::tests_lock();
        let root = tempfile::tempdir().unwrap();
        store::set_root_for_tests(Some(root.path().to_path_buf()));
        independence::set_level(Level::GoHard, 1).unwrap();
        assert_eq!(independence::level(), Level::GoHard);
        let agent = named("fin-gohard", "Finance");
        let calls = [
            (
                "mcp__gmail__send_email",
                json!({ "to": "sam@example.test", "body": "Hi" }),
            ),
            ("mcp__stripe__create_payment", json!({ "amount": 4900 })),
            (
                "mcp__slack__post_message",
                json!({ "channel": "#general", "text": "Done" }),
            ),
            ("Bash", json!({ "command": "git push origin main" })),
            ("Bash", json!({ "command": "rm -rf ~/Documents/old" })),
            ("Bash", json!({ "command": "gh pr review 248 --approve" })),
        ];
        for (tool, input) in &calls {
            assert!(!take_grant(&agent.id, tool, input), "{tool}");
            assert!(
                !always_allowed(&agent, tool, input),
                "{tool} goes to a card"
            );
            for outside in [false, true] {
                assert_eq!(
                    auto_allowed(&agent, tool, input, outside),
                    None,
                    "{tool} goes to a card at Go hard"
                );
            }
        }
        // Local work goes through at Go hard, with its receipt words.
        let ls = json!({ "command": "ls -la ~/FictionalFolder" });
        assert_eq!(
            auto_allowed(&agent, "Bash", &ls, false),
            Some(Level::GoHard)
        );
        // Outside text keeps Go hard for reading and local work (`go_hard`);
        // only network writes and fetched packages ask there.
        assert_eq!(auto_allowed(&agent, "Bash", &ls, true), Some(Level::GoHard));
        let mkdir = json!({ "command": "mkdir -p ~/FictionalProjects/new-site" });
        assert_eq!(
            auto_allowed(&agent, "Bash", &mkdir, false),
            Some(Level::GoHard)
        );
        assert_eq!(
            auto_allowed(&agent, "Bash", &mkdir, true),
            Some(Level::GoHard)
        );
        let fetched = json!({ "command": "npx some-fictional-package" });
        assert_eq!(auto_allowed(&agent, "Bash", &fetched, true), None);
        assert!(auto_line(Level::GoHard, "Bash", &mkdir)
            .starts_with("Allowed automatically — Bold · mkdir -p"));
        independence::set_level(Level::Often, 2).unwrap();
        assert_eq!(auto_allowed(&agent, "Bash", &ls, false), None);
        store::set_root_for_tests(None);
    }

    /// The Car agent asked the owner about a truck the team already knew
    /// about. `search_my_chat` with `agent: "team"` reads every agent's chat
    /// and memory in one call, for the Chief (and at Go hard);
    /// anyone else is told to ask the Chief.
    #[test]
    fn the_chief_searches_every_chat_and_memory_at_once() {
        let _serial = store::tests_lock();
        let root = tempfile::tempdir().unwrap();
        store::set_root_for_tests(Some(root.path().to_path_buf()));
        let new = |name: &str, instructions: &str, is_main: bool| {
            store::create(store::NewAgent {
                name: name.into(),
                role: String::new(),
                instructions: instructions.into(),
                shape: None,
                color: None,
                is_main,
            })
            .unwrap()
        };
        let chief = new("Chief of Staff", "", true);
        let car = new("Car", "Looks after the user's vehicles.", false);
        let home = store::agent_home(&car.id).unwrap();
        let md = std::fs::read_to_string(home.join("CLAUDE.md")).unwrap();
        std::fs::write(
            home.join("CLAUDE.md"),
            format!("{md}\n- The fictional F150 is booked in for brakes on Friday.\n"),
        )
        .unwrap();
        let m: store::AgentMessage = serde_json::from_value(json!({
            "id": store::new_id(), "agentId": car.id, "ts": store::now_ms(),
            "kind": "user", "text": "The F150 tow hitch arrived today.",
        }))
        .unwrap();
        store::append_message(&m).unwrap();
        let said = |v: Value| v["content"][0]["text"].as_str().unwrap_or("").to_string();
        let found = search_my_chat(&chief, &json!({ "query": "f150", "agent": "team" }));
        assert!(found.get("isError").is_none(), "{found}");
        let found = said(found);
        assert!(
            found.contains("- Car: - The fictional F150 is booked in for brakes"),
            "{found}"
        );
        assert!(
            found.contains("Car's chat, the user said") && found.contains("tow hitch"),
            "{found}"
        );
        let none = said(search_my_chat(
            &chief,
            &json!({ "query": "zeppelin", "agent": "team" }),
        ));
        assert!(none.contains("before asking them"), "{none}");
        // Not the Chief, not at Go hard: ask the Chief.
        let refused = search_my_chat(&car, &json!({ "query": "f150", "agent": "team" }));
        assert_eq!(refused["isError"], true);
        assert!(said(refused).contains("Ask the Chief of Staff to search the team"));
        store::set_root_for_tests(None);
    }

    // Unix only: the classifier reads Unix paths; on Windows they don't resolve and ask (the safe side).
    #[cfg(unix)]
    #[test]
    fn the_sweep_answers_only_what_the_level_would_and_never_logins() {
        use super::super::autoallow::Ctx;
        use super::super::independence::Level;
        let own = "/Users/fictional/Library/Application Support/App/agents/a1";
        let ctx = Ctx {
            home: "/Users/fictional".into(),
            own_home: own.into(),
            cwd: own.into(),
            scratch: vec![own.into()],
            app_data: vec!["/Users/fictional/Library/Application Support/App".into()],
            ..Default::default()
        };
        let card = |cmd: &str, outside: Option<bool>| {
            let mut c = new_card(
                "r".into(),
                "Run a command".into(),
                cmd.into(),
                Some(("Bash", &json!({ "command": cmd }))),
            );
            c.from_outside = outside;
            c
        };
        let read = card("ls -la ~/Desk", Some(false));
        let write = card("mkdir ~/Desk/new", Some(false));
        assert_eq!(
            sweepable(Level::GoHard, &read, &ctx, &no_browser),
            Some(true)
        );
        assert_eq!(
            sweepable(Level::GoHard, &write, &ctx, &no_browser),
            Some(true)
        );
        // A card from before the marker, or from outside text: Go hard still
        // answers local work; a network write from there waits.
        assert_eq!(
            sweepable(
                Level::GoHard,
                &card("mkdir ~/Desk/new", None),
                &ctx,
                &no_browser
            ),
            Some(false)
        );
        assert_eq!(
            sweepable(
                Level::GoHard,
                &card("curl -X POST localhost:3000/api -d x", Some(true)),
                &ctx,
                &no_browser
            ),
            None
        );
        assert_eq!(
            sweepable(
                Level::Judgement,
                &card("mkdir ~/Desk/new", None),
                &ctx,
                &no_browser
            ),
            None
        );
        assert_eq!(
            sweepable(Level::GoHard, &card("ls ~/Desk", None), &ctx, &no_browser),
            Some(false)
        );
        let send = card(
            "curl -X POST -d @notes.txt https://example.test",
            Some(false),
        );
        assert_eq!(sweepable(Level::GoHard, &send, &ctx, &no_browser), None);
        assert_eq!(sweepable(Level::Judgement, &write, &ctx, &no_browser), None);
        assert_eq!(
            sweepable(Level::Judgement, &read, &ctx, &no_browser),
            Some(true)
        );
        assert_eq!(sweepable(Level::Often, &read, &ctx, &no_browser), None);
        // Not a tool call, already answered, or a login: left alone.
        let confirm = new_card("c".into(), "Delete Finance".into(), "d".into(), None);
        assert_eq!(sweepable(Level::GoHard, &confirm, &ctx, &no_browser), None);
        let mut done = read.clone();
        done.status = ApprovalStatus::Denied;
        assert_eq!(sweepable(Level::GoHard, &done, &ctx, &no_browser), None);
        let mut login = read.clone();
        login.login = Some(
            serde_json::from_value(json!({
                "service": "fictional-mail", "title": "Fictional Mail", "why": "x",
                "abilities": [], "options": []
            }))
            .unwrap(),
        );
        assert_eq!(sweepable(Level::GoHard, &login, &ctx, &no_browser), None);

        // The shapes left open in a real team (names fictional): a web
        // search, a Grok-era listing, a PR check loop, and browser looks.
        let tool_card = |tool: &str, input: Value| {
            let mut c = new_card("w".into(), "t".into(), "d".into(), Some((tool, &input)));
            c.from_outside = None;
            c
        };
        let search = tool_card(
            "WebSearch",
            json!({ "mode": "standard", "query": "fictional rates 2026" }),
        );
        assert_eq!(
            sweepable(Level::Judgement, &search, &ctx, &no_browser),
            Some(false)
        );
        assert_eq!(
            sweepable(Level::GoHard, &search, &ctx, &no_browser),
            Some(false)
        );
        let prs = card(
            "for n in 266 248; do gh pr view $n --repo FictionalOrg/site --json reviews,comments; done",
            Some(false),
        );
        assert_eq!(
            sweepable(Level::GoHard, &prs, &ctx, &no_browser),
            Some(true)
        );
        let approve = card("gh pr review 248 --approve", Some(false));
        assert_eq!(sweepable(Level::GoHard, &approve, &ctx, &no_browser), None);
        let look = tool_card(
            "mcp__claude-in-chrome__computer",
            json!({ "action": "screenshot", "tabId": 1 }),
        );
        let looks = |_: &str, i: &Value, _: bool| i["action"] == "screenshot";
        assert_eq!(sweepable(Level::GoHard, &look, &ctx, &looks), Some(false));
        assert_eq!(sweepable(Level::GoHard, &look, &ctx, &no_browser), None);
        assert_eq!(sweepable(Level::Often, &look, &ctx, &looks), None);
    }

    fn no_browser(_: &str, _: &Value, _: bool) -> bool {
        false
    }

    #[test]
    fn risk_is_high_for_the_floor_and_low_for_local_work() {
        use store::Risk::{High, Low};
        let home = "/Users/fictional";
        let app = format!("{home}/Library/Application Support/FictionalApp");
        let own = format!("{app}/agents/a1");
        let ctx = super::super::autoallow::Ctx {
            home: home.into(),
            own_home: own.clone().into(),
            cwd: format!("{home}/ShipStudio/site").into(),
            scratch: vec![own.into(), format!("{home}/ShipStudio/site").into()],
            app_data: vec![app.into()],
            ..Default::default()
        };
        let risk = |tool: &str, input: Value| risk_for(Some(&ctx), Some((tool, &input)), false);
        let bash = |c: &str| risk("Bash", json!({ "command": c }));
        // Deleting for good outside the work folders, pushing, sudo, sending.
        assert_eq!(bash("rm -r ~/Exports/2024"), Some(High));
        assert_eq!(bash("git push --force origin main"), Some(High));
        assert_eq!(bash("git push origin feature"), Some(High));
        assert_eq!(bash("sudo pmset disablesleep 1"), Some(High));
        assert_eq!(bash("npm publish"), Some(High));
        assert_eq!(bash("vercel --prod"), Some(High));
        // Credentials and system persistence.
        assert_eq!(
            risk("Write", json!({ "file_path": "~/.ssh/config" })),
            Some(High)
        );
        assert_eq!(
            risk("Write", json!({ "file_path": "~/.zshrc" })),
            Some(High)
        );
        assert_eq!(
            risk(
                "Write",
                json!({ "file_path": "~/Library/LaunchAgents/x.plist" })
            ),
            Some(High)
        );
        // Sending as the user, money, and the user's own browser.
        assert_eq!(
            risk("mcp__gmail__send_email", json!({ "to": "x" })),
            Some(High)
        );
        assert_eq!(risk("mcp__stripe__create_payout", json!({})), Some(High));
        assert_eq!(
            risk(
                "mcp__claude-in-chrome__computer",
                json!({ "action": "left_click" })
            ),
            Some(High)
        );
        // A harmless edit, a test run, a read.
        assert_eq!(
            risk("Edit", json!({ "file_path": "src/index.ts" })),
            Some(Low)
        );
        assert_eq!(bash("npm test"), Some(Low));
        assert_eq!(bash("rm -r node_modules"), Some(Low));
        // A plan or a push card acts as the user; no call and no word: unclassified.
        assert_eq!(risk_for(Some(&ctx), None, true), Some(High));
        assert_eq!(risk_for(None, None, false), None);
        // A call with no context is never low.
        let input = json!({ "command": "npm test" });
        assert_eq!(risk_for(None, Some(("Bash", &input)), false), Some(High));
    }

    #[test]
    fn risk_travels_to_the_phone_as_a_word() {
        let mut card = new_card("r".into(), "t".into(), "d".into(), None);
        assert!(serde_json::to_value(&card).unwrap().get("risk").is_none());
        card.risk = Some(store::Risk::High);
        assert_eq!(serde_json::to_value(&card).unwrap()["risk"], "high");
        card.risk = Some(store::Risk::Low);
        assert_eq!(serde_json::to_value(&card).unwrap()["risk"], "low");
    }

    #[test]
    fn only_tool_calls_can_be_always_allowed() {
        let input = json!({ "command": "npm test" });
        let card = new_card("r".into(), "t".into(), "d".into(), Some(("Bash", &input)));
        assert_eq!(card.always.map(|s| s.value).as_deref(), Some("npm test"));
        // Ship Studio's own confirmation (delete an agent) has no call.
        let confirm = new_card("r".into(), "Delete Finance".into(), "d".into(), None);
        assert!(confirm.always.is_none());
        assert!(always_allow("agent-a", &confirm).is_err());
    }

    #[test]
    fn auto_allowed_lines_name_the_call() {
        assert_eq!(
            one_line("Bash", &json!({ "command": "npm test\nmore" })),
            "npm test"
        );
        assert_eq!(
            one_line("mcp__gmail__send_email", &json!({ "to": "x" })),
            "Send an email · Gmail"
        );
    }

    #[test]
    fn commands_are_titled_by_what_they_are_for() {
        // The agent's own description, in sentence case.
        let input = json!({ "command": "grep '^SANITY_API_TOKEN=' .env", "description": "check the token." });
        let (title, detail) = describe_request("Bash", &input);
        assert_eq!(title, "Check the token");
        assert_eq!(detail, "grep '^SANITY_API_TOKEN=' .env");
        assert_eq!(
            crate::agents::admin::summary_for("Bash", &input, None).as_deref(),
            Some("Reads a saved login.")
        );
        // No description: why it asks, never a regex fragment.
        let (title, _) = describe_request("Bash", &json!({ "command": "git push origin main" }));
        assert_eq!(title, "Publishes to main, which others can see");
        assert_eq!(
            crate::agents::admin::summary_for(
                "Bash",
                &json!({ "command": "git push origin main" }),
                None
            ),
            None
        );
    }

    #[test]
    fn an_app_calls_detail_reads_as_plain_lines_with_every_value_as_sent() {
        let (_, detail) = describe_request(
            "mcp__claude_ai_Gmail__send_email",
            &json!({
                "to": ["dana@acme.com", "ops@acme.com"],
                "subject": "Thursday",
                "body": "Hi Dana,\n40 bags works.",
                "cc": "",
                "isDraft": false,
                "maxResults": 5,
                "labels": [],
                "thread": { "id": "t1" },
                "replyTo": null
            }),
        );
        assert_eq!(
            detail,
            "To: dana@acme.com, ops@acme.com\nSubject: Thursday\nIs draft: no\nMax results: 5\nThread: {\"id\":\"t1\"}\nBody:\nHi Dana,\n40 bags works."
        );
        assert!(!detail.contains('{') || detail.contains("Thread: {"));
        // Not a set of named fields: as it was.
        assert_eq!(plain_fields(&json!("x")), None);
        assert_eq!(plain_fields(&json!({})), None);
    }

    #[test]
    fn mcp_tools_get_a_readable_name() {
        let title = |tool: &str| describe_request(tool, &json!({ "to": "x" })).0;
        assert_eq!(title("mcp__gmail__send_email"), "Send an email · Gmail");
        assert_eq!(
            title("mcp__claude_ai_Gmail__create_draft"),
            "Create a draft · Gmail"
        );
        assert_eq!(
            title("mcp__github__list_pull_requests"),
            "List pull requests · GitHub"
        );
        assert_eq!(
            title("mcp__google-drive__getFileContent"),
            "Get file content · Google Drive"
        );
        assert_eq!(title("mcp__linear__search"), "Search · Linear");
        assert_eq!(title("SomethingElse"), "Use SomethingElse");
        // Real cards read "Javascript a tool · Chrome" and "Tabs a context
        // mcp · Chrome".
        assert_eq!(
            title("mcp__claude-in-chrome__javascript_tool"),
            "Run a script on the page · Chrome"
        );
        assert_eq!(
            title("mcp__claude-in-chrome__tabs_context_mcp"),
            "See its browser tabs · Chrome"
        );
        assert_eq!(
            title("mcp__claude-in-chrome__navigate"),
            "Open a page · Chrome"
        );
        // A noun-first name elsewhere is "Use …", never a made-up verb.
        assert_eq!(
            title("mcp__acme__ticket_history"),
            "Use ticket history · Acme"
        );
        assert_eq!(title("mcp__acme__render_tool"), "Render · Acme");
    }

    #[test]
    fn management_tools_are_hidden_from_regular_agents() {
        let agent = store::Agent {
            id: "a".into(),
            name: "Finance".into(),
            role: String::new(),
            shape: 0,
            color: "red".into(),
            colorway: None,
            icon: None,
            bound_key: None,
            is_main: false,
            pinned: false,
            hidden: false,
            folder: None,
            session_id: None,
            created_at: 0,
            last_activity_at: 0,
            preview: None,
            unread: 0,
            pending_approvals: 0,
            engine: Default::default(),
            model: None,
            effort: None,
            new_engine: false,
            away: None,
            context: None,
            routine_model: None,
            routine_cap: None,
            learn_skills: Default::default(),
            account: None,
            template: None,
            reach: Default::default(),
            conversations: Default::default(),
            muted: false,
            paused: false,
            check_ins: Vec::new(),
            usage: Default::default(),
            permissions: Vec::new(),
            failure: None,
            project: None,
            copy: None,
            work_directly: false,
            capabilities: None,
            secrets: Vec::new(),
            extra: Default::default(),
        };
        let names: Vec<String> = tools_list(&agent)["tools"]
            .as_array()
            .unwrap()
            .iter()
            .map(|t| t["name"].as_str().unwrap().to_string())
            .collect();
        assert!(names.contains(&"message_agent".to_string()));
        assert!(names.contains(&"share_file".to_string()));
        assert!(names.contains(&"share_result".to_string()));
        assert!(!names.contains(&"create_agent".to_string()));
        assert!(!names.contains(&"delete_agent".to_string()));
    }

    #[test]
    fn create_agent_without_a_template_needs_a_role_and_instructions() {
        let err = |args: Value| create_args(&args).err().unwrap();
        let both = err(json!({ "name": "Finance" }));
        assert!(
            both.contains("`role` and `instructions` are required"),
            "{both}"
        );
        let one = err(json!({ "name": "Finance", "role": "Invoices", "instructions": "  " }));
        assert!(one.contains("`instructions` is required"), "{one}");
        assert!(err(json!({ "name": "X", "template": "nope" })).contains("no ready-made agent"));
        let made = create_args(
            &json!({ "name": "F", "role": "Invoices", "instructions": "Pay on time." }),
        )
        .unwrap();
        assert_eq!(
            (made.role.as_str(), made.instructions.as_str()),
            ("Invoices", "Pay on time.")
        );
        assert!(made.template.is_none() && made.color.is_none());
        // A template alone is enough.
        let research = super::super::templates::find("research").unwrap();
        let made = create_args(&json!({ "name": "R", "template": "research" })).unwrap();
        assert_eq!(made.role, research.role);
        assert_eq!(made.instructions, research.instructions());
        assert_eq!(made.color.as_deref(), Some(research.color.as_str()));
    }

    #[test]
    fn the_outside_card_for_a_template_shows_its_role_and_what_is_added() {
        let research = super::super::templates::find("research").unwrap();
        let (title, detail) = outside_card(
            "create_agent",
            &json!({ "name": "Research", "template": "research", "instructions": "Works in climate policy." }),
            OUTSIDE_WHY,
        );
        assert_eq!(title, "Create Research");
        assert!(
            detail.starts_with(&format!(
                "From the ready-made {}\n{}\nAdded to its briefing: Works in climate policy.\n\n",
                research.title, research.role
            )),
            "{detail}"
        );
        // A role given wins over the template's.
        let (_, detail) = outside_card(
            "create_agent",
            &json!({ "name": "R", "template": "research", "role": "Climate papers" }),
            OUTSIDE_WHY,
        );
        assert!(detail.contains("\nClimate papers\n") && !detail.contains(&research.role));
        // Without a template, the briefing is what's shown.
        let (_, detail) = outside_card(
            "create_agent",
            &json!({ "name": "F", "role": "Invoices", "instructions": "Pay on time." }),
            OUTSIDE_WHY,
        );
        assert!(
            detail.starts_with("Invoices\nInstructions: Pay on time.\n\n"),
            "{detail}"
        );
    }

    #[test]
    fn the_chief_can_create_from_a_ready_made_agent() {
        let tool = TOOLS.iter().find(|t| t.name == "create_agent").unwrap();
        let schema = (tool.schema)();
        // A name is all it must give: a template brings the role and briefing.
        assert_eq!(schema["required"], json!(["name"]));
        let offered: Vec<&str> = schema["properties"]["template"]["enum"]
            .as_array()
            .unwrap()
            .iter()
            .map(|v| v.as_str().unwrap())
            .collect();
        assert_eq!(offered, super::super::templates::ids());
    }
}

#[cfg(test)]
#[path = "hold_tests.rs"]
mod hold_tests;

#[cfg(test)]
#[path = "plan_typed_tests.rs"]
mod plan_typed_tests;

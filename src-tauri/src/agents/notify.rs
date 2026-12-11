//! Telling the user when an agent wants them: macOS notifications and the
//! Dock badge.
//!
//! The backend decides, because it is the one that knows when a message is
//! recorded and when a turn ends. The frontend only reports which agent each
//! window is showing (`agents_focus`); whether that window has focus is asked
//! of the window itself at the moment it matters, so a webview throttled in
//! the background can't leave a stale answer behind.
//!
//! - A message is **on screen** when a focused window shows that agent. Only
//!   messages that aren't count as unread, and only those notify.
//! - Replies and errors during a turn are held and posted once when it ends,
//!   with the latest text: one notification per agent per turn.
//! - An approval posts immediately (the agent is blocked on it), with a sound.
//! - A burst across agents is capped ([`Limiter`]): past a few posts in a
//!   short window the rest stay silent; the badge still counts them. An
//!   approval is never held back by it.
//! - Clicking a notification focuses a window and emits [`EVENT_OPEN`]; the
//!   frontend switches to Agents mode and opens that agent.
//! - The Dock badge is how many agents need you: the one count every surface
//!   shows, desk and phone ([`needs_you`]).
//!
//! Full design: docs/agents.md, "Notifications".

use std::collections::HashMap;
use std::sync::{LazyLock, Mutex};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter, Manager};
use tauri_plugin_notification::NotificationExt;

use super::store::{self, Agent, AgentMessage, MessageKind};
use crate::companion::push::PushKind;
use crate::companion::wire::AlertKind;

/// Payload: the agent id. The frontend opens that agent's chat.
pub const EVENT_OPEN: &str = "agents://open";

/// macOS system sound for approvals only; replies stay silent.
const APPROVAL_SOUND: &str = "Tink";

#[derive(Debug, Clone, PartialEq)]
pub struct Alert {
    pub agent_id: String,
    pub title: String,
    pub body: String,
    pub sound: bool,
    /// The message it is about, so a phone opens the chat there and replaces
    /// (never stacks) a second alert for it. None for a line no message holds.
    pub message_id: Option<String>,
    /// What a phone files it under (`Alert['kind']` in model.ts).
    pub kind: AlertKind,
}

/// What kind of alert a phone gets for a message of this kind.
pub fn alert_kind(kind: MessageKind) -> AlertKind {
    match kind {
        MessageKind::Approval => AlertKind::Approval,
        MessageKind::Error => AlertKind::Error,
        MessageKind::CheckIn => AlertKind::CheckIn,
        _ => AlertKind::Reply,
    }
}

/// Which agent each window (by label) has open in Agents mode.
static SHOWING: LazyLock<Mutex<HashMap<String, String>>> =
    LazyLock::new(|| Mutex::new(HashMap::new()));
static PENDING: LazyLock<Mutex<Coalescer>> = LazyLock::new(|| Mutex::new(Coalescer::default()));
static LIMITER: LazyLock<Mutex<Limiter>> = LazyLock::new(|| Mutex::new(Limiter::default()));

/// At most this many notifications per [`BURST_WINDOW`], across all agents.
const BURST_MAX: usize = 3;
const BURST_WINDOW: Duration = Duration::from_secs(20);

/// Caps bursts: five agents finishing at once is one glance, not five banners.
#[derive(Default)]
pub struct Limiter {
    sent: Vec<Instant>,
}

impl Limiter {
    pub fn allow(&mut self, now: Instant) -> bool {
        self.sent
            .retain(|t| now.saturating_duration_since(*t) < BURST_WINDOW);
        if self.sent.len() >= BURST_MAX {
            return false;
        }
        self.sent.push(now);
        true
    }
}

/// What a message would say as a notification, if it should be one at all.
pub fn alert_for(agent: &Agent, message: &AgentMessage) -> Option<Alert> {
    if !message.kind.wants_user() || agent.muted {
        return None;
    }
    Some(Alert {
        agent_id: agent.id.clone(),
        title: agent.name.clone(),
        body: super::runner::preview_for(message)?,
        sound: message.kind == MessageKind::Approval,
        message_id: Some(message.id.clone()),
        kind: alert_kind(message.kind),
    })
}

/// One notification per agent per turn, carrying the latest text.
#[derive(Default)]
pub struct Coalescer {
    held: HashMap<String, Alert>,
}

impl Coalescer {
    /// Returns the alert to post now, if any. Replies and errors inside a turn
    /// are held for [`Self::turn_ended`]; an approval (the agent is blocked on
    /// it) or anything outside a turn goes out at once and replaces what was held.
    pub fn record(&mut self, alert: Alert, kind: MessageKind, in_turn: bool) -> Option<Alert> {
        if kind == MessageKind::Approval || !in_turn {
            self.held.remove(&alert.agent_id);
            return Some(alert);
        }
        self.held.insert(alert.agent_id.clone(), alert);
        None
    }

    pub fn turn_ended(&mut self, agent_id: &str) -> Option<Alert> {
        self.held.remove(agent_id)
    }

    /// Replace what the turn will say when it ends, or say nothing.
    pub fn set(&mut self, agent_id: &str, alert: Option<Alert>) {
        match alert {
            Some(alert) => self.held.insert(agent_id.to_string(), alert),
            None => self.held.remove(agent_id),
        };
    }

    /// The user looked: nothing held for this agent is news any more.
    pub fn seen(&mut self, agent_id: &str) {
        self.held.remove(agent_id);
    }
}

fn pending() -> std::sync::MutexGuard<'static, Coalescer> {
    PENDING.lock().unwrap_or_else(|e| e.into_inner())
}

/// A window reports the agent it shows (`None`: not in Agents mode).
pub fn set_showing(window: &str, agent_id: Option<String>) {
    if let Some(id) = &agent_id {
        pending().seen(id);
        super::quiet::seen(id);
    }
    let mut showing = SHOWING.lock().unwrap_or_else(|e| e.into_inner());
    match agent_id {
        Some(id) => showing.insert(window.to_string(), id),
        None => showing.remove(window),
    };
}

pub fn forget_window(window: &str) {
    SHOWING
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .remove(window);
}

fn showing_in(window: &str) -> Option<String> {
    SHOWING
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .get(window)
        .cloned()
}

/// The chat the user is in: the agent a focused window shows, else the one
/// any window shows (the app may be in the background while they read it).
/// A phone's chat doesn't count: this is the desk's chat.
pub fn chat_in_view(app: &AppHandle) -> Option<String> {
    let showing: Vec<(String, String)> = SHOWING
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .iter()
        .filter(|(w, _)| !w.starts_with("companion:"))
        .map(|(w, a)| (w.clone(), a.clone()))
        .collect();
    let focused = showing.iter().find(|(label, _)| {
        app.get_webview_window(label)
            .and_then(|w| w.is_focused().ok())
            .unwrap_or(false)
    });
    focused.or(showing.first()).map(|(_, id)| id.clone())
}

/// The user is at the desk: one of this app's windows has focus. Then the
/// desk's own banner is the notification, and the phones stay quiet; with
/// the app in the background the Mac can't tell, so both hear it.
pub fn at_desk(app: &AppHandle) -> bool {
    app.webview_windows()
        .values()
        .any(|w| w.is_focused().unwrap_or(false))
}

/// Whether a focused window (or a phone in the foreground) shows this agent right now.
pub fn on_screen(app: &AppHandle, agent_id: &str) -> bool {
    let windows: Vec<String> = SHOWING
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .iter()
        .filter(|(_, id)| id.as_str() == agent_id)
        .map(|(label, _)| label.clone())
        .collect();
    windows.iter().any(|label| {
        // A phone counts while that socket is open with the app in front.
        if label.starts_with("companion:") {
            return crate::companion::is_showing(label);
        }
        app.get_webview_window(label)
            .and_then(|w| w.is_focused().ok())
            .unwrap_or(false)
    })
}

/// Called by `runner::record` for a message that counted as unread.
pub fn message_recorded(app: &AppHandle, agent: &Agent, message: &AgentMessage, in_turn: bool) {
    let Some(alert) = alert_for(agent, message) else {
        return;
    };
    let now = pending().record(alert, message.kind, in_turn);
    if let Some(alert) = now {
        // Out at once: an approval, or something outside a turn.
        let kind = if message.kind == MessageKind::Approval {
            PushKind::NeedsYou
        } else {
            PushKind::Message
        };
        post(app, &alert, kind);
    }
}

/// What a turn's notification says, decided by someone who knows more than
/// its last line: a scheduled run that failed and will be tried again
/// (`agents::runs`). `None` posts nothing for the turn. Still subject to
/// mute and to the user looking at that chat.
pub fn replace_held(agent_id: &str, body: Option<String>) {
    let alert = body.map(|body| Alert {
        agent_id: agent_id.to_string(),
        title: store::get(agent_id).map(|a| a.name).unwrap_or_default(),
        body,
        sound: false,
        message_id: None,
        kind: AlertKind::Error,
    });
    pending().set(agent_id, alert);
}

/// Called when a turn finishes: post what it held, unless the user is now
/// looking or has muted the agent since.
pub fn turn_ended(app: &AppHandle, agent_id: &str) {
    let Some(alert) = pending().turn_ended(agent_id) else {
        return;
    };
    let muted = store::get(agent_id).map(|a| a.muted).unwrap_or(true);
    if muted || on_screen(app, agent_id) {
        return;
    }
    post(app, &alert, PushKind::Finished);
}

/// Something about this Mac the user must hear even with no chat open (the
/// disk nearly full, `disk`): one notification, in `agent_id`'s name.
pub fn alert_user(app: &AppHandle, agent_id: &str, body: &str) {
    let alert = Alert {
        agent_id: agent_id.to_string(),
        title: store::get(agent_id).map(|a| a.name).unwrap_or_default(),
        body: body.to_string(),
        sound: false,
        message_id: None,
        kind: AlertKind::Error,
    };
    post(app, &alert, PushKind::Message);
}

fn post(app: &AppHandle, alert: &Alert, kind: PushKind) {
    // Quiet hours: anything but an approval waits for them to end (`quiet`).
    if kind != PushKind::NeedsYou && super::quiet::holding_now() {
        super::quiet::hold(super::quiet::Held {
            agent_id: alert.agent_id.clone(),
            title: alert.title.clone(),
            body: alert.body.clone(),
        });
        return;
    }
    // Away (`presence`): desk banners wait, counted in the welcome back; the
    // phones below still hear it, since that's how the user hears away.
    let away_holds = kind != PushKind::NeedsYou && super::presence::rules_now().hold_banners;
    // The phones, unless the user is at the desk (`at_desk`): each connected
    // phone gets the alert over its socket (companion/alerts.rs), and one
    // that can't hear it a content-free push (companion/push.rs).
    // Away counts as not at the desk even with this app in front: a locked
    // screen can keep its window focused, and the desk banner is held, so
    // without this the user would hear nothing at all (CTO, 2 Dec).
    let away_now = super::presence::now().status == super::presence::Status::Away;
    if !at_desk(app) || away_now {
        crate::companion::push::raise(&alert.agent_id, kind);
        crate::companion::alerts::raise(crate::companion::alerts::alert(
            &alert.agent_id,
            alert.message_id.as_deref(),
            &alert.title,
            &alert.body,
            alert.kind,
        ));
    }
    // The real end-to-end suite (debug builds only): never a banner or a
    // sound, even for an agent the Chief made mid-run that nobody muted.
    #[cfg(debug_assertions)]
    if std::env::var_os("SHIPSTUDIO_AGENTS_SILENT").is_some() {
        return;
    }
    if away_holds {
        super::welcome_back::hold(&alert.agent_id, &alert.title);
        // The Tasks panel's "Held for you" re-reads on this while it's open.
        let _ = tauri::Emitter::emit(app, super::presence::EVENT, ());
        return;
    }
    // An approval always goes, as it does to a phone (`companion/alerts.rs`):
    // the agent is blocked on it, and five replies landing first mustn't
    // leave it waiting on a banner that never came.
    if kind != PushKind::NeedsYou
        && !LIMITER
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .allow(Instant::now())
    {
        tracing::debug!(
            "[Agents] notification for {} held back (burst)",
            alert.agent_id
        );
        return;
    }
    let mut builder = app
        .notification()
        .builder()
        .title(&alert.title)
        .body(&alert.body)
        .extra("agentId", &alert.agent_id);
    if alert.sound {
        builder = builder.sound(APPROVAL_SOUND);
    }
    if let Err(e) = builder.show() {
        tracing::warn!("[Agents] notification failed: {e}");
    }
}

/// Quiet hours ended (or the user is up): what they held, as one
/// notification. Called every minute by the check-in tick.
pub fn release_quiet(app: &AppHandle) {
    // One agent's chat on screen drops only that agent from the summary.
    let Some(held) = super::quiet::take_release(|id| on_screen(app, id)) else {
        return;
    };
    let alert = Alert {
        agent_id: held.agent_id,
        title: held.title,
        body: held.body,
        sound: false,
        message_id: None,
        kind: AlertKind::Reply,
    };
    post(app, &alert, PushKind::Message);
}

/// Clicking a notification: bring a window forward and open that agent.
/// Registered once at startup; without a handler the plugin doesn't report clicks.
pub fn init(app: &AppHandle) {
    let handle = app.clone();
    let _ = app.notification().on_action(move |performed| {
        let Some(agent_id) = performed
            .notification()
            .and_then(|n| n.extra().get("agentId"))
            .and_then(|v| v.as_str())
            .map(str::to_string)
        else {
            return;
        };
        open_agent(&handle, &agent_id);
        // A sign-in only the person can pass, in their own Chrome: that tab
        // comes forward too, over the chat (#37).
        if super::logins::waits_in_chrome(&super::store::login_cards(&agent_id)) {
            tauri::async_runtime::spawn(async move {
                let id = agent_id.clone();
                let shown = tauri::async_runtime::spawn_blocking(move || {
                    crate::user_chrome::tools::show_agents_tab(&id)
                })
                .await
                .unwrap_or(false);
                if shown {
                    super::browser_profiles::raise_chrome(false).await;
                }
                tracing::info!(agent = %agent_id, shown, "[Agents] notification click: their Chrome tab");
            });
        }
    });
}

/// Bring a window forward and open that agent's chat in it: a notification
/// click, a menu-bar row, quick entry's "Open chat".
pub fn open_agent(app: &AppHandle, agent_id: &str) {
    let windows = app.webview_windows();
    let Some(window) = windows.get("main").or_else(|| {
        windows
            .values()
            .find(|w| w.label() != super::quick_entry::LABEL)
    }) else {
        return;
    };
    #[cfg(target_os = "macos")]
    let _ = app.show();
    let _ = window.unminimize();
    let _ = window.show();
    crate::commands::window::forget_hidden_window(window.label());
    let _ = window.set_focus();
    let _ = app.emit_to(window.label(), EVENT_OPEN, agent_id);
}

/// A window came forward: the agent it shows has now been read.
pub fn window_focused(app: &AppHandle, window: &str) {
    let Some(agent_id) = showing_in(window) else {
        return;
    };
    pending().seen(&agent_id);
    if store::get(&agent_id).is_ok_and(|a| a.unread > 0)
        && store::update(&agent_id, |a| a.unread = 0).is_ok()
    {
        let _ = app.emit(super::runner::EVENT_REGISTRY, ());
        refresh_badge(app);
    }
}

/// The Dock badge: how many agents need you, the one number every surface
/// shows (the sidebar's "Needs your OK · N", the review bar, the phone's Home
/// bar and tab badge). macOS badges the app, not a window, so any window will do.
pub fn refresh_badge(app: &AppHandle) {
    let total = store::list().map(|agents| badge_now(&agents)).unwrap_or(0);
    if let Some(window) = app.webview_windows().values().next() {
        let _ = window.set_badge_count((total > 0).then_some(total));
    }
}

/// The badge now, with each agent's live state and what "Setting up your
/// team" holds (its logins, and the agents not met yet).
pub fn badge_now(agents: &[Agent]) -> i64 {
    let hold = super::team_setup::hold();
    needs_you_count(agents, |id| super::runner::status_of(id).state, &hold)
}

/// What the checklist holds while it's open: logins per agent, agents not met.
#[derive(Debug, Default)]
pub struct SetupHold {
    pub held: HashMap<String, u32>,
    pub quiet: std::collections::HashSet<String>,
}

/// Whether an agent needs you. Mirrors `agentNeedsYou` in
/// packages/companion-protocol/src/attention.ts, and both are held to
/// attention-cases.json, so the Dock never disagrees with the sidebar or the
/// phone: not hidden or quiet; a failed turn other than a usage limit while
/// idle; a request the checklist doesn't hold; or waiting on a card not yet
/// counted. The Chief counts like anyone; unread replies don't.
pub fn needs_you(agent: &Agent, state: &str, hold: &SetupHold) -> bool {
    if agent.hidden || hold.quiet.contains(&agent.id) {
        return false;
    }
    let failed = state == "idle"
        && agent
            .failure
            .as_ref()
            .is_some_and(|f| f.kind != super::failure::FailureKind::UsageLimit);
    if failed {
        return true;
    }
    let held = hold.held.get(&agent.id).copied().unwrap_or(0);
    if agent.pending_approvals > held {
        return true;
    }
    state == "waiting" && agent.pending_approvals == 0
}

pub fn needs_you_count(
    agents: &[Agent],
    state_of: impl Fn(&str) -> &'static str,
    hold: &SetupHold,
) -> i64 {
    let n = agents
        .iter()
        .filter(|a| needs_you(a, state_of(&a.id), hold))
        .count();
    i64::try_from(n).unwrap_or(i64::MAX)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::agents::runner::new_message;

    fn agent(muted: bool) -> Agent {
        Agent {
            id: "fin".into(),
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
            muted,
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
        }
    }

    fn approval_message() -> AgentMessage {
        let mut message = new_message("fin", MessageKind::Approval, "");
        message.approval = Some(store::Approval {
            request_id: "r1".into(),
            title: "Run a command".into(),
            detail: "rm -rf build".into(),
            status: store::ApprovalStatus::Pending,
            tool: None,
            input: None,
            always: None,
            always_allowed: false,
            summary: None,
            note: None,
            prompt: None,
            choice: None,
            secret: None,
            connector: None,
            login: None,
            set_aside: None,
            ask_for: None,
            action: None,
            expiry: None,
            answered_from: None,
            always_note: None,
            risk_note: None,
            always_refused: false,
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
            deadline: None,
        });
        message
    }

    #[test]
    fn a_reply_says_its_first_line_under_the_agents_name() {
        let message = new_message(
            "fin",
            MessageKind::Agent,
            "\n  Two invoices are overdue.\nMore…",
        );
        let alert = alert_for(&agent(false), &message).unwrap();
        assert_eq!(alert.title, "Finance");
        assert_eq!(alert.body, "Two invoices are overdue.");
        assert!(!alert.sound);
    }

    #[test]
    fn an_approval_asks_for_the_ok_with_a_sound() {
        let message = approval_message();
        let alert = alert_for(&agent(false), &message).unwrap();
        assert_eq!(alert.body, "Needs your OK: Run a command");
        assert!(alert.sound);
        // A phone files it as an approval, about that card.
        assert_eq!(alert.kind, AlertKind::Approval);
        assert_eq!(alert.message_id.as_deref(), Some(message.id.as_str()));
        // Muted: no alert for the desk, so none for a phone or the relay either.
        assert!(alert_for(&agent(true), &message).is_none());
    }

    #[test]
    fn a_phone_files_each_kind_of_news_under_its_own_kind() {
        assert_eq!(alert_kind(MessageKind::Agent), AlertKind::Reply);
        assert_eq!(alert_kind(MessageKind::Error), AlertKind::Error);
        assert_eq!(alert_kind(MessageKind::CheckIn), AlertKind::CheckIn);
        assert_eq!(alert_kind(MessageKind::Approval), AlertKind::Approval);
    }

    #[test]
    fn a_fired_check_in_notifies() {
        let line = new_message("fin", MessageKind::CheckIn, "Brief me.");
        let alert = alert_for(&agent(false), &line).unwrap();
        assert_eq!(alert.body, "Scheduled");
        assert!(!alert.sound);
        // A repeating one is a routine, said so.
        let mut line = new_message("fin", MessageKind::CheckIn, "Brief me.");
        line.check_in = Some(crate::agents::schedule::CheckInMark {
            due_at: 0,
            late: false,
            repeats: true,
            manual: false,
            found: None,
        });
        assert_eq!(alert_for(&agent(false), &line).unwrap().body, "Routine");
    }

    #[test]
    fn muted_agents_and_chatter_dont_notify() {
        let reply = new_message("fin", MessageKind::Agent, "Done.");
        assert!(alert_for(&agent(true), &reply).is_none());
        for kind in [
            MessageKind::User,
            MessageKind::SentToAgent,
            MessageKind::FromAgent,
        ] {
            assert!(alert_for(&agent(false), &new_message("fin", kind, "hi")).is_none());
        }
    }

    #[test]
    fn a_turn_posts_once_with_its_latest_text() {
        let mut c = Coalescer::default();
        let reply = |body: &str| Alert {
            agent_id: "fin".into(),
            title: "Finance".into(),
            body: body.into(),
            sound: false,
            message_id: None,
            kind: AlertKind::Reply,
        };
        assert!(c
            .record(reply("Looking now."), MessageKind::Agent, true)
            .is_none());
        assert!(c
            .record(reply("Found two."), MessageKind::Agent, true)
            .is_none());
        assert_eq!(c.turn_ended("fin").unwrap().body, "Found two.");
        assert!(c.turn_ended("fin").is_none());
    }

    #[test]
    fn approvals_and_out_of_turn_messages_go_out_at_once() {
        let mut c = Coalescer::default();
        let alert = |body: &str| Alert {
            agent_id: "fin".into(),
            title: "Finance".into(),
            body: body.into(),
            sound: false,
            message_id: None,
            kind: AlertKind::Reply,
        };
        c.record(alert("Checking."), MessageKind::Agent, true);
        let now = c.record(
            alert("Needs your OK: Run a command"),
            MessageKind::Approval,
            true,
        );
        assert_eq!(now.unwrap().body, "Needs your OK: Run a command");
        // The approval superseded the held reply.
        assert!(c.turn_ended("fin").is_none());
        assert!(c
            .record(alert("Failed."), MessageKind::Error, false)
            .is_some());
    }

    #[test]
    fn looking_at_the_agent_drops_what_was_held() {
        let mut c = Coalescer::default();
        c.record(
            Alert {
                agent_id: "fin".into(),
                title: "Finance".into(),
                body: "Done.".into(),
                sound: false,
                message_id: None,
                kind: AlertKind::Reply,
            },
            MessageKind::Agent,
            true,
        );
        c.seen("fin");
        assert!(c.turn_ended("fin").is_none());
    }

    /// The cases the desk and the phone are held to as well
    /// (packages/companion-protocol/src/attention.test.ts).
    #[test]
    fn the_badge_counts_who_needs_you_as_every_other_surface_does() {
        use crate::agents::failure::{Failure, FailureKind};
        let cases: serde_json::Value = serde_json::from_str(include_str!(
            "../../../packages/companion-protocol/src/attention-cases.json"
        ))
        .unwrap();
        for case in cases["cases"].as_array().unwrap() {
            let name = case["name"].as_str().unwrap();
            let mut states = HashMap::new();
            let agents: Vec<Agent> = case["agents"]
                .as_array()
                .unwrap()
                .iter()
                .map(|c| {
                    let mut a = agent(false);
                    a.id = c["id"].as_str().unwrap().into();
                    a.hidden = c["hidden"].as_bool().unwrap_or(false);
                    a.pending_approvals = c["pendingApprovals"].as_u64().unwrap() as u32;
                    // Unread replies never count.
                    a.unread = 3;
                    a.failure = c["failure"].as_str().map(|k| Failure {
                        kind: match k {
                            "usage_limit" => FailureKind::UsageLimit,
                            "signed_out" => FailureKind::SignedOut,
                            "interrupted" => FailureKind::Interrupted,
                            _ => FailureKind::Other,
                        },
                        resets_at: None,
                    });
                    let state: &'static str = match c["state"].as_str().unwrap() {
                        "waiting" => "waiting",
                        "working" => "working",
                        _ => "idle",
                    };
                    states.insert(a.id.clone(), state);
                    a
                })
                .collect();
            let hold = SetupHold {
                held: case["held"]
                    .as_object()
                    .unwrap()
                    .iter()
                    .map(|(k, v)| (k.clone(), v.as_u64().unwrap() as u32))
                    .collect(),
                quiet: case["quiet"]
                    .as_array()
                    .map(|q| q.iter().map(|v| v.as_str().unwrap().to_string()).collect())
                    .unwrap_or_default(),
            };
            let got: Vec<&str> = agents
                .iter()
                .filter(|a| needs_you(a, states[&a.id], &hold))
                .map(|a| a.id.as_str())
                .collect();
            let want: Vec<&str> = case["needYou"]
                .as_array()
                .unwrap()
                .iter()
                .map(|v| v.as_str().unwrap())
                .collect();
            assert_eq!(got, want, "{name}");
            let count = needs_you_count(&agents, |id| states[id], &hold);
            assert_eq!(count, want.len() as i64, "{name}");
        }
    }

    #[test]
    fn a_burst_is_capped_then_recovers() {
        let mut l = Limiter::default();
        let t0 = Instant::now();
        assert!((0..BURST_MAX).all(|_| l.allow(t0)));
        assert!(!l.allow(t0 + Duration::from_secs(1)));
        assert!(l.allow(t0 + BURST_WINDOW));
    }
}

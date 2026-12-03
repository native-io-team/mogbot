//! At my desk / Away: whether the user is at this computer, the app's own.
//!
//! Observed (Julian, 2 Dec 2026): agents kept opening new Chrome windows and
//! taking the screen while he worked at it. The status says which rules hold:
//!
//! - **At my desk**: agents never open a visible window or take focus. What
//!   needs the screen waits for Away (`queue_for_away`).
//! - **Away**: agents may use the screen and the user's Chrome; desk banners
//!   are held (phone pushes still go: that's how they hear while away). On the
//!   way back the Chief's chat gets one welcome-back line, built from records.
//!
//! **How it's decided** ([`effective`], pure). The user picks Auto (the
//! default), At my desk or Away, from chat (`set_presence`), Settings or the
//! phone; a pick can end at a time. A locked screen is Away whatever was
//! picked (Chief's ruling, 2 Dec); unlocking goes back to the pick. In Auto,
//! no input for [`Saved::idle_minutes`] (10 by default) is Away too.
//!
//! Signals ([`probe`]): macOS reads the console lock from `ioreg` and idle time
//! from CoreGraphics (no process); Windows `GetLastInputInfo` and whether the
//! input desktop can be opened (it can't while locked); Linux logind's
//! `LockedHint` and `xprintidle` where it exists. Where idle can't be read
//! the status follows the lock and the pick only.

use serde::{Deserialize, Serialize};
use std::sync::Mutex;

use crate::errors::CommandError;

const FILE: &str = "presence.json";
/// Settings and the phone read the status again on this.
pub const EVENT: &str = "agents-presence-changed";
pub const DEFAULT_IDLE_MINUTES: u32 = 10;
/// How often the signals are read.
pub const TICK_MS: u64 = 15_000;

/// What the user picked.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub enum Mode {
    #[default]
    Auto,
    Desk,
    Away,
}

/// What holds now.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub enum Status {
    #[default]
    Desk,
    Away,
}

/// The rules one status keeps; each the user can change.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Rules {
    /// Agents may open visible windows and take focus (and use the user's
    /// Chrome in a window of their own).
    pub screen: bool,
    /// Desk banners wait for the status to change (approvals never wait).
    pub hold_banners: bool,
    /// At the desk: the Chief's welcome back when the user returns.
    #[serde(default = "yes")]
    pub welcome_back: bool,
    /// Away: work queued for the screen runs (`away_queue`).
    #[serde(default = "yes")]
    pub run_queue: bool,
    /// Away: what was held is kept for the welcome back (counted there);
    /// off, it comes as one notification on the way back.
    #[serde(default = "yes")]
    pub keep_batch: bool,
}

fn yes() -> bool {
    true
}

impl Rules {
    pub const DESK: Rules = Rules {
        screen: false,
        // "Ping me for messages" is off by default (B mock, 2 Dec): at the
        // desk banners wait too; approvals never do.
        hold_banners: true,
        welcome_back: true,
        run_queue: true,
        keep_batch: true,
    };
    pub const AWAY: Rules = Rules {
        screen: true,
        hold_banners: true,
        welcome_back: true,
        run_queue: true,
        keep_batch: true,
    };
}

fn desk_rules() -> Rules {
    Rules::DESK
}
fn away_rules() -> Rules {
    Rules::AWAY
}
fn idle_default() -> u32 {
    DEFAULT_IDLE_MINUTES
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Saved {
    #[serde(default)]
    pub mode: Mode,
    /// When a manual pick goes back to Auto, ms since the epoch.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub until: Option<i64>,
    #[serde(default = "idle_default")]
    pub idle_minutes: u32,
    #[serde(default = "desk_rules")]
    pub desk: Rules,
    #[serde(default = "away_rules")]
    pub away: Rules,
    #[serde(default)]
    pub set_at: i64,
}

impl Default for Saved {
    fn default() -> Self {
        Saved {
            mode: Mode::Auto,
            until: None,
            idle_minutes: DEFAULT_IDLE_MINUTES,
            desk: Rules::DESK,
            away: Rules::AWAY,
            set_at: 0,
        }
    }
}

impl Saved {
    /// The pick in force at `now`: a manual one past its `until` is Auto.
    pub fn mode_at(&self, now: i64) -> Mode {
        match self.until {
            Some(t) if self.mode != Mode::Auto && now >= t => Mode::Auto,
            _ => self.mode,
        }
    }

    pub fn rules(&self, status: Status) -> Rules {
        match status {
            Status::Desk => self.desk,
            Status::Away => self.away,
        }
    }
}

/// What the computer says.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct Signals {
    pub locked: bool,
    /// Since the last keyboard or pointer input; `None` where it can't be read.
    pub idle_ms: Option<i64>,
}

/// The status, from the pick and the signals. Pure.
pub fn effective(saved: &Saved, signals: Signals, now: i64) -> Status {
    if signals.locked {
        return Status::Away;
    }
    match saved.mode_at(now) {
        Mode::Desk => Status::Desk,
        Mode::Away => Status::Away,
        Mode::Auto => match signals.idle_ms {
            Some(idle) if idle >= i64::from(saved.idle_minutes) * 60_000 => Status::Away,
            _ => Status::Desk,
        },
    }
}

/* -------------------------------------------------------------- disk */

static LOCK: Mutex<()> = Mutex::new(());

fn path() -> Result<std::path::PathBuf, CommandError> {
    Ok(super::store::agents_root()?.join(FILE))
}

fn load() -> Saved {
    path()
        .ok()
        .and_then(|p| super::survive::read_kept(&p, "Your desk status"))
        .unwrap_or_default()
}

pub fn get() -> Saved {
    let _guard = LOCK.lock().unwrap_or_else(|e| e.into_inner());
    load()
}

/// Change what's saved with `f`, and write it.
pub fn update(now: i64, f: impl FnOnce(&mut Saved)) -> Result<Saved, CommandError> {
    let _guard = LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let mut saved = load();
    f(&mut saved);
    saved.set_at = now;
    let json = serde_json::to_vec_pretty(&saved).map_err(super::err_other)?;
    super::store::write_atomic(&path()?, &json)?;
    Ok(saved)
}

/* ------------------------------------------------------------- now */

/// The last status worked out, and since when. Read by turns and the tools;
/// written only by [`observe`].
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct Now {
    pub status: Status,
    pub since: i64,
}

static NOW: Mutex<Option<Now>> = Mutex::new(None);

/// What changed when the signals were read.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Shift {
    None,
    /// The first reading this run: no welcome back, no queue.
    First(Status),
    WentAway,
    CameBack {
        away_since: i64,
    },
}

/// Take a new status reading. Pure apart from the cell it keeps.
pub fn observe(status: Status, now: i64) -> Shift {
    let mut cell = NOW.lock().unwrap_or_else(|e| e.into_inner());
    transition(&mut cell, status, now)
}

fn transition(cell: &mut Option<Now>, status: Status, now: i64) -> Shift {
    match *cell {
        None => {
            *cell = Some(Now { status, since: now });
            Shift::First(status)
        }
        Some(was) if was.status == status => Shift::None,
        Some(was) => {
            *cell = Some(Now { status, since: now });
            match status {
                Status::Away => Shift::WentAway,
                Status::Desk => Shift::CameBack {
                    away_since: was.since,
                },
            }
        }
    }
}

/// The status now: the last reading, else what the pick alone says.
pub fn now() -> Now {
    if let Some(n) = *NOW.lock().unwrap_or_else(|e| e.into_inner()) {
        return n;
    }
    let at = super::store::now_ms();
    Now {
        status: effective(&get(), Signals::default(), at),
        since: at,
    }
}

/// The rules that hold now.
pub fn rules_now() -> Rules {
    get().rules(now().status)
}

/// Whether agents may use the screen now.
pub fn screen_allowed() -> bool {
    rules_now().screen
}

/// Read the signals, work out the status, and act on a change: the event,
/// the welcome back, the away queue. Every [`TICK_MS`] from [`spawn`], and
/// at once when the pick changes.
pub fn tick(app: &tauri::AppHandle) {
    let at = super::store::now_ms();
    let status = effective(&get(), probe(), at);
    match observe(status, at) {
        Shift::None => return,
        Shift::First(_) => {}
        Shift::WentAway => {
            tracing::info!("[Agents] desk status: away");
            if get().away.run_queue {
                super::away_queue::release(app, at);
            }
        }
        Shift::CameBack { away_since } => {
            tracing::info!("[Agents] desk status: at the desk");
            // The held count clears here, before the event below, whatever the
            // settings: the Tasks panel re-reads on it (CTO, 3 Dec).
            let saved = get();
            let held = super::welcome_back::back_at_desk(app, &saved);
            if saved.desk.welcome_back {
                super::welcome_back::post(app, away_since, at, held);
            }
        }
    }
    let _ = tauri::Emitter::emit(app, EVENT, ());
}

pub fn spawn(app: tauri::AppHandle) {
    tauri::async_runtime::spawn(async move {
        loop {
            let handle = app.clone();
            let _ = tokio::task::spawn_blocking(move || tick(&handle)).await;
            tokio::time::sleep(std::time::Duration::from_millis(TICK_MS)).await;
        }
    });
}

/* ------------------------------------------------------------ signals */

/// This computer's lock and idle time, now.
pub fn probe() -> Signals {
    Signals {
        locked: locked(),
        idle_ms: idle_ms(),
    }
}

fn locked() -> bool {
    #[cfg(target_os = "macos")]
    {
        super::chrome_health::screen_locked()
    }
    #[cfg(windows)]
    {
        windows_locked()
    }
    #[cfg(target_os = "linux")]
    {
        linux_locked()
    }
    #[cfg(not(any(target_os = "macos", windows, target_os = "linux")))]
    {
        false
    }
}

#[cfg(target_os = "macos")]
#[link(name = "CoreGraphics", kind = "framework")]
extern "C" {
    fn CGEventSourceSecondsSinceLastEventType(state: i32, event_type: u32) -> f64;
}

fn idle_ms() -> Option<i64> {
    #[cfg(target_os = "macos")]
    {
        // kCGEventSourceStateCombinedSessionState (0), kCGAnyInputEventType (!0).
        // SAFETY: a plain C call with no pointers; CoreGraphics is linked by
        // the window system already.
        let secs = unsafe { CGEventSourceSecondsSinceLastEventType(0, !0) };
        secs.is_finite()
            .then_some((secs * 1000.0) as i64)
            .filter(|ms| *ms >= 0)
    }
    #[cfg(windows)]
    {
        windows_idle_ms()
    }
    #[cfg(target_os = "linux")]
    {
        linux_idle_ms()
    }
    #[cfg(not(any(target_os = "macos", windows, target_os = "linux")))]
    {
        None
    }
}

#[cfg(windows)]
fn windows_idle_ms() -> Option<i64> {
    use windows_sys::Win32::System::SystemInformation::GetTickCount;
    use windows_sys::Win32::UI::Input::KeyboardAndMouse::{GetLastInputInfo, LASTINPUTINFO};
    let mut info = LASTINPUTINFO {
        cbSize: std::mem::size_of::<LASTINPUTINFO>() as u32,
        dwTime: 0,
    };
    // SAFETY: `info` is a valid, sized LASTINPUTINFO for the call.
    if unsafe { GetLastInputInfo(&mut info) } == 0 {
        return None;
    }
    // SAFETY: no arguments.
    let now = unsafe { GetTickCount() };
    Some(i64::from(now.wrapping_sub(info.dwTime)))
}

#[cfg(windows)]
fn windows_locked() -> bool {
    use windows_sys::Win32::System::StationsAndDesktops::{
        CloseDesktop, OpenInputDesktop, DESKTOP_SWITCHDESKTOP,
    };
    // While the workstation is locked the input desktop is Winlogon's, which
    // a user process can't open.
    // SAFETY: plain call; a non-null handle is closed below.
    let desk = unsafe { OpenInputDesktop(0, 0, DESKTOP_SWITCHDESKTOP) };
    if desk.is_null() {
        return true;
    }
    // SAFETY: `desk` came from OpenInputDesktop.
    unsafe { CloseDesktop(desk) };
    false
}

#[cfg(target_os = "linux")]
#[allow(clippy::disallowed_methods)] // quick local reads, bounded by the OS, not network calls
fn linux_locked() -> bool {
    let Ok(session) = std::env::var("XDG_SESSION_ID") else {
        return false;
    };
    crate::utils::create_command("loginctl")
        .args(["show-session", &session, "-p", "LockedHint", "--value"])
        .output()
        .ok()
        .is_some_and(|o| String::from_utf8_lossy(&o.stdout).trim() == "yes")
}

#[cfg(target_os = "linux")]
#[allow(clippy::disallowed_methods)] // a quick local read, not a network call
fn linux_idle_ms() -> Option<i64> {
    let out = crate::utils::create_command("xprintidle").output().ok()?;
    if !out.status.success() {
        return None;
    }
    String::from_utf8_lossy(&out.stdout).trim().parse().ok()
}

/// What a turn's engine (and everything it runs) gets in its environment:
/// at the desk `BROWSER=none`, which stops vite, next, CRA and most CLIs
/// from opening a browser, and `MOGBOT_DESK=1` for scripts that ask. Pure.
pub fn engine_env(screen_allowed: bool) -> Vec<(&'static str, &'static str)> {
    if screen_allowed {
        Vec::new()
    } else {
        vec![("BROWSER", "none"), ("MOGBOT_DESK", "1")]
    }
}

/* ------------------------------------------------------- what turns see */

fn clock(ms: i64) -> String {
    use chrono::TimeZone;
    chrono::Local
        .timestamp_millis_opt(ms)
        .single()
        .map(|t| t.format("%H:%M").to_string())
        .unwrap_or_default()
}

/// The briefing's line on the status. No clock in it: the system prompt
/// changes only when the status does, so the engine's cache holds. Pure.
pub fn describe(now: Now, rules: Rules) -> String {
    let _ = now.since;
    match (now.status, rules.screen) {
        (Status::Desk, false) => "The user is at their desk: open no window, bring no app forward, take no focus (no `open`, headed browser, Simulator); in their Chrome use background tabs. Screen work goes on queue_for_away.".into(),
        (Status::Desk, true) => "The user is at their desk and lets agents use the screen.".into(),
        (Status::Away, true) => "The user is away: you may use the screen and their Chrome.".into(),
        (Status::Away, false) => "The user is away, but the screen stays off limits: queue_for_away.".into(),
    }
}

/// For Settings and the phone: what's picked, what holds now and since when.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct View {
    #[serde(flatten)]
    pub saved: Saved,
    pub status: Status,
    pub since: i64,
}

pub fn view() -> View {
    let n = now();
    View {
        saved: get(),
        status: n.status,
        since: n.since,
    }
}

/// What Settings or the phone may change, all optional.
#[derive(Debug, Clone, Default, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Change {
    #[serde(default)]
    pub mode: Option<Mode>,
    /// `Some(None)` clears an end; absent leaves it.
    #[serde(default, deserialize_with = "some_or_null")]
    pub until: Option<Option<i64>>,
    #[serde(default)]
    pub idle_minutes: Option<u32>,
    #[serde(default)]
    pub desk: Option<Rules>,
    #[serde(default)]
    pub away: Option<Rules>,
}

fn some_or_null<'de, D: serde::Deserializer<'de>>(d: D) -> Result<Option<Option<i64>>, D::Error> {
    Option::<i64>::deserialize(d).map(Some)
}

/// A change checked: the idle wait 1 to 240 minutes, an end in the future
/// and only with desk or away. Pure.
pub fn checked(c: Change, now: i64) -> Result<Change, String> {
    if let Some(i) = c.idle_minutes {
        if !(1..=240).contains(&i) {
            return Err("The idle wait is 1 to 240 minutes.".into());
        }
    }
    if let Some(Some(t)) = c.until {
        if t <= now {
            return Err("That end time has passed.".into());
        }
        if c.mode == Some(Mode::Auto) {
            return Err("An end time goes with desk or away, not auto.".into());
        }
    }
    Ok(c)
}

/// `saved` with a checked change made. At the desk windows and focus stay
/// off whatever is asked: a rule, not a switch. Pure.
pub fn applied(mut s: Saved, c: &Change) -> Saved {
    if let Some(m) = c.mode {
        s.mode = m;
        if c.until.is_none() {
            s.until = None;
        }
    }
    if let Some(u) = c.until {
        s.until = u;
    }
    if let Some(i) = c.idle_minutes {
        s.idle_minutes = i;
    }
    if let Some(r) = c.desk {
        s.desk = Rules { screen: false, ..r };
    }
    if let Some(r) = c.away {
        s.away = r;
    }
    s
}

/// Apply a checked change from Settings or the phone (the user's own).
pub fn apply(c: Change, now: i64) -> Result<Saved, CommandError> {
    let c = checked(c, now).map_err(CommandError::expected)?;
    update(now, |s| *s = applied(s.clone(), &c))
}

/* ------------------------------------------------------------ the tool */

pub const TOOL: &str = "set_presence";

pub const DESCRIPTION: &str = "Set the user's desk status, the app's own: `mode` auto (the default: away when the screen locks or after idle_minutes with no input), desk or away, optionally `for_minutes` before it goes back to auto; `idle_minutes` changes the idle wait. At the desk agents never open windows or take focus; away they may use the screen and desk notifications wait. A locked screen is always away. Call it when the user says they're stepping away, back, or not to be disturbed at the screen. It applies at once: say in a line what's set.";

pub fn schema() -> serde_json::Value {
    serde_json::json!({
        "type": "object",
        "properties": {
            "mode": { "type": "string", "enum": ["auto", "desk", "away"] },
            "for_minutes": { "type": "integer", "description": "Go back to auto after this long." },
            "idle_minutes": { "type": "integer", "description": "Minutes with no input before auto says away (1 to 240)." }
        }
    })
}

/// What `set_presence` asks to change: the pick, its end (`Some(None)`
/// clears one), the idle wait.
pub type Wanted = (Option<Mode>, Option<Option<i64>>, Option<u32>);

/// What `set_presence`'s arguments ask for, checked. Pure.
pub fn wanted(args: &serde_json::Value, now: i64) -> Result<Wanted, String> {
    let mode = match args.get("mode").and_then(serde_json::Value::as_str) {
        None => None,
        Some("auto") => Some(Mode::Auto),
        Some("desk") => Some(Mode::Desk),
        Some("away") => Some(Mode::Away),
        Some(other) => return Err(format!("`mode` is auto, desk or away, not \"{other}\".")),
    };
    let until = match args.get("for_minutes").and_then(serde_json::Value::as_i64) {
        Some(m) if !(1..=7 * 24 * 60).contains(&m) => {
            return Err("`for_minutes` is 1 minute to a week.".into())
        }
        Some(m) => Some(Some(now + m * 60_000)),
        None => mode.map(|_| None),
    };
    let idle = match args.get("idle_minutes").and_then(serde_json::Value::as_i64) {
        Some(m) if !(1..=240).contains(&m) => return Err("`idle_minutes` is 1 to 240.".into()),
        Some(m) => Some(m as u32),
        None => None,
    };
    if mode.is_none() && idle.is_none() {
        return Err("Say a `mode` (auto, desk, away) or `idle_minutes`.".into());
    }
    // An end belongs to a pick: alone it would end the user's own pick
    // (`{idle_minutes: 240, for_minutes: 1}` ended "At my desk" with no card).
    if mode.is_none() && args.get("for_minutes").is_some() {
        return Err("`for_minutes` goes with a `mode` (desk or away).".into());
    }
    if mode == Some(Mode::Auto) && args.get("for_minutes").is_some() {
        return Err("`for_minutes` goes with desk or away, not auto.".into());
    }
    Ok((mode, until, idle))
}

/// Whether `set_presence`'s arguments could bring Away sooner than `saved`
/// would: Away itself, Auto over a desk pick, a desk pick given an earlier
/// end, or a shorter idle wait. Each lets agents onto the screen, so an agent
/// asking on its own (not the user's own message) gets a card (CTO, 2 Dec).
/// Pure.
pub fn could_bring_away(saved: &Saved, args: &serde_json::Value, now: i64) -> bool {
    let Ok((mode, until, idle)) = wanted(args, now) else {
        return false;
    };
    let current = saved.mode_at(now);
    let sooner_end = |t: i64| saved.until.is_none_or(|u| t < u);
    let by_mode = match mode {
        Some(Mode::Away) => true,
        Some(Mode::Auto) => current == Mode::Desk,
        Some(Mode::Desk) => {
            current == Mode::Desk && matches!(until, Some(Some(t)) if sooner_end(t))
        }
        None => false,
    };
    by_mode || idle.is_some_and(|i| i < saved.idle_minutes)
}

/// `set_presence`. Never in a turn answering outside text: the status is the
/// user's, and Away lets agents use the screen.
pub fn call(args: &serde_json::Value, outside: bool, now: i64) -> Result<String, String> {
    if outside {
        return Err(
            "Not while answering text from outside this app. Tell the user instead.".into(),
        );
    }
    let (mode, until, idle) = wanted(args, now)?;
    let saved = update(now, |s| {
        if let Some(m) = mode {
            s.mode = m;
        }
        if let Some(u) = until {
            s.until = u;
        }
        if let Some(i) = idle {
            s.idle_minutes = i;
        }
    })
    .map_err(|e| e.to_string())?;
    Ok(format!("{} Tell the user in one line.", label(&saved)))
}

/// "Desk status: away until 18:30." Pure apart from the clock's zone.
pub fn label(saved: &Saved) -> String {
    let until = saved
        .until
        .map(|t| format!(" until {}", clock(t)))
        .unwrap_or_default();
    let idle = saved.idle_minutes;
    match saved.mode {
        Mode::Auto => format!(
            "Desk status: automatic (away when the screen locks or after {idle} min with no input)."
        ),
        Mode::Desk => {
            format!("Desk status: at the desk{until} (a locked screen still counts as away).")
        }
        Mode::Away => format!("Desk status: away{until}."),
    }
}

#[cfg(test)]
#[path = "presence_tests.rs"]
mod tests;

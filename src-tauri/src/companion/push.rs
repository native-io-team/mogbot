//! Real push for paired phones, through Ship Studio's content-free relay
//! (`services/push-relay`; design and threat model in docs/push-relay.md).
//!
//! A phone in the background can't hear its socket, and only the holder of
//! the app's APNs key can wake it. That key lives in a Cloudflare Worker, not
//! in this binary. This Mac talks to the Worker with its own installation
//! secret and tells it only: which phone (an opaque handle), which kind of
//! alert, the agent's random id, and a badge count. The Worker refuses any
//! other field, and the words the phone shows are fixed there.
//!
//! - The phone hands its push token over with `devices.setPush`.
//! - The user turns it on in the Phone panel ("Phone notifications via Ship
//!   Studio's push service"). Off, the relay is told to forget this Mac.
//! - An alert the desk would post (`agents::notify`, which already applies
//!   mute, quiet hours, on-screen, at-the-desk and the per-turn coalescing)
//!   is also pushed to each phone that isn't in front: [`needs_push`]. The
//!   same alert goes over each open socket (`alerts.rs`).
//! - Only official builds: a self-built app has no push entitlement.
//! - A build with no relay URL compiled in (forks, dev) says "unavailable".

use async_trait::async_trait;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use super::wire::{BuildKind, DevicePlatform};
use super::{Companion, DeviceRecord};
use crate::agents::notify::Limiter;
use crate::errors::CommandError;

/// Where the relay is: `links.pushRelay` in brand.json (none by default, so
/// push is off); this variable at run time overrides it (a local
/// `wrangler dev`). Not Ship Studio's `SHIPSTUDIO_PUSH_RELAY_URL`, so a value
/// set for Ship Studio never routes this app's pushes through its relay.
pub const RELAY_URL_VAR: &str = "APP_PUSH_RELAY_URL";

const RELAY_TIMEOUT: Duration = Duration::from_secs(10);

/// How long a just-backgrounded phone with an open socket is left to the
/// live notifier (`alerts.rs`) instead of a push. Zero on purpose: the app
/// asks iOS for no background time, so it is suspended within seconds of
/// leaving the screen while its socket still looks open from here (writes
/// into it succeed for minutes). An alert held back from the push in that
/// window would be read only when the app next opens. So a phone not in
/// front gets both; when it is still awake it posts the alert with the
/// card's words and takes the relay's content-free banner for that agent
/// back (`dismissPushFor` in notify.ts).
pub const LIVE_WINDOW_MS: u64 = 0;

// ============================================================================
// What is stored and said
// ============================================================================

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum PushKind {
    /// An approval or a question: the agent is blocked on the user.
    NeedsYou,
    /// A turn ended with a reply the user would want.
    Finished,
    /// Something new outside a turn (a check-in firing).
    Message,
}

/// Which APNs a token belongs to. TestFlight and the App Store are production.
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq, Default)]
#[serde(rename_all = "lowercase")]
pub enum PushEnvironment {
    #[default]
    Production,
    Development,
}

/// A phone's push token, as it gave it, and whether the relay has it.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct PushToken {
    pub token: String,
    pub environment: PushEnvironment,
    #[serde(default)]
    pub registered: bool,
}

/// This Mac's credential at the relay. In companion.json (0600).
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Installation {
    pub id: String,
    pub secret: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default, PartialEq)]
#[serde(default, rename_all = "camelCase")]
pub struct PushConfig {
    /// The Phone panel's toggle, as the user last set it. Read it through
    /// [`PushConfig::on`]: until the user has touched the toggle, push is on.
    pub enabled: bool,
    /// Whether the user ever set the toggle. Before 1.0.6 push started off
    /// and nobody found the switch, so a phone in a pocket heard nothing.
    pub user_set: bool,
    pub installation: Option<Installation>,
}

impl PushConfig {
    /// Whether pushes go out: the user's choice once made, else on.
    pub fn on(&self) -> bool {
        if self.user_set {
            self.enabled
        } else {
            true
        }
    }
}

/// `devices.setPush`'s answer: whether this phone will get pushes.
#[derive(Debug, Clone, Copy, Serialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum PushStatus {
    /// The relay has this phone; pushes go out while the app isn't in front.
    On,
    /// Saved, but the relay couldn't be reached yet; it's retried on the next alert.
    Pending,
    /// Turned off on the Mac.
    Off,
    /// This Mac's build has no push service (a fork or a development build).
    Unavailable,
    /// A self-built app: Apple gives it no push entitlement.
    SelfBuild,
}

/// What the Phone panel shows.
#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct PushView {
    pub available: bool,
    pub enabled: bool,
    /// Official-build phones that never gave this Mac a push token, or said
    /// notifications are switched off on them, by name: with the app closed
    /// they show nothing, and their own Settings say why (#66).
    pub without_token: Vec<String>,
}

/// One alert for one phone, before it is sent.
#[derive(Debug, Clone, PartialEq)]
pub struct PushAlert {
    pub agent_id: String,
    pub kind: PushKind,
    pub badge: u32,
}

/// The whole body of a send. The relay refuses anything more.
#[derive(Debug, Serialize, PartialEq)]
pub struct SendBody<'a> {
    pub device: &'a str,
    pub kind: PushKind,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub agent: Option<&'a str>,
    pub badge: u32,
}

/// The relay's agent field: opaque and URL-safe, or left out.
fn opaque(id: &str) -> Option<&str> {
    let ok = !id.is_empty()
        && id.len() <= 64
        && id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-');
    ok.then_some(id)
}

// ============================================================================
// When a phone gets a push
// ============================================================================

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Presence {
    /// A socket is open with the app in front: it sees the change itself.
    Foreground,
    /// Sockets open, app in the background since this time (ms).
    Background { since: u64 },
    /// No socket.
    Away,
}

/// Away, or in the background for longer than the live notifier covers.
pub fn needs_push(presence: Presence, now: u64, live_window_ms: u64) -> bool {
    match presence {
        Presence::Foreground => false,
        Presence::Away => true,
        Presence::Background { since } => now.saturating_sub(since) >= live_window_ms,
    }
}

// ============================================================================
// The relay, and the notifier on top of it
// ============================================================================

#[derive(Debug, Clone, PartialEq)]
pub enum RelayError {
    /// The provider says the token is dead; the relay has dropped it.
    Gone,
    /// The relay doesn't know this phone.
    UnknownDevice,
    /// The installation secret was refused (the relay forgot this Mac).
    Unauthorized,
    /// The push service said slow down (HTTP 429).
    RateLimited(String),
    /// Anything else: offline, not configured, a provider error.
    Unavailable(String),
}

/// Reply and message pushes one phone may attempt in a rolling hour. The relay allows
/// 60 sends per phone per clock hour, approvals included
/// (services/push-relay/src/index.ts, SEND_PER_DEVICE), and counts a send before it
/// tries Apple or Google, so a reply that fails still uses one. Capping replies at 20
/// leaves at least 40 for approvals, which never count against this cap. Ported from
/// fc6bbe965 / 34c98f3ce, which never reached this branch.
pub const REPLY_PUSHES_PER_HOUR: usize = 20;

/// The per-phone hourly budget for reply and message pushes: the ones attempted, sent or
/// refused, in the last hour.
#[derive(Default)]
pub struct PhoneBudget {
    attempted: HashMap<String, Vec<Instant>>,
}

impl PhoneBudget {
    fn recent(&mut self, device: &str, now: Instant) -> &mut Vec<Instant> {
        let hour = Duration::from_secs(3600);
        let times = self.attempted.entry(device.to_string()).or_default();
        times.retain(|t| now.saturating_duration_since(*t) < hour);
        times
    }

    /// Takes one of this phone's reply attempts for the hour if one is left, and counts
    /// it, under one lock. An attempt that then fails still counts (the relay counted it).
    pub fn take(&mut self, device: &str, now: Instant) -> bool {
        let times = self.recent(device, now);
        if times.len() < REPLY_PUSHES_PER_HOUR {
            times.push(now);
            true
        } else {
            false
        }
    }

    /// When this phone next has room, if it has none now.
    pub fn free_in(&mut self, device: &str, now: Instant) -> Option<Duration> {
        let times = self.recent(device, now);
        if times.len() < REPLY_PUSHES_PER_HOUR {
            return None;
        }
        let oldest = *times.first()?;
        Some(Duration::from_secs(3600).saturating_sub(now.saturating_duration_since(oldest)))
    }
}

/// The relay's HTTP API, as a seam for tests.
#[async_trait]
pub trait Relay: Send + Sync {
    async fn create_installation(&self) -> Result<Installation, RelayError>;
    async fn register(
        &self,
        installation: &Installation,
        device: &str,
        platform: DevicePlatform,
        token: &PushToken,
    ) -> Result<(), RelayError>;
    async fn unregister(&self, installation: &Installation, device: &str)
        -> Result<(), RelayError>;
    async fn forget(&self, installation: &Installation) -> Result<(), RelayError>;
    async fn send(
        &self,
        installation: &Installation,
        body: &SendBody<'_>,
    ) -> Result<(), RelayError>;
}

/// How a delivery went, in the ways the caller acts on.
#[derive(Debug, Clone, PartialEq)]
pub enum Delivery {
    Sent,
    NotReachable,
    /// The phone's token is dead: forget it until the phone sends a new one.
    TokenGone,
    /// The relay no longer knows this Mac: start a new installation.
    Forgotten,
}

/// The swappable notifier from docs/mobile.md, "Notifications".
#[async_trait]
pub trait Notifier: Send + Sync {
    fn id(&self) -> &'static str;
    async fn deliver(&self, device: &DeviceRecord, alert: &PushAlert) -> Delivery;
}

/// Push through the relay (APNs on iOS, FCM on Android when the relay has it).
pub struct ApnsPush<'a> {
    pub relay: &'a dyn Relay,
    pub installation: &'a Installation,
}

#[async_trait]
impl Notifier for ApnsPush<'_> {
    fn id(&self) -> &'static str {
        "relay-apns"
    }

    async fn deliver(&self, device: &DeviceRecord, alert: &PushAlert) -> Delivery {
        let result = self.send(device, alert).await;
        if let (Err(RelayError::RateLimited(why)), PushKind::NeedsYou) = (&result, alert.kind) {
            tracing::warn!(device = %device.id, "[Companion] an approval was refused with 429: {why}");
        }
        if let Err(RelayError::RateLimited(why) | RelayError::Unavailable(why)) = &result {
            tracing::info!("[Companion] push not delivered: {why}");
        }
        delivery_of(&result)
    }
}

impl ApnsPush<'_> {
    /// One send, with the relay's own answer kept (the test push reads it out).
    pub async fn send(&self, device: &DeviceRecord, alert: &PushAlert) -> Result<(), RelayError> {
        let body = SendBody {
            device: &device.id,
            kind: alert.kind,
            agent: opaque(&alert.agent_id),
            badge: alert.badge,
        };
        self.relay.send(self.installation, &body).await
    }
}

/// What the relay's answer to a send means for this Mac's records.
fn delivery_of(result: &Result<(), RelayError>) -> Delivery {
    match result {
        Ok(()) => Delivery::Sent,
        Err(RelayError::Gone | RelayError::UnknownDevice) => Delivery::TokenGone,
        Err(RelayError::Unauthorized) => Delivery::Forgotten,
        Err(RelayError::RateLimited(_) | RelayError::Unavailable(_)) => Delivery::NotReachable,
    }
}

/// What a relay answer that isn't a success means to this Mac.
fn classify(code: u16, body: &str) -> RelayError {
    match code {
        401 => RelayError::Unauthorized,
        404 => RelayError::UnknownDevice,
        410 => RelayError::Gone,
        429 => RelayError::RateLimited(format!(
            "push service answered {}",
            refusal_words(code, body)
        )),
        _ => RelayError::Unavailable(format!(
            "push service answered {}",
            refusal_words(code, body)
        )),
    }
}

/// "502 provider (Apple: ExpiredProviderToken)": the status, the relay's error word and the
/// provider's own reason when it passed one. Only plain words are read out of the body, so
/// nothing that could be content or a token is ever logged.
fn refusal_words(code: u16, body: &str) -> String {
    let word = |v: &serde_json::Value, k: &str| {
        v.get(k)
            .and_then(|x| x.as_str())
            .filter(|s| {
                (2..=48).contains(&s.len())
                    && s.bytes().all(|b| b.is_ascii_alphabetic() || b == b'_')
            })
            .map(str::to_string)
    };
    let v: serde_json::Value = serde_json::from_str(body).unwrap_or_default();
    let mut out = code.to_string();
    if let Some(e) = word(&v, "error") {
        out.push(' ');
        out.push_str(&e);
    }
    if let Some(r) = word(&v, "reason") {
        out.push_str(&format!(" (provider: {r})"));
    }
    out
}

/// The relay over HTTPS.
pub struct HttpRelay {
    base: String,
    client: reqwest::Client,
}

impl HttpRelay {
    pub fn new(base: String) -> Self {
        let client = reqwest::Client::builder()
            .timeout(RELAY_TIMEOUT)
            .build()
            .unwrap_or_default();
        HttpRelay {
            base: base.trim_end_matches('/').to_string(),
            client,
        }
    }

    async fn call(
        &self,
        method: reqwest::Method,
        path: &str,
        installation: Option<&Installation>,
        body: Option<serde_json::Value>,
    ) -> Result<reqwest::Response, RelayError> {
        let mut req = self.client.request(method, format!("{}{path}", self.base));
        if let Some(i) = installation {
            req = req.bearer_auth(format!("{}.{}", i.id, i.secret));
        }
        if let Some(body) = body {
            req = req.json(&body);
        }
        let res = req
            .send()
            .await
            .map_err(|e| RelayError::Unavailable(format!("push service unreachable: {e}")))?;
        let code = res.status().as_u16();
        if (200..=299).contains(&code) {
            return Ok(res);
        }
        // Why it said no, read off its plain-word body (`error`, and Apple's `reason`):
        // logged so "no notifications" can be traced to the step that failed.
        let body = res.text().await.unwrap_or_default();
        let err = classify(code, &body);
        tracing::info!(
            status = code,
            why = %refusal_words(code, &body),
            "[Companion] push service refused {path}"
        );
        Err(err)
    }
}

#[async_trait]
impl Relay for HttpRelay {
    async fn create_installation(&self) -> Result<Installation, RelayError> {
        #[derive(Deserialize)]
        #[serde(rename_all = "camelCase")]
        struct Created {
            installation_id: String,
            secret: String,
        }
        let res = self
            .call(reqwest::Method::POST, "/v1/installations", None, None)
            .await?;
        let c: Created = res
            .json()
            .await
            .map_err(|e| RelayError::Unavailable(format!("push service reply: {e}")))?;
        Ok(Installation {
            id: c.installation_id,
            secret: c.secret,
        })
    }

    async fn register(
        &self,
        installation: &Installation,
        device: &str,
        platform: DevicePlatform,
        token: &PushToken,
    ) -> Result<(), RelayError> {
        let body = serde_json::json!({
            "platform": platform,
            "token": token.token,
            "environment": token.environment,
        });
        self.call(
            reqwest::Method::PUT,
            &format!("/v1/devices/{device}"),
            Some(installation),
            Some(body),
        )
        .await
        .map(drop)
    }

    async fn unregister(
        &self,
        installation: &Installation,
        device: &str,
    ) -> Result<(), RelayError> {
        self.call(
            reqwest::Method::DELETE,
            &format!("/v1/devices/{device}"),
            Some(installation),
            None,
        )
        .await
        .map(drop)
    }

    async fn forget(&self, installation: &Installation) -> Result<(), RelayError> {
        self.call(
            reqwest::Method::DELETE,
            "/v1/installation",
            Some(installation),
            None,
        )
        .await
        .map(drop)
    }

    async fn send(
        &self,
        installation: &Installation,
        body: &SendBody<'_>,
    ) -> Result<(), RelayError> {
        let body = serde_json::to_value(body).unwrap_or_default();
        self.call(
            reqwest::Method::POST,
            "/v1/send",
            Some(installation),
            Some(body),
        )
        .await
        .map(drop)
    }
}

/// The relay URL this build was given, if any. Only HTTPS, or plain HTTP to
/// this Mac for a local `wrangler dev`.
pub fn relay_url() -> Option<String> {
    let url = std::env::var(RELAY_URL_VAR)
        .ok()
        .or_else(|| crate::brand::links::PUSH_RELAY.map(str::to_string))?;
    let ok = url.starts_with("https://")
        || url.starts_with("http://127.0.0.1:")
        || url.starts_with("http://localhost:");
    ok.then_some(url)
}

// ============================================================================
// The companion's push service
// ============================================================================

pub struct Push {
    relay: Mutex<Option<Arc<dyn Relay>>>,
    /// Bursts across agents, as at the desk: a few pushes, then quiet a while.
    limiter: Mutex<Limiter>,
    /// Reply and message pushes per phone per hour (approvals are not counted).
    budget: Mutex<PhoneBudget>,
    /// The latest reply push a cap held back, sent once there is room again.
    trailing: Mutex<Trailing>,
}

/// A held reply push is never just dropped: the latest one held is kept,
/// and one push goes when the cap that held it has room again, with the
/// badge as it is then. The relay's words are fixed and carry no count, so
/// "and N more" is said only in the log.
#[derive(Default)]
pub struct Trailing {
    alert: Option<PushAlert>,
    held: u32,
    wait: Duration,
    armed: bool,
}

impl Trailing {
    /// Keep `alert` (the newest replaces the last) to send in `wait`.
    pub fn hold(&mut self, alert: &PushAlert, wait: Duration) {
        self.alert = Some(alert.clone());
        self.held += 1;
        self.wait = self.wait.max(wait);
    }

    /// How long to wait before sending what is held, once: `None` when
    /// nothing is held or a send is already waiting.
    pub fn arm(&mut self) -> Option<Duration> {
        if self.alert.is_none() || self.armed {
            return None;
        }
        self.armed = true;
        Some(std::mem::take(&mut self.wait))
    }

    /// What to send now, and how many pushes it stands for.
    pub fn take(&mut self) -> Option<(PushAlert, u32)> {
        self.armed = false;
        let alert = self.alert.take()?;
        Some((alert, std::mem::take(&mut self.held)))
    }
}

impl Default for Push {
    fn default() -> Self {
        Push {
            relay: Mutex::new(
                relay_url().map(|url| Arc::new(HttpRelay::new(url)) as Arc<dyn Relay>),
            ),
            limiter: Mutex::new(Limiter::default()),
            budget: Mutex::new(PhoneBudget::default()),
            trailing: Mutex::new(Trailing::default()),
        }
    }
}

impl Push {
    /// Tests: a fake relay, or none.
    pub fn set_relay(&self, relay: Option<Arc<dyn Relay>>) {
        *self.relay.lock().unwrap_or_else(|e| e.into_inner()) = relay;
    }

    fn relay(&self) -> Option<Arc<dyn Relay>> {
        self.relay.lock().unwrap_or_else(|e| e.into_inner()).clone()
    }

    pub fn view(&self, c: &Companion) -> PushView {
        PushView {
            available: self.relay().is_some(),
            enabled: c.registry.read(|s| s.push.on()),
            without_token: c.registry.read(|s| {
                s.devices
                    .iter()
                    .filter(|d| d.build == BuildKind::Official && (d.push.is_none() || d.push_off))
                    .map(|d| d.name.clone())
                    .collect()
            }),
        }
    }
}

/// The installation, created at the relay the first time it's needed.
async fn installation(c: &Companion, relay: &dyn Relay) -> Result<Installation, RelayError> {
    if let Some(i) = c.registry.read(|s| s.push.installation.clone()) {
        return Ok(i);
    }
    let created = relay.create_installation().await?;
    c.registry
        .write(|s| s.push.installation = Some(created.clone()))
        .map_err(|e| RelayError::Unavailable(e.to_string()))?;
    Ok(created)
}

fn set_registered(c: &Companion, device_id: &str, registered: bool) {
    let _ = c.registry.write(|s| {
        if let Some(t) = s
            .devices
            .iter_mut()
            .find(|d| d.id == device_id)
            .and_then(|d| d.push.as_mut())
        {
            t.registered = registered;
        }
    });
}

/// The relay forgot this Mac: drop the installation; every phone re-registers.
fn forgotten(c: &Companion) {
    let _ = c.registry.write(|s| {
        s.push.installation = None;
        for t in s.devices.iter_mut().filter_map(|d| d.push.as_mut()) {
            t.registered = false;
        }
    });
}

/// Make sure the relay has this phone's current token.
async fn register(c: &Companion, relay: &dyn Relay, device: &DeviceRecord) -> bool {
    matches!(try_register(c, relay, device).await, Some(Ok(())))
}

/// [`register`], with the relay's reason kept. `None`: the phone has no token.
async fn try_register(
    c: &Companion,
    relay: &dyn Relay,
    device: &DeviceRecord,
) -> Option<Result<(), RelayError>> {
    let token = device.push.as_ref()?;
    if token.registered {
        return Some(Ok(()));
    }
    let result = match installation(c, relay).await {
        Ok(i) => relay.register(&i, &device.id, device.platform, token).await,
        Err(e) => Err(e),
    };
    match &result {
        Ok(()) => {
            set_registered(c, &device.id, true);
            tracing::info!(
                device = %device.id,
                environment = ?token.environment,
                "[Companion] push token registered with the push service"
            );
        }
        Err(RelayError::Unauthorized) => forgotten(c),
        Err(e) => tracing::info!("[Companion] push registration failed: {e:?}"),
    }
    Some(result)
}

fn status_for(c: &Companion, device: &DeviceRecord, registered: bool) -> PushStatus {
    if device.build == BuildKind::SelfBuilt {
        PushStatus::SelfBuild
    } else if c.push.relay().is_none() {
        PushStatus::Unavailable
    } else if !c.registry.read(|s| s.push.on()) || device.push.is_none() {
        PushStatus::Off
    } else if registered {
        PushStatus::On
    } else {
        PushStatus::Pending
    }
}

/// An APNs device token is hex; an FCM token is longer and URL-safe. Either
/// way: short, and nothing that could become a path or a header.
fn valid_token(token: &str) -> bool {
    (16..=1024).contains(&token.len())
        && token
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'-' | b':'))
}

/// `devices.setPush`: keep the phone's token (or forget it, for `None`) and
/// register it with the relay when push is on.
pub async fn set_push(
    c: &Companion,
    device_id: &str,
    token: Option<String>,
    environment: PushEnvironment,
) -> Result<PushStatus, CommandError> {
    let Some(before) = c.registry.get(device_id) else {
        return Err(CommandError::expected("This phone isn't paired any more."));
    };
    if before.build == BuildKind::SelfBuilt {
        return Ok(PushStatus::SelfBuild);
    }
    let next = match token {
        None => None,
        Some(t) if valid_token(&t) => Some(t),
        Some(_) => return Err(CommandError::expected("That isn't a push token.")),
    };
    let was_off = before.push_off;
    let unchanged = match (&before.push, &next) {
        (Some(old), Some(new)) => old.token == *new && old.environment == environment,
        (None, None) => true,
        _ => false,
    };
    // Every one, so "the phone never sent its token" can be read from the
    // log. Never the token itself.
    tracing::info!(
        device = %device_id,
        environment = ?environment,
        has_token = next.is_some(),
        had_token = before.push.is_some(),
        previous_environment = ?before.push.as_ref().map(|t| t.environment),
        changed = !unchanged,
        "[Companion] devices.setPush"
    );
    if was_off {
        c.registry.write(|s| {
            if let Some(d) = s.devices.iter_mut().find(|d| d.id == device_id) {
                d.push_off = false;
            }
        })?;
        c.backend.changed();
    }
    if !unchanged {
        let clearing = next.is_none();
        c.registry.write(|s| {
            if let Some(d) = s.devices.iter_mut().find(|d| d.id == device_id) {
                d.push = next.map(|token| PushToken {
                    token,
                    environment,
                    registered: false,
                });
            }
        })?;
        if clearing {
            forget_device(c, &before).await;
        }
        // The Phone panel, if it's open, names phones with no token.
        c.backend.changed();
    }
    let device = c.registry.get(device_id).unwrap_or(before);
    let enabled = c.registry.read(|s| s.push.on());
    let registered = match (c.push.relay(), enabled) {
        (Some(relay), true) => register(c, relay.as_ref(), &device).await,
        _ => false,
    };
    Ok(status_for(c, &device, registered))
}

/// `devices.setPush` with `off`: the phone's own settings have notifications
/// off for the app. Its token stays, so switching them back on works at once,
/// app closed; the Phone panel names the phone meanwhile.
pub fn set_off(c: &Companion, device_id: &str) -> Result<PushStatus, CommandError> {
    let Some(before) = c.registry.get(device_id) else {
        return Err(CommandError::expected("This phone isn't paired any more."));
    };
    if !before.push_off {
        tracing::info!(device = %device_id, "[Companion] notifications are off on the phone");
        c.registry.write(|s| {
            if let Some(d) = s.devices.iter_mut().find(|d| d.id == device_id) {
                d.push_off = true;
            }
        })?;
        c.backend.changed();
    }
    let registered = before.push.as_ref().is_some_and(|t| t.registered);
    Ok(status_for(c, &before, registered))
}

/// The Phone panel's toggle. On: create the installation and register every
/// phone's token. Off: tell the relay to forget this Mac entirely.
pub async fn set_enabled(c: &Companion, enabled: bool) -> Result<(), CommandError> {
    let Some(relay) = c.push.relay() else {
        return Err(CommandError::expected(
            "This build of the app has no push service.",
        ));
    };
    c.registry.write(|s| {
        s.push.enabled = enabled;
        s.push.user_set = true;
    })?;
    if enabled {
        installation(c, relay.as_ref()).await.map_err(|e| {
            CommandError::expected(format!("Couldn't reach the push service ({e:?})."))
        })?;
        for d in c.registry.devices() {
            register(c, relay.as_ref(), &d).await;
        }
    } else if let Some(i) = c.registry.read(|s| s.push.installation.clone()) {
        // Forgotten here either way. If the relay couldn't be told, it keeps
        // this Mac's tokens (and nothing else) until a provider rejects them.
        if let Err(e) = relay.forget(&i).await {
            tracing::debug!("[Companion] push service not told to forget: {e:?}");
        }
        forgotten(c);
    }
    Ok(())
}

/// A phone was removed or forgot this Mac: drop its token at the relay.
pub async fn forget_device(c: &Companion, device: &DeviceRecord) {
    let (Some(relay), Some(i)) = (
        c.push.relay(),
        c.registry.read(|s| s.push.installation.clone()),
    ) else {
        return;
    };
    if device.push.as_ref().is_some_and(|t| t.registered) {
        let _ = relay.unregister(&i, &device.id).await;
    }
}

/// Push one alert to every phone that should hear it. Returns the ids sent to.
pub async fn deliver_all(c: &Companion, alert: &PushAlert, now: u64) -> Vec<String> {
    let on = c.registry.read(|s| s.enabled && s.push.on());
    let Some(relay) = c.push.relay().filter(|_| on) else {
        return Vec::new();
    };
    let devices = c.registry.devices();
    // Why a paired phone gets no push for this alert, one line each, so
    // "I never get notifications" can be read off the log.
    for d in &devices {
        let why = if d.build != BuildKind::Official {
            Some("a self-built app (no push)")
        } else if d.push.is_none() {
            Some("the phone never sent a push token")
        } else {
            match c.presence_at(&d.id, now) {
                Presence::Foreground => Some("the app is in front on it"),
                p if !needs_push(p, now, LIVE_WINDOW_MS) => {
                    Some("it went to the background moments ago")
                }
                _ => None,
            }
        };
        if let Some(why) = why {
            tracing::info!(device = %d.id, kind = ?alert.kind, why, "[Companion] no push");
        }
    }
    let targets: Vec<DeviceRecord> = devices
        .into_iter()
        .filter(|d| d.push.is_some() && d.build == BuildKind::Official)
        .filter(|d| needs_push(c.presence_at(&d.id, now), now, LIVE_WINDOW_MS))
        .collect();
    if targets.is_empty() {
        return Vec::new();
    }
    // Five agents finishing at once is one glance, not five banners: the burst cap holds
    // back finished and message alerts. An agent blocked on the user is never held (the
    // live notifier lets an approval through the same way), and a held one says so.
    if alert.kind != PushKind::NeedsYou
        && !c
            .push
            .limiter
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .allow(Instant::now())
    {
        tracing::info!(kind = ?alert.kind, "[Companion] no push yet: held back (three in 20 seconds); one goes when there is room");
        c.push
            .trailing
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .hold(alert, crate::agents::notify::BURST_WINDOW);
        return Vec::new();
    }
    let mut sent = Vec::new();
    for device in targets {
        if !register(c, relay.as_ref(), &device).await {
            tracing::info!(
                device = %device.id,
                kind = ?alert.kind,
                "[Companion] no push: the push service doesn't have this phone's token (see the line above)"
            );
            continue;
        }
        let Some(i) = c.registry.read(|s| s.push.installation.clone()) else {
            continue;
        };
        if alert.kind != PushKind::NeedsYou {
            let full = {
                let mut budget = c.push.budget.lock().unwrap_or_else(|e| e.into_inner());
                let now = Instant::now();
                (!budget.take(&device.id, now)).then(|| budget.free_in(&device.id, now))
            };
            if let Some(free_in) = full {
                tracing::info!(
                    device = %device.id,
                    kind = ?alert.kind,
                    "[Companion] no push yet: this phone's reply pushes for the hour are used up; one goes when there is room"
                );
                c.push
                    .trailing
                    .lock()
                    .unwrap_or_else(|e| e.into_inner())
                    .hold(alert, free_in.unwrap_or(Duration::from_secs(60)));
                continue;
            }
        }
        let notifier = ApnsPush {
            relay: relay.as_ref(),
            installation: &i,
        };
        let delivery = notifier.deliver(&device, alert).await;
        // One line per push (never its token), so a missed notification can be traced.
        tracing::info!(
            device = %device.id,
            kind = ?alert.kind,
            outcome = match delivery {
                Delivery::Sent => "sent",
                Delivery::NotReachable => "push service unreachable",
                Delivery::TokenGone => "token gone (Apple refused it; the phone must send a new one)",
                Delivery::Forgotten => "installation forgotten",
            },
            "[Companion] push"
        );
        settle(c, &device.id, &delivery);
        if delivery == Delivery::Sent {
            sent.push(device.id.clone());
        }
    }
    sent
}

/// What a send's answer changes here: a dead token is dropped until the phone
/// sends a new one; a forgotten installation starts over.
fn settle(c: &Companion, device_id: &str, delivery: &Delivery) {
    match delivery {
        Delivery::Sent | Delivery::NotReachable => {}
        Delivery::TokenGone => {
            let _ = c.registry.write(|s| {
                if let Some(d) = s.devices.iter_mut().find(|d| d.id == device_id) {
                    d.push = None;
                }
            });
        }
        Delivery::Forgotten => forgotten(c),
    }
}

// ============================================================================
// "Send a test notification"
// ============================================================================

/// How a test push to one phone went, as far as this Mac can know. `Accepted`
/// is the push service taking it, never the phone showing it: nothing tells
/// this Mac whether Apple or Google delivered.
#[derive(Debug, Clone, Copy, Serialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum TestOutcome {
    /// Nothing left this Mac; `reason` says what is missing.
    NotSent,
    /// The push service was asked and didn't take it; `reason` is its answer.
    NotAccepted,
    /// The push service took it.
    Accepted,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct TestPush {
    pub device_id: String,
    pub name: String,
    pub outcome: TestOutcome,
    /// A plain sentence for `NotSent` and `NotAccepted`. Never a token.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reason: Option<String>,
}

/// Why nothing would be sent to this phone, before the relay is asked.
fn not_sent_reason(
    has_relay: bool,
    access_on: bool,
    push_on: bool,
    device: &DeviceRecord,
) -> Option<&'static str> {
    if device.build != BuildKind::Official {
        Some("It runs a self-built app, which can't get notifications while closed.")
    } else if !has_relay {
        Some("This build of the app has no notification service.")
    } else if !access_on {
        Some("Phone access is off here.")
    } else if !push_on {
        Some("Phone notifications are turned off here.")
    } else if device.push.is_none() {
        Some("This phone hasn't handed over a notification token. Open the app on it and allow notifications, then try again.")
    } else {
        None
    }
}

/// The relay's answer in a sentence. `RateLimited` and `Unavailable` already
/// carry plain words only ([`refusal_words`]), so they are passed on as they are.
fn refusal_reason(registering: bool, e: &RelayError) -> String {
    let why = match e {
        RelayError::Gone => {
            "This phone's token is no longer valid. Open the app on the phone so it sends a new one"
        }
        RelayError::UnknownDevice => {
            "The notification service doesn't have this phone. Open the app on the phone so it registers again"
        }
        RelayError::Unauthorized => {
            "The notification service no longer knows this computer. It signs up again on the next try"
        }
        RelayError::RateLimited(why) | RelayError::Unavailable(why) => why.as_str(),
    };
    let mut chars = why.chars();
    let why: String = chars
        .next()
        .map(|c| c.to_uppercase().chain(chars).collect())
        .unwrap_or_default();
    if registering {
        format!("Couldn't register this phone's token. {why}.")
    } else {
        format!("{why}.")
    }
}

/// One test push to each paired phone (or the one named), whether or not the
/// app is in front on it, through the same registration and send as a real
/// alert. It goes as `Message` with no agent: the relay has no test kind and
/// its words are fixed there. Not counted against the reply caps here; the
/// relay counts it like any send.
pub async fn send_test(c: &Companion, device_id: Option<&str>, badge: u32) -> Vec<TestPush> {
    let relay = c.push.relay();
    let (access_on, push_on) = c.registry.read(|s| (s.enabled, s.push.on()));
    let alert = PushAlert {
        agent_id: String::new(),
        kind: PushKind::Message,
        badge,
    };
    let mut out = Vec::new();
    for device in c.registry.devices() {
        if device_id.is_some_and(|id| id != device.id) {
            continue;
        }
        let (outcome, reason) = match (
            not_sent_reason(relay.is_some(), access_on, push_on, &device),
            relay.as_deref(),
        ) {
            (Some(why), _) => (TestOutcome::NotSent, Some(why.to_string())),
            (None, None) => continue,
            (None, Some(relay)) => test_one(c, relay, &device, &alert).await,
        };
        tracing::info!(device = %device.id, ?outcome, why = ?reason, "[Companion] test push");
        out.push(TestPush {
            device_id: device.id.clone(),
            name: device.name.clone(),
            outcome,
            reason,
        });
    }
    out
}

async fn test_one(
    c: &Companion,
    relay: &dyn Relay,
    device: &DeviceRecord,
    alert: &PushAlert,
) -> (TestOutcome, Option<String>) {
    if let Some(Err(e)) = try_register(c, relay, device).await {
        let why = refusal_reason(true, &e);
        return (TestOutcome::NotAccepted, Some(why));
    }
    let Some(i) = c.registry.read(|s| s.push.installation.clone()) else {
        let why = "This computer isn't signed up with the notification service.";
        return (TestOutcome::NotAccepted, Some(why.to_string()));
    };
    let notifier = ApnsPush {
        relay,
        installation: &i,
    };
    let result = notifier.send(device, alert).await;
    settle(c, &device.id, &delivery_of(&result));
    match result {
        Ok(()) => (TestOutcome::Accepted, None),
        Err(e) => (TestOutcome::NotAccepted, Some(refusal_reason(false, &e))),
    }
}

/// The hook in `agents::notify`: an alert the desk decided on. Pushed in the
/// background; never holds up the desk's own notification.
pub fn raise(agent_id: &str, kind: PushKind) {
    let Some(c) = super::desktop::get() else {
        return;
    };
    if !c.registry.read(|s| s.enabled && s.push.on()) {
        return;
    }
    let badge = crate::agents::store::list()
        .map(|agents| crate::agents::notify::badge_now(&agents))
        .unwrap_or(0);
    let alert = PushAlert {
        agent_id: agent_id.to_string(),
        kind,
        badge: u32::try_from(badge).unwrap_or(0),
    };
    tauri::async_runtime::spawn(async move {
        deliver_all(&c, &alert, super::now_ms()).await;
        send_held(&c, || {
            crate::agents::store::list()
                .map(|agents| crate::agents::notify::badge_now(&agents))
                .ok()
                .and_then(|b| u32::try_from(b).ok())
        })
        .await;
    });
}

/// What a cap held back goes as one push once there is room (`Trailing`),
/// with the badge as it is then. One waiter at a time; a push held while it
/// waits rides on the same one.
pub async fn send_held(c: &Companion, badge: impl Fn() -> Option<u32>) {
    loop {
        let Some(wait) = c
            .push
            .trailing
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .arm()
        else {
            return;
        };
        tokio::time::sleep(wait).await;
        let Some((mut alert, held)) = c
            .push
            .trailing
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .take()
        else {
            return;
        };
        if let Some(b) = badge() {
            alert.badge = b;
        }
        tracing::info!(held, kind = ?alert.kind, "[Companion] sending one push for what the cap held back");
        deliver_all(c, &alert, super::now_ms()).await;
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::companion::testkit::Stub;
    use crate::companion::wire::PairDevice;
    use crate::companion::FOREGROUND_STALE_MS;

    #[derive(Default)]
    struct FakeRelay {
        calls: Mutex<Vec<String>>,
        bodies: Mutex<Vec<serde_json::Value>>,
        send_error: Mutex<Option<RelayError>>,
    }

    impl FakeRelay {
        fn calls(&self) -> Vec<String> {
            self.calls.lock().unwrap().clone()
        }
        fn log(&self, s: String) {
            self.calls.lock().unwrap().push(s);
        }
    }

    #[async_trait]
    impl Relay for FakeRelay {
        async fn create_installation(&self) -> Result<Installation, RelayError> {
            self.log("create".into());
            Ok(Installation {
                id: "in_test".into(),
                secret: "s".into(),
            })
        }
        async fn register(
            &self,
            _: &Installation,
            device: &str,
            _: DevicePlatform,
            token: &PushToken,
        ) -> Result<(), RelayError> {
            self.log(format!("register {device} {}", token.token));
            Ok(())
        }
        async fn unregister(&self, _: &Installation, device: &str) -> Result<(), RelayError> {
            self.log(format!("unregister {device}"));
            Ok(())
        }
        async fn forget(&self, _: &Installation) -> Result<(), RelayError> {
            self.log("forget".into());
            Ok(())
        }
        async fn send(&self, _: &Installation, body: &SendBody<'_>) -> Result<(), RelayError> {
            self.log(format!("send {}", body.device));
            self.bodies
                .lock()
                .unwrap()
                .push(serde_json::to_value(body).unwrap());
            match self.send_error.lock().unwrap().take() {
                Some(e) => Err(e),
                None => Ok(()),
            }
        }
    }

    const TOKEN: &str = "a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1";
    const AGENT_ID: &str = "0123456789abcdef0123456789abcdef";

    fn setup(build: BuildKind) -> (Arc<Companion>, Arc<FakeRelay>, String) {
        let (c, _stub) = Stub::companion();
        let relay = Arc::new(FakeRelay::default());
        c.push.set_relay(Some(relay.clone()));
        c.registry.write(|s| s.enabled = true).unwrap();
        let (record, _, _) = c
            .registry
            .add(
                &PairDevice {
                    name: "Phone".into(),
                    platform: DevicePlatform::Ios,
                    model: None,
                    app_version: "1.0.0".into(),
                    build,
                },
                String::new(),
                1,
                &[],
                None,
            )
            .unwrap();
        (c, relay, record.id)
    }

    /// The panel must not look healthy while a phone can't be woken.
    #[tokio::test]
    async fn a_phone_with_no_token_is_named_until_it_gives_one() {
        let (c, _, id) = setup(BuildKind::Official);
        assert_eq!(c.push.view(&c).without_token, ["Phone"]);
        set_push(&c, &id, Some(TOKEN.into()), PushEnvironment::Production)
            .await
            .unwrap();
        assert!(c.push.view(&c).without_token.is_empty());
        // Taken back (no entitlement any more): named again.
        set_push(&c, &id, None, PushEnvironment::Production)
            .await
            .unwrap();
        assert_eq!(c.push.view(&c).without_token, ["Phone"]);
        // Registered, then switched off in the phone's settings: named, its
        // token kept, until it says otherwise with the very same token.
        let on = || set_push(&c, &id, Some(TOKEN.into()), PushEnvironment::Production);
        on().await.unwrap();
        set_off(&c, &id).unwrap();
        assert_eq!(c.push.view(&c).without_token, ["Phone"]);
        assert_eq!(c.registry.get(&id).unwrap().push.unwrap().token, TOKEN);
        on().await.unwrap();
        assert!(c.push.view(&c).without_token.is_empty());
        // A self-built app can't have one, and the panel says that already.
        let (c, _, _) = setup(BuildKind::SelfBuilt);
        assert!(c.push.view(&c).without_token.is_empty());
    }

    #[tokio::test]
    async fn a_test_push_says_why_nothing_was_sent() {
        let (c, relay, id) = setup(BuildKind::Official);
        // No token from the phone yet.
        let got = send_test(&c, None, 0).await;
        assert_eq!(got.len(), 1);
        assert_eq!(got[0].device_id, id);
        assert_eq!(got[0].outcome, TestOutcome::NotSent);
        assert!(got[0]
            .reason
            .as_deref()
            .unwrap()
            .contains("hasn't handed over"));
        assert!(relay.calls().is_empty(), "the relay is never asked");

        set_push(&c, &id, Some(TOKEN.into()), PushEnvironment::Production)
            .await
            .unwrap();
        let before = relay.calls().len();
        set_enabled(&c, false).await.unwrap();
        let off = send_test(&c, None, 0).await;
        assert_eq!(off[0].outcome, TestOutcome::NotSent);
        assert!(off[0].reason.as_deref().unwrap().contains("turned off"));
        assert!(!relay.calls()[before..]
            .iter()
            .any(|l| l.starts_with("send")));

        let (c, relay, _) = setup(BuildKind::SelfBuilt);
        let own = send_test(&c, None, 0).await;
        assert_eq!(own[0].outcome, TestOutcome::NotSent);
        assert!(own[0].reason.as_deref().unwrap().contains("self-built"));
        assert!(relay.calls().is_empty());
    }

    #[test]
    fn why_nothing_is_sent_in_the_order_the_user_can_fix() {
        let (c, _relay, id) = setup(BuildKind::Official);
        let d = c.registry.get(&id).unwrap();
        let r = |relay, access, push| not_sent_reason(relay, access, push, &d).unwrap_or("");
        assert!(r(false, true, true).contains("no notification service"));
        assert!(r(true, false, true).contains("Phone access is off"));
        assert!(r(true, true, false).contains("turned off"));
        assert!(r(true, true, true).contains("token"));
    }

    #[tokio::test]
    async fn a_test_push_the_relay_takes_is_accepted_and_goes_as_a_plain_message() {
        let (c, relay, id) = setup(BuildKind::Official);
        set_push(&c, &id, Some(TOKEN.into()), PushEnvironment::Production)
            .await
            .unwrap();
        // In front or not: the test is sent either way.
        let got = send_test(&c, Some(&id), 4).await;
        assert_eq!(
            got,
            vec![TestPush {
                device_id: id.clone(),
                name: "Phone".into(),
                outcome: TestOutcome::Accepted,
                reason: None,
            }]
        );
        let bodies = relay.bodies.lock().unwrap().clone();
        assert_eq!(
            bodies,
            vec![serde_json::json!({ "device": id, "kind": "message", "badge": 4 })]
        );
        assert_eq!(
            serde_json::to_value(&got[0]).unwrap(),
            serde_json::json!({ "deviceId": id, "name": "Phone", "outcome": "accepted" })
        );
        // Another phone's id sends nothing.
        assert!(send_test(&c, Some("dev_other"), 0).await.is_empty());
    }

    #[tokio::test]
    async fn a_test_push_the_relay_refuses_carries_its_reason() {
        let (c, relay, id) = setup(BuildKind::Official);
        set_push(&c, &id, Some(TOKEN.into()), PushEnvironment::Production)
            .await
            .unwrap();
        *relay.send_error.lock().unwrap() = Some(classify(
            502,
            r#"{"error":"provider","reason":"ExpiredProviderToken"}"#,
        ));
        let got = send_test(&c, None, 0).await;
        assert_eq!(got[0].outcome, TestOutcome::NotAccepted);
        assert_eq!(
            got[0].reason.as_deref(),
            Some("Push service answered 502 provider (provider: ExpiredProviderToken).")
        );
        assert!(
            c.registry.get(&id).unwrap().push.is_some(),
            "the token is kept"
        );

        // A dead token is dropped, as for a real alert, and the reason says what to do.
        *relay.send_error.lock().unwrap() = Some(RelayError::Gone);
        let got = send_test(&c, None, 0).await;
        assert_eq!(got[0].outcome, TestOutcome::NotAccepted);
        assert!(got[0]
            .reason
            .as_deref()
            .unwrap()
            .contains("no longer valid"));
        assert!(c.registry.get(&id).unwrap().push.is_none());
        assert_eq!(
            send_test(&c, None, 0).await[0].outcome,
            TestOutcome::NotSent
        );
    }

    #[test]
    fn a_refusal_while_registering_says_so_and_never_claims_delivery() {
        let why = refusal_reason(
            true,
            &RelayError::Unavailable("push service unreachable: offline".into()),
        );
        assert_eq!(
            why,
            "Couldn't register this phone's token. Push service unreachable: offline."
        );
        assert!(refusal_reason(false, &RelayError::Unauthorized).contains("no longer knows"));
        assert!(
            refusal_reason(false, &RelayError::UnknownDevice).contains("doesn't have this phone")
        );
        assert_eq!(
            serde_json::to_value(TestOutcome::NotAccepted).unwrap(),
            serde_json::json!("not_accepted")
        );
    }

    fn alert(kind: PushKind) -> PushAlert {
        PushAlert {
            agent_id: AGENT_ID.into(),
            kind,
            badge: 2,
        }
    }

    #[test]
    fn only_a_phone_that_cant_see_it_gets_a_push() {
        assert!(!needs_push(Presence::Foreground, 100, 0));
        assert!(needs_push(Presence::Away, 100, 25_000));
        assert!(!needs_push(
            Presence::Background { since: 90_000 },
            100_000,
            25_000
        ));
        assert!(needs_push(
            Presence::Background { since: 70_000 },
            100_000,
            25_000
        ));
    }

    #[test]
    fn the_send_body_is_the_relays_whole_contract() {
        let body = SendBody {
            device: "dev_1",
            kind: PushKind::NeedsYou,
            agent: opaque(AGENT_ID),
            badge: 3,
        };
        assert_eq!(
            serde_json::to_value(&body).unwrap(),
            serde_json::json!({ "device": "dev_1", "kind": "needs_you", "agent": AGENT_ID, "badge": 3 })
        );
        assert_eq!(opaque("Finance agent"), None, "never a name");
        assert_eq!(opaque(&"a".repeat(65)), None);
    }

    /// A phone on the relay that was in front and then went silent (the app
    /// suspended, the phone left): nothing tells the Mac the channel is dead,
    /// so only its silence can. Before this it stayed "in front" for good and
    /// was never pushed (call issue 8: no push for a phone without Tailscale).
    #[tokio::test]
    async fn a_phone_that_was_in_front_and_went_silent_is_pushed() {
        let (c, relay, id) = setup(BuildKind::Official);
        set_push(&c, &id, Some(TOKEN.into()), PushEnvironment::Production)
            .await
            .unwrap();
        let conn = c.open_conn(&id, true).unwrap();
        let t0 = super::super::now_ms();
        assert_eq!(c.presence_at(&id, t0), Presence::Foreground);
        // Just heard from: in front, so no push.
        assert!(deliver_all(&c, &alert(PushKind::NeedsYou), t0 + 20_000)
            .await
            .is_empty());
        // It pings while in front: still in front a minute on.
        c.heard_from(conn);
        let heard = super::super::now_ms();
        assert_eq!(c.presence_at(&id, heard + 20_000), Presence::Foreground);
        // Silent for three heartbeats: not in front any more, and pushed.
        let later = heard + FOREGROUND_STALE_MS + 1;
        assert!(matches!(
            c.presence_at(&id, later),
            Presence::Background { .. }
        ));
        let sent = deliver_all(&c, &alert(PushKind::NeedsYou), later).await;
        assert_eq!(sent, vec![id.clone()]);
        assert!(relay.calls().iter().any(|l| l == &format!("send {id}")));
        c.close_conn(conn);
    }

    #[tokio::test]
    async fn on_until_the_user_turns_it_off_then_off_until_on() {
        let (c, relay, id) = setup(BuildKind::Official);
        // Never touched: a phone's token registers at once.
        let status = set_push(&c, &id, Some(TOKEN.into()), PushEnvironment::Production)
            .await
            .unwrap();
        assert_eq!(status, PushStatus::On);
        assert_eq!(
            relay.calls(),
            vec!["create".to_string(), format!("register {id} {TOKEN}")]
        );
        let again = set_push(&c, &id, Some(TOKEN.into()), PushEnvironment::Production)
            .await
            .unwrap();
        assert_eq!(again, PushStatus::On);
        assert_eq!(relay.calls().len(), 2, "an unchanged token isn't re-sent");

        // The user's Off sticks, and nothing goes out while it's off.
        set_enabled(&c, false).await.unwrap();
        assert!(!c.registry.read(|s| s.push.on()));
        let before = relay.calls().len();
        assert!(deliver_all(&c, &alert(PushKind::NeedsYou), 10)
            .await
            .is_empty());
        assert_eq!(
            relay.calls().len(),
            before,
            "nothing leaves the Mac while it's off"
        );
        set_enabled(&c, true).await.unwrap();
        assert!(c.registry.read(|s| s.push.on()));
    }

    #[test]
    fn a_saved_config_from_before_reads_as_on_until_the_user_chose() {
        let old: PushConfig = serde_json::from_str(r#"{"enabled":false}"#).unwrap();
        assert!(old.on());
        let chose_off: PushConfig =
            serde_json::from_str(r#"{"enabled":false,"userSet":true}"#).unwrap();
        assert!(!chose_off.on());
    }

    #[tokio::test]
    async fn pushes_only_to_phones_not_in_front() {
        let (c, relay, id) = setup(BuildKind::Official);
        set_enabled(&c, true).await.unwrap();
        set_push(&c, &id, Some(TOKEN.into()), PushEnvironment::Production)
            .await
            .unwrap();

        let conn = c.open_conn(&id, true).unwrap();
        assert!(deliver_all(&c, &alert(PushKind::Finished), 10)
            .await
            .is_empty());
        c.set_foreground(conn, false);
        assert_eq!(
            deliver_all(&c, &alert(PushKind::Finished), 10).await,
            vec![id.clone()]
        );
        c.close_conn(conn);
        assert_eq!(
            deliver_all(&c, &alert(PushKind::NeedsYou), 10).await,
            vec![id.clone()]
        );
        assert_eq!(
            relay.bodies.lock().unwrap().last().unwrap(),
            &serde_json::json!({ "device": id, "kind": "needs_you", "agent": AGENT_ID, "badge": 2 })
        );
    }

    #[tokio::test]
    async fn phone_access_or_push_off_sends_nothing() {
        let (c, relay, id) = setup(BuildKind::Official);
        set_enabled(&c, true).await.unwrap();
        set_push(&c, &id, Some(TOKEN.into()), PushEnvironment::Production)
            .await
            .unwrap();
        c.registry.write(|s| s.enabled = false).unwrap();
        assert!(deliver_all(&c, &alert(PushKind::Message), 1)
            .await
            .is_empty());
        c.registry.write(|s| s.enabled = true).unwrap();
        set_enabled(&c, false).await.unwrap();
        assert!(relay.calls().contains(&"forget".to_string()));
        assert!(deliver_all(&c, &alert(PushKind::Message), 1)
            .await
            .is_empty());
        assert!(c.registry.read(|s| s.push.installation.is_none()));
    }

    #[tokio::test]
    async fn a_self_built_app_is_told_why() {
        let (c, relay, id) = setup(BuildKind::SelfBuilt);
        set_enabled(&c, true).await.unwrap();
        let status = set_push(&c, &id, Some(TOKEN.into()), PushEnvironment::Development)
            .await
            .unwrap();
        assert_eq!(status, PushStatus::SelfBuild);
        assert!(!relay.calls().iter().any(|c| c.starts_with("register")));
    }

    #[tokio::test]
    async fn a_dead_token_is_dropped_and_a_forgotten_mac_starts_over() {
        let (c, relay, id) = setup(BuildKind::Official);
        set_enabled(&c, true).await.unwrap();
        set_push(&c, &id, Some(TOKEN.into()), PushEnvironment::Production)
            .await
            .unwrap();
        *relay.send_error.lock().unwrap() = Some(RelayError::Gone);
        deliver_all(&c, &alert(PushKind::Finished), 1).await;
        assert!(c.registry.get(&id).unwrap().push.is_none());

        set_push(&c, &id, Some(TOKEN.into()), PushEnvironment::Production)
            .await
            .unwrap();
        *relay.send_error.lock().unwrap() = Some(RelayError::Unauthorized);
        deliver_all(&c, &alert(PushKind::Finished), 1).await;
        assert!(c.registry.read(|s| s.push.installation.is_none()));
        assert!(!c.registry.get(&id).unwrap().push.unwrap().registered);
    }

    #[tokio::test]
    async fn forgetting_a_token_unregisters_it_and_junk_is_refused() {
        let (c, relay, id) = setup(BuildKind::Official);
        set_enabled(&c, true).await.unwrap();
        set_push(&c, &id, Some(TOKEN.into()), PushEnvironment::Production)
            .await
            .unwrap();
        let status = set_push(&c, &id, None, PushEnvironment::Production)
            .await
            .unwrap();
        assert_eq!(status, PushStatus::Off);
        assert!(relay.calls().contains(&format!("unregister {id}")));
        assert!(
            set_push(&c, &id, Some("../../x".into()), PushEnvironment::Production)
                .await
                .is_err()
        );
    }

    #[tokio::test]
    async fn without_a_relay_the_phone_hears_unavailable() {
        let (c, _relay, id) = setup(BuildKind::Official);
        c.push.set_relay(None);
        let status = set_push(&c, &id, Some(TOKEN.into()), PushEnvironment::Production)
            .await
            .unwrap();
        assert_eq!(status, PushStatus::Unavailable);
        assert!(set_enabled(&c, true).await.is_err());
    }

    #[test]
    fn a_refusal_is_read_into_plain_words_and_nothing_else() {
        assert_eq!(
            refusal_words(
                502,
                r#"{"error":"provider","status":403,"reason":"ExpiredProviderToken"}"#
            ),
            "502 provider (provider: ExpiredProviderToken)"
        );
        assert_eq!(
            refusal_words(503, r#"{"error":"unconfigured","platform":"ios"}"#),
            "503 unconfigured"
        );
        // Free text, a token-looking string or junk never reaches the log.
        assert_eq!(
            refusal_words(500, r#"{"error":"a token ab12","reason":"x"}"#),
            "500"
        );
        assert_eq!(refusal_words(502, "not json"), "502");
    }

    #[test]
    fn the_status_decides_what_this_mac_does_next() {
        assert_eq!(classify(401, ""), RelayError::Unauthorized);
        assert_eq!(classify(404, ""), RelayError::UnknownDevice);
        assert_eq!(
            classify(410, r#"{"error":"gone","reason":"BadDeviceToken"}"#),
            RelayError::Gone
        );
        assert_eq!(
            classify(
                502,
                r#"{"error":"provider","status":429,"reason":"TooManyRequests"}"#
            ),
            RelayError::Unavailable(
                "push service answered 502 provider (provider: TooManyRequests)".into()
            )
        );
    }

    #[tokio::test]
    async fn an_agent_waiting_on_you_is_never_held_by_the_burst_cap() {
        let (c, _relay, id) = setup(BuildKind::Official);
        set_enabled(&c, true).await.unwrap();
        set_push(&c, &id, Some(TOKEN.into()), PushEnvironment::Production)
            .await
            .unwrap();
        // Finished alerts: three in a burst, the fourth held.
        for i in 0..3 {
            assert_eq!(
                deliver_all(&c, &alert(PushKind::Finished), 10).await,
                vec![id.clone()],
                "finished {i}"
            );
        }
        assert!(deliver_all(&c, &alert(PushKind::Finished), 10)
            .await
            .is_empty());
        // The approvals behind them still go, however many.
        for i in 0..5 {
            assert_eq!(
                deliver_all(&c, &alert(PushKind::NeedsYou), 10).await,
                vec![id.clone()],
                "needs you {i}"
            );
        }
    }

    #[test]
    fn a_phone_gets_a_capped_number_of_reply_pushes_an_hour_and_each_phone_its_own() {
        let mut budget = PhoneBudget::default();
        let now = Instant::now();
        for _ in 0..REPLY_PUSHES_PER_HOUR {
            assert!(budget.take("dev_a", now));
        }
        assert!(!budget.take("dev_a", now), "the next reply push is held");
        assert_eq!(
            budget.free_in("dev_a", now),
            Some(Duration::from_secs(3600))
        );
        assert!(
            budget.take("dev_b", now),
            "another phone has its own budget"
        );
    }

    #[test]
    fn replies_leave_the_relays_hourly_room_for_approvals() {
        // The relay's real limit, read from its source, so a change there fails this.
        let relay_src = include_str!("../../../services/push-relay/src/index.ts");
        let relay_per_device: usize = relay_src
            .lines()
            .find_map(|l| {
                l.trim()
                    .strip_prefix("export const SEND_PER_DEVICE = ")
                    .and_then(|rest| rest.trim_end_matches(';').trim().parse().ok())
            })
            .expect("services/push-relay/src/index.ts declares SEND_PER_DEVICE");
        assert!(REPLY_PUSHES_PER_HOUR + 40 <= relay_per_device);
    }

    #[tokio::test]
    async fn reply_pushes_stop_at_the_hourly_cap_and_an_approval_still_goes() {
        let (c, relay, id) = setup(BuildKind::Official);
        set_enabled(&c, true).await.unwrap();
        set_push(&c, &id, Some(TOKEN.into()), PushEnvironment::Production)
            .await
            .unwrap();
        for n in 0..REPLY_PUSHES_PER_HOUR {
            *c.push.limiter.lock().unwrap() = Limiter::default();
            assert_eq!(
                deliver_all(&c, &alert(PushKind::Finished), 10 + n as u64).await,
                vec![id.clone()]
            );
        }
        *c.push.limiter.lock().unwrap() = Limiter::default();
        assert!(
            deliver_all(&c, &alert(PushKind::Finished), 99)
                .await
                .is_empty(),
            "the 21st reply push is held"
        );
        assert_eq!(
            deliver_all(&c, &alert(PushKind::NeedsYou), 100).await,
            vec![id.clone()],
            "an approval after the cap still goes"
        );
        let sends = relay
            .calls()
            .iter()
            .filter(|x| x.starts_with("send "))
            .count();
        assert_eq!(sends, REPLY_PUSHES_PER_HOUR + 1);
        // The held one is kept to go when the hour has room, not dropped.
        let wait = c.push.trailing.lock().unwrap().arm();
        assert!(
            wait.is_some_and(|w| w > Duration::from_secs(3000)),
            "{wait:?}"
        );
    }

    #[test]
    fn a_429_is_its_own_kind_of_refusal() {
        assert_eq!(
            classify(429, r#"{"error":"rate_limited"}"#),
            RelayError::RateLimited("push service answered 429 rate_limited".into())
        );
    }

    #[tokio::test]
    async fn pushes_a_burst_held_go_as_one_when_there_is_room_with_the_badge_then() {
        let (c, relay, id) = setup(BuildKind::Official);
        set_enabled(&c, true).await.unwrap();
        set_push(&c, &id, Some(TOKEN.into()), PushEnvironment::Production)
            .await
            .unwrap();
        for _ in 0..3 {
            assert_eq!(
                deliver_all(&c, &alert(PushKind::Finished), 10).await,
                vec![id.clone()]
            );
        }
        let mut later = alert(PushKind::Message);
        later.agent_id = "later".into();
        assert!(deliver_all(&c, &alert(PushKind::Finished), 10)
            .await
            .is_empty());
        assert!(deliver_all(&c, &later, 10).await.is_empty());
        // The burst window is real time (`Instant`): as if it had passed.
        *c.push.limiter.lock().unwrap() = Limiter::default();
        assert_eq!(
            c.push.trailing.lock().unwrap().wait,
            crate::agents::notify::BURST_WINDOW
        );
        c.push.trailing.lock().unwrap().wait = Duration::ZERO;
        send_held(&c, || Some(7)).await;
        let bodies = relay.bodies.lock().unwrap().clone();
        assert_eq!(bodies.len(), 4, "three, then one for the two held");
        assert_eq!(bodies[3]["agent"], "later", "the newest held");
        assert_eq!(bodies[3]["badge"], 7, "the badge as it is when it goes");
        assert!(
            c.push.trailing.lock().unwrap().arm().is_none(),
            "nothing left held"
        );
    }

    #[test]
    fn one_waiter_at_a_time_and_nothing_held_arms_nothing() {
        let mut t = Trailing::default();
        assert!(t.arm().is_none());
        t.hold(&alert(PushKind::Finished), Duration::from_secs(20));
        assert_eq!(t.arm(), Some(Duration::from_secs(20)));
        t.hold(&alert(PushKind::Finished), Duration::from_secs(20));
        assert!(t.arm().is_none(), "a send is already waiting");
        let (_, held) = t.take().unwrap();
        assert_eq!(held, 2);
        assert!(t.take().is_none());
    }
}

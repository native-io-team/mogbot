//! Each account's last reading, kept per account so the inventory can say
//! what each one has, plus the saver's one-warning-per-window record.
//!
//! **Modes and the list were removed (17 Dec 2026).** Usage modes ("Save my
//! limits", "Use it all before the refill") and the list of ideas for
//! leftover usage are gone: [`mode`] is always Normal, and the plan file's
//! old `mode` and `backlog` stay on disk, unread. Their types stay because
//! older phones still read them in the inventory.
//!
//! **Per-account readings.** `quota.json` holds one picture per engine (the
//! account the last turn ran on). Here each account keeps its own last
//! reading, said with its age, plus the samples forecasts learn the share
//! of a window per token from (`forecast::Sample`). Both start empty and
//! fill as turns report: nothing is back-filled.

use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::sync::Mutex;

use super::engine::Engine;
use super::forecast::{self, Sample};
use super::quota::{self, Quota, QuotaWindow};
use super::sign_in_change::SignInRecord;
use crate::errors::CommandError;

const HOUR_MS: i64 = 60 * 60 * 1000;

#[derive(Debug, Clone, Copy, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum Mode {
    #[default]
    Normal,
    Save,
    UseItAll,
}

impl Mode {
    pub fn parse(value: &str) -> Result<Mode, CommandError> {
        match value
            .trim()
            .to_ascii_lowercase()
            .replace(['-', ' '], "_")
            .as_str()
        {
            "normal" => Ok(Mode::Normal),
            "save" | "save_my_limits" => Ok(Mode::Save),
            "use_it_all" | "use_it_all_before_reset" => Ok(Mode::UseItAll),
            _ => Err(super::err_invalid(
                "mode",
                "Pick normal, save (Save my limits) or use_it_all (Use it all before the refill).",
            )),
        }
    }

    pub fn label(self) -> &'static str {
        match self {
            Mode::Normal => "Normal",
            Mode::Save => "Save my limits",
            Mode::UseItAll => "Use it all before the refill",
        }
    }
}

#[derive(Debug, Clone, Copy, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum ItemState {
    #[default]
    Waiting,
    /// The Chief has started it (handed it to an agent, or begun it).
    Started,
}

/// Work to do when there's spare capacity.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SpareItem {
    pub id: String,
    pub text: String,
    /// Who should do it, when it was named (an agent's id).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub agent_id: Option<String>,
    /// "you", or the agent that added it.
    pub added_by: String,
    pub added_at: i64,
    #[serde(default)]
    pub state: ItemState,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub started_at: Option<i64>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct PlanFile {
    #[serde(default)]
    mode: Mode,
    #[serde(default)]
    mode_set_at: i64,
    #[serde(default)]
    backlog: Vec<SpareItem>,
    /// Windows the Chief was already woken for (`spare_key`).
    #[serde(default)]
    nudged: Vec<String>,
    /// Windows the user was already warned about (`saver::warn_key`): one
    /// notification per window instance, never repeated.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    warned: Vec<String>,
    /// Routines already said to be held for a reset (`saver::held_key`):
    /// one line per routine per hold.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    held: Vec<String>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ReadingsFile {
    /// Each account's last reading (`engine:id`).
    #[serde(default)]
    readings: BTreeMap<String, Quota>,
    /// Each account's samples, for forecasts.
    #[serde(default)]
    samples: BTreeMap<String, Vec<Sample>>,
    /// Each account's running token count, from turns this app ran.
    #[serde(default)]
    tokens: BTreeMap<String, u64>,
    /// How each account's last check without a turn went (`usage_read`).
    #[serde(default)]
    checks: BTreeMap<String, Check>,
    /// Each account's turns this app ran, with when and for whom: what
    /// "Where did my usage go" splits a change in a meter across
    /// (`usage_story`). Kept [`TURNS_KEEP_MS`].
    #[serde(default)]
    turns: BTreeMap<String, Vec<TurnRecord>>,
    /// Which organization each account's token answered for, from the
    /// `anthropic-organization-id` header of its one-token read
    /// (`usage_read`): how a setup-token sign-in of the same account as
    /// another is told apart from a second account (`inventory`).
    #[serde(default)]
    orgs: BTreeMap<String, String>,
    /// Since when turns are recorded here. A change in a meter before this
    /// is never said to be unexplained: nothing was being recorded.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    tracked_since: Option<i64>,
    /// Each identity this Mac's own sign-in has had, by engine
    /// (`sign_in_change`).
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    sign_ins: BTreeMap<String, Vec<SignInRecord>>,
    /// Sign-in changes the user already answered (`SignInChange::key`).
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    sign_in_told: Vec<String>,
}

/// Turn records are kept this long: the week a weekly window covers, and a day.
pub const TURNS_KEEP_MS: i64 = 8 * 24 * HOUR_MS;
/// At most this many turn records per account.
const TURNS_MAX: usize = 3000;

/// One turn this app ran on an account.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct TurnRecord {
    /// When it reported its tokens, epoch ms.
    pub at: i64,
    pub agent: String,
    pub tokens: u64,
    /// The routine it ran, when it ran that one alone (`runs::charged_to`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub routine: Option<String>,
}

/// What `inventory` reads to say who used each account and what it is.
#[derive(Debug, Clone, Default)]
pub struct Records {
    pub turns: BTreeMap<String, Vec<TurnRecord>>,
    pub orgs: BTreeMap<String, String>,
    pub tracked_since: Option<i64>,
}

/// How a check of an account's limits without a turn came out
/// (`usage_read`). A reading itself goes where a turn's does
/// ([`archive`]); this says only whether it could be read, and when.
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum CheckOutcome {
    /// Read: its reading is the account's own, with this time.
    Read,
    /// The engine answered with no plan windows for this login.
    NoPlan,
    /// This account can't be read without a turn (a sign-in that may not
    /// read limits, signed out, or a token only its engine can refresh).
    CantRead,
    /// The engine or the network didn't answer this time.
    Failed,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Check {
    pub at: i64,
    pub outcome: CheckOutcome,
    /// Why, in a few plain words, when it wasn't read.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub why: Option<String>,
    /// How it was read, when not the usual way (`usage_read`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub via: Option<CheckVia>,
}

/// How a reading was taken without a turn, when not the engine's own usage read.
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum CheckVia {
    /// From the rate-limit headers of a one-token request (a setup-token
    /// Claude sign-in, which the usage endpoint refuses).
    Headers,
}

pub fn account_key(engine: Engine, id: &str) -> String {
    format!("{}:{id}", engine.word())
}

/* ------------------------------------------------------------- spare */

/// A window near its reset with capacity left.
#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Spare {
    pub engine: Engine,
    pub account_id: String,
    pub account_name: String,
    /// Turns on this engine run on this account next.
    pub next: bool,
    pub kind: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub window_minutes: Option<i64>,
    pub used_percent: f64,
    pub resets_at: i64,
    pub observed_at: i64,
}

/// How long a window is, from what the engine said: Codex's
/// `windowDurationMins`, else Claude Code's window names, which say it
/// (`five_hour`, `seven_day…`). Another name: unknown.
pub fn window_ms(w: &QuotaWindow) -> Option<i64> {
    if let Some(m) = w.window_minutes.filter(|m| *m > 0) {
        return Some(m * 60 * 1000);
    }
    match w.kind.as_str() {
        "five_hour" => Some(5 * HOUR_MS),
        k if k.starts_with("seven_day") => Some(7 * 24 * HOUR_MS),
        _ => None,
    }
}

/* -------------------------------------------------------------- disk */

static LOCK: Mutex<()> = Mutex::new(());

fn plan_path() -> Result<std::path::PathBuf, CommandError> {
    Ok(super::store::agents_root()?.join("usage-plan.json"))
}

fn readings_path() -> Result<std::path::PathBuf, CommandError> {
    Ok(super::store::agents_root()?.join("usage-readings.json"))
}

fn read_json<T: Default + for<'de> Deserialize<'de>>(
    path: Result<std::path::PathBuf, CommandError>,
) -> T {
    path.ok()
        .and_then(|p| super::survive::read_kept(&p, "Your usage settings"))
        .unwrap_or_default()
}

fn write_json<T: Serialize>(
    path: Result<std::path::PathBuf, CommandError>,
    value: &T,
) -> Result<(), CommandError> {
    let path = path?;
    let json = serde_json::to_vec_pretty(value).map_err(super::err_other)?;
    super::store::write_atomic(&path, &json)
}

fn change_plan<T>(
    f: impl FnOnce(&mut PlanFile) -> Result<T, CommandError>,
) -> Result<T, CommandError> {
    let _guard = LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let mut file: PlanFile = read_json(plan_path());
    let out = f(&mut file)?;
    write_json(plan_path(), &file)?;
    Ok(out)
}

fn change_readings(f: impl FnOnce(&mut ReadingsFile)) {
    let _guard = LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let mut file: ReadingsFile = read_json(readings_path());
    f(&mut file);
    if let Err(e) = write_json(readings_path(), &file) {
        tracing::warn!("[Agents] usage readings not saved: {e}");
    }
}

/// Always Normal: usage modes were removed (17 Dec 2026). A mode an older
/// build saved stays in the plan file, unread.
pub fn mode() -> (Mode, i64) {
    (Mode::Normal, 0)
}

fn read_plan() -> PlanFile {
    let _guard = LOCK.lock().unwrap_or_else(|e| e.into_inner());
    read_json(plan_path())
}

/// Note `key` in a kept list (warned or held), keeping the last `max`.
/// False when it was already there: someone already said it.
fn note_once(list: &mut Vec<String>, key: String, max: usize) -> bool {
    if list.contains(&key) {
        return false;
    }
    list.push(key);
    let extra = list.len().saturating_sub(max);
    list.drain(..extra);
    true
}

/// The user is to be warned about a window (`saver::warn_key`): true the
/// first time, recorded before anything is said, so a restart never says
/// it twice. `seen` tells an earlier key for the same instance.
pub fn first_warning(key: String, seen: impl Fn(&str) -> bool) -> bool {
    if read_plan().warned.iter().any(|k| seen(k)) {
        return false;
    }
    change_plan(|f| {
        if f.warned.iter().any(|k| seen(k)) {
            return Ok(false);
        }
        Ok(note_once(&mut f.warned, key, 50))
    })
    .unwrap_or(false)
}

/// A routine is held for a reset (`saver::held_key`): true the first time.
pub fn first_hold(key: String) -> bool {
    if read_plan().held.contains(&key) {
        return false;
    }
    change_plan(|f| Ok(note_once(&mut f.held, key, 100))).unwrap_or(false)
}

/// A turn on `account` reported `turn`'s tokens.
pub fn add_tokens(engine: Engine, account: &str, turn: &super::usage::UsageTotals) {
    let n = forecast::tokens(turn);
    if n == 0 {
        return;
    }
    let key = account_key(engine, account);
    change_readings(|f| {
        let count = f.tokens.entry(key).or_default();
        *count = count.saturating_add(n);
    });
}

/// A turn by `agent` on `account` reported `turn`'s tokens: counted for
/// forecasts, and kept as a turn record for "Where did my usage go".
pub fn add_turn(
    engine: Engine,
    account: &str,
    agent: &str,
    turn: &super::usage::UsageTotals,
    now: i64,
) {
    let n = forecast::tokens(turn);
    if n == 0 {
        return;
    }
    let key = account_key(engine, account);
    change_readings(|f| {
        let count = f.tokens.entry(key.clone()).or_default();
        *count = count.saturating_add(n);
        f.tracked_since.get_or_insert(now);
        let list = f.turns.entry(key).or_default();
        keep_turn(
            list,
            TurnRecord {
                at: now,
                agent: agent.to_string(),
                tokens: n,
                routine: None,
            },
            now,
        );
    });
}

fn keep_turn(list: &mut Vec<TurnRecord>, record: TurnRecord, now: i64) {
    list.retain(|t| now - t.at < TURNS_KEEP_MS);
    list.push(record);
    if list.len() > TURNS_MAX {
        let extra = list.len() - TURNS_MAX;
        list.drain(..extra);
    }
}

/// The turn `agent` ran between `since` and `until` was one routine's
/// alone (`runs::turn_ended`): its records say so.
pub fn tag_routine(agent: &str, since: i64, until: i64, routine: &str) {
    change_readings(|f| {
        for list in f.turns.values_mut() {
            for t in list
                .iter_mut()
                .filter(|t| t.agent == agent && t.at >= since && t.at <= until)
            {
                t.routine = Some(routine.to_string());
            }
        }
    });
}

/// Turns are recorded from now, if they weren't already (the app opened).
pub fn start_tracking(now: i64) {
    let _guard = LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let mut file: ReadingsFile = read_json(readings_path());
    if file.tracked_since.is_some() {
        return;
    }
    file.tracked_since = Some(now);
    if let Err(e) = write_json(readings_path(), &file) {
        tracing::warn!("[Agents] usage readings not saved: {e}");
    }
}

/// The organization `account`'s token answered for (`usage_read`).
pub fn set_org(engine: Engine, account: &str, org: &str) {
    let key = account_key(engine, account);
    let org = org.trim();
    if org.is_empty() || org.len() > 200 {
        return;
    }
    let value = format!("claude-org:{org}");
    let _guard = LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let mut file: ReadingsFile = read_json(readings_path());
    if file.orgs.get(&key) == Some(&value) {
        return;
    }
    file.orgs.insert(key, value);
    if let Err(e) = write_json(readings_path(), &file) {
        tracing::warn!("[Agents] usage readings not saved: {e}");
    }
}

/// An account was signed in again: what its old token said about it
/// (which organization, its last check) no longer holds, so it is read
/// afresh.
pub fn fresh_sign_in(engine: Engine, account: &str) {
    let key = account_key(engine, account);
    change_readings(|f| {
        f.orgs.remove(&key);
        f.checks.remove(&key);
    });
}

/// Every account's turn records and organization, as stored.
pub fn records() -> Records {
    let _guard = LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let f: ReadingsFile = read_json(readings_path());
    Records {
        turns: f.turns,
        orgs: f.orgs,
        tracked_since: f.tracked_since,
    }
}

/// A reading arrived from a turn on `account`: kept as its own, and each
/// window with a figure kept as a sample against its token count. A reading
/// with no windows (no plan on this login) clears the account's.
pub fn archive(account: &str, reading: &Quota, now: i64) {
    let key = account_key(reading.engine, account);
    change_readings(|f| {
        if reading.windows.is_empty() {
            f.readings.remove(&key);
            return;
        }
        let mut known: Vec<Quota> = f.readings.get(&key).cloned().into_iter().collect();
        quota::merge(&mut known, reading.clone(), now);
        match known.pop() {
            Some(q) => {
                f.readings.insert(key.clone(), q);
            }
            None => {
                f.readings.remove(&key);
            }
        }
        let tokens = f.tokens.get(&key).copied().unwrap_or(0);
        let samples = f.samples.entry(key).or_default();
        for w in &reading.windows {
            if let Some(used) = w.used_percent {
                forecast::keep_sample(
                    samples,
                    Sample {
                        kind: w.kind.clone(),
                        resets_at: w.resets_at,
                        used,
                        tokens,
                        at: now,
                    },
                    now,
                );
            }
        }
    });
}

/// Forget an account's reading (its engine said it's signed out).
pub fn forget_reading(engine: Engine, account: &str) {
    let key = account_key(engine, account);
    change_readings(|f| {
        f.readings.remove(&key);
    });
}

/// Note how an account's check without a turn went. True when that is
/// news (a different outcome from the last check).
pub fn set_check(engine: Engine, account: &str, check: Check) -> bool {
    let key = account_key(engine, account);
    let mut news = false;
    change_readings(|f| {
        news = f
            .checks
            .get(&key)
            .is_none_or(|c| c.outcome != check.outcome || c.why != check.why);
        f.checks.insert(key, check);
    });
    news
}

/// Every account's last check without a turn.
pub fn checks() -> BTreeMap<String, Check> {
    let _guard = LOCK.lock().unwrap_or_else(|e| e.into_inner());
    read_json::<ReadingsFile>(readings_path()).checks
}

/// This Mac's own sign-in to `engine` is `identity` now (`sign_in_change::note`):
/// its history after keeping that, and the changes the user already answered.
pub fn note_sign_in(
    engine: Engine,
    identity: &super::identity::Identity,
    weekly: Option<(i64, i64)>,
    now: i64,
) -> (Vec<SignInRecord>, Vec<String>) {
    let _guard = LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let mut file: ReadingsFile = read_json(readings_path());
    let history = file
        .sign_ins
        .entry(account_key(engine, super::wallet::THIS_MAC))
        .or_default();
    if super::sign_in_change::note(history, identity, weekly, now) {
        let out = (history.clone(), file.sign_in_told.clone());
        if let Err(e) = write_json(readings_path(), &file) {
            tracing::warn!("[Agents] usage readings not saved: {e}");
        }
        return out;
    }
    (history.clone(), file.sign_in_told.clone())
}

/// The user answered a sign-in change ("Add it", "Not now"): it isn't said again.
pub fn sign_in_told(key: &str) {
    let key = key.trim();
    if key.is_empty() || key.len() > 120 {
        return;
    }
    change_readings(|f| {
        if !f.sign_in_told.iter().any(|k| k == key) {
            f.sign_in_told.push(key.to_string());
            // Old answers fall away; a change is never older than the history kept.
            if f.sign_in_told.len() > 32 {
                f.sign_in_told.remove(0);
            }
        }
    });
}

/// Every account's last reading and samples, as stored.
pub fn readings() -> (BTreeMap<String, Quota>, BTreeMap<String, Vec<Sample>>) {
    let _guard = LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let f: ReadingsFile = read_json(readings_path());
    (f.readings, f.samples)
}

#[cfg(test)]
mod tests {
    use super::*;

    const NOW: i64 = 1_793_867_800_000;

    fn w(kind: &str, used: f64, resets_in: i64, minutes: Option<i64>) -> QuotaWindow {
        QuotaWindow {
            kind: kind.into(),
            used_percent: Some(used),
            resets_at: Some(NOW + resets_in),
            window_minutes: minutes,
            limited: false,
            observed_at: NOW - HOUR_MS,
        }
    }

    #[test]
    fn turn_records_keep_a_week_and_a_day_at_most() {
        let mut list = Vec::new();
        let rec = |at: i64| TurnRecord {
            at,
            agent: "a".into(),
            tokens: 5,
            routine: None,
        };
        keep_turn(
            &mut list,
            rec(NOW - TURNS_KEEP_MS - 1),
            NOW - TURNS_KEEP_MS - 1,
        );
        keep_turn(&mut list, rec(NOW), NOW);
        assert_eq!(list, vec![rec(NOW)]);
        for i in 0..(TURNS_MAX + 5) {
            keep_turn(&mut list, rec(NOW + i as i64), NOW + i as i64);
        }
        assert_eq!(list.len(), TURNS_MAX);
        // An older file has none of these, and reads.
        let f: ReadingsFile = serde_json::from_str("{}").unwrap();
        assert!(f.turns.is_empty() && f.orgs.is_empty() && f.tracked_since.is_none());
    }

    fn with_root(f: impl FnOnce()) {
        let _serial = crate::agents::store::tests_lock();
        let dir = tempfile::tempdir().unwrap();
        crate::agents::store::set_root_for_tests(Some(dir.path().to_path_buf()));
        f();
        crate::agents::store::set_root_for_tests(None);
    }

    #[test]
    fn nothing_stored_reads_as_normal_with_no_readings() {
        with_root(|| {
            // A Mac upgrading from before this file existed.
            assert_eq!(mode(), (Mode::Normal, 0));
            let (readings, samples) = readings();
            assert!(readings.is_empty() && samples.is_empty());
        });
    }

    #[test]
    fn each_account_keeps_its_own_reading_and_samples_against_its_tokens() {
        with_root(|| {
            let turn = crate::agents::usage::UsageTotals {
                turns: 1,
                input_tokens: 1_000,
                output_tokens: 500,
                ..Default::default()
            };
            let q = |used: f64| Quota {
                engine: Engine::Claude,
                windows: vec![w("five_hour", used, HOUR_MS, None)],
                plan: None,
            };
            archive("default", &q(10.0), NOW);
            add_tokens(Engine::Claude, "default", &turn);
            add_tokens(Engine::Claude, "default", &turn);
            archive("default", &q(14.0), NOW + 1);
            archive("w1", &q(70.0), NOW + 2);
            let (kept, samples) = readings();
            assert_eq!(kept["claude:default"].windows[0].used_percent, Some(14.0));
            assert_eq!(kept["claude:w1"].windows[0].used_percent, Some(70.0));
            let mine = &samples["claude:default"];
            assert_eq!(
                mine.iter().map(|s| s.tokens).collect::<Vec<_>>(),
                vec![0, 3_000]
            );
            let rate = forecast::rate(mine, "five_hour").unwrap();
            assert!((rate - 4.0 / 3_000.0).abs() < 1e-12);
            // No plan on this login: its reading goes, the other's stays.
            archive("default", &quota::none(Engine::Claude), NOW + 3);
            let (kept, _) = readings();
            assert!(!kept.contains_key("claude:default"));
            assert!(kept.contains_key("claude:w1"));
            forget_reading(Engine::Claude, "w1");
            assert!(readings_is_empty());
        });
    }

    fn readings_is_empty() -> bool {
        readings().0.is_empty()
    }
}

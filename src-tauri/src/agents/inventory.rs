//! What the user has to run agents on, and what is left of it: every engine
//! and account in the wallet, each account's last reported plan windows,
//! other compute installed on this Mac, and forecasts from past runs.
//!
//! Read by the agents (`usage_overview`), Settings →
//! Agents → Usage, What's in flight and the phone. The rules:
//!
//! - **Readings are only what an engine reported**, with when. An account
//!   with none says "no reading". The engine-wide reading (`quota.json`) is
//!   given to an account only when the wallet recorded it came from that
//!   one, or the engine has a single account; otherwise it isn't anyone's.
//! - **Plan names** only when the engine said (Codex's `planType`; Claude
//!   Code's credentials' `subscriptionType`, read with its limits by `usage_read`).
//! - **Other compute** is detected, never assumed: Opencode's binary, and
//!   Ollama or LM Studio when installed, with the models their own local
//!   servers list when they're running. Agents here don't run on them; they
//!   are listed so the Chief can say what's available.
//! - **Pace** (when a limit runs out at the recent pace) is an estimate
//!   (`forecast.rs`), labelled so everywhere, and absent with too little
//!   history. Per-turn and per-routine forecasts, usage modes, the list of
//!   ideas for leftover usage and "Where it went" were removed (17 Dec 2026);
//!   their fields stay on the wire, always empty, for older phones.

use serde::Serialize;
use std::sync::{LazyLock, Mutex};
use std::time::{Duration, Instant};

use chrono::NaiveDate;

use super::compute;
use super::engine::{Engine, EngineInfo};
use super::forecast::{self, PerRun};
use super::identity::Identity;
use super::quota::{Quota, QuotaWindow};
use super::sign_in_change;
use super::store::Agent;
use super::usage_plan::{self, Mode, Spare, SpareItem};
use super::wallet::{self, Account, Candidate, Choice};

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct EngineLine {
    pub id: Engine,
    pub label: &'static str,
    pub installed: bool,
    pub signed_in: bool,
    /// Agents that run on it.
    pub agents: u32,
    /// The account its next turn runs on, when one can.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub next_account: Option<String>,
    /// Every signed-in account is out of usage.
    pub all_out: bool,
    /// An average turn on it here, from every agent's past turns.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub per_turn: Option<PerRun>,
}

/// "Where it went" was removed (17 Dec 2026): these two shapes stay on the
/// wire for older phones, and the Mac always sends them empty.
///
/// What ran in one rise, by agent (and routine, when one ran alone).
#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ChangeRun {
    pub agent_id: String,
    /// The agent's name now; "An agent since deleted" when it is gone.
    pub name: String,
    /// The routine's first line, when these turns each ran it alone.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub routine: Option<String>,
    pub turns: u32,
    /// As the engines reported them.
    pub tokens: u64,
}

/// One rise in a window's meter.
#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct UsageChange {
    /// The window (`five_hour`, `seven_day`, Codex's `primary`, …).
    pub kind: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub window_minutes: Option<i64>,
    /// 0–100 before and after, as reported.
    pub from: f64,
    pub to: f64,
    /// The reading before the rise, and the one that showed it.
    pub since: i64,
    pub until: i64,
    /// Turns this app ran on the account in that time, most tokens first.
    pub runs: Vec<ChangeRun>,
    /// Nothing this app ran explains it (only said once turns were recorded).
    pub nothing_here: bool,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct AccountLine {
    pub engine: Engine,
    pub id: String,
    pub name: String,
    pub this_mac: bool,
    pub signed_in: bool,
    /// Out of usage now (a turn hit the limit, or a reading said so).
    pub out: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub out_until: Option<i64>,
    /// The engine's next turn runs on it.
    pub next: bool,
    /// The plan's name, when the engine said it.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub plan: Option<String>,
    /// Its windows as last reported and still current. Empty: no reading.
    pub windows: Vec<QuotaWindow>,
    /// Window kinds whose share per token has been learned (`forecast::rate`).
    pub learned: Vec<String>,
    /// When a window would reach 100% at the recent rate, before its reset:
    /// an ESTIMATE from this account's own readings (`forecast::pace`), one
    /// per window that has one. Empty: none to say.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub pace: Vec<forecast::Pace>,
    /// How its last check without a turn went (`usage_read`), when there was one.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub check: Option<usage_plan::Check>,
    /// The name of an account earlier in the order that this one is a
    /// second sign-in of: the same Claude organization or the same ChatGPT
    /// user and workspace, as the engines' own records say (`same_as`). It
    /// adds no room: its limits are that account's.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub same_as: Option<String>,
    /// The name of an account earlier in the order that this one *may* be
    /// the same account as: their weekly readings moved together with the
    /// same reset while only one of them ran turns (`lockstep`). A question
    /// for the user, never a verdict: it changes no total, failover or
    /// spare capacity (those count only `same_as`).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub maybe_same_as: Option<String>,
    /// The organization's name, when the engine recorded it.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub org_name: Option<String>,
    /// Who used it in the last 7 days, from the turns this app ran on it.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub spent: Vec<ChangeRun>,
    /// "Where did my usage go": each recent rise in its 5-hour and weekly
    /// meters and what this app ran on it then (`usage_story`).
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub changes: Vec<UsageChange>,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct LocalCompute {
    /// "Opencode", "Ollama", "LM Studio".
    pub name: &'static str,
    /// Its local server answered (Ollama, LM Studio). `None`: not asked
    /// (Opencode has no server to ask).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub running: Option<bool>,
    /// The models its server listed. Empty when not running or none.
    pub models: Vec<String>,
    /// OpenCode only: the agents that run on it. It is an engine with no
    /// plan to read (tokens only), so it's listed here, not with accounts.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub agents: Option<u32>,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct AgentLine {
    pub id: String,
    pub name: String,
    pub engine: Engine,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub model: Option<String>,
    pub is_main: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub per_turn: Option<PerRun>,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct RoutineLine {
    pub agent_id: String,
    pub id: String,
    /// The first line of its note.
    pub what: String,
    /// A "When…" routine: its runs are model checks.
    pub when: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub per_run: Option<PerRun>,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Inventory {
    pub mode: Mode,
    /// When the user set it; absent while it is the default.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub mode_set_at: Option<i64>,
    pub engines: Vec<EngineLine>,
    pub accounts: Vec<AccountLine>,
    pub local: Vec<LocalCompute>,
    /// Removed with the list of ideas for leftover usage (17 Dec 2026):
    /// always empty, kept on the wire for older phones.
    pub spare: Vec<Spare>,
    pub backlog: Vec<SpareItem>,
    pub agents: Vec<AgentLine>,
    pub routines: Vec<RoutineLine>,
    /// Every account at once: what there is room on, by reading (`compute.rs`).
    pub totals: compute::Totals,
    /// This Mac's own sign-in became another account and the one it was
    /// isn't connected any more: said once (`sign_in_change`).
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub sign_in_changes: Vec<sign_in_change::SignInChange>,
    pub now: i64,
}

/// Everything `build` needs, read beforehand so it stays pure.
pub struct Parts {
    pub engines: Vec<EngineInfo>,
    pub candidates: Vec<Candidate>,
    /// `quota::shown` of `quota.json`.
    pub engine_readings: Vec<Quota>,
    /// Which account each engine's reading came from.
    pub reading_from: Vec<(Engine, Option<String>)>,
    pub archived: std::collections::BTreeMap<String, Quota>,
    pub samples: std::collections::BTreeMap<String, Vec<forecast::Sample>>,
    /// Each account's last check without a turn (`usage_plan::checks`).
    pub checks: std::collections::BTreeMap<String, usage_plan::Check>,
    pub agents: Vec<Agent>,
    pub local: Vec<LocalCompute>,
    /// Who each signed-in account is, from its engine's own files (`account_key`).
    pub identities: std::collections::BTreeMap<String, Identity>,
    /// Turn records and what each token answered for (`usage_plan::records`).
    pub records: usage_plan::Records,
    pub today: NaiveDate,
    pub now: i64,
}

/// Which account `id` is, to compare: its engine's own record, else the
/// organization its token answered for.
fn org_of(parts: &Parts, key: &str) -> Option<String> {
    parts
        .identities
        .get(key)
        .and_then(|i| i.org.clone())
        .or_else(|| parts.records.orgs.get(key).cloned())
}

/// A plan where one organization holds many people's seats, each with its
/// own limits: the same organization there is not the same account.
fn shared_org_plan(plan: Option<&str>) -> bool {
    plan.is_some_and(|p| {
        let p = p.to_ascii_lowercase();
        p.contains("team")
            || p.contains("enterprise")
            || p.contains("business")
            || p.contains("edu")
    })
}

/// For each of an engine's accounts in order, the earlier one it is a
/// second sign-in of, if any: the same organization (Claude) or the same
/// user in the same workspace (Codex), as recorded, on a plan that isn't
/// shared by seats. Never guessed from figures that look alike.
pub fn same_as(accounts: &[(String, bool, Option<String>, Option<String>)]) -> Vec<Option<usize>> {
    // (key, signed in, org, plan)
    let mut out = vec![None; accounts.len()];
    for (i, (_, signed_in, org, plan)) in accounts.iter().enumerate() {
        let Some(org) = org.as_ref().filter(|_| *signed_in) else {
            continue;
        };
        if shared_org_plan(plan.as_deref()) {
            continue;
        }
        out[i] = accounts[..i].iter().position(|(_, s, o, p)| {
            *s && o.as_ref() == Some(org) && !shared_org_plan(p.as_deref())
        });
    }
    out
}

fn current(q: &Quota, now: i64) -> Option<Quota> {
    super::quota::shown(std::slice::from_ref(q), now).pop()
}

/// The reading that is this account's, if any (see the module doc).
fn reading_for(parts: &Parts, account: &Account) -> Option<Quota> {
    let engine = account.engine;
    let of_engine = parts
        .candidates
        .iter()
        .filter(|c| c.account.engine == engine)
        .count();
    let from = parts
        .reading_from
        .iter()
        .find(|(e, _)| *e == engine)
        .and_then(|(_, f)| f.clone());
    let attributed = match &from {
        Some(id) => *id == account.id,
        None => of_engine == 1,
    };
    let engine_wide = parts
        .engine_readings
        .iter()
        .find(|q| q.engine == engine)
        .filter(|_| attributed)
        .cloned();
    let own = parts
        .archived
        .get(&usage_plan::account_key(engine, &account.id))
        .cloned();
    // The newer of the two: a check without a turn can be newer than the last turn's.
    let newest = |q: &Quota| q.windows.iter().map(|w| w.observed_at).max().unwrap_or(0);
    match (engine_wide, own) {
        (Some(e), Some(o)) => Some(if newest(&o) > newest(&e) { o } else { e }),
        (e, o) => e.or(o),
    }
    .and_then(|q| current(&q, parts.now))
}

pub fn build(parts: Parts) -> Inventory {
    let now = parts.now;
    let mut accounts = Vec::new();
    let mut engines = Vec::new();
    for info in &parts.engines {
        let mine: Vec<Candidate> = parts
            .candidates
            .iter()
            .filter(|c| c.account.engine == info.id)
            .cloned()
            .collect();
        let choice = (info.installed && !mine.is_empty()).then(|| wallet::choose(&mine, &[], now));
        let next_id = match &choice {
            Some(Choice::Run(a)) if info.signed_in => Some(a.id.clone()),
            _ => None,
        };
        let histories: Vec<&[super::usage::DayUsage]> = parts
            .agents
            .iter()
            .filter(|a| a.engine == info.id)
            .map(|a| a.usage.days.as_slice())
            .collect();
        engines.push(EngineLine {
            id: info.id,
            label: info.label,
            installed: info.installed,
            signed_in: info.signed_in,
            agents: histories.len() as u32,
            next_account: next_id
                .as_ref()
                .and_then(|id| mine.iter().find(|c| &c.account.id == id))
                .map(|c| c.account.name.clone()),
            all_out: matches!(choice, Some(Choice::AllOut { .. })),
            // Per-turn estimates were removed with forecasts (17 Dec 2026).
            per_turn: None,
        });
        if !info.installed {
            continue;
        }
        let keys: Vec<String> = mine
            .iter()
            .map(|c| usage_plan::account_key(info.id, &c.account.id))
            .collect();
        let twins = same_as(
            &mine
                .iter()
                .zip(&keys)
                .map(|(c, key)| {
                    let plan = parts
                        .identities
                        .get(key)
                        .and_then(|i| i.plan.clone())
                        .or_else(|| reading_for(&parts, &c.account).and_then(|q| q.plan));
                    (key.clone(), c.signed_in, org_of(&parts, key), plan)
                })
                .collect::<Vec<_>>(),
        );
        // Moving together: asked, never counted (`lockstep`).
        let no_samples: Vec<forecast::Sample> = Vec::new();
        let no_turns: Vec<usage_plan::TurnRecord> = Vec::new();
        let maybe: Vec<Option<usize>> = (0..mine.len())
            .map(|i| {
                if twins[i].is_some() || !mine[i].signed_in {
                    return None;
                }
                let sample = |k: usize| parts.samples.get(&keys[k]).unwrap_or(&no_samples);
                let turns = |k: usize| parts.records.turns.get(&keys[k]).unwrap_or(&no_turns);
                (0..i).find(|&j| {
                    twins[j].is_none()
                        && mine[j].signed_in
                        && super::lockstep::together(sample(i), sample(j), turns(i), turns(j))
                })
            })
            .collect();
        for (i, c) in mine.iter().enumerate() {
            let reading = reading_for(&parts, &c.account);
            let key = usage_plan::account_key(info.id, &c.account.id);
            let learned = reading
                .iter()
                .flat_map(|q| q.windows.iter())
                .map(|w| w.kind.clone())
                .filter(|k| {
                    parts
                        .samples
                        .get(&key)
                        .is_some_and(|s| forecast::rate(s, k).is_some())
                })
                .collect();
            let pace = match (&reading, parts.samples.get(&key)) {
                (Some(q), Some(samples)) => q
                    .windows
                    .iter()
                    .filter_map(|w| forecast::pace(samples, w, now))
                    .collect(),
                _ => Vec::new(),
            };
            let out = c.account.out(now);
            accounts.push(AccountLine {
                engine: info.id,
                id: c.account.id.clone(),
                name: c.account.name.clone(),
                this_mac: c.account.is_this_mac(),
                signed_in: c.signed_in,
                out: out.is_some(),
                out_until: out.flatten(),
                next: next_id.as_deref() == Some(c.account.id.as_str()),
                plan: reading.as_ref().and_then(|q| q.plan.clone()),
                windows: reading.map(|q| q.windows).unwrap_or_default(),
                learned,
                // An account that's out has nothing left to run out of.
                pace: if out.is_some() { Vec::new() } else { pace },
                check: parts.checks.get(&key).cloned(),
                same_as: twins[i].map(|j| mine[j].account.name.clone()),
                maybe_same_as: maybe[i].map(|j| mine[j].account.name.clone()),
                org_name: parts.identities.get(&key).and_then(|i| i.org_name.clone()),
                spent: Vec::new(),
                changes: Vec::new(),
            });
        }
    }
    let visible = parts.agents.iter().filter(|a| !a.hidden);
    let agents = visible
        .clone()
        .map(|a| AgentLine {
            id: a.id.clone(),
            name: a.name.clone(),
            engine: a.engine,
            model: a.model.clone(),
            is_main: a.is_main,
            per_turn: None,
        })
        .collect();
    let routines = visible
        .flat_map(|a| {
            a.check_ins.iter().filter(|c| !c.paused).map(|c| {
                let when = c.watch.is_some();
                RoutineLine {
                    agent_id: a.id.clone(),
                    id: c.id.clone(),
                    what: c
                        .note
                        .lines()
                        .next()
                        .unwrap_or("")
                        .chars()
                        .take(80)
                        .collect(),
                    when,
                    per_run: None,
                }
            })
        })
        .collect();
    Inventory {
        // Usage modes and the list of ideas for leftover usage were removed
        // (17 Dec 2026): older phones read Normal and empty lists.
        mode: Mode::Normal,
        mode_set_at: None,
        spare: Vec::new(),
        totals: compute::totals(&accounts, now),
        engines,
        accounts,
        local: with_agents(parts.local, &parts.agents),
        backlog: Vec::new(),
        agents,
        routines,
        sign_in_changes: Vec::new(),
        now,
    }
}

/// The weekly window's reset in `line`'s reading, with when it was observed.
fn weekly_of(line: &AccountLine) -> Option<(i64, i64)> {
    line.windows
        .iter()
        .find(|w| compute::family(w) == Some(compute::Family::Weekly))
        .and_then(|w| w.resets_at.map(|r| (r, w.observed_at)))
}

/// Keep who this Mac's own sign-in to each engine is now, and the change
/// to tell the user about, if any (`sign_in_change`). Reads and writes the
/// readings file.
fn sign_in_changes(
    inv: &Inventory,
    identities: &std::collections::BTreeMap<String, Identity>,
    orgs: &std::collections::BTreeMap<String, String>,
    samples: &std::collections::BTreeMap<String, Vec<forecast::Sample>>,
    now: i64,
) -> Vec<sign_in_change::SignInChange> {
    let mut out = Vec::new();
    for engine in Engine::PLANS {
        let Some(mac) = inv
            .accounts
            .iter()
            .find(|a| a.engine == engine && a.this_mac && a.signed_in)
        else {
            continue;
        };
        let key = usage_plan::account_key(engine, &mac.id);
        let Some(identity) = identities.get(&key) else {
            continue;
        };
        let (history, told) = usage_plan::note_sign_in(engine, identity, weekly_of(mac), now);
        let connected: Vec<sign_in_change::Connected> = inv
            .accounts
            .iter()
            .filter(|a| a.engine == engine && !a.this_mac && a.signed_in)
            .map(|a| {
                let k = usage_plan::account_key(engine, &a.id);
                sign_in_change::Connected {
                    who: identities
                        .get(&k)
                        .and_then(|i| i.org.clone())
                        .or_else(|| orgs.get(&k).cloned()),
                    weekly_reset: weekly_of(a).map(|(r, _)| r),
                }
            })
            .collect();
        let mine = samples.get(&key).map(Vec::as_slice).unwrap_or_default();
        out.extend(sign_in_change::notice(
            engine, &history, mine, &connected, &told,
        ));
    }
    out
}

/* ---------------------------------------------------- other compute */

/// OpenCode's line counts the agents that run on it (hidden ones aside).
fn with_agents(local: Vec<LocalCompute>, agents: &[Agent]) -> Vec<LocalCompute> {
    let on_opencode = agents
        .iter()
        .filter(|a| !a.hidden && a.engine == Engine::OpenCode)
        .count();
    local
        .into_iter()
        .map(|mut l| {
            if l.agents.is_some() {
                l.agents = Some(u32::try_from(on_opencode).unwrap_or(u32::MAX));
            }
            l
        })
        .collect()
}

/// What was found, and when.
type Found = Option<(Vec<LocalCompute>, Instant)>;
static LOCAL: LazyLock<Mutex<Found>> = LazyLock::new(|| Mutex::new(None));
const LOCAL_FOR: Duration = Duration::from_secs(60);

async fn models_at(url: &str, list: &str, name: &str) -> Option<Vec<String>> {
    // Loopback only: no proxy (a system proxy would carry the request off
    // this Mac) and no redirects (whatever answers on that port could point
    // anywhere).
    let client = reqwest::Client::builder()
        .timeout(Duration::from_millis(800))
        .no_proxy()
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .ok()?;
    let body: serde_json::Value = client.get(url).send().await.ok()?.json().await.ok()?;
    Some(
        body.get(list)?
            .as_array()?
            .iter()
            .filter_map(|m| m.get(name).and_then(|v| v.as_str()).map(str::to_string))
            .take(20)
            .collect(),
    )
}

fn home_has(path: &str) -> bool {
    dirs::home_dir().is_some_and(|h| h.join(path).exists())
}

/// Opencode, Ollama and LM Studio, when installed (cached a minute).
pub async fn local_compute() -> Vec<LocalCompute> {
    if let Some((found, at)) = LOCAL.lock().unwrap_or_else(|e| e.into_inner()).as_ref() {
        if at.elapsed() < LOCAL_FOR {
            return found.clone();
        }
    }
    let find = |name: &'static str| async move {
        tokio::task::spawn_blocking(move || {
            crate::commands::claude::find_binary_by_name(name).is_some()
        })
        .await
        .unwrap_or(false)
    };
    let mut found = Vec::new();
    if find("opencode").await {
        found.push(LocalCompute {
            name: "OpenCode",
            running: None,
            models: Vec::new(),
            // Counted when the inventory is built (`build`).
            agents: Some(0),
        });
    }
    if find("ollama").await || std::path::Path::new("/Applications/Ollama.app").exists() {
        let models = models_at("http://127.0.0.1:11434/api/tags", "models", "name").await;
        found.push(LocalCompute {
            name: "Ollama",
            running: Some(models.is_some()),
            models: models.unwrap_or_default(),
            agents: None,
        });
    }
    if find("lms").await
        || home_has(".lmstudio/bin/lms")
        || std::path::Path::new("/Applications/LM Studio.app").exists()
    {
        let models = models_at("http://127.0.0.1:1234/v1/models", "data", "id").await;
        found.push(LocalCompute {
            name: "LM Studio",
            running: Some(models.is_some()),
            models: models.unwrap_or_default(),
            agents: None,
        });
    }
    *LOCAL.lock().unwrap_or_else(|e| e.into_inner()) = Some((found.clone(), Instant::now()));
    found
}

/// The inventory now, from disk, the engines and this Mac.
pub async fn read() -> Inventory {
    // The engines, each engine's accounts and this Mac's other compute are
    // asked about at once: each waits on CLIs or the Keychain, not on the others.
    // Accounts and limits are the plan engines' (OpenCode reports none; it is
    // listed with the other compute on this Mac).
    let (engines, accounts, local) = tokio::join!(
        super::engine::overview(),
        futures_util::future::join_all(Engine::PLANS.map(wallet::candidates)),
        local_compute()
    );
    let engines: Vec<_> = engines.into_iter().filter(|e| e.id.has_plan()).collect();
    let candidates: Vec<_> = accounts.into_iter().flatten().collect();
    let now = super::store::now_ms();
    tokio::task::spawn_blocking(move || {
        let (archived, samples) = usage_plan::readings();
        // Who each signed-in account is, from its engine's own files.
        let identities = candidates
            .iter()
            .filter(|c| c.signed_in)
            .map(|c| {
                (
                    usage_plan::account_key(c.account.engine, &c.account.id),
                    wallet::identity_of(&c.account),
                )
            })
            .collect::<std::collections::BTreeMap<_, _>>();
        let records = usage_plan::records();
        let (kept_ids, kept_orgs, kept_samples) =
            (identities.clone(), records.orgs.clone(), samples.clone());
        let mut inv = build(Parts {
            engines,
            candidates,
            engine_readings: super::quota::shown(&super::quota::load(), now),
            reading_from: Engine::PLANS
                .iter()
                .map(|e| (*e, wallet::reading_from(*e)))
                .collect(),
            archived,
            samples,
            checks: usage_plan::checks(),
            agents: super::store::list().unwrap_or_default(),
            local,
            identities,
            records,
            today: super::usage::today(),
            now,
        });
        inv.sign_in_changes = sign_in_changes(&inv, &kept_ids, &kept_orgs, &kept_samples, now);
        inv
    })
    .await
    .unwrap_or_else(|_| empty(now))
}

fn empty(now: i64) -> Inventory {
    Inventory {
        mode: Mode::Normal,
        mode_set_at: None,
        engines: Vec::new(),
        accounts: Vec::new(),
        local: Vec::new(),
        spare: Vec::new(),
        backlog: Vec::new(),
        agents: Vec::new(),
        routines: Vec::new(),
        totals: compute::totals(&[], now),
        sign_in_changes: Vec::new(),
        now,
    }
}

fn engine_name(e: Engine) -> &'static str {
    e.label()
}

/// "5-hour", "weekly", as `windowName` in the companion protocol says it.
pub fn window_name(w: &str, minutes: Option<i64>) -> String {
    match (w, minutes) {
        ("five_hour", _) | (_, Some(300)) => "5-hour".into(),
        ("seven_day", _) | (_, Some(10080)) => "weekly".into(),
        ("seven_day_opus", _) => "weekly Opus".into(),
        ("seven_day_sonnet", _) => "weekly Sonnet".into(),
        (k, _) => k.replace('_', " "),
    }
}

pub fn compact(n: u64) -> String {
    let n = n as f64;
    if n < 1000.0 {
        format!("{}", n.round() as u64)
    } else if n < 1_000_000.0 {
        format!("{}k", (n / 1000.0).round() as u64)
    } else {
        format!("{:.1}M", n / 1_000_000.0)
    }
}

fn when<Tz: chrono::TimeZone>(tz: &Tz, at: i64, now: i64) -> String
where
    Tz::Offset: std::fmt::Display,
{
    super::failure::clock_phrase(tz, at, now)
}

/// What `usage_overview` answers: plain lines, readings and estimates
/// kept apart and each labelled.
pub fn overview_text<Tz: chrono::TimeZone>(inv: &Inventory, tz: &Tz) -> String
where
    Tz::Offset: std::fmt::Display,
{
    let now = inv.now;
    let mut s = String::new();
    s.push_str("Don't slow down or skimp for limits; say what something big will likely use before starting it.\n");
    total_text(&mut s, inv, tz);
    s.push_str("\nREADINGS (only what the engines reported):\n");
    for e in &inv.engines {
        if !e.installed {
            s.push_str(&format!("- {}: not installed.\n", engine_name(e.id)));
            continue;
        }
        let next = match (&e.next_account, e.all_out, e.signed_in) {
            (_, true, _) => " Every signed-in account is out of usage.".to_string(),
            (Some(a), _, _) => format!(" Next turn runs on: {a}."),
            (None, _, false) => " Not signed in.".to_string(),
            (None, _, true) => String::new(),
        };
        s.push_str(&format!(
            "- {} ({} agent{}).{next}\n",
            engine_name(e.id),
            e.agents,
            if e.agents == 1 { "" } else { "s" }
        ));
        for a in inv.accounts.iter().filter(|a| a.engine == e.id) {
            let mut line = format!("  - Account \"{}\"", a.name);
            if let Some(plan) = &a.plan {
                line.push_str(&format!(" ({plan} plan, as reported)"));
            }
            if !a.signed_in {
                line.push_str(": not signed in");
            } else if a.out {
                match a.out_until {
                    Some(at) => {
                        line.push_str(&format!(": out of usage until {}", when(tz, at, now)))
                    }
                    None => line.push_str(": out of usage, refill time not reported"),
                }
            }
            if a.windows.is_empty() {
                line.push_str(". No reading");
                match a.check.as_ref() {
                    Some(c) if c.outcome == usage_plan::CheckOutcome::CantRead => {
                        line.push_str(&format!(
                            " (can't be read without a turn: {}; its next turn reports it)",
                            c.why.as_deref().unwrap_or("no reason given").to_lowercase()
                        ))
                    }
                    Some(c) if c.outcome == usage_plan::CheckOutcome::NoPlan => {
                        line.push_str(" (the engine reported no plan limits for this login)")
                    }
                    _ => {}
                }
                line.push('.');
            } else {
                let parts: Vec<String> = a
                    .windows
                    .iter()
                    .map(|w| {
                        let name = window_name(&w.kind, w.window_minutes);
                        let used = match w.used_percent {
                            Some(p) if w.limited || p >= 100.0 => "used up".to_string(),
                            Some(p) => format!("{}% used", p.floor()),
                            None if w.limited => "used up".to_string(),
                            None => "no figure".to_string(),
                        };
                        let reset = w
                            .resets_at
                            .map(|r| format!(", resets {}", when(tz, r, now)))
                            .unwrap_or_default();
                        format!(
                            "{name} limit {used}{reset} (reported {})",
                            when(tz, w.observed_at, now)
                        )
                    })
                    .collect();
                line.push_str(&format!(". {}.", parts.join("; ")));
            }
            s.push_str(&line);
            s.push('\n');
        }
    }
    if !inv.local.is_empty() {
        s.push_str("\nOTHER COMPUTE ON THIS MAC (detected; no plan limits to read. OpenCode is an engine agents can run on, tokens counted per agent; Ollama and LM Studio models reach agents only through OpenCode):\n");
        for l in &inv.local {
            let mut state = match l.running {
                None => "installed".to_string(),
                Some(false) => "installed, not running".to_string(),
                Some(true) if l.models.is_empty() => "running, no models listed".to_string(),
                Some(true) => format!("running, models: {}", l.models.join(", ")),
            };
            if let Some(n) = l.agents {
                state.push_str(&format!(
                    ", {n} agent{} run{} on it",
                    if n == 1 { "" } else { "s" },
                    if n == 1 { "s" } else { "" }
                ));
            }
            s.push_str(&format!("- {}: {state}.\n", l.name));
        }
    }
    s.push_str("\nESTIMATES (the recent pace, from this Mac's readings; not readings):\n");
    let mut any = false;
    for r in &inv.totals.run_out {
        any = true;
        s.push_str(&format!(
            "- {} across all its accounts: at the recent pace every one would be at its limit by {}, before any resets (ESTIMATE from {} readings across {} accounts, not a reading).\n",
            engine_name(r.engine),
            when(tz, r.reaches_at, now),
            r.readings,
            r.accounts
        ));
    }
    for a in &inv.accounts {
        for p in &a.pace {
            any = true;
            let window = a.windows.iter().find(|w| w.kind == p.kind);
            s.push_str(&format!(
                "- {} \"{}\": at the recent pace its {} limit would run out {}, before it resets {} (ESTIMATE from {} readings over {} minutes, not a reading).\n",
                engine_name(a.engine),
                a.name,
                window_name(&p.kind, window.and_then(|w| w.window_minutes)),
                when(tz, p.reaches_at, now),
                when(tz, p.resets_at, now),
                p.readings,
                p.span_minutes
            ));
        }
    }
    if !any {
        s.push_str("- Too little history to estimate anything yet.\n");
    }
    s
}

fn plural(n: u32, one: &str) -> String {
    format!("{n} {one}{}", if n == 1 { "" } else { "s" })
}

/// The TOTAL lines: every account at once, by reading.
fn total_text<Tz: chrono::TimeZone>(s: &mut String, inv: &Inventory, tz: &Tz)
where
    Tz::Offset: std::fmt::Display,
{
    let t = &inv.totals;
    if t.accounts == 0 {
        return;
    }
    let now = inv.now;
    let by: Vec<String> = t
        .engines
        .iter()
        .map(|e| format!("{} {}", engine_name(e.engine), e.accounts))
        .collect();
    s.push_str("\nTOTAL COMPUTE (from readings; an account with none is \"not read\", never assumed to have room):\n");
    let unread = t.signed_in.saturating_sub(t.read);
    s.push_str(&format!(
        "- {} ({}). Room now on {} of {} read{}.\n",
        plural(t.accounts, "account"),
        by.join(", "),
        t.room,
        t.read,
        if unread > 0 {
            format!(" ({unread} not read yet)")
        } else {
            String::new()
        }
    ));
    for w in &t.windows {
        let name = match w.family {
            compute::Family::Session => "5-hour",
            compute::Family::Weekly => "Weekly",
        };
        let soonest = w
            .soonest_reset
            .as_ref()
            .map(|r| {
                format!(
                    "; soonest reset {} \"{}\" {}",
                    engine_name(r.engine),
                    r.account_name,
                    when(tz, r.at, now)
                )
            })
            .unwrap_or_default();
        s.push_str(&format!(
            "- {name} limits: {} of {} {} room{soonest}.\n",
            w.room,
            plural(w.read, "account"),
            if w.room == 1 { "has" } else { "have" }
        ));
    }
    if let Some(n) = &t.next_room {
        s.push_str(&format!(
            "- First back: {} \"{}\" has room again {}.\n",
            engine_name(n.engine),
            n.account_name,
            when(tz, n.at, now)
        ));
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::agents::usage::{AgentUsage, DayUsage, UsageTotals};

    const NOW: i64 = 1_793_867_800_000;

    fn account(engine: Engine, id: &str, name: &str) -> Account {
        Account {
            id: id.into(),
            engine,
            name: name.into(),
            added_at: 0,
            limit: None,
        }
    }

    fn info(id: Engine, installed: bool, signed_in: bool) -> EngineInfo {
        EngineInfo {
            id,
            label: id.label(),
            installed,
            signed_in,
            asks: true,
            models: Vec::new(),
        }
    }

    fn window(kind: &str, used: f64, resets_in: i64) -> QuotaWindow {
        QuotaWindow {
            kind: kind.into(),
            used_percent: Some(used),
            resets_at: Some(NOW + resets_in),
            window_minutes: None,
            limited: false,
            observed_at: NOW - 60_000,
        }
    }

    fn agent(id: &str, engine: Engine, days: Vec<DayUsage>) -> Agent {
        let mut a: Agent = serde_json::from_value(serde_json::json!({
            "id": id, "name": id, "role": "", "shape": 0, "color": "blue",
            "createdAt": 0, "lastActivityAt": 0
        }))
        .unwrap();
        a.engine = engine;
        a.usage = AgentUsage {
            all_time: UsageTotals::default(),
            days,
        };
        a
    }

    fn parts() -> Parts {
        Parts {
            engines: vec![
                info(Engine::Claude, true, true),
                info(Engine::Codex, false, false),
            ],
            candidates: vec![
                Candidate {
                    account: account(Engine::Claude, "default", "This Mac"),
                    signed_in: true,
                },
                Candidate {
                    account: account(Engine::Claude, "w1", "Work"),
                    signed_in: true,
                },
                Candidate {
                    account: account(Engine::Codex, "default", "This Mac"),
                    signed_in: false,
                },
            ],
            engine_readings: vec![Quota {
                engine: Engine::Claude,
                windows: vec![window("five_hour", 40.0, 30 * 60_000)],
                plan: None,
            }],
            reading_from: vec![(Engine::Claude, Some("w1".into())), (Engine::Codex, None)],
            archived: Default::default(),
            samples: Default::default(),
            checks: Default::default(),
            agents: Vec::new(),
            local: Vec::new(),
            identities: Default::default(),
            records: Default::default(),
            today: NaiveDate::from_ymd_opt(2026, 11, 5).unwrap(),
            now: NOW,
        }
    }

    fn who(org: &str, plan: Option<&str>) -> Identity {
        Identity {
            email: Some("sam@example.com".into()),
            plan: plan.map(str::to_string),
            org: Some(org.into()),
            org_name: None,
        }
    }

    /// OpenCode became an engine: the overview says agents run on it (and
    /// how many), never "agents here don't run on it", which once told an
    /// OpenCode agent its own engine wasn't one.
    #[test]
    fn opencode_is_said_to_run_agents_and_counts_them() {
        let mut p = parts();
        p.agents = vec![
            agent("a", Engine::OpenCode, Vec::new()),
            agent("b", Engine::OpenCode, Vec::new()),
            agent("c", Engine::Claude, Vec::new()),
        ];
        p.local = vec![
            LocalCompute {
                name: "OpenCode",
                running: None,
                models: Vec::new(),
                agents: Some(0),
            },
            LocalCompute {
                name: "Ollama",
                running: Some(false),
                models: Vec::new(),
                agents: None,
            },
        ];
        let inv = build(p);
        assert_eq!(inv.local[0].agents, Some(2));
        assert_eq!(inv.local[1].agents, None);
        let text = overview_text(&inv, &chrono::Utc);
        assert!(!text.contains("don't run on it"), "{text}");
        assert!(
            text.contains("- OpenCode: installed, 2 agents run on it."),
            "{text}"
        );
        assert!(text.contains("- Ollama: installed, not running."), "{text}");
    }

    /// The owner's case: This Mac's sign-in and a setup-token "Personal
    /// Account" that is the same Claude account. Its org is known from the
    /// header its read answered with; it counts once.
    #[test]
    fn a_second_sign_in_of_the_same_account_is_named_and_counted_once() {
        let mut p = parts();
        p.identities
            .insert("claude:default".into(), who("claude-org:o1", Some("Max")));
        p.records
            .orgs
            .insert("claude:w1".into(), "claude-org:o1".into());
        let inv = build(p);
        assert_eq!(inv.accounts[0].same_as, None);
        assert_eq!(inv.accounts[1].same_as.as_deref(), Some("This Mac"));
        // Only This Mac counts toward what there is.
        assert_eq!(inv.totals.accounts, 1);
    }

    /// Right after "Add an account": the new sign-in's read named the
    /// organization This Mac is already signed in to, so the add flow says
    /// at once that it's the same account (by This Mac's id), rather than
    /// keeping a duplicate quietly.
    #[test]
    fn a_just_added_account_that_is_already_here_is_said_at_once() {
        use crate::commands::agents_usage::twin_of;
        let mut p = parts();
        p.identities
            .insert("claude:default".into(), who("claude-org:o1", Some("Max")));
        // Before its first read: nothing known, nothing said.
        let before = build(parts());
        assert_eq!(twin_of(&before, Engine::Claude, "w1").same_as, None);
        p.records
            .orgs
            .insert("claude:w1".into(), "claude-org:o1".into());
        let inv = build(p);
        assert_eq!(
            twin_of(&inv, Engine::Claude, "w1").same_as.as_deref(),
            Some("default")
        );
        assert_eq!(twin_of(&inv, Engine::Claude, "default").same_as, None);
        // Another account: nothing to say.
        let mut q = parts();
        q.identities
            .insert("claude:default".into(), who("claude-org:o1", Some("Max")));
        q.records
            .orgs
            .insert("claude:w1".into(), "claude-org:o2".into());
        assert_eq!(twin_of(&build(q), Engine::Claude, "w1").same_as, None);
    }

    #[test]
    fn same_organization_on_a_team_plan_is_not_the_same_account() {
        let row = |key: &str, org: Option<&str>, plan: Option<&str>| {
            (
                key.to_string(),
                true,
                org.map(str::to_string),
                plan.map(str::to_string),
            )
        };
        assert_eq!(
            same_as(&[row("a", Some("o"), Some("Team")), row("b", Some("o"), None),]),
            vec![None, None]
        );
        // A different org, or none known: two accounts.
        assert_eq!(
            same_as(&[
                row("a", Some("o"), None),
                row("b", Some("p"), None),
                row("c", None, None)
            ]),
            vec![None, None, None]
        );
        // Not signed in: nothing to compare.
        let mut out = row("b", Some("o"), None);
        out.1 = false;
        assert_eq!(same_as(&[row("a", Some("o"), None), out]), vec![None, None]);
        assert_eq!(
            same_as(&[
                row("a", Some("o"), Some("max")),
                row("b", Some("o"), None),
                row("c", Some("o"), None)
            ]),
            vec![None, Some(0), Some(0)]
        );
    }

    #[test]
    fn a_reading_belongs_only_to_the_account_it_came_from() {
        let inv = build(parts());
        let this_mac = &inv.accounts[0];
        let work = &inv.accounts[1];
        assert!(this_mac.windows.is_empty(), "never someone else's reading");
        assert_eq!(work.windows.len(), 1);
        // Codex isn't installed: listed as an engine, no accounts shown.
        assert!(inv.accounts.iter().all(|a| a.engine == Engine::Claude));
        assert!(!inv.engines[1].installed);
        // Turns go to the first account in order.
        assert!(this_mac.next && !work.next);
        assert_eq!(inv.engines[0].next_account.as_deref(), Some("This Mac"));
        // The list of ideas for leftover usage is gone: never offered.
        assert!(inv.spare.is_empty() && inv.backlog.is_empty());
    }

    #[test]
    fn with_no_source_recorded_a_reading_is_given_only_to_a_lone_account() {
        let mut p = parts();
        p.reading_from = vec![];
        let inv = build(p);
        assert!(inv.accounts.iter().all(|a| a.windows.is_empty()));

        let mut p = parts();
        p.reading_from = vec![];
        p.candidates.remove(1);
        let inv = build(p);
        assert_eq!(inv.accounts[0].windows.len(), 1);
    }

    #[test]
    fn an_archived_reading_fills_the_other_account_and_past_windows_drop() {
        let mut p = parts();
        p.archived.insert(
            "claude:default".into(),
            Quota {
                engine: Engine::Claude,
                windows: vec![
                    window("seven_day", 70.0, 3 * 86_400_000),
                    window("five_hour", 5.0, -1),
                ],
                plan: None,
            },
        );
        let inv = build(p);
        let this_mac = &inv.accounts[0];
        assert_eq!(this_mac.windows.len(), 1);
        assert_eq!(this_mac.windows[0].kind, "seven_day");
    }

    #[test]
    fn a_check_without_a_turn_newer_than_the_last_turn_wins_and_totals_follow() {
        let mut p = parts();
        // Work's last turn said 40% a minute ago; a check just now says 55%.
        let mut fresh = window("five_hour", 55.0, 30 * 60_000);
        fresh.observed_at = NOW;
        p.archived.insert(
            "claude:w1".into(),
            Quota {
                engine: Engine::Claude,
                windows: vec![fresh],
                plan: Some("max".into()),
            },
        );
        // This Mac couldn't be read, and says why.
        p.checks.insert(
            "claude:default".into(),
            usage_plan::Check {
                at: NOW,
                outcome: usage_plan::CheckOutcome::CantRead,
                why: Some("Its sign-in can't read limits without a turn".into()),
                via: None,
            },
        );
        let inv = build(p);
        let work = &inv.accounts[1];
        assert_eq!(work.windows[0].used_percent, Some(55.0));
        assert_eq!(work.plan.as_deref(), Some("max"));
        assert_eq!(inv.totals.accounts, 2);
        assert_eq!((inv.totals.read, inv.totals.room), (1, 1));
        let text = overview_text(&inv, &chrono::Utc);
        assert!(text.contains("TOTAL COMPUTE"));
        assert!(
            text.contains("2 accounts (Claude Code 2). Room now on 1 of 1 read (1 not read yet).")
        );
        assert!(text.contains("5-hour limits: 1 of 1 account has room"));
        assert!(text.contains("can't be read without a turn: its sign-in can't read limits"));
    }

    #[test]
    fn an_accounts_pace_is_served_from_its_own_readings_and_labelled() {
        let mut p = parts();
        // Work's five-hour window: 10 → 25 → 40% over the last hour (30 points
        // an hour), resetting in 3 hours: the 60 points left go in 2.
        let reset = NOW + 3 * 60 * 60_000;
        p.engine_readings[0].windows = vec![QuotaWindow {
            resets_at: Some(reset),
            ..window("five_hour", 40.0, 0)
        }];
        let sample = |used: f64, ago_min: i64| forecast::Sample {
            kind: "five_hour".into(),
            resets_at: Some(reset),
            used,
            tokens: 0,
            at: NOW - ago_min * 60_000,
        };
        p.samples.insert(
            "claude:w1".into(),
            vec![sample(10.0, 61), sample(25.0, 31), sample(40.0, 1)],
        );
        let inv = build(p);
        let (this_mac, work) = (&inv.accounts[0], &inv.accounts[1]);
        assert!(this_mac.pace.is_empty(), "no readings of its own");
        assert_eq!(work.pace.len(), 1);
        let pace = &work.pace[0];
        assert!(pace.estimate);
        assert_eq!(pace.reaches_at, NOW - 60_000 + 2 * 60 * 60_000);
        let text = overview_text(&inv, &chrono::Utc);
        assert!(text.contains("at the recent pace its 5-hour limit would run out"));
        assert!(text.contains("ESTIMATE from 3 readings over 60 minutes"));
        let json = serde_json::to_value(this_mac).unwrap();
        assert!(json.get("pace").is_none(), "absent, not empty, with none");
    }
}

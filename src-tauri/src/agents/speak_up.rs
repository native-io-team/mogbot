//! Speaks up when open work will be blocked: "if we need more compute, more
//! usage, it tells you" (Julian, 8 Dec 2026).
//!
//! An open job (`jobs`, Open or Returned) runs when its owner next wakes:
//! the owner's earliest routine still due, else now. It is blocked when, at
//! that time:
//!
//! - **usage, a reading**: every account its owner could run on is out of
//!   usage past then (`wallet::Account::out`, as the engine reported);
//! - **usage, an estimate**: every one that isn't out runs out before then
//!   and refills after, at its recent pace (`forecast::pace`). Always said
//!   as an estimate;
//! - **no account**: its engine has no signed-in account at all;
//! - **disk**: this Mac is under the floor (`disk::FLOOR_BYTES`), where
//!   installs and clones ask first.
//!
//! Each cause is said once a day ([`DAY_MS`]), as one line in the Chief's
//! chat and one notification, naming the jobs, what blocks them and what
//! they would need ("another Claude Code account", "switch Finance to
//! Codex", "about 3 GB freed"). Readings only; no reading, no line.
//!
//! Wiring (Builder's): [`check`] after a turn ends; it looks at most every
//! [`CHECK_EVERY_MS`]. [`lines`] is the pure decision.

use std::collections::BTreeMap;
use std::sync::Mutex;

use chrono::TimeZone;
use tauri::AppHandle;

use super::engine::Engine;
use super::forecast::Pace;
use super::saver::Seat;
use super::store::{self, MessageKind, OrLog};

/// A cause is said at most once in this long.
pub const DAY_MS: i64 = 24 * 60 * 60 * 1000;
/// [`check`] looks at most this often.
pub const CHECK_EVERY_MS: i64 = 10 * 60_000;
/// Where the times each cause was last said are kept (agents root).
pub const SAID_FILE: &str = "speak-up-said.json";
/// Asks are cut to this many characters in a line.
const ASK_CHARS: usize = 60;
/// Decimal gigabytes, as `disk` counts them.
const GB: u64 = 1_000_000_000;
/// Jobs named in one line; the rest are counted.
const NAMED: usize = 3;

/// An open job, as far as the decision needs.
#[derive(Debug, Clone, PartialEq)]
pub struct OpenJob {
    pub owner: String,
    pub engine: Engine,
    /// The one account its owner is set to, if any.
    pub pinned: Option<String>,
    pub ask: String,
    /// When it next runs: its owner's earliest routine due, else now.
    pub wake_at: i64,
}

/// One engine's accounts, and the pace of each that has one (seat id, the
/// first window to run out at its recent rate).
#[derive(Debug, Clone, PartialEq)]
pub struct EngineSeats {
    pub engine: Engine,
    pub seats: Vec<Seat>,
    pub paces: Vec<(String, Pace)>,
}

#[derive(Debug, Clone, Default, PartialEq)]
pub struct World {
    pub jobs: Vec<OpenJob>,
    pub engines: Vec<EngineSeats>,
    /// Free disk, when it could be read.
    pub free_disk: Option<u64>,
}

/// One thing to say: `key` is the cause, said once a day.
#[derive(Debug, Clone, PartialEq)]
pub struct Line {
    pub key: String,
    pub text: String,
    /// Rests on an estimate, not a reading.
    pub estimate: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Cause {
    /// Every account out past the wake, as reported.
    Out(Engine),
    /// Runs out before the wake, by estimate.
    Pace(Engine),
    NoAccount(Engine),
}

fn usable(seat: &Seat) -> bool {
    seat.signed_in != Some(false)
}

/// Out at `at`, as reported (a limit with no reset known counts as out).
fn out_at(seat: &Seat, at: i64) -> bool {
    match seat.out {
        Some(Some(t)) => t > at,
        Some(None) => true,
        None => false,
    }
}

fn seats_for<'a>(world: &'a World, job: &OpenJob) -> Vec<&'a Seat> {
    let all = world
        .engines
        .iter()
        .find(|e| e.engine == job.engine)
        .map(|e| e.seats.iter().filter(|s| usable(s)).collect::<Vec<_>>())
        .unwrap_or_default();
    match &job.pinned {
        Some(p) if all.iter().any(|s| &s.id == p) => {
            all.into_iter().filter(|s| &s.id == p).collect()
        }
        _ => all,
    }
}

/// Another engine with an account that has room at `at`.
fn other_with_room(world: &World, engine: Engine, at: i64) -> Option<Engine> {
    world
        .engines
        .iter()
        .filter(|e| e.engine != engine)
        .find(|e| e.seats.iter().any(|s| usable(s) && !out_at(s, at)))
        .map(|e| e.engine)
}

/// The pace that runs `seat` out before `at` and refills after it.
fn runs_out_before<'a>(world: &'a World, engine: Engine, seat: &Seat, at: i64) -> Option<&'a Pace> {
    world
        .engines
        .iter()
        .find(|e| e.engine == engine)?
        .paces
        .iter()
        .filter(|(id, p)| *id == seat.id && p.reaches_at <= at && p.resets_at > at)
        .map(|(_, p)| p)
        .min_by_key(|p| p.reaches_at)
}

fn cause(world: &World, job: &OpenJob) -> Option<Cause> {
    let seats = seats_for(world, job);
    if seats.is_empty() {
        return Some(Cause::NoAccount(job.engine));
    }
    let open: Vec<&&Seat> = seats.iter().filter(|s| !out_at(s, job.wake_at)).collect();
    if open.is_empty() {
        return Some(Cause::Out(job.engine));
    }
    open.iter()
        .all(|s| runs_out_before(world, job.engine, s, job.wake_at).is_some())
        .then_some(Cause::Pace(job.engine))
}

fn cut(ask: &str) -> String {
    let first = ask
        .lines()
        .map(str::trim)
        .find(|l| !l.is_empty())
        .unwrap_or("");
    if first.chars().count() <= ASK_CHARS {
        first.to_string()
    } else {
        let s: String = first.chars().take(ASK_CHARS - 1).collect();
        format!("{}…", s.trim_end())
    }
}

/// "15:10" today, else "Thu 15:10".
fn clock<Tz: TimeZone>(tz: &Tz, at: i64, now: i64) -> String
where
    Tz::Offset: std::fmt::Display,
{
    let (Some(t), Some(n)) = (
        tz.timestamp_millis_opt(at).single(),
        tz.timestamp_millis_opt(now).single(),
    ) else {
        return String::new();
    };
    if t.date_naive() == n.date_naive() {
        t.format("%H:%M").to_string()
    } else {
        t.format("%a %H:%M").to_string()
    }
}

fn job_list<Tz: TimeZone>(jobs: &[&OpenJob], tz: &Tz, now: i64) -> String
where
    Tz::Offset: std::fmt::Display,
{
    let mut named: Vec<String> = jobs
        .iter()
        .take(NAMED)
        .map(|j| {
            let when = if j.wake_at > now + 60_000 {
                format!(" (next run {})", clock(tz, j.wake_at, now))
            } else {
                String::new()
            };
            format!("{}'s “{}”{when}", j.owner, cut(&j.ask))
        })
        .collect();
    if jobs.len() > NAMED {
        named.push(format!("{} more", jobs.len() - NAMED));
    }
    named.join(", ")
}

fn owners(jobs: &[&OpenJob]) -> String {
    let mut names: Vec<&str> = Vec::new();
    for j in jobs {
        if !names.contains(&j.owner.as_str()) {
            names.push(&j.owner);
        }
    }
    names.join(" and ")
}

/// What it would take: another account of `engine`, or moving the owners
/// to an engine with room.
fn need(world: &World, engine: Engine, jobs: &[&OpenJob], first: &str) -> String {
    let at = jobs.iter().map(|j| j.wake_at).max().unwrap_or(0);
    match other_with_room(world, engine, at) {
        Some(o) => format!("{first}, or switch {} to {}", owners(jobs), o.label()),
        None => first.to_string(),
    }
}

/// What to say about `world` at `now`, one line per cause. Pure.
pub fn lines<Tz: TimeZone>(world: &World, tz: &Tz, now: i64) -> Vec<Line>
where
    Tz::Offset: std::fmt::Display,
{
    // In the order the jobs come, one entry per cause.
    let mut by: Vec<(Cause, Vec<&OpenJob>)> = Vec::new();
    for job in &world.jobs {
        if let Some(c) = cause(world, job) {
            match by.iter_mut().find(|(k, _)| *k == c) {
                Some((_, jobs)) => jobs.push(job),
                None => by.push((c, vec![job])),
            }
        }
    }
    let mut out = Vec::new();
    for (c, jobs) in &by {
        let list = job_list(jobs, tz, now);
        let line = match *c {
            Cause::NoAccount(e) => Line {
                key: format!("account:{}", e.label()),
                text: format!(
                    "Blocked: {list}. It runs on {e}, and no {e} account is signed in. It would need {}.",
                    need(world, e, jobs, &format!("a signed-in {} account", e.label())),
                    e = e.label()
                ),
                estimate: false,
            },
            Cause::Out(e) => {
                let at = jobs.iter().map(|j| j.wake_at).max().unwrap_or(now);
                let back = world
                    .engines
                    .iter()
                    .find(|x| x.engine == e)
                    .into_iter()
                    .flat_map(|x| x.seats.iter())
                    .filter(|s| usable(s))
                    .filter_map(|s| s.out.flatten())
                    .filter(|&t| t > at)
                    .min();
                let until = match back {
                    Some(t) => format!("out of usage until {}, as reported", clock(tz, t, now)),
                    None => "out of usage, with no refill time reported".to_string(),
                };
                Line {
                    key: format!("usage:{}", e.label()),
                    text: format!(
                        "Blocked by usage: {list}. Every {e} account it can use is {until}. It would need {}.",
                        need(world, e, jobs, &format!("another {} account", e.label())),
                        e = e.label()
                    ),
                    estimate: false,
                }
            }
            Cause::Pace(e) => {
                let paces: Vec<&Pace> = jobs
                    .iter()
                    .flat_map(|j| {
                        seats_for(world, j)
                            .into_iter()
                            .filter_map(|s| runs_out_before(world, e, s, j.wake_at))
                            .collect::<Vec<_>>()
                    })
                    .collect();
                let reach = paces.iter().map(|p| p.reaches_at).max().unwrap_or(now);
                let refill = paces.iter().map(|p| p.resets_at).min().unwrap_or(now);
                Line {
                    key: format!("usage:{}", e.label()),
                    text: format!(
                        "Likely blocked by usage, an estimate from recent use: {list}. {e} runs out around {}, and the refill is {}. It would need {}.",
                        clock(tz, reach, now),
                        clock(tz, refill, now),
                        need(world, e, jobs, &format!("another {} account", e.label())),
                        e = e.label()
                    ),
                    estimate: true,
                }
            }
        };
        out.push(line);
    }
    if let Some(free) = world.free_disk.filter(|f| *f < super::disk::FLOOR_BYTES) {
        if !world.jobs.is_empty() {
            let all: Vec<&OpenJob> = world.jobs.iter().collect();
            let short = super::disk::FLOOR_BYTES + super::disk::REARM_BYTES - free;
            let gb = short.div_ceil(GB);
            out.push(Line {
                key: "disk".to_string(),
                text: format!(
                    concat!(
                        "Blocked by disk: {}. This ",
                        crate::computer::noun!(),
                        " has {} free, under the {} floor, so installs and clones ask first. It would need about {} GB freed."
                    ),
                    job_list(&all, tz, now),
                    super::disk::gb(free),
                    super::disk::gb(super::disk::FLOOR_BYTES),
                    gb
                ),
                estimate: false,
            });
        }
    }
    out
}

/// Whether `key` may be said at `now`, given when each was last said. Pure.
pub fn due(said: &BTreeMap<String, i64>, key: &str, now: i64) -> bool {
    said.get(key).is_none_or(|&t| now - t >= DAY_MS)
}

/* ------------------------------------------------------------ the app */

/// When [`check`] last looked.
static LAST: Mutex<i64> = Mutex::new(0);

/// The world as the app knows it now, from disk: open jobs, each engine's
/// accounts and their pace, free disk.
pub fn world(now: i64) -> World {
    let agents = store::list().unwrap_or_default();
    let mut jobs = Vec::new();
    for a in agents.iter().filter(|a| !a.hidden) {
        let wake = a
            .check_ins
            .iter()
            .filter(|c| !c.paused && c.next_at >= now)
            .map(|c| c.next_at)
            .min()
            .unwrap_or(now);
        for j in super::jobs::list(&a.id) {
            if matches!(
                j.status,
                super::jobs::Status::Open | super::jobs::Status::Returned
            ) {
                jobs.push(OpenJob {
                    owner: a.name.clone(),
                    engine: a.engine,
                    pinned: a.account.clone(),
                    ask: j.ask.clone(),
                    wake_at: wake,
                });
            }
        }
    }
    let (_, samples) = super::usage_plan::readings();
    let mut engines = Vec::new();
    for engine in Engine::ALL {
        if !jobs.iter().any(|j| j.engine == engine) && engine == Engine::OpenCode {
            continue;
        }
        let seats = super::saver::seats(engine, now);
        let paces = seats
            .iter()
            .filter_map(|s| {
                let key = super::usage_plan::account_key(engine, &s.id);
                let mine = samples.get(&key)?;
                s.windows
                    .iter()
                    .filter_map(|w| super::forecast::pace(mine, w, now))
                    .min_by_key(|p| p.reaches_at)
                    .map(|p| (s.id.clone(), p))
            })
            .collect();
        engines.push(EngineSeats {
            engine,
            seats,
            paces,
        });
    }
    World {
        jobs,
        engines,
        free_disk: super::disk::free_now(),
    }
}

fn said_path() -> Option<std::path::PathBuf> {
    store::agents_root().ok().map(|r| r.join(SAID_FILE))
}

/// After a turn ends (Builder wires it in `drain`): at most every
/// [`CHECK_EVERY_MS`], says each new cause once a day in the Chief's chat,
/// with one notification. Returns what it said.
pub fn check(app: &AppHandle) -> Vec<Line> {
    let now = store::now_ms();
    {
        let mut last = LAST.lock().unwrap_or_else(|e| e.into_inner());
        if now - *last < CHECK_EVERY_MS {
            return Vec::new();
        }
        *last = now;
    }
    let world = world(now);
    if world.jobs.is_empty() {
        return Vec::new();
    }
    let Some(path) = said_path() else {
        return Vec::new();
    };
    let mut said: BTreeMap<String, i64> = std::fs::read_to_string(&path)
        .ok()
        .and_then(|s| serde_json::from_str(&s).ok())
        .unwrap_or_default();
    let fresh: Vec<Line> = lines(&world, &chrono::Local, now)
        .into_iter()
        .filter(|l| due(&said, &l.key, now))
        .collect();
    if fresh.is_empty() {
        return fresh;
    }
    let Some(chief) = store::list()
        .ok()
        .and_then(|all| all.into_iter().find(|a| a.is_main))
    else {
        return Vec::new();
    };
    for l in &fresh {
        said.insert(l.key.clone(), now);
        let note = super::runner::new_message(&chief.id, MessageKind::Note, l.text.clone());
        let _ = super::runner::record(app, note);
    }
    if let Ok(json) = serde_json::to_string(&said) {
        store::write_atomic(&path, json.as_bytes()).or_log("what speak-up has said");
    }
    super::notify::alert_user(app, &chief.id, &fresh[0].text);
    tracing::info!(
        count = fresh.len(),
        "[Agents] speak-up: said what blocks open jobs"
    );
    fresh
}

#[cfg(test)]
#[path = "speak_up_tests.rs"]
mod tests;

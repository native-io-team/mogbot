//! Jobs with a done-check and a fresh checker.
//!
//! Every ask from the user becomes a job with one owner and a done-check
//! written at the start: one line naming the thing they will see (a link, a
//! picture, a clip, a date and its owner), never an activity (`checker`).
//! When the owner says done, a sealed checker with fresh context, which sees
//! only the ask word for word, the done-check and the owner's result, answers
//! `send` or `return: <what's missing>`.
//!
//! - **One more go, then the truth.** A return gives the owner one more go
//!   ([`MAX_GOES`] in all) with what's missing as an app note
//!   ([`owner_note`]). A send closes it **Verified**; a second return, or a
//!   check that couldn't run, closes it **Claimed**: the owner says it's done
//!   and nothing independent agrees. Never Verified without a send.
//! - **The app keeps the record**, beside the task line it belongs to (keyed
//!   by the task's id), in the owner's home (`jobs.json`); the task list
//!   (`tasks`) is untouched. Each attempt keeps what the check spent
//!   (`checker::Spend`), so its cost and latency per job are read from the
//!   record ([`spend_summary`]), never estimated.
//! - **One check at a time per job.** A done while a check runs is refused;
//!   a check that never came back (the app quit) can be run again after
//!   [`STALE_CHECK_MS`].
//!
//! Wiring (Builder's): [`open`] when an ask becomes a task, [`done`] when the
//! owner marks it done, [`Next`] says what to do with the owner's turn.

use std::path::{Path, PathBuf};
use std::sync::Mutex;

use serde::{Deserialize, Serialize};

use super::checker::{self, BarSource, OwnerResult, Spend, Verdict};
use super::engine::Engine;
use super::store;

/// Goes the owner gets: the first, and one more after a return.
pub const MAX_GOES: usize = 2;
/// A check older than this that never answered may be run again (ms).
pub const STALE_CHECK_MS: i64 = 5 * 60_000;
/// Closed jobs kept per owner (the newest).
pub const KEEP_CLOSED: usize = 200;

/// Where a job stands.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Status {
    /// The owner is on it.
    #[default]
    Open,
    /// The owner said done; the checker is reading it.
    Checking,
    /// The checker returned it; the owner has its one more go.
    Returned,
    /// The checker said send.
    Verified,
    /// The owner says done; nothing independent agrees (returned twice, or
    /// the check couldn't run).
    Claimed,
}

impl Status {
    pub fn is_closed(self) -> bool {
        matches!(self, Status::Verified | Status::Claimed)
    }

    /// The word the user sees (when the screens come).
    pub fn word(self) -> &'static str {
        match self {
            Status::Open => "Running",
            Status::Checking => "Checking",
            Status::Returned => "Running",
            Status::Verified => "Verified",
            Status::Claimed => "Claimed",
        }
    }
}

/// What came of one check.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "outcome", rename_all = "snake_case")]
pub enum Outcome {
    Send,
    Return {
        missing: String,
    },
    /// The check couldn't run or didn't answer.
    Failed {
        why: String,
    },
}

/// One go: what the owner handed in and what the check made of it.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Attempt {
    pub at: i64,
    pub result: OwnerResult,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub outcome: Option<Outcome>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub spend: Option<Spend>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub checked_at: Option<i64>,
}

/// A job's record.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Job {
    /// The task line it belongs to.
    pub task_id: String,
    pub owner_id: String,
    /// The user's ask, word for word.
    pub ask: String,
    /// The message that asked, when known.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ask_msg: Option<String>,
    /// The done-check, written at the start.
    pub done_check: String,
    #[serde(default)]
    pub bar_source: BarSource,
    /// What writing the done-check spent (empty when it was given).
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub bar_spend: Vec<Spend>,
    pub opened_at: i64,
    #[serde(default)]
    pub status: Status,
    #[serde(default)]
    pub attempts: Vec<Attempt>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub closed_at: Option<i64>,
}

/// What to do with the owner's turn after a done.
#[derive(Debug, Clone, PartialEq)]
pub enum Next {
    /// Verified: send the result as it is.
    Send,
    /// Returned: the owner gets one more go with this app note.
    OneMoreGo { note: String },
    /// Closed Claimed: send it, saying it wasn't independently checked.
    Claimed { why: String },
}

/// The app note an owner's one more go starts with. Pure.
pub fn owner_note(missing: &str) -> String {
    format!(
        "The check sent this back before it reached the user: {missing} This is your one more go: deliver what the done-check names. If it's still missing after this, it goes to them as Claimed, not Verified."
    )
}

/// What a Claimed job's note to the user says. Pure.
pub fn claimed_why(outcome: &Outcome) -> String {
    match outcome {
        Outcome::Return { missing } => format!("Returned twice; still missing: {missing}"),
        Outcome::Failed { why } => format!("The check couldn't run: {why}"),
        Outcome::Send => String::new(),
    }
}

impl Job {
    /// A new job with its done-check. The ask is kept word for word (clipped
    /// to `checker::MAX_ASK`). Pure.
    pub fn new(
        owner_id: &str,
        task_id: &str,
        ask: &str,
        done_check: &str,
        bar_source: BarSource,
        now: i64,
    ) -> Job {
        Job {
            task_id: task_id.to_string(),
            owner_id: owner_id.to_string(),
            ask: ask.chars().take(checker::MAX_ASK).collect(),
            ask_msg: None,
            done_check: done_check.chars().take(checker::MAX_BAR).collect(),
            bar_source,
            bar_spend: Vec::new(),
            opened_at: now,
            status: Status::Open,
            attempts: Vec::new(),
            closed_at: None,
        }
    }

    /// The goes used so far.
    pub fn goes(&self) -> usize {
        self.attempts.len()
    }

    /// The owner says done: a new attempt, the job goes to Checking. Refused
    /// when closed, or while a check (not yet stale) runs. Pure.
    pub fn claim(&mut self, result: OwnerResult, now: i64) -> Result<(), String> {
        match self.status {
            Status::Verified | Status::Claimed => {
                return Err(format!(
                    "This job is already closed ({}).",
                    self.status.word()
                ))
            }
            Status::Checking => {
                let since = self.attempts.last().map(|a| a.at).unwrap_or(0);
                if now - since < STALE_CHECK_MS {
                    return Err("A check of this job is already running.".into());
                }
                // The check never came back: this done replaces that go.
                self.attempts.pop();
            }
            Status::Open | Status::Returned => {}
        }
        self.attempts.push(Attempt {
            at: now,
            result,
            outcome: None,
            spend: None,
            checked_at: None,
        });
        self.status = Status::Checking;
        Ok(())
    }

    /// The check's outcome on the latest attempt, and what follows. Pure.
    pub fn apply(&mut self, outcome: Outcome, spend: Option<Spend>, now: i64) -> Next {
        let goes = self.goes();
        if let Some(a) = self.attempts.last_mut() {
            a.outcome = Some(outcome.clone());
            a.spend = spend;
            a.checked_at = Some(now);
        }
        let next = match &outcome {
            Outcome::Send => {
                self.status = Status::Verified;
                Next::Send
            }
            Outcome::Return { missing } if goes < MAX_GOES => {
                self.status = Status::Returned;
                return Next::OneMoreGo {
                    note: owner_note(missing),
                };
            }
            Outcome::Return { .. } | Outcome::Failed { .. } => {
                self.status = Status::Claimed;
                Next::Claimed {
                    why: claimed_why(&outcome),
                }
            }
        };
        self.closed_at = Some(now);
        next
    }
}

/* -------------------------------------------------------------- record */

static LOCK: Mutex<()> = Mutex::new(());

fn path(owner_id: &str) -> Option<PathBuf> {
    Some(store::agent_home(owner_id).ok()?.join("jobs.json"))
}

/// The jobs in a file (none when it's missing or unreadable).
pub fn read_from(p: &Path) -> Vec<Job> {
    std::fs::read_to_string(p)
        .ok()
        .and_then(|raw| serde_json::from_str(&raw).ok())
        .unwrap_or_default()
}

/// Keep every open job and the newest [`KEEP_CLOSED`] closed ones. Pure.
pub fn prune(jobs: &mut Vec<Job>) {
    let mut closed: Vec<(i64, usize)> = jobs
        .iter()
        .enumerate()
        .filter(|(_, j)| j.status.is_closed())
        .map(|(i, j)| (j.closed_at.unwrap_or(j.opened_at), i))
        .collect();
    if closed.len() <= KEEP_CLOSED {
        return;
    }
    closed.sort();
    let drop: std::collections::HashSet<usize> = closed
        .iter()
        .take(closed.len() - KEEP_CLOSED)
        .map(|(_, i)| *i)
        .collect();
    let mut i = 0;
    jobs.retain(|_| {
        let keep = !drop.contains(&i);
        i += 1;
        keep
    });
}

/// Change the jobs in a file under the jobs lock.
pub fn edit_at<T>(p: &Path, f: impl FnOnce(&mut Vec<Job>) -> T) -> Result<T, String> {
    let _g = LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let mut jobs = read_from(p);
    let out = f(&mut jobs);
    prune(&mut jobs);
    let raw = serde_json::to_vec(&jobs).map_err(|e| e.to_string())?;
    store::write_atomic(p, &raw).map_err(|e| e.to_string())?;
    Ok(out)
}

fn edit<T>(owner_id: &str, f: impl FnOnce(&mut Vec<Job>) -> T) -> Result<T, String> {
    if store::is_gone(owner_id) {
        return Err("That agent no longer exists.".into());
    }
    let p = path(owner_id).ok_or("That agent has no home.")?;
    edit_at(&p, f)
}

/// Put `job` in its owner's record (`done_status`: written outside [`open`]).
pub fn record(job: Job) -> Result<(), String> {
    let owner = job.owner_id.clone();
    edit(&owner, |jobs| put(jobs, job))
}

/// The owner's turn ended with no check run: an open job closes **Claimed**
/// (the owner says it's done; nothing independent agrees). The job, when
/// one was open on that line.
pub fn close_claimed(owner_id: &str, task_id: &str, now: i64) -> Result<Option<Job>, String> {
    edit(owner_id, |jobs| {
        let j = jobs
            .iter_mut()
            .find(|j| j.task_id == task_id && !j.status.is_closed())?;
        j.status = Status::Claimed;
        j.closed_at = Some(now);
        Some(j.clone())
    })
}

/// Take a job off its line (its turn failed or was stopped: nothing to claim).
pub fn remove(owner_id: &str, task_id: &str) -> Result<bool, String> {
    edit(owner_id, |jobs| {
        let before = jobs.len();
        jobs.retain(|j| j.task_id != task_id);
        jobs.len() != before
    })
}

/// An owner's jobs.
pub fn list(owner_id: &str) -> Vec<Job> {
    path(owner_id).map(|p| read_from(&p)).unwrap_or_default()
}

/// The job on a task line.
pub fn get(owner_id: &str, task_id: &str) -> Option<Job> {
    list(owner_id).into_iter().find(|j| j.task_id == task_id)
}

/// Put `job` in, replacing the one on its task line. Pure.
pub fn put(jobs: &mut Vec<Job>, job: Job) {
    match jobs.iter_mut().find(|j| j.task_id == job.task_id) {
        Some(j) => *j = job,
        None => jobs.push(job),
    }
}

/* ------------------------------------------------------------------ run */

/// Open a job on a task line: `given` is the done-check that came with it
/// (the Chief's `done_when`); without one the sealed writer writes it from
/// the ask, read by the chat lines `before` it (the 4-6 lines just before,
/// oldest first; the bar writer keeps the newest [`checker::MAX_BEFORE`]). An open job on the same line is kept as it is.
pub async fn open(
    owner_id: &str,
    owner_engine: Engine,
    task_id: &str,
    ask: &str,
    ask_msg: Option<&str>,
    before: &[String],
    given: Option<&str>,
) -> Result<Job, String> {
    if let Some(j) = get(owner_id, task_id).filter(|j| !j.status.is_closed()) {
        return Ok(j);
    }
    let now = store::now_ms();
    let mut job = match given.map(str::trim).filter(|g| !g.is_empty()) {
        Some(bar) => Job::new(owner_id, task_id, ask, bar, BarSource::Given, now),
        None => match checker::setup(owner_engine).await {
            Some(setup) => {
                let (bar, source, spends) = checker::write_bar(&setup, before, ask).await;
                let mut j = Job::new(owner_id, task_id, ask, &bar, source, now);
                log_spend("done-check", task_id, &spends);
                j.bar_spend = spends;
                j
            }
            None => Job::new(
                owner_id,
                task_id,
                ask,
                checker::FALLBACK_BAR,
                BarSource::Fallback,
                now,
            ),
        },
    };
    job.ask_msg = ask_msg.map(str::to_string);
    let out = job.clone();
    edit(owner_id, |jobs| put(jobs, job))?;
    Ok(out)
}

/// The owner says done with `result`: run the fresh check and record it.
/// Without a job on the line there is nothing to check: `Ok(None)`.
pub async fn done(
    owner_id: &str,
    owner_engine: Engine,
    task_id: &str,
    result: OwnerResult,
) -> Result<Option<Next>, String> {
    let now = store::now_ms();
    let claimed = edit(owner_id, |jobs| {
        let Some(j) = jobs.iter_mut().find(|j| j.task_id == task_id) else {
            return Ok::<_, String>(None);
        };
        j.claim(result, now)?;
        Ok(Some((
            j.ask.clone(),
            j.done_check.clone(),
            j.attempts.last().cloned(),
        )))
    })??;
    let Some((ask, bar, Some(attempt))) = claimed else {
        return Ok(None);
    };
    // The check runs outside the lock: it takes seconds.
    let (outcome, spend) = match checker::setup(owner_engine).await {
        None => (
            Outcome::Failed {
                why: "no engine that can check is signed in".into(),
            },
            None,
        ),
        Some(setup) => {
            let (verdict, spend) = checker::check(&setup, &ask, &bar, &attempt.result).await;
            let outcome = match verdict {
                Ok(Verdict::Send) => Outcome::Send,
                Ok(Verdict::Return(missing)) => Outcome::Return { missing },
                Err(why) => Outcome::Failed { why },
            };
            log_spend("check", task_id, std::slice::from_ref(&spend));
            (outcome, Some(spend))
        }
    };
    let next = edit(owner_id, |jobs| {
        let j = jobs.iter_mut().find(|j| j.task_id == task_id)?;
        // Only the attempt this check read: a newer done owns the job now.
        if j.status != Status::Checking || j.attempts.last().map(|a| a.at) != Some(attempt.at) {
            return None;
        }
        Some(j.apply(outcome, spend, store::now_ms()))
    })?;
    Ok(next)
}

fn log_spend(what: &str, task_id: &str, spends: &[Spend]) {
    for s in spends {
        tracing::info!(
            target: "app_lib::timing",
            what,
            task_id,
            engine = s.engine.label(),
            model = s.model.as_deref().unwrap_or("default"),
            wall_ms = s.wall_ms,
            engine_ms = s.engine_ms,
            input_tokens = s.input_tokens,
            cache_read_tokens = s.cache_read_tokens,
            output_tokens = s.output_tokens,
            cost_usd = s.cost_usd,
            "[Timing] job {what}"
        );
    }
}

/* -------------------------------------------------------------- numbers */

/// What checking cost across some jobs, from their records.
#[derive(Debug, Clone, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SpendSummary {
    pub jobs: usize,
    pub checks: usize,
    pub bar_calls: usize,
    pub verified: usize,
    pub claimed: usize,
    pub returns: usize,
    /// Checks per job (closed jobs only).
    pub checks_per_job: f64,
    /// Wall time of the checks: median and 95th percentile (ms).
    pub check_p50_ms: u64,
    pub check_p95_ms: u64,
    /// Dollars as the engine reported them, over the calls that reported.
    pub cost_usd: f64,
    pub calls_with_cost: usize,
    /// Mean dollars per closed job (bar + checks), where every call reported.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cost_per_job_usd: Option<f64>,
}

fn percentile(sorted: &[u64], p: f64) -> u64 {
    if sorted.is_empty() {
        return 0;
    }
    let i = ((sorted.len() as f64 - 1.0) * p).round() as usize;
    sorted[i.min(sorted.len() - 1)]
}

/// The numbers. Pure.
pub fn spend_summary(jobs: &[Job]) -> SpendSummary {
    let mut s = SpendSummary {
        jobs: jobs.len(),
        ..Default::default()
    };
    let mut walls = Vec::new();
    let mut closed = 0usize;
    let mut closed_checks = 0usize;
    let mut job_costs = Vec::new();
    for j in jobs {
        let mut cost = 0.0;
        let mut all_reported = true;
        for sp in &j.bar_spend {
            s.bar_calls += 1;
            match sp.cost_usd {
                Some(c) => {
                    cost += c;
                    s.cost_usd += c;
                    s.calls_with_cost += 1;
                }
                None => all_reported = false,
            }
        }
        for a in &j.attempts {
            let Some(o) = &a.outcome else { continue };
            s.checks += 1;
            if matches!(o, Outcome::Return { .. }) {
                s.returns += 1;
            }
            match &a.spend {
                Some(sp) => {
                    walls.push(sp.wall_ms);
                    match sp.cost_usd {
                        Some(c) => {
                            cost += c;
                            s.cost_usd += c;
                            s.calls_with_cost += 1;
                        }
                        None => all_reported = false,
                    }
                }
                None => all_reported = false,
            }
        }
        match j.status {
            Status::Verified => s.verified += 1,
            Status::Claimed => s.claimed += 1,
            _ => {}
        }
        if j.status.is_closed() {
            closed += 1;
            closed_checks += j.attempts.iter().filter(|a| a.outcome.is_some()).count();
            if all_reported {
                job_costs.push(cost);
            }
        }
    }
    walls.sort_unstable();
    s.check_p50_ms = percentile(&walls, 0.5);
    s.check_p95_ms = percentile(&walls, 0.95);
    if closed > 0 {
        s.checks_per_job = closed_checks as f64 / closed as f64;
    }
    if !job_costs.is_empty() && job_costs.len() == closed {
        s.cost_per_job_usd = Some(job_costs.iter().sum::<f64>() / closed as f64);
    }
    s
}

/// Every owner's jobs, for the numbers.
pub fn all() -> Vec<Job> {
    store::list()
        .unwrap_or_default()
        .iter()
        .flat_map(|a| list(&a.id))
        .collect()
}

#[cfg(test)]
#[path = "jobs_tests.rs"]
mod tests;

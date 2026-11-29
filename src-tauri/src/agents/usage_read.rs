//! Each Codex account's plan limits, read without running a turn, so the
//! usage view can say what *each* account has rather than only the one that
//! ran last. Only what an engine said is kept, with when (`quota.rs`'s rule).
//!
//! - **Codex** (protocol verified against 0.166; *not* against a signed-in
//!   account, none here): `codex app-server` with the account's
//!   `CODEX_HOME`, `initialize` then `account/rateLimits/read`, and nothing
//!   else: no thread, no turn. Signed out it answers "codex account
//!   authentication required to read rate limits" (verified).
//! - **Claude Code is never read here.** Anthropic's Claude Code terms say
//!   developers "may not collect, store, or intermediate Claude.ai
//!   credentials or session tokens", so nothing in this app reads Claude
//!   Code's sign-in (its Keychain item or its `.credentials.json`) or calls
//!   Anthropic with it. A Claude account's limits come only from what Claude
//!   Code itself reports during a turn (its `rate_limit_event`, read in
//!   `quota.rs` and kept per account by the turn, `usage_plan::archive`),
//!   shown with that reading's age; until an agent runs on it, "No reading
//!   yet". `the_app_never_reads_claude_codes_sign_in` holds this.
//!
//! Checks run on open and every [`EVERY`] while the app is open, and on
//! demand when someone looks ([`refresh_if_stale`]), one at a time.

use serde_json::{json, Value};
use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use std::time::Duration;
use tauri::{AppHandle, Emitter};

use super::engine::Engine;
use super::quota::Quota;
use super::usage_plan::{self, Check, CheckOutcome};
use super::wallet::{self, Account};

/// How often every account is read while the app is open.
pub const EVERY: Duration = Duration::from_secs(10 * 60);
/// The first check after launch waits this long, so it doesn't add to start-up.
const FIRST_AFTER: Duration = Duration::from_secs(20);
/// A check asked for by someone looking is skipped within this of the last.
const FRESH_FOR: Duration = Duration::from_secs(2 * 60);
const CODEX_TIMEOUT: Duration = Duration::from_secs(15);

/// What one check said.
#[derive(Debug, Clone, PartialEq)]
pub enum Answer {
    Read(Quota),
    NoPlan,
    CantRead(String),
    Failed(String),
}

/// Whether `engine`'s accounts are read here between turns: only those whose
/// engine offers a way that never touches its sign-in (Codex's app-server).
pub fn read_between_turns(engine: Engine) -> bool {
    engine == Engine::Codex
}

/* ------------------------------------------------------------- Codex */

const CODEX_READ_ID: u64 = 2;

/// The lines written to `codex app-server`: the handshake and the read.
pub fn codex_requests() -> Vec<Value> {
    vec![
        json!({ "jsonrpc": "2.0", "id": 1, "method": "initialize", "params": {
            "clientInfo": { "name": crate::brand::SLUG, "title": crate::brand::NAME, "version": env!("CARGO_PKG_VERSION") },
            "capabilities": null,
        }}),
        json!({ "jsonrpc": "2.0", "method": "initialized", "params": {} }),
        json!({ "jsonrpc": "2.0", "id": CODEX_READ_ID, "method": "account/rateLimits/read",
            "params": { "excludeResetCreditDetails": true } }),
    ]
}

/// One line from the app-server: the answer, once it's the read's (or the
/// handshake failed). `None`: keep reading.
pub fn codex_answer(line: &str, now: i64) -> Option<Answer> {
    let v: Value = serde_json::from_str(line.trim()).ok()?;
    let id = v.get("id").and_then(Value::as_u64)?;
    if v.get("method").is_some() {
        return None; // a request from the server, not an answer
    }
    let error = v.pointer("/error/message").and_then(Value::as_str);
    match (id, error) {
        (1, Some(_)) => Some(Answer::Failed("Codex didn't start".into())),
        (CODEX_READ_ID, Some(m)) if m.to_lowercase().contains("authentication") => {
            Some(Answer::CantRead("Not signed in".into()))
        }
        (CODEX_READ_ID, Some(_)) => Some(Answer::Failed("This Codex can't say".into())),
        (CODEX_READ_ID, None) => Some(
            super::quota::from_codex(&v["result"]["rateLimits"], now)
                .map_or(Answer::NoPlan, Answer::Read),
        ),
        _ => None,
    }
}

/// Ask `binary`'s app-server, as `account`, for its rate limits.
pub async fn read_codex(binary: &Path, account: &Account, now: i64) -> Answer {
    use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
    let mut cmd = crate::utils::create_tokio_command(binary);
    cmd.arg("app-server")
        .env("PATH", crate::utils::get_extended_path())
        .envs(wallet::env_for(account))
        .current_dir(std::env::temp_dir())
        .stdin(std::process::Stdio::piped())
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::null())
        .kill_on_drop(true);
    let Ok(mut child) = cmd.spawn() else {
        return Answer::Failed("Codex didn't start".into());
    };
    let (Some(mut stdin), Some(stdout)) = (child.stdin.take(), child.stdout.take()) else {
        return Answer::Failed("Codex didn't start".into());
    };
    let talk = async {
        for line in codex_requests() {
            let mut text = line.to_string();
            text.push('\n');
            if stdin.write_all(text.as_bytes()).await.is_err() {
                return Answer::Failed("Codex closed".into());
            }
        }
        let _ = stdin.flush().await;
        let mut lines = BufReader::new(stdout).lines();
        while let Ok(Some(line)) = lines.next_line().await {
            if let Some(answer) = codex_answer(&line, now) {
                return answer;
            }
        }
        Answer::Failed("Codex closed without saying".into())
    };
    let answer = tokio::time::timeout(CODEX_TIMEOUT, talk)
        .await
        .unwrap_or_else(|_| Answer::Failed("Codex didn't answer in time".into()));
    let _ = child.kill().await;
    answer
}

/* ---------------------------------------------------------- recording */

/// Keep what a check said about `account`. True when what's shown changed.
pub fn record(account: &Account, answer: Answer, of_engine: usize, now: i64) -> bool {
    let engine = account.engine;
    let (outcome, why) = match &answer {
        Answer::Read(_) => (CheckOutcome::Read, None),
        Answer::NoPlan => (CheckOutcome::NoPlan, None),
        Answer::CantRead(w) => (CheckOutcome::CantRead, Some(w.clone())),
        Answer::Failed(w) => (CheckOutcome::Failed, Some(w.clone())),
    };
    let mut changed = usage_plan::set_check(
        engine,
        &account.id,
        Check {
            at: now,
            outcome,
            why,
            via: None,
        },
    );
    if let Answer::Read(reading) = answer {
        if let Some(at) = super::quota::limited_until(std::slice::from_ref(&reading), engine, now) {
            wallet::reported_out_with_twins(engine, &account.id, at, now);
        } else {
            // Marked out, and this reading shows room: no longer waited for.
            wallet::back_by_reading(engine, &account.id, &reading, now);
        }
        // The account's own reading, and a sample its pace learns from.
        usage_plan::archive(&account.id, &reading, now);
        // The engine-wide picture (the sidebar foot) is this account's: keep it fresh too.
        let from = wallet::reading_from(engine);
        let ours = match &from {
            Some(id) => *id == account.id,
            None => of_engine == 1,
        };
        if ours {
            if from.is_none() {
                wallet::reading_moves_to(engine, &account.id);
            }
            super::quota::record(reading, now);
        }
        changed = true;
    }
    changed
}

/* ---------------------------------------------------------- the loop */

static RUNNING: AtomicBool = AtomicBool::new(false);
static LAST: Mutex<Option<std::time::Instant>> = Mutex::new(None);

/// Read every signed-in account of every installed engine, one at a time.
/// True when anything shown changed. A check already running is not doubled.
pub async fn check_all() -> bool {
    if RUNNING.swap(true, Ordering::SeqCst) {
        return false;
    }
    *LAST.lock().unwrap_or_else(|e| e.into_inner()) = Some(std::time::Instant::now());
    let mut changed = false;
    // Only engines with a plan report limits (OpenCode has none to read), and
    // of those only the ones read without their sign-in (never Claude Code).
    for engine in Engine::PLANS.into_iter().filter(|e| read_between_turns(*e)) {
        let Some(binary) = super::engine::binary(engine).await else {
            continue;
        };
        let candidates = wallet::candidates(engine).await;
        let of_engine = candidates.len();
        for c in candidates {
            let now = super::store::now_ms();
            let answer = if c.signed_in {
                read_codex(&binary, &c.account, now).await
            } else {
                Answer::CantRead("Not signed in".into())
            };
            if let Answer::Failed(why) | Answer::CantRead(why) = &answer {
                tracing::debug!(engine = engine.label(), why, "[Agents] usage not read");
            }
            let account = c.account.clone();
            changed |=
                tokio::task::spawn_blocking(move || record(&account, answer, of_engine, now))
                    .await
                    .unwrap_or(false);
        }
    }
    RUNNING.store(false, Ordering::SeqCst);
    changed
}

/// Read one account now (it was just signed in): what its token answers
/// for is then known, so a second sign-in of an account already here shows
/// at once. True when what's shown changed.
pub async fn check_one(engine: Engine, id: &str) -> bool {
    if !read_between_turns(engine) {
        return false;
    }
    let Some(binary) = super::engine::binary(engine).await else {
        return false;
    };
    let candidates = wallet::candidates(engine).await;
    let of_engine = candidates.len();
    let Some(c) = candidates.into_iter().find(|c| c.account.id == id) else {
        return false;
    };
    if !c.signed_in {
        return false;
    }
    let now = super::store::now_ms();
    let answer = read_codex(&binary, &c.account, now).await;
    let account = c.account;
    tokio::task::spawn_blocking(move || record(&account, answer, of_engine, now))
        .await
        .unwrap_or(false)
}

async fn check_and_tell(app: &AppHandle) {
    if check_all().await {
        let _ = app.emit(super::runner::EVENT_QUOTA, ());
    }
}

/// Someone is looking (the usage popover, Settings, the phone, an agent's
/// `usage_overview`): read again unless a check ran in the last two minutes.
pub async fn refresh_if_stale(app: &AppHandle) {
    let stale = LAST
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .is_none_or(|at| at.elapsed() >= FRESH_FOR);
    if stale {
        check_and_tell(app).await;
    }
}

/// On open and every [`EVERY`] while the app is open (twice that on
/// battery, `power::Poll::UsageRead`). Someone looking still gets a fresh
/// read at once ([`refresh_if_stale`]).
pub fn spawn(app: AppHandle) {
    tauri::async_runtime::spawn(async move {
        // Turns are recorded from here on: a meter's change before this is
        // never called unexplained ("Where did my usage go").
        let _ = tokio::task::spawn_blocking(|| usage_plan::start_tracking(super::store::now_ms()))
            .await;
        tokio::time::sleep(FIRST_AFTER).await;
        loop {
            super::survive::tick("usage_read", check_and_tell(&app)).await;
            tokio::time::sleep(crate::power::every(crate::power::Poll::UsageRead)).await;
        }
    });
}

#[cfg(test)]
#[path = "usage_read_tests.rs"]
mod tests;

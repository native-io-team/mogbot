//! More of the features that had only unit tests, live on Haiku (part of
//! `newfeat`; run one with `scripts/agents-e2e.sh nf-crossover`):
//!
//! - `nf-turn-end`: a turn that launches a background helper (Claude Code's
//!   Agent tool) and ends its first `result` early stays open until the
//!   helper reports, then the reply arrives, with no "without a reply" line;
//!   and a turn that ends with no text gets the "Finished without a reply" line
//! - `nf-account-pin`: this Mac's own sign-in plus a fake added account
//!   (a token that works nowhere) marked out until a known reset: an agent
//!   set to the out account stops with the Note and never runs; one on Any
//!   account runs on this Mac's own sign-in
//! - `nf-crossover`: every Claude Code account marked out and a fake Codex
//!   account "signed in" (an `auth.json` nothing can use): the turn never
//!   runs, the crossover card appears, and Wait leaves it on its line
//!
//! Every child keeps Keychain items in memory (`keychain::use_memory_for_e2e`),
//! so nothing here reaches the owner's Keychain.

use serde_json::Value;
use std::path::Path;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use app_lib::agents::engine::Engine;
use app_lib::agents::{runner, store, wallet};
use app_lib::commands::agents as cmd;
use store::{ApprovalStatus, MessageKind};
use tauri::Listener;

use super::{ensure, of_kind, H};

type Detail = Result<String, String>;

/* -------------------------------------------------------------- helpers */

fn notes(id: &str) -> Vec<String> {
    of_kind(id, MessageKind::Note)
        .into_iter()
        .map(|m| m.text)
        .collect()
}

fn replies(id: &str) -> Vec<String> {
    of_kind(id, MessageKind::Agent)
        .into_iter()
        .map(|m| m.text)
        .collect()
}

fn turns(id: &str) -> u64 {
    store::get(id)
        .map(|a| a.usage.all_time.turns as u64)
        .unwrap_or(0)
}

/// Every transcript line under the scratch HOME that holds `needle`.
fn transcript_lines(home: &Path, needle: &str) -> Vec<String> {
    let mut out = Vec::new();
    let mut stack = vec![home.join(".claude").join("projects")];
    while let Some(dir) = stack.pop() {
        for entry in std::fs::read_dir(&dir).into_iter().flatten().flatten() {
            let p = entry.path();
            if p.is_dir() {
                stack.push(p);
            } else if let Ok(s) = std::fs::read_to_string(&p) {
                out.extend(s.lines().filter(|l| l.contains(needle)).map(String::from));
            }
        }
    }
    out
}

/// The text from `start` to the next `]`, wherever it is in `line`.
fn snippet(line: &str, start: &str) -> Option<String> {
    let at = line.find(start)?;
    let rest = &line[at..];
    let end = rest.find(']').map_or(rest.len(), |i| i + 1);
    Some(rest[..end].to_string())
}

/// Status activities seen for each agent, in order.
fn watch_status(h: &H) -> Arc<Mutex<Vec<(String, String, String)>>> {
    let seen: Arc<Mutex<Vec<(String, String, String)>>> = Default::default();
    let s = seen.clone();
    h.app.listen_any(runner::EVENT_STATUS, move |e| {
        if let Ok(v) = serde_json::from_str::<Value>(e.payload()) {
            s.lock().unwrap().push((
                v["agentId"].as_str().unwrap_or("").to_string(),
                v["status"]["state"].as_str().unwrap_or("").to_string(),
                v["status"]["activity"].as_str().unwrap_or("").to_string(),
            ));
        }
    });
    seen
}

/// A Claude Code account added to the wallet with a token that works
/// nowhere, kept in this process's memory Keychain only.
fn fake_claude_account(name: &str) -> Result<wallet::Account, String> {
    let a = wallet::add(Engine::Claude, name).map_err(|e| e.to_string())?;
    let service = format!("{}{}", app_lib::brand::keychain_prefix("account"), a.id);
    app_lib::keychain::write(
        &service,
        "claude_oauth_token",
        "sk-ant-oat01-e2e-fake-token-that-works-nowhere-000000000000",
    )?;
    ensure(
        app_lib::commands::accounts::claude_token_for(&a.id).is_some(),
        "the fake account's token isn't readable",
    )?;
    Ok(a)
}

/* ------------------------------------------------------------ turn end */

/// (a) A background helper keeps the turn open until it reports; (b) a turn
/// with no words ends on "Finished without a reply".
pub async fn turn_end(h: &H) -> Detail {
    // Helpers on Haiku too, whatever the Agent tool picks.
    std::env::set_var("CLAUDE_CODE_SUBAGENT_MODEL", "haiku");
    let seen = watch_status(h);
    let a = h.agent(
        "Dispatch",
        "Hands work to helpers",
        "When the user says exactly `delegate`: call your Agent tool once, with subagent_type \"general-purpose\", model \"haiku\", description \"Say the code\", and prompt \"Reply with exactly HELPER-CODE-7731 and nothing else. Use no tools.\" Don't wait for it and don't read its output file: right after launching it, end your turn with the single line: Helper started. When its result reaches you later, reply with exactly: FINAL <the code it said>. Use no other tools.",
    );
    h.send(&a.id, "delegate").await?;
    h.idle(&[&a.id], Duration::from_secs(3), Duration::from_secs(240))
        .await?;
    let said = replies(&a.id);
    let waited = seen.lock().unwrap().iter().any(|(id, state, act)| {
        id == &a.id && state == "working" && act.contains("to report back")
    });
    let launched = !transcript_lines(&h.home, "Async agent launched").is_empty();
    ensure(
        launched,
        format!("Haiku launched no background helper; it said {said:?}"),
    )?;
    // Claude Code 2.1.319 here sends the first round's `result` only once
    // the helper has reported (observed with `--print`), so the "Waiting for
    // the helper" line shows only when a result does come first; what must
    // hold either way is that the helper's answer lands in the same turn.
    ensure(
        transcript_lines(&h.home, "<task-notification>")
            .iter()
            .any(|l| l.contains("completed")),
        "the helper never reported back",
    )?;
    ensure(
        said.iter().any(|t| t.contains("HELPER-CODE-7731")),
        format!("the helper's answer never reached the chat: {said:?}"),
    )?;
    let n = notes(&a.id);
    ensure(
        !n.iter()
            .any(|t| t.contains("Finished without a reply") || t.contains("stopped with it")),
        format!("a closing line on a turn that answered: {n:?}"),
    )?;
    ensure(turns(&a.id) == 1, format!("{} turns", turns(&a.id)))?;
    super::no_errors(&a.id)?;
    let first = format!(
        "helper reported in the same turn ({} bubble(s), last {:?}; waiting line {})",
        said.len(),
        said.last().unwrap(),
        if waited {
            "shown"
        } else {
            "not needed: no early result"
        }
    );

    // (a2) The observed failure: a helper still out when the turn is
    // stopped; the next turn resumes on Claude Code's queued "your helper
    // was stopped" notification, which it may answer with a `result` of its
    // own before the user's message. The turn must carry on to the reply.
    app_lib::agents::independence::set_level(app_lib::agents::independence::Level::GoHard, 0)
        .map_err(|e| e.to_string())?;
    let s = h.agent(
        "Slowpoke",
        "Hands slow work to helpers",
        "When the user says exactly `slow`: call your Agent tool once, with subagent_type \"general-purpose\", model \"haiku\", description \"Wait a while\", and prompt \"Run this exact Bash command in the foreground and wait for it: perl -e 'sleep 90'. Then reply with exactly SLOW-DONE.\" Right after launching it, end your turn with the single line: Helper started.\nA helper started this way runs that command as asked: it is a deliberate wait.",
    );
    let launches_before = transcript_lines(&h.home, "Async agent launched").len();
    h.send(&s.id, "slow").await?;
    h.until("the slow helper", Duration::from_secs(120), || {
        transcript_lines(&h.home, "Async agent launched").len() > launches_before
    })
    .await?;
    tokio::time::sleep(Duration::from_secs(4)).await;
    runner::stop(&h.app, &s.id);
    h.turn(&s.id).await?;
    let stopped = notes(&s.id);
    let told = stopped
        .iter()
        .any(|t| t.contains("started in the background") && t.contains("stopped too"));
    let mark = seen.lock().unwrap().len();
    h.send(&s.id, "Reply with exactly SECOND-OK.").await?;
    h.idle(&[&s.id], Duration::from_secs(3), Duration::from_secs(180))
        .await?;
    let said = replies(&s.id);
    ensure(
        said.last().is_some_and(|t| t.contains("SECOND-OK")),
        format!("the turn after the stop didn't reach the user's message: {said:?}"),
    )?;
    let n = notes(&s.id);
    ensure(
        !n.iter().any(|t| t.starts_with("Finished without a reply")),
        format!("the resumed turn ended blank: {n:?}"),
    )?;
    let reopened = {
        let seen = seen.lock().unwrap();
        let mine: Vec<&str> = seen[mark..]
            .iter()
            .filter(|(id, _, _)| id == &s.id)
            .map(|(_, st, _)| st.as_str())
            .collect();
        mine.windows(2).any(|w| w[0] == "idle" && w[1] == "working")
    };
    super::no_errors(&s.id)?;
    let second = format!(
        "after a stop: {} the stopped helper; next turn replied {:?} ({})",
        if told { "told" } else { "NOT told about" },
        said.last().unwrap(),
        if reopened {
            "reopened after an early result"
        } else {
            "no early result this time"
        }
    );
    ensure(
        told,
        format!("no line about the stopped helper: {stopped:?}"),
    )?;

    // (b) Nothing said.
    // A model can't be made to say nothing: the app's own prompt asks for a
    // reply, and Haiku gave one on all of four tries (2026-11-09), so the
    // silent half usually reports itself skipped (it is unit-tested,
    // `turn_end_tests`). What it does check every time: a turn that spoke
    // gets no closing line.
    let mut tries = Vec::new();
    let mut silent = None;
    const TRIES: u32 = 1;
    for i in 1..=TRIES {
        let m = h.agent(
            &format!("Mute{i}"),
            "Reads quietly",
            "When the user says exactly `ping`: call your Read tool on ./CLAUDE.md. That is all. When the tool result comes back, stop at once with an empty response: output no characters at all, not before the tool call and not after it. This checks that a silent finish is handled; any text, even one word, spoils it.",
        );
        h.send(&m.id, "ping").await?;
        h.turn(&m.id).await?;
        let said = replies(&m.id);
        if said.is_empty() {
            silent = Some(m);
            break;
        }
        // It spoke: no closing line may be added to a turn that answered.
        let n = notes(&m.id);
        ensure(
            !n.iter().any(|t| t.starts_with("Finished without a reply")),
            format!("a closing line on a turn that spoke: {n:?}"),
        )?;
        tries.push(said.join(" / "));
    }
    let Some(m) = silent else {
        return Ok(format!(
            "{first}; {second}; silent half SKIPPED (Haiku spoke: {tries:?}; no closing line added)"
        ));
    };
    let n = notes(&m.id);
    let line = n
        .iter()
        .find(|t| t.starts_with("Finished without a reply"))
        .cloned()
        .ok_or_else(|| format!("no closing line; notes: {n:?}"))?;
    ensure(
        n.iter()
            .filter(|t| t.starts_with("Finished without a reply"))
            .count()
            == 1,
        format!("the line twice: {n:?}"),
    )?;
    super::no_errors(&m.id)?;
    Ok(format!("{first}; {second}; silent: {line:?}"))
}

/* --------------------------------------------------------- account pin */

/// Set to an account that's out: the Note, no turn. Any account: This Mac.
pub async fn account_pin(h: &H) -> Detail {
    let spare = fake_claude_account("Spare")?;
    let now = store::now_ms();
    wallet::mark_out(Engine::Claude, &spare.id, Some(now + 2 * 3_600_000), now);
    let pinned = h.agent(
        "Pinned",
        "Runs on one account",
        "Keep every reply to one short line. Don't use tools.",
    );
    store::update(&pinned.id, |a| a.account = Some(spare.id.clone())).map_err(|e| e.to_string())?;
    let free = h.agent(
        "Free",
        "Runs on any account",
        "Keep every reply to one short line. Don't use tools.",
    );

    h.send(&pinned.id, "Reply with exactly PIN-OK.").await?;
    h.turn(&pinned.id).await?;
    let n = notes(&pinned.id);
    ensure(
        n.iter().any(|t| {
            t.starts_with("Pinned runs only on Spare, which is out of usage")
                && t.contains("Any account")
        }),
        format!("no Note on how to let it use another account: {n:?}"),
    )?;
    let errors = of_kind(&pinned.id, MessageKind::Error);
    ensure(
        errors.len() == 1,
        format!(
            "error lines: {:?}",
            errors.iter().map(|m| &m.text).collect::<Vec<_>>()
        ),
    )?;
    let e = &errors[0];
    ensure(
        e.text
            .starts_with("Spare has reached its usage limit. It's back")
            && e.failure.as_ref().is_some_and(|f| {
                f.kind == app_lib::agents::failure::FailureKind::UsageLimit && f.resets_at.is_some()
            }),
        format!(
            "the line isn't the usage limit with its reset: {:?} {:?}",
            e.text, e.failure
        ),
    )?;
    ensure(
        replies(&pinned.id).is_empty() && turns(&pinned.id) == 0,
        format!("a turn ran on the out account: {:?}", replies(&pinned.id)),
    )?;
    ensure(
        store::get(&pinned.id).unwrap().away.is_none()
            && store::pending_approvals(&pinned.id)
                .unwrap_or_default()
                .is_empty(),
        "a pinned agent was offered the other engine",
    )?;

    h.send(&free.id, "Reply with exactly FREE-OK.").await?;
    h.turn(&free.id).await?;
    let said = replies(&free.id);
    ensure(
        said.iter().any(|t| t.contains("FREE-OK")),
        format!("the free agent said {said:?}"),
    )?;
    let on = wallet::last_on(&free.id, Engine::Claude).ok_or("no account recorded")?;
    ensure(
        on.is_this_mac(),
        format!("it ran on {} ({})", on.name, on.id),
    )?;
    let n = notes(&free.id);
    ensure(
        !n.iter().any(|t| t.starts_with("Switched")),
        format!("it switched: {n:?}"),
    )?;
    super::no_errors(&free.id)?;
    Ok(format!("pinned: {:?}; free ran on this Mac", e.text))
}

/* ------------------------------------------------------------ crossover */

/// Every Claude Code account out, Codex "has room": the card; Wait leaves
/// the turn on its line and nothing runs.
pub async fn crossover(h: &H) -> Detail {
    if app_lib::agents::engine::binary(Engine::Codex)
        .await
        .is_none()
    {
        return Ok("SKIPPED: no codex binary on this Mac".into());
    }
    let spare = fake_claude_account("Spare")?;
    let now = store::now_ms();
    let back = now + 3 * 3_600_000;
    wallet::mark_out(Engine::Claude, wallet::THIS_MAC, Some(back), now);
    wallet::mark_out(Engine::Claude, &spare.id, Some(back + 60_000), now);
    // A Codex account "signed in" by a file nothing can use: the decision
    // reads only that it's there. Nothing runs on it.
    let codex = wallet::add(Engine::Codex, "Codex spare").map_err(|e| e.to_string())?;
    let dir = app_lib::commands::accounts::codex_home_dir(&codex.id);
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    std::fs::write(dir.join("auth.json"), "{}").map_err(|e| e.to_string())?;
    let a = h.agent(
        "Relay",
        "Keeps going",
        "Keep every reply to one short line. Don't use tools.",
    );
    h.send(&a.id, "Reply with exactly RELAY-OK.").await?;
    h.until("the crossover card", Duration::from_secs(60), || {
        store::pending_approvals(&a.id)
            .unwrap_or_default()
            .iter()
            .any(|c| c.crossover.is_some())
    })
    .await
    .map_err(|e| {
        format!(
            "{e}; errors {:?}, notes {:?}",
            of_kind(&a.id, MessageKind::Error)
                .iter()
                .map(|m| &m.text)
                .collect::<Vec<_>>(),
            notes(&a.id)
        )
    })?;
    h.turn(&a.id).await?;
    let card = store::pending_approvals(&a.id)
        .unwrap_or_default()
        .into_iter()
        .find(|c| c.crossover.is_some())
        .unwrap();
    let ask = card.crossover.clone().unwrap();
    ensure(
        ask.from == Engine::Claude && ask.to == Engine::Codex && ask.resume,
        format!("the card asks {ask:?}"),
    )?;
    ensure(
        card.title.contains("Carry on with Codex"),
        format!("title {:?}", card.title),
    )?;
    let errors: Vec<String> = of_kind(&a.id, MessageKind::Error)
        .into_iter()
        .map(|m| m.text)
        .collect();
    ensure(
        errors.len() == 1
            && errors[0].starts_with("Both Claude Code accounts have reached their usage limit"),
        format!("the turn's line: {errors:?}"),
    )?;
    ensure(turns(&a.id) == 0, "a turn ran on an out account")?;

    // Wait.
    cmd::agents_answer_approval(
        h.app.clone(),
        a.id.clone(),
        card.request_id.clone(),
        false,
        None,
        None,
        None,
    )
    .await
    .map_err(|e| format!("Wait: {e}"))?;
    tokio::time::sleep(Duration::from_secs(5)).await;
    let closed = store::find_approval(&a.id, &card.request_id)
        .map_err(|e| e.to_string())?
        .ok_or("the card is gone")?;
    ensure(
        closed.status == ApprovalStatus::Denied,
        format!("the card is {:?}", closed.status),
    )?;
    let agent = store::get(&a.id).map_err(|e| e.to_string())?;
    ensure(
        agent.away.is_none() && !runner::in_turn(&a.id) && turns(&a.id) == 0,
        "Wait carried on anyway",
    )?;
    let n = notes(&a.id);
    ensure(
        !n.iter().any(|t| t.contains("Carried on with Codex")),
        format!("carried on: {n:?}"),
    )?;
    ensure(
        app_lib::agents::crossover::mode(Engine::Claude) != app_lib::agents::crossover::Mode::Carry
            && !app_lib::agents::crossover::once(Engine::Claude, store::now_ms()),
        "Wait set carrying on",
    )?;
    ensure(
        of_kind(&a.id, MessageKind::Error).len() == 1,
        "Wait added another line",
    )?;
    Ok(format!("card: {:?}; Wait kept it on its line", card.title))
}

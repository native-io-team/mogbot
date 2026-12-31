//! A saved model its engine doesn't run any more. Codex drops models from its
//! list every few months, and an agent pinned to one failed on every turn,
//! with whatever the turn had done half finished (28 Dec 2026).
//!
//! Two ways to find out, one answer:
//!
//! - **Its list doesn't have it** ([`sweep`], at a turn's start and when the
//!   list changes): every agent, routine and new-agent default on it goes
//!   back to the engine's default at once, before a turn fails.
//! - **The engine refuses it** ([`refused`]): the turn goes on, on the
//!   default, in the same conversation. Known gone, so is everyone else's.
//!
//! A list that is empty, unread or can't speak for the account says nothing
//! is gone. Claude Code's models are aliases that never retire, so only a
//! refusal counts there. OpenCode's list holds the providers signed in now: a
//! model is gone only while its provider still lists others.
//!
//! **An OpenCode agent is never moved** ([`moves_alone`]). Its model may be one
//! on this computer, and OpenCode's default a cloud one that costs money: the
//! work would leave the computer without a yes. Its turn doesn't run, says the
//! model is gone, and waits for the user's pick ([`stopped`]).
//!
//! A Codex conversation keeps the model it last ran on: resumed without one it
//! runs the retired one again, whatever the agent is set to (seen live, 28
//! Dec). So the turn that moves names its model ([`explicit`]).
//!
//! What the user reads never guesses: "no longer offers" is its list's word,
//! the plan is blamed only when the engine blames it, else it "wouldn't run" it.

use std::collections::{BTreeSet, HashMap};
use std::path::Path;
use std::sync::{LazyLock, Mutex};

use tauri::{AppHandle, Emitter};

use super::engine::{Engine, ModelChoice};
use super::store::{self, Agent, MessageKind, OrLog};

/// What an engine said when it wouldn't run a model.
#[derive(Debug, Clone, PartialEq)]
pub struct Refusal {
    /// The model it named, when it named one.
    pub model: Option<String>,
    /// It said the plan is why.
    pub plan: bool,
}

/// An engine's error that says it won't run the model it was given. At
/// capacity, out of usage and usage credits are other things (`failure`).
pub fn refusal(detail: &str) -> Option<Refusal> {
    let lower = detail.to_lowercase();
    let has = |words: &[&str]| words.iter().any(|w| lower.contains(w));
    let refused = has(&[
        // Codex on a ChatGPT sign-in, for a model it retired and for one the
        // account never had: "The 'x' model is not supported when using Codex
        // with a ChatGPT account."
        "model is not supported when using codex",
        "not supported when using codex with a chatgpt account",
        "model_not_found",
        // Claude Code: "There's an issue with the selected model (x)."
        "issue with the selected model",
        // OpenCode.
        "modelnotfounderror",
        "model not found:",
    ]) || (lower.contains("model")
        && has(&["does not exist or you do not have access to it"]));
    (refused && !has(&["usage credits", "usage-credits"])).then(|| Refusal {
        model: named(detail),
        plan: has(&["your plan", "current plan", "chatgpt plan", "upgrade to"]),
    })
}

/// The model an error names: in quotes, backticks or brackets, or after a colon.
fn named(detail: &str) -> Option<String> {
    let plain = |s: &str| {
        let s = s.trim().trim_end_matches('.');
        let ok = !s.is_empty()
            && !s.starts_with('-')
            && s.chars()
                .all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | '_' | '/' | ':'));
        // A model's name has a digit or a dash in it; "model" and "error" don't.
        (ok && s.contains(|c: char| c.is_ascii_digit() || c == '-')).then(|| s.to_string())
    };
    let between = |open: char, close: char| {
        let from = detail.find(open)? + open.len_utf8();
        let to = detail[from..].find(close)? + from;
        plain(&detail[from..to])
    };
    between('\'', '\'')
        .or_else(|| between('`', '`'))
        .or_else(|| between('(', ')'))
        .or_else(|| {
            let after = detail.to_lowercase().find("model not found:")? + "model not found:".len();
            plain(detail.get(after..)?.split_whitespace().next()?)
        })
}

/// Whether `model` is gone from what `engine` lists (`known`, every model it
/// has, hidden ones too).
fn is_gone(engine: Engine, model: &str, known: &[String]) -> bool {
    if known.iter().any(|k| k == model) {
        return false;
    }
    match engine {
        Engine::Claude => false,
        Engine::Codex => !known.is_empty(),
        Engine::OpenCode => model.split_once('/').is_some_and(|(provider, _)| {
            known
                .iter()
                .any(|k| k.split_once('/').is_some_and(|(p, _)| p == provider))
        }),
    }
}

/// Every model `engine` lists now; empty when it hasn't said.
fn known(engine: Engine) -> Vec<String> {
    match engine {
        Engine::Claude => Vec::new(),
        Engine::Codex => super::codex::known_models(),
        Engine::OpenCode => super::opencode::listed()
            .into_iter()
            .map(|m| m.id)
            .collect(),
    }
}

/// Codex's list is the signed-in account's, in one file every account here
/// shares: with several, what one lacks another may have. Then only a refusal
/// counts.
fn speaks_for_all(engine: Engine) -> bool {
    engine != Engine::Codex || super::wallet::of(engine).len() <= 1
}

/// Whether the app may choose another model by itself. Codex and Claude Code
/// only have their own maker's; OpenCode's could be anyone's, anywhere.
fn moves_alone(engine: Engine) -> bool {
    engine != Engine::OpenCode
}

/// Why an OpenCode turn on `model` doesn't run: its list, read again when it
/// is unread or seems to lack it, no longer has it. The saved choice stays.
pub async fn stopped(engine: Engine, model: Option<&str>, binary: &Path) -> Option<String> {
    let model = model.filter(|_| engine == Engine::OpenCode)?;
    let mut known = known(engine);
    if known.is_empty() || is_gone(engine, model, &known) {
        let models = super::opencode::refresh(binary).await;
        known = models.into_iter().map(|m| m.id).collect();
    }
    stopped_line(engine, model, &known)
}

fn stopped_line(engine: Engine, model: &str, known: &[String]) -> Option<String> {
    is_gone(engine, model, known).then(|| cant_run_line(engine, Some(model), Why::Retired))
}

/// The agent's saved choices that `gone` says are gone, taken off: its model,
/// its routines' and each routine's own. Answers which they were.
fn unpin(agent: &mut Agent, gone: &dyn Fn(&str) -> bool) -> BTreeSet<String> {
    let mut found = BTreeSet::new();
    if let Some(m) = agent.model.clone().filter(|m| gone(m)) {
        agent.set_model(None);
        found.insert(m);
    }
    if let Some(m) = agent.routine_model.take_if(|m| m != "same" && gone(m)) {
        found.insert(m);
    }
    for c in &mut agent.check_ins {
        if let Some(m) = c.model.take_if(|m| m != "same" && gone(m)) {
            found.insert(m);
        }
    }
    found
}

/// What runs instead: Codex's own default when it's one it lists, else the
/// first it does; never the one just refused.
fn codex_next(
    config: Option<String>,
    listed: &[ModelChoice],
    known: &[String],
    refused: &str,
) -> Option<ModelChoice> {
    let label = |slug: &str| {
        listed
            .iter()
            .find(|m| m.value == slug)
            .map_or_else(|| pretty(Engine::Codex, slug), |m| m.label.clone())
    };
    config
        .filter(|m| m != refused && (known.is_empty() || known.contains(m)))
        .map(|m| ModelChoice {
            label: label(&m),
            value: m,
        })
        .or_else(|| listed.iter().find(|m| m.value != refused).cloned())
}

/// Where turns go from `refused`: the model to name (Codex), and how it's
/// said. `None` when there is nothing else to try.
#[derive(Debug, Clone, PartialEq)]
struct Next {
    model: Option<String>,
    label: String,
}

fn next(engine: Engine, refused: &str, was_pinned: bool) -> Option<Next> {
    if !moves_alone(engine) {
        return None;
    }
    if engine == Engine::Codex {
        let to = codex_next(
            super::codex::configured_model(),
            &super::codex::models(),
            &super::codex::known_models(),
            refused,
        );
        if let Some(to) = to {
            return Some(Next {
                model: Some(to.value),
                label: to.label,
            });
        }
    }
    // The engine's own default was refused: nothing left to fall back to.
    was_pinned.then(|| Next {
        model: None,
        label: format!("{}'s default model", engine.label()),
    })
}

/// A model that isn't listed any more, as its engine would write it:
/// "gpt-5.6-sol" as "GPT-5.6-Sol".
fn pretty(engine: Engine, model: &str) -> String {
    if engine == Engine::OpenCode {
        return model.to_string();
    }
    model
        .split('-')
        .map(|w| {
            let mut c = w.chars();
            match c.next() {
                _ if w == "gpt" => "GPT".to_string(),
                Some(f) => f.to_uppercase().chain(c).collect(),
                None => String::new(),
            }
        })
        .collect::<Vec<_>>()
        .join("-")
}

/// Why a model isn't run, as far as anyone has said.
#[derive(Debug, Clone, Copy, PartialEq)]
enum Why {
    Retired,
    Plan,
    Refused,
}

/// "Codex no longer offers GPT-5.6-Sol"
fn why_line(engine: Engine, model: &str, why: Why) -> String {
    let (who, what) = (engine.label(), pretty(engine, model));
    match why {
        Why::Retired => format!("{who} no longer offers {what}"),
        Why::Plan => format!("{who} says your plan doesn't include {what}"),
        Why::Refused => format!("{who} wouldn't run {what}"),
    }
}

fn moved_line(engine: Engine, model: &str, why: Why, to: &str) -> String {
    format!("{}. Now on {to}.", why_line(engine, model, why))
}

fn and(items: &[String]) -> String {
    match items {
        [] => String::new(),
        [one] => one.clone(),
        [most @ .., last] => format!("{} and {last}", most.join(", ")),
    }
}

/// The one line for the whole team, in the Chief's chat.
fn team_line(
    engine: Engine,
    models: &BTreeSet<String>,
    agents: &[String],
    new_agents: bool,
    to: &str,
) -> String {
    let models: Vec<String> = models.iter().map(|m| pretty(engine, m)).collect();
    let mut who: Vec<String> = match agents.len() {
        0..=4 => agents.to_vec(),
        n => {
            let mut some = agents[..3].to_vec();
            some.push(format!("{} others", n - 3));
            some
        }
    };
    if new_agents {
        who.push("new agents".to_string());
    }
    let be = if who.len() == 1 && !new_agents {
        "runs"
    } else {
        "run"
    };
    format!(
        "{} no longer offers {}. {} now {be} on {to}. You can pick another model in Edit agent.",
        engine.label(),
        and(&models),
        and(&who),
    )
}

/// Agents whose next turn names its model, and which: a Codex conversation
/// resumed without one runs what it ran before.
static EXPLICIT: LazyLock<Mutex<HashMap<String, String>>> = LazyLock::new(Default::default);

/// The model this agent's turn must name, for one that otherwise names none.
pub fn explicit(agent_id: &str) -> Option<String> {
    let map = EXPLICIT.lock().unwrap_or_else(|e| e.into_inner());
    map.get(agent_id).cloned()
}

/// A turn finished: its conversation is on the new model now.
pub fn settled(agent_id: &str) {
    let mut map = EXPLICIT.lock().unwrap_or_else(|e| e.into_inner());
    map.remove(agent_id);
}

/// Claude Code agents whose routines can't run on Haiku, the routines' own
/// default (`store::ROUTINE_MODEL`): it's no saved choice, so nothing to clear.
static NO_ROUTINE_DEFAULT: LazyLock<Mutex<BTreeSet<String>>> = LazyLock::new(Default::default);

/// What a routine's turn runs on: `picked`, or the agent's own model when
/// that is the routines' default and was refused for this agent.
pub fn routine_model<'a>(
    agent_id: &str,
    engine: Engine,
    picked: Option<&'a str>,
    own: Option<&'a str>,
) -> Option<&'a str> {
    let set = NO_ROUTINE_DEFAULT.lock().unwrap_or_else(|e| e.into_inner());
    let refused =
        engine == Engine::Claude && picked == Some(store::ROUTINE_MODEL) && set.contains(agent_id);
    if refused {
        own
    } else {
        picked
    }
}

fn no_routine_default(agent_id: &str) {
    let mut set = NO_ROUTINE_DEFAULT.lock().unwrap_or_else(|e| e.into_inner());
    set.insert(agent_id.to_string());
}

fn name_next(agent_id: &str, model: Option<String>) {
    let mut map = EXPLICIT.lock().unwrap_or_else(|e| e.into_inner());
    match model {
        Some(m) => map.insert(agent_id.to_string(), m),
        None => map.remove(agent_id),
    };
}

/// Take `gone` off every agent on `engine` and off the new-agent default,
/// and say so: a line in each one's chat, and one for all of them in the
/// Chief's, with one notification. Only what this call changed is said, so
/// two turns starting together say it once. Whether it said anything.
fn unpin_team(
    app: &AppHandle,
    engine: Engine,
    gone: &dyn Fn(&str) -> bool,
    skip_line: &str,
) -> bool {
    if !moves_alone(engine) {
        return false;
    }
    let agents = store::list().unwrap_or_default();
    let mut models = BTreeSet::new();
    let mut changed: Vec<(Agent, BTreeSet<String>)> = Vec::new();
    for agent in agents.into_iter().filter(|a| a.engine == engine) {
        // Looked at first on a copy: most have nothing to change, or write.
        if unpin(&mut agent.clone(), gone).is_empty() {
            continue;
        }
        let mut found = BTreeSet::new();
        store::update(&agent.id, |a| {
            if a.engine == engine {
                found = unpin(a, gone);
            }
        })
        .or_log("an agent's retired model");
        if !found.is_empty() {
            models.extend(found.clone());
            changed.push((agent, found));
        }
    }
    let default = super::defaults::unpin(engine, gone);
    models.extend(default.clone());
    let Some(to) = models.first().and_then(|m| next(engine, m, true)) else {
        return false;
    };
    tracing::warn!(
        "[Agents] {} no longer offers {models:?}: {} agents moved to {}",
        engine.label(),
        changed.len(),
        to.label
    );
    let note = |id: &str, line: String| {
        let message = super::runner::new_message(id, MessageKind::Note, line);
        super::runner::record(app, message).or_log("a retired model's line");
    };
    for (agent, found) in &changed {
        name_next(&agent.id, to.model.clone());
        // The Chief's chat has the team's line; the turn that found out, its own.
        if agent.is_main || agent.id == skip_line {
            continue;
        }
        let what: Vec<String> = found.iter().map(|m| pretty(engine, m)).collect();
        note(
            &agent.id,
            format!(
                "{} no longer offers {}. Now on {}.",
                engine.label(),
                and(&what),
                to.label
            ),
        );
    }
    let names: Vec<String> = changed.iter().map(|(a, _)| a.name.clone()).collect();
    let chief = store::list()
        .unwrap_or_default()
        .into_iter()
        .find(|a| a.is_main);
    if let Some(chief) = chief {
        let line = team_line(engine, &models, &names, default.is_some(), &to.label);
        note(&chief.id, line.clone());
        super::notify::alert_user(app, &chief.id, &line);
    }
    let _ = app.emit(super::runner::EVENT_REGISTRY, ());
    true
}

/// Before a turn on `engine`: nobody stays on a model its list doesn't have.
pub fn sweep(app: &AppHandle, engine: Engine) {
    if !moves_alone(engine) || !speaks_for_all(engine) {
        return;
    }
    let known = known(engine);
    if known.is_empty() {
        return;
    }
    unpin_team(app, engine, &|m| is_gone(engine, m, &known), "");
}

/// Now and then, so it's said before anyone's turn: only when Codex's list,
/// the one that moves agents, changed since it was last looked at.
pub fn tick(app: &AppHandle) {
    static SEEN: Mutex<Vec<String>> = Mutex::new(Vec::new());
    let now = known(Engine::Codex);
    {
        let mut seen = SEEN.lock().unwrap_or_else(|e| e.into_inner());
        if now.is_empty() || *seen == now {
            return;
        }
        *seen = now;
    }
    sweep(app, Engine::Codex);
}

/// What a turn whose model was refused does next.
#[derive(Debug, Clone, PartialEq)]
pub struct Moved {
    /// The line for its chat; `None` when the team's, just said there, covers it.
    pub line: Option<String>,
    /// Why, for the turn that carries on: "Codex no longer offers GPT-5.6-Sol".
    pub why: String,
}

/// `engine` refused the model `agent_id`'s turn ran on (`ran`, `None`: it
/// named none). Its saved choice goes, everyone's when the model is known to
/// be gone, and the turn's next try names another. `Err`: there is none, and
/// this is what the chat says.
pub fn refused(
    app: &AppHandle,
    agent_id: &str,
    engine: Engine,
    ran: Option<&str>,
    detail: &str,
) -> Result<Moved, String> {
    let refusal = refusal(detail);
    let plan = refusal.as_ref().is_some_and(|r| r.plan);
    let (model, its_own) = which(engine, refusal.and_then(|r| r.model), ran);
    let Some(model) = model else {
        return Err(cant_run_line(engine, None, Why::Refused));
    };
    let gone = is_gone(engine, &model, &known(engine));
    let why = why(plan, gone, speaks_for_all(engine));
    if !its_own {
        return Err(cant_run_line(engine, Some(&model), why));
    }
    let Some(mut to) = next(engine, &model, ran.is_some()) else {
        return Err(cant_run_line(engine, Some(&model), why));
    };
    if engine == Engine::Claude && model == store::ROUTINE_MODEL {
        no_routine_default(agent_id);
        // Then it's the agent's own model, said by name when it has one.
        let own = store::get(agent_id).ok().filter(|a| a.engine == engine);
        if let Some(own) = own.and_then(|a| a.model).filter(|m| *m != model) {
            to.label = pretty(engine, &own);
        }
    }
    let is_it = |m: &str| m == model;
    let mut said = false;
    if why == Why::Retired {
        said = unpin_team(app, engine, &is_it, agent_id)
            && store::get(agent_id).is_ok_and(|a| a.is_main);
    } else {
        store::update(agent_id, |a| {
            // Carrying on with the other engine: its own choices aren't these.
            if a.engine == engine {
                unpin(a, &is_it);
            }
        })
        .or_log("an agent's refused model");
        let _ = app.emit(super::runner::EVENT_REGISTRY, ());
    }
    name_next(agent_id, to.model);
    Ok(Moved {
        line: (!said).then(|| moved_line(engine, &model, why, &to.label)),
        why: why_line(engine, &model, why),
    })
}

/// The model that was refused, and whether it's the one the turn ran on. When
/// it isn't, taking the agent off its own would change nothing.
fn which(engine: Engine, named: Option<String>, ran: Option<&str>) -> (Option<String>, bool) {
    match (named, ran) {
        // Claude Code names what an alias stands for, OpenCode the bare model.
        (_, Some(ran)) if engine != Engine::Codex => (Some(ran.to_string()), true),
        (Some(named), Some(ran)) => {
            let its_own = named == ran;
            (Some(named), its_own)
        }
        (Some(named), None) => (Some(named), true),
        (None, ran) => (ran.map(str::to_string), true),
    }
}

/// "No longer offers" is for everyone, so only from a list that speaks for
/// everyone: with several Codex accounts it may be this one that lacks it.
fn why(plan: bool, gone: bool, speaks_for_all: bool) -> Why {
    match (plan, gone && speaks_for_all) {
        (true, _) => Why::Plan,
        (false, true) => Why::Retired,
        (false, false) => Why::Refused,
    }
}

/// The turn's error when nothing else could be tried.
fn cant_run_line(engine: Engine, model: Option<&str>, why: Why) -> String {
    let said = match model {
        Some(m) => why_line(engine, m, why),
        None => format!("{} wouldn't run the model this agent uses", engine.label()),
    };
    format!("{said}. Pick another model in Edit agent, then send this again.")
}

#[cfg(test)]
#[path = "model_gone_tests.rs"]
mod tests;

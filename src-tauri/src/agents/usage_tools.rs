//! The agent tools for usage: `usage_overview` (read only, every agent), and
//! the Chief's account and engine switches (`use_account`,
//! `set_engine_fallback`) and routine model (`set_routine_model`). Usage
//! modes, forecasts and the list of ideas for leftover usage were removed
//! (17 Dec 2026); their old tool names answer in one line (`mcp::retired`).

use serde_json::{json, Value};
use tauri::AppHandle;

use super::engine::Engine;
use super::inventory;
use super::store;

pub struct Def {
    pub name: &'static str,
    pub description: &'static str,
    pub main_only: bool,
    pub schema: fn() -> Value,
}

pub const TOOLS: &[Def] = &[
    Def {
        name: "usage_overview",
        description: "What the user has to run agents on and what is left of it (their total compute): a TOTAL line across every account (how many have room now, per 5-hour and weekly limit, the soonest reset, and, as an ESTIMATE, when an engine runs out on every account at the recent pace), every engine and account (Claude Code, Codex) with each account's last REPORTED limit windows and reset times (each account is read every 10 minutes without a turn where it can be) (only what the engines said, with when; \"No reading\" when there's none), which account the next turn runs on, and other compute installed on this Mac (Opencode, Ollama, LM Studio). Read-only. Use it before planning anything big, and whenever the user asks about usage or limits. Answering them, `show` the numbers rather than listing them: each account's used share of its limits as metrics (suffix \"%\", good \"down\", when it refills in `vs`), a bar chart to compare accounts, an estimate labelled as one. To the user a limit \"refills\", never \"resets\".",
        main_only: false,
        schema: || json!({ "type": "object", "properties": {} }),
    },
    Def {
        name: "use_account",
        description: "Switch which account turns run on, when the user asks (\"use my personal Claude plan\"): puts the account they name first for its engine, so every agent's next turn starts on it. When it reaches its limit, turns move to the next account as before. `account` is its name as usage_overview lists it, or its id. Only signed-in accounts; adding one, renaming or reordering is manage_account.",
        main_only: true,
        schema: || json!({
            "type": "object",
            "properties": {
                "account": { "type": "string", "description": "The account's name (\"Personal Account\", \"This Mac\") or id." },
                "engine": { "type": "string", "enum": ["claude", "codex"], "description": "Which engine's account, when the name is on both." }
            },
            "required": ["account"]
        }),
    },
    Def {
        name: "set_engine_fallback",
        description: "Change what happens when every account of an engine is out of usage, when the user asks (\"carry on with Codex when Claude runs out\", \"just wait for the refill\"): `carry` moves agents' turns to the other engine until it has room again (never for an agent set to one account), `wait` waits for the reset, `ask` asks the user first with a card. `engine` is the one that runs out. `carry` is a card first; wait and ask apply at once with a line.",
        main_only: true,
        schema: || json!({
            "type": "object",
            "properties": {
                "engine": { "type": "string", "enum": ["claude", "codex"], "description": "The engine whose accounts run out." },
                "mode": { "type": "string", "enum": ["ask", "carry", "wait"] }
            },
            "required": ["engine", "mode"]
        }),
    },
    Def {
        name: "set_routine_model",
        description: "Choose the model one routine wakes its agent on, when the user asks (\"run the inbox check on Haiku\", \"cheaper model for that routine\"): the biggest saving for a routine that fires often and mostly checks. `model` is `haiku`, `sonnet` or `opus` on Claude Code, one of Codex's models on Codex, `same` for the agent's own model, or empty for the agent's routine model (the default). Applies at once with a line.",
        main_only: true,
        schema: || json!({
            "type": "object",
            "properties": {
                "agent": { "type": "string", "description": "The agent the routine belongs to (name or id)." },
                "id": { "type": "string", "description": "The routine's id (list_check_ins on that agent, or usage_overview)." },
                "model": { "type": "string", "description": "haiku, sonnet, opus, a Codex model, same, or empty for the default." }
            },
            "required": ["agent", "id", "model"]
        }),
    },
];

/// The Chief chose a model for one routine: applied, with what it now runs on.
pub fn set_routine_model(app: &AppHandle, args: &Value) -> Value {
    let (Some(who), Some(id)) = (arg(args, "agent"), arg(args, "id")) else {
        return error("`agent` and `id` are required.");
    };
    let model = args
        .get("model")
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim();
    let agent = match store::find(who) {
        Ok(Some(a)) => a,
        _ => return error(format!("There's no agent called {who}.")),
    };
    match super::schedule::set_model(&agent.id, id, model) {
        Ok(c) => {
            let _ = tauri::Emitter::emit(app, super::runner::EVENT_REGISTRY, ());
            let what = c.note.lines().next().unwrap_or("").trim().to_string();
            let on = match c.model.as_deref() {
                None => "the same model as its other routines".to_string(),
                Some("same") => format!("{}'s own model", agent.name),
                Some(m) => m.to_string(),
            };
            text(format!(
                "{}'s routine “{what}” now runs on {on}.",
                agent.name
            ))
        }
        Err(e) => error(e.to_string()),
    }
}

pub fn find(name: &str) -> Option<&'static Def> {
    TOOLS.iter().find(|t| t.name == name)
}

pub fn text(message: impl Into<String>) -> Value {
    json!({ "content": [{ "type": "text", "text": message.into() }] })
}

pub fn error(message: impl Into<String>) -> Value {
    crate::agent_bridge::tool_error_result(&message.into())
}

fn arg<'a>(args: &'a Value, key: &str) -> Option<&'a str> {
    args.get(key)
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
}

/// Read every account again first (when that hasn't run in two minutes), so
/// "how much do I have left?" is answered from what each one says now. At
/// most ~20 seconds; past that, what is known.
pub async fn overview(app: &AppHandle) -> Value {
    let _ = tokio::time::timeout(
        std::time::Duration::from_secs(20),
        super::usage_read::refresh_if_stale(app),
    )
    .await;
    let inv = inventory::read().await;
    let mut out = inventory::overview_text(&inv, &chrono::Local);
    // When every account of an engine is out: what the user chose.
    let agents = store::list().unwrap_or_default();
    if let Some(line) = super::crossover::overview_line(&super::crossover::view(&agents)) {
        out.push_str("\n\n");
        out.push_str(&line);
    }
    text(out)
}

/// The card the user OKs before `set_engine_fallback` changes their choice.
pub fn fallback_card(engine: Engine, mode: super::crossover::Mode) -> (String, String) {
    use super::crossover::{other, Mode as M};
    let (from, to) = (engine.label(), other(engine).label());
    let title = match mode {
        M::Carry => format!("Carry on with {to} whenever every {from} account is out?"),
        M::Wait => format!("Wait for the refill whenever every {from} account is out?"),
        M::Ask => format!("Ask you first whenever every {from} account is out?"),
    };
    let detail = match mode {
        M::Carry => format!("Agents' turns move to {to} until {from} has room again, then go back, with one line in the chat each way. Never for an agent set to one account."),
        M::Wait => format!("Agents stop on the usage-limit line until a {from} account refills."),
        M::Ask => format!("The first time it happens, one card asks whether to carry on with {to}."),
    };
    (title, detail)
}

pub fn set_fallback(app: &AppHandle, engine: Engine, mode: super::crossover::Mode) -> Value {
    match super::crossover::set_mode(engine, mode) {
        Ok(()) => {
            let _ = tauri::Emitter::emit(app, super::runner::EVENT_USAGE_PLAN, ());
            let (title, _) = fallback_card(engine, mode);
            text(format!(
                "Done: {}",
                title.trim_end_matches('?').to_lowercase()
            ))
        }
        Err(e) => error(e.to_string()),
    }
}

/// Whether a crossover choice only spends less: waiting, or asking first,
/// never moves turns to the other engine on its own. Pure.
pub fn fallback_lowers(_from: super::crossover::Mode, to: super::crossover::Mode) -> bool {
    to != super::crossover::Mode::Carry
}

/// The audit for a usage setting that applied: one quiet line in the
/// caller's chat with what the tool answered, and the log.
pub fn note_change(app: &AppHandle, caller: &store::Agent, done: &Value) {
    if done.get("isError").and_then(Value::as_bool) == Some(true) {
        return;
    }
    let Some(said) = done["content"][0]["text"].as_str() else {
        return;
    };
    tracing::info!(agent = %caller.id, said, "[Agents] usage setting changed from chat");
    let _ = super::runner::record(
        app,
        super::runner::new_message(&caller.id, store::MessageKind::Note, said.to_string()),
    );
}

/// The account the user named, among `accounts` (every engine's, in
/// order): its id or its name (any case, or the one name containing it).
/// Observed (2026-11-08): asked to "switch to my personal Claude plan", the
/// Chief said nothing it had could change the account, twice.
pub fn pick_account(
    accounts: &[super::wallet::Account],
    named: &str,
    engine: Option<Engine>,
) -> Result<super::wallet::Account, String> {
    let want = named.trim().to_lowercase();
    let mine: Vec<&super::wallet::Account> = accounts
        .iter()
        .filter(|a| engine.is_none_or(|e| a.engine == e))
        .collect();
    let exact: Vec<&&super::wallet::Account> = mine
        .iter()
        .filter(|a| {
            a.id == named.trim()
                || a.name.to_lowercase() == want
                // "This Mac" still names this Mac's own sign-in, however it is shown.
                || (a.is_this_mac() && want == super::wallet::DEFAULT_NAME.to_lowercase())
        })
        .collect();
    let found: Vec<&&super::wallet::Account> = if exact.is_empty() && !want.is_empty() {
        mine.iter()
            .filter(|a| a.name.to_lowercase().contains(&want))
            .collect()
    } else {
        exact
    };
    let names = || {
        mine.iter()
            .map(|a| format!("“{}” ({})", a.name, a.engine.label()))
            .collect::<Vec<_>>()
            .join(", ")
    };
    match found.as_slice() {
        [one] => Ok((**one).clone()),
        [] => Err(format!(
            "There's no account called “{}”. The accounts are: {}.",
            named.trim(),
            names()
        )),
        _ => Err(format!(
            "More than one account matches “{}”: {}. Say which, with `engine` or the full name.",
            named.trim(),
            names()
        )),
    }
}

/// The engine's account ids with `first` moved to the front.
pub fn order_with_first(accounts: &[super::wallet::Account], first: &str) -> Vec<String> {
    std::iter::once(first.to_string())
        .chain(
            accounts
                .iter()
                .map(|a| a.id.clone())
                .filter(|id| id != first),
        )
        .collect()
}

/// `use_account`: put the named account first for its engine. Only a
/// signed-in one: a turn on an account it can't use would just fail over.
pub async fn use_account(app: &AppHandle, args: &Value) -> Value {
    let account = match named_account(args).await {
        Ok(a) => a,
        Err(e) => return error(e),
    };
    match switch_now(app, account.engine, &account.id) {
        Ok(()) => text(format!(
            "{} turns now start on “{}”. If it reaches its limit they move to the next account, as before.",
            account.engine.label(),
            account.name
        )),
        Err(e) => error(e.to_string()),
    }
}

/// The signed-in account `args` names, by the names the user sees (an
/// unnamed sign-in shows as its email).
async fn named_account(args: &Value) -> Result<super::wallet::Account, String> {
    let Some(named) = arg(args, "account") else {
        return Err("`account` is required: its name as usage_overview lists it.".into());
    };
    let engine = arg(args, "engine")
        .map(Engine::parse)
        .transpose()
        .map_err(|e| e.to_string())?;
    let shown: Vec<super::wallet::Account> = super::wallet::list()
        .into_iter()
        .map(|a| super::wallet::labelled(a, true))
        .collect();
    let account = pick_account(&shown, named, engine)?;
    if !super::wallet::signed_in(&account).await {
        return Err(format!(
            "“{}” isn't signed in on this Mac. Ask the user to sign it in under Settings → Accounts & usage; nothing changed.",
            account.name
        ));
    }
    Ok(account)
}

/// The same as the desk's and the phone's "Use this one now".
fn switch_now(
    app: &AppHandle,
    engine: Engine,
    id: &str,
) -> Result<(), crate::errors::CommandError> {
    super::wallet::use_first(engine, id)?;
    let _ = tauri::Emitter::emit(app, "agents-accounts-changed", ());
    let _ = tauri::Emitter::emit(app, super::runner::EVENT_USAGE_PLAN, ());
    Ok(())
}

/* ------------------------------------------------ the switch on a card */

/// A switch the user OKs on a card (`use_account` from a check-in, a
/// routine or another agent's message). Observed: the card blocked a 3 a.m.
/// check-in for four minutes, expired unanswered, and the Chief told the
/// owner to make the switch in Settings himself. Now nothing waits on it: it
/// stays in the chat until answered, and Allow makes the switch.
#[derive(Debug, Clone, serde::Serialize, serde::Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct AccountSwitch {
    pub engine: Engine,
    pub id: String,
    pub name: String,
}

/// The card for a switch. Pure.
pub fn switch_card(engine: Engine, id: &str, name: &str) -> store::Approval {
    let mut card = super::mcp::new_card(
        store::new_id(),
        format!("Run turns on “{name}” first?"),
        format!(
            "Every agent's next {} turn starts on it; when it reaches its limit, turns move to the next account as before.",
            engine.label()
        ),
        None,
    );
    card.account_switch = Some(AccountSwitch {
        engine,
        id: id.to_string(),
        name: name.to_string(),
    });
    card.risk = Some(store::Risk::Low);
    card
}

/// What the agent is told once the card is up (or already was). Pure.
pub fn switch_asked(name: &str, already: bool) -> String {
    let lead = if already {
        format!("The card asking to run turns on “{name}” is still open in your chat.")
    } else {
        format!("Nothing changed yet: the user has a card in your chat, “Run turns on “{name}” first?”.")
    };
    format!("{lead} It stays until they answer, and their Allow makes the switch. Say in one line that it's waiting for their OK there. Don't ask again, and don't send them to Settings.")
}

/// `use_account` when the turn isn't the user's own message: one standing
/// card, never a wait.
pub async fn ask_to_switch(app: &AppHandle, caller: &store::Agent, args: &Value) -> Value {
    let account = match named_account(args).await {
        Ok(a) => a,
        Err(e) => return error(e),
    };
    let open = store::pending_approvals(&caller.id).unwrap_or_default();
    if open.iter().any(|a| {
        a.account_switch
            .as_ref()
            .is_some_and(|s| s.engine == account.engine && s.id == account.id)
    }) {
        return text(switch_asked(&account.name, true));
    }
    let mut message = super::runner::new_message(&caller.id, store::MessageKind::Approval, "");
    message.approval = Some(switch_card(account.engine, &account.id, &account.name));
    if let Err(e) = super::runner::record_own(app, message) {
        return error(e.to_string());
    }
    store::refresh_pending(&caller.id);
    super::notify::refresh_badge(app);
    text(switch_asked(&account.name, false))
}

/// The switch card answered (desk, phone or a typed yes): Allow makes it.
pub fn answer_switch(
    app: &AppHandle,
    agent_id: &str,
    approval: &store::Approval,
    allow: bool,
) -> Result<(), crate::errors::CommandError> {
    use crate::errors::CommandError;
    let Some(s) = approval.account_switch.clone() else {
        return Err(CommandError::expected("That isn't a card about accounts."));
    };
    if allow {
        switch_now(app, s.engine, &s.id).map_err(|_| {
            CommandError::expected(format!(
                "“{}” isn't in your accounts any more, so nothing changed.",
                s.name
            ))
        })?;
    }
    let status = if allow {
        store::ApprovalStatus::Allowed
    } else {
        store::ApprovalStatus::Denied
    };
    if let Some(m) = store::set_approval_status(agent_id, &approval.request_id, status)? {
        let _ = tauri::Emitter::emit(app, super::runner::EVENT_MESSAGE, &m);
    }
    if allow {
        let line = format!("{} turns now start on “{}”.", s.engine.label(), s.name);
        let _ = super::runner::record_own(
            app,
            super::runner::new_message(agent_id, store::MessageKind::Note, line),
        );
    }
    store::refresh_pending(agent_id);
    let _ = tauri::Emitter::emit(app, super::runner::EVENT_REGISTRY, ());
    super::notify::refresh_badge(app);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn use_account_finds_the_named_account_and_puts_it_first() {
        use crate::agents::wallet::Account;
        let acct = |id: &str, engine: Engine, name: &str| Account {
            id: id.into(),
            engine,
            name: name.into(),
            added_at: 0,
            limit: None,
        };
        let all = vec![
            acct("default", Engine::Claude, "This Mac"),
            acct("a1", Engine::Claude, "Personal Account"),
            acct("a2", Engine::Claude, "Work Account"),
            acct("default", Engine::Codex, "This Mac"),
        ];
        let picked = pick_account(&all, "personal", None).unwrap();
        assert_eq!(picked.id, "a1");
        assert_eq!(pick_account(&all, "Work Account", None).unwrap().id, "a2");
        assert_eq!(
            pick_account(&all, "a2", Some(Engine::Claude)).unwrap().id,
            "a2"
        );
        // On both engines: say which.
        assert!(pick_account(&all, "This Mac", None)
            .unwrap_err()
            .contains("More than one"));
        assert_eq!(
            pick_account(&all, "this mac", Some(Engine::Codex))
                .unwrap()
                .engine,
            Engine::Codex
        );
        // "account" matches all of Claude Code's added ones.
        assert!(pick_account(&all, "account", Some(Engine::Claude)).is_err());
        let none = pick_account(&all, "Family", None).unwrap_err();
        assert!(none.contains("“Personal Account” (Claude Code)"), "{none}");
        let claude: Vec<Account> = all[..3].to_vec();
        assert_eq!(order_with_first(&claude, "a2"), ["a2", "default", "a1"]);
        assert_eq!(
            order_with_first(&claude, "default"),
            ["default", "a1", "a2"]
        );
    }

    /// A switch asked for from a check-in: a card nothing waits on, which
    /// no sweep closes, and the agent is told not to send the user to
    /// Settings or ask again.
    #[test]
    fn a_switch_on_a_card_waits_for_the_user_not_the_turn() {
        use crate::agents::expiry::{verdict, Moment};
        let card = switch_card(Engine::Claude, "a1", "Personal Account");
        assert_eq!(card.title, "Run turns on “Personal Account” first?");
        assert!(card.detail.contains("Claude Code turn"), "{}", card.detail);
        assert_eq!(
            card.account_switch,
            Some(AccountSwitch {
                engine: Engine::Claude,
                id: "a1".into(),
                name: "Personal Account".into(),
            })
        );
        assert!(card.tool.is_none(), "never tied to a tool call");
        let day = 24 * 60 * 60 * 1000;
        for moment in [Moment::Launch, Moment::TurnEnded, Moment::Tick] {
            assert_eq!(verdict(&card, day, false, moment), None, "{moment:?}");
        }
        // The same JSON the phone and the desk read.
        let json = serde_json::to_value(&card).unwrap();
        assert_eq!(json["accountSwitch"]["engine"], "claude");
        assert_eq!(json["accountSwitch"]["name"], "Personal Account");
        for already in [false, true] {
            let told = switch_asked("Personal Account", already);
            assert!(told.contains("Personal Account"));
            assert!(told.contains("Don't ask again"));
            assert!(told.contains("don't send them to Settings"));
        }
        assert!(switch_asked("Personal Account", false).starts_with("Nothing changed yet"));
    }

    #[test]
    fn every_tool_is_read_only_or_guarded() {
        let names: Vec<&str> = TOOLS.iter().map(|t| t.name).collect();
        assert_eq!(
            names,
            [
                "usage_overview",
                "use_account",
                "set_engine_fallback",
                "set_routine_model"
            ]
        );
        // What changes the user's setting or runs work is the Chief's alone.
        for t in TOOLS {
            assert_eq!(
                t.main_only,
                matches!(
                    t.name,
                    "use_account" | "set_engine_fallback" | "set_routine_model"
                ),
                "{}",
                t.name
            );
        }
    }
}

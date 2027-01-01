//! Settings → Accounts & usage and the phone's read-only view: the capacity
//! inventory (`agents::inventory`). Usage modes and the list of ideas for
//! leftover usage were removed (17 Dec 2026).

use tauri::{AppHandle, Emitter};

use crate::agents::{self, inventory::Inventory, runner, usage_plan};
use crate::errors::CommandError;

fn changed(app: &AppHandle) {
    let _ = app.emit(runner::EVENT_USAGE_PLAN, ());
}

/// Every engine and account with what each last reported, and other compute
/// on this Mac.
///
/// Someone is looking: every account is read again without a turn
/// (`usage_read`), unless that ran in the last two minutes. That happens
/// behind this answer, which is what is known now; a change arrives as
/// `agents://quota`.
#[tauri::command]
#[tracing::instrument(skip(app))]
pub async fn agents_usage_overview(
    app: AppHandle,
    look: Option<bool>,
) -> Result<Inventory, CommandError> {
    // `look: false`: a glance (the sidebar's account row), not someone
    // looking; what is known, with no read of its own.
    if look != Some(false) {
        let handle = app.clone();
        tauri::async_runtime::spawn(async move {
            agents::usage_read::refresh_if_stale(&handle).await;
        });
    }
    Ok(agents::inventory::read().await)
}

/// The user answered "This Mac's Claude Code is now signed in as …" ("Add
/// it" or "Not now"): it isn't said again.
#[tauri::command]
#[tracing::instrument(skip(app))]
pub async fn agents_usage_sign_in_seen(app: AppHandle, key: String) -> Result<(), CommandError> {
    tokio::task::spawn_blocking(move || usage_plan::sign_in_told(&key))
        .await
        .map_err(agents::err_other)?;
    changed(&app);
    Ok(())
}

/// What a just-signed-in account turned out to be.
#[derive(Debug, Clone, serde::Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct AccountCheck {
    /// The id of an account earlier in the list that this one is the same
    /// account as, by the engines' own records (`inventory::same_as`).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub same_as: Option<String>,
}

/// The twin of `id` among an inventory's accounts, by its `same_as` name.
pub fn twin_of(inv: &Inventory, engine: agents::engine::Engine, id: &str) -> AccountCheck {
    let of = |a: &&agents::inventory::AccountLine| a.engine == engine;
    let same_as = inv
        .accounts
        .iter()
        .filter(of)
        .find(|a| a.id == id)
        .and_then(|line| line.same_as.as_ref())
        .and_then(|name| {
            inv.accounts
                .iter()
                .filter(of)
                .find(|a| &a.name == name && a.id != id)
                .map(|a| a.id.clone())
        });
    AccountCheck { same_as }
}

/// Right after an account is signed in: read it once, and say whether it's
/// an account already in the list, so a duplicate is said at once rather
/// than found later in Usage.
#[tauri::command]
#[tracing::instrument(skip(app))]
pub async fn agents_usage_check_account(
    app: AppHandle,
    engine: String,
    id: String,
) -> Result<AccountCheck, CommandError> {
    let engine = agents::engine::Engine::parse(&engine)?;
    if agents::usage_read::check_one(engine, &id).await {
        let _ = app.emit(runner::EVENT_QUOTA, ());
    }
    let inv = agents::inventory::read().await;
    Ok(twin_of(&inv, engine, &id))
}

/// Settings → Accounts & usage, "When every account of an engine is out":
/// each engine's choice (`agents::crossover`) and the agents carrying on
/// with the other engine right now.
#[tauri::command]
#[tracing::instrument]
pub async fn agents_crossover() -> Result<agents::crossover::View, CommandError> {
    tokio::task::spawn_blocking(|| {
        let all = agents::store::list().unwrap_or_default();
        agents::crossover::view(&all)
    })
    .await
    .map_err(agents::err_other)
}

/// Ask first, carry on with the other engine, or wait for the refill, when
/// every account of `engine` is out.
#[tauri::command]
#[tracing::instrument(skip(app))]
pub async fn agents_set_crossover(
    app: AppHandle,
    engine: String,
    mode: String,
) -> Result<agents::crossover::View, CommandError> {
    let engine = agents::engine::Engine::parse(&engine)?;
    let mode = agents::crossover::Mode::parse(&mode)?;
    let view = tokio::task::spawn_blocking(move || {
        agents::crossover::set_mode(engine, mode)?;
        let all = agents::store::list().unwrap_or_default();
        Ok::<_, CommandError>(agents::crossover::view(&all))
    })
    .await
    .map_err(agents::err_other)??;
    changed(&app);
    Ok(view)
}

/* ------------------------------------------------- terminal tabs' accounts */

/// The notice a terminal tab hasn't acted on yet: its account ran out while
/// no tab was showing it (`agents::tab_accounts`).
#[tauri::command]
#[tracing::instrument]
pub fn tab_account_notice(
    session_id: String,
) -> Result<Option<agents::tab_accounts::Notice>, CommandError> {
    Ok(agents::tab_accounts::pending(&session_id))
}

/// The tab switched, or the user put its notice away.
#[tauri::command]
#[tracing::instrument]
pub fn tab_account_settle(session_id: String) -> Result<(), CommandError> {
    agents::tab_accounts::settle(&session_id);
    Ok(())
}

/// The account chip on a terminal tab: what it runs on and what it can move to.
#[tauri::command]
#[tracing::instrument]
pub async fn tab_account_info(
    session_id: String,
) -> Result<agents::tab_accounts::TabAccounts, CommandError> {
    Ok(agents::tab_accounts::info(&session_id).await)
}

/// The user moved a terminal tab to another account from its chip: the tab
/// restarts there with its conversation (the returned notice says how).
#[tauri::command]
#[tracing::instrument]
pub async fn tab_account_choose(
    session_id: String,
    account_id: String,
) -> Result<agents::tab_accounts::Notice, CommandError> {
    agents::tab_accounts::choose(&session_id, &account_id).await
}

/// Switch on its own, ask, or off: what a terminal tab does when its
/// account runs out.
#[tauri::command]
#[tracing::instrument]
pub async fn tab_account_mode() -> Result<agents::tab_accounts::Mode, CommandError> {
    tokio::task::spawn_blocking(agents::tab_accounts::mode)
        .await
        .map_err(agents::err_other)
}

#[tauri::command]
#[tracing::instrument]
pub async fn tab_account_set_mode(
    mode: String,
) -> Result<agents::tab_accounts::Mode, CommandError> {
    let mode = agents::tab_accounts::Mode::parse(&mode)?;
    tokio::task::spawn_blocking(move || agents::tab_accounts::set_mode(mode))
        .await
        .map_err(agents::err_other)??;
    Ok(mode)
}

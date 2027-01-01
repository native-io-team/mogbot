//! The one-time update for "agents work the way Claude Code and Codex do"
//! (16 Dec 2026), run at launch before any turn can start.
//!
//! First a copy of the agents' state as it was ([`backup`]): every file at
//! the top of the agents folder (the registry, settings) and at the top of
//! each agent's home (its instructions and memory, chat, cards, conversations,
//! hand-offs, the old task list, held messages), into
//! `<app support>/backups/before-agents-update-<time>/`, with a `MANIFEST.txt`.
//! Folders inside a home (worktrees, browser profiles, attachments) aren't
//! touched by the update and aren't copied. On APFS the copies are clones,
//! so they cost almost no space. No copy, no update: it is tried again at
//! the next launch.
//!
//! Then, once (a marker file in the agents folder):
//! - Follow-ups the app recorded (`CheckIn::follow_up`) are removed: the app
//!   no longer runs them.
//! - The Chief's default instructions are brought up to date
//!   (`upgrade_chief`; the user's own words are never touched).
//! - A paused agent that holds work (messages from teammates waiting for
//!   Resume) is named in one line in the Chief's chat.
//!
//! Never touched: an agent's `extra.plain` flag (ignored now, left on disk),
//! its `tasks.jsonl` (frozen; the old to-dos card offers Keep / Clear), its
//! held messages (still held), its memory, routines and logins. Nothing here
//! starts a turn.

use std::path::{Path, PathBuf};

use tauri::AppHandle;

use super::store::{self, MessageKind, OrLog};

/// The marker that says the update ran, in the agents folder. Its text is
/// where the copy went.
pub const MARKER: &str = ".agents-update-2026-12";

/// What the update did, for the log and the tests.
#[derive(Debug, Default, PartialEq)]
pub struct Done {
    pub backup: Option<PathBuf>,
    pub follow_ups_removed: usize,
    pub chief_upgraded: bool,
    pub paused_holding: Vec<String>,
}

/// Run the update if it hasn't run. `None`: nothing to do (already ran, or
/// no agents yet), or the copy failed and it waits for the next launch.
pub fn run_at_launch(app: &AppHandle) -> Option<Done> {
    let done = run(|chief, line| {
        let _ = super::runner::record(
            app,
            super::runner::new_message(chief, MessageKind::Note, line),
        );
    })?;
    tracing::info!(
        "[Agents] Updated agents for one briefing and hand-offs: a copy of what was there is in {}; {} follow-ups removed; Chief's instructions {}; {} paused agents holding work",
        done.backup.as_deref().map(|p| p.display().to_string()).unwrap_or_default(),
        done.follow_ups_removed,
        if done.chief_upgraded { "brought up to date" } else { "left as they were" },
        done.paused_holding.len()
    );
    let _ = tauri::Emitter::emit(app, super::runner::EVENT_REGISTRY, ());
    Some(done)
}

/// [`run_at_launch`] with the chat line handed to `note` (the Chief's id and
/// the words). Pure apart from the files.
pub fn run(note: impl FnOnce(&str, &str)) -> Option<Done> {
    let root = store::agents_root().ok()?;
    if root.join(MARKER).exists() {
        return None;
    }
    let agents = store::list().ok()?;
    if agents.is_empty() {
        // A fresh install: nothing from before to carry.
        store::write_atomic(&root.join(MARKER), b"fresh").or_log("the agents update marker");
        return None;
    }
    run_for(&root, &agents, note)
}

fn run_for(root: &Path, agents: &[store::Agent], note: impl FnOnce(&str, &str)) -> Option<Done> {
    // A failed write must retry without taking a new snapshot of half-updated state.
    let pending = root.join(format!("{MARKER}.pending"));
    let backup = match std::fs::read_to_string(&pending).map(PathBuf::from) {
        Ok(path) if path.join("MANIFEST.txt").is_file() => path,
        _ => {
            let path = backup(root, agents).or_log("the pre-update copy of the agents")?;
            store::write_atomic(&pending, path.to_string_lossy().as_bytes())
                .or_log("the pending agents update")?;
            path
        }
    };
    let mut done = Done {
        backup: Some(backup),
        ..Default::default()
    };
    for a in agents {
        let n = a.check_ins.iter().filter(|c| c.follow_up).count();
        if n > 0 {
            store::update(&a.id, |a| a.check_ins.retain(|c| !c.follow_up))
                .or_log("an agent's follow-ups")?;
            done.follow_ups_removed += n;
        }
    }
    let chief = agents.iter().find(|a| a.is_main);
    if let Some(chief) = chief {
        done.chief_upgraded = super::upgrade_chief(chief).or_log("the Chief’s instructions")?;
    }
    done.paused_holding = agents
        .iter()
        .filter(|a| a.paused && !a.is_main)
        .filter_map(|a| {
            let held = super::runner::held_count(&a.id);
            (held > 0).then(|| holding_words(&a.name, held))
        })
        .collect();
    std::fs::rename(pending, root.join(MARKER)).or_log("the agents update marker")?;
    if let (Some(chief), false) = (chief, done.paused_holding.is_empty()) {
        note(&chief.id, &paused_line(&done.paused_holding));
    }
    Some(done)
}

/// "Finance (2 messages from teammates)". Pure.
fn holding_words(name: &str, held: usize) -> String {
    match held {
        1 => format!("{name} (1 message from a teammate)"),
        n => format!("{name} ({n} messages from teammates)"),
    }
}

/// The Chief's one line naming paused agents that hold work. Pure.
pub fn paused_line(holding: &[String]) -> String {
    format!(
        "Paused, with work waiting for them: {}. It runs when you resume them (each one's ⋯ menu).",
        holding.join(", ")
    )
}

/// Copy the agents' state as it was: every file at the top of the agents
/// folder and of each agent's home. Returns where it went.
pub fn backup(root: &Path, agents: &[store::Agent]) -> Result<PathBuf, String> {
    let base = root
        .parent()
        .ok_or("the agents folder has no parent")?
        .join("backups");
    let stamp = chrono::Local::now().format("%Y%m%d-%H%M%S");
    let dest = base.join(format!("before-agents-update-{stamp}"));
    store::ensure_private_dir(&base).map_err(|e| e.to_string())?;
    std::fs::create_dir(&dest).map_err(|e| e.to_string())?;
    let mut manifest = vec![format!(
        "A copy of the agents' state before the update ({stamp}). Restore by quitting the app and copying these files back over {}.",
        root.display()
    )];
    let copied = copy_files(root, &dest.join("agents"))?;
    manifest.push(format!("agents/: {copied} files"));
    for a in agents {
        let Ok(home) = store::agent_home(&a.id) else {
            continue;
        };
        if !home.is_dir() {
            continue;
        }
        let n = copy_files(&home, &dest.join("agents").join(&a.id))?;
        manifest.push(format!("agents/{}/ ({}): {n} files", a.id, a.name));
    }
    std::fs::write(dest.join("MANIFEST.txt"), manifest.join("\n") + "\n")
        .map_err(|e| e.to_string())?;
    Ok(dest)
}

/// The files directly in `from` (not its folders) into `to`. `std::fs::copy`
/// clones on APFS.
fn copy_files(from: &Path, to: &Path) -> Result<usize, String> {
    std::fs::create_dir_all(to).map_err(|e| e.to_string())?;
    let mut n = 0;
    for entry in std::fs::read_dir(from).map_err(|e| e.to_string())? {
        let entry = entry.map_err(|e| e.to_string())?;
        let ft = entry.file_type().map_err(|e| e.to_string())?;
        if !ft.is_file() {
            continue;
        }
        std::fs::copy(entry.path(), to.join(entry.file_name()))
            .map_err(|e| format!("{}: {e}", entry.path().display()))?;
        n += 1;
    }
    Ok(n)
}

#[cfg(test)]
#[path = "agents_update_tests.rs"]
mod tests;

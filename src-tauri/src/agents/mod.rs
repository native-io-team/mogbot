//! # Agents
//!
//! Persistent, named AI agents the user chats with, a Grok Bot-style
//! experience running on the user's own Claude Code. One of them, the Chief of
//! Staff, manages the rest: it creates, briefs, delegates to and deletes them.
//!
//! - [`apps`]: the user's Claude Code MCP servers, which every turn loads
//! - [`store`]: the registry and each agent's home (CLAUDE.md + chat log)
//! - [`runner`]: per-agent inbox; each turn is one `claude --print --resume`
//!   or one `codex app-server` (`codex exec [resume]` on a Codex without it)
//! - [`engine`]: Claude Code or Codex per agent: availability, sign-in, models
//! - [`driver`]: how one turn runs its engine (the per-engine boundary)
//! - [`claude`]: Claude Code's command line for a turn
//! - [`codex`]: Codex's command line and JSONL, mapped onto the same turn steps
//! - [`codex_app`]: Codex's app-server: streaming, approval cards, interrupt
//! - [`context`]: how full a conversation is, only as its engine reports it
//! - [`disk`]: free disk space: notes and cards when low, stale dependency folders pruned from agent homes
//! - [`tidy`]: compaction on for every turn, and the app's own tidy between turns
//! - [`mcp`]: the tools agents get (team, projects, management, approvals)
//! - [`permissions`]: "Always allow" rules and how narrowly they match
//! - [`policy`]: what each agent may do (projects, folders, apps, browser, independence, rules), and the team default
//! - [`policy_card`]: "Change this agent's settings?", the card behind `propose_settings_change`
//! - [`notify`]: macOS notifications and the Dock badge
//! - [`tray`]: the menu-bar icon, and what a quit would interrupt
//! - [`quick_entry`]: the system-wide shortcut and its floating composer
//! - [`attachments`]: files sent with a message, copied into the agent's home
//! - [`failure`]: a failed turn in Agents' own words (usage limit, signed out)
//! - [`files`]: files an agent shares back, the Files list, paths in prose
//! - [`import`]: bring an existing setup over from another assistant
//! - [`arrival`]: an imported agent told where it is now (its home, foreign paths, tools)
//! - [`other_app`]: a one-time, read-only copy of the team from the app this grew out of
//! - [`schedule`]: check-ins and routines that wake an agent on time
//! - [`project`]: binding an agent to a project, and what its turns changed there
//! - [`task`]: a copy of the project (a git worktree) per task, kept or discarded
//! - [`procs`]: a turn's whole process tree, so Stop and quit leave nothing running
//! - [`prompts`]: voice and role
//! - [`rooms`]: group conversations of 2–6 agents, @one or @everyone
//! - [`search`]: find a message across every conversation
//! - [`secrets`]: credentials an agent asked for, kept in the Keychain, never shown to it
//! - [`mac_apps`]: this Mac's Calendar, Reminders, Contacts, Notes and Messages as tools, one Allow per app
//! - [`logins`]: login cards (`request_login`), the team's list, what an agent can reach
//! - [`browser`]: the team's signed-in Chrome (Claude in Chrome), set up once, per agent, never for outside text
//! - [`chrome_health`]: whether Claude in Chrome answers, per turn, so a turn uses the way into Chrome that works
//! - [`browser_profiles`]: which Chrome profile a site is signed in to, found by the agent and remembered by the app
//! - [`access_check`]: "Checking what your team can already reach" after an import
//! - [`conn_relay`]: a turn reaches a connected app through the bridge, never holding its token
//! - [`connections`]: accounts connected through them, per-agent grants, what a turn gets
//! - [`oauth`]: signing in to a remote MCP server ourselves (PKCE, loopback)
//! - [`team_setup`]: "Setting up your team" after an import: one checklist, quiet agents, the fan-out cap
//! - [`on_its_own`]: "What can this agent do without asking me?", from the app's own stores; narrowing only
//! - [`team_reach`]: who on the team can reach an app, from what the app knows (`who_can_reach`)
//! - [`follow_up`]: a reply that promised work and stopped gets run as a follow-up
//! - [`quiet`]: the team's quiet hours: scheduled work waits, notifications are held
//! - [`templates`]: ready-made agents (role templates) the Chief and the New agent dialog offer
//! - [`stream`]: a reply while it is being written (drafts)
//! - [`usage`]: tokens and cost per agent, from each turn's `result` event
//! - [`work`]: what a turn did, step by step, for the timeline under its reply
//!
//! Full design: docs/agents.md.

pub mod access_chain;
pub mod access_check;
pub mod account_reach;
pub mod admin;
pub mod agency;
pub mod agent_waits;
pub mod answer_batch;
pub mod answer_gate;
pub mod answered;
pub mod app_connect;
pub mod approval_claim;
pub mod apps;
pub mod arrival;
pub mod ask_jobs;
pub mod ask_ledger;
pub mod attachments;
pub mod autoallow;
pub mod away;
pub mod away_queue;
pub mod back_ref;

/// Test copy only (`brand.json` names it "Mogbot Test"): its agents work in
/// their own homes, never the user's real project folders, ask before
/// anything that isn't a read, and the asks seeded from the real app are
/// never nudged into turns.
pub fn test_fence() -> bool {
    crate::brand::NAME == "Mogbot Test"
}

/// Test copy only: a path it must keep its hands off. Everything outside
/// its own app-support folder is the real app's (10 Dec: a copy seeded from
/// the real registry swept the real agents' worktrees as nobody's).
pub fn fenced_from(path: &std::path::Path) -> bool {
    test_fence() && !path.starts_with(crate::brand::app_support_dir())
}

/// A path inside some project's `.worktrees` folder: where agent copies live.
pub fn in_worktree_area(path: &std::path::Path) -> bool {
    path.components().any(|c| c.as_os_str() == ".worktrees")
}

/// Test copy only: git arguments that would change a repository's worktree
/// registry (`git worktree add/remove/prune/lock/move/repair`) or delete a
/// branch, or that name a path inside a `.worktrees` folder.
pub fn fenced_git_args(args: &[&str]) -> bool {
    test_fence() && touches_worktrees(args)
}

fn touches_worktrees(args: &[&str]) -> bool {
    let registry = args.first() == Some(&"worktree") && args.get(1) != Some(&"list");
    let branch_delete = args.first() == Some(&"branch")
        && args.iter().any(|a| matches!(*a, "-d" | "-D" | "--delete"));
    registry
        || branch_delete
        || args
            .iter()
            .any(|a| in_worktree_area(std::path::Path::new(a)))
}

#[cfg(test)]
mod fence_tests {
    use super::touches_worktrees;

    #[test]
    fn worktree_writes_branch_deletes_and_copy_paths_are_fenced() {
        assert!(touches_worktrees(&["worktree", "remove", "--force", "/x"]));
        assert!(touches_worktrees(&["worktree", "prune"]));
        assert!(touches_worktrees(&["worktree", "add", "-b", "b", "/x"]));
        assert!(touches_worktrees(&["branch", "-d", "agent/x"]));
        assert!(touches_worktrees(&["branch", "-D", "agent/x"]));
        assert!(touches_worktrees(&[
            "-C",
            "/Users/j/ShipStudio/.worktrees/mogbot/a-0416",
            "status"
        ]));
        assert!(!touches_worktrees(&["worktree", "list", "--porcelain"]));
        assert!(!touches_worktrees(&["status", "--porcelain"]));
        assert!(!touches_worktrees(&["branch", "--show-current"]));
    }
}

/// The one refusal every fenced call returns.
pub fn fence_refusal() -> crate::errors::CommandError {
    crate::errors::CommandError::expected(
        "This test copy never touches the real app's projects, copies or worktrees.",
    )
}
pub mod blocks;
pub mod brief;
pub mod briefing;
pub mod broker;
pub mod browser;
pub mod browser_gate;
pub mod browser_profiles;
pub mod capabilities;
pub mod capacity;
pub mod checker;
pub mod chief_copy;
pub mod chief_decisions;
pub mod chrome_health;
pub mod chrome_route;
pub mod claude;
pub mod clock;
pub mod codex;
pub mod codex_app;
pub mod compute;
pub mod conn_relay;
pub mod connections;
pub mod connector;
pub mod context;
pub mod conversation_title;
pub mod conversations;
pub mod coverage;
pub mod crossover;
pub mod data_out;
pub mod deadline;
pub mod deadline_ask;
pub mod decisions;
pub mod declined;
pub mod defaults;
pub mod describe;
pub mod desk_gate;
pub mod dev_servers;
pub mod disk;
#[cfg(test)]
mod disk_writes_bench;
pub mod done_status;
pub mod draft;
pub mod driver;
pub mod e2e_alias;
pub mod egress;
pub mod engine;
pub mod eod;
pub mod expiry;
pub mod exposure;
pub mod failure;
pub mod files;
pub mod folders;
pub mod follow_up;
pub mod forecast;
pub mod full_send;
pub mod gh_scope;
pub mod go_hard;
pub mod guide;
pub mod handoff;
pub mod harvest;
pub mod held_sends;
pub mod identity;
pub mod import;
pub mod import_choice;
pub mod import_export;
pub mod import_formats;
pub mod independence;
pub mod installs;
pub mod interview;
pub mod inventory;
pub mod job_resume;
pub mod jobs;
pub mod keep_going;
pub mod keys;
pub mod kill_gate;
pub mod level_hint;
pub mod links;
pub mod local_links;
pub mod lockstep;
pub mod login_relay;
pub mod logins;
pub mod mac_apps;
pub mod mcp;
pub mod memory;
pub mod missions;
pub mod missions_judge;
pub mod missions_run;
pub mod narration;
pub mod notify;
pub mod oauth;
pub mod on_its_own;
pub mod opencode;
pub mod orchestra;
pub mod other_app;
pub mod outward;
pub mod page;
pub mod paste;
pub mod paths;
pub mod permissions;
pub mod phone_signin;
pub mod plan_grant;
pub mod playbook;
pub mod policy;
pub mod policy_card;
pub mod presence;
pub mod preview_fix;
pub mod preview_test;
pub mod procs;
pub mod project;
pub mod project_tools;
pub mod prompts;
pub mod quick_entry;
pub mod quiet;
pub mod quota;
pub mod reach;
pub mod recall;
pub mod recipe;
pub mod remember;
pub mod reply;
pub mod repo_trust;
pub mod report_summary;
pub mod results;
pub mod review;
pub mod review_queue;
pub mod rewind;
pub mod rewind_code;
pub mod risk_note;
pub mod room_tools;
pub mod rooms;
pub mod routine_cap;
pub mod routine_steps;
pub mod routines_bulk;
pub mod runner;
pub mod runs;
pub mod saver;
pub mod schedule;
pub mod search;
pub mod secrets;
pub mod sessions;
pub mod settings_tools;
pub mod share_text;
pub mod sign_in_change;
pub mod skills_learn;
pub mod slack;
pub mod slack_api;
pub mod speak_up;
pub mod standing;
pub mod starters;
pub mod store;
pub mod stream;
pub mod survive;
pub mod tab_accounts;
pub mod takeover;
pub mod task;
pub mod task_card;
pub mod task_grant;
pub mod task_hygiene;
pub mod tasks;
pub mod tasks_keep;
pub mod team_reach;
pub mod team_record;
pub mod team_setup;
pub mod templates;
pub mod tidy;
pub mod tool_hints;
pub mod transcript;
pub mod tray;
pub mod tray_accounts;
pub mod turn_end;
pub mod typed_answer;
pub mod usage;
pub mod usage_plan;
pub mod usage_read;
pub mod usage_story;
pub mod usage_tools;
pub mod wallet;
pub mod watch;
pub mod watch_mac;
pub mod watch_options;
pub mod watch_seal;
pub mod watch_seal_codex;
pub mod welcome_back;
pub mod work;
pub mod workplace;

use crate::errors::CommandError;

pub(crate) fn err_other(message: impl std::fmt::Display) -> CommandError {
    CommandError::Other {
        message: message.to_string(),
    }
}

pub(crate) fn err_io(e: impl std::fmt::Display) -> CommandError {
    let message = e.to_string();
    // A full disk is the one write failure people hit, and "I/O error: No
    // space left on device (os error 28)" names neither it nor the fix.
    if is_disk_full(&message) {
        tracing::warn!("[Agents] Write failed, disk full: {message}");
        return CommandError::expected(DISK_FULL_LINE);
    }
    CommandError::Io { message }
}

/// The sentence for a write that failed because this Mac's disk is full.
pub(crate) const DISK_FULL_LINE: &str = concat!("This ", crate::computer::noun!(), " is out of disk space, so the app couldn't save that. Free up some space (Settings → Agents shows the largest agent folders), then try again.");

pub(crate) fn is_disk_full(message: &str) -> bool {
    let lower = message.to_lowercase();
    lower.contains("os error 28")
        || lower.contains("no space left on device")
        || message == DISK_FULL_LINE
}

#[cfg(test)]
mod err_io_tests {
    #[test]
    fn a_full_disk_is_said_with_its_fix_never_the_os_error() {
        let e = super::err_io(std::io::Error::from_raw_os_error(28));
        let said = e.to_string();
        assert!(said.contains("out of disk space"), "{said}");
        assert!(!said.contains("os error"), "{said}");
        let other = super::err_io("Permission denied (os error 13)").to_string();
        assert!(other.contains("os error 13"));
    }
}

pub(crate) fn err_invalid(field: &str, reason: impl Into<String>) -> CommandError {
    CommandError::Validation {
        field: field.to_string(),
        reason: reason.into(),
    }
}

/// The Chief speaks first: a new Chief's chat opens on its greeting. A
/// failure here is logged, never fatal; the chat is only emptier.
fn greet(agent_id: &str) {
    let message = store::AgentMessage {
        id: store::new_id(),
        agent_id: agent_id.to_string(),
        ts: store::now_ms(),
        kind: store::MessageKind::Agent,
        text: prompts::CHIEF_GREETING.to_string(),
        peer: None,
        approval: None,
        attachments: Vec::new(),
        check_in: None,
        stopped: false,
        mentions: Vec::new(),
        failure: None,
        changes: None,
        session: None,
        client_id: None,
        work: None,
        fresh: false,
        result: None,
        revises: None,
        reply_to: None,
        answers: None,
        summary: None,
        answer: false,
        done_check: None,
        takeover: false,
        room: None,
        decide: Vec::new(),
        local_links: Vec::new(),
        blocks: None,
        remembered: None,
        via: None,
        fix: None,
        conversation: None,
    };
    if let Err(e) = store::append_message(&message) {
        tracing::warn!("[Agents] Couldn't write the Chief's greeting: {e}");
    }
}

/// A page of the log as a chat shows it now, on the desk and the phone
/// alike. Call after the log's lock is let go: each reads state of its own.
pub fn as_shown(agent_id: &str, page: &mut [store::AgentMessage]) {
    // What each turn did.
    work::apply(agent_id, page);
    // A login card's sign-in under way, as it is now.
    logins::apply(page);
    // A step-in the user is in right now.
    // Every card in plain words; an admin's batch as it is now.
    admin::apply(page);
    // A remembered rule's line: still in force, or undone.
    remember::apply(agent_id, page);
    // What done means for each ask, and where it stands.
    done_status::apply(agent_id, page);
}

/// The Chief of Staff exists from the first time anyone looks.
pub fn ensure_main() -> Result<store::Agent, CommandError> {
    if let Some(main) = store::list()?.into_iter().find(|a| a.is_main) {
        admin::note_upgrade(&main);
        if let Err(e) = upgrade_chief(&main) {
            tracing::warn!("[Agents] Couldn't bring the Chief's instructions up to date: {e}");
        }
        return Ok(main);
    }
    let created = store::create(store::NewAgent {
        name: prompts::CHIEF_NAME.to_string(),
        role: prompts::CHIEF_ROLE.to_string(),
        instructions: prompts::CHIEF_INSTRUCTIONS.to_string(),
        shape: Some(5),
        // The app's accent (`src/lib/accent.ts`). Its key is the app's mark on
        // Graphite all the same (`keys::fill`).
        color: Some("white".to_string()),
        is_main: true,
    });
    match created {
        Ok(agent) => {
            // The first Chief means a new install: it starts at Bold.
            if let Err(e) = independence::start_new_install(store::now_ms()) {
                tracing::warn!("[Agents] Couldn't set a new install's independence: {e}");
            }
            greet(&agent.id);
            admin::mark_noted(&agent.id);
            Ok(agent)
        }
        // Two callers raced; the other one made it. When none did, the real
        // reason `store::create` failed is the error, not a generic line
        // that hides it (issue #62).
        Err(e) => create_race_outcome(store::list()?.into_iter().find(|a| a.is_main), &e),
    }
}

/// What a failed `store::create` of the Chief means: another caller's Chief
/// when one exists (they raced), else the real reason (issue #62).
fn create_race_outcome<T>(
    existing: Option<T>,
    cause: &dyn std::fmt::Display,
) -> Result<T, CommandError> {
    match existing {
        Some(main) => Ok(main),
        None => {
            tracing::warn!("[Agents] Couldn't create the Chief of Staff: {cause}");
            Err(err_other(format!(
                "Couldn't create the Chief of Staff: {cause}"
            )))
        }
    }
}

/// Bring a Chief made by an older build onto the current `CHIEF_INSTRUCTIONS`.
///
/// Only the app's own words are replaced: the old default, found word for
/// word in its `## Instructions`, becomes the new one, and anything the user
/// added around it stays where it was. Instructions the user rewrote (no old
/// default left intact) are theirs and are never touched, not even appended
/// to: new guidance tacked onto rules someone chose could contradict them.
/// Memory, the role and the heading are kept by `write_instructions`. Cheap
/// and idempotent (one read), so it runs on every look-up of the Chief.
/// Returns whether it rewrote anything.
pub(crate) fn upgrade_chief(chief: &store::Agent) -> Result<bool, CommandError> {
    let current = store::read_instructions(&chief.id)?;
    let Some(upgraded) = upgraded_chief_instructions(&current) else {
        return Ok(false);
    };
    store::write_instructions(&store::agent_home(&chief.id)?, chief, &upgraded)?;
    tracing::info!("[Agents] The Chief's instructions were brought up to date");
    Ok(true)
}

/// `instructions` with an old default swapped for the current one, or `None`
/// when there is nothing of ours to replace.
fn upgraded_chief_instructions(instructions: &str) -> Option<String> {
    if instructions.contains(prompts::CHIEF_INSTRUCTIONS) {
        return None;
    }
    // Longest first: an early default is a prefix of the one after it.
    let mut past: Vec<&str> = prompts::PAST_CHIEF_INSTRUCTIONS.to_vec();
    past.sort_by_key(|p| std::cmp::Reverse(p.len()));
    let old = past.into_iter().find(|p| instructions.contains(p))?;
    Some(instructions.replacen(old, prompts::CHIEF_INSTRUCTIONS, 1))
}

/// Whether `instructions` is one of the Chief's defaults, current or past:
/// the app's words, not the user's.
pub(crate) fn is_chief_default(instructions: &str) -> bool {
    let t = instructions.trim();
    t == prompts::CHIEF_INSTRUCTIONS || prompts::PAST_CHIEF_INSTRUCTIONS.contains(&t)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_new_chief_opens_on_its_greeting_once() {
        let _serial = store::tests_lock();
        let dir = tempfile::tempdir().unwrap();
        store::set_root_for_tests(Some(dir.path().to_path_buf()));
        let chief = ensure_main().unwrap();
        let again = ensure_main().unwrap();
        let log = store::messages(&chief.id, 10).unwrap();
        store::set_root_for_tests(None);
        assert_eq!(chief.id, again.id);
        assert_eq!(
            log.len(),
            1,
            "one greeting, however often the Chief is looked up"
        );
        assert_eq!(log[0].kind, store::MessageKind::Agent);
        assert_eq!(log[0].text, prompts::CHIEF_GREETING);
    }

    fn chief_with(dir: &std::path::Path, instructions: &str, memory: &str) -> store::Agent {
        store::set_root_for_tests(Some(dir.to_path_buf()));
        let chief = ensure_main().unwrap();
        let home = store::agent_home(&chief.id).unwrap();
        let md = format!(
            "# {}\n\n{}\n\n## Instructions\n\n{instructions}\n\n## Memory\n\n{memory}\n",
            chief.name, chief.role
        );
        std::fs::write(home.join("CLAUDE.md"), md).unwrap();
        chief
    }

    fn claude_md(chief: &store::Agent) -> String {
        std::fs::read_to_string(store::agent_home(&chief.id).unwrap().join("CLAUDE.md")).unwrap()
    }

    #[test]
    fn an_older_chief_gets_the_new_instructions_and_keeps_its_memory() {
        let _serial = store::tests_lock();
        let dir = tempfile::tempdir().unwrap();
        let memory = "- Julian runs a design studio.\n- Prefers mornings.";
        for old in prompts::PAST_CHIEF_INSTRUCTIONS {
            let chief = chief_with(dir.path(), old, memory);
            ensure_main().unwrap();
            let after = claude_md(&chief);
            assert_eq!(
                store::read_instructions(&chief.id).unwrap(),
                prompts::CHIEF_INSTRUCTIONS
            );
            assert!(after.contains(memory), "memory kept: {after}");
            assert!(after.contains(prompts::CHIEF_ROLE));
            // Once is enough: nothing changes on the next look.
            ensure_main().unwrap();
            assert_eq!(claude_md(&chief), after);
        }
        store::set_root_for_tests(None);
    }

    #[test]
    fn what_the_user_added_around_the_old_default_stays() {
        let _serial = store::tests_lock();
        let dir = tempfile::tempdir().unwrap();
        let old = prompts::PAST_CHIEF_INSTRUCTIONS.last().unwrap();
        let theirs = format!("{old}\n\n### From the other app\n\nAlways answer in French.");
        let chief = chief_with(dir.path(), &theirs, "- Has two cats.");
        assert!(upgrade_chief(&chief).unwrap());
        let now = store::read_instructions(&chief.id).unwrap();
        store::set_root_for_tests(None);
        assert_eq!(
            now,
            format!(
                "{}\n\n### From the other app\n\nAlways answer in French.",
                prompts::CHIEF_INSTRUCTIONS
            )
        );
    }

    #[test]
    fn instructions_the_user_rewrote_are_left_alone() {
        let _serial = store::tests_lock();
        let dir = tempfile::tempdir().unwrap();
        // The old default with one word changed is the user's now.
        let old = prompts::PAST_CHIEF_INSTRUCTIONS
            .iter()
            .rev()
            .find(|p| p.contains("daily brief"))
            .unwrap();
        let edited = old.replace("daily brief", "weekly brief");
        assert_ne!(&edited, old);
        for theirs in [
            edited.as_str(),
            "Be brief. Never create agents without asking.",
        ] {
            let chief = chief_with(dir.path(), theirs, "- Likes tea.");
            let before = claude_md(&chief);
            assert!(!upgrade_chief(&chief).unwrap());
            ensure_main().unwrap();
            assert_eq!(claude_md(&chief), before, "untouched");
        }
        store::set_root_for_tests(None);
    }

    #[test]
    fn a_current_chief_is_not_rewritten() {
        let _serial = store::tests_lock();
        let dir = tempfile::tempdir().unwrap();
        store::set_root_for_tests(Some(dir.path().to_path_buf()));
        let chief = ensure_main().unwrap();
        let before = claude_md(&chief);
        let upgraded = upgrade_chief(&chief).unwrap();
        store::set_root_for_tests(None);
        assert!(!upgraded);
        assert!(before.contains(prompts::CHIEF_INSTRUCTIONS));
    }

    #[test]
    fn every_past_default_is_told_apart_from_the_current_one() {
        assert!(!prompts::PAST_CHIEF_INSTRUCTIONS.contains(&prompts::CHIEF_INSTRUCTIONS));
        assert!(is_chief_default(prompts::CHIEF_INSTRUCTIONS));
        for old in prompts::PAST_CHIEF_INSTRUCTIONS {
            assert!(is_chief_default(old));
            assert_eq!(
                upgraded_chief_instructions(old).as_deref(),
                Some(prompts::CHIEF_INSTRUCTIONS)
            );
        }
        assert!(!is_chief_default("Be brief."));
    }
}

#[cfg(test)]
mod audit_tests;
#[cfg(test)]
mod avatar_tests;
#[cfg(test)]
mod brand_copy_tests;
#[cfg(test)]
mod keys_tests;
#[cfg(test)]
mod long_chat_tests;
#[cfg(test)]
mod team_record_tests;

#[cfg(test)]
mod unleashed_cards_tests;

#[cfg(test)]
mod create_race_tests {
    use super::*;

    #[test]
    fn create_race_returns_the_other_callers_chief() {
        assert_eq!(create_race_outcome(Some(7), &"disk full").unwrap(), 7);
    }

    #[test]
    fn create_race_without_a_chief_says_why() {
        let err = create_race_outcome::<i32>(None, &"disk full").unwrap_err();
        assert!(err.to_string().contains("disk full"), "{err}");
    }
}

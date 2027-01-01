//! `migrate-dry`: the one-time agents update (`agents_update`) run against a
//! copy of a real agents folder already placed in this run's HOME (its
//! `Library/Application Support/<app>/agents`), never the real one.
//!
//! ```text
//! AGENTS_E2E_HOME=<prepared dir> scripts/agents-e2e.sh migrate-dry
//! AGENTS_E2E_SAY_HI=<ordinary agent id> … also one "say hi" turn on that
//! agent and one on the Chief (at Careful)
//! ```
//!
//! Checks, before and after: everything loads; instructions and memory,
//! routines (follow-ups aside), logins metadata, secrets' names, conversations
//! and chats are byte-for-byte the same; held messages still held; the old
//! to-dos card shows wherever a list had open lines; no turn starts on its own.

use super::*;
use app_lib::agents::{agents_update, independence, old_todos};
use sha2::{Digest, Sha256};
use std::collections::BTreeMap;

fn hash(bytes: &[u8]) -> String {
    let mut h = Sha256::new();
    h.update(bytes);
    format!("{:x}", h.finalize())[..12].to_string()
}

fn file_hash(p: &std::path::Path) -> String {
    std::fs::read(p)
        .map(|b| hash(&b))
        .unwrap_or_else(|_| "-".into())
}

/// What must not change, per agent.
fn snapshot(a: &store::Agent) -> BTreeMap<String, String> {
    let home = store::agent_home(&a.id).unwrap();
    let routines: Vec<_> = a.check_ins.iter().filter(|c| !c.follow_up).collect();
    let mut m = BTreeMap::new();
    m.insert("name".into(), a.name.clone());
    m.insert(
        "instructions+memory".into(),
        file_hash(&home.join("CLAUDE.md")),
    );
    m.insert(
        "routines".into(),
        hash(serde_json::to_string(&routines).unwrap().as_bytes()),
    );
    m.insert(
        "permissions".into(),
        hash(serde_json::to_string(&a.permissions).unwrap().as_bytes()),
    );
    m.insert(
        "secrets".into(),
        hash(serde_json::to_string(&a.secrets).unwrap().as_bytes()),
    );
    m.insert(
        "reach".into(),
        hash(serde_json::to_string(&a.reach).unwrap().as_bytes()),
    );
    m.insert(
        "conversations".into(),
        hash(serde_json::to_string(&a.conversations).unwrap().as_bytes()),
    );
    m.insert("held".into(), runner::held_count(&a.id).to_string());
    m.insert("tasks.jsonl".into(), file_hash(&home.join("tasks.jsonl")));
    m.insert("handoffs".into(), file_hash(&home.join("handoffs.jsonl")));
    m.insert("paused".into(), a.paused.to_string());
    m.insert("engine".into(), format!("{:?}", a.engine));
    m.insert("turns".into(), a.usage.all_time.turns.to_string());
    if !a.is_main {
        // The Chief's chat may gain the one paused line.
        m.insert("messages".into(), file_hash(&home.join("messages.jsonl")));
    }
    m
}

fn root_files(root: &std::path::Path) -> BTreeMap<String, String> {
    std::fs::read_dir(root)
        .map(|d| {
            d.flatten()
                .filter(|e| e.file_type().is_ok_and(|t| t.is_file()))
                .map(|e| e.file_name().to_string_lossy().to_string())
                // The registry changes (follow-ups); the marker is new.
                .filter(|n| {
                    n != "agents.json" && n != "agents.json.bak" && n != agents_update::MARKER
                })
                .map(|n| (n.clone(), file_hash(&root.join(&n))))
                .collect()
        })
        .unwrap_or_default()
}

pub async fn run(h: &H) -> Check {
    let root = store::agents_root().map_err(|e| e.to_string())?;
    ensure(
        root.starts_with(&h.home),
        format!(
            "refusing: the agents folder {} isn't in this run's HOME",
            root.display()
        ),
    )?;
    ensure(
        root.join("agents.json").exists(),
        "no copied agents.json in this run's HOME",
    )?;
    ensure(
        !root.join(agents_update::MARKER).exists(),
        "the copy already has the marker",
    )?;
    let before_agents = store::list().map_err(|e| format!("load before: {e}"))?;
    let before: BTreeMap<String, _> = before_agents
        .iter()
        .map(|a| (a.id.clone(), snapshot(a)))
        .collect();
    let mut before_root = root_files(&root);
    // A retry consumes the pending marker. Check that it used that exact
    // backup and still flag a pending marker left over after success.
    let pending = format!("{}.pending", agents_update::MARKER);
    let original = before_root
        .remove(&pending)
        .map(|_| std::fs::read_to_string(root.join(&pending)))
        .transpose()
        .map_err(|e| e.to_string())?;
    let follow_ups: usize = before_agents
        .iter()
        .map(|a| a.check_ins.iter().filter(|c| c.follow_up).count())
        .sum();
    let with_todos: Vec<String> = before_agents
        .iter()
        .filter(|a| !app_lib::agents::tasks::open_of(&a.id).is_empty())
        .map(|a| a.id.clone())
        .collect();
    let t = Instant::now();
    let done = agents_update::run_at_launch(&h.app).ok_or("the update didn't run")?;
    println!(
        "        update: {:.1}s; copy at {}; {} follow-ups removed (expected {follow_ups}); Chief's instructions upgraded: {}; paused holding work: {:?}",
        t.elapsed().as_secs_f32(),
        done.backup.as_deref().map(|p| p.display().to_string()).unwrap_or_default(),
        done.follow_ups_removed,
        done.chief_upgraded,
        done.paused_holding
    );
    let backup = done.backup.clone().ok_or("no copy")?;
    if let Some(path) = original {
        ensure(
            backup == std::path::Path::new(&path),
            "retry replaced the original backup",
        )?;
    }
    ensure(
        root.join(agents_update::MARKER).is_file(),
        "no completion marker",
    )?;
    ensure(
        backup.join("MANIFEST.txt").exists(),
        "no manifest in the copy",
    )?;
    ensure(
        done.follow_ups_removed == follow_ups,
        "follow-up count differs",
    )?;
    // Nothing starts a turn on its own.
    tokio::time::sleep(Duration::from_secs(5)).await;
    let after_agents = store::list().map_err(|e| format!("load after: {e}"))?;
    ensure(
        after_agents.len() == before_agents.len(),
        "agent count changed",
    )?;
    let mut diffs = Vec::new();
    for a in &after_agents {
        ensure(!runner::in_turn(&a.id), format!("{} is in a turn", a.name))?;
        let now = snapshot(a);
        let was = before.get(&a.id).ok_or("a new agent appeared")?;
        for (k, v) in &now {
            if was.get(k) != Some(v) {
                diffs.push(format!("{} {k}: {:?} -> {v}", a.name, was.get(k)));
            }
        }
        if a.check_ins.iter().any(|c| c.follow_up) {
            diffs.push(format!("{} still has a follow-up", a.name));
        }
    }
    let after_root = root_files(&root);
    for (k, v) in &after_root {
        if before_root.get(k) != Some(v) {
            diffs.push(format!("top-level {k} changed or appeared"));
        }
    }
    for k in before_root.keys() {
        if !after_root.contains_key(k) {
            diffs.push(format!("top-level {k} went"));
        }
    }
    let cards: Vec<String> = with_todos
        .iter()
        .filter(|id| old_todos::card(id).is_some())
        .cloned()
        .collect();
    println!(
        "        {} agents loaded; {} with old to-dos, card shown for {}; held messages: {}",
        after_agents.len(),
        with_todos.len(),
        cards.len(),
        after_agents
            .iter()
            .map(|a| runner::held_count(&a.id))
            .sum::<usize>()
    );
    ensure(
        cards.len() == with_todos.len(),
        "an old to-dos card is missing",
    )?;
    ensure(diffs.is_empty(), diffs.join("; "))?;
    // Never twice.
    ensure(agents_update::run_at_launch(&h.app).is_none(), "ran twice")?;
    if let Ok(id) = std::env::var("AGENTS_E2E_SAY_HI") {
        independence::set_level(independence::Level::Often, 0).map_err(|e| e.to_string())?;
        let chief = after_agents
            .iter()
            .find(|a| a.is_main)
            .ok_or("no Chief")?
            .id
            .clone();
        for who in [id, chief] {
            let name = store::get(&who).map_err(|e| e.to_string())?.name;
            let n = store::messages(&who, 100_000).map(|m| m.len()).unwrap_or(0);
            h.send(&who, "say hi").await?;
            h.turn(&who).await?;
            let reply = store::messages(&who, 100_000)
                .unwrap_or_default()
                .into_iter()
                .skip(n)
                .filter(|m| m.kind == MessageKind::Agent)
                .map(|m| m.text)
                .collect::<Vec<_>>()
                .join(" / ");
            println!(
                "        say hi to {name}: {:?}",
                reply.chars().take(160).collect::<String>()
            );
            ensure(!reply.trim().is_empty(), format!("{name} didn't answer"))?;
        }
    }
    Ok(())
}

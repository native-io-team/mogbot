//! The disk-writes replay (ignored by default). A busy hour of the app's own
//! writes, through the real writers and in the same proportions as Julian's
//! Mac on 1 Dec: a line every few seconds (each one also updates the registry,
//! as `record` does), a turn every few seconds (the engine's transcript grows
//! and is copied to the agent's own, and the usage records are updated).
//!
//! Run under a byte counter, so the bytes are the process's own:
//!   cargo test --lib disk_writes_replay -- --ignored --nocapture
//! Env: REPLAY_SECS (default 300), REPLAY_AGENTS (20), REPLAY_MARKS (a file
//! that gets "start <epoch>" and "end <epoch>").

use super::engine::Engine;
use super::usage::UsageTotals;
use super::{store, transcript, usage_plan};
use serde_json::json;
use std::io::Write;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

const SID_BASE: &str = "85100e7a-050c-4811-a26e-55203a85d28";

fn epoch() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap()
        .as_secs()
}

fn env_num(name: &str, default: u64) -> u64 {
    std::env::var(name)
        .ok()
        .and_then(|v| v.parse().ok())
        .unwrap_or(default)
}

/// One transcript line, about the size of a Claude Code entry.
fn entry(i: u64) -> String {
    format!(
        "{{\"type\":\"assistant\",\"uuid\":\"u{i:012}\",\"message\":{{\"content\":\"{}\"}}}}\n",
        "x".repeat(380)
    )
}

#[test]
#[ignore]
fn disk_writes_replay() {
    let _serial = store::tests_lock();
    let dir = tempfile::tempdir().unwrap();
    store::set_root_for_tests(Some(dir.path().to_path_buf()));
    let secs = env_num("REPLAY_SECS", 300);
    let n = env_num("REPLAY_AGENTS", 20) as usize;
    let mac = dir.path().join("mac");
    let cwd = dir.path().join("cwd");
    std::fs::create_dir_all(&cwd).unwrap();
    let folder = transcript::claude_folder(&cwd).unwrap();

    // Agents, each with its engine transcript. The first is the long one
    // (Julian's Chief of Staff's transcript was 68 MB); the rest are short.
    let mut agents = Vec::new();
    for i in 0..n {
        let a = store::create(store::NewAgent {
            name: format!("Agent {i}"),
            role: format!("Agent {i}'s work"),
            instructions: format!("Agent {i} does things."),
            shape: None,
            color: None,
            is_main: i == 0,
        })
        .unwrap();
        let sid = format!("{SID_BASE}{i:01}");
        let live = mac
            .join("projects")
            .join(&folder)
            .join(format!("{sid}.jsonl"));
        std::fs::create_dir_all(live.parent().unwrap()).unwrap();
        let (start_lines, chunk) = if i == 0 {
            (150_000, 1_300_000u64)
        } else {
            (300, 20_000u64)
        };
        let mut body = String::new();
        for k in 0..start_lines {
            body.push_str(&entry(k));
        }
        std::fs::write(&live, body).unwrap();
        let home = store::agent_home(&a.id).unwrap();
        // The first copy happens before the window: the steady state is measured.
        transcript::back_up_in(Engine::Claude, std::slice::from_ref(&mac), &home, &sid).unwrap();
        agents.push((a, sid, live, home, chunk));
    }

    let marks = std::env::var("REPLAY_MARKS").ok();
    let start = epoch();
    if let Some(m) = &marks {
        std::fs::write(m, format!("start {start}\n")).unwrap();
    }
    let mut turn = 0u64;
    let mut line_no = 0u64;
    let began = Instant::now();
    for second in 0..secs {
        // 20 lines a minute: one every three seconds, to a rotating agent.
        if second % 3 == 0 {
            let (a, ..) = &agents[(line_no as usize) % n];
            line_no += 1;
            let ts = (epoch() * 1000) as i64;
            let value = json!({"kind": "agent", "text": "A line the agent said in its chat."});
            let mut v = value;
            v["id"] = json!(store::new_id());
            v["agentId"] = json!(a.id);
            v["ts"] = json!(ts);
            let msg: store::AgentMessage = serde_json::from_value(v).unwrap();
            store::append_message(&msg).unwrap();
            store::update(&a.id, |x| {
                x.last_activity_at = ts;
                x.preview = Some("A line the agent said.".into());
                x.unread = x.unread.saturating_add(1);
            })
            .unwrap();
        }
        // 3 turns a minute: each grows its transcript, copies it to the
        // agent's own and records its tokens.
        if second % 20 == 0 {
            let idx = (turn as usize) % n;
            turn += 1;
            let (a, sid, live, home, chunk) = &agents[idx];
            let grown = {
                let mut f = std::fs::OpenOptions::new().append(true).open(live).unwrap();
                let mut bytes = Vec::with_capacity(*chunk as usize);
                let mut k = 0u64;
                while (bytes.len() as u64) < *chunk {
                    bytes.extend_from_slice(entry(turn * 1_000_000 + k).as_bytes());
                    k += 1;
                }
                f.write_all(&bytes).unwrap();
                bytes.len()
            };
            let _ = grown;
            transcript::back_up_in(Engine::Claude, std::slice::from_ref(&mac), home, sid).unwrap();
            usage_plan::add_turn(
                Engine::Claude,
                "replay-account",
                &a.name,
                &UsageTotals {
                    turns: 1,
                    input_tokens: 2_000,
                    output_tokens: 500,
                    ..Default::default()
                },
                (epoch() * 1000) as i64,
            );
        }
        let next = Duration::from_secs(second + 1);
        if let Some(wait) = next.checked_sub(began.elapsed()) {
            std::thread::sleep(wait);
        }
    }
    let end = epoch();
    if let Some(m) = &marks {
        let mut f = std::fs::OpenOptions::new().append(true).open(m).unwrap();
        writeln!(f, "end {end}").unwrap();
    }
    eprintln!("replay: {secs}s, {line_no} lines, {turn} turns, {n} agents");
    store::set_root_for_tests(None);
}

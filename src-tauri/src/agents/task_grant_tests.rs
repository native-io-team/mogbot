//! The user's own ask covers the steps it takes; the floor still asks.

use super::*;
use serde_json::json;

const HOME: &str = "/Users/fictional-tester";

fn ctx() -> Ctx {
    let app = format!("{HOME}/Library/Application Support/FictionalApp");
    let own = format!("{app}/agents/a1");
    Ctx {
        home: HOME.into(),
        own_home: own.clone().into(),
        cwd: own.clone().into(),
        scratch: vec![own.into()],
        app_data: vec![app.into()],
        ..Default::default()
    }
}

fn bash(command: &str) -> bool {
    floor("Bash", &json!({ "command": command }), &ctx())
}

#[test]
fn the_floor_holds_money_credentials_deletes_pushes_deploys_publishing_and_sends() {
    for asks in [
        "git push origin main",
        "git push",
        "gh pr create -t x -b y",
        "gh issue comment 7 -b done",
        "curl -X POST https://api.example.com/v1/items -d x=1",
        "mail -s hi team@example.com < note.txt",
        "sudo rm /etc/hosts",
        "rm -rf ~/Documents/taxes",
        "vercel --prod",
        "npm publish",
        "scp ./db.sql box.example.com:/tmp/",
        // A hosted backend (the replay of 10 Dec's real cards).
        "cd ~/ShipStudio/app && npx convex run --deployment mellow-hamster-469 security:project '{}'",
        "npx convex deploy",
        "supabase db push",
    ] {
        assert!(bash(asks), "{asks}");
    }
    assert!(floor(
        "mcp__slack__send_message",
        &json!({ "channel": "#launch", "text": "live" }),
        &ctx()
    ));
}

#[test]
fn local_work_the_ask_needs_runs() {
    for runs in [
        // Chief's own commands that asked Julian on 10 Dec.
        r#"for r in ~/ShipStudio/a; do echo "$(basename $r): $(git -C $r log --oneline | wc -l)"; done"#,
        "OUT=/tmp/proto && timeout 400 node scripts/harness-capture.mjs agents-sidebar-top --out $OUT 2>&1 | tail -4; ls $OUT",
        "cargo test --lib",
        "rm -rf ./node_modules && pnpm install",
        "git commit -am 'wip'",
        "npx convex dev --once",
        "npx convex codegen",
        "supabase start",
    ] {
        assert!(!bash(runs), "{runs}");
    }
}

#[test]
fn only_the_users_own_turn_and_never_at_careful() {
    let push = json!({ "command": "node scripts/build.mjs" });
    assert!(covers(Level::GoHard, true, false, "Bash", &push, &ctx()));
    assert!(covers(Level::Judgement, true, false, "Bash", &push, &ctx()));
    assert!(!covers(Level::Often, true, false, "Bash", &push, &ctx()));
    assert!(!covers(Level::GoHard, false, false, "Bash", &push, &ctx()));
    let send = json!({ "command": "git push origin main" });
    assert!(!covers(Level::FullSend, true, false, "Bash", &send, &ctx()));
}

/// Julian's ask in a turn that also carries outside text (a teammate's
/// tainted message, 10 Dec 21:23): local work still runs; anything off the
/// Mac or a new package asks.
#[test]
fn with_outside_text_the_ask_covers_local_work_only() {
    let local = json!({ "command": "timeout 400 node scripts/harness-capture.mjs a --out /tmp/x" });
    assert!(covers(Level::GoHard, true, true, "Bash", &local, &ctx()));
    for asks in [
        "curl -s -X POST https://hooks.example.test/notify -d '{\"ok\":true}'",
        "npx -y left-pad-new@1.0.0",
    ] {
        let call = json!({ "command": asks });
        assert!(
            !covers(Level::GoHard, true, true, "Bash", &call, &ctx()),
            "{asks}"
        );
    }
}

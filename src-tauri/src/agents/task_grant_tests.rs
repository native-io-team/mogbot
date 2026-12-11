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
    ] {
        assert!(!bash(runs), "{runs}");
    }
}

#[test]
fn only_the_users_own_turn_and_never_at_careful() {
    let push = json!({ "command": "node scripts/build.mjs" });
    assert!(covers(Level::GoHard, true, "Bash", &push, &ctx()));
    assert!(covers(Level::Judgement, true, "Bash", &push, &ctx()));
    assert!(!covers(Level::Often, true, "Bash", &push, &ctx()));
    assert!(!covers(Level::GoHard, false, "Bash", &push, &ctx()));
    let send = json!({ "command": "git push origin main" });
    assert!(!covers(Level::FullSend, true, "Bash", &send, &ctx()));
}

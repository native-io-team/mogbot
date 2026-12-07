//! Reading accounts without a turn. No test calls a real endpoint: Codex is
//! a script that answers like its app-server. Claude Code is never read
//! here, and the scan below fails if any code reads its sign-in again.

use super::*;
use crate::agents::store;
use std::path::PathBuf;

const NOW: i64 = 1_793_998_000_000;

fn this_mac(engine: Engine) -> Account {
    Account {
        id: wallet::THIS_MAC.into(),
        engine,
        name: "This Mac".into(),
        added_at: 0,
        limit: None,
    }
}

/* ------------------------------------------------- never Claude's sign-in */

/// What reading Claude Code's sign-in, or calling Anthropic with it, looks
/// like in source: its Keychain item, its credentials file, the usage
/// endpoint, the Messages endpoint and the rate-limit headers of a probe.
const CLAUDE_SIGN_IN_NEEDLES: &[&str] = &[
    "Claude Code-credentials",
    ".credentials.json",
    "api/oauth/usage",
    "api.anthropic.com/v1/messages",
    "anthropic-ratelimit-unified",
    "oauth-2025-04-20",
];

/// Lines allowed to name one: a test that a login file is never *copied*.
const ALLOWED: &[(&str, &str)] = &[
    (
        "wallet.rs",
        r#"for f in ["settings.json", ".claude.json", ".credentials.json"] {"#,
    ),
    (
        "wallet.rs",
        r#"assert!(!work.join(".credentials.json").exists());"#,
    ),
];

fn rust_files(dir: &Path, out: &mut Vec<PathBuf>) {
    for entry in std::fs::read_dir(dir).unwrap().flatten() {
        let path = entry.path();
        if path.is_dir() {
            rust_files(&path, out);
        } else if path.extension().is_some_and(|e| e == "rs") {
            out.push(path);
        }
    }
}

/// Every line of code (comments aside) under `root` that names Claude Code's
/// sign-in, as "file:line: text".
fn sign_in_reads(root: &Path) -> Vec<String> {
    code_lines(root, |name, code| {
        CLAUDE_SIGN_IN_NEEDLES.iter().any(|n| code.contains(n))
            && !ALLOWED.iter().any(|(f, l)| *f == name && code == *l)
    })
}

/// Every line of code that hands a process a Claude Code token through its
/// environment (`CLAUDE_CODE_OAUTH_TOKEN` set, pushed or inserted; unsetting
/// it, as a turn does, is fine).
fn token_hand_overs(root: &Path) -> Vec<String> {
    code_lines(root, |_, code| {
        code.contains("\"CLAUDE_CODE_OAUTH_TOKEN\"")
            && ["insert(", "push((", ".env(", "set_var("]
                .iter()
                .any(|how| code.contains(how))
    })
}

/// Every line of code (comments aside) under `root` that `hit` matches, as
/// "file:line: text". This file is left out: it holds the needles.
fn code_lines(root: &Path, hit: impl Fn(&str, &str) -> bool) -> Vec<String> {
    let mut files = Vec::new();
    rust_files(root, &mut files);
    let mut found = Vec::new();
    for file in files {
        let name = file.file_name().unwrap().to_string_lossy().into_owned();
        if name == "usage_read_tests.rs" {
            continue; // the needles themselves
        }
        let text = std::fs::read_to_string(&file).unwrap();
        for (i, line) in text.lines().enumerate() {
            let code = line.trim();
            if code.starts_with("//") {
                continue;
            }
            let code = code.split(" // ").next().unwrap_or(code);
            if hit(&name, code) {
                found.push(format!("{}:{}: {code}", file.display(), i + 1));
            }
        }
    }
    found
}

/// Anthropic's Claude Code terms: developers "may not collect, store, or
/// intermediate Claude.ai credentials or session tokens". No code path here
/// reads Claude Code's Keychain item or credentials file, or calls Anthropic
/// with what's in them; a Claude account's limits come only from its turns.
#[test]
fn the_app_never_reads_claude_codes_sign_in() {
    let root = Path::new(env!("CARGO_MANIFEST_DIR")).join("src");
    let found = sign_in_reads(&root);
    assert!(
        found.is_empty(),
        "reads Claude Code's sign-in:\n{}",
        found.join("\n")
    );
}

#[test]
fn the_scan_finds_a_read_when_there_is_one() {
    let dir = tempfile::tempdir().unwrap();
    std::fs::write(
        dir.path().join("reader.rs"),
        "// Claude Code-credentials, in a comment, is fine\nconst S: &str = \"Claude Code-credentials\";\nlet f = dir.join(\".credentials.json\");\n",
    )
    .unwrap();
    let found = sign_in_reads(dir.path());
    assert_eq!(found.len(), 2, "{found:?}");
}

/// The same terms for the token an older build kept from `claude setup-token`:
/// it is never handed to a turn or a terminal. Such an account signs in again
/// with `claude auth login` in its own folder (`accounts::has_kept_claude_token`).
#[test]
fn no_turn_or_terminal_is_handed_a_claude_token() {
    let root = Path::new(env!("CARGO_MANIFEST_DIR")).join("src");
    let found = token_hand_overs(&root);
    assert!(
        found.is_empty(),
        "hands over a Claude token:\n{}",
        found.join("\n")
    );
}

#[test]
fn the_token_scan_finds_a_hand_over_when_there_is_one() {
    let dir = tempfile::tempdir().unwrap();
    std::fs::write(
        dir.path().join("env.rs"),
        "cmd.env_remove(\"CLAUDE_CODE_OAUTH_TOKEN\");\nenv.push((\"CLAUDE_CODE_OAUTH_TOKEN\".to_string(), token));\nvars.insert(\"CLAUDE_CODE_OAUTH_TOKEN\".to_string(), t);\n",
    )
    .unwrap();
    let found = token_hand_overs(dir.path());
    assert_eq!(found.len(), 2, "{found:?}");
}

#[test]
fn only_codex_is_read_between_turns() {
    assert!(read_between_turns(Engine::Codex));
    assert!(!read_between_turns(Engine::Claude));
    assert!(!read_between_turns(Engine::OpenCode));
}

#[test]
fn an_older_builds_claude_check_says_nothing_now() {
    let _serial = store::tests_lock();
    let dir = tempfile::tempdir().unwrap();
    store::set_root_for_tests(Some(dir.path().to_path_buf()));
    let check = |why: &str| Check {
        at: NOW,
        outcome: CheckOutcome::CantRead,
        why: Some(why.into()),
        via: None,
    };
    usage_plan::set_check(
        Engine::Claude,
        "w1",
        check("Its sign-in needs refreshing by Claude Code"),
    );
    usage_plan::set_check(Engine::Codex, "c1", check("Not signed in"));
    let checks = usage_plan::checks();
    assert!(!checks.contains_key("claude:w1"));
    assert_eq!(checks["codex:c1"].why.as_deref(), Some("Not signed in"));
    store::set_root_for_tests(None);
}

/* ------------------------------------------------------------- Codex */

#[test]
fn codex_is_asked_only_for_its_limits() {
    let lines = codex_requests();
    let methods: Vec<&str> = lines.iter().filter_map(|l| l["method"].as_str()).collect();
    assert_eq!(
        methods,
        ["initialize", "initialized", "account/rateLimits/read"]
    );
    // Never a thread or a turn.
    assert!(!methods
        .iter()
        .any(|m| m.starts_with("thread/") || m.starts_with("turn/")));
}

#[test]
fn reads_codexs_answers() {
    // Real lines from 0.166, signed out.
    assert_eq!(
        codex_answer(
            r#"{"error":{"code":-32600,"message":"codex account authentication required to read rate limits"},"id":2}"#,
            NOW
        ),
        Some(Answer::CantRead("Not signed in".into()))
    );
    assert_eq!(
        codex_answer(
            r#"{"id":1,"result":{"userAgent":"x","codexHome":"/Users/x/.codex"}}"#,
            NOW
        ),
        None
    );
    assert_eq!(
        codex_answer(
            r#"{"method":"remoteControl/status/changed","params":{}}"#,
            NOW
        ),
        None
    );
    // The schema's shape, with figures.
    let read = r#"{"id":2,"result":{"rateLimits":{"limitId":"codex","planType":"plus","primary":{"usedPercent":40,"windowDurationMins":300,"resetsAt":1794063600},"secondary":{"usedPercent":12,"windowDurationMins":10080,"resetsAt":1794500000}}}}"#;
    let Some(Answer::Read(q)) = codex_answer(read, NOW) else {
        panic!()
    };
    assert_eq!(q.plan.as_deref(), Some("plus"));
    assert_eq!(q.windows.len(), 2);
    assert_eq!(q.windows[0].used_percent, Some(40.0));
    // An API-key login: no windows.
    assert_eq!(
        codex_answer(
            r#"{"id":2,"result":{"rateLimits":{"limitId":"codex"}}}"#,
            NOW
        ),
        Some(Answer::NoPlan)
    );
    assert!(matches!(
        codex_answer(r#"{"id":2,"error":{"message":"unknown method"}}"#, NOW),
        Some(Answer::Failed(_))
    ));
}

#[cfg(unix)]
fn fake_codex(dir: &Path, script: &str) -> PathBuf {
    use std::os::unix::fs::PermissionsExt;
    let path = dir.join("codex");
    std::fs::write(&path, format!("#!/bin/sh\n{script}\n")).unwrap();
    std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o755)).unwrap();
    path
}

#[cfg(unix)]
#[tokio::test]
async fn codex_app_server_is_spoken_to_and_left() {
    let dir = tempfile::tempdir().unwrap();
    // Answers once it has read all three lines, then lingers like the real one.
    let bin = fake_codex(
        dir.path(),
        r#"[ "$1" = "app-server" ] || exit 3
read a; read b; read c
case "$c" in *account/rateLimits/read*) ;; *) exit 4 ;; esac
echo '{"id":1,"result":{}}'
echo '{"id":2,"result":{"rateLimits":{"limitId":"codex","primary":{"usedPercent":91,"windowDurationMins":300,"resetsAt":1794063600}}}}'
sleep 30"#,
    );
    let started = std::time::Instant::now();
    let answer = read_codex(&bin, &this_mac(Engine::Codex), NOW).await;
    let Answer::Read(q) = answer else {
        panic!("{answer:?}")
    };
    assert_eq!(q.windows[0].used_percent, Some(91.0));
    assert!(
        started.elapsed() < Duration::from_secs(10),
        "not left waiting"
    );
}

#[cfg(unix)]
#[tokio::test]
async fn a_codex_that_closes_without_answering_fails() {
    let dir = tempfile::tempdir().unwrap();
    let bin = fake_codex(dir.path(), "exit 0");
    assert!(matches!(
        read_codex(&bin, &this_mac(Engine::Codex), NOW).await,
        Answer::Failed(_)
    ));
}

/* ---------------------------------------------------------- recording */

/// A Codex answer with two windows, as the schema shapes it.
const CODEX_READ: &str = r#"{"id":2,"result":{"rateLimits":{"limitId":"codex","planType":"plus","primary":{"usedPercent":40,"windowDurationMins":300,"resetsAt":1794063600},"secondary":{"usedPercent":12,"windowDurationMins":10080,"resetsAt":1794500000}}}}"#;

#[test]
fn a_reading_is_the_accounts_own_and_a_refusal_keeps_what_was_read() {
    let _serial = store::tests_lock();
    let dir = tempfile::tempdir().unwrap();
    store::set_root_for_tests(Some(dir.path().to_path_buf()));
    let mac = this_mac(Engine::Codex);
    let Some(Answer::Read(q)) = codex_answer(CODEX_READ, NOW) else {
        panic!()
    };
    assert!(record(&mac, Answer::Read(q), 1, NOW));
    let (readings, samples) = usage_plan::readings();
    assert_eq!(readings["codex:default"].windows.len(), 2);
    assert_eq!(
        samples["codex:default"].len(),
        2,
        "a sample per window, for its pace"
    );
    // The lone account's reading is the engine's picture too.
    assert_eq!(super::super::quota::load()[0].windows.len(), 2);
    assert_eq!(
        usage_plan::checks()["codex:default"].outcome,
        CheckOutcome::Read
    );

    // Later it can't be read: said so, and the reading stays.
    assert!(record(
        &mac,
        Answer::CantRead("Not signed in".into()),
        1,
        NOW + 1
    ));
    assert!(
        !record(&mac, Answer::CantRead("Not signed in".into()), 1, NOW + 2),
        "no news"
    );
    let (readings, _) = usage_plan::readings();
    assert_eq!(readings["codex:default"].windows.len(), 2);
    let check = &usage_plan::checks()["codex:default"];
    assert_eq!(check.outcome, CheckOutcome::CantRead);
    assert_eq!(check.why.as_deref(), Some("Not signed in"));
    store::set_root_for_tests(None);
}

#[test]
fn another_accounts_reading_never_becomes_the_engines() {
    let _serial = store::tests_lock();
    let dir = tempfile::tempdir().unwrap();
    store::set_root_for_tests(Some(dir.path().to_path_buf()));
    let work = Account {
        id: "w1".into(),
        ..this_mac(Engine::Codex)
    };
    let Some(Answer::Read(q)) = codex_answer(CODEX_READ, NOW) else {
        panic!()
    };
    // Two accounts, and none recorded as the engine's: Work's stays its own.
    record(&work, Answer::Read(q), 2, NOW);
    assert!(super::super::quota::load().is_empty());
    assert_eq!(
        usage_plan::readings().0["codex:w1"].windows[0].used_percent,
        Some(40.0)
    );
    store::set_root_for_tests(None);
}

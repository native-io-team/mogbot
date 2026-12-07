//! No stopping programs by name: `pkill`, `killall`, and a `kill` fed by
//! `pgrep` or by `ps … | grep` stop every process whose name or command line
//! matches, and every agent's engine carries its whole briefing on its
//! command line, so one agent's `pkill -f vite` stopped other agents' turns
//! (20 Nov 2026), and a written rule against it was broken twice in twelve
//! hours (6–7 Dec 2026).
//!
//! The app's check, never the agent's word: every engine's shell call passes
//! `mcp::decide`, and this runs first there, beside `desk_gate`, before any
//! grant, plan, remembered rule, admin answer or level. It is refused, never
//! asked: there is no card, so nothing at any level and no agent's memory
//! can let it through. Stopping one exact PID, or whatever holds one port
//! (`lsof -ti :3000 | xargs kill`), is untouched.
//!
//! A deny list over the parsed command (`go_hard::commands`: quoted text a
//! command takes as data, such as a commit message or a search pattern, is
//! not a command), so incomplete by design, like `desk_gate`.

use super::go_hard::{base, commands, unwrapped};
use serde_json::Value;

/// What to do instead, in the refusal.
pub const SAFE_WAY: &str = "Stop only what you started, by its exact PID or its port: find it (`lsof -nP -iTCP:<port> -sTCP:LISTEN`, or `ps -o pid,command -p <pid>` for a PID you saved when you started it), check the command line and folder are yours, then `kill -TERM <pid>` (or `lsof -ti tcp:<port> | xargs kill` for a port only you use). If it isn't yours, leave it running and tell whoever owns it.";

/// Why `command` stops programs by name, or `None`. Pure.
pub fn kills_by_name(command: &str) -> Option<&'static str> {
    for words in commands(command) {
        let words: Vec<&str> = words.iter().map(String::as_str).collect();
        if let Some(prog) = program(&words) {
            match prog.as_str() {
                "pkill" => {
                    return Some("`pkill` stops every program whose name or command line matches")
                }
                "killall" => return Some("`killall` stops every program with that name"),
                _ => {}
            }
        }
    }
    if kill_fed_by_search(command) {
        return Some("a `kill` fed by `pgrep` or `ps … | grep` stops every program whose name or command line matches");
    }
    None
}

/// The program a simple command runs, past assignments, wrappers (`env`,
/// `xargs`, `timeout`…) and `sudo` / `doas`, lower-cased: macOS finds
/// `/usr/bin/PKILL` too.
fn program(words: &[&str]) -> Option<String> {
    let mut rest = words;
    loop {
        rest = unwrapped(rest);
        match rest.first().map(|w| base(w).to_ascii_lowercase()) {
            Some(w) if w == "sudo" || w == "doas" => {
                rest = &rest[1..];
                while let Some(&o) = rest.first().filter(|o| o.starts_with('-')) {
                    // `sudo -u NAME cmd`.
                    let takes = matches!(o, "-u" | "-g" | "-C" | "-h" | "-p" | "-U");
                    rest = rest.get(if takes { 2 } else { 1 }..).unwrap_or(&[]);
                }
            }
            other => return other,
        }
    }
}

/// `kill $(pgrep -f x)`, `` kill `pgrep x` ``, `pgrep -f x | xargs kill`,
/// `ps aux | grep x | awk '{print $2}' | xargs kill`, `kill $(ps … | grep …)`.
/// A kill fed by `lsof -t` on a port, a saved PID file or plain numbers is not.
fn kill_fed_by_search(command: &str) -> bool {
    let lower = command.to_ascii_lowercase();
    for statement in lower.split(['\n', ';', '&']) {
        let stages: Vec<&str> = statement.split('|').map(str::trim).collect();
        let first_word = |s: &str| -> String {
            let words: Vec<&str> = s
                .split_whitespace()
                .map(|w| w.trim_matches(|c| c == '(' || c == ')' || c == '"' || c == '\''))
                .collect();
            program(&words).unwrap_or_default()
        };
        // A search over names: `pgrep`, or `ps` narrowed by a later text filter.
        let searches = |upto: usize| -> bool {
            let progs: Vec<String> = stages[..upto].iter().map(|s| first_word(s)).collect();
            progs.iter().any(|p| p == "pgrep")
                || (progs.iter().any(|p| p == "ps")
                    && progs
                        .iter()
                        .any(|p| matches!(p.as_str(), "grep" | "egrep" | "rg" | "awk")))
        };
        // `… | xargs kill`.
        for (i, stage) in stages.iter().enumerate() {
            if i > 0
                && first_word(stage) == "kill"
                && stage.trim_start().starts_with("xargs")
                && searches(i)
            {
                return true;
            }
        }
        // `kill $(…)` or `` kill `…` `` around a search.
        let kills = stages.iter().any(|s| first_word(s) == "kill");
        if kills && (statement.contains("$(") || statement.contains('`')) {
            let inside = statement
                .split('`')
                .skip(1)
                .chain(statement.split("$(").skip(1))
                .collect::<Vec<_>>()
                .join(" ");
            let words: Vec<&str> = inside
                .split(|c: char| !c.is_ascii_alphanumeric() && c != '-')
                .collect();
            if words.contains(&"pgrep")
                || (words.contains(&"ps")
                    && words
                        .iter()
                        .any(|w| matches!(*w, "grep" | "egrep" | "rg" | "awk")))
            {
                return true;
            }
        }
    }
    false
}

/// The refusal for a shell call that stops programs by name, or `None`.
pub fn refusal(tool: &str, input: &Value) -> Option<String> {
    if tool != "Bash" {
        return None;
    }
    let command = input.get("command").and_then(Value::as_str)?;
    let why = kills_by_name(command)?;
    Some(format!(
        "Refused for every agent at every level: {why}, and every agent's engine has its briefing on its command line, so it can stop other agents' work. {SAFE_WAY}"
    ))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn stopping_by_name_is_refused() {
        for c in [
            "pkill -f vite",
            "pkill vite; sleep 1",
            "pkill -9 node",
            "killall node",
            "killall -9 'Google Chrome'",
            "cd ~/p && pkill -f harness && npm run dev",
            "sudo pkill -f x",
            "sudo -u julian killall node",
            "/usr/bin/pkill -f vite",
            "/usr/bin/PKILL -f vite",
            "timeout 5 pkill -f x",
            "nohup pkill -f x &",
            "env FOO=1 pkill x",
            "bash -c 'pkill -f vite'",
            "sh -c \"killall Chrome\"",
            "zsh -lc 'cd x && pkill -f harness'",
            "echo vite | xargs pkill -f",
            "kill $(pgrep -f vite)",
            "kill -9 `pgrep node`",
            "pgrep -f vite | xargs kill",
            "pgrep -f vite | xargs -n1 kill -TERM",
            "ps aux | grep vite | awk '{print $2}' | xargs kill -9",
            "kill $(ps aux | grep '[v]ite' | awk '{print $2}')",
        ] {
            assert!(kills_by_name(c).is_some(), "should be refused: {c}");
        }
    }

    #[test]
    fn exact_pids_ports_and_mentions_are_untouched() {
        for c in [
            "kill -TERM 12345",
            "kill 12345 12346",
            "kill -9 4242",
            "kill -TERM 87674 87691",
            "lsof -ti :3000 | xargs kill",
            "lsof -ti tcp:5173 -sTCP:LISTEN | xargs kill -TERM",
            "kill $(lsof -ti :3000)",
            "kill $(cat /tmp/dev.pid)",
            "pgrep -fl vite",
            "ps -o pid,command -p 123",
            "ps aux | grep vite",
            "grep -rn pkill src",
            "rg 'pkill|killall' src-tauri",
            "git commit -m 'never use pkill -f vite'",
            "git log --grep=killall",
            "echo 'do not run killall'",
        ] {
            assert_eq!(kills_by_name(c), None, "should run: {c}");
        }
    }

    #[test]
    fn the_refusal_names_the_safe_way_and_only_for_shell_calls() {
        let why = refusal("Bash", &json!({ "command": "pkill -f vite" })).unwrap();
        assert!(why.contains("every agent at every level"));
        assert!(why.contains("exact PID or its port"));
        assert!(why.contains("kill -TERM <pid>"));
        assert_eq!(
            refusal("Bash", &json!({ "command": "kill -TERM 123" })),
            None
        );
        assert_eq!(refusal("Read", &json!({ "file_path": "pkill" })), None);
    }

    /// The gate runs first in `decide`, before any grant, plan, rule, admin
    /// answer or level, and takes no agent or level: nothing can answer it.
    #[test]
    fn it_runs_before_any_grant_or_level() {
        let src = include_str!("mcp.rs");
        let inner = src
            .split("async fn decide_inner(")
            .nth(1)
            .expect("decide_inner");
        let gate = inner
            .find("kill_gate::refusal(tool, input)")
            .expect("kill gate in decide_inner");
        let grant = inner.find("take_grant(").expect("take_grant");
        assert!(gate < grant, "the kill gate must come before any grant");
    }
}

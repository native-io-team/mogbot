//! No stopping programs by name: `pkill`, `killall`, a `kill` beside `pgrep`
//! or `ps … | grep`, and Windows' `Stop-Process -Name` / `taskkill /IM` stop
//! every process whose name or command line matches, and every agent's
//! engine carries its whole briefing on its command line, so one agent's
//! `pkill -f vite` stopped other agents' turns (20 Nov 2026), and a written
//! rule against it was broken twice in twelve hours (6–7 Dec 2026).
//!
//! The app's check, never the agent's word: every engine's shell call
//! (Claude Code's `Bash`, `Monitor` and `PowerShell`; Codex's and OpenCode's
//! commands, which arrive as `Bash`) passes `mcp::decide`, and this runs first
//! there, beside `desk_gate`, before any grant, plan, remembered rule, admin
//! answer or level. It is refused, never asked: there is no card, so nothing
//! at any level and no agent's memory can let it through. Stopping one exact
//! PID, or whatever holds one port (`lsof -ti :3000 | xargs kill`), is
//! untouched. Codex's `exec` fallback never asks `decide`; its commands run in
//! Codex's sandbox, which can't list or signal processes outside it (checked
//! with `codex sandbox`, 0.166, 7 Dec 2026).
//!
//! A deny list over the parsed command (`go_hard::commands`: quoted text a
//! command takes as data, such as a commit message or a search pattern, is
//! not a command), so incomplete by design, like `desk_gate`: a script that
//! kills by name from Python, `osascript … quit` or `launchctl` still runs.

use super::go_hard::{base, commands, powershell_text, unwrapped};
use serde_json::Value;

/// What the agent is told (Designer, 7 Dec 2026).
pub const REFUSAL: &str = "Refused at every independence level. `pkill`, `killall`, and name-based `kill` commands can stop other agents’ work. Stop only a process you started, using its exact PID or a port reserved for your work. Verify it first with `ps -o pid,command -p <pid>` or `lsof -nP -iTCP:<port> -sTCP:LISTEN`, then use `kill -TERM <pid>`. If it isn’t yours, leave it running and tell its owner.";

/// Whether `command` (a shell line) stops programs by name. Pure.
pub fn kills_by_name(command: &str) -> bool {
    let mut progs: Vec<String> = Vec::new();
    for words in commands(command) {
        let words: Vec<&str> = words.iter().map(String::as_str).collect();
        let Some((prog, args)) = program(&words) else {
            continue;
        };
        match prog.as_str() {
            "pkill" | "killall" => return true,
            // `taskkill /IM name.exe` or `/FI "IMAGENAME eq …"`; `/PID 123` is exact.
            "taskkill" | "taskkill.exe"
                if args.iter().any(|a| {
                    matches!(
                        a.to_ascii_lowercase().as_str(),
                        "/im" | "/fi" | "-im" | "-fi"
                    )
                }) =>
            {
                return true
            }
            _ => {}
        }
        progs.push(prog);
    }
    // A `kill` anywhere beside a search over names, across the whole line:
    // `kill $(pgrep …)`, `pgrep … | xargs kill`, a loop or a variable between
    // them (`for p in $(pgrep x); do kill $p; done`, `pids=$(pgrep x); kill
    // $pids`). One false refusal comes with it, `ps aux | grep x; kill 123`:
    // a kill next to a name search is the risky shape (CTO, 7 Dec 2026).
    let ran = |p: &str| progs.iter().any(|q| q == p);
    let searches =
        ran("pgrep") || (ran("ps") && ["grep", "egrep", "rg", "awk"].iter().any(|f| ran(f)));
    if ran("kill") && searches {
        return true;
    }
    let lower = command.to_ascii_lowercase();
    (lower.contains("pwsh") || lower.contains("powershell")) && powershell_by_name(&lower)
}

/// The program a simple command runs and its arguments, past assignments,
/// wrappers (`env`, `xargs`, `timeout`…) and `sudo` / `doas`; the program
/// lower-cased (macOS finds `/usr/bin/PKILL` too).
fn program<'a, 'b>(words: &'a [&'b str]) -> Option<(String, &'a [&'b str])> {
    let mut rest = words;
    loop {
        rest = unwrapped(rest);
        let first = base(rest.first()?).to_ascii_lowercase();
        if first == "sudo" || first == "doas" {
            rest = &rest[1..];
            while let Some(&o) = rest.first().filter(|o| o.starts_with('-')) {
                // `sudo -u NAME cmd`.
                let takes = matches!(o, "-u" | "-g" | "-C" | "-h" | "-p" | "-U");
                rest = rest.get(if takes { 2 } else { 1 }..).unwrap_or(&[]);
            }
            continue;
        }
        return Some((first, &rest[1..]));
    }
}

/// PowerShell's ways to stop by name: `Stop-Process -Name` (and its aliases
/// `spps` and `kill`), `Get-Process … | Stop-Process` unless it picked by
/// `-Id`, and `taskkill /IM` / `/FI`. `text` is lower-cased.
fn powershell_by_name(text: &str) -> bool {
    let token = |s: &str| -> Vec<String> {
        s.split(|c: char| {
            c.is_whitespace() || matches!(c, '(' | ')' | '{' | '}' | '"' | '\'' | ',')
        })
        .filter(|w| !w.is_empty())
        .map(|w| w.rsplit('\\').next().unwrap_or(w).to_string())
        .collect()
    };
    let named = |w: &[String]| {
        w.iter()
            .any(|a| a == "-name" || a == "-processname" || a.starts_with("-name:"))
    };
    for statement in text.split(['\n', ';']) {
        let stages: Vec<Vec<String>> = statement.split('|').map(token).collect();
        for (i, words) in stages.iter().enumerate() {
            for (j, w) in words.iter().enumerate() {
                let rest = &words[j + 1..];
                match w.as_str() {
                    "stop-process" | "spps" => {
                        if named(rest) {
                            return true;
                        }
                        // `Get-Process vite | Stop-Process`: by name unless `-Id`.
                        if j == 0
                            && stages[..i].iter().any(|s| {
                                (s.iter().any(|p| p == "get-process" || p == "gps")
                                    || s.first().is_some_and(|p| p == "ps"))
                                    && !s.iter().any(|a| a == "-id")
                            })
                        {
                            return true;
                        }
                    }
                    "kill" if named(rest) => return true,
                    "taskkill" | "taskkill.exe"
                        if rest
                            .iter()
                            .any(|a| matches!(a.as_str(), "/im" | "/fi" | "-im" | "-fi")) =>
                    {
                        return true
                    }
                    _ => {}
                }
            }
        }
    }
    false
}

/// The refusal for a shell call that stops programs by name, or `None`.
pub fn refusal(tool: &str, input: &Value) -> Option<String> {
    let command = input.get("command").and_then(Value::as_str)?;
    let refused = match tool {
        "Bash" | "Monitor" => kills_by_name(command),
        "PowerShell" => {
            let text = powershell_text(command);
            powershell_by_name(&text.to_ascii_lowercase()) || kills_by_name(&text)
        }
        _ => false,
    };
    refused.then(|| REFUSAL.to_string())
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
            "for p in $(pgrep -f vite); do kill $p; done",
            "pgrep -f vite | while read p; do kill $p; done",
            "pids=$(pgrep -f vite); kill $pids",
            "pgrep -f vite | xargs -I{} kill {}",
            "taskkill /IM node.exe /F",
            "taskkill /F /FI \"IMAGENAME eq vite*\"",
            "pwsh -c 'Stop-Process -Name node'",
            "powershell -Command \"Get-Process node | Stop-Process\"",
        ] {
            assert!(kills_by_name(c), "should be refused: {c}");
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
            "ps -p 123; kill 123",
            "taskkill /PID 4242 /F",
            "pwsh -c 'Stop-Process -Id 4242'",
        ] {
            assert!(!kills_by_name(c), "should run: {c}");
        }
    }

    #[test]
    fn powershell_and_monitor_are_checked_too() {
        for c in [
            "Stop-Process -Name node",
            "Stop-Process -ProcessName vite -Force",
            "spps -Name node",
            "kill -Name node",
            "Get-Process node | Stop-Process",
            "gps vite* | Stop-Process -Force",
            "taskkill /IM node.exe /F",
        ] {
            assert!(
                refusal("PowerShell", &json!({ "command": c })).is_some(),
                "PowerShell should refuse: {c}"
            );
        }
        for c in [
            "Stop-Process -Id 4242",
            "Get-Process -Id 4242 | Stop-Process",
            "Get-Process node",
        ] {
            assert_eq!(
                refusal("PowerShell", &json!({ "command": c })),
                None,
                "PowerShell should run: {c}"
            );
        }
        assert!(refusal("Monitor", &json!({ "command": "pkill -f vite" })).is_some());
        assert_eq!(
            refusal("Monitor", &json!({ "command": "tail -f dev.log" })),
            None
        );
    }

    #[test]
    fn the_refusal_names_the_safe_way_and_only_for_shell_calls() {
        let why = refusal("Bash", &json!({ "command": "pkill -f vite" })).unwrap();
        assert!(why.contains("every independence level"));
        assert!(why.contains("exact PID"));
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

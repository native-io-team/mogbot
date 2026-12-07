//! At the desk, no windows: commands that would put something on the user's
//! screen or take focus wait for Away (`presence`, `away_queue`).
//!
//! The app's check, never the agent's word: every engine's shell call passes
//! `mcp::decide`, and this runs first there, before any grant or level, so
//! no rule, plan or Unleashed lets a window through while the user works.
//! A deny list, so incomplete by design (like `exposure`): what it misses the
//! briefing line still forbids. Headless work (headless Chrome, harness
//! screenshots, `screencapture -x` of a window id, Playwright's default)
//! carries on.

use serde_json::Value;

/// Why `command` would show a window or take focus, or `None`. Pure.
pub fn shows_window(command: &str) -> Option<&'static str> {
    // `$(…)` and backticks run commands of their own: each is a part too.
    let lower = command.to_lowercase().replace("$(", ";").replace('`', ";");
    for part in lower.split(['\n', ';', '|', '&']) {
        if let Some(why) = part_shows(part.trim()) {
            return Some(why);
        }
    }
    None
}

fn words(part: &str) -> Vec<&str> {
    part.split_whitespace()
        .map(|w| w.trim_matches(|c| c == '"' || c == '\'' || c == '(' || c == ')'))
        .collect()
}

fn part_shows(part: &str) -> Option<&'static str> {
    let w = words(part);
    // Skip what only runs the next word: env assignments, wrappers and their
    // flags (`sudo`, `env -i`, `xargs -n1`, `eval`, `bash -c '…'`, whose
    // string the words already carry without its quotes).
    let start = w
        .iter()
        .position(|t| !t.contains('=') && !is_wrapper(t) && !t.starts_with('-'))
        .unwrap_or(w.len());
    let w = &w[start..];
    let &cmd = w.first()?;
    let bin = cmd.rsplit('/').next().unwrap_or(cmd);
    let has = |flag: &str| w.contains(&flag);
    match bin {
        // `open` with anything at all brings an app or a page forward;
        // `open -g` keeps it in the background but still shows a window.
        // `xargs open` takes what to open from its input.
        "open" if w.len() > 1 || part.contains("xargs") => {
            Some("`open` brings an app or a page onto the screen")
        }
        "xdg-open" | "gio" if w.len() > 1 && (bin == "xdg-open" || w.get(1) == Some(&"open")) => {
            Some("it opens a window on the screen")
        }
        "start" | "explorer.exe" | "explorer" if w.len() > 1 => {
            Some("it opens a window on the screen")
        }
        "osascript"
            if part.contains("activate")
                || part.contains("system events")
                || part.contains("tell application") =>
        {
            Some("AppleScript that brings an app forward or drives the screen")
        }
        "screencapture" if !has("-x") || has("-i") || has("-w") || has("-v") => {
            Some("an interactive screen capture")
        }
        "xcrun" if part.contains("simctl boot") || part.contains("simctl launch") => {
            Some("the Simulator opens on the screen")
        }
        "tauri" if has("dev") => Some("`tauri dev` opens the app's window"),
        "pnpm" | "npm" | "yarn" | "bun" | "npx" | "cargo"
            if (has("tauri") && has("dev")) || (has("playwright") && has("codegen")) =>
        {
            Some("it opens a window on the screen")
        }
        _ if part.contains("playwright")
            && (part.contains("--headed")
                || part.contains("--ui")
                || part.contains("--debug")
                || part.contains("codegen")) =>
        {
            Some("a headed browser opens on the screen")
        }
        _ if part.contains("headless: false") || part.contains("headless=false") => {
            Some("a headed browser opens on the screen")
        }
        _ if script_opens(bin, part) => Some("a script that opens a page or an app on the screen"),
        _ if is_chrome(bin, part) && !part.contains("--headless") => {
            Some("Chrome opens a window on the screen")
        }
        _ => None,
    }
}

fn is_wrapper(word: &str) -> bool {
    let bin = word.rsplit('/').next().unwrap_or(word);
    matches!(
        bin,
        "sudo"
            | "exec"
            | "nohup"
            | "env"
            | "command"
            | "eval"
            | "xargs"
            | "time"
            | "nice"
            | "sh"
            | "bash"
            | "zsh"
            | "dash"
            | "fish"
    )
}

/// A script that opens a page or an app: Python's `webbrowser`, the `open`
/// package, or a quoted `open …` run from node, python, ruby or perl.
fn script_opens(bin: &str, part: &str) -> bool {
    let scripting = bin.starts_with("python")
        || matches!(bin, "node" | "deno" | "bun" | "ruby" | "perl" | "osascript");
    scripting
        && (part.contains("webbrowser")
            || part.contains("require('open')")
            || part.contains("require(\"open\")")
            || part.contains("from 'open'")
            || part.contains("'open ")
            || part.contains("\"open "))
}

fn is_chrome(bin: &str, part: &str) -> bool {
    matches!(
        bin,
        "google-chrome" | "chromium" | "chromium-browser" | "chrome"
    ) || part.contains("google chrome.app/contents/macos/google chrome")
        || part.contains("chromium.app/contents/macos/chromium")
}

/// The refusal a turn gets at the desk, or `None` to judge it as usual.
pub fn refusal(tool: &str, input: &Value, screen_allowed: bool) -> Option<String> {
    if screen_allowed || tool != "Bash" {
        return None;
    }
    let command = input.get("command").and_then(Value::as_str)?;
    let why = shows_window(command)?;
    Some(format!(
        "Not while the user is at their desk: {why}. Put it on queue_for_away (it comes back to you when they step away), or do it headless, and say so in one line."
    ))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn window_openers_are_refused() {
        for c in [
            "open https://example.com",
            "open -a Safari",
            "open -g index.html",
            "cd site && open dist/index.html",
            "osascript -e 'tell application \"Google Chrome\" to activate'",
            "osascript -e 'tell application \"System Events\" to keystroke \"v\"'",
            "screencapture shot.png",
            "screencapture -i shot.png",
            "xcrun simctl boot 'iPhone 16'",
            "pnpm tauri dev",
            "npx playwright test --headed",
            "npx playwright codegen https://x.com",
            "node -e \"chromium.launch({ headless: false })\"",
            "\"/Applications/Google Chrome.app/Contents/MacOS/Google Chrome\" https://x.com",
            "xdg-open https://x.com",
            "FOO=1 open https://x.com",
            "sleep 2; open https://x.com",
            "bash -c 'open https://x.com'",
            "sh -c \"open -a Safari\"",
            "zsh -lc 'open https://x.com'",
            "eval open https://x.com",
            "echo https://x.com | xargs open",
            "echo https://x.com | xargs -n1 open",
            "env -i open https://x.com",
            "echo $(open https://x.com)",
            "echo `open https://x.com`",
            "python3 -m webbrowser https://x.com",
            "python3 -c 'import webbrowser; webbrowser.open(\"https://x.com\")'",
            "node -e \"require('child_process').exec('open https://x.com')\"",
        ] {
            assert!(shows_window(c).is_some(), "{c}");
        }
    }

    #[test]
    fn headless_and_ordinary_work_carries_on() {
        for c in [
            "ls -la",
            "git open-pr-helper",
            "screencapture -x -l 123 shot.png",
            "npx playwright test",
            "node scripts/harness-capture.mjs agents-catch-up",
            "\"/Applications/Google Chrome.app/Contents/MacOS/Google Chrome\" --headless=new --screenshot=a.png file:///tmp/a.html",
            "cat open.txt",
            "grep -n opener src/x.ts",
            "pnpm test:run",
            "cargo test --lib",
            "xcrun simctl list",
            "bash -c 'ls -la'",
            "echo $(date)",
            "xargs -n1 echo",
            "node -e \"console.log('opening')\"",
            "python3 -c 'print(1)'",
            "grep -n \"open \" src/x.ts",
        ] {
            assert_eq!(shows_window(c), None, "{c}");
        }
    }

    /// The gate sits first in `decide_inner`, before any grant, level or
    /// plan can let the call through. Simulates the fault: the gate after
    /// the grant check, or gone.
    #[test]
    fn the_gate_runs_before_any_grant_in_decide() {
        let src = include_str!("mcp.rs");
        let body = &src[src.find("async fn decide_inner(").expect("decide_inner")..];
        let gate = body
            .find("super::desk_gate::refusal(tool, input, super::presence::screen_allowed())")
            .expect("the desk gate in decide_inner");
        let grant = body
            .find("if take_grant(&caller.id, tool, input)")
            .expect("the grant check");
        assert!(gate < grant, "the desk gate must come before any grant");
        assert!(body[gate..grant].contains("return Decision::Deny(why);"));
    }

    /// Away holds desk banners only: the hold sits after the phones are
    /// told, before the banner.
    #[test]
    fn away_holds_the_banner_after_the_phones_hear() {
        let src = include_str!("notify.rs");
        let post = &src[src.find("fn post(app: &AppHandle").expect("post")..];
        let phones = post.find("crate::companion::push::raise").expect("phones");
        let hold = post
            .find("super::welcome_back::hold(&alert.agent_id, &alert.title)")
            .expect("the away hold");
        let banner = post.find(".builder()").expect("the banner");
        assert!(phones < hold && hold < banner);
        assert!(post
            .contains("kind != PushKind::NeedsYou && super::presence::rules_now().hold_banners"));
        // Away, the phones hear even when this app's window has focus.
        assert!(post.contains("if !at_desk(app) || away_now {"));
    }

    #[test]
    fn only_shell_calls_at_the_desk_are_judged() {
        let open = json!({ "command": "open https://x.com" });
        assert!(refusal("Bash", &open, false)
            .unwrap()
            .contains("queue_for_away"));
        assert_eq!(refusal("Bash", &open, true), None);
        assert_eq!(
            refusal("Read", &json!({ "file_path": "open" }), false),
            None
        );
    }
}

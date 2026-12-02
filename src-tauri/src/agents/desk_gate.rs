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
    let lower = command.to_lowercase();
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
    // Skip leading env assignments, `sudo`, `exec`, `nohup`, `env`.
    let start = w
        .iter()
        .position(|t| {
            !t.contains('=') && !matches!(*t, "sudo" | "exec" | "nohup" | "env" | "command")
        })
        .unwrap_or(w.len());
    let w = &w[start..];
    let Some(&cmd) = w.first() else {
        return None;
    };
    let bin = cmd.rsplit('/').next().unwrap_or(cmd);
    let has = |flag: &str| w.iter().any(|t| *t == flag);
    match bin {
        // `open` with anything at all brings an app or a page forward;
        // `open -g` keeps it in the background but still shows a window.
        "open" if w.len() > 1 => Some("`open` brings an app or a page onto the screen"),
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
        _ if is_chrome(bin, part) && !part.contains("--headless") => {
            Some("Chrome opens a window on the screen")
        }
        _ => None,
    }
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
        ] {
            assert_eq!(shows_window(c), None, "{c}");
        }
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

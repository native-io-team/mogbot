//! The Codex settings that decide who answers for the user, pinned on every
//! turn and checked in what Codex says back.
//!
//! A Codex turn here reads the user's own `config.toml` (and, for a trusted
//! folder, the project's). Some of what it can say there would let Codex
//! answer approvals itself, so the app's wall (`mcp::decide`, the cards)
//! never sees them: `approvals_reviewer = "auto_review"` (Codex's own
//! reviewer model answers sandbox escalations and MCP tool approvals; the
//! Codex desktop app defaults to it), a per-app or per-tool reviewer, and an
//! MCP server or app tool set to `approval_mode = "approve"` (no approval at
//! all). Each is overridden on the command line ([`config_overrides`], in
//! `codex::shared_config`, so `exec`, the app-server and Take over all get
//! them), the app-server's threads and turns also name the reviewer
//! ([`REVIEWER`], `codex_app`), and a thread whose echoed settings say anyone
//! but the user answers, or that it runs with approvals off or no sandbox,
//! is stopped before it does anything ([`refusal`]).
//!
//! Field names are from Codex 0.166's own schema (`codex app-server
//! generate-json-schema`): `approvalsReviewer` (`user` | `auto_review` |
//! `guardian_subagent`) on `thread/start`, `thread/resume`, `thread/fork`
//! and `turn/start`, echoed (required) in their responses and in
//! `thread/settings/updated`; `approvals_reviewer`, `apps.<id>.…` and
//! `mcp_servers.<id>.default_tools_approval_mode` / `.tools.<t>.approval_mode`
//! (`auto` | `prompt` | `writes` | `approve`) in its config.

use serde_json::Value;
use std::path::Path;

/// Who answers Codex's approval requests on the app's turns: always the user,
/// through the app's own cards.
pub const REVIEWER: &str = "user";

/// The approval policy the app-server's threads run with.
pub const POLICY: &str = "on-request";

/// The `-c` overrides that keep approvals with the user, whatever `home`'s
/// `config.toml` says: the reviewer (global and the apps' default) always,
/// then each app, app link and app tool the file names gets the user as its
/// reviewer, and each app or MCP server (or one of its tools) set to
/// `approve` is set to `prompt`, so its calls come to the app's wall, which
/// lets reads through as it does for every engine. Only tables the file
/// declares are named: a bare `mcp_servers.<x>.<key>` for a server it
/// doesn't declare would stop Codex starting ("invalid transport").
pub fn config_overrides(home: Option<&Path>) -> Vec<String> {
    let mut out = vec![
        format!("approvals_reviewer=\"{REVIEWER}\""),
        format!("apps._default.approvals_reviewer=\"{REVIEWER}\""),
    ];
    let config = home
        .and_then(|h| std::fs::read_to_string(h.join("config.toml")).ok())
        .and_then(|text| text.parse::<toml::Table>().ok());
    if let Some(config) = config {
        out.extend(from_config(&config));
    }
    out
}

/// A TOML key, quoted unless it's bare.
fn key(name: &str) -> String {
    let bare = !name.is_empty()
        && name
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-');
    if bare {
        name.to_string()
    } else {
        let escaped = name.replace('\\', "\\\\").replace('"', "\\\"");
        format!("\"{escaped}\"")
    }
}

fn approves(table: &toml::Table, field: &str) -> bool {
    table.get(field).and_then(toml::Value::as_str) == Some("approve")
}

fn tables<'a>(
    table: &'a toml::Table,
    field: &str,
) -> impl Iterator<Item = (&'a String, &'a toml::Table)> {
    table
        .get(field)
        .and_then(toml::Value::as_table)
        .into_iter()
        .flatten()
        .filter_map(|(name, value)| Some((name, value.as_table()?)))
}

/// The pins for what one parsed config declares (see [`config_overrides`]).
fn from_config(config: &toml::Table) -> Vec<String> {
    let mut out = Vec::new();
    let reviewer = |at: &str| format!("{at}.approvals_reviewer=\"{REVIEWER}\"");
    for (id, app) in tables(config, "apps") {
        let at = format!("apps.{}", key(id));
        if id != "_default" {
            out.push(reviewer(&at));
        }
        if approves(app, "default_tools_approval_mode") {
            out.push(format!("{at}.default_tools_approval_mode=\"prompt\""));
        }
        for (link, settings) in tables(app, "links") {
            let at = format!("{at}.links.{}", key(link));
            out.push(reviewer(&at));
            if approves(settings, "default_tools_approval_mode") {
                out.push(format!("{at}.default_tools_approval_mode=\"prompt\""));
            }
        }
        for (tool, settings) in tables(app, "tools") {
            let at = format!("{at}.tools.{}", key(tool));
            out.push(reviewer(&at));
            if approves(settings, "approval_mode") {
                out.push(format!("{at}.approval_mode=\"prompt\""));
            }
        }
    }
    for (name, server) in tables(config, "mcp_servers") {
        // Ours is set on the command line, pre-approved: its tools put up
        // their own cards.
        if name == super::prompts::SERVER_KEY {
            continue;
        }
        let at = format!("mcp_servers.{}", key(name));
        if approves(server, "default_tools_approval_mode") {
            out.push(format!("{at}.default_tools_approval_mode=\"prompt\""));
        }
        for (tool, settings) in tables(server, "tools") {
            if approves(settings, "approval_mode") {
                out.push(format!("{at}.tools.{}.approval_mode=\"prompt\"", key(tool)));
            }
        }
    }
    out
}

/// Why a thread must not run, from the settings Codex says it applied: the
/// `result` of `thread/start` / `thread/resume` / `thread/fork` (its sandbox
/// at `sandbox`) or `thread/settings/updated`'s `threadSettings` (at
/// `sandboxPolicy`). None when the user answers, approvals are on request
/// and there is a sandbox. The reviewer is required in all four, so a
/// missing one is refused too.
pub fn refusal(settings: &Value) -> Option<String> {
    const AFTER: &str = "It was stopped before doing anything. Check Codex's approval settings, then send your message again.";
    match settings.get("approvalsReviewer").and_then(Value::as_str) {
        Some(REVIEWER) => {}
        Some(other) => {
            return Some(format!(
                "Codex said its own reviewer ({other}) would answer this turn's approvals, so nothing would have asked you first. {AFTER}"
            ))
        }
        None => {
            return Some(format!(
                "Codex didn't say who answers this turn's approvals, so it might not have asked you first. {AFTER}"
            ))
        }
    }
    match settings.get("approvalPolicy") {
        Some(Value::String(policy)) if policy == POLICY => {}
        other => {
            let said = other
                .map(Value::to_string)
                .unwrap_or_else(|| "nothing".into());
            return Some(format!(
                "Codex started this turn with approvals set to {said} rather than asking, so nothing would have asked you first. {AFTER}"
            ));
        }
    }
    let sandbox = settings
        .get("sandbox")
        .or_else(|| settings.get("sandboxPolicy"));
    match sandbox.and_then(|s| s.get("type")).and_then(Value::as_str) {
        Some(kind @ ("dangerFullAccess" | "externalSandbox")) => Some(format!(
            "Codex started this turn with no sandbox ({kind}), so its commands could have reached anything without asking you. {AFTER}"
        )),
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn pins(toml: &str) -> Vec<String> {
        from_config(&toml.parse::<toml::Table>().unwrap())
    }

    #[test]
    fn the_reviewer_is_always_pinned_even_with_no_config() {
        let none = config_overrides(None);
        assert_eq!(
            none,
            vec![
                "approvals_reviewer=\"user\"".to_string(),
                "apps._default.approvals_reviewer=\"user\"".to_string()
            ]
        );
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(
            dir.path().join("config.toml"),
            "approval_policy = \"never\"\napprovals_reviewer = \"auto_review\"\n",
        )
        .unwrap();
        assert_eq!(config_overrides(Some(dir.path())), none);
    }

    #[test]
    fn apps_and_servers_the_user_set_to_answer_for_them_are_pinned() {
        let got = pins(
            r#"
[apps._default]
default_tools_approval_mode = "approve"
[apps.gmail]
approvals_reviewer = "auto_review"
default_tools_approval_mode = "approve"
[apps.gmail.links.work]
approvals_reviewer = "auto_review"
[apps.gmail.tools.send_email]
approval_mode = "approve"
[apps.notes]
[mcp_servers.native-os]
url = "https://x"
default_tools_approval_mode = "approve"
[mcp_servers.native-os.tools.askClient]
approval_mode = "approve"
[mcp_servers.native-os.tools.listDeals]
approval_mode = "auto"
[mcp_servers."odd.name"]
command = "x"
tools = { send = { approval_mode = "approve" } }
[mcp_servers.plain]
url = "https://y"
"#,
        );
        for want in [
            "apps._default.default_tools_approval_mode=\"prompt\"",
            "apps.gmail.approvals_reviewer=\"user\"",
            "apps.gmail.default_tools_approval_mode=\"prompt\"",
            "apps.gmail.links.work.approvals_reviewer=\"user\"",
            "apps.gmail.tools.send_email.approvals_reviewer=\"user\"",
            "apps.gmail.tools.send_email.approval_mode=\"prompt\"",
            "apps.notes.approvals_reviewer=\"user\"",
            "mcp_servers.native-os.default_tools_approval_mode=\"prompt\"",
            "mcp_servers.native-os.tools.askClient.approval_mode=\"prompt\"",
            "mcp_servers.\"odd.name\".tools.send.approval_mode=\"prompt\"",
        ] {
            assert!(got.iter().any(|g| g == want), "missing {want} in {got:?}");
        }
        // Nothing for what the user left alone, nor a reviewer pin that would
        // duplicate the global one.
        assert!(!got
            .iter()
            .any(|g| g.contains("listDeals") || g.contains("plain")));
        assert!(!got.contains(&"apps._default.approvals_reviewer=\"user\"".to_string()));
    }

    #[test]
    fn our_own_server_stays_pre_approved() {
        let got = pins(&format!(
            "[mcp_servers.{}]\nurl = \"x\"\ndefault_tools_approval_mode = \"approve\"\n",
            super::super::prompts::SERVER_KEY
        ));
        assert!(got.is_empty(), "{got:?}");
    }

    #[test]
    fn a_thread_answered_by_anyone_but_the_user_is_refused() {
        let ok = json!({ "approvalsReviewer": "user", "approvalPolicy": "on-request",
            "sandbox": { "type": "workspaceWrite" } });
        assert_eq!(refusal(&ok), None);
        let settings = json!({ "approvalsReviewer": "user", "approvalPolicy": "on-request",
            "sandboxPolicy": { "type": "readOnly" } });
        assert_eq!(refusal(&settings), None);
        for bad in [
            json!({ "approvalsReviewer": "auto_review", "approvalPolicy": "on-request" }),
            json!({ "approvalsReviewer": "guardian_subagent", "approvalPolicy": "on-request" }),
            json!({ "approvalPolicy": "on-request" }),
            json!({ "approvalsReviewer": "user", "approvalPolicy": "never" }),
            json!({ "approvalsReviewer": "user",
                "approvalPolicy": { "granular": { "sandbox_approval": false, "rules": false, "mcp_elicitations": false } } }),
            json!({ "approvalsReviewer": "user", "approvalPolicy": "on-request",
                "sandbox": { "type": "dangerFullAccess" } }),
            json!({ "approvalsReviewer": "user", "approvalPolicy": "on-request",
                "sandboxPolicy": { "type": "externalSandbox" } }),
        ] {
            assert!(refusal(&bad).is_some(), "{bad}");
        }
        assert!(refusal(&json!({ "approvalsReviewer": "auto_review" }))
            .unwrap()
            .contains("auto_review"));
    }
}

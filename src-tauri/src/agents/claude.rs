//! Claude Code's command line for one turn: `claude --print`, stream-json
//! in and out, the prompt (and messages sent mid-turn) on stdin, approvals through our MCP server's `approve`
//! tool. Its stream is read by `stream::claude_steps` (and drafts by
//! `stream::Drafts::on_stream_event`); the counterpart for Codex is `codex`
//! and `codex_app`. `driver` picks between them per turn.

use super::prompts;

/// Every argument a turn's `claude` process gets. The prompt goes on stdin.
/// `mcp_config` is the path of the turn's 0600 config file naming the agent
/// bridge and its secret (`reach`): never the config itself, which `ps`
/// would show to every account on the Mac. `system_prompt_file` is the path of
/// the turn's 0600 file holding the briefing (`--append-system-prompt-file`):
/// the ~30 KB briefing on argv held "vite", "chrome", "node" and the app's
/// name, so an agent's `pkill -f vite` stopped every other agent's engine.
pub(super) fn args(
    model: Option<&str>,
    session_id: &str,
    resuming: bool,
    mcp_config: &str,
    system_prompt_file: &str,
    add_dirs: &[String],
) -> Vec<String> {
    let mut args: Vec<String> = [
        "--print",
        // The prompt, and the user's messages that arrive mid-turn, as
        // stream-json lines on stdin (`runner::steer`).
        "--input-format",
        "stream-json",
        "--output-format",
        "stream-json",
        "--verbose",
        "--include-partial-messages",
        // Claude in Chrome. Verified in --print on 2.1.318: its tools load and
        // answer when the extension is connected. Its calls aren't allowed in
        // advance, so they ask through `approve` like any other MCP tool.
        "--chrome",
    ]
    .map(String::from)
    .to_vec();
    // Compaction on, whatever the user's own settings say (`tidy`).
    args.extend(["--settings".to_string(), super::tidy::claude_settings()]);
    let session_flag = if resuming { "--resume" } else { "--session-id" };
    args.extend([session_flag.to_string(), session_id.to_string()]);
    args.extend([
        "--permission-mode".into(),
        "acceptEdits".into(),
        "--permission-prompt-tool".into(),
        prompts::approval_tool_id(),
        "--mcp-config".into(),
        mcp_config.to_string(),
        "--allowedTools".into(),
        format!("mcp__{}", prompts::SERVER_KEY),
        "--append-system-prompt-file".into(),
        system_prompt_file.to_string(),
    ]);
    for dir in add_dirs {
        args.extend(["--add-dir".to_string(), dir.clone()]);
    }
    // Never write `.git` or `.shipstudio`, here or in any added folder. The
    // list ends at the next flag, which always follows.
    args.push("--disallowedTools".into());
    args.extend(super::reach::claude_deny_rules(add_dirs));
    // Ship Studio's preview bridge is registered for the same projects; an
    // agent here drives our preview, never theirs.
    args.push(crate::preview_isolation::claude_flag());
    // Agents talk to each other through the app (`message_agent`) and to the
    // user's other assistants through Remote Access, never by messaging other
    // Claude sessions on this Mac: a Chief that did took the developer's
    // coding session for Grok Bot and handed it its whole job.
    args.push(format!(
        "--disallowedTools={}",
        CROSS_SESSION_TOOLS.join(",")
    ));
    if let Some(model) = model {
        args.extend(["--model".to_string(), model.to_string()]);
    }
    args
}

/// Claude Code's tools for messaging other Claude sessions on this Mac.
pub const CROSS_SESSION_TOOLS: &[&str] = &["SendMessage", "ListAgents"];

/// The environment a turn's `claude` gets on top of the app's own.
///
/// `CLAUDE_CODE_ARTIFACT=1` turns on Claude Code's `Artifact` tool, which
/// reads a claude.ai artifact link (`claude.ai/artifact/{id}`) straight from
/// the user's claude.ai account instead of driving their browser. `--print`
/// runs as the `sdk-cli` entrypoint, where that tool is off by default.
/// Verified on 2.1.318: without the variable the tool isn't listed at all;
/// with it, `Artifact` is listed directly (not deferred), and a `read` of an
/// artifact it can't vouch for asks through the permission prompt tool, so
/// it reaches the approval broker like any other call. Without a claude.ai
/// sign-in the tool simply isn't there.
pub(super) const ENV: [(&str, &str); 1] = [("CLAUDE_CODE_ARTIFACT", "1")];

#[cfg(test)]
mod tests {
    use super::*;

    /// Every `--disallowedTools` entry: the arguments after the flag up to
    /// the next flag, and any `--disallowedTools=` form.
    fn denied(args: &[String]) -> Vec<String> {
        let mut out = Vec::new();
        let mut inside = false;
        for a in args {
            if let Some(v) = a.strip_prefix("--disallowedTools=") {
                out.push(v.to_string());
                inside = false;
            } else if a == "--disallowedTools" {
                inside = true;
            } else if a.starts_with("--") {
                inside = false;
            } else if inside {
                out.push(a.clone());
            }
        }
        out
    }

    #[test]
    fn a_turn_keeps_the_artifact_tool_that_reads_claude_ai_links() {
        let dirs = vec!["/u/home".to_string()];
        let turn = args(None, "sid", false, "/s/mcp.json", "/s/prompt.md", &dirs);
        let deny = denied(&turn);
        assert!(!deny.is_empty(), "the deny list is still there");
        for rule in &deny {
            assert!(
                !rule.starts_with("Artifact") && rule != "ToolSearch",
                "{rule} would hide the Artifact tool"
            );
        }
        // Nothing narrows the tool set to a list that leaves it out.
        assert!(!turn
            .iter()
            .any(|a| a == "--tools" || a.starts_with("--tools=")));
        // `--print` lists it only with the switch on.
        assert!(ENV.contains(&("CLAUDE_CODE_ARTIFACT", "1")));
    }

    #[test]
    fn the_briefing_is_a_file_never_on_the_command_line() {
        let dirs = vec!["/u/home".to_string()];
        let turn = args(None, "sid", false, "/s/mcp.json", "/s/prompt.md", &dirs);
        assert!(!turn.iter().any(|a| a == "--append-system-prompt"));
        let at = turn
            .iter()
            .position(|a| a == "--append-system-prompt-file")
            .unwrap();
        assert_eq!(turn[at + 1], "/s/prompt.md");
        // `pkill -f vite` matches argv: nothing there may be a briefing's size.
        let total: usize = turn.iter().map(String::len).sum();
        assert!(total < 2048, "argv is {total} bytes");
    }

    #[test]
    fn a_turn_cannot_message_other_claude_sessions_on_this_mac() {
        let dirs = vec!["/u/home".to_string()];
        let turn = args(None, "sid", false, "/s/mcp.json", "/s/prompt.md", &dirs);
        let deny = denied(&turn).join(",");
        for tool in CROSS_SESSION_TOOLS {
            assert!(
                deny.split(',').any(|t| t == *tool),
                "{tool} is denied: {deny}"
            );
        }
    }
}

//! The user's own ask covers the steps it takes (Julian, 10 Dec 2026: "Real,
//! task based approvals is the goal and the point"; Chief's build order b).
//!
//! In a turn answering only what the user typed (no outside text, no other
//! agent's request in it), local work the level would still card runs: the
//! ask is the yes. What never runs on an ask alone, at any level, is the
//! floor (Chief, 10 Dec): money, credentials, deleting for good, pushing,
//! deploying, publishing and any send. Those still ask, on a card that names
//! the task (`task_card`). "Careful" keeps asking for everything: the user
//! chose to be asked.

use super::autoallow::Ctx;
use super::independence::Level;
use serde_json::Value;

/// The line in "What it did" for a step the ask covered.
pub const LINE: &str = "Allowed — part of your ask";

/// Whether the user's own ask in this turn covers this call. `outside`: the
/// turn also answers, or the conversation read, outside text (Chief's d,
/// 10 Dec): the ask still covers local work, but anything that writes off
/// this Mac or fetches a package new to the project asks, as outside
/// reading always makes it (`autoallow::after_outside_asks`).
pub fn covers(
    level: Level,
    users_own_turn: bool,
    outside: bool,
    tool: &str,
    input: &Value,
    ctx: &Ctx,
) -> bool {
    users_own_turn
        && level != Level::Often
        && !floor(tool, input, ctx)
        && !(outside && outside_floor(tool, input, ctx))
}

/// What outside text adds to the floor: network writes anywhere off this
/// Mac and packages new to the project, judged as at Bold.
fn outside_floor(tool: &str, input: &Value, ctx: &Ctx) -> bool {
    let bold = Ctx {
        full_send: false,
        ..ctx.clone()
    };
    super::autoallow::after_outside_asks(tool, input, &bold)
}

/// What an ask alone never covers: money, credentials, deleting for good,
/// pushing, deploying, publishing and any send.
pub fn floor(tool: &str, input: &Value, ctx: &Ctx) -> bool {
    use super::go_hard;
    // Money, and a tool no rule here reads.
    if go_hard::spends(tool, input) || go_hard::unknown_tool(tool, input) {
        return true;
    }
    // Unleashed's own floor (`go_hard::full_send_program`): `sudo`, system
    // tools, credential stores, `rm -r` outside the work folders,
    // production deploys, publishing packages, protected settings.
    let unleashed = Ctx {
        full_send: true,
        ..ctx.clone()
    };
    if go_hard::asks(tool, input, &unleashed, false) {
        return true;
    }
    match tool {
        // Anything that goes off this Mac as the user: a push, a `gh` write,
        // a network write, mail and chat programs.
        "Bash" | "Monitor" => {
            let command = input.get("command").and_then(Value::as_str).unwrap_or("");
            go_hard::sends_off_mac(command, ctx)
                || sends_as_user(tool, input, ctx)
                || backend_write(command)
        }
        // PowerShell reads differently: Bold's whole list stays.
        "PowerShell" => go_hard::asks(tool, input, ctx, false),
        // A connector call Bold asks for writes to someone's service.
        t if t.starts_with("mcp__") => go_hard::asks(tool, input, ctx, false),
        _ => false,
    }
}

/// Backend CLIs that act on a hosted deployment (`npx convex run … --prod`,
/// `supabase db push`): anything but their local-only commands. Found in
/// the replay of 3 days of real cards (10 Dec): `npx convex run` against a
/// named deployment was the one cloud write no other rule read.
fn backend_write(command: &str) -> bool {
    const LOCAL: &[(&str, &[&str])] = &[
        (
            "convex",
            &[
                "dev",
                "codegen",
                "logs",
                "dashboard",
                "docs",
                "typecheck",
                "--help",
                "-h",
                "--version",
            ],
        ),
        (
            "supabase",
            &[
                "start",
                "stop",
                "status",
                "gen",
                "init",
                "--help",
                "-h",
                "--version",
            ],
        ),
    ];
    super::go_hard::commands(command).iter().any(|words| {
        let w: Vec<&str> = words.iter().map(String::as_str).collect();
        let mut rest = super::go_hard::unwrapped(&w);
        // `npx convex …`, `pnpm exec convex …`, `bunx supabase …`.
        while let Some((&p, more)) = rest.split_first() {
            let p = super::go_hard::base(p);
            if matches!(
                p,
                "npx" | "pnpx" | "bunx" | "exec" | "pnpm" | "yarn" | "npm"
            ) || p.starts_with('-')
            {
                rest = more;
            } else {
                break;
            }
        }
        let Some((&prog, args)) = rest.split_first() else {
            return false;
        };
        let prog = super::go_hard::base(prog);
        LOCAL.iter().any(|(name, local)| {
            *name == prog
                && args
                    .iter()
                    .find(|a| !a.starts_with('-') || local.contains(a))
                    .is_none_or(|first| !local.contains(first))
        })
    })
}

/// A command Bold asks for that names a send (`full_send::describe`): mail,
/// Messages, a chat CLI, a pull request or comment.
fn sends_as_user(tool: &str, input: &Value, ctx: &Ctx) -> bool {
    const SENDS: &[&str] = &[
        "emailed",
        "sent",
        "posted",
        "pushed",
        "opened",
        "commented",
        "reviewed",
        "edited",
        "closed",
        "reopened",
        "marked",
        "released",
        "created",
        "deployed",
        "published",
    ];
    if !super::go_hard::asks(tool, input, ctx, false) {
        return false;
    }
    let (what, _) = super::full_send::describe(tool, input, Some(ctx));
    let verb = what.split(' ').next().unwrap_or("");
    SENDS.contains(&verb)
}

#[cfg(test)]
#[path = "task_grant_tests.rs"]
mod tests;

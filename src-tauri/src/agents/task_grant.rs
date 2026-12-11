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
        // Steady asks before running changes: the ask covers only what the
        // rules read in full, never code they can't see into (CTO, 10 Dec).
        && !(level == Level::Judgement && runs_unread_code(tool, input))
}

/// Code the rules don't read: an interpreter or shell given a script or
/// inline code, a script by path, an unreadable program, a package manager
/// or build tool (lifecycle and project scripts), `npx` and friends.
pub fn runs_unread_code(tool: &str, input: &Value) -> bool {
    use super::go_hard;
    match tool {
        "Bash" | "Monitor" => {}
        "PowerShell" => return true,
        _ => return false,
    }
    let command = input.get("command").and_then(Value::as_str).unwrap_or("");
    go_hard::commands(command).iter().any(|words| {
        let w: Vec<&str> = words.iter().map(String::as_str).collect();
        let rest = go_hard::unwrapped(&w);
        let Some((&prog, args)) = rest.split_first() else {
            return false;
        };
        if go_hard::code_reader(rest).is_some()
            || prog.contains('/')
            || prog.contains('$')
            || prog.contains('`')
        {
            return true;
        }
        let first = args.iter().find(|a| !a.starts_with('-')).copied();
        match go_hard::base(prog) {
            "npx" | "pnpx" | "bunx" | "make" | "gradle" | "mvn" | "rake" | "just" => true,
            "npm" | "pnpm" | "yarn" | "bun" => {
                !matches!(
                    first,
                    Some("ls" | "list" | "view" | "info" | "outdated" | "why" | "audit")
                ) && !args.iter().any(|a| matches!(*a, "--version" | "-v"))
            }
            "pip" | "pip3" | "uv" | "poetry" | "pipx" => {
                matches!(first, Some("install" | "run" | "add" | "sync" | "exec"))
            }
            "cargo" | "go" | "swift" | "deno" => !matches!(
                first,
                Some("fmt" | "version" | "--version" | "metadata" | "tree")
            ),
            _ => false,
        }
    })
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
                || discards(command, ctx)
        }
        // PowerShell reads differently: Bold's whole list stays.
        "PowerShell" => go_hard::asks(tool, input, ctx, false),
        // A connector call Bold asks for writes to someone's service.
        t if t.starts_with("mcp__") => go_hard::asks(tool, input, ctx, false),
        _ => false,
    }
}

/// Deleting for good what can't come back from anywhere (CTO, 10 Dec):
/// git's discards (uncommitted work, untracked files, a branch, a stash),
/// `rm -r` of a whole working copy, project or agent home (unpushed commits
/// go with it), and a database statement that drops or deletes rows.
fn discards(command: &str, ctx: &Ctx) -> bool {
    use super::go_hard;
    go_hard::commands(command).iter().any(|words| {
        let w: Vec<&str> = words.iter().map(String::as_str).collect();
        let rest = go_hard::unwrapped(&w);
        let Some((&prog, args)) = rest.split_first() else {
            return false;
        };
        match go_hard::base(prog) {
            "git" => git_discards(args),
            "rm" | "trash" | "rmdir" => {
                let recursive = go_hard::base(prog) != "rm"
                    || args.iter().any(|a| {
                        *a == "--recursive"
                            || (a.starts_with('-')
                                && !a.starts_with("--")
                                && (a.contains('r') || a.contains('R')))
                    });
                recursive
                    && args
                        .iter()
                        .filter(|a| !a.starts_with('-'))
                        .any(|t| whole_tree(t, ctx))
            }
            "sqlite3" | "psql" | "mysql" | "mongosh" | "turso" => args.iter().any(|a| {
                let u = a.to_ascii_uppercase();
                [
                    "DROP ",
                    "DELETE ",
                    "TRUNCATE ",
                    "DELETEMANY",
                    "DROPDATABASE",
                ]
                .iter()
                .any(|k| u.contains(k))
            }),
            _ => false,
        }
    })
}

/// A git subcommand that throws work away.
fn git_discards(args: &[&str]) -> bool {
    let mut i = 0;
    while i < args.len() && args[i].starts_with('-') {
        i += if matches!(args[i], "-C" | "-c" | "--git-dir" | "--work-tree") {
            2
        } else {
            1
        };
    }
    let Some(&sub) = args.get(i) else {
        return false;
    };
    let rest = &args[i + 1..];
    let has = |f: &str| rest.contains(&f);
    let short = |c: char| {
        rest.iter()
            .any(|a| a.starts_with('-') && !a.starts_with("--") && a.contains(c))
    };
    match sub {
        "reset" => has("--hard") || has("--merge") || has("--keep"),
        "clean" => has("--force") || short('f'),
        "checkout" => has("--") || has(".") || has("-f") || has("--force"),
        "restore" => !(has("--staged") && !has("--worktree") && !short('W')),
        "stash" => rest.first().is_some_and(|s| matches!(*s, "drop" | "clear")),
        "branch" => has("-D") || ((has("-d") || has("--delete")) && (has("-f") || has("--force"))),
        "worktree" => rest.first() == Some(&"remove") && (has("--force") || has("-f")),
        _ => false,
    }
}

/// A path that is a whole working copy (holds `.git`), a whole project in a
/// projects folder, an agent's home, or one that can't be read (`$X`, a glob).
fn whole_tree(raw: &str, ctx: &Ctx) -> bool {
    if raw.contains(['*', '?', '$', '`']) {
        return true;
    }
    let Some(p) = super::go_hard::resolve(raw, ctx) else {
        return true;
    };
    if p.join(".git").exists() || p == ctx.home || p == ctx.own_home {
        return true;
    }
    let parent = p.parent();
    let in_projects = super::go_hard::PROJECT_FOLDERS
        .iter()
        .any(|f| parent == Some(ctx.home.join(f).as_path()));
    let in_agents = ctx
        .app_data
        .iter()
        .any(|d| parent == Some(d.join("agents").as_path()));
    in_projects || in_agents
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

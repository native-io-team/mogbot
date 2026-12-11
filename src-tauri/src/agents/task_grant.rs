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
    expanded(command).iter().any(|words| {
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
            "npx" | "pnpx" | "bunx" | "make" | "gradle" | "mvn" | "rake" | "just" | "tsx"
            | "ts-node" | "pytest" | "jest" | "vitest" | "playwright" | "docker" | "podman"
            | "brew" | "gem" | "bundle" | "composer" | "dotnet" | "xcodebuild" => true,
            // A database client given no SQL on the line runs what it reads
            // from a file, a pipe or a here-document (CTO, 10 Dec).
            p if DB_CLIENTS.contains(&p) => !inline_sql(p, args),
            // Settings that run code: `git -c core.sshCommand=…`, `alias.x=!…`.
            "git" => args
                .windows(2)
                .any(|w| w[0] == "-c" && (w[1].starts_with("core.") || w[1].starts_with("alias."))),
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

/// Every command a line runs, as `go_hard::commands` reads it, plus what
/// `find` runs for it (CTO, 10 Dec): each `-exec`/`-execdir`/`-ok`/`-okdir`
/// command (its `{}` read as a file under each root) and `-delete` as
/// `rm -r` of each root. `xargs` needs nothing here: `go_hard::commands`
/// already reads past its options to what it runs (tests pin it).
fn expanded(command: &str) -> Vec<Vec<String>> {
    let mut out = Vec::new();
    for words in super::go_hard::commands(command) {
        let w: Vec<&str> = words.iter().map(String::as_str).collect();
        let rest = super::go_hard::unwrapped(&w);
        if let Some((&prog, args)) = rest.split_first() {
            if super::go_hard::base(prog) == "find" {
                let roots: Vec<&str> = args
                    .iter()
                    .copied()
                    .take_while(|a| !a.starts_with('-') && !matches!(*a, "!" | "(" | ")"))
                    .collect();
                let roots = if roots.is_empty() { vec!["."] } else { roots };
                if args.contains(&"-delete") {
                    let mut rm = vec!["rm".to_string(), "-r".to_string()];
                    rm.extend(roots.iter().map(|r| r.to_string()));
                    out.push(rm);
                }
                let mut i = 0;
                while i < args.len() {
                    if matches!(args[i], "-exec" | "-execdir" | "-ok" | "-okdir") {
                        let inner: Vec<&str> = args[i + 1..]
                            .iter()
                            .copied()
                            .take_while(|w| !matches!(*w, ";" | "\\;" | "+"))
                            .collect();
                        for root in &roots {
                            // `find` hands `{}` the root itself as well as
                            // what is under it.
                            for found in [
                                root.trim_end_matches('/').to_string(),
                                format!("{}/x", root.trim_end_matches('/')),
                            ] {
                                // The shell reader drops `{}`: what find hands on
                                // goes last when it isn't spelled.
                                let mut cmd: Vec<String> = inner
                                    .iter()
                                    .map(|w| {
                                        if *w == "{}" {
                                            found.clone()
                                        } else {
                                            w.to_string()
                                        }
                                    })
                                    .collect();
                                if !inner.contains(&"{}") {
                                    cmd.push(found.clone());
                                }
                                out.push(cmd);
                            }
                        }
                        i += inner.len() + 1;
                    }
                    i += 1;
                }
            }
        }
        out.push(words);
    }
    out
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

/// Database command-line clients.
const DB_CLIENTS: &[&str] = &[
    "sqlite3", "psql", "mysql", "mongosh", "mongo", "turso", "duckdb",
];

/// SQL written on the line itself (not read from `-f`, a pipe or a file):
/// an argument that starts with a statement or a client's own command
/// (`.tables`, `\\dt`, mongo's `db.`), or the value of `-c`/`--command`/
/// `-e`/`--eval`. A file name holding a keyword (`updates.db`) is not SQL
/// (CTO, 10 Dec).
fn inline_sql(prog: &str, args: &[&str]) -> bool {
    const SQL: &[&str] = &[
        "SELECT", "INSERT", "UPDATE", "DELETE", "DROP", "CREATE", "ALTER", "TRUNCATE", "PRAGMA",
        "WITH", "EXPLAIN",
    ];
    if args
        .iter()
        .any(|a| matches!(*a, "-f" | "--file" | "-init" | ".read") || a.starts_with("--file="))
    {
        return false;
    }
    // Client commands that run a file, a shell or native code are never
    // read, wherever they sit in the text (CTO, 10 Dec).
    if args.iter().any(|a| runs_elsewhere(a)) {
        return false;
    }
    let mongo = matches!(prog, "mongosh" | "mongo");
    let starts = |a: &str| {
        let t = a.trim().trim_matches(['"', '\'']).trim_start();
        let u = t.to_ascii_uppercase();
        let keyword = SQL.iter().any(|k| {
            u.strip_prefix(k).is_some_and(|rest| {
                rest.chars()
                    .next()
                    .is_none_or(|c| c.is_whitespace() || matches!(c, ';' | '(' | '*'))
            })
        });
        // A client command: `.tables`, `.schema users`, `\\dt`, `\\d+ t`.
        let meta = |lead: char| {
            t.strip_prefix(lead).is_some_and(|rest| {
                let name: String = rest.chars().take_while(|c| !c.is_whitespace()).collect();
                !name.is_empty()
                    && name
                        .chars()
                        .all(|c| c.is_ascii_alphabetic() || matches!(c, '+' | '?'))
            })
        };
        keyword || meta('.') || meta('\\') || (mongo && u.starts_with("DB."))
    };
    let mut prev: Option<&str> = None;
    for a in args {
        let flagged = matches!(prev, Some("-c" | "--command" | "-e" | "--eval"))
            || ["--command=", "--eval="].iter().any(|f| a.starts_with(f));
        if flagged || (!a.starts_with('-') && starts(a)) {
            return true;
        }
        prev = Some(a);
    }
    false
}

/// A database client's own command that runs a file, a shell or native
/// code: sqlite's `.read`/`.shell`/`.system`/`.load`/`.once`, psql's
/// `\\i`/`\\ir`/`\\include`/`\\!`/`\\copy … program`, mysql's
/// `source`/`\\.`/`system`/`\\!`/`pager`/`edit`, output piped to a
/// command, mongo's `load(`/`require(`/`run(`/`process.`.
fn runs_elsewhere(text: &str) -> bool {
    let l = text.to_ascii_lowercase();
    let lead = |prefix: &str| {
        l.match_indices(prefix).any(|(i, _)| {
            // At the start or after a separator, and a whole word.
            let after = l[i + prefix.len()..].chars().next();
            let whole = after.is_none_or(|c| !c.is_ascii_alphanumeric() && c != '_');
            // mysql's plain words count only where a statement starts
            // (`SELECT source FROM t` is SQL); a client command anywhere
            // after a space.
            let start = l[..i].trim_end().chars().next_back();
            let placed = if prefix.starts_with(['.', '\\']) {
                l[..i]
                    .chars()
                    .next_back()
                    .is_none_or(|c| c.is_whitespace() || matches!(c, ';' | '"' | '\''))
            } else {
                start.is_none_or(|c| matches!(c, ';' | '"' | '\''))
            };
            whole && placed
        })
    };
    [
        ".read",
        ".shell",
        ".system",
        ".load",
        ".once",
        "\\i",
        "\\ir",
        "\\include",
        "\\!",
        "\\.",
        "source",
        "system",
        // mysql: output to a command, an editor (CTO, 11 Dec).
        "pager",
        "\\p",
        "edit",
        "\\e",
        // psql: edit a function or view in an editor; sqlite: open the
        // result in a spreadsheet app (`.once -x` is `.once` above).
        "\\ef",
        "\\ev",
        ".excel",
    ]
    .iter()
    .any(|p| lead(p))
        // Output piped to a command: psql `\\o |cmd`, `\\g |cmd`, sqlite
        // `.output |cmd`, `.import '|cmd' t`.
        || [
            "\\o", "\\g", "\\gx", "\\w", ".output", ".import", ".once",
        ]
        .iter()
        .any(|p| {
            l.match_indices(p).any(|(i, _)| {
                l[i + p.len()..]
                    .trim_start_matches(|c: char| c.is_whitespace() || matches!(c, '"' | '\''))
                    .starts_with('|')
            })
        })
        // mongosh reaching Node or a shell; sqlite's edit() opens an editor.
        || ["load(", "require(", "run(", "runprogram(", "_runmongoprogram(", "process.", "edit("]
            .iter()
            .any(|p| l.contains(p))
        || (l.contains("\\copy") && l.contains("program"))
}

/// Whether `text` holds `word` followed by whitespace (`DROP\s`).
fn has_word(text: &str, word: &str) -> bool {
    let u = text.to_ascii_uppercase();
    u.match_indices(word).any(|(i, _)| {
        u[i + word.len()..]
            .chars()
            .next()
            .is_some_and(char::is_whitespace)
    })
}

/// Deleting for good what can't come back from anywhere (CTO, 10 Dec):
/// git's discards (uncommitted work, untracked files, a branch, a stash),
/// `rm -r` of a whole working copy, project or agent home (unpushed commits
/// go with it), and a database statement that drops or deletes rows.
fn discards(command: &str, ctx: &Ctx) -> bool {
    use super::go_hard;
    expanded(command).iter().any(|words| {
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
            p if DB_CLIENTS.contains(&p) => args.iter().any(|a| {
                let u = a.to_ascii_uppercase();
                ["DROP", "DELETE", "TRUNCATE"]
                    .iter()
                    .any(|k| has_word(a, k))
                    || u.contains("DELETEMANY")
                    || u.contains("DROPDATABASE")
                    || u.contains(".DROP(")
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
        "switch" => has("-f") || has("--force") || has("--discard-changes"),
        "rm" => has("--force") || short('f'),
        "reflog" => rest.first() == Some(&"expire"),
        "gc" => rest.iter().any(|a| a.starts_with("--prune")),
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
    // The history itself (`rm -rf .git`), and a projects folder, the agents'
    // folder or any folder above one (`~/ShipStudio`, `~/Desktop`, the app's
    // data): CTO, 10 Dec.
    if p.file_name().is_some_and(|n| n == ".git") {
        return true;
    }
    let mut keep: Vec<std::path::PathBuf> = super::go_hard::PROJECT_FOLDERS
        .iter()
        .map(|f| ctx.home.join(f))
        .collect();
    keep.extend(ctx.app_data.iter().map(|d| d.join("agents")));
    keep.push(ctx.own_home.clone());
    if keep.iter().any(|k| k.starts_with(&p)) {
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

/// The step an ask covered, in plain words for "What it did" (Julian, 10
/// Dec: "commands that mean nothing to me"): what the command is for ("Ran
/// the tests", "Took screenshots"); where that's only "ran something", the
/// agent's own description of the call when it gave one, marked "(agent's
/// words)"; else "Ran a step". A line of several steps adds ", and N more
/// steps". The command itself stays one click away, behind the step's chevron.
pub fn plain_step(tool: &str, input: &Value) -> String {
    let command = match input.get("command") {
        Some(Value::String(c)) => c.clone(),
        Some(Value::Array(parts)) => parts
            .iter()
            .filter_map(Value::as_str)
            .collect::<Vec<_>>()
            .join(" "),
        _ => String::new(),
    };
    if command.trim().is_empty() {
        return match tool {
            "Write" | "Edit" | "MultiEdit" | "NotebookEdit" | "apply_patch" => "Edited a file",
            "Read" | "Glob" | "Grep" | "LS" => "Looked through files",
            "WebFetch" | "WebSearch" => "Read the web",
            _ => "Ran a step",
        }
        .to_string();
    }
    // The last part of the line that names a kind of step says what it was
    // for (`cd x && pnpm build`); the shell reader also yields quoted text as
    // words of its own (a commit message), which name nothing and are passed.
    let shown = expanded(&command)
        .iter()
        .rev()
        .map(|words| {
            let w: Vec<&str> = words.iter().map(String::as_str).collect();
            // Past `FOO=1`, `env`, `nohup` and the like to what runs.
            plain_for(super::go_hard::unwrapped(&w))
        })
        .find(|p| *p != GENERIC)
        .unwrap_or(GENERIC);
    // What the command shows wins: the agent's own description is its claim,
    // not a record (CTO, 11 Dec: an agent that read outside text could call
    // anything "Ran the tests"). It names the step only where the command
    // says nothing more specific than running something.
    // Marked as the agent's own words, so the audit line never passes off its
    // claim as what the app saw (CTO, 11 Dec).
    let label = match described(input).filter(|_| VAGUE.contains(&shown)) {
        Some(d) => format!("{d} (agent's words)"),
        None => shown.to_string(),
    };
    // A line that ran several steps says so (CTO, 11 Dec: `pnpm build && rm
    // -rf dist` read only "Built it"), as cards name every part that asks.
    match steps_in(&command).saturating_sub(1) {
        0 => label,
        1 => format!("{label}, and 1 more step"),
        n => format!("{label}, and {n} more steps"),
    }
}

/// How many steps a command line runs: its parts joined by `&&`, `||`, `;`,
/// `&` or a new line (a pipeline is one step), quotes respected, not counting
/// parts that only move about or print (`cd`, `echo`, `true`…). Quoted text
/// (a commit message) and a here-document's text are never parts of their
/// own here, unlike the shell reader's words; `2>&1` and `&>` are redirects.
fn steps_in(command: &str) -> usize {
    let source = super::go_hard::without_heredoc_data(command);
    let mut parts = vec![String::new()];
    let (mut quote, mut chars) = (None::<char>, source.chars().peekable());
    while let Some(c) = chars.next() {
        match (quote, c) {
            (Some(q), c) if c == q => quote = None,
            (Some('"'), '\\') | (None, '\\') => {
                parts.last_mut().unwrap().push(c);
                if let Some(n) = chars.next() {
                    parts.last_mut().unwrap().push(n);
                }
                continue;
            }
            (Some(_), _) => {}
            (None, '\'' | '"') => quote = Some(c),
            (None, ';' | '\n') => {
                parts.push(String::new());
                continue;
            }
            (None, '&')
                if parts.last().unwrap().ends_with(['>', '<']) || chars.peek() == Some(&'>') => {}
            (None, '&' | '|') => {
                let doubled = chars.peek() == Some(&c);
                if doubled {
                    chars.next();
                }
                if doubled || c == '&' {
                    parts.push(String::new());
                } else {
                    parts.last_mut().unwrap().push(c);
                }
                continue;
            }
            _ => {}
        }
        parts.last_mut().unwrap().push(c);
    }
    // A here-document's closing word stays on its own line: not a step.
    let delims: Vec<String> = source
        .split("<<")
        .skip(1)
        .filter(|after| !after.starts_with('<'))
        .filter_map(|after| after.trim_start_matches('-').split_whitespace().next())
        .map(|d| d.replace(['\'', '"', '\\'], ""))
        .collect();
    parts
        .iter()
        .filter(|p| !delims.iter().any(|d| p.trim() == d))
        .filter(|p| {
            // The first word that isn't a `NAME=value` setting, a bracket or
            // a shell keyword (`then x`, `do y`).
            let first = p
                .split_whitespace()
                .map(|w| w.trim_matches(['(', ')', '{', '}']))
                .find(|w| {
                    !w.is_empty()
                        && !SHELL_WORDS.contains(w)
                        && !w.split_once('=').is_some_and(|(k, _)| {
                            !k.is_empty()
                                && k.chars().all(|c| c.is_ascii_alphanumeric() || c == '_')
                        })
                });
            first.is_some_and(|w| !NOT_A_STEP.contains(&super::go_hard::base(w)))
        })
        .count()
}

/// Parts of a line that only move about or print: not steps of their own.
const NOT_A_STEP: &[&str] = &[
    "cd", "pushd", "popd", "true", ":", "echo", "printf", "sleep", "export", "set",
];

/// The shell's own words around a step, passed over to the step itself.
const SHELL_WORDS: &[&str] = &["then", "do", "else", "done", "fi", "esac", "!"];

/// The "What it did" line for a covered step and the call kept behind its
/// chevron: what `mcp::decide` writes (`work::on_step_exact`). `fallback`: the
/// call in one line, for a tool with no command of its own.
pub fn step_line(tool: &str, input: &Value, fallback: impl FnOnce() -> String) -> (String, String) {
    let label = format!("{LINE} · {}", plain_step(tool, input));
    let exact = super::work::detail::exact_of(tool, Some(input)).unwrap_or_else(fallback);
    (label, exact)
}

/// What `plain_for` says when it can't tell what a command was for.
const GENERIC: &str = "Ran a step";

/// Labels that say only that something ran: the agent's description may name it.
const VAGUE: &[&str] = &[GENERIC, "Ran a project task", "Ran a script"];

/// The agent's own description of the call (Claude Code's `description`),
/// on one line, at most 80 characters, capitalised.
fn described(input: &Value) -> Option<String> {
    let d = input
        .get("description")
        .and_then(Value::as_str)
        .map(|d| d.split_whitespace().collect::<Vec<_>>().join(" "))
        .filter(|d| !d.is_empty())?;
    let d: String = d.chars().take(80).collect();
    let mut chars = d.chars();
    let first = chars.next()?;
    Some(first.to_uppercase().collect::<String>() + chars.as_str())
}

fn plain_for(w: &[&str]) -> &'static str {
    let Some((&prog, args)) = w.split_first() else {
        return "Ran a step";
    };
    let prog = super::go_hard::base(prog);
    let has = |word: &str| args.iter().any(|a| a.contains(word));
    let first = args.first().copied().unwrap_or("");
    match prog {
        "git" => match first {
            "commit" => "Saved it locally",
            "add" => "Got the changes ready to save",
            "status" | "diff" | "log" | "show" => "Looked at the changes",
            "checkout" | "switch" | "branch" => "Switched branches",
            "stash" => "Set changes aside",
            _ => "Worked with the project’s history",
        },
        "npm" | "pnpm" | "yarn" | "bun" | "npx" | "cargo" | "make" | "go" | "deno" => {
            if has("test") || has("vitest") || has("jest") {
                "Ran the tests"
            } else if has("lint") || has("clippy") || has("tsc") || has("check") {
                "Checked the code"
            } else if has("install") || first == "add" || first == "i" {
                "Installed what it needs"
            } else if has("build") || has("bundle") {
                "Built it"
            } else if has("dev") || has("start") || has("serve") || has("preview") {
                "Started it to look at"
            } else if has("harness") || has("capture") || has("screenshot") {
                "Took screenshots"
            } else {
                "Ran a project task"
            }
        }
        "vitest" | "jest" | "pytest" | "mocha" => "Ran the tests",
        "tsc" | "eslint" | "prettier" | "rustfmt" | "ruff" => "Checked the code",
        "screencapture" => "Took screenshots",
        "node" | "python" | "python3" | "ruby" | "bash" | "sh" | "zsh" | "tsx" | "ts-node" => {
            if has("capture") || has("screenshot") || has("shoot") {
                "Took screenshots"
            } else if has("test") {
                "Ran the tests"
            } else {
                "Ran a script"
            }
        }
        "mkdir" | "cp" | "mv" | "touch" | "ln" => "Arranged files",
        "cat" | "head" | "tail" | "less" | "ls" | "find" | "grep" | "rg" | "wc" | "sed" | "awk"
        | "jq" | "sort" | "uniq" | "diff" => "Looked through files",
        "open" => "Opened it",
        _ => "Ran a step",
    }
}

#[cfg(test)]
#[path = "task_grant_tests.rs"]
mod tests;

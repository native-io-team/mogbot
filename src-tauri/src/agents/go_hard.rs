//! "Go hard": allow by default, with a short, explicit list that still asks.
//!
//! At "Go hard" the user has said "do what I asked without asking me at every
//! step", like Claude Code's own "do anything" mode. So the question here is
//! the opposite of `autoallow`'s: not "can this be vouched for?" but "is this
//! on the list of things that act as the user, outside this Mac, or on the
//! Mac itself?". Anything not on the list runs: local git, builds, installs,
//! dev servers, backgrounding, copying `.env` files between the
//! user's projects, network reads, localhost requests, file work in the home.
//!
//! **Still asks** ([`asks`]):
//! - `git push` of any kind (force, deleting a remote branch), `git send-email`
//! - `gh` acting as the user: pr/issue/release/repo/gist/workflow/secret
//!   writes, `gh api` with a write method or fields
//! - `npm`/`pnpm`/`yarn`/`bun` publish (and unpublish, deprecate, dist-tag, owner)
//! - deploys: `vercel` (bare, `deploy`, `--prod`, promote, alias…),
//!   `netlify deploy --prod`, `fly deploy`, `firebase deploy`, `wrangler
//!   deploy|publish`, and the rest in [`program`]
//! - sending messages: `mail`, `sendmail`, `osascript` naming Mail/Messages or
//!   send, and the chat CLIs in [`MESSENGERS`]
//! - Stripe in live mode, except reads
//! - `curl`/`wget`/`http` that write (a write method, or a body) to a host
//!   other than this Mac
//! - `pkill`, `killall` and `pgrep … | xargs kill`: other agents' engines match
//!   by name or command line; kill by port or PID instead
//! - `sudo`/`su`/`doas`; `rm -r` outside the user's projects, the agents'
//!   homes and temporary folders (and always of the home, `~/Library`, `/`)
//! - writes to `~/.ssh`, shell profiles, launch agents, credential stores, the
//!   app's own data (another agent's home); `crontab`, `security`, `launchctl`,
//!   disk and system tools; `defaults write` / `delete` / `import`
//! - reading the app's own data, except that an admin (the Chief) reads the
//!   agents folder (every agent's home) and an agent its own home; listing
//!   it (`ls`) shows only names and runs
//! - connector tools whose name sends, publishes, pushes, uploads, spends or
//!   deletes (send, post, push, upload, pay, delete…); records in the user's
//!   own tools (create, update) run. On a code host or a database
//!   (`github`, `gitlab`, `bitbucket`, `supabase`, `postgres`, `neon`,
//!   `planetscale`, `mysql`) every write asks: pushing files, creating or
//!   updating a file, a branch, a pull request, a release or a tag, and
//!   running SQL. Reads (`get_…`, `list_…`, `search_…`) run
//! - a network request with a secret in its address, query or headers
//!   (`egress`): `curl`, `wget`, `http`, `gh api`, `git` remotes, WebFetch,
//!   WebSearch; requests to this Mac are exempt
//!
//! Wrappers are judged by what they run: `env`, `xargs`, `timeout`, `eval`,
//! `find -exec` / `-execdir` / `-ok` (and `find -delete` like `rm -r`), and
//! the quoted text of `bash -c` and the like.
//!
//! **After outside content** (`exposure`: the turn fetched a page, searched,
//! read issue comments, mail or chat): the same, plus moving data to another
//! host ([`sends_off_mac`]: `ssh`, `scp`, `rsync host:`, `nc`…) and packages
//! new to the project (`autoallow::after_outside_asks`). Network reads,
//! builds, project installs and here-document scripts still run.
//!
//! **Outside text** (a turn answering a routine's items): the same, plus any
//! network write (even to localhost) and running a package fetched by name
//! (`npx pkg`, `npm i pkg`, `pip install`, `curl … | sh`). Local work and
//! reading stay allowed: reading a page is the job.
//!
//! Parsing is deliberately forgiving: a command line is split into every
//! command it runs, including those inside quotes (`bash -c "…"`), and each
//! is checked against the list. Quoted words given to `echo` / `printf` or
//! kept in a variable are still split into commands, but their `<` and `>`
//! are text, not redirects (HTML is not a write into `/head`), unless the
//! line hands text to a shell (`| sh`, `eval`, `bash -c`); `$(…)` inside
//! them runs. A here-document's body is data unless a
//! shell (or `ssh`, `osascript`) runs it, or it is a script that starts
//! processes, whose strings are then checked. Something it can't read runs, because "Go
//! hard" is allow-by-default; the list is what has to be right.

use serde_json::Value;
use std::path::{Path, PathBuf};

use super::autoallow::Ctx;
use super::paths::{self, name_is, same, under, Anchor};

/// Whether a call still asks at "Go hard". `outside`: the turn answers
/// outside text.
pub fn asks(tool: &str, input: &Value, ctx: &Ctx, outside: bool) -> bool {
    let field = |k: &str| input.get(k).and_then(Value::as_str).unwrap_or("").trim();
    // PowerShell escapes with a backtick, never `\`: read its `\` as the
    // path separator it is, so `Microsoft.PowerShell.Management\Remove-Item`
    // and `C:\Users\…` keep their names (CTO, 3 Dec).
    let ps_command = (tool == "PowerShell").then(|| powershell_text(field("command")));
    let command = ps_command.as_deref().unwrap_or_else(|| field("command"));
    // Sending data to a host this turn hasn't sent to yet asks once
    // (`data_out`); "Unleashed" sends what the user asked for.
    if !ctx.full_send
        && matches!(tool, "Bash" | "PowerShell" | "Monitor")
        && !super::data_out::new_hosts(command, &ctx.data_hosts).is_empty()
    {
        return true;
    }
    match tool {
        "Bash" => command_asks(field("command"), ctx, outside),
        "Write" | "Edit" | "MultiEdit" => write_asks(field("file_path"), ctx, outside),
        "NotebookEdit" => write_asks(field("notebook_path"), ctx, outside),
        "Read" | "Glob" | "Grep" | "LS" => {
            let raw = if field("file_path").is_empty() {
                field("path")
            } else {
                field("file_path")
            };
            !raw.is_empty() && resolve(raw, ctx).is_some_and(|p| secret_to_read(&p, ctx))
        }
        // A page or a search that would carry a secret off this Mac.
        "WebFetch" => super::egress::carries_secret(field("url"), &ctx.secrets),
        "WebSearch" | "web_search" => super::egress::holds_secret(field("query"), &ctx.secrets),
        t if t.starts_with(super::browser_gate::SERVER) => false,
        t if t.starts_with("mcp__") => {
            if ctx.full_send {
                connector_floor(t)
            } else {
                connector_asks(t, outside)
            }
        }
        // claude.ai artifacts: reading runs; publishing, commenting or writing
        // rows acts as the user on claude.ai, so it asks (at "Full send" only
        // deleting one does, as for connectors).
        t if super::autoallow::artifact_read(t, input) == Some(false) => {
            !ctx.full_send || field("action") == "delete"
        }
        t if super::autoallow::artifact_read(t, input) == Some(true) => false,
        // Claude Code's PowerShell tool (Windows): the shell's rules, which
        // read PowerShell's cmdlets too (`powershell_asks`).
        "PowerShell" => {
            powershell_computed_call(command)
                || command_asks(&powershell_without_property_reads(command), ctx, outside)
        }
        // Claude Code's Monitor runs a shell command in the background.
        "Monitor" => command_asks(field("command"), ctx, outside),
        // The engines' own tools that only work inside the turn (todo lists,
        // tasks, plans, loading a skill) run. Any other tool name asks: a tool
        // this list has never heard of (Claude Code's PowerShell was one) is
        // never let through unread.
        t => !known_local_tool(t),
    }
}

/// The engines' own tools that act only inside the turn or on this Mac's
/// own scheduling: no shell, no files outside the turn, nothing sent.
const LOCAL_TOOLS: &[&str] = &[
    "TodoWrite",
    "TodoRead",
    "Task",
    "Agent",
    "TaskCreate",
    "TaskGet",
    "TaskList",
    "TaskUpdate",
    "TaskStop",
    "TaskOutput",
    "Skill",
    "SlashCommand",
    "ExitPlanMode",
    "EnterPlanMode",
    "AskUserQuestion",
    "ToolSearch",
    "BashOutput",
    "KillShell",
    "KillBash",
    "NotebookRead",
    "ListMcpResourcesTool",
    "ReadMcpResourceTool",
    "view_image",
    "update_plan",
];

/// Whether `tool` is one of the engines' own in-turn tools ([`LOCAL_TOOLS`]).
pub fn known_local_tool(tool: &str) -> bool {
    LOCAL_TOOLS.contains(&tool)
}

/// The one thing "Unleashed" still asks for: spending or moving money.
/// Payment APIs written to by a command (`curl -d … api.stripe.com`, the
/// `stripe` CLI changing anything), and connector tools whose name says they
/// pay, charge, buy, refund or move money. The browser's money clicks are the
/// browser gate's (`browser_gate::final_submit`).
pub fn spends(tool: &str, input: &Value) -> bool {
    let field = |k: &str| input.get(k).and_then(Value::as_str).unwrap_or("");
    match tool {
        "Bash" | "Monitor" => command_spends(field("command")),
        "PowerShell" => command_spends(field("command")) || powershell_spends(field("command")),
        t if t.starts_with(super::browser_gate::SERVER) => false,
        t if t.starts_with("mcp__") => connector_spends(t),
        _ => false,
    }
}

/// What "Unleashed" asks: spending money ([`spends`]), and a tool name
/// nothing here knows, failing closed as "Go hard" does ([`asks`]).
pub fn full_send_asks(tool: &str, input: &Value) -> bool {
    spends(tool, input) || unknown_tool(tool, input)
}

/// A tool none of the rules here reads: not the shells, files, web,
/// connectors, the browser, artifacts or the engines' in-turn tools.
pub fn unknown_tool(tool: &str, input: &Value) -> bool {
    !(matches!(
        tool,
        "Bash"
            | "PowerShell"
            | "Monitor"
            | "Read"
            | "Write"
            | "Edit"
            | "MultiEdit"
            | "NotebookEdit"
            | "Glob"
            | "Grep"
            | "LS"
            | "WebFetch"
            | "WebSearch"
            | "web_search"
    ) || tool.starts_with("mcp__")
        || super::autoallow::artifact_read(tool, input).is_some()
        || known_local_tool(tool))
}

const MONEY_TOOL_WORDS: &[&str] = &[
    "pay",
    "payment",
    "payout",
    "charge",
    "purchase",
    "buy",
    "checkout",
    "refund",
    "transfer",
    "withdraw",
    "donate",
    "subscribe",
    "order",
];
const READ_TOOL_WORDS: &[&str] = &[
    "get", "list", "search", "retrieve", "read", "find", "show", "view",
];

fn connector_spends(tool: &str) -> bool {
    let name = tool
        .rsplit("__")
        .next()
        .unwrap_or(tool)
        .to_ascii_lowercase();
    let words: Vec<&str> = name
        .split(|c: char| !c.is_ascii_alphanumeric())
        .filter(|w| !w.is_empty())
        .collect();
    if words.first().is_some_and(|w| READ_TOOL_WORDS.contains(w)) {
        return false;
    }
    words.iter().any(|w| {
        MONEY_TOOL_WORDS
            .iter()
            .any(|m| *w == *m || w.strip_suffix('s') == Some(m))
    })
}

fn command_spends(command: &str) -> bool {
    command
        .split(['\n', ';', '|', '&'])
        .map(|seg| seg.split_whitespace().collect::<Vec<_>>())
        .any(|ws| {
            let Some(prog) = ws.first().map(|p| p.rsplit('/').next().unwrap_or(p)) else {
                return false;
            };
            let args = &ws[1..];
            match prog {
                "stripe" => args.iter().any(|a| {
                    matches!(
                        *a,
                        "create"
                            | "update"
                            | "post"
                            | "delete"
                            | "pay"
                            | "capture"
                            | "confirm"
                            | "refunds"
                            | "payouts"
                            | "transfers"
                            | "charges"
                    )
                }),
                "curl" | "wget" | "http" | "https" | "xh" | "xhs" => {
                    let writes = args.iter().any(|a| {
                        a.starts_with("-d")
                            || a.starts_with("--data")
                            || *a == "-F"
                            || a.starts_with("--form")
                            || a.eq_ignore_ascii_case("POST")
                            || a.eq_ignore_ascii_case("-XPOST")
                            || *a == "--json"
                            || matches!(prog, "http" | "https" | "xh" | "xhs") && a.contains('=')
                    });
                    writes && args.iter().any(|a| pay_api(a.trim_matches(['\'', '"'])))
                }
                _ => false,
            }
        })
}

/// What no rule remembered from chat ever covers (`remember`), whatever it
/// says: commands and file work on Go hard's own ask list (pushing,
/// publishing, deploys, sending, `sudo`, deleting outside the work folders,
/// credentials and system files), every action in the user's browser, and
/// connector tools that send or post as the user, pay, push, delete or touch
/// credentials: every connector call Go hard asks for, plus credentials,
/// payouts and wipes. What is left for a remembered rule is what the lower
/// levels ask for, such as updating the user's own records ("upsert social
/// posts").
pub fn floor(tool: &str, input: &Value, ctx: &Ctx) -> bool {
    match tool {
        t if t.starts_with(super::browser_gate::SERVER) => true,
        t if t.starts_with("mcp__") => remembered_floor(t),
        _ => asks(tool, input, ctx, false),
    }
}

/* ------------------------------------------------------------ paths */

pub(super) fn resolve(raw: &str, ctx: &Ctx) -> Option<PathBuf> {
    let home = ctx.home.to_string_lossy().to_string();
    let raw = raw.replace("${HOME}", &home).replace("$HOME", &home);
    if raw.contains('$') {
        return None;
    }
    let p = if raw == "~" {
        ctx.home.clone()
    } else if let Some(rest) = paths::home_rest(&raw) {
        ctx.home.join(rest)
    } else if raw.starts_with('~') {
        return None;
    } else {
        match paths::anchor(&raw) {
            Anchor::Absolute(p) => p,
            Anchor::Relative => ctx.cwd.join(&raw),
            // A share, a drive-relative or driveless Windows path.
            Anchor::Unknown => return None,
        }
    };
    Some(normalise(&p))
}

fn normalise(p: &Path) -> PathBuf {
    let mut out = PathBuf::new();
    for c in p.components() {
        match c {
            std::path::Component::ParentDir => {
                out.pop();
            }
            std::path::Component::CurDir => {}
            other => out.push(other),
        }
    }
    out
}

/// Keychains, `~/.ssh`, `~/.gnupg` and the like, and the app's own data
/// other than this agent's home: never read or written without a card.
fn credential_store(p: &Path, ctx: &Ctx) -> bool {
    if under(p, &ctx.own_home) {
        return false;
    }
    const STORES: &[&str] = &[
        "Library/Keychains",
        ".ssh",
        ".gnupg",
        ".password-store",
        "Library/Cookies",
        "Library/Application Support/com.apple.TCC",
        "Library/Application Support/1Password",
        // Windows: Credential Manager, DPAPI keys, the vaults, 1Password.
        "AppData/Roaming/Microsoft/Credentials",
        "AppData/Local/Microsoft/Credentials",
        "AppData/Roaming/Microsoft/Protect",
        "AppData/Roaming/Microsoft/Vault",
        "AppData/Local/Microsoft/Vault",
        "AppData/Local/1Password",
    ];
    STORES.iter().any(|s| under(p, &ctx.home.join(s)))
        || ctx.app_data.iter().any(|d| under(p, d))
        || under(p, Path::new("/Library/Keychains"))
}

/// Files in the agents folder that name accounts and connections: read
/// only with a card, whoever asks.
const TEAM_PRIVATE: &[&str] = &["wallet.json", "connections.json"];

/// The team's own files, which every agent reads without a card at "Go
/// hard" and "Full send": every agent's home (`CLAUDE.md`, its chat log,
/// what it did, the files it made) and the team's registry. No secret lives
/// there (they are in the Keychain; the bridge and Remote Access tokens sit
/// beside it in the app's data, and still ask), and using what the team made
/// is the job. The account files ([`TEAM_PRIVATE`]) and anything named like
/// a secret (`.env`, a key, "token", "password"…) still ask. Writing another
/// agent's files still asks ([`protected`]); copying out of them into its own
/// home or a project doesn't.
fn team_file(p: &Path, ctx: &Ctx) -> bool {
    ctx.app_data.iter().any(|d| {
        let root = d.join("agents");
        under(p, &root)
            && !super::autoallow::sensitive_name(p)
            && !(p.components().count() == root.components().count() + 1
                && p.file_name()
                    .is_some_and(|n| TEAM_PRIVATE.iter().any(|t| name_is(n, t))))
    })
}

/// Reading here asks: a credential store, but not the team's own files.
fn secret_to_read(p: &Path, ctx: &Ctx) -> bool {
    credential_store(p, ctx) && !team_file(p, ctx)
}

/// Writing here changes what runs next, or who can get in. `outside`: the
/// turn answers outside text, which may not change its own instructions.
fn protected(p: &Path, ctx: &Ctx, outside: bool) -> bool {
    const PROFILES: &[&str] = &[
        ".zshrc",
        ".zshenv",
        ".zprofile",
        ".zlogin",
        ".zlogout",
        ".bashrc",
        ".bash_profile",
        ".bash_login",
        ".profile",
        ".config/fish",
        ".oh-my-zsh",
        "Library/LaunchAgents",
        "Library/LaunchDaemons",
        // Windows: what runs at sign-in, and every PowerShell session.
        "AppData/Roaming/Microsoft/Windows/Start Menu/Programs/Startup",
        "Documents/PowerShell",
        "Documents/WindowsPowerShell",
        // Git's and ssh's own settings run programs later (an alias, a
        // hook path, ProxyCommand) (CTO round 5, 3 Dec).
        ".gitconfig",
        ".config/git",
        ".ssh/config",
        // Cargo's and npm's own settings run programs too (a `runner`, a
        // `rustc-wrapper`, npm's `script-shell`, yarn's `yarnPath`).
        // Reading any of these runs; writing asks.
        ".cargo/config",
        ".cargo/config.toml",
        ".npmrc",
        ".yarnrc",
        ".yarnrc.yml",
    ];
    if credential_store(p, ctx) || PROFILES.iter().any(|s| under(p, &ctx.home.join(s))) {
        return true;
    }
    if git_runs(p) {
        return true;
    }
    if own_files(p, ctx, outside) {
        return true;
    }
    // Outside the home and temporary folders: the computer's own files.
    !under(p, &ctx.home) && !in_temp(p) && !p.starts_with("/dev")
}

/// Any repository's hooks and config, a project's own included: git runs
/// them on the next commit or fetch (CTO round 5, 3 Dec). Read from the
/// path as written too, so a relative `.git/hooks/x` counts wherever it is.
fn git_runs(p: &Path) -> bool {
    let parts: Vec<String> = p
        .components()
        .map(|c| c.as_os_str().to_string_lossy().to_lowercase())
        .collect();
    parts
        .windows(2)
        .any(|w| w[0] == ".git" && (w[1] == "hooks" || w[1] == "config"))
}

/// [`protected`], less "outside the home": what a path only guessed at
/// (relative, with the shell's folder not known for sure) is held to. A
/// guess that lands outside the home is likelier wrong than the Mac's own
/// files, but one that lands in a credential store or the app's data (`cd
/// .. && cat ../bridge.json` from the agent's home) is judged as there.
fn guarded(p: &Path, ctx: &Ctx, outside: bool) -> bool {
    protected(p, ctx, outside) && (under(p, &ctx.home) || in_temp(p))
}

/// The app's own files in the agent's home ([`protected`]).
fn own_files(p: &Path, ctx: &Ctx, outside: bool) -> bool {
    // The app's own files in the agent's home: its log always, and its
    // instructions in a turn answering outside text. Its own turn keeps its
    // memory however it edits the file: observed, a `sed -i` saving the
    // owner's new rule raised a card at Full send, went unanswered, and the
    // agent told them it couldn't save it.
    if p.parent().is_some_and(|d| same(d, &ctx.own_home)) {
        if let Some(n) = p.file_name().and_then(|n| n.to_str()) {
            let n = n.to_lowercase();
            if n.ends_with(".jsonl") || outside && matches!(n.as_str(), "claude.md" | "agents.md") {
                return true;
            }
        }
    }
    false
}

fn write_asks(raw: &str, ctx: &Ctx, outside: bool) -> bool {
    match resolve(raw, ctx) {
        Some(p) => protected(&p, ctx, outside),
        None => true,
    }
}

fn in_temp(p: &Path) -> bool {
    let mut roots = vec![
        PathBuf::from("/tmp"),
        PathBuf::from("/private/tmp"),
        PathBuf::from("/var/folders"),
        PathBuf::from("/private/var/folders"),
    ];
    roots.push(paths::plain(std::env::temp_dir()));
    roots.iter().any(|r| under(p, r) && !same(p, r))
}

/// Folders people keep projects in, below the home.
const PROJECT_FOLDERS: &[&str] = &[
    "ShipStudio",
    "Projects",
    "Desktop/Projects",
    "Documents/Projects",
    "Developer",
    "Code",
    "code",
    "src",
    "dev",
    "repos",
    "git",
    "work",
    "Sites",
];

/// Where `rm -r` runs without a card: the user's projects, the agents' homes
/// and copies, temporary folders, below the turn's working folder.
fn deletable(p: &Path, ctx: &Ctx) -> bool {
    if in_temp(p) {
        return true;
    }
    let lib = ctx.home.join("Library");
    // Windows' counterpart: settings, caches and every app's data.
    let app_data_dir = ctx.home.join("AppData");
    let lib_like = |p: &Path| under(p, &lib) || under(p, &app_data_dir);
    let agents = ctx.app_data.iter().map(|d| d.join("agents"));
    let mut roots: Vec<PathBuf> = ctx.scratch.clone();
    roots.push(ctx.own_home.clone());
    roots.extend(agents);
    roots.extend(PROJECT_FOLDERS.iter().map(|f| ctx.home.join(f)));
    if let Ok(r) = crate::utils::projects_root() {
        roots.push(r);
    }
    if under(&ctx.cwd, &ctx.home) && !same(&ctx.cwd, &ctx.home) && !lib_like(&ctx.cwd) {
        roots.push(ctx.cwd.clone());
        // The folder the working copy sits in (`../fix-268` beside it).
        if let Some(repo) = repo_of(&ctx.cwd) {
            if let Some(parent) = repo.parent() {
                if under(parent, &ctx.home) && !same(parent, &ctx.home) {
                    roots.push(parent.to_path_buf());
                }
            }
        }
    }
    if roots.iter().any(|r| under(p, r) && !same(p, r)) {
        return true;
    }
    // Inside a git working copy below the home (not the home, not ~/Library
    // or Windows' AppData).
    under(p, &ctx.home)
        && !lib_like(p)
        && repo_of(p).is_some_and(|r| !same(&r, &ctx.home) && under(&r, &ctx.home))
}

/// The working copy `p` is in: the nearest ancestor (or itself) with `.git`.
fn repo_of(p: &Path) -> Option<PathBuf> {
    p.ancestors()
        .find(|a| a.join(".git").exists())
        .map(Path::to_path_buf)
}

/* ------------------------------------------------------------ lexing */

/// Every simple command in a command line, as its words. Quoted text is also
/// split as commands of its own (`bash -c "git push"`), and so is what
/// follows `$(` or a backtick.
pub(super) fn commands(src: &str) -> Vec<Vec<String>> {
    let mut out = Vec::new();
    lex_into(
        &without_case_patterns(&without_heredoc_data(&ansi_c_quoted(src))),
        &mut out,
        0,
        Text::Shell,
    );
    out
}

/// `src` with the pattern lists of its `case … in … esac` statements taken
/// out (each `pattern)` becomes `;`), so what is left is the commands the
/// statement can run. A pattern is matched, never run, and its `|` is "or",
/// not a pipe: `case "$s" in success*|failure*|error*) break;; esac` read
/// `failure*` as a program named by a glob and asked (observed in real
/// chats, Dec 2026: five cards for a loop that only waited on a build's
/// status). Only a pattern of plain words and globs is taken out: one
/// holding `$`, a backtick or anything else the shell would fill in or run
/// leaves the whole line as written, which asks as before. So does anything
/// this can't follow (no `in`, no `)`, an `esac` that never comes). Quoted
/// text is copied as it is.
fn without_case_patterns(src: &str) -> String {
    if !src.contains("esac") {
        return src.to_string();
    }
    let chars: Vec<char> = src.chars().collect();
    let word_char = |c: char| c.is_ascii_alphanumeric() || c == '_';
    // The unquoted word starting at `i`, when `i` starts one.
    let word_at = |i: usize| -> Option<String> {
        if i > 0
            && !(chars[i - 1].is_whitespace()
                || matches!(chars[i - 1], ';' | '&' | '|' | '(' | '{'))
        {
            return None;
        }
        let w: String = chars[i..].iter().take_while(|c| word_char(**c)).collect();
        let end = i + w.len();
        let closed = chars
            .get(end)
            .is_none_or(|c| c.is_whitespace() || matches!(c, ';' | '&' | '|' | ')'));
        (!w.is_empty() && closed).then_some(w)
    };
    // Whether a command starts at `i`: the line's start, after a separator,
    // or after a keyword that takes a command.
    let starts_command = |i: usize| -> bool {
        let before: String = chars[..i].iter().collect();
        let before = before.trim_end();
        before.is_empty()
            || before.ends_with([';', '&', '|', '(', '{', '\n'])
            || ["do", "then", "else"].iter().any(|k| {
                before.strip_suffix(k).is_some_and(|rest| {
                    rest.is_empty() || rest.ends_with(|c: char| c.is_whitespace() || c == ';')
                })
            })
    };
    // Open statements: the paren depth each began at.
    let mut open: Vec<usize> = Vec::new();
    // `case` seen at this paren depth, its `in` not yet.
    let mut pending: Vec<usize> = Vec::new();
    let mut paren = 0usize;
    let mut want_pattern = false;
    let mut out = String::with_capacity(src.len());
    let mut i = 0;
    while i < chars.len() {
        let c = chars[i];
        if want_pattern {
            if c.is_whitespace() {
                out.push(c);
                i += 1;
                continue;
            }
            if word_at(i).as_deref() == Some("esac") {
                want_pattern = false;
                continue;
            }
            // The pattern list, up to its `)`.
            let from = if c == '(' { i + 1 } else { i };
            let Some(len) = chars[from..].iter().position(|&c| c == ')') else {
                return src.to_string();
            };
            let plain = chars[from..from + len].iter().all(|&c| {
                c.is_ascii_alphanumeric()
                    || matches!(
                        c,
                        ' ' | '\t'
                            | '_'
                            | '-'
                            | '.'
                            | '*'
                            | '?'
                            | '|'
                            | '['
                            | ']'
                            | '"'
                            | '\''
                            | ':'
                            | '/'
                            | '+'
                            | '='
                            | '@'
                            | '%'
                            | ','
                            | '^'
                            | '!'
                            | '~'
                            | '#'
                    )
            });
            if !plain || len == 0 {
                return src.to_string();
            }
            out.push(';');
            i = from + len + 1;
            want_pattern = false;
            continue;
        }
        match c {
            '\\' => {
                out.push(c);
                if let Some(&n) = chars.get(i + 1) {
                    out.push(n);
                }
                i += 2;
                continue;
            }
            '\'' | '"' => {
                let end = quote_end(&chars, i).min(chars.len() - 1);
                out.extend(&chars[i..=end]);
                i = end + 1;
                continue;
            }
            '(' => paren += 1,
            ')' => paren = paren.saturating_sub(1),
            ';' if open.last() == Some(&paren) && chars.get(i + 1) == Some(&';') => {
                // `;;` and `;;&` end a branch: a pattern list follows.
                out.push_str(";;");
                i += 2;
                if chars.get(i) == Some(&'&') {
                    out.push('&');
                    i += 1;
                }
                want_pattern = true;
                continue;
            }
            ';' if open.last() == Some(&paren) && chars.get(i + 1) == Some(&'&') => {
                out.push_str(";&");
                i += 2;
                want_pattern = true;
                continue;
            }
            _ => {}
        }
        if let Some(w) = word_at(i) {
            match w.as_str() {
                "case" if starts_command(i) => pending.push(paren),
                "in" if pending.last() == Some(&paren) => {
                    pending.pop();
                    open.push(paren);
                    out.push_str("in");
                    i += 2;
                    want_pattern = true;
                    continue;
                }
                "esac" if open.last() == Some(&paren) => {
                    open.pop();
                }
                _ => {}
            }
            out.push_str(&w);
            i += w.len();
            continue;
        }
        out.push(c);
        i += 1;
    }
    // A statement left open is one this didn't follow.
    if !open.is_empty() || !pending.is_empty() || want_pattern {
        return src.to_string();
    }
    out
}

/// `src` with each `$'…'` (bash's and zsh's quoting with escapes) written as
/// the plain quoted word it makes, and `$"…"` as `"…"`. Found in review
/// (2026-11-08): `git $'push'` lexed as `git $push` and ran without a card,
/// and `echo $'a\'' > ~/.zshrc` hid its redirect inside a quote that never
/// closed. Text already in quotes is copied as it is.
fn ansi_c_quoted(src: &str) -> String {
    if !src.contains("$'") && !src.contains("$\"") {
        return src.to_string();
    }
    let chars: Vec<char> = src.chars().collect();
    let mut out = String::with_capacity(src.len());
    let mut i = 0;
    while i < chars.len() {
        match chars[i] {
            '\\' if i + 1 < chars.len() => {
                out.push(chars[i]);
                out.push(chars[i + 1]);
                i += 2;
            }
            '$' if chars.get(i + 1) == Some(&'"') => i += 1,
            '$' if chars.get(i + 1) == Some(&'\'') => {
                let (text, end) = ansi_c_text(&chars, i + 2);
                if text.contains('\'') {
                    out.push('"');
                    for c in text.chars() {
                        if matches!(c, '"' | '\\' | '$' | '`') {
                            out.push('\\');
                        }
                        out.push(c);
                    }
                    out.push('"');
                } else {
                    out.push('\'');
                    out.push_str(&text);
                    out.push('\'');
                }
                i = end + 1;
            }
            '\'' | '"' => {
                let end = quote_end(&chars, i).min(chars.len() - 1);
                out.extend(&chars[i..=end]);
                i = end + 1;
            }
            c => {
                out.push(c);
                i += 1;
            }
        }
    }
    out
}

/// The text of a `$'…'` whose first character is at `start`, and the index
/// of its closing quote (or the last index).
fn ansi_c_text(chars: &[char], start: usize) -> (String, usize) {
    let mut out = String::new();
    let mut j = start;
    let radix = |chars: &[char], from: usize, max: usize, radix: u32| {
        let digits: String = chars[from..]
            .iter()
            .take(max)
            .take_while(|c| c.is_digit(radix))
            .collect();
        let n = digits.chars().count();
        (
            u32::from_str_radix(&digits, radix)
                .ok()
                .and_then(char::from_u32),
            n,
        )
    };
    while j < chars.len() {
        match chars[j] {
            '\'' => return (out, j),
            '\\' if j + 1 < chars.len() => {
                let e = chars[j + 1];
                j += 2;
                let simple = match e {
                    'a' => Some('\x07'),
                    'b' => Some('\x08'),
                    'e' | 'E' => Some('\x1b'),
                    'f' => Some('\x0c'),
                    'n' => Some('\n'),
                    'r' => Some('\r'),
                    't' => Some('\t'),
                    'v' => Some('\x0b'),
                    '\\' | '\'' | '"' | '?' => Some(e),
                    _ => None,
                };
                if let Some(c) = simple {
                    out.push(c);
                    continue;
                }
                let (c, used) = match e {
                    'x' => radix(chars, j, 2, 16),
                    'u' => radix(chars, j, 4, 16),
                    'U' => radix(chars, j, 8, 16),
                    '0'..='7' => {
                        let (c, n) = radix(chars, j - 1, 3, 8);
                        (c, n.saturating_sub(1))
                    }
                    'c' => (
                        chars
                            .get(j)
                            .map(|c| char::from((c.to_ascii_uppercase() as u8) ^ 0x40)),
                        1,
                    ),
                    _ => (None, 0),
                };
                match c {
                    Some(c) if used > 0 || e.is_ascii_digit() => {
                        out.push(c);
                        j += used;
                    }
                    _ => {
                        out.push('\\');
                        out.push(e);
                    }
                }
            }
            c => {
                out.push(c);
                j += 1;
            }
        }
    }
    (out, chars.len().saturating_sub(1))
}

/// How a piece of text is read by [`lex_into`].
#[derive(Clone, Copy, PartialEq)]
enum Text {
    /// A shell (or a program that runs it as code) reads it: `>` and `<`
    /// redirect.
    Shell,
    /// Words handed to `echo` / `printf` or kept in a variable: still split
    /// into commands (`X='git push'; $X` runs `git push`), but `<` and `>`
    /// are characters, not redirects. A shell never parses a variable's
    /// value or `echo`'s output for redirects, so `</head>` there is HTML,
    /// not a write into `/head`. Observed (2026-11-08): at "Full send",
    /// `echo "<style>$(cat a.css)</style></head>"` building a local page
    /// raised a card on every render, as a write outside the home.
    Data,
}

/// Programs whose quoted arguments are data, not code.
const DATA_TAKERS: &[&str] = &["echo", "printf"];

/// Builtins that set a variable (`export X='…'`).
const SETTERS: &[&str] = &["export", "local", "declare", "readonly", "typeset"];

/// The end of the quote opening at `open` (its index, or the text's
/// length): in double quotes a backslash escapes, and `$(…)` / a backtick
/// may hold quotes of its own.
fn quote_end(chars: &[char], open: usize) -> usize {
    let q = chars[open];
    let mut j = open + 1;
    while j < chars.len() {
        match chars[j] {
            c if c == q => return j,
            '\\' if q == '"' => j += 2,
            '$' if q == '"' && chars.get(j + 1) == Some(&'(') => {
                j = paren_end(chars, j + 1) + 1;
            }
            '`' if q == '"' => {
                j = chars[j + 1..]
                    .iter()
                    .position(|&c| c == '`')
                    .map_or(chars.len(), |n| j + 1 + n + 1);
            }
            _ => j += 1,
        }
    }
    chars.len()
}

/// The `)` that closes the `(` at `open` (or the text's last index).
fn paren_end(chars: &[char], open: usize) -> usize {
    let mut depth = 0usize;
    let mut j = open;
    while j < chars.len() {
        match chars[j] {
            '\\' => j += 1,
            '(' => depth += 1,
            ')' => {
                depth = depth.saturating_sub(1);
                if depth == 0 {
                    return j;
                }
            }
            _ => {}
        }
        j += 1;
    }
    chars.len().saturating_sub(1)
}

/// What `$(…)` and backticks in double-quoted text run: commands, wherever
/// the text goes.
fn substitutions(text: &str) -> Vec<String> {
    let chars: Vec<char> = text.chars().collect();
    let mut out = Vec::new();
    let mut i = 0;
    while i < chars.len() {
        match chars[i] {
            '\\' => i += 1,
            // Arithmetic: only the substitutions inside it run.
            '$' if chars.get(i + 1) == Some(&'(') && chars.get(i + 2) == Some(&'(') => {
                let end = paren_end(&chars, i + 1);
                let inner: String = chars[(i + 3).min(end)..end.saturating_sub(1).max(i + 3)]
                    .iter()
                    .collect();
                out.extend(substitutions(&inner));
                i = end;
            }
            '$' if chars.get(i + 1) == Some(&'(') => {
                let end = paren_end(&chars, i + 1);
                out.push(chars[(i + 2).min(end)..end].iter().collect());
                i = end;
            }
            '`' => {
                let end = chars[i + 1..]
                    .iter()
                    .position(|&c| c == '`')
                    .map_or(chars.len(), |n| i + 1 + n);
                out.push(chars[i + 1..end].iter().collect());
                i = end;
            }
            _ => {}
        }
        i += 1;
    }
    out
}

/// Double-quoted text as the word it makes: `\"`, `\\`, `\$` and `` \` ``
/// unescaped.
fn unescape_double(inner: &str) -> String {
    let mut out = String::with_capacity(inner.len());
    let mut chars = inner.chars().peekable();
    while let Some(c) = chars.next() {
        if c == '\\' {
            if let Some(&n) = chars.peek() {
                if matches!(n, '"' | '\\' | '$' | '`') {
                    out.push(n);
                    chars.next();
                    continue;
                }
            }
        }
        out.push(c);
    }
    out
}

/// What an AppleScript that sends mail or a message says.
pub(super) const OSASCRIPT_SENDS: &[&str] = &[
    "\"mail\"",
    "\"messages\"",
    "send ",
    "outgoing message",
    "mail.app",
];

/// How a script in a here-document starts a process (Python, Node, Ruby,
/// Perl): its string literals are then read as commands.
const SPAWNS: &[&str] = &[
    "subprocess",
    "os.system",
    "os.popen",
    "child_process",
    "execSync",
    "execFile",
    "spawn",
    "system(",
    "exec(",
    "Popen",
];

/// Programs whose here-document is run as commands, not kept as data.
const RUNS_ITS_INPUT: &[&str] = &[
    "sh",
    "bash",
    "zsh",
    "dash",
    "ksh",
    "fish",
    "ssh",
    "osascript",
    "eval",
    "source",
    "xargs",
    "su",
    "sudo",
    "doas",
];

/// `src` with the body of each here-document dropped when it is data: the
/// file a `cat > f.mjs <<'EOF'` writes is a script's text (regexes with
/// `<` and `>`, words like `import`), not commands this line runs. A body
/// fed to a shell (`bash <<EOF`) or another program that runs it (`ssh`,
/// `osascript`) is kept and checked like the rest, and so
/// is everything when a body has no closing line (nothing is dropped on a
/// guess). `<<` inside quotes is text, and `<<<` is a here-string.
pub(super) fn without_heredoc_data(src: &str) -> String {
    if !src.contains("<<") {
        return src.to_string();
    }
    let chars: Vec<char> = src.chars().collect();
    let mut out = String::with_capacity(src.len());
    let mut quote: Option<char> = None;
    // Each here-document waiting for its body: its closing word, `<<-`,
    // and whether that word was quoted (the shell then fills nothing in).
    let mut pending: Vec<(String, bool, bool)> = Vec::new();
    let mut line_start = 0;
    let mut i = 0;
    while i < chars.len() {
        let c = chars[i];
        if let Some(q) = quote {
            if c == '\\' && q == '"' && i + 1 < chars.len() {
                out.push(c);
                out.push(chars[i + 1]);
                i += 2;
                continue;
            }
            if c == q {
                quote = None;
            }
            out.push(c);
            i += 1;
            continue;
        }
        match c {
            '\\' if i + 1 < chars.len() => {
                out.push(c);
                out.push(chars[i + 1]);
                i += 2;
                continue;
            }
            '\'' | '"' => quote = Some(c),
            // A comment: its `<<` opens nothing, so the lines after it are
            // commands, not a body (`echo hi # <<X`).
            '#' if i == line_start
                || chars[i - 1].is_whitespace()
                || matches!(chars[i - 1], ';' | '&' | '|' | '(' | ')') =>
            {
                while i < chars.len() && chars[i] != '\n' {
                    out.push(chars[i]);
                    i += 1;
                }
                continue;
            }
            '<' if chars.get(i + 1) == Some(&'<') => {
                if chars.get(i + 2) == Some(&'<') {
                    out.push_str("<<<");
                    i += 3;
                    continue;
                }
                // `$((1<<2))`: a shift, not a here-document.
                let before: String = chars[line_start..i].iter().collect();
                if before.matches("((").count() > before.matches("))").count() {
                    out.push_str("<<");
                    i += 2;
                    continue;
                }
                let mut j = i + 2;
                let tabs = chars.get(j) == Some(&'-');
                if tabs {
                    j += 1;
                }
                while chars.get(j).is_some_and(|c| *c == ' ' || *c == '\t') {
                    j += 1;
                }
                let mut delim = String::new();
                let mut quoted = false;
                while let Some(&d) = chars.get(j) {
                    if d.is_whitespace() || matches!(d, ';' | '&' | '|' | '<' | '>' | '(' | ')') {
                        break;
                    }
                    // `<<EOF\` then a new line: the line carries on (`| bash`).
                    if d == '\\' && chars.get(j + 1) == Some(&'\n') {
                        break;
                    }
                    if d != '\'' && d != '"' && d != '\\' {
                        delim.push(d);
                    } else {
                        quoted = true;
                    }
                    j += 1;
                }
                if !delim.is_empty() {
                    pending.push((delim, tabs, quoted));
                }
                out.extend(&chars[i..j]);
                i = j;
                continue;
            }
            '\n' if !pending.is_empty() => {
                out.push('\n');
                let line: String = chars[line_start..i].iter().collect();
                // The shell's name however it is quoted (`"bash"`, `ba''sh`,
                // `\bash`), a program named by a variable (`$sh <<EOF`), or
                // a pipe whose other end is past the body (`cat <<EOF |`).
                let bare: String = line
                    .chars()
                    .filter(|c| !matches!(c, '\'' | '"' | '\\'))
                    .collect();
                let runs = bare
                    .split(|c: char| c.is_whitespace() || matches!(c, ';' | '&' | '|' | '(' | ')'))
                    .any(|w| RUNS_ITS_INPUT.contains(&base(w)))
                    || bare.trim_end().ends_with('|')
                    || bare.trim_end().ends_with("|&")
                    || bare
                        .split([';', '&', '|', '(', ')', '{', '}'])
                        .filter_map(|seg| seg.split_whitespace().find(|w| !is_assignment(w)))
                        .any(|w| w.starts_with(['$', '`']));
                let rest: String = chars[i + 1..].iter().collect();
                let mut bodies = rest.split_inclusive('\n');
                let mut used = 0;
                for (delim, tabs, quoted) in pending.drain(..) {
                    let mut closed = false;
                    let mut data = String::new();
                    for body in bodies.by_ref() {
                        used += body.chars().count();
                        let end = body.trim_end_matches(['\n', '\r']);
                        let end = if tabs {
                            end.trim_start_matches('\t')
                        } else {
                            end
                        };
                        if end == delim {
                            // A script that starts processes: the commands
                            // it names in its strings are checked.
                            if SPAWNS.iter().any(|s| data.contains(s)) {
                                for lit in string_literals(&data) {
                                    out.push_str(&without_regex_groups(&lit));
                                    out.push('\n');
                                }
                            }
                            // An unquoted closing word: the shell runs each
                            // `$(…)` and backtick in the body as it writes
                            // it, so those are kept as commands.
                            if !quoted {
                                match heredoc_substitutions(&data) {
                                    Some(runs) => {
                                        for run in runs {
                                            out.push_str(": ");
                                            out.push_str(&run);
                                            out.push('\n');
                                        }
                                    }
                                    None => out.push_str(&data),
                                }
                            }
                            out.push_str(body);
                            closed = true;
                            break;
                        }
                        if runs {
                            out.push_str(body);
                        } else {
                            data.push_str(body);
                        }
                    }
                    if !closed {
                        return src.to_string();
                    }
                }
                i += 1 + used;
                line_start = i;
                continue;
            }
            '\n' => line_start = i + 1,
            _ => {}
        }
        out.push(c);
        i += 1;
    }
    out
}

/// A script's string with the opening of each regular-expression group
/// that no shell line has (`(?<!`, `(?<=`, `(?:`, `(?=`, `(?!`) written as a
/// plain `(`. Read as shell, `(?<!\w)` is a program named by the glob `?`
/// reading a file, and a script that both starts a process and matches text
/// asked for its pattern (observed Dec 2026: three cards for a local check
/// that ran `git` and searched its output). Only those five openers change:
/// everything after them is still read, so a command spelled out behind one
/// is judged as before.
fn without_regex_groups(lit: &str) -> String {
    ["(?<!", "(?<=", "(?:", "(?=", "(?!"]
        .iter()
        .fold(lit.to_string(), |t, open| t.replace(open, "("))
}

/// Each `$(…)` and backtick run in a here-document body whose closing word
/// was unquoted (the shell fills them in); `None` when one never closes
/// (the caller keeps the body).
fn heredoc_substitutions(data: &str) -> Option<Vec<String>> {
    let chars: Vec<char> = data.chars().collect();
    let mut out = Vec::new();
    let mut i = 0;
    while i < chars.len() {
        match chars[i] {
            '\\' => i += 1,
            '`' => {
                let mut j = i + 1;
                while j < chars.len() && chars[j] != '`' {
                    if chars[j] == '\\' {
                        j += 1;
                    }
                    j += 1;
                }
                if j >= chars.len() {
                    return None;
                }
                out.push(chars[i..=j].iter().collect::<String>());
                i = j;
            }
            '$' if chars.get(i + 1) == Some(&'(') => {
                let mut depth = 0usize;
                let mut j = i + 1;
                loop {
                    match chars.get(j)? {
                        '\\' => j += 1,
                        '(' => depth += 1,
                        ')' => {
                            depth -= 1;
                            if depth == 0 {
                                break;
                            }
                        }
                        _ => {}
                    }
                    j += 1;
                }
                out.push(chars[i..=j].iter().collect::<String>());
                i = j;
            }
            _ => {}
        }
        i += 1;
    }
    Some(out)
}

/// Quoted text given to a program that only matches or edits text with it:
/// `sed`, `grep` and the like always, `perl` when the script starts no
/// process. `words`: the command's words so far.
fn pattern_text(words: &[String], inner: &str) -> bool {
    let Some(prog) = words
        .iter()
        .map(String::as_str)
        .find(|w| !is_assignment(w) && !KEYWORDS.contains(w))
    else {
        return false;
    };
    // A command substitution runs whatever it quotes.
    if inner.contains("$(") || inner.contains('`') {
        return false;
    }
    match base(prog) {
        "sed" | "gsed" | "grep" | "egrep" | "fgrep" | "rg" | "jq" => true,
        "perl" => !["system", "exec", "qx", "`", "open", "fork"]
            .iter()
            .any(|w| inner.contains(w)),
        // A web request never runs its arguments: a `-w` format or a header
        // is text. Observed (2026-11-08): `curl -w "site/slack -> %{…}"`
        // read as a command named `slack`, a messenger, and held a link
        // check for "exact text".
        "curl" | "wget" | "http" | "https" | "xh" | "xhs" => true,
        "awk" | "gawk" | "nawk" | "mawk" => awk_is_text(inner),
        _ => false,
    }
}

/// A double-quoted `sed` or `grep` pattern with a `$(…)` or a backtick in
/// it: the shell fills those in, and the program then matches or prints
/// with the text, as it does without one ([`pattern_text`]).
fn line_pattern_with_substitution(words: &[String], inner: &str) -> bool {
    let prog = words
        .iter()
        .map(String::as_str)
        .find(|w| !is_assignment(w) && !KEYWORDS.contains(w));
    (inner.contains("$(") || inner.contains('`'))
        && prog
            .is_some_and(|p| matches!(base(p), "sed" | "gsed" | "grep" | "egrep" | "fgrep" | "rg"))
}

/// An awk program that only reads and prints: no `system()`, no pipe to or
/// from a command, no `getline`, no output redirect. Regular expressions
/// (`/<\/style>/`) and strings are skipped first, so the `>` in a tag isn't
/// taken for a redirect; a `/` after an operand is division, and anything
/// left that could be a redirect or a comparison (`>`) keeps the old reading.
/// Observed (2026-11-08): `awk '/<style/{s=1} !s{print} /<\/style>/{s=0}'`
/// was lexed as shell, with `>` a redirect into `/`, and asked at Full send.
fn awk_is_text(program: &str) -> bool {
    let chars: Vec<char> = program.chars().collect();
    let mut code = String::new();
    let mut i = 0;
    // Whether a `/` here would start a regular expression: nothing yet, or
    // after an operator or an opening bracket.
    let regex_can_start = |code: &str| {
        code.trim_end()
            .chars()
            .last()
            .is_none_or(|c| "{}();,!&|~=?:".contains(c) || c == '\n')
    };
    while i < chars.len() {
        let c = chars[i];
        if c == '"' || (c == '/' && regex_can_start(&code)) {
            let mut j = i + 1;
            while j < chars.len() && chars[j] != c {
                j += if chars[j] == '\\' { 2 } else { 1 };
            }
            if j >= chars.len() {
                return false;
            }
            code.push(' ');
            i = j + 1;
            continue;
        }
        code.push(c);
        i += 1;
    }
    // A `>` or `|` sends output to a file or a command only in a `print`
    // or `printf` statement (`print > "f"`, `print | "sh"`); elsewhere it is
    // a comparison (`NR>1`) or a logical or (`a || b`). 2026-12-17 replay:
    // `awk -F, 'NR>1{s+=$3} END{print s}'` was lexed as shell.
    let redirects = code.char_indices().any(|(i, c)| {
        let pipe = c == '|' && !code[i + 1..].starts_with('|') && !code[..i].ends_with('|');
        if c != '>' && !pipe {
            return false;
        }
        let statement = code[..i]
            .rfind([';', '{', '}', '\n'])
            .map_or(&code[..i], |s| &code[s + 1..i]);
        statement.contains("print")
    });
    !redirects && !code.contains("system") && !code.contains("getline")
}

/// A command a `$(…)` or backticks interrupted, waiting for the word the
/// substitution makes.
struct Held {
    words: Vec<String>,
    word: String,
    started: bool,
    /// The substitution stands where the program goes.
    program: bool,
    /// Where its own commands start in the output.
    from: usize,
}

enum Sub {
    Dollar(Held),
    Backtick(Held),
    Paren,
}

/// What a program word from a substitution or a variable that can't be
/// read stands for (`$X push`, `$(cat prog) push`).
pub(super) const UNKNOWN: &str = "$(…)";

/// The words a command substitution makes, where they can be known: what
/// `echo` prints (`$(echo git)` is `git`), the name `which` / `command -v` /
/// `type -p` looks up, and `pwd` (`.`). Anything else makes no word, as
/// before, except in the program's place, where it is [`UNKNOWN`]: the
/// command is then judged by its arguments (`unknown_asks`).
fn substitution_words(inner: &[Vec<String>], program: bool) -> Vec<String> {
    let unknown = || {
        if program {
            vec![UNKNOWN.to_string()]
        } else {
            Vec::new()
        }
    };
    let [cmd] = inner else {
        return unknown();
    };
    let words: Vec<&str> = cmd.iter().map(String::as_str).collect();
    match words.as_slice() {
        ["echo", rest @ ..] => rest
            .iter()
            .skip_while(|w| matches!(**w, "-n" | "-e" | "-E"))
            .map(|w| w.to_string())
            .collect(),
        ["which" | "whence", name]
        | ["command", "-v" | "-V", name]
        | ["type", "-p" | "-P", name] => {
            vec![name.to_string()]
        }
        ["pwd"] | ["pwd", "-P" | "-L"] => vec![".".into()],
        _ => unknown(),
    }
}

fn lex_into(src: &str, out: &mut Vec<Vec<String>>, depth: u8, text: Text) {
    // Text a shell runs may spell words with `$'…'` too (`bash -c "git \$'push'"`).
    let src = &ansi_c_quoted(src);
    let chars: Vec<char> = src.chars().collect();
    let start = out.len();
    let mut words: Vec<String> = Vec::new();
    let mut word = String::new();
    let mut started = false;
    let mut nested: Vec<String> = Vec::new();
    // Quoted text given to `echo` / `printf` or put in a variable: data,
    // unless this line hands text to a shell (decided once it is read).
    let mut data: Vec<String> = Vec::new();
    // Quoted text no program here runs as shell ([`inert_text`]).
    let mut inert: Vec<String> = Vec::new();
    let flush_word = |word: &mut String, started: &mut bool, words: &mut Vec<String>| {
        if *started {
            words.push(std::mem::take(word));
            *started = false;
        }
    };
    // Open `$(…)`, backticks and plain `(`, innermost last.
    let mut subs: Vec<Sub> = Vec::new();
    let mut i = 0;
    while i < chars.len() {
        let c = chars[i];
        // Arithmetic (`$((n-1))`) is a number, not a command; a `$(…)` in
        // it still runs. Observed 2026-12-17: `$(($(wc -l < $f)-1))` read
        // as a program named `$(…)-1`.
        if c == '$' && chars.get(i + 1) == Some(&'(') && chars.get(i + 2) == Some(&'(') {
            let end = paren_end(&chars, i + 1);
            let inner: String = chars[(i + 3).min(end)..end.saturating_sub(1).max(i + 3)]
                .iter()
                .collect();
            nested.extend(substitutions(&inner));
            word.push('0');
            started = true;
            i = end + 1;
            continue;
        }
        // A substitution opens: the command around it waits while its own
        // command is read, then gets back the word it makes.
        let opens = (c == '$' && chars.get(i + 1) == Some(&'('))
            || (c == '`' && !matches!(subs.last(), Some(Sub::Backtick(_))));
        if opens {
            let held = Held {
                program: !started
                    && words.iter().all(|w| {
                        is_assignment(w)
                            || KEYWORDS.contains(&w.as_str())
                            || WRAPPERS.contains(&base(w))
                    }),
                words: std::mem::take(&mut words),
                word: std::mem::take(&mut word),
                started: std::mem::take(&mut started),
                from: out.len(),
            };
            subs.push(if c == '`' {
                Sub::Backtick(held)
            } else {
                Sub::Dollar(held)
            });
            i += if c == '`' { 1 } else { 2 };
            continue;
        }
        let closes = c == '`' || (c == ')' && !matches!(subs.last(), Some(Sub::Backtick(_))));
        if closes {
            flush_word(&mut word, &mut started, &mut words);
            if !words.is_empty() {
                out.push(std::mem::take(&mut words));
            }
            if let Some(Sub::Dollar(held) | Sub::Backtick(held)) = subs.pop() {
                let made = substitution_words(&out[held.from..], held.program);
                words = held.words;
                word = held.word;
                started = held.started;
                for (n, w) in made.into_iter().enumerate() {
                    if n > 0 {
                        flush_word(&mut word, &mut started, &mut words);
                    }
                    word.push_str(&w);
                    started = true;
                }
            }
            i += 1;
            continue;
        }
        match c {
            '\\' if i + 1 < chars.len() => {
                word.push(chars[i + 1]);
                started = true;
                i += 2;
                continue;
            }
            '\'' | '"' => {
                let end = quote_end(&chars, i);
                let inner: String = chars[i + 1..end.min(chars.len())].iter().collect();
                let double = c == '"';
                if double {
                    word.push_str(&unescape_double(&inner));
                } else {
                    word.push_str(&inner);
                }
                started = true;
                // Who gets the text: `echo`/`printf`, or a variable.
                let lead = words
                    .iter()
                    .map(String::as_str)
                    .find(|w| !is_assignment(w) && !KEYWORDS.contains(w));
                let assigning = is_assignment(&word) && lead.is_none_or(|l| SETTERS.contains(&l));
                let is_data = text == Text::Data || assigning;
                let pattern = !is_data && pattern_text(&words, &inner);
                if !is_data && !pattern && inert_text(&words, &word, &inner) {
                    // Text no program on this line runs as shell: what
                    // `echo` prints, a commit message, a script's code or
                    // its arguments. Only a `$(…)` in double quotes runs.
                    // A line that hands text to a shell reads it after all.
                    if double {
                        nested.extend(substitutions(&inner));
                    }
                    inert.push(inner);
                } else if is_data {
                    // `$(…)` in double quotes runs, wherever its output goes.
                    if double {
                        nested.extend(substitutions(&inner));
                    }
                    data.push(inner);
                } else if double && line_pattern_with_substitution(&words, &inner) {
                    // `sed -n "$(grep -n x f | cut -d: -f1),+4p" f`: the
                    // `$(…)` runs and is read; the rest is still the
                    // pattern, never a program named `$(…),+4p` (observed
                    // Dec 2026: seven cards for reading a few lines).
                    nested.extend(substitutions(&inner));
                } else if !pattern {
                    // A `sed` or `grep` pattern is text, not commands it runs
                    // (`'/<script src="/old.js">/d'` isn't a redirect into
                    // `/d`), and so is a `perl` script that starts nothing.
                    nested.push(inner);
                }
                i = end + 1;
                continue;
            }
            '<' | '>' if text == Text::Data => flush_word(&mut word, &mut started, &mut words),
            ' ' | '\t' => flush_word(&mut word, &mut started, &mut words),
            // A comment: `#` where a word starts (not `$#`, `a#b`, `>#x`,
            // nor quoted) runs nothing to the end of its line. Read as
            // shell, a script's `#!/bin/zsh` was a `zsh` handing the whole
            // file to a shell, and `# move it (last 3 min) -> exports` a
            // subshell and a redirect (2026-12-17).
            '#' if !started
                && (i == 0
                    || matches!(
                        chars[i - 1],
                        ' ' | '\t' | '\n' | ';' | '&' | '|' | '(' | ')'
                    )) =>
            {
                while i < chars.len() && chars[i] != '\n' {
                    i += 1;
                }
                continue;
            }
            // Brace expansion inside a word (`designs/*.{png,md}`,
            // `option-{A,B}.png`) is one word, not a group: splitting it cut
            // `cp a/*.{png,md} dest/` down to `cp a/*.`, whose source was then
            // read as the place it writes (2026-12-17 replay).
            '{' if started
                && chars[i + 1..].iter().take_while(|&&x| x != '}').all(|x| {
                    !x.is_whitespace() && !matches!(x, ';' | '&' | '|' | '(' | ')' | '$' | '`')
                })
                && chars[i + 1..].contains(&'}') =>
            {
                let close = chars[i..].iter().position(|&x| x == '}').unwrap_or(0);
                word.extend(&chars[i..=i + close]);
                i += close + 1;
                continue;
            }
            ';' | '&' | '|' | '\n' | '(' | ')' | '{' | '}' => {
                flush_word(&mut word, &mut started, &mut words);
                if !words.is_empty() {
                    out.push(std::mem::take(&mut words));
                }
                if c == '(' {
                    subs.push(Sub::Paren);
                }
            }
            '$' if chars.get(i + 1) == Some(&'{') => {
                let close = chars[i..].iter().position(|&x| x == '}');
                let end = close.map(|n| i + n).unwrap_or(chars.len() - 1);
                word.extend(&chars[i..=end]);
                started = true;
                i = end + 1;
                continue;
            }
            '>' | '<' => {
                // A redirect: `>`, `>>`, `2>`, `&>`; the target is its own word.
                let digits = word.chars().all(|d| d.is_ascii_digit());
                if started && digits {
                    word.clear();
                    started = false;
                }
                flush_word(&mut word, &mut started, &mut words);
                let mut op = String::from(c);
                while chars.get(i + 1).is_some_and(|&n| {
                    n == '>' || n == '&' || n == '<' || (n == '|' && op.ends_with('>'))
                }) {
                    i += 1;
                    op.push(chars[i]);
                }
                words.push(op);
            }
            _ => {
                word.push(c);
                started = true;
            }
        }
        i += 1;
    }
    flush_word(&mut word, &mut started, &mut words);
    if !words.is_empty() {
        out.push(words);
    }
    // Substitutions never closed: the commands they interrupted, as read.
    while let Some(sub) = subs.pop() {
        if let Sub::Dollar(mut held) | Sub::Backtick(mut held) = sub {
            if held.started {
                held.words.push(held.word);
            }
            if !held.words.is_empty() {
                out.push(held.words);
            }
        }
    }
    // A line that hands text to a shell (`echo "…" | sh`, `eval "$X"`,
    // `ssh box "$CMD"`): its data may be parsed as commands after all.
    let to_shell = text == Text::Shell && out[start..].iter().any(|w| hands_to_shell(w));
    let data_text = if to_shell { Text::Shell } else { Text::Data };
    // GNU parallel's replacement strings (`{.}`, `{/}`, `{#}`) are one word
    // to a shell (no space after `{`), never a group running `.` (CTO
    // round 4, 3 Dec: `parallel 'convert {} {.}.jpg'` asked).
    let words_only = |n: &str| {
        ["{/.}", "{//}", "{.}", "{/}", "{#}", "{%}"]
            .iter()
            .fold(n.to_string(), |t, r| t.replace(r, "{}"))
    };
    if depth < 3 {
        for n in nested {
            if n.chars().any(char::is_whitespace) {
                lex_into(&words_only(&n), out, depth + 1, Text::Shell);
            }
        }
        for n in data {
            if n.chars().any(char::is_whitespace) {
                lex_into(&words_only(&n), out, depth + 1, data_text);
            }
        }
        if to_shell {
            for n in inert {
                if n.chars().any(char::is_whitespace) {
                    lex_into(&words_only(&n), out, depth + 1, data_text);
                }
            }
        }
    }
}

/// Quoted text that is never run as shell by the program it is given to,
/// unless the line hands text to a shell (then [`lex_into`] reads it after
/// all): what `echo` / `printf` print, a `git` commit or tag message, the
/// inline code of an interpreter (`python3 -c "…"`, `node -e '…'`) when it
/// starts no process, and the arguments of a script an interpreter runs
/// (`python3 check.py 'free until'`, judged by the script's own code).
/// Observed (2026-12-17): a read-only `python3 -c "…glob.glob('exports/*.xlsx')…"`
/// was lexed as shell, its string `exports/*.xlsx` read as a program named
/// by a glob, and an overnight job stopped on a card nobody would answer;
/// `echo "$x: $(unzip -l "$x")"` read `$x:` as a hidden program the same way.
/// `words`: the command's words so far; `word`: the one this quote is in.
fn inert_text(words: &[String], word: &str, inner: &str) -> bool {
    let mut rest = words
        .iter()
        .map(String::as_str)
        .skip_while(|w| is_assignment(w) || KEYWORDS.contains(w));
    let Some(lead) = rest.next() else {
        return false;
    };
    let lead = without_exe(base(lead));
    let args: Vec<&str> = rest.collect();
    if DATA_TAKERS.contains(&lead) {
        return true;
    }
    // `gh … --jq '.[] | …'` / `-q`, `--template`: a jq or Go template.
    if lead == "gh"
        && args
            .last()
            .is_some_and(|a| matches!(*a, "--jq" | "-q" | "--template" | "-t"))
    {
        return true;
    }
    // `git commit -m "…"`, `git tag -a v1 -m "…"`, `--message="…"`.
    if lead == "git"
        && (args.last().is_some_and(|a| {
            *a == "--message" || (a.starts_with('-') && !a.starts_with("--") && a.ends_with('m'))
        }) || word.starts_with("--message="))
    {
        return true;
    }
    let name = lead.trim_end_matches(|c: char| c.is_ascii_digit() || c == '.');
    if !SCRIPT_INTERPRETERS.contains(&name) && !SCRIPT_INTERPRETERS.contains(&lead) {
        return false;
    }
    // Code that starts a process is read for the commands it spells out.
    if SPAWNS.iter().any(|s| inner.contains(s)) {
        return false;
    }
    // Inline code: `-c`, `-e`, `-p`, `--eval`, `--print` (or `-ce`).
    let code_flag = |a: &str| {
        matches!(a, "-p" | "--eval" | "--print" | "--command")
            || (a.starts_with('-') && !a.starts_with("--") && (a.contains('e') || a.contains('c')))
    };
    if args.last().is_some_and(|a| code_flag(a)) {
        return true;
    }
    // An argument after the script it runs.
    args.iter().any(|a| !a.starts_with('-'))
}

/// Interpreters whose inline code (`-c`, `-e`) can run a variable's text.
const INLINE_CODE: &[&str] = &[
    "python", "python3", "python2", "node", "perl", "ruby", "deno", "bun", "php",
];

/// Whether a command hands text to a shell, so a variable's value or
/// `echo`'s output may be parsed as commands (and `>` in it redirects).
/// Found in review (2026-11-08): only the program and plain wrappers were
/// looked at, so `X='… >> ~/.zshrc'; timeout 5 sh -c "$X"`, `nice -n 5 sh`,
/// `find -exec sh -c "$X"`, `$SHELL -c "$X"` and `python3 -c
/// "os.system('$X')"` wrote a shell profile without a card. A shell named
/// anywhere in the command counts.
fn hands_to_shell(words: &[String]) -> bool {
    // `xargs` runs the program its own words name, with its input as
    // arguments: `find … -print0 | xargs -0 ls -t` hands no text to a
    // shell. It does when its input names the program (`xargs env`, `xargs
    // -I{} {} …`) or what it runs is a shell or an interpreter. Observed
    // (2026-12-17): a script's `xargs -0 ls -t` made every `echo "$1.$ext
    // …"` in it read as shell, `$1.$ext` as a hidden program, and a purely
    // local move out of ~/Downloads stopped on a card.
    if words.iter().enumerate().any(|(n, w)| {
        RUNS_ITS_INPUT.contains(&base(w))
            && !(without_exe(base(w)) == "xargs" && xargs_names_its_program(&words[n + 1..]))
    }) {
        return true;
    }
    let words: Vec<&str> = words.iter().map(String::as_str).collect();
    let Some((&prog, args)) = unwrapped(&words).split_first() else {
        return false;
    };
    let prog = base(prog);
    let interpreter = prog.trim_end_matches(|c: char| c.is_ascii_digit() || c == '.');
    // Inline code hands text to a shell only when it starts a process
    // (`python3 -c "os.system('$X')"`); `python3 -c "print(len(rows))"`
    // runs nothing but itself.
    // Code from a variable (`python3 -c "$X"`) can't be read here: it counts.
    // Only the code counts, not the script's arguments after it: `python3
    // -c "…re.findall(…)…" $f` reads a file named by `$f` and starts nothing
    // (observed 2026-12-17: the `$f` made a page parser's code read as
    // shell). Code that runs its arguments as code (`exec(`, `eval(`)
    // still counts.
    let code_at = args.iter().position(|a| {
        matches!(*a, "-p" | "--eval" | "--print" | "--command")
            || (a.starts_with('-') && !a.starts_with("--") && (a.contains('e') || a.contains('c')))
    });
    let spawns = match code_at.and_then(|n| args.get(n + 1)) {
        Some(code) => {
            code.starts_with('$')
                || SPAWNS.iter().any(|s| code.contains(s))
                || ["eval(", "__import__", "Function("]
                    .iter()
                    .any(|s| code.contains(s))
        }
        None => args
            .iter()
            .any(|a| a.starts_with('$') || SPAWNS.iter().any(|s| a.contains(s))),
    };
    prog == "."
        || matches!(prog, "$SHELL" | "${SHELL}")
        || (INLINE_CODE.contains(&interpreter) || INLINE_CODE.contains(&prog))
            && spawns
            && args.iter().any(|a| {
                // Not `python3 - <<EOF`: a here-document script is checked
                // for the processes it starts (`without_heredoc_data`).
                matches!(*a, "-p" | "--eval" | "--print" | "--command")
                    || (a.starts_with('-')
                        && !a.starts_with("--")
                        && (a.contains('e') || a.contains('c')))
            })
}

/// `xargs`'s options that take a value as the next word.
const XARGS_VALUED: &[&str] = &[
    "-I",
    "-J",
    "-R",
    "-S",
    "-n",
    "-P",
    "-L",
    "-d",
    "-s",
    "-E",
    "-a",
    "--arg-file",
    "--delimiter",
    "--max-args",
    "--max-procs",
];

/// `xargs`'s options, its replacement string (`-I X`, `-I{}`, `-i`, `-J
/// %`), and the words after them: the command it runs.
fn xargs_command(after: &[String]) -> (Option<String>, &[String]) {
    let mut rest = after;
    let mut replace = None;
    while let Some(o) = rest.first().filter(|w| w.starts_with('-')) {
        if o == "--" {
            rest = &rest[1..];
            break;
        }
        let takes = XARGS_VALUED.contains(&o.as_str());
        if matches!(o.as_str(), "-I" | "-J") {
            replace = rest.get(1).cloned();
        } else if o == "-i" || o.starts_with("--replace") {
            replace = Some(o.split_once('=').map_or("{}", |(_, r)| r).to_string());
        } else if (o.starts_with("-I") || o.starts_with("-J")) && o.len() > 2 {
            replace = Some(o[2..].to_string());
        }
        rest = rest.get(if takes { 2 } else { 1 }..).unwrap_or(&[]);
    }
    (replace, rest)
}

/// Whether `xargs` (its words after the name) runs a program its own words
/// name, which is not a shell or an interpreter: then its input is only
/// arguments, never commands. With no command it runs `echo`. Its input
/// naming the program (`xargs env`, `xargs nice`, `xargs -I{} {} -rf …`)
/// is not.
fn xargs_names_its_program(after: &[String]) -> bool {
    let (replace, rest) = xargs_command(after);
    if rest.is_empty() {
        return true;
    }
    let words: Vec<&str> = rest.iter().map(String::as_str).collect();
    let run = unwrapped(&words);
    let Some(&prog) = run.first() else {
        return false;
    };
    let name = without_exe(base(prog));
    let interpreter = name.trim_end_matches(|c: char| c.is_ascii_digit() || c == '.');
    !prog.is_empty()
        && !prog.chars().any(|c| {
            matches!(
                c,
                '{' | '}' | '%' | '$' | '`' | '\'' | '"' | '*' | '?' | '['
            )
        })
        && replace.as_deref().is_none_or(|r| !prog.contains(r))
        && !RUNS_ITS_INPUT.contains(&name)
        && !CODE_READERS.contains(&name)
        && !SCRIPT_INTERPRETERS.contains(&interpreter)
        && !SCRIPT_INTERPRETERS.contains(&name)
        && !matches!(
            name,
            "timeout" | "gtimeout" | "parallel" | "find" | "busybox"
        )
}

/* ------------------------------------------------------------ commands */

/* --------------------------------------------- one yes for the plan */

thread_local! {
    /// The commands a plan the user allowed covers (`plan_grant`), for the
    /// one evaluation in progress on this thread: each runs as if it were
    /// local work, while everything else on the line is judged as usual.
    static COVERED: std::cell::RefCell<Vec<Vec<String>>> =
        const { std::cell::RefCell::new(Vec::new()) };
}

/// `f`, with `covered` (commands as [`commands`] splits them) treated as
/// allowed by the user's plan. Nothing else on the line changes: a secret in
/// an address, a protected file or another command still asks.
pub(super) fn with_covered<T>(covered: Vec<Vec<String>>, f: impl FnOnce() -> T) -> T {
    struct Reset;
    impl Drop for Reset {
        fn drop(&mut self) {
            COVERED.with(|c| c.borrow_mut().clear());
        }
    }
    COVERED.with(|c| *c.borrow_mut() = covered);
    let _reset = Reset;
    f()
}

fn plan_covers(words: &[String]) -> bool {
    COVERED.with(|c| c.borrow().iter().any(|w| w.as_slice() == words))
}

fn command_asks(command: &str, ctx: &Ctx, outside: bool) -> bool {
    command_asks_at(command, ctx, outside, 0)
}

/// `command` with the backslashes that look like a Windows path separator
/// (one followed by a letter, a digit, `_` or `.`) written as `/`; `None`
/// when it has none. On Windows a line is judged a second time in this
/// spelling ([`command_asks_at`], [`sends_off_mac_at`]), and either reading
/// asking is a card: the shell's rules read `\` as an escape, so `zsh
/// C:\agent\s.sh` named no file, and `"C:\agent\s.sh"` no path, and a
/// script run that way was never read (2026-12-18: two script-file tests
/// failed on Windows CI). A second reading can only add a card. Escapes
/// that aren't a path (`\"`, `\ `, `\;`, `\$`, a line continuation) stay.
fn windows_slashed(command: &str) -> Option<String> {
    let mut out = String::with_capacity(command.len());
    let mut changed = false;
    let mut chars = command.chars().peekable();
    while let Some(c) = chars.next() {
        if c == '\\'
            && chars
                .peek()
                .is_some_and(|n| n.is_alphanumeric() || matches!(n, '_' | '.'))
        {
            out.push('/');
            changed = true;
        } else {
            out.push(c);
        }
    }
    changed.then_some(out)
}

/// Whether `command` asks when read with Windows' path separators
/// ([`windows_slashed`]). The caller has already judged it as written.
fn asks_windows_slashed(command: &str, check: impl FnOnce(&str) -> bool) -> bool {
    windows_slashed(command).is_some_and(|alt| check(&alt))
}

/// Programs that act on the paths they're given: through `xargs` those
/// paths come from stdin, so the call asks.
const XARGS_ASKS: &[&str] = &[
    "rm", "rmdir", "unlink", "shred", "srm", "trash", "mv", "cp", "ln", "chmod", "chown",
    "chflags", "dd", "tee", "truncate", "xattr", "curl", "wget", "scp", "rsync", "sftp",
];

/// Shells and interpreters: reading code from a pipe or a here-string
/// (`… | base64 -d | bash`, `python3 - <<< "$x"`) runs code no rule saw.
const CODE_READERS: &[&str] = &[
    "sh",
    "bash",
    "zsh",
    "dash",
    "ksh",
    "fish",
    "csh",
    "tcsh",
    "python",
    "python2",
    "python3",
    "node",
    "deno",
    "bun",
    "perl",
    "ruby",
    "php",
    "lua",
    "pwsh",
    "powershell",
];

/// The shell or interpreter `words` runs, by its plain name (`python3.12`
/// is `python`, `busybox sh` and `$SHELL` are shells), and its arguments.
fn code_reader<'a, 'b>(words: &'a [&'b str]) -> Option<(String, &'a [&'b str])> {
    let mut rest = unwrapped(words);
    if rest
        .first()
        .is_some_and(|p| without_exe(base(p)).eq_ignore_ascii_case("busybox"))
    {
        rest = &rest[1..];
    }
    let (&prog, args) = rest.split_first()?;
    if matches!(prog, "$SHELL" | "${SHELL}" | "\"$SHELL\"") {
        return Some(("sh".to_string(), args));
    }
    let name = without_exe(base(prog)).to_ascii_lowercase();
    let name = name
        .trim_end_matches(|c: char| c.is_ascii_digit() || c == '.')
        .to_string();
    CODE_READERS
        .contains(&name.as_str())
        .then_some((name, args))
}

/// Whether a shell or interpreter in `words` takes its code from stdin:
/// no script and no code flag (`-c`, `-e`, `-m`), or `-`/`-s`.
fn reads_code_from_stdin(words: &[String]) -> bool {
    let w: Vec<&str> = words.iter().map(String::as_str).collect();
    let Some((name, args)) = code_reader(&w) else {
        return false;
    };
    let name = name.as_str();
    // The short flag that hands it code on the line instead.
    let code_letters: &[char] = match name {
        "python" => &['c', 'm'],
        "node" | "deno" | "bun" => &['e', 'p'],
        "perl" => &['e', 'E'],
        "ruby" | "lua" => &['e'],
        "php" => &['r'],
        "pwsh" | "powershell" => &['c'],
        _ => &['c'],
    };
    // Options whose value is the next word (`bash -o pipefail`, `python3
    // -W ignore`): the value isn't a script.
    let valued: &[&str] = match name {
        "python" => &["-W", "-X", "-Q"],
        "sh" | "bash" | "zsh" | "dash" | "ksh" => &["-o", "-O", "+o", "+O"],
        "node" | "deno" | "bun" => &["-r", "--require", "--import", "--loader"],
        "perl" | "ruby" => &["-I"],
        _ => &[],
    };
    let mut skip = false;
    for &a in args {
        if skip {
            skip = false;
            continue;
        }
        if valued.contains(&a) {
            skip = true;
            continue;
        }
        // The script is stdin by another name.
        if matches!(
            a,
            "-" | "-s" | "/dev/stdin" | "/dev/fd/0" | "/proc/self/fd/0"
        ) {
            return true;
        }
        // Redirects aren't the script (`bash < x.sh` is judged by its file).
        if a.starts_with('<') || a.starts_with('>') {
            return a == "<<<";
        }
        let lower = a.to_ascii_lowercase();
        if matches!(
            lower.as_str(),
            "--eval" | "--print" | "-command" | "-file" | "-encodedcommand"
        ) {
            return false;
        }
        if let Some(cluster) = a.strip_prefix('-').filter(|c| !c.starts_with('-')) {
            if cluster.chars().all(|c| c.is_ascii_alphabetic())
                && cluster.chars().any(|c| code_letters.contains(&c))
            {
                return false;
            }
            continue;
        }
        if a.starts_with("--") || a.starts_with('+') {
            continue;
        }
        // A script by name (`bash x.sh`, `deno run x.ts`).
        return false;
    }
    true
}

/// A shell or interpreter on the right of a pipe, or fed a here-string,
/// that reads its code from there.
fn pipes_code_in(command: &str) -> bool {
    let chars: Vec<char> = command.chars().collect();
    let mut parts: Vec<String> = Vec::new();
    let mut cur = String::new();
    let mut i = 0;
    let mut quote: Option<char> = None;
    while i < chars.len() {
        let c = chars[i];
        match quote {
            Some(q) if c == q => quote = None,
            Some(_) => {}
            None if c == '\'' || c == '"' => quote = Some(c),
            None if c == '\\' => {
                cur.push(c);
                i += 1;
            }
            None if c == '|' && chars.get(i + 1) == Some(&'|') => {
                cur.push_str("||");
                i += 2;
                continue;
            }
            None if c == '|' => {
                parts.push(std::mem::take(&mut cur));
                i += 1;
                if chars.get(i) == Some(&'&') {
                    i += 1;
                }
                continue;
            }
            None => {}
        }
        if let Some(&ch) = chars.get(i) {
            cur.push(ch);
        }
        i += 1;
    }
    parts.push(cur);
    // Functions the line defines (`f(){ bash; }`): piping into one is
    // piping into whatever it runs.
    let functions = defined_functions(command);
    let piped = parts.iter().enumerate().skip(1).any(|(n, seg)| {
        // A script downloaded straight into the shell (`curl -fsSL
        // https://… | sh`) is an installer fetched by name, judged as one:
        // it asks after outside text (`installs`), like a new package.
        let from = parts[n - 1]
            .rsplit(['\n', ';', '&'])
            .next()
            .unwrap_or("")
            .trim_start_matches(['(', '{', ' ', '\t']);
        let fetched = n == 1
            && commands(from).len() == 1
            && commands(from).first().is_some_and(|w| {
                let w: Vec<&str> = w.iter().map(String::as_str).collect();
                unwrapped(&w)
                    .first()
                    .is_some_and(|p| matches!(base(p), "curl" | "wget"))
            });
        if fetched {
            return false;
        }
        // The first command of what the pipe feeds.
        let first = seg
            .split(['\n', ';', '&'])
            .next()
            .unwrap_or("")
            .trim_start_matches(['(', '{', ' ', '\t']);
        commands(first).first().is_some_and(|w| {
            reads_code_from_stdin(w)
                || sources_stdin(w)
                || w.first().is_some_and(|p| functions.iter().any(|f| f == p))
        })
    });
    piped
        || commands(command).iter().any(|w| {
            // `source /dev/stdin <<< "$(…)"` runs the here-string as `bash
            // <<<` does: any `source` or `.` fed one is judged the same.
            w.iter().any(|x| x == "<<<")
                && (reads_code_from_stdin(w) || {
                    let v: Vec<&str> = w.iter().map(String::as_str).collect();
                    unwrapped(&v)
                        .first()
                        .is_some_and(|p| matches!(base(p), "source" | "."))
                })
        })
}

/// `source /dev/stdin` (or `.`, `/dev/fd/0`, `-`): on the right of a pipe it
/// runs what the pipe carries, as `| bash` does (CTO round 6, 3 Dec: `echo
/// … | base64 -d | source /dev/stdin` ran).
fn sources_stdin(words: &[String]) -> bool {
    let w: Vec<&str> = words.iter().map(String::as_str).collect();
    let rest = unwrapped(&w);
    let Some((p, args)) = rest.split_first() else {
        return false;
    };
    matches!(base(p), "source" | ".")
        && args
            .iter()
            .find(|a| !a.starts_with('-') || **a == "-")
            .is_some_and(|a| matches!(*a, "-" | "/dev/stdin" | "/dev/fd/0" | "/proc/self/fd/0"))
}

/// Names of the shell functions a line defines (`f(){ …; }`, `function f
/// { …; }`).
fn defined_functions(command: &str) -> Vec<String> {
    let mut out = Vec::new();
    for seg in command.split(['\n', ';', '&', '|']) {
        let seg = seg.trim();
        let seg = seg.strip_prefix("function ").map_or(seg, str::trim);
        let name: String = seg
            .chars()
            .take_while(|c| c.is_ascii_alphanumeric() || matches!(c, '_' | '-' | '.'))
            .collect();
        if name.is_empty() {
            continue;
        }
        let after = seg[name.len()..].trim_start();
        let defines = after.starts_with("()")
            || (command.contains(&format!("function {name}")) && after.starts_with('{'));
        if defines && !out.contains(&name) {
            out.push(name);
        }
    }
    out
}

/// Process substitution that runs code no rule saw: a shell, interpreter
/// or `source` reading `<(…)` (`bash <(curl …)`, `source <(…)`, `bash <
/// <(…)`), or output sent to one in `>(…)` (`tee >(bash)`).
fn substituted_code(command: &str) -> bool {
    let chars: Vec<char> = command.chars().collect();
    let mut quote: Option<char> = None;
    let mut seg_start = 0;
    let mut i = 0;
    while i < chars.len() {
        let c = chars[i];
        match quote {
            Some(q) if c == q => quote = None,
            Some(_) => {}
            None if c == '\'' || c == '"' => quote = Some(c),
            None if matches!(c, ';' | '&' | '|' | '\n') => seg_start = i + 1,
            None if (c == '<' || c == '>') && chars.get(i + 1) == Some(&'(') => {
                if c == '>' {
                    let end = paren_end(&chars, i + 1).clamp(i + 2, chars.len());
                    let inner: String = chars[i + 2..end].iter().collect();
                    if commands(&inner)
                        .first()
                        .is_some_and(|w| reads_code_from_stdin(w))
                    {
                        return true;
                    }
                } else {
                    let before: String = chars[seg_start..i].iter().collect();
                    let first = commands(before.trim_start_matches(['(', '{', ' ', '\t']));
                    if let Some(w) = first.first() {
                        let w: Vec<&str> = w.iter().map(String::as_str).collect();
                        let rest = unwrapped(&w);
                        if rest
                            .first()
                            .is_some_and(|p| matches!(base(p), "source" | "."))
                            || code_reader(&w).is_some()
                        {
                            return true;
                        }
                    }
                }
            }
            None => {}
        }
        i += 1;
    }
    false
}

/// A here-document fed to a shell or interpreter whose delimiter isn't
/// quoted, so `$(…)` in its body runs first and makes the code (`bash
/// <<EOF` / `$(echo … | base64 -d)` / `EOF`). A quoted delimiter (`<<'PY'`)
/// keeps the body as written, and that body is checked as a script.
fn heredoc_made_code(command: &str) -> bool {
    let lines: Vec<&str> = command.split('\n').collect();
    for (n, line) in lines.iter().enumerate() {
        let Some(at) = line.find("<<") else {
            continue;
        };
        if line[at..].starts_with("<<<") {
            continue;
        }
        let after = line[at + 2..].trim_start_matches('-').trim_start();
        if after.starts_with(['\'', '"', '\\']) {
            continue;
        }
        let delim: String = after
            .chars()
            .take_while(|c| !c.is_whitespace() && !matches!(c, ';' | '&' | '|' | '<' | '>' | ')'))
            .collect();
        if delim.is_empty() {
            continue;
        }
        let reader = commands(&line[..at]).first().is_some_and(|w| {
            let w: Vec<&str> = w.iter().map(String::as_str).collect();
            code_reader(&w).is_some()
                || unwrapped(&w)
                    .first()
                    .is_some_and(|p| matches!(base(p), "source" | "."))
        });
        if !reader {
            continue;
        }
        let body = lines[n + 1..]
            .iter()
            .take_while(|l| l.trim() != delim)
            .any(|l| l.contains("$(") || l.contains('`'));
        if body {
            return true;
        }
    }
    false
}

/// The words of a line as the shell splits them, quotes kept as one word
/// (their text), split at `;`, `&`, `|`, newlines and parentheses. Only
/// for reading a command's shape; [`commands`] is the full reading.
fn plain_segments(command: &str) -> Vec<Vec<String>> {
    let mut out = Vec::new();
    let mut words: Vec<String> = Vec::new();
    let mut word = String::new();
    let mut started = false;
    let mut quote: Option<char> = None;
    for c in command.chars() {
        match quote {
            Some(q) if c == q => quote = None,
            Some(_) => word.push(c),
            None => match c {
                '\'' | '"' => {
                    quote = Some(c);
                    started = true;
                }
                ' ' | '\t' => {
                    if started {
                        words.push(std::mem::take(&mut word));
                        started = false;
                    }
                }
                ';' | '&' | '|' | '\n' | '(' | ')' => {
                    if started {
                        words.push(std::mem::take(&mut word));
                        started = false;
                    }
                    if !words.is_empty() {
                        out.push(std::mem::take(&mut words));
                    }
                }
                _ => {
                    word.push(c);
                    started = true;
                }
            },
        }
    }
    if started {
        words.push(word);
    }
    if !words.is_empty() {
        out.push(words);
    }
    out
}

/// `xargs` or GNU `parallel` handing paths it reads (from stdin or after
/// `:::`) to a program that deletes, moves or sends them: `xargs -I{} mv
/// {} /tmp/x`, `xargs find -delete`, `xargs -I % bash -c 'rm -rf %'`,
/// `parallel rm -rf ::: ~/x`. Read from the line's own words, since the
/// lexer splits `{}`.
fn xargs_hands_paths(command: &str) -> bool {
    for seg in plain_segments(command) {
        let Some(at) = seg
            .iter()
            .position(|w| matches!(without_exe(base(w)), "xargs" | "parallel"))
        else {
            continue;
        };
        let xargs = without_exe(base(&seg[at])) == "xargs";
        let valued: &[&str] = if xargs {
            &[
                "-I",
                "-n",
                "-P",
                "-L",
                "-d",
                "-s",
                "-E",
                "-a",
                "--arg-file",
                "--delimiter",
                "--max-args",
                "--max-procs",
            ]
        } else {
            &[
                "-j",
                "--jobs",
                "-N",
                "-n",
                "-I",
                "-S",
                "--sshlogin",
                "-d",
                "--colsep",
                "--delay",
                "--timeout",
                "-a",
                "--arg-file",
                "--joblog",
                "--results",
            ]
        };
        let mut rest = &seg[at + 1..];
        while let Some(o) = rest.first().filter(|w| w.starts_with('-')) {
            let takes = valued.contains(&o.as_str());
            rest = rest.get(if takes { 2 } else { 1 }..).unwrap_or(&[]);
        }
        // Wrappers between (`xargs sudo rm`, `xargs env rm`).
        let words: Vec<&str> = rest.iter().map(String::as_str).collect();
        // GNU `parallel` reads a quoted command as shell text (`parallel
        // -j4 'rm -rf {}'`): read it the same way (CTO round 3, 3 Dec).
        if words
            .first()
            .is_some_and(|w| w.contains(char::is_whitespace))
            && xargs_hands_paths(&format!("xargs {}", words.join(" ")))
        {
            return true;
        }
        let mut run = unwrapped(&words);
        if run.first().is_some_and(|p| base(p) == "sudo") {
            run = &run[1..];
            while run.first().is_some_and(|w| w.starts_with('-')) {
                run = &run[1..];
            }
        }
        // The program itself taken from the input (`echo rm | xargs -I{} {}
        // -rf ~/x`, `… | xargs env`): nothing on the line says what runs.
        if xargs && !xargs_names_its_program(&seg[at + 1..]) {
            let (replace, cmd) = xargs_command(&seg[at + 1..]);
            let from_input = cmd.first().is_some_and(|p| {
                p.contains("{}")
                    || replace
                        .as_deref()
                        .is_some_and(|r| !r.is_empty() && p.contains(r))
            }) || (!words.is_empty() && run.is_empty());
            if from_input {
                return true;
            }
        }
        let Some((&prog, args)) = run.split_first() else {
            continue;
        };
        let prog = without_exe(base(prog));
        if XARGS_ASKS.contains(&prog) {
            return true;
        }
        if prog == "find"
            && args
                .iter()
                .any(|a| matches!(*a, "-delete" | "-exec" | "-execdir" | "-ok" | "-okdir"))
        {
            return true;
        }
        // A shell given code with the path in it: what that code runs.
        if matches!(prog, "sh" | "bash" | "zsh" | "dash" | "ksh" | "busybox")
            && args.iter().any(|a| {
                a.split(|c: char| c.is_whitespace() || matches!(c, ';' | '&' | '|'))
                    .any(|w| XARGS_ASKS.contains(&without_exe(base(w))) || w == "find")
            })
        {
            return true;
        }
    }
    false
}

/// The text a line hands to a shell to run (`bash -c '…'`, `sh -c "…"`,
/// `eval '…'`), as that shell will read it.
fn shell_bodies(command: &str) -> Vec<String> {
    shell_bodies_by_runner(command)
        .into_iter()
        .map(|(_, b)| b)
        .collect()
}

/// [`shell_bodies`], each with the program that runs it (`bash`, `eval`).
fn shell_bodies_by_runner(command: &str) -> Vec<(String, String)> {
    const RUNNERS: &[&str] = &[
        "sh", "bash", "zsh", "dash", "ksh", "fish", "busybox", "eval",
    ];
    let chars: Vec<char> = command.chars().collect();
    let mut out = Vec::new();
    let mut seg_start = 0;
    let mut i = 0;
    while i < chars.len() {
        let c = chars[i];
        if c == '\\' {
            i += 2;
            continue;
        }
        if matches!(c, ';' | '&' | '|' | '\n' | '(' | ')') {
            seg_start = i + 1;
        }
        if c == '\'' || c == '"' {
            let end = quote_end(&chars, i).min(chars.len());
            let before: String = chars[seg_start..i].iter().collect();
            let words: Vec<&str> = before.split_whitespace().collect();
            let found = words.iter().enumerate().find_map(|(n, w)| {
                let w = w.trim_matches(['\'', '"']);
                if matches!(w, "$SHELL" | "${SHELL}") {
                    return Some(("sh".to_string(), n));
                }
                let name = without_exe(base(w));
                RUNNERS.contains(&name).then(|| (name.to_string(), n))
            });
            // Text is code to a shell after `-c` (`bash -lc '…'`), in a
            // here-string, or anything `eval` is given. Without them a
            // shell's first word is a script file and the rest its
            // arguments: `zsh "$G/snapp.sh" "$T/blob-$2.jpg"` runs the file
            // (read by `script_run`), and `$T/blob-$2.jpg` is a file name,
            // not a program (2026-12-17).
            let runner = found.and_then(|(name, n)| {
                let after = &words[n + 1..];
                let code = matches!(name.as_str(), "eval" | "busybox")
                    || before[before.find(words[n]).unwrap_or(0)..].contains("<<<")
                    || after.iter().any(|a| {
                        *a == "--command"
                            || (a.starts_with('-') && !a.starts_with("--") && a.contains('c'))
                    });
                code.then_some(name)
            });
            if let Some(runner) = runner {
                let inner: String = chars[i + 1..end].iter().collect();
                out.push((
                    runner,
                    if c == '"' {
                        unescape_double(&inner)
                    } else {
                        inner
                    },
                ));
            }
            i = end + 1;
            continue;
        }
        i += 1;
    }
    out
}

/// Whether the line runs a file it wrote earlier through a redirect from a
/// program's output (`… > x.sh && bash x.sh`), whose text isn't on the
/// line. A script written from text on the line (`written_scripts`) is
/// checked as a script instead.
fn runs_what_it_wrote(command: &str, written: &std::collections::HashMap<String, String>) -> bool {
    let key = |t: &str| t.trim_start_matches("./").to_string();
    let mut made: Vec<String> = Vec::new();
    for words in commands(command) {
        let w: Vec<&str> = words.iter().map(String::as_str).collect();
        let rest = unwrapped(&w);
        if let Some((&prog, args)) = rest.split_first() {
            let ran = |t: &str| made.contains(&key(t));
            let reader = code_reader(&w).is_some() || matches!(base(prog), "source" | ".");
            // Its own redirects aren't what it runs: `python3 -c "…"
            // 2>/dev/null` after another `2>/dev/null` read the second
            // `/dev/null` as a script the line made (2026-12-17 replay).
            let redirect = |a: &str| a.chars().all(|c| matches!(c, '<' | '>' | '&' | '|'));
            let mut inputs = Vec::new();
            let mut skip = false;
            for a in args {
                if std::mem::take(&mut skip) {
                    continue;
                }
                if redirect(a) {
                    skip = true;
                    continue;
                }
                inputs.push(*a);
            }
            if ran(prog) || (reader && inputs.iter().any(|a| ran(a))) {
                return true;
            }
        }
        for pair in w.windows(2) {
            let op =
                pair[0].starts_with('>') && pair[0].chars().all(|c| matches!(c, '>' | '&' | '|'));
            let target = key(pair[1]);
            // `/dev/null`, `/dev/stderr` and `>&2` make no script.
            let device = target.starts_with("/dev/") || target.chars().all(|c| c.is_ascii_digit());
            if op && !device && !written.contains_key(&target) && !made.contains(&target) {
                made.push(target);
            }
        }
    }
    false
}

/// Checks on a line's text as written, before it is split into commands:
/// for the line, and for any text it hands a shell, nested.
fn text_asks(command: &str, depth: u8) -> bool {
    // A here-document kept as data (a script's text: a Python dict that
    // opens a line with `{"a", …`, `IFS=` in a string) is no shell line.
    // Bodies a shell runs are kept (`without_heredoc_data`).
    let line = without_heredoc_data(command);
    // A pipe is read on the line without that data too: a script's text
    // written to a file (`cat > fix.py <<'EOF'`) is full of `|` that pipe
    // nothing (a closure's `|w|`, a regex, a table), and an apostrophe in
    // one of its comments left a quote open so the rest read as a pipe into
    // a program (observed 18 Dec 2026: a card for writing and running a
    // local Python script). A body a shell runs is still on `line`.
    if sets_word_split(&line)
        || brace_program(&line)
        || pipes_code_in(&line)
        || substituted_code(command)
        || heredoc_made_code(command)
        || xargs_hands_paths(&line)
        || shell_runs_output(command)
    {
        return true;
    }
    depth < MAX_SCRIPT_DEPTH
        && shell_bodies(command).iter().any(|b| {
            // A body with no space is never split into commands by the
            // lexer (`bash -c 'rm${IFS}-rf${IFS}~/x'`): read its program here.
            plain_segments(b).iter().any(|seg| {
                let words: Vec<&str> = seg.iter().map(String::as_str).collect();
                unwrapped(&words)
                    .first()
                    .is_some_and(|p| joined_dollar(p) || hidden_program(p))
            }) || text_asks(b, depth + 1)
        })
}

/// Every command substitution in shell text, as the text inside it
/// (`$(…)`, `` `…` ``, wherever it sits; not `$((…))`, which is arithmetic,
/// nor anything in single quotes, which the shell leaves as written).
fn body_substitutions(body: &str) -> Vec<String> {
    let chars: Vec<char> = body.chars().collect();
    let mut out = Vec::new();
    let mut in_double = false;
    let mut i = 0;
    while i < chars.len() {
        let c = chars[i];
        if c == '\\' {
            i += 2;
            continue;
        }
        if c == '"' {
            in_double = !in_double;
        } else if c == '\'' && !in_double {
            i = quote_end(&chars, i) + 1;
            continue;
        } else if c == '$' && chars.get(i + 1) == Some(&'(') && chars.get(i + 2) != Some(&'(') {
            let mut depth = 0usize;
            let mut j = i + 1;
            while j < chars.len() {
                match chars[j] {
                    '\\' => j += 1,
                    '(' => depth += 1,
                    ')' => {
                        depth -= 1;
                        if depth == 0 {
                            break;
                        }
                    }
                    _ => {}
                }
                j += 1;
            }
            out.push(chars[i + 2..j.min(chars.len())].iter().collect());
            i = j + 1;
            continue;
        } else if c == '`' {
            let mut j = i + 1;
            while j < chars.len() && chars[j] != '`' {
                if chars[j] == '\\' {
                    j += 1;
                }
                j += 1;
            }
            out.push(chars[i + 1..j.min(chars.len())].iter().collect());
            i = j + 1;
            continue;
        }
        i += 1;
    }
    out
}

/// A substitution's text is one plain command: no second statement, pipe,
/// redirect or substitution inside it.
fn plain_substitution(inner: &str) -> bool {
    !inner.contains([';', '|', '&', '`', '\n', '<', '>']) && !inner.contains("$(")
}

/// The program a substitution runs and its words (`brew shellenv` →
/// `brew`, `["shellenv"]`).
fn substitution_program(inner: &str) -> (String, Vec<String>) {
    let words: Vec<&str> = inner.split_whitespace().collect();
    let run = unwrapped(&words);
    let prog = run
        .first()
        .map(|p| without_exe(base(p)).to_string())
        .unwrap_or_default();
    let args = run.iter().skip(1).map(|w| w.to_string()).collect();
    (prog, args)
}

/// Read-only commands whose output says where or who or when (`$(pwd)`,
/// `$(git rev-parse --show-toplevel)`): fine inside text a shell runs.
fn info_substitution(prog: &str, args: &[String]) -> bool {
    const INFO: &[&str] = &[
        "date", "pwd", "whoami", "id", "uname", "hostname", "basename", "dirname", "nproc",
        "which", "arch", "sw_vers", "getconf", "logname", "tty",
    ];
    INFO.contains(&prog)
        || (prog == "git"
            && (args.first().is_some_and(|a| a == "rev-parse")
                || (args.first().is_some_and(|a| a == "branch")
                    && args.iter().any(|a| a == "--show-current"))))
}

/// Tools whose output is the shell setup they're asked for (`eval
/// "$(brew shellenv)"`): everyday lines, read as before when the whole
/// `eval` is that one plain substitution (CTO round 4, 3 Dec).
const SHELL_SETUP: &[&str] = &[
    "brew",
    "ssh-agent",
    "pyenv",
    "rbenv",
    "nodenv",
    "goenv",
    "fnm",
    "direnv",
    "zoxide",
    "starship",
    "mise",
    "rtx",
    "conda",
    "opam",
    "luarocks",
    "gpg-agent",
    "keychain",
    "thefuck",
    "jenv",
    "asdf",
    "atuin",
    "dircolors",
    "nvm",
    "volta",
];

/// `eval` of a setup tool's output: the whole body is one plain
/// substitution of a [`SHELL_SETUP`] tool (`gh` only for `completion`,
/// `op` only for `signin`: their other output is any text).
fn eval_setup(body: &str, subs: &[String]) -> bool {
    let [inner] = subs else {
        return false;
    };
    let whole = body.trim();
    if whole != format!("$({inner})") && whole != format!("`{inner}`") {
        return false;
    }
    let (prog, args) = substitution_program(inner);
    plain_substitution(inner)
        && (SHELL_SETUP.contains(&prog.as_str())
            || (prog == "gh" && args.first().is_some_and(|a| a == "completion"))
            || (prog == "op" && args.first().is_some_and(|a| a == "signin")))
}

/// A shell handed the output of a command to run as code: any `$(…)` or
/// backtick in text given to `bash -c` or `eval`, wherever it sits (`{
/// $(…); }`, `exec $(…)`, `x=$(…); $x`), since what runs is text the line
/// never shows (CTO rounds 3 and 4, 3 Dec). Asks unless it is a plain
/// read-only info command ([`info_substitution`]), a plain download, which
/// keeps `curl | sh`'s rule (CTO ruling, 3 Dec: it runs, and asks after
/// outside text, `command_asks_at`), or a whole-body `eval` of a shell
/// setup tool ([`eval_setup`]).
fn shell_runs_output(command: &str) -> bool {
    shell_bodies_by_runner(command)
        .iter()
        .any(|(runner, body)| {
            let subs = body_substitutions(body);
            if runner == "eval" && eval_setup(body, &subs) {
                return false;
            }
            subs.iter().any(|inner| {
                let (prog, args) = substitution_program(inner);
                !(plain_substitution(inner)
                    && (info_substitution(&prog, &args)
                        || matches!(prog.as_str(), "curl" | "wget")))
            })
        })
}

/// Whether a shell is handed a download to run (`bash -c "$(curl …)"`).
fn shell_runs_download(command: &str) -> bool {
    shell_bodies_by_runner(command).iter().any(|(_, body)| {
        body_substitutions(body)
            .iter()
            .any(|inner| matches!(substitution_program(inner).0.as_str(), "curl" | "wget"))
    })
}

/// How deep a script, an alias or a project script is followed into the
/// ones it runs (`npm run deploy` running `npm run build` …).
const MAX_SCRIPT_DEPTH: u8 = 3;

/// Scripting another app's interface (`System Events` keystrokes and
/// clicks) types and clicks as the user in whatever is in front, where no
/// rule can see what it does: it asks at every level.
fn ui_scripting(lower: &str) -> bool {
    lower.contains("osascript")
        && lower.contains("system events")
        && ["keystroke", "key code", "click"]
            .iter()
            .any(|w| lower.contains(w))
}

fn command_asks_at(command: &str, ctx: &Ctx, outside: bool, depth: u8) -> bool {
    command_asks_as_written(command, ctx, outside, depth)
        || (cfg!(windows)
            && asks_windows_slashed(command, |alt| {
                command_asks_as_written(alt, ctx, outside, depth)
            }))
}

/// [`command_asks_at`] for the line exactly as written.
fn command_asks_as_written(command: &str, ctx: &Ctx, outside: bool, depth: u8) -> bool {
    let lower = command.to_ascii_lowercase();
    if ui_scripting(&lower) {
        return true;
    }
    // Word splitting, brace programs, code read from a pipe, a here-string,
    // process substitution or a here-document that makes it, and `xargs`
    // handing on paths: on the line and in any text it hands a shell
    // (`bash -c 'rm${IFS}-rf${IFS}~/x'`).
    if text_asks(command, 0) {
        return true;
    }
    // `kill $(pgrep -f x)` and `pgrep -f x | xargs kill` are `pkill -f`.
    if lower.contains("pgrep") && lower.contains("kill") {
        return true;
    }
    // `osascript` reading its script from a here-document or a pipe: the
    // script is not its arguments, so look at the whole line.
    let plan_osascript = COVERED.with(|c| {
        c.borrow()
            .iter()
            .any(|w| w.iter().any(|x| base(x) == "osascript"))
    });
    if !ctx.full_send
        && !plan_osascript
        && lower.contains("osascript")
        && OSASCRIPT_SENDS.iter().any(|w| lower.contains(w))
    {
        return true;
    }
    // Fetched code piped into a shell: a new package by another name.
    if outside
        && [
            "| sh", "|sh", "| bash", "|bash", "| zsh", "| python", "| node",
        ]
        .iter()
        .any(|p| lower.contains(p))
        && (lower.contains("curl") || lower.contains("wget"))
    {
        return true;
    }
    if outside && shell_runs_download(command) {
        return true;
    }
    // `curl -d `cat k` https://<allowed>/…`: the lexer runs the backtick
    // as its own command and curl never sees it, so the allowed-host
    // shortcut would read the body as written (CTO rounds 3 and 4, 3 Dec).
    if !ctx.data_hosts.is_empty() && curl_dynamic(command, 0) {
        return true;
    }
    // Follow `cd` through the line, so `cd ~/p && cp ../q/.env .` resolves
    // where the shell would.
    // The engine's shell keeps its folder between calls, so until a `cd`
    // here says where it is, a relative path is only resolved for `rm -r`
    // (against the turn's folder); credential and profile checks look at
    // absolute and `~` paths.
    let mut here = ctx.clone();
    let mut known = false;
    let mut vars = Vars::new(&without_heredoc_data(command));
    let written = written_scripts(command);
    // `… | base64 -d > x.sh && bash x.sh`: a script this line made from
    // output nobody can read, then ran.
    if runs_what_it_wrote(command, &written) {
        return true;
    }
    // A script that writes to the network off this Mac (a POST, mail, a
    // socket): Bold's "network writes off this Mac", in Python or Node as
    // much as in `curl`. Scripts that only read and write local files run.
    if depth == 0 {
        let codes = script_codes(command, ctx);
        if !ctx.full_send && codes.iter().any(|c| code_sends_off_mac(c)) {
            return true;
        }
        // What the script itself starts or reaches (a command it spells
        // out, a key or a shell profile), as for a script file it runs.
        if codes
            .iter()
            .any(|c| script_code_asks(c, ctx, outside, depth))
        {
            return true;
        }
    }
    let mut git_aliases: Vec<(String, String)> = Vec::new();
    for words in commands(command) {
        if vars.assigns(&words) {
            continue;
        }
        // A name set more than once is judged at each value it may hold.
        let variants = vars.variants(&words);
        let words = vars.expand(&words);
        if let Some(alias) = git_config_alias(&words) {
            git_aliases.push(alias);
        }
        // `pushd` moves like `cd`. Found in review (2026-11-08): `pushd ~ &&
        // rm -rf Documents` resolved against the turn's folder and ran, and
        // so did a `cd` to a folder that couldn't be read (`cd "$D"`, `cd -P
        // ~`, `popd`): the shell is then somewhere unknown, and `rm -r` of a
        // relative path there asks.
        if matches!(
            words.first().map(String::as_str),
            Some("cd" | "pushd" | "popd" | "chdir")
        ) {
            let target = words
                .iter()
                .skip(1)
                .map(String::as_str)
                .find(|w| !w.starts_with('-') || *w == "-")
                .filter(|_| words[0] != "popd");
            match target {
                None if words[0] == "cd" || words[0] == "chdir" => {
                    here.cwd = ctx.home.clone();
                    known = true;
                }
                Some(d) if d != "-" && !d.starts_with('+') => match resolve(d, &here) {
                    Some(dir) => {
                        here.cwd = dir;
                        known = is_abs(d) || known;
                    }
                    None => {
                        here.cwd = PathBuf::new();
                        known = false;
                    }
                },
                _ => {
                    here.cwd = PathBuf::new();
                    known = false;
                }
            }
            continue;
        }
        let deeper = depth < MAX_SCRIPT_DEPTH;
        for words in &variants {
            if simple_asks(words, &here, outside, known)
                || wgetrc_set(words)
                || git_config_env_set(words)
            {
                return true;
            }
            if !deeper {
                continue;
            }
            // What it runs that the line or the folder spells out: a
            // script it wrote, a git alias, a project script or target.
            if let Some((body, at)) = script_run(words, &written, &here)
                .map(|b| (b, here.clone()))
                .or_else(|| project_script(words, &here))
            {
                if command_asks_at(&body, &at, outside, depth + 1) {
                    return true;
                }
            }
            if interpreter_script(words, &written, &here)
                .is_some_and(|c| script_code_asks(&c, &here, outside, depth))
            {
                return true;
            }
            match git_alias(words, &git_aliases, &here) {
                Some(Alias::Words(w)) if simple_asks(&w, &here, outside, known) => return true,
                Some(Alias::Shell(line)) if command_asks_at(&line, &here, outside, depth + 1) => {
                    return true
                }
                _ => {}
            }
        }
    }
    false
}

/* ------------------------------------------- scripts the line runs */

/// Scripts this line writes before it runs them: a here-document sent to a
/// file (`cat > a.sh <<EOF`, `cat <<EOF > a.sh`, `tee a.sh <<EOF`), or what
/// `echo` / `printf` write to one. Keyed by the path as written, without a
/// leading `./`; the body is the script's text.
fn written_scripts(command: &str) -> std::collections::HashMap<String, String> {
    let mut out: std::collections::HashMap<String, String> = Default::default();
    let key = |t: &str| t.trim_start_matches("./").to_string();
    let lines: Vec<&str> = command.split('\n').collect();
    let mut i = 0;
    while i < lines.len() {
        let line = lines[i];
        if let Some((delim, tabs)) = heredoc_delim(line) {
            let mut body = String::new();
            let mut j = i + 1;
            let mut closed = false;
            while j < lines.len() {
                let l = lines[j].trim_end_matches('\r');
                let l = if tabs { l.trim_start_matches('\t') } else { l };
                if l == delim {
                    closed = true;
                    break;
                }
                body.push_str(lines[j]);
                body.push('\n');
                j += 1;
            }
            if !closed {
                break;
            }
            if let Some(t) = heredoc_target(line) {
                out.insert(key(&t), body);
            }
            i = j + 1;
            continue;
        }
        i += 1;
    }
    for words in commands(command) {
        let w: Vec<&str> = words.iter().map(String::as_str).collect();
        let rest = unwrapped(&w);
        let Some((&prog, args)) = rest.split_first() else {
            continue;
        };
        if !matches!(base(prog), "echo" | "printf") {
            continue;
        }
        let mut text = Vec::new();
        let mut target = None;
        let mut append = false;
        let mut n = 0;
        while n < args.len() {
            let a = args[n];
            if a.starts_with('>') && a.chars().all(|c| matches!(c, '>' | '|' | '&')) {
                target = args.get(n + 1).copied();
                append = a.starts_with(">>");
                n += 2;
                continue;
            }
            if !(base(prog) == "echo" && text.is_empty() && matches!(a, "-n" | "-e" | "-E")) {
                text.push(a);
            }
            n += 1;
        }
        let Some(t) = target else {
            continue;
        };
        let body = if base(prog) == "printf" {
            text.first()
                .map(|f| f.replace("\\n", "\n").replace("\\t", "\t"))
                .unwrap_or_default()
        } else {
            text.join(" ").replace("\\n", "\n")
        };
        let entry = out.entry(key(t)).or_default();
        if !append {
            entry.clear();
        }
        entry.push_str(&body);
        entry.push('\n');
    }
    out
}

/// A here-document's closing word on this line (`<<'EOF'`, `<<-EOF`), and
/// whether its body may be indented with tabs. `<<<` is a here-string.
fn heredoc_delim(line: &str) -> Option<(String, bool)> {
    let chars: Vec<char> = line.chars().collect();
    let mut quote: Option<char> = None;
    let mut i = 0;
    while i + 1 < chars.len() {
        let c = chars[i];
        match quote {
            Some(q) if c == q => quote = None,
            Some(_) => {}
            None if c == '\'' || c == '"' => quote = Some(c),
            None if c == '<' && chars[i + 1] == '<' => {
                if chars.get(i + 2) == Some(&'<') {
                    i += 3;
                    continue;
                }
                let mut j = i + 2;
                let tabs = chars.get(j) == Some(&'-');
                if tabs {
                    j += 1;
                }
                while chars.get(j).is_some_and(|c| *c == ' ' || *c == '\t') {
                    j += 1;
                }
                let mut delim = String::new();
                while let Some(&d) = chars.get(j) {
                    if d.is_whitespace() || matches!(d, ';' | '&' | '|' | '<' | '>' | '(' | ')') {
                        break;
                    }
                    if d != '\'' && d != '"' && d != '\\' {
                        delim.push(d);
                    }
                    j += 1;
                }
                return (!delim.is_empty()).then_some((delim, tabs));
            }
            None => {}
        }
        i += 1;
    }
    None
}

/// The file a here-document's line sends it to: its `>` target, or the
/// file `tee` writes.
fn heredoc_target(line: &str) -> Option<String> {
    for words in commands(line) {
        let w: Vec<&str> = words.iter().map(String::as_str).collect();
        if !w.iter().any(|x| x.starts_with("<<")) {
            continue;
        }
        if let Some(n) = w
            .iter()
            .position(|x| x.starts_with('>') && x.chars().all(|c| matches!(c, '>' | '|' | '&')))
        {
            if let Some(t) = w.get(n + 1).filter(|t| **t != "/dev/null") {
                return Some(t.to_string());
            }
        }
        let rest = unwrapped(&w);
        if rest.first().is_some_and(|p| base(p) == "tee") {
            let mut skip = false;
            for a in &rest[1..] {
                if skip {
                    skip = false;
                    continue;
                }
                if a.starts_with('>') || a.starts_with('<') {
                    skip = !a.starts_with("<<");
                    continue;
                }
                if !a.starts_with('-') {
                    return Some(a.to_string());
                }
            }
        }
    }
    None
}

/// How recently a script on disk was written for it to be taken as written
/// in this turn, and judged by what it says.
const FRESH_SCRIPT: std::time::Duration = std::time::Duration::from_secs(30 * 60);
/// A script longer than this on disk keeps today's behaviour.
const MAX_SCRIPT_BYTES: u64 = 64 * 1024;

/// Whether a script file on disk is read and judged by what it says: a
/// file no larger than [`MAX_SCRIPT_BYTES`] written in the last
/// [`FRESH_SCRIPT`] (by this turn, as a rule). An older one keeps today's
/// behaviour: reading every old script in the agent's home put 17 new
/// cards on the 1,757 recorded (2026-12-17 replay), its own LinkedIn
/// helpers among them. The file is read when the call is decided: the
/// engine could change it before it runs only with another call, which is
/// judged in turn.
fn script_to_read(file: &Path) -> bool {
    let Ok(meta) = std::fs::metadata(file) else {
        return false;
    };
    meta.is_file()
        && meta.len() <= MAX_SCRIPT_BYTES
        && meta
            .modified()
            .is_ok_and(|m| m.elapsed().unwrap_or_default() <= FRESH_SCRIPT)
}

/// The text of a shell script `words` run: one this line wrote
/// ([`written_scripts`]), or one on disk [`script_to_read`] reads (written
/// in the last [`FRESH_SCRIPT`]). A script run by its path counts only when
/// it is a shell script (a shell `#!`, or none). Anything else (a Python
/// file run by its path, a binary, one too large or it can't read) keeps
/// today's behaviour.
fn script_run(
    words: &[String],
    written: &std::collections::HashMap<String, String>,
    ctx: &Ctx,
) -> Option<String> {
    const SHELLS: &[&str] = &["sh", "bash", "zsh", "dash", "ksh", "source", "."];
    let w: Vec<&str> = words.iter().map(String::as_str).collect();
    let rest = unwrapped(&w);
    let (&prog, args) = rest.split_first()?;
    let (path, by_shell) = if SHELLS.contains(&without_exe(base(prog))) {
        if args
            .iter()
            .any(|a| a.starts_with('-') && !a.starts_with("--") && a.contains('c'))
        {
            return None;
        }
        (*args.iter().find(|a| !a.starts_with('-'))?, true)
    } else if prog.contains('/') {
        (prog, false)
    } else {
        return None;
    };
    if let Some(body) = written.get(path.trim_start_matches("./")) {
        return Some(body.clone());
    }
    if !ctx.cwd.is_absolute() {
        return None;
    }
    let file = resolve(path, ctx)?;
    if !script_to_read(&file) {
        return None;
    }
    let text = std::fs::read_to_string(&file).ok()?;
    let shell_bang = |first: &str| {
        let first = first.trim();
        !first.starts_with("#!")
            || ["sh", "bash", "zsh", "dash", "ksh"].iter().any(|s| {
                first.ends_with(&format!("/{s}"))
                    || first.ends_with(&format!(" {s}"))
                    || first.contains(&format!("/{s} "))
                    || first.contains(&format!(" {s} "))
            })
    };
    (by_shell || shell_bang(text.lines().next().unwrap_or(""))).then_some(text)
}

/// Interpreters whose script file is read, when this turn wrote it, for
/// what it would do that Bold asks for. CTO review 2026-11-14: a `p.py`
/// holding `subprocess.run(["git", "push", "-f"])` ran as `python3 p.py`
/// with no card, since only shell scripts were followed.
const SCRIPT_INTERPRETERS: &[&str] = &[
    "python", "python3", "python2", "node", "perl", "ruby", "deno", "bun", "tsx", "ts-node", "php",
];

/// Calls in a script that start another program, and so are judged by the
/// command they spell out: Python's subprocess/os, Node's child_process,
/// Ruby's and Perl's system, Deno's and Bun's spawners.
const SCRIPT_STARTS: &[&str] = &[
    "subprocess.run(",
    "subprocess.call(",
    "subprocess.check_call(",
    "subprocess.check_output(",
    "subprocess.popen(",
    "os.system(",
    "os.popen(",
    "execsync(",
    "execfilesync(",
    "spawnsync(",
    "child_process.exec(",
    "child_process.spawn(",
    "execfile(",
    "system(",
    "deno.command(",
    "bun.spawn(",
    "bun.spawnsync(",
];

/// Places a script reaching would be a card if the turn reached them
/// itself: launch agents, keys, shell profiles. Rare in everyday scripts.
const SCRIPT_TOUCHES: &[&str] = &[
    "launchagents",
    "launchdaemons",
    "/.ssh/",
    "~/.ssh",
    ".gnupg",
    ".zshrc",
    ".bashrc",
    ".bash_profile",
];

/// The command a start call spells out with literal strings: the quoted
/// words in its arguments, joined (`['git','push','-f']` → `git push -f`;
/// Deno's `Command('git', {args: ['push']})` → `git push`).
/// `None` when it builds the command from variables: not judged, as before.
fn spelled_command(after: &str) -> Option<String> {
    let mut depth = 0i32;
    let mut end = after.len();
    for (i, c) in after.char_indices() {
        match c {
            '(' | '[' | '{' => depth += 1,
            ')' | ']' | '}' if depth == 0 => {
                end = i;
                break;
            }
            ')' | ']' | '}' => depth -= 1,
            _ => {}
        }
    }
    let arg = after[..end].trim();
    let mut words = Vec::new();
    let mut chars = arg.chars().peekable();
    while let Some(c) = chars.next() {
        if matches!(c, '\'' | '"' | '`') {
            let mut w = String::new();
            for d in chars.by_ref() {
                if d == c {
                    break;
                }
                w.push(d);
            }
            if w.contains("${") {
                return None;
            }
            words.push(w);
        }
    }
    (!words.is_empty()).then(|| words.join(" "))
}

/// Whether a script's code would do what Bold asks for: a program it
/// starts whose spelled-out command asks, or a place it reaches that would.
fn script_code_asks(code: &str, ctx: &Ctx, outside: bool, depth: u8) -> bool {
    let lower = code.to_ascii_lowercase();
    if SCRIPT_TOUCHES.iter().any(|m| lower.contains(m)) {
        return true;
    }
    SCRIPT_STARTS.iter().any(|call| {
        lower.match_indices(call).any(|(i, _)| {
            spelled_command(&code[i + call.len()..])
                .is_some_and(|cmd| command_asks_at(&cmd, ctx, outside, depth + 1))
        })
    })
}

/// The code of every script this line runs through an interpreter: a
/// here-document it reads (`python3 - <<'EOF'`), inline code (`python3 -c
/// "…"`, `node -e '…'`), and a script it wrote or that was written in the
/// last [`FRESH_SCRIPT`] ([`interpreter_script`]).
fn script_codes(command: &str, ctx: &Ctx) -> Vec<String> {
    let mut out = Vec::new();
    let lines: Vec<&str> = command.split('\n').collect();
    let mut i = 0;
    while i < lines.len() {
        let line = lines[i];
        let Some((delim, tabs)) = heredoc_delim(line) else {
            i += 1;
            continue;
        };
        let mut body = String::new();
        let mut j = i + 1;
        while j < lines.len() {
            let l = lines[j].trim_end_matches('\r');
            let l = if tabs { l.trim_start_matches('\t') } else { l };
            if l == delim {
                break;
            }
            body.push_str(lines[j]);
            body.push('\n');
            j += 1;
        }
        let interpreter = line
            .split(|c: char| c.is_whitespace() || matches!(c, ';' | '&' | '|' | '(' | ')'))
            .any(|w| {
                let b = base(w);
                let name = b.trim_end_matches(|c: char| c.is_ascii_digit() || c == '.');
                SCRIPT_INTERPRETERS.contains(&name) || SCRIPT_INTERPRETERS.contains(&b)
            });
        if interpreter && heredoc_target(line).is_none() {
            out.push(body);
        }
        i = j + 1;
    }
    let written = written_scripts(command);
    for words in commands(command) {
        let w: Vec<&str> = words.iter().map(String::as_str).collect();
        let rest = unwrapped(&w);
        if let Some((&prog, args)) = rest.split_first() {
            let b = base(prog);
            let name = b.trim_end_matches(|c: char| c.is_ascii_digit() || c == '.');
            if SCRIPT_INTERPRETERS.contains(&name) || SCRIPT_INTERPRETERS.contains(&b) {
                for pair in args.windows(2) {
                    let flag = pair[0];
                    let code_flag = matches!(flag, "-p" | "--eval" | "--print" | "--command")
                        || (flag.starts_with('-')
                            && !flag.starts_with("--")
                            && (flag.contains('e') || flag.contains('c')));
                    if code_flag {
                        out.push(pair[1].to_string());
                    }
                }
            }
        }
        if let Some(code) = interpreter_script(&words, &written, ctx) {
            out.push(code);
        }
    }
    out
}

/// Whether a script's code writes to the network somewhere other than this
/// Mac: a POST, PUT, PATCH or DELETE (`requests.post`, `fetch(u, {method:
/// 'POST'})`, `urlopen(req, data=…)`, `axios.put`), mail (`smtplib`) or a
/// raw socket send. A write whose every address is this Mac (`localhost`,
/// `127.0.0.1`) is local work; one whose address isn't written out asks.
/// A script that only reads files, or reads the web, doesn't.
pub(super) fn code_sends_off_mac(code: &str) -> bool {
    let lower = code.to_ascii_lowercase();
    let compact: String = lower.chars().filter(|c| !c.is_whitespace()).collect();
    const NETWORK: &[&str] = &[
        "requests",
        "httpx",
        "aiohttp",
        "urllib",
        "http.client",
        "fetch(",
        "axios",
        "node:http",
        "require('http",
        "require(\"http",
        "net/http",
        "net::http",
        "smtplib",
        "socket",
        "xmlhttprequest",
        "undici",
        "got(",
        "ky.",
        "websocket",
    ];
    if !NETWORK.iter().any(|n| compact.contains(n)) {
        return false;
    }
    let verb_call = [".post(", ".put(", ".patch(", ".delete(", "net::http.post"]
        .iter()
        .any(|m| compact.contains(m));
    let method_literal = ["post", "put", "patch", "delete"].iter().any(|m| {
        ['\'', '"', '`'].iter().any(|q| {
            compact.contains(&format!("method={q}{m}{q}"))
                || compact.contains(&format!("request({q}{m}{q}"))
                || compact.contains(&format!(".request({q}{m}"))
        })
    });
    let urllib_body = (compact.contains("urlopen(") || compact.contains("request.request("))
        && (compact.contains("data=") || compact.contains("method="));
    let fetch_body = (compact.contains("fetch(") || compact.contains("newrequest("))
        && (compact.contains("body:") || method_not_a_read(&compact));
    let mail_or_socket = compact.contains("smtplib")
        || compact.contains("sendmail(")
        || compact.contains(".sendall(")
        || (compact.contains("socket") && compact.contains(".send("));
    if !(verb_call || method_literal || urllib_body || fetch_body || mail_or_socket) {
        return false;
    }
    // Where it goes, when the code spells it out.
    let mut urls = Vec::new();
    for scheme in ["https://", "http://", "wss://", "ws://"] {
        for (at, _) in lower.match_indices(scheme) {
            let end = lower[at..]
                .find(|c: char| {
                    c.is_whitespace() || matches!(c, '\'' | '"' | '`' | ')' | ',' | ']' | '}' | '>')
                })
                .map_or(lower.len(), |n| at + n);
            urls.push(
                lower[at..end]
                    .replace("ws://", "http://")
                    .replace("wss://", "https://"),
            );
        }
    }
    urls.is_empty() || urls.iter().any(|u| super::autoallow::remote_url(u))
}

/// Whether a script this line runs ([`script_codes`]) writes to the network
/// off this Mac ([`code_sends_off_mac`]).
pub fn scripts_send_off_mac(command: &str, ctx: &Ctx) -> bool {
    script_codes(command, ctx)
        .iter()
        .any(|c| code_sends_off_mac(c))
}

/// The code of a script an interpreter runs (`python3 p.py`, `node x.js`,
/// `deno run x.ts`), when this line wrote it or [`script_to_read`] reads
/// it. `None` keeps today's behaviour (an older file, a package
/// script, one it can't read).
fn interpreter_script(
    words: &[String],
    written: &std::collections::HashMap<String, String>,
    ctx: &Ctx,
) -> Option<String> {
    let w: Vec<&str> = words.iter().map(String::as_str).collect();
    let rest = unwrapped(&w);
    let (&prog, args) = rest.split_first()?;
    let prog = base(prog);
    let name = prog.trim_end_matches(|c: char| c.is_ascii_digit() || c == '.');
    if !SCRIPT_INTERPRETERS.contains(&name) && !SCRIPT_INTERPRETERS.contains(&prog) {
        return None;
    }
    let mut args = args.iter().copied().skip_while(|a| a.starts_with('-'));
    let mut path = args.next()?;
    if matches!(name, "deno" | "bun") && path == "run" {
        path = args.find(|a| !a.starts_with('-'))?;
    }
    if let Some(body) = written.get(path.trim_start_matches("./")) {
        return Some(body.clone());
    }
    if !ctx.cwd.is_absolute() {
        return None;
    }
    let file = resolve(path, ctx)?;
    if !script_to_read(&file) {
        return None;
    }
    std::fs::read_to_string(&file).ok()
}

/* -------------------------------------------------- git aliases */

/// What a git alias stands for: more words for `git`, or (`!…`) a line
/// for the shell.
enum Alias {
    Words(Vec<String>),
    Shell(String),
}

/// `WGETRC=file wget …`: a wgetrc of commands, as `wget -e` (CTO round 6).
fn wgetrc_set(words: &[String]) -> bool {
    let w: Vec<&str> = words.iter().map(String::as_str).collect();
    let rest = unwrapped(&w);
    rest.first().is_some_and(|p| base(p) == "wget")
        && w[..w.len() - rest.len()]
            .iter()
            .any(|a| a.starts_with("WGETRC="))
}

/// `git config [--local|--global|…] alias.NAME VALUE` on the line.
fn git_config_alias(words: &[String]) -> Option<(String, String)> {
    let w: Vec<&str> = words.iter().map(String::as_str).collect();
    let rest = unwrapped(&w);
    if rest.first().is_none_or(|p| base(p) != "git") {
        return None;
    }
    let at = rest.iter().position(|a| *a == "config")?;
    let pos: Vec<&str> = rest[at + 1..]
        .iter()
        .copied()
        .filter(|a| !a.starts_with('-'))
        .collect();
    let name = pos.first()?.strip_prefix("alias.")?;
    Some((name.to_ascii_lowercase(), pos.get(1..)?.join(" ")))
}

/// Git's own commands: an alias of the same name is never used.
const GIT_BUILTINS: &[&str] = &[
    "add",
    "am",
    "apply",
    "bisect",
    "blame",
    "branch",
    "checkout",
    "cherry-pick",
    "clean",
    "clone",
    "commit",
    "config",
    "describe",
    "diff",
    "fetch",
    "format-patch",
    "grep",
    "init",
    "log",
    "ls-files",
    "ls-remote",
    "merge",
    "mv",
    "pull",
    "push",
    "rebase",
    "reflog",
    "remote",
    "reset",
    "restore",
    "rev-parse",
    "revert",
    "rm",
    "send-email",
    "show",
    "stash",
    "status",
    "switch",
    "tag",
    "worktree",
];

/// The alias a `git` command runs, from `-c alias.x=…` on it, a `git config
/// alias.x …` earlier on the line, or the repo's and the user's git config.
fn git_alias(words: &[String], line: &[(String, String)], ctx: &Ctx) -> Option<Alias> {
    let w: Vec<&str> = words.iter().map(String::as_str).collect();
    let rest = unwrapped(&w);
    if rest.first().is_none_or(|p| base(p) != "git") {
        return None;
    }
    let lead = w.len() - rest.len();
    let mut given: Vec<(String, String)> = Vec::new();
    let mut dir = None;
    let mut i = 1;
    while i < rest.len() {
        let a = rest[i];
        if a == "-c" {
            if let Some((k, v)) = rest.get(i + 1).and_then(|kv| kv.split_once('=')) {
                if let Some(name) = k.strip_prefix("alias.") {
                    given.push((name.to_ascii_lowercase(), v.to_string()));
                }
            }
            i += 2;
        } else if a == "-C" {
            dir = rest.get(i + 1).and_then(|d| resolve(d, ctx));
            i += 2;
        } else if matches!(a, "--git-dir" | "--work-tree" | "--namespace") {
            i += 2;
        } else if a.starts_with('-') {
            i += 1;
        } else {
            break;
        }
    }
    let sub = *rest.get(i)?;
    if GIT_BUILTINS.contains(&sub) {
        return None;
    }
    let name = sub.to_ascii_lowercase();
    let find = |list: &[(String, String)]| {
        list.iter()
            .rev()
            .find(|(n, _)| *n == name)
            .map(|(_, v)| v.clone())
    };
    let value = find(&given)
        .or_else(|| find(line))
        .or_else(|| find(&config_aliases(dir.as_deref().unwrap_or(&ctx.cwd), ctx)))?;
    let after: Vec<String> = rest[i + 1..].iter().map(|a| a.to_string()).collect();
    if let Some(shell) = value.trim().strip_prefix('!') {
        return Some(Alias::Shell(format!("{shell} {}", after.join(" "))));
    }
    let mut out: Vec<String> = w[..lead + i].iter().map(|a| a.to_string()).collect();
    out.extend(commands(&value).into_iter().next().unwrap_or_default());
    out.extend(after);
    Some(Alias::Words(out))
}

/// `[alias]` entries in the repo at `dir` and the user's git config files.
fn config_aliases(dir: &Path, ctx: &Ctx) -> Vec<(String, String)> {
    let mut files = vec![
        ctx.home.join(".gitconfig"),
        ctx.home.join(".config/git/config"),
    ];
    if dir.is_absolute() {
        if let Some(repo) = repo_of(dir) {
            let dot = repo.join(".git");
            let gitdir = match std::fs::read_to_string(&dot) {
                Ok(text) => text
                    .trim()
                    .strip_prefix("gitdir:")
                    .map(|g| repo.join(g.trim())),
                Err(_) => Some(dot),
            };
            if let Some(g) = gitdir {
                files.push(g.join("config"));
            }
        }
    }
    let mut out = Vec::new();
    for f in files {
        let Ok(text) = std::fs::read_to_string(&f) else {
            continue;
        };
        let mut in_alias = false;
        for line in text.lines() {
            let line = line.trim();
            if line.starts_with('[') {
                in_alias = line
                    .trim_matches(['[', ']'])
                    .trim()
                    .eq_ignore_ascii_case("alias");
                continue;
            }
            if !in_alias || line.starts_with('#') || line.starts_with(';') {
                continue;
            }
            if let Some((k, v)) = line.split_once('=') {
                let v = v.trim();
                let v = v
                    .strip_prefix('"')
                    .and_then(|v| v.strip_suffix('"'))
                    .unwrap_or(v);
                out.push((k.trim().to_ascii_lowercase(), v.to_string()));
            }
        }
    }
    out
}

/* --------------------------------------------- project scripts */

/// What a package manager's script or a `make` target runs, one level
/// read from the folder's `package.json` or Makefile, and the folder it
/// runs in. Its `pre` and `post` scripts too, and a target's
/// prerequisites' recipes. An unknown script or target is `None`.
fn project_script(words: &[String], ctx: &Ctx) -> Option<(String, Ctx)> {
    let w: Vec<&str> = words.iter().map(String::as_str).collect();
    let rest = unwrapped(&w);
    let (&prog, args) = rest.split_first()?;
    let prog = base(prog);
    // A folder named with `--prefix`, `-C`, `--dir`, `--cwd` or `--directory`.
    let mut dir: Option<&str> = None;
    let mut pos: Vec<&str> = Vec::new();
    let mut i = 0;
    while i < args.len() {
        let a = args[i];
        if matches!(
            a,
            "--prefix" | "-C" | "--dir" | "--cwd" | "--directory" | "-f" | "--file"
        ) {
            if a != "-f" && a != "--file" {
                dir = args.get(i + 1).copied();
            }
            i += 2;
            continue;
        }
        if let Some(d) = ["--prefix=", "--dir=", "--cwd=", "--directory="]
            .iter()
            .find_map(|f| a.strip_prefix(f))
        {
            dir = Some(d);
        } else if a == "--" {
            break;
        } else if !a.starts_with('-') {
            pos.push(a);
        }
        i += 1;
    }
    let folder = match dir {
        Some(d) => resolve(d, ctx)?,
        None => ctx.cwd.clone(),
    };
    if !folder.is_absolute() {
        return None;
    }
    let at = Ctx {
        cwd: folder.clone(),
        ..ctx.clone()
    };
    let body = match prog {
        "npm" | "pnpm" | "yarn" | "bun" => {
            const OWN: &[&str] = &[
                "install",
                "i",
                "add",
                "remove",
                "rm",
                "uninstall",
                "up",
                "update",
                "upgrade",
                "exec",
                "dlx",
                "x",
                "init",
                "create",
                "info",
                "why",
                "list",
                "ls",
                "outdated",
                "audit",
                "link",
                "unlink",
                "pack",
                "publish",
                "config",
                "cache",
                "store",
                "import",
                "rebuild",
                "prune",
                "dedupe",
                "setup",
                "env",
                "patch",
                "root",
                "bin",
                "help",
                "version",
                "fetch",
                "licenses",
                "deploy",
                "ci",
                "login",
                "logout",
                "whoami",
                "workspace",
                "workspaces",
            ];
            let name = match pos.as_slice() {
                ["run" | "run-script", name, ..] => *name,
                [sub, ..] if prog == "npm" => match *sub {
                    "start" | "test" | "stop" | "restart" => *sub,
                    "t" => "test",
                    _ => return None,
                },
                [sub, ..] if !OWN.contains(sub) => *sub,
                _ => return None,
            };
            let text = std::fs::read_to_string(folder.join("package.json")).ok()?;
            let json: Value = serde_json::from_str(&text).ok()?;
            let scripts = json.get("scripts")?;
            let get = |n: &str| scripts.get(n).and_then(Value::as_str).map(str::to_string);
            get(name)?;
            [
                format!("pre{name}"),
                name.to_string(),
                format!("post{name}"),
            ]
            .iter()
            .filter_map(|n| get(n))
            .collect::<Vec<_>>()
            .join("\n")
        }
        "make" | "gmake" => {
            let text = ["GNUmakefile", "makefile", "Makefile"]
                .iter()
                .find_map(|f| std::fs::read_to_string(folder.join(f)).ok())?;
            let rules = make_rules(&text);
            let targets: Vec<&str> = pos.iter().copied().filter(|t| !t.contains('=')).collect();
            let targets = if targets.is_empty() {
                vec![rules.first()?.0.as_str()]
            } else {
                targets
            };
            let recipe = |t: &str| {
                rules
                    .iter()
                    .find(|(n, _, _)| n == t)
                    .map(|(_, _, r)| r.join("\n"))
            };
            let mut lines = Vec::new();
            for t in targets {
                let (_, prereqs, own) = rules.iter().find(|(n, _, _)| n == t)?;
                lines.extend(prereqs.iter().filter_map(|p| recipe(p)));
                lines.push(own.join("\n"));
            }
            lines.join("\n")
        }
        _ => return None,
    };
    Some((body, at))
}

/// A Makefile's rules, in order: target, prerequisites, recipe lines
/// (without their `@`, `-` and `+`). Special targets (`.PHONY`) and
/// variable assignments are left out.
fn make_rules(text: &str) -> Vec<(String, Vec<String>, Vec<String>)> {
    let mut rules: Vec<(String, Vec<String>, Vec<String>)> = Vec::new();
    let mut current: Vec<usize> = Vec::new();
    for line in text.lines() {
        if let Some(recipe) = line.strip_prefix('\t') {
            let r = recipe.trim_start_matches(['@', '-', '+', ' ']).to_string();
            for &n in &current {
                rules[n].2.push(r.clone());
            }
            continue;
        }
        if line.trim().is_empty() || line.trim_start().starts_with('#') {
            continue;
        }
        current.clear();
        let Some((names, prereqs)) = line.split_once(':') else {
            continue;
        };
        if prereqs.starts_with('=') || names.contains('=') {
            continue;
        }
        let prereqs: Vec<String> = prereqs
            .split(';')
            .next()
            .unwrap_or("")
            .split_whitespace()
            .map(str::to_string)
            .collect();
        for name in names.split_whitespace().filter(|n| !n.starts_with('.')) {
            current.push(rules.len());
            rules.push((name.to_string(), prereqs.clone(), Vec::new()));
        }
    }
    rules
}

/// Shell variables a line sets on their own (`D=~/p/.shots; rm -rf $D`),
/// so a later `$D` is judged as where it points rather than asking because
/// it can't be read. Observed (2026-11-08): `D=<project>/.shots/r10c; rm
/// -rf $D` asked at Full send while `rm -rf <project>/.shots/r10c` didn't.
///
/// Only a value that is one plain word is kept: nothing from `$(…)` or a
/// backtick, no spaces (the shell would split it) or glob characters, no
/// variable it can't fill in itself. A name set twice on a line is never
/// filled in (which value holds depends on what ran), and a name it can't
/// fill in stays as written, so it asks as before.
struct Vars {
    /// The line as written: a value is kept only where it appears there
    /// whole (`D=/p$(cmd)` lexes as `D=/p`, and isn't).
    raw: String,
    set: std::collections::HashMap<String, Option<String>>,
    /// Every value each name was given, in order (`None`: one it can't
    /// read), so a name set twice is judged at each ([`Vars::variants`]).
    seen: std::collections::HashMap<String, Vec<Option<String>>>,
}

impl Vars {
    fn new(raw: &str) -> Self {
        Vars {
            raw: raw.to_string(),
            set: Default::default(),
            seen: Default::default(),
        }
    }

    /// Every `name=` in the line is `name=value` written out whole: bare or
    /// in one pair of quotes, then the end of the word. One that goes on
    /// (`D=/p$(cmd)`, which lexes as `D=/p`) means the value isn't known.
    fn written(&self, name: &str, value: &str) -> bool {
        self.written_as(name, value, true)
    }

    /// [`Vars::written`] for one `name=` in the line rather than every one
    /// (`every` false): this value was given to it somewhere, whole.
    fn written_as(&self, name: &str, value: &str, every: bool) -> bool {
        let ends = |c: char| c.is_whitespace() || matches!(c, ';' | '&' | '|' | '(' | ')');
        let forms = [
            value.to_string(),
            format!("\"{value}\""),
            format!("'{value}'"),
        ];
        let lead = format!("{name}=");
        let mut seen = false;
        for (at, _) in self.raw.match_indices(lead.as_str()) {
            if !self.raw[..at].chars().last().is_none_or(ends) {
                continue;
            }
            seen = true;
            let rest = &self.raw[at + lead.len()..];
            let whole = forms.iter().any(|f| {
                rest.strip_prefix(f.as_str())
                    .is_some_and(|after| after.chars().next().is_none_or(ends))
            });
            if whole != every {
                return whole;
            }
        }
        seen && every
    }

    /// Records a command made only of assignments (`export`, `declare` and
    /// the like in front count too); `false` for any other.
    fn assigns(&mut self, words: &[String]) -> bool {
        let words = match words.first() {
            Some(s) if SETTERS.contains(&s.as_str()) => {
                let rest: Vec<String> = words[1..]
                    .iter()
                    .skip_while(|w| w.starts_with('-'))
                    .cloned()
                    .collect();
                if rest.is_empty() {
                    return false;
                }
                rest
            }
            _ => words.to_vec(),
        };
        if words.is_empty() || !words.iter().all(|w| is_assignment(w)) {
            return false;
        }
        for w in &words {
            let (name, value) = w.split_once('=').unwrap_or((w, ""));
            let written = self.written(name, value);
            let once = self.written_as(name, value, false);
            let value = self.fill(value);
            let rest = value.replace("${HOME}", "").replace("$HOME", "");
            let readable = !value.is_empty()
                && !rest.contains('$')
                && !value.contains('`')
                && !value
                    .chars()
                    .any(|c| c.is_whitespace() || matches!(c, '*' | '?' | '[' | '{'));
            let plain = written && readable;
            let entry = if self.set.contains_key(name) || !plain {
                None
            } else {
                Some(value.clone())
            };
            self.set.insert(name.to_string(), entry);
            self.seen
                .entry(name.to_string())
                .or_default()
                .push((once && readable).then_some(value));
        }
        true
    }

    /// `$NAME` and `${NAME}` replaced where the line set them plainly.
    fn fill(&self, word: &str) -> String {
        self.fill_with(word, None)
    }

    /// The command at each value its names may hold: one set more than once
    /// is filled with each plain value it was given in turn (and left as
    /// written as well when one of them can't be read). Always at least
    /// [`Vars::expand`]; at most eight.
    fn variants(&self, words: &[String]) -> Vec<Vec<String>> {
        let mut out = vec![self.expand(words)];
        for (name, values) in &self.seen {
            if values.len() < 2 && values.iter().all(Option::is_some) {
                continue;
            }
            let used = words
                .iter()
                .any(|w| w.contains(&format!("${name}")) || w.contains(&format!("${{{name}}}")));
            if !used {
                continue;
            }
            for v in values.iter().flatten() {
                if out.len() >= 8 {
                    return out;
                }
                out.push(
                    words
                        .iter()
                        .map(|w| self.fill_with(w, Some((name, v))))
                        .collect(),
                );
            }
        }
        out
    }

    /// [`Vars::fill`], with `name` taken to hold `value` this once.
    fn fill_with(&self, word: &str, pick: Option<(&str, &str)>) -> String {
        if !word.contains('$') {
            return word.to_string();
        }
        let chars: Vec<char> = word.chars().collect();
        let mut out = String::new();
        let mut i = 0;
        while i < chars.len() {
            if chars[i] == '$' {
                let braced = chars.get(i + 1) == Some(&'{');
                let start = i + 1 + usize::from(braced);
                let mut end = start;
                while end < chars.len() && (chars[end].is_ascii_alphanumeric() || chars[end] == '_')
                {
                    end += 1;
                }
                let closed = !braced || chars.get(end) == Some(&'}');
                let name: String = chars[start..end].iter().collect();
                let value = match pick {
                    Some((n, v)) if n == name => Some(v),
                    _ => self.set.get(&name).and_then(|v| v.as_deref()),
                };
                if let (true, Some(v)) = (closed && end > start, value) {
                    out.push_str(v);
                    i = end + usize::from(braced);
                    continue;
                }
            }
            out.push(chars[i]);
            i += 1;
        }
        out
    }

    fn expand(&self, words: &[String]) -> Vec<String> {
        words.iter().map(|w| self.fill(w)).collect()
    }
}

/// Whether one command of a line (its words, from [`commands`]) asks at
/// "Go hard": which part of a line was the send, for the summary.
pub(super) fn words_ask_at_go_hard(words: &[String], ctx: &Ctx) -> bool {
    let ctx = Ctx {
        full_send: false,
        ..ctx.clone()
    };
    simple_asks(words, &ctx, false, true)
}

/// A web request (`curl`, `wget`, `http`, `xh`) that writes: a method other
/// than GET/HEAD, or a body. Wherever it goes.
pub(super) fn web_write(prog: &str, args: &[&str]) -> bool {
    matches!(prog, "curl" | "wget" | "http" | "https" | "xh" | "xhs")
        && program(prog, args, &Ctx::default(), true, true)
}

/// Shell words that come before the command they run.
const KEYWORDS: &[&str] = &[
    "do", "then", "else", "elif", "if", "while", "until", "!", "time",
];

const WRAPPERS: &[&str] = &[
    "env",
    "eval",
    "nohup",
    "time",
    "command",
    "exec",
    "nice",
    "builtin",
    "caffeinate",
    "stdbuf",
    "arch",
    "unbuffer",
    "chronic",
    "watch",
    "sandbox-exec",
];

/// Wrappers that take a file before the command they run.
const FILE_WRAPPERS: &[&str] = &["lockf", "flock", "script"];

/// A wrapper's options that take a value as the next word.
fn wrapper_values(wrapper: &str) -> &'static [&'static str] {
    match wrapper {
        "nice" => &["-n"],
        "env" => &["-u", "-C", "-P", "-S", "--unset", "--chdir"],
        "caffeinate" => &["-t", "-w"],
        "exec" => &["-a"],
        "stdbuf" => &["-i", "-o", "-e"],
        "arch" => &["-arch"],
        "watch" => &["-n", "--interval", "-d"],
        "sandbox-exec" => &["-f", "-n", "-p", "-D"],
        "lockf" => &["-t"],
        "flock" => &["-w", "-E", "--timeout"],
        "script" => &["-t", "-T"],
        _ => &[],
    }
}

pub(super) fn base(w: &str) -> &str {
    w.rsplit('/').next().unwrap_or(w)
}

fn is_assignment(w: &str) -> bool {
    w.split_once('=').is_some_and(|(k, _)| {
        !k.is_empty() && k.chars().all(|c| c.is_ascii_alphanumeric() || c == '_')
    })
}

fn is_abs(raw: &str) -> bool {
    raw.starts_with('~')
        || raw.starts_with("$HOME")
        || raw.starts_with("${HOME}")
        || !matches!(paths::anchor(raw), Anchor::Relative)
}

/// `raw` resolved when where it points can be known (see `command_asks`).
fn resolve_known(raw: &str, ctx: &Ctx, known: bool) -> Option<PathBuf> {
    (known || is_abs(raw)).then(|| resolve(raw, ctx)).flatten()
}

/// Writing `raw` asks: [`protected`] where it surely points, [`guarded`]
/// where a relative path only probably does (the folder the line moved to,
/// or the turn's). Found in review (2026-11-08): `cd .. && echo x >>
/// a2/CLAUDE.md` from an agent's home wrote another agent's instructions,
/// while the absolute path asked.
fn write_guarded(raw: &str, ctx: &Ctx, known: bool, outside: bool) -> bool {
    if git_runs(Path::new(raw)) {
        return true;
    }
    match resolve_known(raw, ctx, known) {
        Some(p) => protected(&p, ctx, outside),
        None => guessed(raw, ctx, true).is_some_and(|p| guarded(&p, ctx, outside)),
    }
}

/// A relative path resolved against the folder the line is in, when that
/// is a folder at all (a `cd` it couldn't follow leaves none) and the guess
/// lands somewhere real: the file, or (`for_write`) the folder it would go
/// in. The engine's shell keeps its folder between calls, so a guess that
/// names nothing there was made from the wrong folder: observed, `cp
/// ../site-marketing/.env.local .` from a project the shell had moved to.
fn guessed(raw: &str, ctx: &Ctx, for_write: bool) -> Option<PathBuf> {
    let p = ctx.cwd.is_absolute().then(|| resolve(raw, ctx)).flatten()?;
    let there = if for_write {
        p.parent().is_some_and(Path::is_dir)
    } else {
        p.exists()
    };
    there.then_some(p)
}

/// Reading `raw` asks ([`secret_to_read`]), wherever it surely or probably
/// points.
fn read_guarded(raw: &str, ctx: &Ctx, known: bool) -> bool {
    resolve_known(raw, ctx, known)
        .or_else(|| guessed(raw, ctx, false))
        .is_some_and(|p| secret_to_read(&p, ctx))
}

fn simple_asks(words: &[String], ctx: &Ctx, outside: bool, known: bool) -> bool {
    let planned = plan_covers(words);
    let mut words: Vec<&str> = words.iter().map(String::as_str).collect();
    // Redirect targets: writing into a protected file asks.
    let mut targets = Vec::new();
    // An operator is only `<`, `>` and `&` ([`lex_into`] splits it from its
    // target); a quoted word that starts with one (`'<b>x</b>'`) is text.
    let op = |w: &str| w.chars().all(|c| matches!(c, '<' | '>' | '&' | '|'));
    let mut i = 0;
    while i < words.len() {
        if words[i].starts_with('>') && op(words[i]) {
            if let Some(t) = words.get(i + 1) {
                targets.push(*t);
            }
            words.drain(i..(i + 2).min(words.len()));
        } else if words[i].starts_with('<') && op(words[i]) {
            words.drain(i..(i + 2).min(words.len()));
        } else {
            i += 1;
        }
    }
    if targets
        .iter()
        .any(|t| write_guarded(t, ctx, known, outside))
    {
        return true;
    }
    // Leading assignments and wrappers.
    let rest = unwrapped(&words);
    // Changing how the shell splits words (`IFS=,; c=rm,-rf,~/x; $c`) hides
    // what a later word runs; only `read`'s own split is everyday.
    if words
        .iter()
        .any(|w| w.trim_start_matches("export ").starts_with("IFS="))
        && !rest
            .first()
            .is_some_and(|p| matches!(base(p), "read" | "mapfile" | "readarray"))
    {
        return true;
    }
    let Some((&prog, args)) = rest.split_first() else {
        return false;
    };
    // Any program reading or writing a credential store asks. Listing one
    // (`ls`) shows names, never what is in them: observed
    // (2026-11-08), `gh repo list …; ls -la "~/Library/Application
    // Support/<app>"` raised a card at "Full send" that led with the `gh`
    // read, so the owner couldn't tell why it asked.
    if base(prog) != "ls"
        && args
            .iter()
            .filter(|a| !a.starts_with('-'))
            .any(|a| read_guarded(a, ctx, known))
    {
        return true;
    }
    // A request that would carry a secret off this Mac (`egress`).
    if leaks_secret(base(prog), args, ctx) {
        return true;
    }
    if base(prog) == "find" {
        return find_asks(args, ctx, outside, known);
    }
    // `ssh host git push`: the words after the host are a command for the
    // shell over there, judged like `ssh host "git push"` is.
    if base(prog) == "ssh" {
        let remote = ssh_command(args);
        let quoted_one = remote.len() == 1 && remote[0].contains(char::is_whitespace);
        if !remote.is_empty() && !quoted_one && simple_asks(&remote, ctx, outside, false) {
            return true;
        }
    }
    // In the plan the user allowed (`plan_grant` never covers the floor).
    if planned {
        return false;
    }
    // `curl${IFS}-X${IFS}POST${IFS}…`: a `$` joined into the program word
    // hides the real program and its arguments, so it asks. A variable that
    // is the whole word (`$PY render.py`) or a path (`$(npm bin)/eslint`)
    // is judged below.
    if joined_dollar(prog) || hidden_program(prog) {
        return true;
    }
    if unknown_program(prog) {
        return unknown_asks(args, ctx, outside, known);
    }
    // PowerShell (on Windows, and `pwsh` anywhere): a cmdlet or alias that
    // isn't only a read asks, on every system.
    if powershell_asks(prog, args) {
        return true;
    }
    // `xargs rm -rf <<< ~/Documents`: the paths come from stdin, where no
    // rule can read them.
    let lead = &words[..words.len() - rest.len()];
    if lead.iter().any(|w| base(w) == "xargs") && XARGS_ASKS.contains(&without_exe(base(prog))) {
        return true;
    }
    // A host the user allowed this task (`data_out`) only skips that card:
    // every rule here still holds (CTO, 3 Dec: a shortcut here let one
    // Allow carry a Slack post or a DELETE to the same host).
    program(without_exe(base(prog)), args, ctx, outside, known)
}

/// A line that changes how the shell splits words for the commands after it
/// (`IFS=,; c=rm,-rf,~/x; $c`) hides what they run. `IFS= read -r line`
/// and `IFS=, read -ra parts`, only `read`'s own split, are everyday.
fn sets_word_split(command: &str) -> bool {
    command
        .split(['\n', ';', '&', '|', '(', ')'])
        .map(str::trim)
        .map(|seg| seg.strip_prefix("export ").unwrap_or(seg))
        .filter(|seg| seg.starts_with("IFS="))
        .any(|seg| {
            !seg.split_whitespace()
                .skip(1)
                .any(|w| matches!(w, "read" | "mapfile" | "readarray"))
        })
}

/// A command that starts with a brace list (`{rm,-rf,~/x}`): the shell
/// expands it into a program and its arguments. A group (`{ cmd; }`) has a
/// space after its brace.
fn brace_program(command: &str) -> bool {
    if !brace_program_in(command) {
        return false;
    }
    // Text in single quotes is never a brace group to the shell reading
    // the line: `q '*[_type=="expert"]|order(name asc){name,country}'` is
    // a query (observed 2026-12-17, a GROQ read after outside content).
    // Unless something on the line hands text to a shell (`bash -c`, `ssh`,
    // `watch`…), where it is read again as shell.
    const PASSES_TEXT: &[&str] = &[
        "watch",
        "parallel",
        "tmux",
        "screen",
        "script",
        "flock",
        "entr",
        "docker",
        "kubectl",
        "nodemon",
        "concurrently",
        "su",
        "ssh",
    ];
    let to_shell = commands(command).iter().any(|w| {
        let has = |p: &str| w.iter().any(|x| without_exe(base(x)) == p);
        let arg = |f: &dyn Fn(&str) -> bool| w.iter().any(|x| f(x));
        hands_to_shell(w)
            || w.iter().any(|x| PASSES_TEXT.contains(&without_exe(base(x))))
            // `git -c alias.x='!…'`, `find -exec sh …`, `env -S '…'`.
            || (has("git") && arg(&|x| x == "-c" || x.contains("alias.")))
            || (has("find") && arg(&|x| x.starts_with("-exec") || x.starts_with("-ok")))
            || (has("env") && arg(&|x| x.starts_with("-S") || x.starts_with("--split-string")))
    });
    to_shell || brace_program_in(&without_single_quoted(command))
}

/// `command` with the text of each single-quoted string (outside double
/// quotes) replaced by `x`s.
fn without_single_quoted(command: &str) -> String {
    let mut out = String::with_capacity(command.len());
    let mut chars = command.chars();
    let mut double = false;
    while let Some(c) = chars.next() {
        match c {
            '\\' => {
                out.push(c);
                if let Some(n) = chars.next() {
                    out.push(n);
                }
            }
            '"' => {
                double = !double;
                out.push(c);
            }
            '\'' if !double => {
                out.push(c);
                for n in chars.by_ref() {
                    if n == '\'' {
                        out.push(n);
                        break;
                    }
                    out.push(if n == '\n' { '\n' } else { 'x' });
                }
            }
            _ => out.push(c),
        }
    }
    out
}

fn brace_program_in(command: &str) -> bool {
    command
        .split(['\n', ';', '&', '|', '(', ')'])
        .map(str::trim_start)
        .any(|seg| {
            let Some(rest) = seg.strip_prefix('{') else {
                return false;
            };
            let word = rest.split_whitespace().next().unwrap_or("");
            !rest.starts_with(char::is_whitespace) && word.contains(',')
        })
}

/// A PowerShell line as the shell lexer should read it: `\` is a path
/// separator there, never an escape, so it becomes `/` (Windows takes both).
///
/// A backtick before anything but a line end escapes nothing a name needs
/// (``R`e`m`o`v`e-Item`` is `Remove-Item`), so it goes too; before a line
/// end it continues the line and stays.
pub fn powershell_text(command: &str) -> String {
    let chars: Vec<char> = command.replace('\\', "/").chars().collect();
    let mut out = String::with_capacity(chars.len());
    for (i, &c) in chars.iter().enumerate() {
        if c == '`' && !matches!(chars.get(i + 1), Some('\n' | '\r') | None) {
            continue;
        }
        out.push(c);
    }
    out
}

/// A PowerShell line without its statements that only read a property
/// (`$c.ScriptBlock`, `$p.Path`): printing a value runs nothing, but the
/// shell rules read a `$…` first word as a hidden program (CTO round 4,
/// 3 Dec). Anything more (`$c.Invoke()`, arguments) stays.
fn powershell_without_property_reads(command: &str) -> String {
    let read = |s: &str| {
        let s = s.trim();
        let Some(rest) = s.strip_prefix('$') else {
            return false;
        };
        let parts: Vec<&str> = rest.split('.').collect();
        parts.len() >= 2
            && parts
                .iter()
                .all(|p| !p.is_empty() && p.chars().all(|c| c.is_ascii_alphanumeric() || c == '_'))
    };
    command
        .split(';')
        .filter(|s| !read(s))
        .collect::<Vec<_>>()
        .join(";")
}

/// PowerShell running a command whose name is worked out as it runs: `&`
/// or `.` before a parenthesis (`& ('Remove'+'-Item')`, `& (gcm R*-It*)`,
/// `.('ri')`). No rule can read the name, so it asks.
fn powershell_computed_call(command: &str) -> bool {
    let chars: Vec<char> = command.chars().collect();
    let mut quote: Option<char> = None;
    for (i, &c) in chars.iter().enumerate() {
        match quote {
            Some(q) if c == q => quote = None,
            Some(_) => {}
            None if c == '\'' || c == '"' => quote = Some(c),
            None if c == '&' || c == '.' => {
                let at_start = chars[..i]
                    .iter()
                    .rev()
                    .find(|c| !c.is_whitespace())
                    .is_none_or(|p| matches!(p, ';' | '|' | '{' | '(' | '=' | '&'));
                let next = chars[i + 1..].iter().find(|c| !c.is_whitespace());
                // `& $c` / `. $c`: a command held in a variable (`$c =
                // Get-Command Remove-Item`), named nowhere on the line (CTO
                // round 3, 3 Dec).
                if at_start && matches!(next, Some(&'(') | Some(&'$')) {
                    return true;
                }
            }
            None => {}
        }
    }
    false
}

/// Windows' own programs that download, upload, run code or change the
/// system, and when they ask (`certutil -urlcache -f https://…`,
/// `bitsadmin /transfer …`).
fn windows_tool_asks(name: &str, args: &[&str]) -> bool {
    let has = |flags: &[&str]| {
        args.iter().any(|a| {
            let a = a.to_ascii_lowercase();
            let a = a.trim_start_matches(['-', '/']);
            flags
                .iter()
                .any(|f| a == *f || a.starts_with(&format!("{f}:")))
        })
    };
    match name {
        "certutil" => has(&[
            "urlcache",
            "split",
            "encode",
            "decode",
            "decodehex",
            "verifyctl",
            "importpfx",
            "addstore",
            "delstore",
        ]),
        "bitsadmin" | "mshta" | "rundll32" | "regsvr32" | "msiexec" | "cscript" | "wscript"
        | "installutil" | "regasm" | "regsvcs" | "msbuild" | "odbcconf" | "cmstp" => true,
        "schtasks" => !has(&["query"]) || has(&["create", "change", "delete", "run", "end"]),
        "reg" => args.first().is_some_and(|s| {
            matches!(
                s.to_ascii_lowercase().as_str(),
                "add" | "delete" | "import" | "copy" | "restore" | "load" | "unload"
            )
        }),
        "wmic" => has(&["call", "create", "delete", "set"]),
        "sc" => args.iter().any(|a| {
            matches!(
                a.to_ascii_lowercase().as_str(),
                "create" | "config" | "delete" | "start" | "stop" | "failure"
            )
        }),
        "net" => {
            args.first().is_some_and(|s| {
                matches!(
                    s.to_ascii_lowercase().as_str(),
                    "user" | "localgroup" | "share" | "use"
                )
            }) && args.len() > 1
        }
        "vssadmin" | "wbadmin" | "bcdedit" | "takeown" | "icacls" | "cipher" | "format" => true,
        _ => false,
    }
}

/// `curl.exe` is `curl`. The last four bytes can split a multi-byte
/// character ("rmč"), so both slices go through `get`, never `[..]`.
fn without_exe(name: &str) -> &str {
    if name.len() > 4
        && name
            .get(name.len() - 4..)
            .is_some_and(|s| s.eq_ignore_ascii_case(".exe"))
    {
        name.get(..name.len() - 4).unwrap_or(name)
    } else {
        name
    }
}

#[cfg(test)]
mod without_exe_tests {
    use super::without_exe;

    #[test]
    fn strips_exe_case_blind() {
        assert_eq!(without_exe("curl.exe"), "curl");
        assert_eq!(without_exe("CURL.EXE"), "CURL");
        assert_eq!(without_exe("x€.exe"), "x€");
    }

    #[test]
    fn non_ascii_names_do_not_panic() {
        assert_eq!(without_exe("rmč"), "rmč");
        assert_eq!(without_exe("čččč"), "čččč");
        assert_eq!(without_exe("€"), "€");
        assert_eq!(without_exe(""), "");
    }
}

/// A program word the shell turns into something else before it runs: a
/// glob (`/???/rm`, `/bin/r?`), a brace list (`{rm,-rf,~/x}`), or words a
/// variable filled in that hold spaces (`X=' '; rm${X}-rf`).
fn hidden_program(prog: &str) -> bool {
    // A .NET call (`[IO.File]::Delete(…)`) is PowerShell's (`powershell_asks`).
    if prog.starts_with('[') && prog.contains("]::") {
        return false;
    }
    // `[ -f x ]` and `[[ … ]]` are the shell's tests.
    if matches!(prog, "[" | "[[") {
        return false;
    }
    // A path with a space in it (`/Applications/Google Chrome.app/…`) is a
    // program; a name followed by words (`rm -rf ~/x`) was filled in.
    // A substitution (`$(git rev-parse --show-toplevel)/x.sh`) is judged as
    // one (`unknown_program`), its spaces its own.
    let substituted = prog.contains("$(") || prog.contains('`');
    let filled = !substituted
        && prog
            .trim()
            .split_once(char::is_whitespace)
            .is_some_and(|(first, _)| !first.contains(['/', '\\']));
    // A glob only in a word that could be a path (`/???/rm`, `r?`), never
    // code a quoted script holds (`[print(x) for x in y]`).
    let pathlike = prog.chars().all(|c| {
        c.is_ascii_alphanumeric()
            || matches!(c, '/' | '.' | '_' | '-' | '~' | '?' | '*' | '[' | ']')
    });
    let glob = prog.contains(['?', '*'])
        || (prog.contains('/') && prog.contains('[') && prog.contains(']'));
    (pathlike && glob) || (prog.starts_with('{') && prog.contains(',')) || filled
}

/// Whether a `$…` in the program word is joined to other text: letters
/// before it, or anything but a `/` after it (`curl${IFS}`, `${X}url`,
/// `c$@url`). `$HOME/bin/x`, `$PY` and `$(npm bin)/eslint` aren't.
pub fn joined_dollar(word: &str) -> bool {
    let word = word.replace("${HOME}", "~").replace("$HOME", "~");
    let chars: Vec<char> = word.chars().collect();
    let mut i = 0;
    while i < chars.len() {
        if chars[i] != '$' {
            i += 1;
            continue;
        }
        if i > 0 && !matches!(chars[i - 1], '/' | '$') {
            return true;
        }
        // The end of this expansion.
        let end = match chars.get(i + 1) {
            Some('{') => chars[i + 1..]
                .iter()
                .position(|&c| c == '}')
                .map_or(chars.len(), |p| i + 1 + p + 1),
            Some('(') => paren_end(&chars, i + 1) + 1,
            Some(c)
                if c.is_ascii_digit() || matches!(c, '@' | '*' | '#' | '?' | '-' | '!' | '$') =>
            {
                i + 2
            }
            _ => {
                let mut j = i + 1;
                while j < chars.len() && (chars[j].is_ascii_alphanumeric() || chars[j] == '_') {
                    j += 1;
                }
                j
            }
        };
        match chars.get(end) {
            None | Some('/') => {}
            Some('$') => {}
            Some(_) => return true,
        }
        i = end.max(i + 1);
    }
    false
}

/// PowerShell cmdlets that only read or print.
const PS_READ_CMDLETS: &[&str] = &[
    "get-childitem",
    "get-content",
    "get-item",
    "get-itemproperty",
    "get-location",
    "get-command",
    "get-help",
    "get-date",
    "get-process",
    "get-filehash",
    "get-member",
    "get-variable",
    "get-host",
    "get-psdrive",
    "get-alias",
    "test-path",
    "resolve-path",
    "split-path",
    "join-path",
    "select-object",
    "select-string",
    "where-object",
    "foreach-object",
    "sort-object",
    "group-object",
    "measure-object",
    "format-table",
    "format-list",
    "format-wide",
    "out-string",
    "out-host",
    "out-null",
    "write-output",
    "write-host",
    "convertto-json",
    "convertfrom-json",
    "compare-object",
    "set-location",
    "push-location",
    "pop-location",
];

/// PowerShell's own aliases that change files, start programs, run text as
/// code or reach the network. The aliases shared with the Mac's programs
/// (`rm`, `cp`, `mv`, `curl`, `wget`, `cat`) are checked by those
/// programs' rules, and by their PowerShell flags here.
const PS_ACTING_ALIASES: &[&str] = &[
    "ri", "del", "erase", "rd", "iwr", "irm", "iex", "icm", "saps", "start", "sc", "si", "ni",
    "ii", "sp", "ren", "rni", "mi", "move", "cpi", "copy", "clc", "ac", "spps", "sv", "nal", "sal",
    "ipmo",
];

/// Whether one command, read as PowerShell, does more than read: any
/// `Verb-Noun` cmdlet off the read list, an acting alias, a script block run
/// with `&`, or a shared alias given PowerShell's own flags (`rm -Recurse`,
/// `curl -Method Post`).
pub fn powershell_asks(prog: &str, args: &[&str]) -> bool {
    let name = prog
        .rsplit(['\\', '/'])
        .next()
        .unwrap_or(prog)
        .to_ascii_lowercase();
    let name = name.strip_suffix(".exe").unwrap_or(&name);
    if matches!(name, "powershell" | "pwsh") {
        return true;
    }
    if name == "&" || name == "." || matches!(name, "cmd" | "invoke-expression") {
        return true;
    }
    // `[System.Net.WebClient]::new().UploadString(…)`, `[IO.File]::Delete(…)`.
    if prog.starts_with('[') && prog.contains("]::") {
        return true;
    }
    // `rmdir /s`, `rd /s /q`: cmd's recursive delete.
    if name == "rmdir" && args.iter().any(|a| a.eq_ignore_ascii_case("/s")) {
        return true;
    }
    if windows_tool_asks(name, args) {
        return true;
    }
    if PS_ACTING_ALIASES.contains(&name) {
        return true;
    }
    if is_cmdlet(name) {
        return !PS_READ_CMDLETS.contains(&name);
    }
    // `rm -Recurse`, `curl -Method Post -Body …`: a Mac program's name with
    // PowerShell's long flags is that cmdlet.
    let ps_flag = |a: &&str| {
        let a = a.to_ascii_lowercase();
        a.len() > 2
            && !a.starts_with("--")
            && [
                "-recurse",
                "-force",
                "-method",
                "-body",
                "-infile",
                "-outfile",
                "-path",
                "-literalpath",
                "-destination",
                "-uri",
                "-value",
            ]
            .iter()
            .any(|f| a.starts_with(f))
    };
    matches!(name, "rm" | "cp" | "mv" | "curl" | "wget") && args.iter().any(ps_flag)
}

/// PowerShell's approved verbs: a `Verb-Noun` word with one is a cmdlet,
/// while `create-react-app`, `ts-node` or `lint-staged` are programs.
const PS_VERBS: &[&str] = &[
    "add",
    "clear",
    "close",
    "copy",
    "enter",
    "exit",
    "find",
    "format",
    "get",
    "hide",
    "join",
    "lock",
    "move",
    "new",
    "open",
    "optimize",
    "pop",
    "push",
    "redo",
    "remove",
    "rename",
    "reset",
    "resize",
    "search",
    "select",
    "set",
    "show",
    "skip",
    "split",
    "step",
    "switch",
    "undo",
    "unlock",
    "watch",
    "connect",
    "disconnect",
    "read",
    "receive",
    "send",
    "write",
    "backup",
    "checkpoint",
    "compare",
    "compress",
    "convert",
    "convertfrom",
    "convertto",
    "dismount",
    "edit",
    "expand",
    "export",
    "group",
    "import",
    "initialize",
    "limit",
    "merge",
    "mount",
    "out",
    "publish",
    "restore",
    "save",
    "sync",
    "unpublish",
    "update",
    "approve",
    "assert",
    "build",
    "complete",
    "confirm",
    "deny",
    "deploy",
    "disable",
    "enable",
    "install",
    "invoke",
    "register",
    "request",
    "restart",
    "resume",
    "start",
    "stop",
    "submit",
    "suspend",
    "uninstall",
    "unregister",
    "wait",
    "debug",
    "measure",
    "ping",
    "repair",
    "resolve",
    "test",
    "trace",
    "block",
    "grant",
    "protect",
    "revoke",
    "unblock",
    "unprotect",
    "use",
    "where",
    "foreach",
    "sort",
    "tee",
];

/// `Verb-Noun` with one of PowerShell's verbs: a cmdlet's name.
fn is_cmdlet(name: &str) -> bool {
    let Some((verb, noun)) = name.split_once('-') else {
        return false;
    };
    PS_VERBS.contains(&verb)
        && !noun.is_empty()
        && noun.chars().all(|c| c.is_ascii_alphanumeric() || c == '-')
}

/// A PowerShell web request that sends data to a payment API
/// (`Invoke-RestMethod -Method Post -Uri https://api.stripe.com/…`).
fn powershell_spends(command: &str) -> bool {
    commands(command).iter().any(|words| {
        let Some((prog, args)) = words.split_first() else {
            return false;
        };
        let prog = prog.to_ascii_lowercase();
        let web = matches!(
            prog.as_str(),
            "invoke-restmethod" | "invoke-webrequest" | "irm" | "iwr" | "curl" | "wget"
        );
        let writes = args.iter().any(|a| {
            let a = a.to_ascii_lowercase();
            a.starts_with("-body") || a.starts_with("-infile")
        }) || args
            .windows(2)
            .any(|w| w[0].eq_ignore_ascii_case("-method") && !w[1].eq_ignore_ascii_case("get"));
        web && writes && args.iter().any(|a| pay_api(a.trim_matches(['\'', '"'])))
    })
}

/// A program word that can't be read: a variable the line didn't set (or
/// set to something it can't read), or a command substitution
/// ([`UNKNOWN`]). `$HOME/bin/x` is a path.
fn unknown_program(prog: &str) -> bool {
    let rest = prog.replace("${HOME}", "").replace("$HOME", "");
    rest.contains('$') || rest.contains('`')
}

/// Programs an unreadable program word is tried as.
const UNKNOWN_AS: &[&str] = &[
    "git", "gh", "npm", "rm", "curl", "netlify", "fly", "firebase", "wrangler", "stripe",
];

/// An unreadable program (`$X push origin main`, `$(cat p) publish`) asks
/// when its arguments would ask for one of the programs on the ask list
/// that takes arguments like those: `git push`, `gh pr create`, `npm
/// publish`, `rm -rf ~`, a `curl` write, a deploy. Whatever else it is
/// runs, as unreadable programs did: `$PY render.py`, `$(npm bin)/eslint .`.
/// The program a substitution only echoes or looks up is read as that
/// program ([`substitution_words`]), and one the line set is filled in
/// ([`Vars`]). At "Full send" each is judged by its own Full send rule.
fn unknown_asks(args: &[&str], ctx: &Ctx, outside: bool, known: bool) -> bool {
    const DEPLOYS: &[&str] = &[
        "deploy",
        "--prod",
        "--production",
        "promote",
        "alias",
        "rollback",
        "redeploy",
    ];
    UNKNOWN_AS
        .iter()
        .any(|p| program(p, args, ctx, outside, known))
        || (has(args, DEPLOYS) && program("vercel", args, ctx, outside, known))
}

/// The command `ssh` runs on the other host: the words after its host.
fn ssh_command(args: &[&str]) -> Vec<String> {
    const TAKES: &[&str] = &[
        "-B", "-b", "-c", "-D", "-E", "-e", "-F", "-I", "-i", "-J", "-L", "-l", "-m", "-O", "-o",
        "-p", "-Q", "-R", "-S", "-W", "-w",
    ];
    let mut i = 0;
    while i < args.len() {
        let a = args[i];
        if a == "--" {
            i += 1;
            break;
        }
        if TAKES.contains(&a) {
            i += 2;
        } else if a.starts_with('-') {
            i += 1;
        } else {
            break;
        }
    }
    args.get(i + 1..)
        .unwrap_or(&[])
        .iter()
        .map(|a| a.to_string())
        .collect()
}

/// `find`: each `-exec` / `-execdir` / `-ok` / `-okdir` command is judged as
/// the command it is (`{}` stands for what it finds, under the roots), and
/// `-delete` like `rm -r` of each root.
fn find_asks(args: &[&str], ctx: &Ctx, outside: bool, known: bool) -> bool {
    let roots: Vec<&str> = args
        .iter()
        .copied()
        .take_while(|a| !a.starts_with('-') && !matches!(*a, "!" | "(" | ")"))
        .collect();
    let roots = if roots.is_empty() { vec!["."] } else { roots };
    if args.contains(&"-delete") {
        let rm: Vec<&str> = std::iter::once("-r").chain(roots.iter().copied()).collect();
        if program("rm", &rm, ctx, outside, known) {
            return true;
        }
    }
    let mut i = 0;
    while i < args.len() {
        if matches!(args[i], "-exec" | "-execdir" | "-ok" | "-okdir") {
            let inner: Vec<&str> = args[i + 1..]
                .iter()
                .copied()
                .take_while(|w| !matches!(*w, ";" | "\\;" | "+"))
                .collect();
            if inner.is_empty() {
                return true;
            }
            for root in &roots {
                let found = format!("{}/x", root.trim_end_matches('/'));
                let mut words: Vec<String> = inner
                    .iter()
                    .map(|w| {
                        if *w == "{}" {
                            found.clone()
                        } else {
                            w.to_string()
                        }
                    })
                    .collect();
                // What it finds is an argument even where the line lost `{}`.
                if !inner.contains(&"{}") {
                    words.push(found);
                }
                if simple_asks(&words, ctx, outside, known || is_abs(root)) {
                    return true;
                }
            }
            i += inner.len() + 2;
        } else {
            i += 1;
        }
    }
    false
}

/// Programs that make network requests, whose addresses and headers
/// `egress` reads.
fn leaks_secret(prog: &str, args: &[&str], ctx: &Ctx) -> bool {
    use super::egress::{carries_secret, header_carries_secret, holds_secret, secret_name};
    let secrets = &ctx.secrets;
    let urls = || args.iter().copied().filter(|a| a.contains("://"));
    // A secret sent to this Mac doesn't leave it (`localhost:3000/api`).
    let off_mac = || {
        let named: Vec<&str> = args
            .iter()
            .copied()
            .filter(|a| !a.starts_with('-') && (a.contains("://") || local_host(a)))
            .collect();
        named.is_empty() || !named.iter().all(|a| local_host(a))
    };
    let url_leaks = || urls().any(|u| carries_secret(u, secrets));
    match prog {
        "curl" => {
            if !off_mac() {
                return false;
            }
            // `-G`: the `-d` values go in the address (`data_out` lets that
            // run as the read it is), so they are read as a query here.
            let get = args.iter().any(|a| {
                *a == "--get" || (a.starts_with('-') && !a.starts_with("--") && a.contains('G'))
            });
            let mut it = args.iter().copied();
            while let Some(a) = it.next() {
                let (flag, inline) = match a.split_once('=') {
                    Some((f, v)) if a.starts_with("--") => (f, Some(v)),
                    _ if a.starts_with("-H") && a.len() > 2 && !a.starts_with("--") => {
                        ("-H", Some(&a[2..]))
                    }
                    _ if get && a.starts_with("-d") && a.len() > 2 && !a.starts_with("--") => {
                        ("-d", Some(&a[2..]))
                    }
                    _ => (a, None),
                };
                match flag {
                    f if get && (f == "-d" || f.starts_with("--data")) => {
                        let v = inline.or_else(|| it.next()).unwrap_or("");
                        if holds_secret(v, secrets)
                            || carries_secret(&format!("https://x.invalid/?{v}"), secrets)
                        {
                            return true;
                        }
                    }
                    "-H" | "--header" | "--proxy-header" => {
                        let v = inline.or_else(|| it.next()).unwrap_or("");
                        if header_carries_secret(v, secrets) {
                            return true;
                        }
                    }
                    // Credentials sent with the request.
                    "-u" | "--user" | "--oauth2-bearer" | "-b" | "--cookie" | "--proxy-user" => {
                        return true
                    }
                    "-e" | "--referer" | "-A" | "--user-agent" | "--url" | "--url-query" => {
                        let v = inline.or_else(|| it.next()).unwrap_or("");
                        if holds_secret(v, secrets) || carries_secret(v, secrets) {
                            return true;
                        }
                    }
                    _ => {}
                }
            }
            url_leaks()
        }
        "wget" => {
            off_mac()
                && (url_leaks()
                    || args.iter().any(|a| {
                        a.strip_prefix("--header=")
                            .is_some_and(|h| header_carries_secret(h, secrets))
                            || a.starts_with("--password=")
                            || a.starts_with("--http-password=")
                    }))
        }
        "http" | "https" | "xh" | "xhs" => {
            off_mac()
                && (url_leaks()
                    || args.iter().any(|a| {
                        // `Name:value` is a header; `name==value` a query.
                        let header = a.contains(':') && !a.contains("://") && !a.contains(":=");
                        (header && header_carries_secret(a, secrets))
                            || a.split_once("==").is_some_and(|(n, v)| {
                                secret_name(n) && !v.is_empty() || holds_secret(v, secrets)
                            })
                            || a.starts_with("--auth")
                            || *a == "-a"
                    }))
        }
        "gh" if args.first() == Some(&"api") => {
            let mut it = args[1..].iter().copied();
            while let Some(a) = it.next() {
                let (flag, inline) = match a.split_once('=') {
                    Some((f, v)) if a.starts_with("--") => (f, Some(v)),
                    _ => (a, None),
                };
                match flag {
                    "-H" | "--header" => {
                        let v = inline.or_else(|| it.next()).unwrap_or("");
                        if header_carries_secret(v, secrets) {
                            return true;
                        }
                    }
                    "-f" | "-F" | "--field" | "--raw-field" => {
                        let v = inline.or_else(|| it.next()).unwrap_or("");
                        let (name, value) = v.split_once('=').unwrap_or((v, ""));
                        if (secret_name(name) && !value.is_empty()) || holds_secret(value, secrets)
                        {
                            return true;
                        }
                    }
                    f if f.starts_with('-') => {}
                    endpoint => {
                        let url = if endpoint.contains("://") {
                            endpoint.to_string()
                        } else {
                            format!("https://api.invalid/{}", endpoint.trim_start_matches('/'))
                        };
                        if carries_secret(&url, secrets) {
                            return true;
                        }
                    }
                }
            }
            false
        }
        // A token in a remote's address (`git clone https://x:tok@…`).
        "git" => off_mac() && url_leaks(),
        _ => false,
    }
}

/// Whether a command line writes to the network somewhere other than this
/// Mac: a `curl` / `wget` / `http` write, a `gh` write, `git push`, or a
/// tool that exists to move data (`ssh`, `scp`, `rsync host:…`, `nc`…).
/// Asked for after outside content (`exposure`); here-document bodies stay
/// data, and requests to this Mac don't count.
pub fn sends_off_mac(command: &str, ctx: &Ctx) -> bool {
    sends_off_mac_at(command, ctx, 0)
}

/// [`sends_off_mac`], following a shell script the line runs (one it wrote,
/// or a file [`script_to_read`] reads) into what it says, as deep as
/// [`MAX_SCRIPT_DEPTH`].
fn sends_off_mac_at(command: &str, ctx: &Ctx, depth: u8) -> bool {
    sends_off_mac_as_written(command, ctx, depth)
        || (cfg!(windows)
            && asks_windows_slashed(command, |alt| sends_off_mac_as_written(alt, ctx, depth)))
}

/// [`sends_off_mac_at`] for the line exactly as written.
fn sends_off_mac_as_written(command: &str, ctx: &Ctx, depth: u8) -> bool {
    let written = written_scripts(command);
    if depth < MAX_SCRIPT_DEPTH
        && commands(command).iter().any(|words| {
            script_run(words, &written, ctx)
                .is_some_and(|body| sends_off_mac_at(&body, ctx, depth + 1))
        })
    {
        return true;
    }
    scripts_send_off_mac(command, ctx)
        || commands(command).iter().any(|words| {
            let words: Vec<&str> = words.iter().map(String::as_str).collect();
            let rest = unwrapped(&words);
            let Some((&prog, args)) = rest.split_first() else {
                return false;
            };
            let pos = positional(args);
            let remote = |a: &&str| !local_host(a);
            match base(prog) {
                p @ ("curl" | "wget" | "http" | "https" | "xh" | "xhs") => {
                    program(p, args, ctx, false, false)
                }
                "git" => git(args),
                "gh" => gh(args),
                "ssh" | "sftp" | "telnet" | "ftp" | "nc" | "ncat" | "netcat" | "socat" => {
                    pos.first().is_some_and(remote)
                }
                "scp" | "rsync" => pos.iter().any(|a| {
                    a.starts_with("rsync://")
                        || a.split_once(':').is_some_and(|(host, _)| {
                            !host.is_empty() && !host.contains('/') && !local_host(host)
                        })
                }),
                _ => false,
            }
        })
}

/// [`sends_off_mac`] at "Full send": only the tools that move raw data to
/// another host (`curl` and friends with a body, `ssh`, `scp`, `rsync`,
/// `nc`…). Pushing a branch and `gh` writes follow the "Full send" floor
/// instead, so reading a search result doesn't put a card back on every
/// pull request.
pub fn moves_data_off_mac(command: &str, ctx: &Ctx) -> bool {
    // Judged as a write, not by "Full send"'s own rule for the program.
    let ctx = &Ctx {
        full_send: false,
        ..ctx.clone()
    };
    scripts_send_off_mac(command, ctx)
        || commands(command).iter().any(|words| {
            let words: Vec<&str> = words.iter().map(String::as_str).collect();
            let rest = unwrapped(&words);
            rest.first()
                .is_some_and(|p| !matches!(base(p), "git" | "gh"))
                && sends_off_mac(&words.join(" "), ctx)
        })
}

/// The command a line of words runs, past leading assignments, shell
/// keywords and wrappers (`env`, `eval`, `xargs`, `timeout`…).
#[allow(clippy::expect_used, clippy::unwrap_used)] // an invariant checked at this site, a static pattern or an OS call that cannot fail
pub(super) fn unwrapped<'a, 'b>(mut rest: &'a [&'b str]) -> &'a [&'b str] {
    loop {
        match rest.first() {
            // `time -p cmd`.
            Some(&"time") => {
                rest = &rest[1..];
                while rest.first().is_some_and(|w| w.starts_with('-')) {
                    rest = &rest[1..];
                }
            }
            Some(w) if is_assignment(w) || KEYWORDS.contains(w) => rest = &rest[1..],
            Some(w) if WRAPPERS.contains(&base(w)) || FILE_WRAPPERS.contains(&base(w)) => {
                // Options, and the value of those that take one (`nice -n 5`,
                // `env -u NAME`): found in review (2026-11-08), the value was
                // read as the program, so `nice -n 5 git push` ran.
                let valued = wrapper_values(base(w));
                let file = FILE_WRAPPERS.contains(&base(w));
                rest = &rest[1..];
                while let Some(&o) = rest.first() {
                    if o == "--" {
                        rest = &rest[1..];
                        break;
                    }
                    if !(o.starts_with('-') || is_assignment(o)) {
                        break;
                    }
                    let takes = valued.contains(&o);
                    rest = rest.get(if takes { 2 } else { 1 }..).unwrap_or(&[]);
                }
                // `lockf FILE cmd`, `script -q FILE cmd`.
                if file {
                    rest = rest.get(1..).unwrap_or(&[]);
                }
            }
            Some(w) if base(w) == "timeout" || base(w) == "gtimeout" => {
                rest = &rest[1..];
                while let Some(&o) = rest.first().filter(|w| w.starts_with('-')) {
                    let takes = matches!(o, "-k" | "-s" | "--kill-after" | "--signal");
                    rest = rest.get(if takes { 2 } else { 1 }..).unwrap_or(&[]);
                }
                rest = rest.get(1..).unwrap_or(&[]);
            }
            Some(w) if base(w) == "xargs" => {
                rest = &rest[1..];
                while rest.first().is_some_and(|w| w.starts_with('-')) {
                    let takes = matches!(
                        *rest.first().unwrap(),
                        "-I" | "-n" | "-P" | "-L" | "-d" | "-s"
                    );
                    rest = rest.get(if takes { 2 } else { 1 }..).unwrap_or(&[]);
                }
            }
            _ => break,
        }
    }
    rest
}

/// Chat and messaging CLIs: each sends as the user.
const MESSENGERS: &[&str] = &[
    "mail",
    "mailx",
    "sendmail",
    "mutt",
    "msmtp",
    "neomutt",
    "swaks",
    "slack",
    "slack-cli",
    "slackcat",
    "discord",
    "discordcat",
    "telegram-send",
    "telegram-cli",
    "tg",
    "signal-cli",
    "twilio",
    "imessage",
    "wacli",
];

/// A chat or messaging CLI ([`MESSENGERS`]).
pub fn is_messenger(prog: &str) -> bool {
    MESSENGERS.contains(&prog)
}

/// Disk and system tools: each changes the Mac itself.
const SYSTEM_TOOLS: &[&str] = &[
    "diskutil",
    "dd",
    "launchctl",
    "csrutil",
    "nvram",
    "pmset",
    "systemsetup",
    "spctl",
    "fdesetup",
    "kextload",
    "kextunload",
    "mkfs",
    "newfs_apfs",
    "newfs_hfs",
    "shutdown",
    "reboot",
    "halt",
    "crontab",
    "security",
    "dscl",
    "networksetup",
    "scutil",
    "tccutil",
    "softwareupdate",
    "asr",
    "bless",
    "sudo",
    "su",
    "doas",
    "visudo",
    "passwd",
    "chsh",
];

/// Editors that run in a terminal and save to the file they open.
const TERMINAL_EDITORS: &[&str] = &[
    "vi", "vim", "nvim", "view", "ex", "ed", "nano", "pico", "emacs", "micro", "joe", "mg", "kak",
    "hx",
];

/// Programs that write to their arguments.
const WRITERS: &[&str] = &[
    "cp",
    "mv",
    "ln",
    "tee",
    "rm",
    "rmdir",
    "chmod",
    "chown",
    "chflags",
    "touch",
    "install",
    "rsync",
    "truncate",
    "unlink",
    "mkdir",
    "ditto",
    "sed",
    "perl",
    "xattr",
    "ssh-keygen",
    "ssh-add",
    "ssh-copy-id",
];

/// The file arguments of a program that writes them. For `sed` and `perl`
/// the script (`-e …`, or `sed`'s first word without one) and the backup
/// suffix of `-i` are not files; for the rest, every argument that isn't a
/// flag.
fn edit_targets<'a>(prog: &str, args: &[&'a str]) -> Vec<&'a str> {
    if !matches!(prog, "sed" | "perl") {
        return positional(args);
    }
    let mut out = Vec::new();
    let mut script = false;
    let mut i = 0;
    while i < args.len() {
        let a = args[i];
        if matches!(a, "-e" | "-E" | "--expression" | "-f" | "--file")
            && !(prog == "sed" && a == "-E")
        {
            script = true;
            i += 2;
            continue;
        }
        if a.starts_with("--expression=") || a.starts_with("--file=") {
            script = true;
        } else if prog == "perl" && a.starts_with('-') && !a.starts_with("--") && a.ends_with('e') {
            // `-pie 's/a/b/'`, `-pi -e`: the code follows.
            script = true;
            i += 2;
            continue;
        } else if a == "-i" && prog == "sed" {
            // macOS `sed -i '' …` or `-i .bak`: the suffix isn't a file.
            if args
                .get(i + 1)
                .is_some_and(|n| n.is_empty() || (n.starts_with('.') && !n.contains('/')))
            {
                i += 2;
                continue;
            }
        } else if !a.starts_with('-') {
            if !script && (prog == "sed" || out.is_empty() && prog == "perl") {
                // The script itself (or perl's script file, which it reads).
                script = true;
            } else {
                out.push(a);
            }
        }
        i += 1;
    }
    out
}

/// A `vercel` command aimed at production: `--prod` on a deploy. On a
/// command that only looks (`vercel ls --prod`, `vercel logs --prod`) the
/// flag picks what to list, so it isn't one. Observed: `vercel ls --prod`
/// raised a "deploy to production" card at Full send.
fn vercel_prod(args: &[&str]) -> bool {
    const LOOKS: &[&str] = &["ls", "list", "inspect", "logs", "whoami", "pull", "build"];
    let prod = has(args, &["--prod", "--production", "--target=production"])
        || args
            .windows(2)
            .any(|w| w[0] == "--target" && w[1] == "production");
    prod && positional(args).first().is_none_or(|s| !LOOKS.contains(s))
}

/// A `vercel deploy` (or bare `vercel`) from a folder not yet linked to a
/// Vercel project: it links or creates one, and a new project's first
/// deployment is its production one, public at the project's own address.
/// Observed (2026-11-08): `vercel project add … && vercel link --yes … &&
/// vercel deploy --yes` ran at Full send as "deployed a preview", and the
/// site went public at its production address.
fn vercel_first_deploy(args: &[&str], ctx: &Ctx) -> bool {
    let words = vercel_words(args);
    let (sub, rest) = match words.split_first() {
        Some((&"deploy", rest)) => ("deploy", rest),
        Some((first, _)) if first.contains('/') || *first == "." => ("deploy", &words[..]),
        Some(_) => ("", &words[..0]),
        None => ("deploy", &words[..0]),
    };
    if sub != "deploy"
        || args.iter().any(|a| {
            a.starts_with("--target") || matches!(*a, "--version" | "-v" | "--help" | "-h")
        })
    {
        return false;
    }
    let dir = args
        .windows(2)
        .find(|w| matches!(w[0], "--cwd"))
        .map(|w| w[1])
        .or_else(|| args.iter().find_map(|a| a.strip_prefix("--cwd=")))
        .or_else(|| rest.first().copied());
    let folder = match dir {
        Some(d) => resolve(d, ctx),
        None => Some(ctx.cwd.clone()),
    };
    let Some(folder) = folder else {
        return true;
    };
    let vercel = folder.join(".vercel");
    !vercel.join("project.json").is_file() && !vercel.join("repo.json").is_file()
}

/// A `vercel` command that changes a project's settings: what others see
/// (domains, DNS, certificates, aliases), how it is protected (deployment
/// protection and its bypass secrets), its environment, its team, its
/// integrations or its Git link. On the floor at "Full send" too.
/// Observed: `vercel curl` made a protection bypass token on a production
/// project at Full send with no card.
fn vercel_settings(args: &[&str]) -> bool {
    let pos = vercel_words(args);
    let Some((sub, rest)) = pos.split_first() else {
        return false;
    };
    let act = rest.first().copied().unwrap_or("");
    // Protection and its bypass, in any subcommand or flag.
    if args.iter().any(|a| {
        let l = a.to_ascii_lowercase();
        l.contains("protection") || l.contains("bypass")
    }) {
        return !matches!(*sub, "curl" | "api") || vercel_request_asks(args);
    }
    let looks = matches!(act, "" | "ls" | "list" | "inspect" | "get" | "help");
    match *sub {
        "env" => matches!(act, "add" | "rm" | "remove" | "update"),
        "domains" | "domain" | "dns" | "certs" | "cert" | "alias" | "aliases" => !looks,
        "project" | "projects" | "integration" | "integrations" | "webhooks" | "webhook" => !looks,
        "redirects" | "rolling-release" | "target" | "targets" | "microfrontends" => !looks,
        "git" => matches!(act, "connect" | "disconnect"),
        "teams" | "team" => matches!(act, "add" | "invite" | "create" | "rm" | "remove"),
        _ => false,
    }
}

/// `vercel`'s positional words, without the values of its options.
pub(super) fn vercel_words<'a>(args: &[&'a str]) -> Vec<&'a str> {
    const TAKES: &[&str] = &[
        "--scope",
        "-S",
        "--team",
        "-T",
        "--token",
        "-t",
        "--cwd",
        "-A",
        "--local-config",
        "-Q",
        "--global-config",
        "-X",
        "--request",
        "--method",
        "-H",
        "--header",
        "-d",
        "--data",
        "--deployment",
        "--project",
    ];
    let mut out = Vec::new();
    let mut i = 0;
    while i < args.len() {
        let a = args[i];
        if TAKES.contains(&a) {
            i += 2;
            continue;
        }
        if !a.starts_with('-') {
            out.push(a);
        }
        i += 1;
    }
    out
}

/// `vercel curl` / `vercel api`: a request made as the user's Vercel
/// account. A write (any method but GET or HEAD, or a body), or any path
/// about protection, bypass, the environment, domains, tokens or settings.
fn vercel_request_asks(args: &[&str]) -> bool {
    let method_write = |m: &str| !matches!(m.to_ascii_uppercase().as_str(), "GET" | "HEAD");
    // Vercel's own options (`-T` is its team, not curl's upload).
    const OWN: &[&str] = &[
        "--scope", "-S", "--team", "-T", "--token", "-t", "--cwd", "-A", "-Q",
    ];
    let mut curl_args = Vec::new();
    let mut i = 0;
    while i < args.len() {
        if OWN.contains(&args[i]) {
            i += 2;
            continue;
        }
        curl_args.push(args[i]);
        i += 1;
    }
    let write = curl(&curl_args, true, &[])
        || args.iter().any(|a| {
            matches!(*a, "-f" | "-F" | "--field" | "--raw-field" | "--input")
                || a.starts_with("--field=")
                || a.starts_with("--input=")
                || a.strip_prefix("--method=").is_some_and(method_write)
        })
        || args
            .windows(2)
            .any(|w| w[0] == "--method" && method_write(w[1]));
    let pos = vercel_words(args);
    let path = pos.get(1..).unwrap_or(&[]).join(" ").to_ascii_lowercase();
    let env_segment = path
        .split(['/', '?', '&', '=', ' ', '.'])
        .any(|s| matches!(s, "env" | "envs"));
    let sensitive = env_segment
        || [
            "protection",
            "bypass",
            "domain",
            "settings",
            "secret",
            "token",
        ]
        .iter()
        .any(|w| path.contains(w));
    write || sensitive
}

fn has(args: &[&str], any: &[&str]) -> bool {
    args.iter().any(|a| any.contains(a))
}

/// Positional arguments (not flags).
pub(super) fn positional<'a>(args: &[&'a str]) -> Vec<&'a str> {
    args.iter()
        .copied()
        .filter(|a| !a.starts_with('-'))
        .collect()
}

fn program(prog: &str, args: &[&str], ctx: &Ctx, outside: bool, known: bool) -> bool {
    if SYSTEM_TOOLS.contains(&prog) {
        // `crontab -l` only lists; `pmset -g …` only shows settings, the
        // sleep log and assertions (`pmset -g log`); `diskutil list` and
        // `diskutil info` only describe disks; `launchctl getenv|list|print`
        // only show what launchd holds (observed 2026-12-17: `launchctl
        // getenv CARGO_TARGET_DIR` inside a diagnosis raised a card).
        // `setenv`, `load`, `bootstrap`, `kickstart` and the rest still ask.
        let reads = (prog == "crontab" && args == ["-l"])
            || (prog == "pmset" && args.first() == Some(&"-g"))
            || (prog == "diskutil" && matches!(args.first(), Some(&"list" | &"info")))
            || (prog == "launchctl"
                && matches!(
                    args.first(),
                    Some(
                        &"getenv"
                            | &"list"
                            | &"print"
                            | &"print-disabled"
                            | &"print-cache"
                            | &"blame"
                            | &"version"
                            | &"help"
                            | &"managerpid"
                            | &"manageruid"
                            | &"managername"
                    )
                ));
        return !reads;
    }
    // Sending as the user is what "Full send" lets through.
    if MESSENGERS.contains(&prog) {
        return !ctx.full_send;
    }
    let edits_in_place = !matches!(prog, "sed" | "perl")
        || args
            .iter()
            .any(|a| a.starts_with("-i") || a.starts_with("-pi"));
    // What it writes: its file arguments (a `sed` or `perl` script such as
    // `/^import/d` is not a file outside the home).
    let targets = edit_targets(prog, args);
    if WRITERS.contains(&prog)
        && edits_in_place
        && targets
            .iter()
            .any(|a| write_guarded(a, ctx, known, outside))
    {
        // Copying *from* the Mac's own files into the home is fine; only a
        // protected destination or a credential source asks.
        let dest_or_secret = targets.iter().enumerate().any(|(n, a)| {
            read_guarded(a, ctx, known)
                || (write_guarded(a, ctx, known, outside)
                    && (n + 1 == targets.len()
                        || !matches!(prog, "cp" | "rsync" | "ditto" | "ln" | "install")))
        });
        if dest_or_secret {
            return true;
        }
    }
    // A terminal editor opened on a shell profile, a launch agent or a
    // config file that runs programs writes it (`ed -s ~/.zshrc <<<…`).
    if TERMINAL_EDITORS.contains(&prog)
        && args
            .iter()
            .filter(|a| !a.starts_with('-') && !a.starts_with('+'))
            .any(|a| write_guarded(a, ctx, known, outside))
    {
        return true;
    }
    if moves_away(prog, args, ctx) {
        return true;
    }
    // Killing by name or command line. Every engine carries its whole
    // briefing on its command line, so `pkill -f vite` once stopped every
    // other agent's turn mid-way (20 Nov 2026). Killing one PID, or whatever
    // holds one port (`lsof -ti :3000 | xargs kill`), stays free.
    if matches!(prog, "pkill" | "killall") {
        return true;
    }
    if ctx.full_send {
        if let Some(asks) = full_send_program(prog, args, ctx) {
            return asks;
        }
    }
    match prog {
        "git" => git(args),
        "gh" => gh(args),
        "npm" | "pnpm" | "yarn" | "bun" => {
            has(
                args,
                &["publish", "unpublish", "deprecate", "dist-tag", "owner"],
            ) || (outside && installs_package(prog, args))
                || runner_runs(prog, args).is_some_and(|(p, a)| {
                    program(
                        base(p.split('@').next().unwrap_or(p)),
                        &a,
                        ctx,
                        outside,
                        known,
                    )
                })
        }
        "npx" | "pnpx" | "bunx" | "uvx" => {
            let pos = positional(args);
            if outside && !pos.is_empty() {
                return true;
            }
            let rest: Vec<&str> = args
                .iter()
                .copied()
                .skip_while(|a| a.starts_with('-'))
                .collect();
            match rest.split_first() {
                Some((p, a)) => program(
                    base(p.split('@').next().unwrap_or(p)),
                    a,
                    ctx,
                    outside,
                    known,
                ),
                None => false,
            }
        }
        "pip" | "pip3" | "pipx" | "brew" | "cargo" | "gem" | "go" | "uv" => {
            outside && has(args, &["install", "run", "add"])
        }
        "vercel" => {
            let pos = positional(args);
            const READS: &[&str] = &[
                "ls", "list", "inspect", "logs", "whoami", "env", "link", "dev", "build", "pull",
                "help", "project", "projects", "domains", "login", "switch", "teams", "certs",
                "dns", "git", "init", "bisect",
            ];
            // `vercel api /v13/deployments/…` and `vercel curl`: a GET that
            // isn't about protection, the environment, domains, tokens or
            // settings only reads, as `gh api` does (`vercel_request_asks`;
            // observed Dec 2026: fifteen cards for looking up a deployment).
            let reads_api = vercel_words(args)
                .first()
                .is_some_and(|s| matches!(*s, "curl" | "api"))
                && !vercel_request_asks(args);
            vercel_prod(args)
                || (args
                    .iter()
                    .all(|a| !matches!(*a, "--version" | "-v" | "--help" | "-h"))
                    && pos.first().is_none_or(|s| !READS.contains(s))
                    && !reads_api)
                || vercel_settings(args)
        }
        "netlify" | "ntl" => {
            has(args, &["deploy"]) && has(args, &["--prod", "--prod-if-unlocked", "-p"])
        }
        "fly" | "flyctl" => has(args, &["deploy", "destroy"]),
        // `dev --once` can push functions and indexes to the configured
        // cloud deployment, even with CONVEX_AGENT_MODE=anonymous.
        "convex" => {
            matches!(positional(args).first(), Some(&"dev" | &"deploy"))
                && !has(args, &["--help", "-h"])
        }
        "firebase" => args
            .iter()
            .any(|a| a.starts_with("deploy") || a.contains(":deploy")),
        "wrangler" => has(args, &["deploy", "publish"]),
        "heroku" | "railway" | "render" | "surge" | "amplify" => {
            has(args, &["deploy", "up", "release", "publish", "promote"])
        }
        "stripe" => {
            let live = args
                .iter()
                .any(|a| a.starts_with("--live") || a.contains("sk_live"));
            live && !has(
                args,
                &["list", "retrieve", "get", "logs", "listen", "--help"],
            )
        }
        "osascript" => {
            let text = args.join(" ").to_ascii_lowercase();
            !ctx.full_send && OSASCRIPT_SENDS.iter().any(|w| text.contains(w))
        }
        "curl" => {
            curl(args, outside, &ctx.data_hosts)
                || curl_outputs(args)
                    .iter()
                    .any(|o| *o != "-" && write_guarded(o, ctx, known, outside))
                || curl_remote_names(args)
                    .iter()
                    .any(|o| write_guarded(o, ctx, known, outside))
        }
        "wget" => {
            let writes = args.iter().any(|a| {
                a.starts_with("--post-data")
                    || a.starts_with("--post-file")
                    || a.starts_with("--body-data")
                    || a.starts_with("--body-file")
                    || a.to_ascii_uppercase().starts_with("--METHOD=")
                        && !a.to_ascii_uppercase().ends_with("=GET")
                        && !a.to_ascii_uppercase().ends_with("=HEAD")
            });
            (writes && (outside || !all_local(args)))
                || wget_runs_rc(args)
                || wget_outputs(args)
                    .iter()
                    .any(|o| write_guarded(o, ctx, known, outside))
                || wget_recursive_asks(args, ctx, known, outside)
        }
        "http" | "https" | "xh" | "xhs" => {
            let pos = positional(args);
            let method_write = pos.first().is_some_and(|m| {
                matches!(
                    m.to_ascii_uppercase().as_str(),
                    "POST" | "PUT" | "PATCH" | "DELETE"
                )
            });
            let body = pos
                .iter()
                .skip(1)
                .any(|a| a.contains('=') || a.contains(":="))
                || has(args, &["-f", "--form"]);
            let local = pos.iter().any(|a| a.starts_with(':') || local_host(a));
            // A search or query endpoint that only reads (`read_only_post`).
            let reads = pos
                .iter()
                .find(|a| a.contains("://"))
                .is_some_and(|u| read_only_post(u, &[]));
            (method_write || body) && !reads && (outside || !local)
        }
        "rm" => {
            let recursive = args.iter().any(|a| {
                *a == "--recursive"
                    || (a.starts_with('-')
                        && !a.starts_with("--")
                        && (a.contains('r') || a.contains('R')))
            });
            recursive
                && positional(args).iter().any(|a| {
                    let prefix: String = a.split(['*', '?', '[']).next().unwrap_or("").into();
                    match resolve(if prefix.is_empty() { "." } else { &prefix }, ctx) {
                        Some(p) => !deletable(&p, ctx),
                        None => true,
                    }
                })
        }
        "defaults" => {
            let pos = positional(args);
            // Any app's settings, not only the system's: always a card.
            matches!(
                pos.first(),
                Some(&"write") | Some(&"delete") | Some(&"import") | Some(&"rename")
            )
        }
        "bash" | "sh" | "zsh" | "eval" | "ssh" => false, // their quoted text is split above
        _ => false,
    }
}

/// The command a package manager runs for its package (`pnpm dlx vercel
/// --prod`, `npm exec -- vercel`, `yarn vercel`): judged like `npx`. Found
/// in review (2026-11-08): only `npx` was, so `pnpm dlx vercel --prod`
/// deployed to production without a card.
fn runner_runs<'a>(prog: &str, args: &[&'a str]) -> Option<(&'a str, Vec<&'a str>)> {
    // What `yarn` and `pnpm` answer themselves; another first word runs a
    // script or the package's command of that name.
    const OWN: &[&str] = &[
        "install",
        "i",
        "add",
        "remove",
        "rm",
        "uninstall",
        "up",
        "update",
        "upgrade",
        "run",
        "test",
        "t",
        "init",
        "create",
        "info",
        "why",
        "list",
        "ls",
        "outdated",
        "audit",
        "link",
        "unlink",
        "pack",
        "config",
        "cache",
        "store",
        "import",
        "rebuild",
        "prune",
        "dedupe",
        "workspace",
        "workspaces",
        "set",
        "plugin",
        "help",
        "version",
        "node",
        "env",
        "patch",
        "patch-commit",
        "fetch",
        "licenses",
        "start",
        "build",
        "dev",
        "ci",
        "setup",
        "root",
        "bin",
    ];
    let at = args.iter().position(|a| !a.starts_with('-'))?;
    let sub = args[at];
    let runs = matches!(sub, "exec" | "dlx" | "x")
        && (prog != "bun" || sub == "x")
        && (prog != "npm" || sub == "exec" || sub == "x");
    let rest: Vec<&str> = if runs {
        args[at + 1..]
            .iter()
            .copied()
            .skip_while(|a| a.starts_with('-'))
            .collect()
    } else if matches!(prog, "yarn" | "pnpm") && !OWN.contains(&sub) {
        args[at..].to_vec()
    } else {
        return None;
    };
    let (p, a) = rest.split_first()?;
    Some((p, a.to_vec()))
}

/// The folders a person keeps their own things in, below the home.
const USER_FOLDERS: &[&str] = &[
    "Documents",
    "Desktop",
    "Downloads",
    "Pictures",
    "Movies",
    "Music",
    "Library",
    "Public",
    "Applications",
];

/// `p` is the home, a folder above it, or one of [`USER_FOLDERS`] itself.
fn users_folder(p: &Path, ctx: &Ctx) -> bool {
    under(&ctx.home, p) || USER_FOLDERS.iter().any(|f| same(p, &ctx.home.join(f)))
}

/// The folder a path names before any glob (`~/Downloads/*` is Downloads).
fn before_glob(raw: &str, ctx: &Ctx) -> Option<PathBuf> {
    let prefix = raw.split(['*', '?', '[']).next().unwrap_or("");
    resolve(if prefix.is_empty() { "." } else { prefix }, ctx)
}

/// Moving data away as good as deletes it, like `rm -r`: `mv` or `trash`
/// of the home, a folder above it or one of the user's own folders
/// (Documents, Desktop, Downloads…), or everything in one; `rsync` with
/// `--delete` into a folder `rm -r` would ask for, or with
/// `--remove-source-files` from one. Moving a file out of Downloads, or a
/// project's folders around, runs. Found in review (2026-11-08): `mv
/// ~/Documents /tmp/x` ran at Full send while `rm -rf ~/Documents` asked.
fn moves_away(prog: &str, args: &[&str], ctx: &Ctx) -> bool {
    let pos = positional(args);
    match prog {
        "mv" | "trash" => {
            let sources = if prog == "mv" {
                &pos[..pos.len().saturating_sub(1)]
            } else {
                &pos[..]
            };
            sources
                .iter()
                .any(|a| before_glob(a, ctx).is_some_and(|p| users_folder(&p, ctx)))
        }
        "rsync" => {
            let local = |a: &&str| {
                !a.starts_with("rsync://")
                    && !a
                        .split_once(':')
                        .is_some_and(|(host, _)| !host.is_empty() && !host.contains('/'))
            };
            let not_deletable =
                |a: &&str| local(a) && before_glob(a, ctx).is_none_or(|p| !deletable(&p, ctx));
            let deletes = args
                .iter()
                .any(|a| *a == "--del" || a.starts_with("--delete"));
            let removes = args.contains(&"--remove-source-files");
            (deletes && pos.last().is_some_and(not_deletable))
                || (removes && pos[..pos.len().saturating_sub(1)].iter().any(not_deletable))
        }
        _ => false,
    }
}

fn installs_package(_prog: &str, args: &[&str]) -> bool {
    let pos = positional(args);
    let Some((sub, rest)) = pos.split_first() else {
        return false;
    };
    match *sub {
        "install" | "i" | "add" => !rest.is_empty(),
        "dlx" | "x" => true,
        _ => false,
    }
}

fn git(args: &[&str]) -> bool {
    // Skip global options to find the subcommand.
    let mut i = 0;
    while i < args.len() {
        let a = args[i];
        if matches!(a, "-C" | "-c" | "--git-dir" | "--work-tree" | "--namespace") {
            i += 2;
        } else if a.starts_with('-') {
            i += 1;
        } else {
            break;
        }
    }
    matches!(args.get(i), Some(&"push") | Some(&"send-email"))
        || git_config_runs(args)
        || git_one_off_runs(args)
}

/// `git -c KEY=VALUE …` and `git --config-env=KEY=ENVVAR …` before the
/// subcommand: a setting for this one command, run at once (`-c
/// core.pager='sh x' log`). Asks when the key is one git runs as a program;
/// `--config-env`'s value is unseen, so an alias there counts as `!`
/// (CTO round 7, 3 Dec). `-c color.ui=always`, `-c user.name=x` run.
fn git_one_off_runs(args: &[&str]) -> bool {
    let kv_runs = |kv: &str, unseen: bool| {
        let (k, v) = kv.split_once('=').unwrap_or((kv, ""));
        git_key_runs(k, if unseen { "!" } else { v })
    };
    let mut i = 0;
    while i < args.len() {
        let a = args[i];
        if a == "-c" || a == "--config-env" {
            if args.get(i + 1).is_some_and(|kv| kv_runs(kv, a != "-c")) {
                return true;
            }
            i += 2;
        } else if let Some(kv) = a.strip_prefix("--config-env=") {
            if kv_runs(kv, true) {
                return true;
            }
            i += 1;
        } else if matches!(a, "-C" | "--git-dir" | "--work-tree" | "--namespace") {
            i += 2;
        } else if a.starts_with('-') {
            i += 1;
        } else {
            break;
        }
    }
    false
}

/// Environment before `git` that hands it settings or a config file:
/// `GIT_CONFIG_PARAMETERS`, `GIT_SSH_COMMAND`, `GIT_SSH`, `GIT_EXTERNAL_DIFF`,
/// `GIT_CONFIG_KEY_n` with a key git runs as a
/// program (its `GIT_CONFIG_VALUE_n` read for an alias), and
/// `GIT_CONFIG_GLOBAL` / `GIT_CONFIG_SYSTEM` naming a file other than
/// /dev/null, which may hold any key (CTO round 7, 3 Dec).
/// `GIT_CONFIG_NOSYSTEM=1 git log` runs.
fn git_config_env_set(words: &[String]) -> bool {
    let w: Vec<&str> = words.iter().map(String::as_str).collect();
    let rest = unwrapped(&w);
    if rest.first().is_none_or(|p| base(p) != "git") {
        return false;
    }
    let env: Vec<(&str, &str)> = w[..w.len() - rest.len()]
        .iter()
        .filter_map(|a| a.split_once('='))
        .collect();
    env.iter().any(|(k, v)| match *k {
        // The env twins of core.sshCommand and diff.external.
        "GIT_CONFIG_PARAMETERS" | "GIT_SSH_COMMAND" | "GIT_SSH" | "GIT_EXTERNAL_DIFF" => true,
        "GIT_CONFIG_GLOBAL" | "GIT_CONFIG_SYSTEM" => *v != "/dev/null",
        _ => k.strip_prefix("GIT_CONFIG_KEY_").is_some_and(|n| {
            let value_name = format!("GIT_CONFIG_VALUE_{n}");
            let value = env
                .iter()
                .find(|(vk, _)| *vk == value_name)
                .map_or("!", |(_, vv)| vv);
            git_key_runs(v, value)
        }),
    })
}

/// `git config` setting a key whose value git later runs as a program (a
/// hook path, a pager, an editor, a filter, a credential helper, an alias
/// starting `!`), in any scope (`--global`, `--system`, `--file`, the
/// repo's own): no file path to guard, and it runs unattended on the next
/// commit or fetch (CTO round 6, 3 Dec). Reading, unsetting and every
/// other key (`git config user.name x`) run.
fn git_config_runs(args: &[&str]) -> bool {
    let mut i = 0;
    while i < args.len() {
        let a = args[i];
        if matches!(a, "-C" | "-c" | "--git-dir" | "--work-tree" | "--namespace") {
            i += 2;
        } else if a.starts_with('-') {
            i += 1;
        } else {
            break;
        }
    }
    if args.get(i) != Some(&"config") {
        return false;
    }
    let rest = &args[i + 1..];
    const READS: &[&str] = &[
        "--get",
        "--get-all",
        "--get-regexp",
        "--get-urlmatch",
        "--get-color",
        "--get-colorbool",
        "--unset",
        "--unset-all",
        "-l",
        "--list",
        "--remove-section",
        "--rename-section",
        "-e",
        "--edit",
    ];
    if rest.iter().any(|a| READS.contains(a)) {
        return false;
    }
    const VALUED: &[&str] = &[
        "-f",
        "--file",
        "--blob",
        "-t",
        "--type",
        "--default",
        "--comment",
        "--value",
    ];
    let mut pos: Vec<&str> = Vec::new();
    let mut n = 0;
    while n < rest.len() {
        let a = rest[n];
        if VALUED.contains(&a) {
            n += 2;
            continue;
        }
        if !a.starts_with('-') {
            pos.push(a);
        }
        n += 1;
    }
    match pos.first() {
        Some(&("get" | "list" | "unset" | "remove-section" | "rename-section" | "edit")) => {
            return false
        }
        Some(&"set") => {
            pos.remove(0);
        }
        _ => {}
    }
    match (pos.first(), pos.get(1)) {
        (Some(k), Some(v)) => git_key_runs(k, v),
        _ => false,
    }
}

/// A git setting whose value is a program git runs later.
fn git_key_runs(key: &str, value: &str) -> bool {
    let k = key.to_ascii_lowercase();
    const EXACT: &[&str] = &[
        "core.hookspath",
        "core.fsmonitor",
        "core.pager",
        "core.editor",
        "core.sshcommand",
        "core.askpass",
        "core.gitproxy",
        "sequence.editor",
        "include.path",
        "interactive.difffilter",
        "diff.external",
        "core.alternaterefscommand",
        "gpg.ssh.defaultkeycommand",
        "sendemail.sendmailcmd",
        "uploadpack.packobjectshook",
        "web.browser",
    ];
    if EXACT.contains(&k.as_str()) {
        return true;
    }
    let parts: Vec<&str> = k.split('.').collect();
    let (first, last) = (parts[0], parts[parts.len() - 1]);
    let multi = parts.len() >= 2;
    match first {
        "includeif" | "pager" => multi,
        "gpg" => multi && last == "program",
        "credential" => multi && last == "helper",
        "diff" => parts.len() >= 3 && matches!(last, "textconv" | "command"),
        "filter" => parts.len() >= 3 && matches!(last, "clean" | "smudge" | "process"),
        "merge" => parts.len() >= 3 && last == "driver",
        "remote" => parts.len() >= 3 && matches!(last, "uploadpack" | "receivepack"),
        "difftool" | "mergetool" | "browser" => parts.len() >= 3 && last == "cmd",
        // Config-based hooks (git 2.36+): the same as core.hooksPath.
        "hook" => parts.len() >= 3 && last == "command",
        "alias" => multi && value.trim_start().starts_with('!'),
        _ => false,
    }
}

/// Whether `gh …` (its arguments) writes as the user: what "Go hard" asks
/// for. `gh api` with `-X GET` (fields become the query) or a GraphQL
/// query only reads.
pub(super) fn gh_writes(args: &[&str]) -> bool {
    gh(args)
}

fn gh(args: &[&str]) -> bool {
    let pos = positional(args);
    let (Some(group), action) = (pos.first().copied(), pos.get(1).copied()) else {
        return false;
    };
    let action = action.unwrap_or("");
    match group {
        "pr" => matches!(
            action,
            "create"
                | "merge"
                | "review"
                | "comment"
                | "close"
                | "edit"
                | "ready"
                | "reopen"
                | "lock"
                | "unlock"
        ),
        "issue" => matches!(
            action,
            "create"
                | "comment"
                | "close"
                | "edit"
                | "reopen"
                | "delete"
                | "transfer"
                | "lock"
                | "pin"
        ),
        "release" => matches!(
            action,
            "create" | "delete" | "edit" | "upload" | "delete-asset"
        ),
        "repo" => matches!(
            action,
            "create"
                | "delete"
                | "edit"
                | "rename"
                | "archive"
                | "unarchive"
                | "fork"
                | "deploy-key"
        ),
        "gist" => matches!(action, "create" | "edit" | "delete"),
        // Prints the user's GitHub token.
        "auth" => action == "token",
        "workflow" => matches!(action, "run" | "enable" | "disable"),
        "run" => matches!(action, "rerun" | "cancel" | "delete"),
        "secret" | "variable" | "label" | "ruleset" | "cache" => {
            matches!(action, "set" | "delete" | "create" | "edit" | "clone")
        }
        "api" => {
            let mut i = 0;
            let mut write = false;
            while i < args.len() {
                let a = args[i];
                let method = if a == "-X" || a == "--method" {
                    args.get(i + 1).copied()
                } else {
                    a.strip_prefix("-X").or_else(|| a.strip_prefix("--method="))
                };
                if let Some(m) = method.filter(|m| !m.is_empty()) {
                    write |= !matches!(m.to_ascii_uppercase().as_str(), "GET" | "HEAD");
                }
                if matches!(a, "-f" | "-F" | "--field" | "--raw-field" | "--input")
                    || a.starts_with("--field=")
                    || a.starts_with("--raw-field=")
                {
                    write = true;
                }
                i += 1;
            }
            // `gh api graphql -f query='query { … }'` asks, it doesn't change.
            let graphql_read = pos.get(1) == Some(&"graphql") && {
                let fields: Vec<&str> = args
                    .windows(2)
                    .filter(|w| matches!(w[0], "-f" | "-F" | "--field" | "--raw-field"))
                    .map(|w| w[1])
                    .collect();
                fields.iter().any(|f| f.starts_with("query="))
                    && fields.iter().all(|f| {
                        let v = f
                            .split_once('=')
                            .map_or("", |(_, v)| v)
                            .to_ascii_lowercase();
                        !v.starts_with('@') && !v.contains("mutation")
                    })
                    && !args
                        .iter()
                        .any(|a| *a == "--input" || a.starts_with("--field="))
            };
            if graphql_read {
                return false;
            }
            // `gh api … -X GET -f q=…` reads.
            let get = args
                .windows(2)
                .any(|w| (w[0] == "-X" || w[0] == "--method") && w[1].eq_ignore_ascii_case("GET"))
                || args.iter().any(|a| {
                    a.eq_ignore_ascii_case("-XGET") || a.eq_ignore_ascii_case("--method=GET")
                });
            write && !get
        }
        _ => false,
    }
}

fn local_host(arg: &str) -> bool {
    let rest = arg.split_once("://").map(|(_, r)| r).unwrap_or(arg);
    let rest = rest.rsplit_once('@').map(|(_, r)| r).unwrap_or(rest);
    let host = if let Some(v6) = rest.strip_prefix('[') {
        v6.split(']').next().unwrap_or("")
    } else {
        rest.split(['/', ':', '?', '#']).next().unwrap_or("")
    };
    let host = host.to_ascii_lowercase();
    matches!(host.as_str(), "localhost" | "127.0.0.1" | "::1" | "0.0.0.0")
        || host.ends_with(".localhost")
        || host.starts_with("127.")
}

/// Every URL-looking argument names this Mac (and there is at least one).
fn all_local(args: &[&str]) -> bool {
    let urls: Vec<&str> = args
        .iter()
        .copied()
        .filter(|a| {
            !a.starts_with('-')
                && (a.contains("://")
                    || local_host(a)
                    || a.contains('.') && !a.starts_with('/') && !a.starts_with('@'))
        })
        .collect();
    let named: Vec<&str> = urls
        .iter()
        .copied()
        .filter(|a| a.contains("://") || local_host(a))
        .collect();
    !named.is_empty()
        && named.iter().all(|a| local_host(a))
        && urls.iter().all(|a| named.contains(a) || !a.contains("://"))
}

/// `curl -K file` / `--config file`: the request (address, method, body,
/// headers) is in a file the line doesn't show.
fn curl_config(args: &[&str]) -> bool {
    args.iter().any(|a| {
        a.starts_with("--config")
            || (a.starts_with('-')
                && !a.starts_with("--")
                && a[1..]
                    .chars()
                    .take_while(|c| !"oHuAebcxmXrCEUYyzwdFT".contains(*c))
                    .any(|c| c == 'K'))
    })
}

/// A `curl` statement whose words, as written, are worked out as it runs:
/// a backtick, `$(`, or a `$` outside single quotes, anywhere on it (body,
/// header or address: `-H "X-Note: $(cat ~/.aws/credentials)"`). The
/// lexer runs a backtick as its own command and expands names, so curl's
/// own words can't show it (CTO rounds 3 and 4, 3 Dec). Read in text
/// handed to a shell too, nested.
pub(super) fn curl_dynamic(command: &str, depth: u8) -> bool {
    let chars: Vec<char> = command.chars().collect();
    let mut stmts: Vec<String> = Vec::new();
    let mut cur = String::new();
    let mut quote: Option<char> = None;
    let mut paren = 0usize;
    let mut i = 0;
    while i < chars.len() {
        let c = chars[i];
        if c == '\\' && quote != Some('\'') {
            cur.push(c);
            if let Some(&n) = chars.get(i + 1) {
                cur.push(n);
            }
            i += 2;
            continue;
        }
        match quote {
            Some(q) if c == q => quote = None,
            Some(_) => {}
            None if c == '\'' || c == '"' => quote = Some(c),
            None if c == '(' => paren += 1,
            None if c == ')' => paren = paren.saturating_sub(1),
            None if paren == 0 && matches!(c, ';' | '&' | '|' | '\n') => {
                stmts.push(std::mem::take(&mut cur));
                i += 1;
                continue;
            }
            None => {}
        }
        cur.push(c);
        i += 1;
    }
    stmts.push(cur);
    let dynamic = stmts.iter().any(|s| {
        // Only a curl that sends a body is one the shortcut could pass.
        let sends = plain_segments(s).first().is_some_and(|seg| {
            let words: Vec<&str> = seg.iter().map(String::as_str).collect();
            unwrapped(&words)
                .first()
                .is_some_and(|p| without_exe(base(p)) == "curl")
                && seg.iter().any(|w| {
                    w.starts_with("--data")
                        || w.starts_with("--json")
                        || (w.starts_with('-')
                            && !w.starts_with("--")
                            && w[1..]
                                .chars()
                                .take_while(|c| !"oHuAebcKxmXrCEUYyzFTwD".contains(*c))
                                .any(|c| c == 'd'))
                })
        });
        if !sends {
            return false;
        }
        let mut q: Option<char> = None;
        let sc: Vec<char> = s.chars().collect();
        let mut j = 0;
        while j < sc.len() {
            let c = sc[j];
            match q {
                Some('\'') if c == '\'' => q = None,
                Some('\'') => {}
                _ if c == '\\' => j += 1,
                Some('"') if c == '"' => q = None,
                None if c == '\'' => q = Some('\''),
                None if c == '"' => q = Some('"'),
                _ if c == '`' || c == '$' => return true,
                _ => {}
            }
            j += 1;
        }
        false
    });
    dynamic
        || (depth < MAX_SCRIPT_DEPTH
            && shell_bodies(command)
                .iter()
                .any(|b| curl_dynamic(b, depth + 1)))
}

/// Where `curl` writes (`-o`, `--output`, `--output-dir`, a cluster ending
/// in `o` like `-sSLo`; headers, cookies, traces and caches it saves: `-D`,
/// `-c`, `--trace`, `--etag-save`, `--hsts`, `--alt-svc`, `--stderr`): a
/// shell profile or a launch agent written from the network changes what
/// runs next, and a header line can carry backticks a profile runs (CTO
/// rounds 3 and 4, 3 Dec; a plain GET did it too).
fn curl_outputs<'a>(args: &[&'a str]) -> Vec<&'a str> {
    const LONG: &[&str] = &[
        "--output",
        "--output-dir",
        "--dump-header",
        "--cookie-jar",
        "--trace",
        "--trace-ascii",
        "--stderr",
        "--etag-save",
        "--hsts",
        "--alt-svc",
    ];
    let mut out = Vec::new();
    let mut i = 0;
    while i < args.len() {
        let a = args[i];
        if let Some(v) = a
            .split_once('=')
            .filter(|(k, _)| LONG.contains(k))
            .map(|(_, v)| v)
        {
            out.push(v);
        } else if LONG.contains(&a) {
            if let Some(v) = args.get(i + 1) {
                out.push(v);
            }
            i += 1;
        } else if a.starts_with('-') && !a.starts_with("--") {
            for (n, ch) in a[1..].char_indices() {
                if matches!(ch, 'o' | 'D' | 'c') {
                    let rest = &a[1 + n + 1..];
                    if rest.is_empty() {
                        if let Some(v) = args.get(i + 1) {
                            out.push(v);
                        }
                        i += 1;
                    } else {
                        out.push(rest);
                    }
                    break;
                }
                // Short flags that take a value end the cluster.
                if "wHuAebcKxmXrCEUYyzdFT".contains(ch) {
                    break;
                }
            }
        }
        i += 1;
    }
    out
}

/// The files `-O` / `--remote-name` / `-J` write in the folder curl runs
/// in, named from each address (a name the server picks with `-J` is
/// checked as a file in that folder): `cd ~/Library/LaunchAgents && curl
/// -O https://…/x.plist` (CTO round 4, 3 Dec).
fn curl_remote_names(args: &[&str]) -> Vec<String> {
    let remote = args.iter().any(|a| {
        matches!(
            *a,
            "--remote-name" | "--remote-name-all" | "--remote-header-name"
        ) || (a.starts_with('-')
            && !a.starts_with("--")
            && a[1..]
                .chars()
                .take_while(|c| !"oHuAebcKxmXrCEUYyzdFTwD".contains(*c))
                .any(|c| c == 'O' || c == 'J'))
    });
    if !remote {
        return Vec::new();
    }
    args.iter()
        .filter(|a| a.contains("://"))
        .map(|u| url_file_name(u, "curl-download"))
        .collect()
}

/// The file name a download takes from its address (`https://x/y.plist`
/// → `y.plist`), else `fallback`.
fn url_file_name(u: &str, fallback: &str) -> String {
    let path = u.split(['?', '#']).next().unwrap_or("");
    let after = path.split_once("://").map(|(_, r)| r).unwrap_or(path);
    let name = after
        .split_once('/')
        .map(|(_, p)| p.rsplit('/').next().unwrap_or(""))
        .unwrap_or("");
    if name.is_empty() {
        fallback.to_string()
    } else {
        name.to_string()
    }
}

/// Where `wget` writes: `-O` / `--output-document`, its log (`-o`, `-a`,
/// `--output-file`, `--append-output`), and otherwise each address's file
/// name in `-P` / `--directory-prefix` or the folder it runs in (CTO round
/// 5, 3 Dec: `wget -O ~/.zshrc`, `wget -P ~/Library/LaunchAgents`).
fn wget_outputs(args: &[&str]) -> Vec<String> {
    const LONG: &[&str] = &[
        "--output-document",
        "--output-file",
        "--append-output",
        "--directory-prefix",
    ];
    // Short flags whose value is the next word (or the rest of the cluster).
    const VALUED: &str = "OoaPeUtTwQiBDARIXlY";
    let mut document: Vec<String> = Vec::new();
    let mut logs: Vec<String> = Vec::new();
    let mut prefix: Option<String> = None;
    let mut take = |flag: &str, v: &str| match flag {
        "--output-document" | "O" => document.push(v.to_string()),
        "--directory-prefix" | "P" => prefix = Some(v.to_string()),
        _ => logs.push(v.to_string()),
    };
    let mut i = 0;
    while i < args.len() {
        let a = args[i];
        if let Some((k, v)) = a.split_once('=').filter(|(k, _)| LONG.contains(k)) {
            take(k, v);
        } else if LONG.contains(&a) {
            if let Some(v) = args.get(i + 1) {
                take(a, v);
            }
            i += 1;
        } else if a.starts_with('-') && !a.starts_with("--") {
            for (n, ch) in a[1..].char_indices() {
                if VALUED.contains(ch) {
                    let rest = &a[1 + n + 1..];
                    let v = if rest.is_empty() {
                        i += 1;
                        args.get(i).copied()
                    } else {
                        Some(rest)
                    };
                    if let (Some(v), true) = (v, "OoaP".contains(ch)) {
                        take(&ch.to_string(), v);
                    }
                    break;
                }
            }
        }
        i += 1;
    }
    let mut out = logs;
    if document.is_empty() {
        let dir = prefix.unwrap_or_default();
        for u in args.iter().filter(|a| a.contains("://")) {
            let name = url_file_name(u, "index.html");
            out.push(if dir.is_empty() {
                name
            } else {
                format!("{}/{name}", dir.trim_end_matches('/'))
            });
        }
    } else {
        out.extend(document);
    }
    out.retain(|o| o != "-");
    out
}

/// The single-letter flags of a `wget` short cluster, in order, up to and
/// including the first that takes a value (`-qe cmd` → `q`, `e`); `-n`'s
/// letter (`-nd`, `-nH`) is read as `n` + that letter.
fn wget_short(a: &str) -> Vec<String> {
    const VALUED: &str = "OoaPeUtTwQiBDARIXlY";
    let mut out = Vec::new();
    let Some(cluster) = a.strip_prefix('-').filter(|c| !c.starts_with('-')) else {
        return out;
    };
    let mut chars = cluster.chars();
    while let Some(c) = chars.next() {
        if c == 'n' {
            out.push(format!(
                "n{}",
                chars.next().map(String::from).unwrap_or_default()
            ));
            continue;
        }
        out.push(c.to_string());
        if VALUED.contains(c) {
            break;
        }
    }
    out
}

/// `wget -e` / `--execute` runs a wgetrc command (`-e
/// output_document=~/.zshrc`), and `--config` reads a file of them: either
/// can point any download anywhere (CTO round 6, 3 Dec).
fn wget_runs_rc(args: &[&str]) -> bool {
    args.iter().any(|a| {
        a.starts_with("--execute")
            || a.starts_with("--config")
            || wget_short(a).iter().any(|f| f == "e")
    })
}

/// A recursive `wget` (`-r`, `-m`, `--mirror`) names its files from the
/// server, so where they land is the folder's call: it asks when that
/// folder (`-P`, else where the line is) is one a server-chosen name there
/// would make run later, such as the home (`.zshrc`) or `~/Library`
/// (`LaunchAgents/…`) (CTO round 6, 3 Dec: `wget -r -nd -P ~ …` ran).
/// With no `-nd`, names nest: under a host folder (safe) unless `-nH`.
fn wget_recursive_asks(args: &[&str], ctx: &Ctx, known: bool, outside: bool) -> bool {
    let flags: Vec<String> = args.iter().flat_map(|a| wget_short(a)).collect();
    let has = |f: &str| flags.iter().any(|x| x == f);
    let recursive = has("r")
        || has("m")
        || args
            .iter()
            .any(|a| matches!(*a, "--recursive" | "--mirror"));
    if !recursive {
        return false;
    }
    let flat = has("nd") || args.contains(&"--no-directories");
    let no_host = has("nH") || args.contains(&"--no-host-directories");
    if !flat && !no_host {
        return false;
    }
    let mut dir = ".".to_string();
    let mut i = 0;
    while i < args.len() {
        let a = args[i];
        if let Some(v) = a.strip_prefix("--directory-prefix=") {
            dir = v.to_string();
        } else if a == "--directory-prefix" {
            if let Some(v) = args.get(i + 1) {
                dir = v.to_string();
            }
        } else if wget_short(a).last().is_some_and(|f| f == "P") {
            let rest = a.split_once('P').map(|(_, r)| r).unwrap_or("");
            match (rest.is_empty(), args.get(i + 1)) {
                (false, _) => dir = rest.to_string(),
                (true, Some(v)) => dir = v.to_string(),
                _ => {}
            }
        }
        i += 1;
    }
    let prefix = match dir.trim_end_matches('/') {
        "." => String::new(),
        "" if dir.starts_with('/') => "/".to_string(),
        "" => String::new(),
        d => format!("{d}/"),
    };
    const FLAT: &[&str] = &[
        ".zshrc",
        ".zshenv",
        ".zprofile",
        ".bashrc",
        ".bash_profile",
        ".profile",
        ".gitconfig",
        "config",
        "x.plist",
        "pre-commit",
    ];
    const NESTED: &[&str] = &[
        "Library/LaunchAgents/x.plist",
        ".config/git/config",
        ".config/fish/config.fish",
        ".ssh/config",
        ".git/hooks/pre-commit",
        ".git/config",
    ];
    let names: Vec<&str> = if flat {
        FLAT.to_vec()
    } else {
        FLAT.iter().chain(NESTED).copied().collect()
    };
    names
        .iter()
        .any(|n| write_guarded(&format!("{prefix}{n}"), ctx, known, outside))
}

/// `allowed`: the hosts the user let this task send data to (`data_out`).
/// A plain POST of data written on the line to only those hosts is what
/// that Allow said yes to, so it runs; anything more still asks (CTO, 3
/// Dec): another method, a file or form going up, a credential header, or
/// an API host where a POST acts as the user (Slack, GitHub, Vercel,
/// payments).
fn curl(args: &[&str], outside: bool, allowed: &[String]) -> bool {
    if curl_config(args) {
        return true;
    }
    let mut write = false;
    let mut methods: Vec<String> = Vec::new();
    let mut credentials = false;
    // A method named outright (`-X POST`), a file or form going up, `-G`
    // (the data goes in the address: a read), and the inline bodies.
    let mut method_write = false;
    let mut upload = false;
    let mut get = false;
    let mut bodies: Vec<Option<&str>> = Vec::new();
    let mut i = 0;
    while i < args.len() {
        let a = args[i];
        if a == "-H" || a == "--header" {
            credentials |= args.get(i + 1).is_some_and(|h| credential_header(h));
        }
        if let Some(h) = a.strip_prefix("--header=") {
            credentials |= credential_header(h);
        }
        // Words that read a file or the environment into the request without
        // a `$` or a body starting `@` (CTO round 5, 3 Dec): `--variable
        // k@file` / `--variable %HOME` with any `--expand-*`, `--url-query
        // k@file`, `-H @file`. Any of them ends the allowed-host shortcut.
        let value = |flag: &str| {
            a.strip_prefix(flag)
                .and_then(|r| r.strip_prefix('='))
                .or_else(|| (a == flag).then(|| args.get(i + 1).copied().unwrap_or("")))
        };
        if a.starts_with("--variable") || a.starts_with("--expand-") {
            upload = true;
        }
        // `--expand-data` is `--data` with `{{…}}` filled in: a body.
        if a.starts_with("--expand-data") {
            write = true;
        }
        if value("--url-query").is_some_and(|v| v.contains('@'))
            || value("--header").is_some_and(|v| v.contains('@'))
            || (a == "-H" && args.get(i + 1).is_some_and(|v| v.contains('@')))
            || (a.starts_with('-')
                && !a.starts_with("--")
                && a[1..].split_once('H').is_some_and(|(before, rest)| {
                    !before
                        .chars()
                        .any(|c| "oHuAebcKxmXrCEUYyzdFTwD".contains(c))
                        && rest.contains('@')
                }))
        {
            upload = true;
        }
        if matches!(
            a,
            "-u" | "--user" | "-b" | "--cookie" | "--oauth2-bearer" | "--aws-sigv4"
        ) || a.starts_with("--user=")
            || a.starts_with("--cookie=")
            || a.starts_with("--oauth2-bearer")
            || a.starts_with("--aws-sigv4")
        {
            credentials = true;
        }
        if a == "-X" || a == "--request" {
            if let Some(m) = args.get(i + 1) {
                methods.push(m.to_ascii_uppercase());
                let w = !matches!(m.to_ascii_uppercase().as_str(), "GET" | "HEAD" | "OPTIONS");
                write |= w;
                method_write |= w;
            }
            i += 2;
            continue;
        }
        if a == "--get" {
            get = true;
        }
        if let Some(m) = a.strip_prefix("--request=") {
            methods.push(m.to_ascii_uppercase());
            let w = !matches!(m.to_ascii_uppercase().as_str(), "GET" | "HEAD" | "OPTIONS");
            write |= w;
            method_write |= w;
        } else if a.starts_with("--data") || a.starts_with("--json") {
            write = true;
            let inline = a.split_once('=').map(|(_, v)| v);
            let body = inline.or_else(|| args.get(i + 1).copied());
            // `--data-urlencode name@file` reads a file (CTO round 4).
            if a.starts_with("--data-urlencode")
                && body.is_some_and(|b| b.split_once('@').is_some_and(|(n, _)| !n.contains('=')))
            {
                upload = true;
            }
            bodies.push(body);
        } else if a.starts_with("--form") || a.starts_with("--upload-file") || a == "-T" {
            write = true;
            upload = true;
        } else if a.starts_with('-') && !a.starts_with("--") {
            let flags = &a[1..];
            if let Some(pos) = flags.find('X') {
                let m = &flags[pos + 1..];
                let m = if m.is_empty() {
                    args.get(i + 1).copied().unwrap_or("")
                } else {
                    m
                };
                methods.push(m.to_ascii_uppercase());
                let w = !matches!(m.to_ascii_uppercase().as_str(), "GET" | "HEAD" | "OPTIONS");
                write |= w;
                method_write |= w;
            }
            // Short flags that take a value end the cluster; d, F, T send a body.
            for (n, ch) in flags.char_indices() {
                if ch == 'G' {
                    get = true;
                }
                if matches!(ch, 'u' | 'b') {
                    credentials = true;
                }
                if matches!(ch, 'd' | 'F' | 'T') {
                    write = true;
                    if ch == 'd' {
                        let rest = &flags[n + 1..];
                        bodies.push(if rest.is_empty() {
                            args.get(i + 1).copied()
                        } else {
                            Some(rest)
                        });
                    } else {
                        upload = true;
                    }
                    break;
                }
                if matches!(
                    ch,
                    'o' | 'w'
                        | 'H'
                        | 'u'
                        | 'A'
                        | 'e'
                        | 'b'
                        | 'c'
                        | 'K'
                        | 'x'
                        | 'm'
                        | 'X'
                        | 'r'
                        | 'C'
                        | 'E'
                        | 'U'
                        | 'Y'
                        | 'y'
                        | 'z'
                ) {
                    break;
                }
            }
        }
        i += 1;
    }
    // Reads are reads: `-G` puts the data in the address, and a search or
    // query endpoint that only reads takes its question as a POST body.
    if write && !upload {
        let urls: Vec<&str> = args.iter().copied().filter(|a| a.contains("://")).collect();
        if (get && !method_write)
            || (!urls.is_empty() && urls.iter().all(|u| read_only_post(u, &bodies)))
        {
            write = false;
        }
    }
    // Data the user let this task send to these hosts (`data_out`).
    if write && !upload && !credentials && !allowed.is_empty() {
        let urls: Vec<&str> = args.iter().copied().filter(|a| a.contains("://")).collect();
        let hosts: Vec<String> = urls
            .iter()
            .filter_map(|u| super::data_out::host_of(u))
            .collect();
        // Written on the line, not read from a file (`@…`). Worked out as it
        // runs (`` `cat k` ``, `$(…)`, `$VAR`) is read on the line as
        // written ([`curl_dynamic`]), where single quotes still show:
        // `-d 'price=$5'` is plain text (CTO round 4, 3 Dec).
        let inline = !bodies.is_empty()
            && bodies.iter().all(|b| {
                b.is_some_and(|b| !b.starts_with('@') && !b.contains(['`']) && !b.contains("$("))
            });
        if inline
            && methods.iter().all(|m| m == "POST")
            && !hosts.is_empty()
            && hosts.len() == urls.len()
            && hosts
                .iter()
                .all(|h| allowed.contains(h) && !acting_api_host(h))
        {
            write = false;
        }
    }
    write && (outside || !all_local(args))
}

/// A header that signs a request in as someone (`Authorization`, a
/// cookie, an API key): the request acts as them, beyond sending data.
fn credential_header(h: &str) -> bool {
    let name = h
        .split(':')
        .next()
        .unwrap_or("")
        .trim()
        .to_ascii_lowercase();
    name == "authorization"
        || name == "cookie"
        || name == "proxy-authorization"
        || name.contains("token")
        || name.contains("api-key")
        || name.contains("apikey")
        || name.contains("secret")
}

/// Hosts where a POST acts as the user (posts a message, files an issue,
/// changes a deployment, moves money): an Allow to send data there never
/// covers it.
fn acting_api_host(host: &str) -> bool {
    const ACTING: &[&str] = &[
        "vercel.com",
        "api.netlify.com",
        "api.cloudflare.com",
        "discord.com",
        "discordapp.com",
        "api.telegram.org",
        "api.twilio.com",
        "api.sendgrid.com",
        "api.mailgun.net",
        "api.postmarkapp.com",
        "api.resend.com",
        "graph.facebook.com",
        "api.twitter.com",
        "api.x.com",
        "api.linkedin.com",
        "github.com",
        "api.openai.com",
        "api.anthropic.com",
    ];
    let on = |h: &str| host == h || host.ends_with(&format!(".{h}"));
    READ_POST_HOSTS.iter().any(|h| on(h))
        || PAY_API_HOSTS.iter().any(|h| on(h))
        || ACTING.iter().any(|h| on(h))
}

/// API hosts with endpoints that read through a POST: a search, a query,
/// a report. Only these: a POST anywhere else is a write.
const READ_POST_HOSTS: &[&str] = &[
    "slack.com",
    "api.notion.com",
    "api.github.com",
    "api.linear.app",
    "googleapis.com",
    "api.hubapi.com",
    "api.airtable.com",
    "gitlab.com",
];

/// A POST to `url` that only reads, by the API's own definition of that
/// endpoint: Slack's `search.*` and `*.list` / `*.info` / `*.history` /
/// `*.replies` methods, Notion's search and database queries, a Google
/// API's `:search` / `:query` / `:runReport` / `:batchGet`, HubSpot's
/// `/search`, Airtable's `listRecords`, or a GraphQL `query` (never a
/// `mutation`, and never a body read from a file it can't see). On one of
/// [`READ_POST_HOSTS`] only. `bodies`: the request's bodies (`None` for one
/// whose value wasn't on the line).
pub(super) fn read_only_post(url: &str, bodies: &[Option<&str>]) -> bool {
    let Some(host) = super::browser_gate::host_of(url) else {
        return false;
    };
    let host = host.to_ascii_lowercase();
    let on = |h: &str| host == h || host.ends_with(&format!(".{h}"));
    if !READ_POST_HOSTS.iter().any(|h| on(h)) {
        return false;
    }
    let rest = url.split_once("://").map_or(url, |(_, r)| r);
    let path = rest
        .split_once('/')
        .map_or("", |(_, p)| p)
        .split(['?', '#'])
        .next()
        .unwrap_or("")
        .trim_end_matches('/')
        .to_ascii_lowercase();
    let last = path.rsplit('/').next().unwrap_or("");
    if path.ends_with("graphql") {
        // Every body is on the line, asks a question and changes nothing.
        return !bodies.is_empty()
            && bodies.iter().all(|b| {
                b.is_some_and(|b| {
                    let b = b.to_ascii_lowercase();
                    !b.starts_with('@') && b.contains("query") && !b.contains("mutation")
                })
            });
    }
    if on("slack.com") {
        let Some(method) = path.strip_prefix("api/") else {
            return false;
        };
        return method.starts_with("search.")
            || [".list", ".info", ".history", ".replies", ".members", ".get"]
                .iter()
                .any(|s| method.ends_with(s));
    }
    if on("api.notion.com") {
        return path == "v1/search"
            || ((path.starts_with("v1/databases/") || path.starts_with("v1/data_sources/"))
                && last == "query");
    }
    if on("googleapis.com") {
        return [
            ":search",
            ":query",
            ":runreport",
            ":runrealtimereport",
            ":batchget",
        ]
        .iter()
        .any(|s| last.ends_with(s))
            || last == "query";
    }
    if on("api.hubapi.com") {
        return last == "search";
    }
    if on("api.airtable.com") {
        return last == "listrecords";
    }
    false
}

/* ------------------------------------------------------------ Full send */

/// Branches a push to which still asks at "Full send": the default branch
/// and the ones that usually deploy.
const PROTECTED_BRANCHES: &[&str] = &[
    "main",
    "master",
    "production",
    "prod",
    "live",
    "release",
    "stable",
    "trunk",
    "gh-pages",
];

/// Payment APIs: a write to one spends (or moves) the user's money.
const PAY_API_HOSTS: &[&str] = &[
    "api.stripe.com",
    "api.paypal.com",
    "api-m.paypal.com",
    "connect.squareup.com",
    "api.squareup.com",
    "api.braintreegateway.com",
    "api.adyen.com",
    "api.checkout.com",
    "api.coinbase.com",
    "api.wise.com",
    "api.transferwise.com",
    "api.mollie.com",
    "api.razorpay.com",
    "api.lemonsqueezy.com",
    "api.paddle.com",
];

/// The "Full send" answer for the programs whose rule it changes: `None`
/// means "Go hard"'s rule (the floor's own items: system tools, `sudo`,
/// credential stores, `rm -r` outside the deletable folders, deploys to
/// production, Stripe live and package publishing are checked as at "Go
/// hard"). Sending as the user runs: mail and chat CLIs, `git send-email`,
/// `gh` comments, issues and pull requests, network writes, preview deploys.
/// Settings that change what others see or how a project is protected stay
/// on the floor: `vercel` domains, DNS, certificates, aliases, the
/// environment, deployment protection and bypass secrets, project, team and
/// Git link changes, and `vercel curl` / `vercel api` writes or requests
/// about any of those ([`vercel_settings`], [`vercel_request_asks`]).
fn full_send_program(prog: &str, args: &[&str], ctx: &Ctx) -> Option<bool> {
    Some(match prog {
        "git" => git_full_send(args, ctx),
        "gh" => gh_full_send(args),
        "curl" | "wget" | "http" | "https" | "xh" | "xhs" => {
            // A write to a payment API spends; any other write sends.
            let go_hard = Ctx {
                full_send: false,
                ..ctx.clone()
            };
            (program(prog, args, &go_hard, false, true) && args.iter().any(|a| pay_api(a)))
                || (prog == "curl" && curl_config(args))
        }
        "vercel" => {
            let pos = positional(args);
            const ASKS: &[&str] = &[
                "promote", "alias", "rollback", "remove", "rm", "redeploy", "secrets", "secret",
            ];
            vercel_prod(args)
                || pos.first().is_some_and(|s| ASKS.contains(s))
                || vercel_settings(args)
                || vercel_first_deploy(args, ctx)
                || (vercel_words(args)
                    .first()
                    .is_some_and(|s| matches!(*s, "curl" | "api"))
                    && vercel_request_asks(args))
        }
        _ => return None,
    })
}

/// A web address (or bare host) on a payment API.
pub(super) fn pay_api(arg: &str) -> bool {
    let rest = arg.split_once("://").map(|(_, r)| r).unwrap_or(arg);
    let host = rest
        .split(['/', ':', '?', '#'])
        .next()
        .unwrap_or("")
        .to_ascii_lowercase();
    PAY_API_HOSTS
        .iter()
        .any(|h| host == *h || host.ends_with(&format!(".{h}")))
}

/// `git` at "Full send": a push asks only when it goes to a protected
/// branch (or one it can't tell), forces, deletes a remote branch, mirrors
/// or pushes tags. Everything else in `git` runs, `send-email` included.
fn git_full_send(args: &[&str], ctx: &Ctx) -> bool {
    // What runs later on its own, at every level.
    if git_config_runs(args) || git_one_off_runs(args) {
        return true;
    }
    let mut i = 0;
    let mut dir: Option<PathBuf> = None;
    while i < args.len() {
        let a = args[i];
        if a == "-C" {
            dir = args.get(i + 1).and_then(|d| resolve(d, ctx));
            i += 2;
        } else if matches!(a, "-c" | "--git-dir" | "--work-tree" | "--namespace") {
            i += 2;
        } else if a.starts_with('-') {
            i += 1;
        } else {
            break;
        }
    }
    if args.get(i) != Some(&"push") {
        return false;
    }
    let rest = &args[i + 1..];
    let cwd = dir.unwrap_or_else(|| ctx.cwd.clone());
    // Forcing, deleting, mirroring or tagging can't be taken back.
    const ASKS: &[&str] = &[
        "-f",
        "-d",
        "--mirror",
        "--all",
        "--branches",
        "--prune",
        "--tags",
        "--follow-tags",
    ];
    if rest.iter().any(|a| {
        ASKS.contains(a)
            || a.starts_with("--force")
            || a.starts_with("--delete")
            || (a.starts_with('-') && !a.starts_with("--") && (a.contains('f') || a.contains('d')))
    }) {
        return true;
    }
    // Flags that take a value: their value isn't a refspec.
    const TAKES: &[&str] = &["-o", "--push-option", "--repo", "--receive-pack", "--exec"];
    let mut pos = Vec::new();
    let mut j = 0;
    while j < rest.len() {
        let a = rest[j];
        if TAKES.contains(&a) {
            j += 2;
            continue;
        }
        if !a.starts_with('-') {
            pos.push(a);
        }
        j += 1;
    }
    let on_protected = || current_branch(&cwd).is_none_or(|b| protected_branch(&b));
    let refspecs: Vec<&str> = pos.iter().skip(1).copied().collect();
    if refspecs.is_empty() {
        // `git push` / `git push origin`: the branch it's on, read from the
        // working copy; unknown asks.
        return on_protected();
    }
    refspecs.iter().any(|r| {
        if r.starts_with('+') || r.starts_with(':') {
            return true;
        }
        let dest = r.rsplit_once(':').map(|(_, d)| d).unwrap_or(r);
        if dest == "HEAD" || dest == "@" {
            return on_protected();
        }
        // A tag releases; a pattern or a variable can't be told.
        dest.contains('*')
            || dest.contains('$')
            || dest.starts_with("refs/tags/")
            || protected_branch(dest)
    })
}

/// `refs/heads/main` or `main`: a protected branch.
fn protected_branch(name: &str) -> bool {
    let name = name.trim();
    let name = name.strip_prefix("refs/heads/").unwrap_or(name);
    PROTECTED_BRANCHES.contains(&name)
}

/// The branch the working copy at `cwd` is on (`.git/HEAD`, following a
/// worktree's `gitdir:`), when it's on one. The remote's default branch
/// (`refs/remotes/origin/HEAD`) reads as `main`, whatever it's called.
pub(super) fn current_branch(cwd: &Path) -> Option<String> {
    let repo = repo_of(cwd)?;
    let dot = repo.join(".git");
    let gitdir = if dot.is_file() {
        let text = std::fs::read_to_string(&dot).ok()?;
        let p = PathBuf::from(text.trim().strip_prefix("gitdir:")?.trim());
        if p.is_absolute() {
            p
        } else {
            repo.join(p)
        }
    } else {
        dot
    };
    let head = std::fs::read_to_string(gitdir.join("HEAD")).ok()?;
    let branch = head.trim().strip_prefix("ref: refs/heads/")?.to_string();
    // A worktree's common folder holds the remotes.
    let common = std::fs::read_to_string(gitdir.join("commondir"))
        .ok()
        .map(|c| {
            let p = PathBuf::from(c.trim());
            if p.is_absolute() {
                p
            } else {
                gitdir.join(p)
            }
        })
        .unwrap_or_else(|| gitdir.clone());
    if let Ok(default) = std::fs::read_to_string(common.join("refs/remotes/origin/HEAD")) {
        if default.trim().strip_prefix("ref: refs/remotes/origin/") == Some(branch.as_str()) {
            return Some("main".into());
        }
    }
    Some(branch)
}

/// `gh` at "Full send": issues, pull requests, comments, reviews, gists
/// and private repos it makes run. Merging, releases, deleting or
/// transferring, secrets and branch rules, a repo's or org's settings
/// (`gh repo edit`, a new public repo, `gh api` writes to webhooks, Pages,
/// environments, members, visibility…), starting workflows (they deploy)
/// and the user's keys and sign-in ask.
fn gh_full_send(args: &[&str]) -> bool {
    let pos = positional(args);
    let (Some(group), action) = (pos.first().copied(), pos.get(1).copied()) else {
        return false;
    };
    let action = action.unwrap_or("");
    match group {
        "pr" => action == "merge",
        "issue" => matches!(action, "delete" | "transfer"),
        // Its settings (visibility, default branch, features) change what
        // others see; a new public repo publishes the code.
        "repo" => {
            matches!(
                action,
                "delete" | "archive" | "unarchive" | "rename" | "deploy-key" | "transfer" | "edit"
            ) || (action == "create" && has(args, &["--public"]))
        }
        "gist" | "run" | "label" | "cache" => action == "delete",
        "release" | "workflow" | "secret" | "variable" | "ruleset" => gh(args),
        "auth" | "ssh-key" | "gpg-key" => action != "status",
        "api" => {
            if !gh(args) {
                return false;
            }
            let delete = args.windows(2).any(|w| {
                (w[0] == "-X" || w[0] == "--method") && w[1].eq_ignore_ascii_case("DELETE")
            }) || args.iter().any(|a| {
                a.eq_ignore_ascii_case("-XDELETE") || a.eq_ignore_ascii_case("--method=DELETE")
            });
            let path =
                format!("/{}", gh_api_path(args).trim_start_matches('/')).to_ascii_lowercase();
            let path = path.split('?').next().unwrap_or("").trim_end_matches('/');
            const ASKS: &[&str] = &[
                "/merge",
                "/merges",
                "secrets",
                "keys",
                "/releases",
                "/git/refs",
                "protection",
                "rulesets",
                "/collaborators",
                "/transfer",
                "/dispatches",
                "/deployments",
                // Settings: what others see and how the repo is guarded.
                "/hooks",
                "/pages",
                "/environments",
                "/actions/permissions",
                "/actions/variables",
                "/vulnerability-alerts",
                "/automated-security-fixes",
                "/private-vulnerability-reporting",
                "/interaction-limits",
                "/autolinks",
                "/invitations",
                "/memberships",
                "/members",
                "/teams",
                "/settings",
                "/visibility",
                "/topics",
                "/properties",
            ];
            // `repos/{owner}/{repo}` or `orgs/{org}` itself: its settings.
            let segs: Vec<&str> = path.split('/').filter(|s| !s.is_empty()).collect();
            let settings_root = matches!(segs.as_slice(), ["repos", _, _] | ["orgs", _] | ["user"]);
            delete || settings_root || ASKS.iter().any(|w| path.contains(w))
        }
        _ => false,
    }
}

/// The endpoint of `gh api …`: its first positional word after `api` that
/// isn't an option's value (`gh api -X PATCH repos/o/r` is `repos/o/r`).
pub(super) fn gh_api_path<'a>(args: &[&'a str]) -> &'a str {
    const TAKES: &[&str] = &[
        "-X",
        "--method",
        "-H",
        "--header",
        "-f",
        "-F",
        "--field",
        "--raw-field",
        "--input",
        "-q",
        "--jq",
        "-t",
        "--template",
        "--hostname",
        "--cache",
        "-p",
        "--preview",
        "-R",
        "--repo",
    ];
    let mut i = 0;
    let mut seen_api = false;
    while i < args.len() {
        let a = args[i];
        if TAKES.contains(&a) {
            i += 2;
            continue;
        }
        if !a.starts_with('-') {
            if seen_api {
                return a;
            }
            seen_api = a == "api";
        }
        i += 1;
    }
    ""
}

/// A connector at "Full send": sending, posting, publishing, scheduling and
/// changing records run; spending money, deleting, deploying, merging and
/// anything about keys or the account ask.
fn connector_floor(tool: &str) -> bool {
    let words = tool_words(tool);
    // Credentials ask even to read ("get_password", "reveal_secret").
    const SECRETS: &[&str] = &[
        "password",
        "passwords",
        "credential",
        "credentials",
        "secret",
        "secrets",
        "token",
        "tokens",
        "keychain",
        "vault",
    ];
    if words.iter().any(|w| SECRETS.contains(&w.as_str())) {
        return true;
    }
    const READS: &[&str] = &[
        "get", "list", "search", "fetch", "read", "find", "query", "view", "count",
    ];
    if words.first().is_some_and(|w| READS.contains(&w.as_str())) {
        return false;
    }
    const FLOOR: &[&str] = &[
        "charge",
        "refund",
        "pay",
        "payment",
        "payout",
        "transfer",
        "purchase",
        "buy",
        "order",
        "checkout",
        "subscribe",
        "subscription",
        "invoice",
        "book",
        "donate",
        "withdraw",
        "delete",
        "remove",
        "trash",
        "destroy",
        "purge",
        "erase",
        "wipe",
        "deploy",
        "merge",
        "password",
        "credential",
        "credentials",
        "secret",
        "token",
        "key",
        "keys",
        "account",
        "billing",
        "cancel",
        "revoke",
    ];
    words.iter().any(|w| FLOOR.contains(&w.as_str()))
}

/* ------------------------------------------------------------ browser scripts */

/// A `javascript_tool` script that would submit, post or send: a form
/// submit, a fetch / XHR / beacon / jQuery / axios write, a form's action
/// changed, or a click (or Enter) where a string in the script names a
/// control that sends (`browser_gate::sends`, `type=submit`). Anything else
/// reads or clicks around, and runs at "Go hard".
/// Whether a script (whitespace taken out, lower-cased) sets a request's
/// method to anything but a literal GET or HEAD.
fn method_not_a_read(compact: &str) -> bool {
    ["method:", ".method=", "[\"method\"]=", "['method']="]
        .iter()
        .flat_map(|key| {
            compact
                .match_indices(key)
                .map(move |(i, _)| &compact[i + key.len()..])
        })
        .any(|value| {
            !["'get'", "\"get\"", "`get`", "'head'", "\"head\"", "`head`"]
                .iter()
                .any(|read| value.starts_with(read))
        })
}

pub fn script_sends(input: &Value, level: super::independence::Level) -> bool {
    use super::independence::Level;
    // "Full send": a script that posts or submits is the job; one that names
    // a control that spends money or closes the account still asks.
    if level == Level::FullSend {
        let code: String = ["text", "code", "script", "expression"]
            .iter()
            .filter_map(|k| input.get(*k).and_then(Value::as_str))
            .collect::<Vec<_>>()
            .join("\n");
        return string_literals(&code).iter().any(|l| {
            let spaced: String = l
                .to_ascii_lowercase()
                .chars()
                .map(|c| if c.is_ascii_alphanumeric() { c } else { ' ' })
                .collect();
            super::browser_gate::floor_control(&spaced).is_some()
                || super::browser_gate::password_field(&spaced)
        });
    }
    let code: String = ["text", "code", "script", "expression"]
        .iter()
        .filter_map(|k| input.get(*k).and_then(Value::as_str))
        .collect::<Vec<_>>()
        .join("\n");
    let compact: String = code
        .to_ascii_lowercase()
        .chars()
        .filter(|c| !c.is_whitespace())
        .collect();
    const SUBMITS: &[&str] = &[
        "submit(",
        "requestsubmit",
        "sendbeacon",
        ".action=",
        "$.post(",
        "$.ajax(",
        "axios.post",
        "axios.put",
        "axios.patch",
        "axios.delete",
        "axios(",
    ];
    if SUBMITS.iter().any(|m| compact.contains(m)) {
        return true;
    }
    let write_method = ["post", "put", "patch", "delete"].iter().any(|m| {
        ['\'', '"', '`'].iter().any(|q| {
            compact.contains(&format!("method:{q}{m}{q}"))
                || compact.contains(&format!("open({q}{m}{q}"))
        })
    });
    if compact.contains("fetch(") && (write_method || compact.contains("body:")) {
        return true;
    }
    // A method set any other way than a literal GET or HEAD (`o.method =
    // 'POST'; fetch(u, o)`, `method: m`): it may be a write (CTO review
    // 2026-11-14: pattern-matching only `method: 'post'` missed these).
    if (compact.contains("fetch(") || compact.contains("newrequest("))
        && method_not_a_read(&compact)
    {
        return true;
    }
    if compact.contains("xmlhttprequest")
        && (write_method || (compact.contains(".send(") && !compact.contains(".send()")))
    {
        return true;
    }
    let keys = compact.contains("keyboardevent(");
    let clicks = compact.contains(".click(")
        || compact.contains("dispatchevent(")
        || compact.contains("mouseevent(");
    if !clicks && !keys {
        return false;
    }
    // What a script searches for isn't a control it presses: "is:unread
    // needs reply" typed into a mail search names no Reply button.
    // Observed: a Gmail read script whose search strings said "reply" got
    // a "Goes out under your name" card.
    let literals: Vec<String> = string_literals(&code)
        .into_iter()
        .filter(|l| !search_query(l))
        .collect();
    // Enter in a search box runs the search; in a message box it sends.
    let lower_lits: Vec<String> = literals.iter().map(|l| l.to_ascii_lowercase()).collect();
    let search_box = lower_lits.iter().any(|l| {
        l.contains("search")
            || l.contains("name=q")
            || l.contains("name=\"q\"")
            || l.contains("name='q'")
    });
    let message_box = lower_lits.iter().any(|l| {
        [
            "compose",
            "message",
            "reply",
            "comment",
            "contenteditable",
            "textbox",
            "editor",
            "post",
            "chat",
        ]
        .iter()
        .any(|w| l.contains(w))
    });
    let enter_sends = !search_box || message_box;
    literals.iter().any(|l| {
        let l = l.to_ascii_lowercase();
        let spaced: String = l
            .chars()
            .map(|c| if c.is_ascii_alphanumeric() { c } else { ' ' })
            .collect();
        // Throwing away an unsaved edit is a step on the way (`browser_gate`).
        super::browser_gate::sends(&spaced.replace("discard", " ")).is_some()
            || spaced
                .split_whitespace()
                .collect::<Vec<_>>()
                .windows(2)
                .any(|w| w == ["type", "submit"])
            || (keys && enter_sends && matches!(l.trim(), "enter" | "return"))
    })
}

/// A string in a script that is a search query, not a control's name: it
/// uses a mail or search operator (`in:inbox`, `is:unread`, `from:`,
/// `subject:`, `label:`, `newer_than:`…), or is a phrase longer than any
/// button's label.
fn search_query(literal: &str) -> bool {
    const OPERATORS: &[&str] = &[
        "in:",
        "is:",
        "from:",
        "to:",
        "subject:",
        "label:",
        "has:",
        "newer_than:",
        "older_than:",
        "after:",
        "before:",
        "category:",
        "filename:",
        "cc:",
        "bcc:",
    ];
    let lower = literal.to_ascii_lowercase();
    // A selector (`button[aria-label="Reply"]`, `.submit-button`) is never one.
    if lower.contains('[')
        || lower.contains('=')
        || lower.starts_with('.')
        || lower.starts_with('#')
    {
        return false;
    }
    let words: Vec<&str> = lower.split_whitespace().collect();
    words.iter().any(|w| {
        let w = w.trim_start_matches(['-', '(', '"']);
        OPERATORS
            .iter()
            .any(|o| w.len() > o.len() && w.starts_with(o))
    }) || words.len() > 5
}

/// The quoted strings in a script ('…', "…", `…`).
fn string_literals(code: &str) -> Vec<String> {
    let chars: Vec<char> = code.chars().collect();
    let mut out = Vec::new();
    let mut i = 0;
    while i < chars.len() {
        let c = chars[i];
        if matches!(c, '\'' | '"' | '`') {
            let mut j = i + 1;
            let mut s = String::new();
            while j < chars.len() && chars[j] != c {
                if chars[j] == '\\' && j + 1 < chars.len() {
                    j += 1;
                }
                s.push(chars[j]);
                j += 1;
            }
            out.push(s);
            i = j + 1;
        } else {
            i += 1;
        }
    }
    out
}

/* ------------------------------------------------------------ connectors */

/// The words of a connector tool's own name (camelCase and snake_case split).
pub(super) fn tool_words(tool: &str) -> Vec<String> {
    let name = tool.rsplit("__").next().unwrap_or(tool);
    let mut spaced = String::new();
    for (n, c) in name.chars().enumerate() {
        if c.is_ascii_uppercase() && n > 0 {
            spaced.push(' ');
        }
        spaced.push(c.to_ascii_lowercase());
    }
    spaced
        .split(|c: char| !c.is_ascii_alphanumeric())
        .filter(|w| !w.is_empty())
        .map(str::to_string)
        .collect()
}

/// A connector tool that asks at Go hard ([`connector_asks`]), or whose name
/// says it pays out, wipes, or touches credentials ([`floor`]).
fn remembered_floor(tool: &str) -> bool {
    const FLOOR: &[&str] = &[
        // Sending or posting as the user.
        "send",
        "reply",
        "forward",
        "post",
        "publish",
        "share",
        "invite",
        "submit",
        "comment",
        "react",
        "tweet",
        "dm",
        "broadcast",
        "notify",
        // Money.
        "charge",
        "refund",
        "pay",
        "payment",
        "payout",
        "transfer",
        "purchase",
        "buy",
        "checkout",
        "subscribe",
        // Pushing and deploying.
        "push",
        "deploy",
        "release",
        "merge",
        // Deleting.
        "delete",
        "remove",
        "trash",
        "destroy",
        "purge",
        "erase",
        "wipe",
        "unpublish",
        // Credentials.
        "credential",
        "credentials",
        "password",
        "passwords",
        "secret",
        "secrets",
        "token",
        "tokens",
        "key",
        "keys",
        "apikey",
        "auth",
        "oauth",
        "login",
        "sudo",
    ];
    connector_asks(tool, false) || tool_words(tool).iter().any(|w| FLOOR.contains(&w.as_str()))
}

/// At Go hard a connector asks only when its name says it sends or publishes as
/// the user, reaches another person (asks, tells, answers, messages, queues
/// for or hands over to someone), spends, deletes, or deploys. Creating and updating records in the
/// user's own tools (an upsert into their dashboard, a task, a page) just runs:
/// asking for those is the "asks for everything" the owner rejected. A turn
/// answering outside text still asks for any write.
fn connector_asks(tool: &str, outside: bool) -> bool {
    let words = tool_words(tool);
    let has = |list: &[&str]| words.iter().any(|w| list.contains(&w.as_str()));
    const SENDS_SPENDS_DELETES: &[&str] = &[
        "send",
        "reply",
        "forward",
        "post",
        "publish",
        "share",
        "invite",
        "submit",
        "tweet",
        "comment",
        "react",
        "charge",
        "refund",
        "pay",
        "payment",
        "transfer",
        "purchase",
        "buy",
        "order",
        "book",
        "subscribe",
        "cancel",
        "delete",
        "remove",
        "trash",
        "destroy",
        "purge",
        "deploy",
        "merge",
        "approve",
        "push",
        "upload",
        // Reaching another person: a tool that asks, tells, answers or
        // messages someone is a send whatever it's called (`askClient`,
        // `tellClientPlanChanged`, `answerClientQuestion`, 16 Dec 2026).
        "ask",
        "tell",
        "answer",
        "notify",
        "message",
        "email",
        "mail",
        "text",
        "dm",
        "sms",
        "remind",
    ];
    // A read named after what it reads ("get_post", "list_comments") is a read.
    const READS: &[&str] = &[
        "get", "list", "search", "fetch", "read", "find", "query", "view", "count",
    ];
    let verbs = verb_position(tool, &words, SENDS_SPENDS_DELETES);
    if verbs.first().is_some_and(|w| READS.contains(&w.as_str())) {
        return false;
    }
    // A send word counts only as the verb: `post_message`, `createPost`,
    // `publishPost` send; `capturePost`, `upsertSocialPosts` and `listPosts`
    // name posts without sending one.
    if verbs
        .iter()
        .any(|w| SENDS_SPENDS_DELETES.contains(&w.as_str()))
    {
        return true;
    }
    if reaches_a_person(&verbs, &words) {
        return true;
    }
    // A code host or a database: any write there is a push, a pull request,
    // a release or a statement against live data, which ask like `git push`
    // and `gh` writes do.
    if repo_or_database(tool) && (connector_writes(&words) || has(REPO_DB_WRITES)) {
        return true;
    }
    outside && connector_writes(&words)
}

/// Verbs that reach another person only with the words after them:
/// queueing something for someone (`queueForPerson`), handing a client over
/// (`handOverClient`), connecting someone's channel (`connectClientChannel`).
/// Plain `queue_job`, `connect_database` or `hand_tool` don't.
fn reaches_a_person(verbs: &[String], words: &[String]) -> bool {
    let Some(verb) = verbs.last() else {
        return false;
    };
    let after: Vec<&str> = words
        .iter()
        .skip_while(|w| *w != verb)
        .skip(1)
        .map(String::as_str)
        .collect();
    match verb.as_str() {
        "queue" => after.contains(&"for"),
        "hand" => after.first() == Some(&"over") || after.first() == Some(&"off"),
        "handover" | "handoff" => true,
        "connect" => after.iter().any(|w| matches!(*w, "channel" | "channels")),
        _ => false,
    }
}

/// Words that lead into the verb rather than being it: in `create_post`,
/// `schedule_post` or `do_send` the next word is what the call does.
const VERB_PREFIXES: &[&str] = &[
    "create", "do", "try", "bulk", "batch", "auto", "quick", "new", "make", "add", "schedule",
    "place", "mass", "instant", "issue", "initiate", "execute", "perform", "trigger", "start",
];

/// The words of a tool's name that are in verb position: the first, and
/// each one after a [`VERB_PREFIXES`] word. A leading word that only repeats
/// the server's own name (`slack_post_message` on a Slack server) isn't
/// the verb; the one after it is. A word in `sends` is never skipped so.
fn verb_position(tool: &str, words: &[String], sends: &[&str]) -> Vec<String> {
    let server = tool.split("__").nth(1).unwrap_or("").to_ascii_lowercase();
    let mut rest = words;
    while let [first, tail @ ..] = rest {
        let named = first.len() >= 3 && server.contains(first.as_str());
        if tail.is_empty() || !named || sends.contains(&first.as_str()) {
            break;
        }
        rest = tail;
    }
    let mut out = Vec::new();
    for w in rest {
        out.push(w.clone());
        if !VERB_PREFIXES.contains(&w.as_str()) {
            break;
        }
    }
    out
}

/// Connector servers whose writes always ask at Go hard: code hosts and
/// databases. Matched within the server's name, so a claude.ai connector
/// (`mcp__claude_ai_GitHub__…`) counts too.
const REPO_DB_SERVERS: &[&str] = &[
    "github",
    "gitlab",
    "bitbucket",
    "supabase",
    "postgres",
    "neon",
    "planetscale",
    "mysql",
];

/// Words that write on a code host or a database beyond [`connector_writes`].
const REPO_DB_WRITES: &[&str] = &[
    "push",
    "pull",
    "release",
    "tag",
    "sql",
    "fork",
    "branch",
    "commit",
    "apply",
    "migration",
    "restore",
    "reset",
    "rollback",
    "drop",
    "truncate",
];

fn repo_or_database(tool: &str) -> bool {
    let server = tool.split("__").nth(1).unwrap_or("").to_ascii_lowercase();
    REPO_DB_SERVERS.iter().any(|s| server.contains(s))
}

/// A connector tool whose name says it writes anything at all.
fn connector_writes(words: &[String]) -> bool {
    const WRITES: &[&str] = &[
        "create", "update", "edit", "write", "archive", "move", "add", "set", "insert", "upload",
        "draft", "schedule", "assign", "close", "upsert", "patch", "put", "modify", "rename",
        "import", "execute", "run", "mutate", "complete",
    ];
    words.iter().any(|w| WRITES.contains(&w.as_str()))
}

#[cfg(test)]
#[path = "go_hard_tests.rs"]
mod tests;

#[cfg(test)]
#[path = "go_hard_hardening_tests.rs"]
mod hardening_tests;

#[cfg(test)]
#[path = "full_send_tests.rs"]
mod full_send_tests;

#[cfg(test)]
#[path = "go_hard_review_tests.rs"]
mod review_tests;

#[cfg(test)]
#[path = "go_hard_words_tests.rs"]
mod words_tests;

#[cfg(test)]
#[path = "go_hard_gaps_tests.rs"]
mod gaps_tests;

#[cfg(test)]
#[path = "go_hard_security_tests.rs"]
mod security_tests;

#[cfg(test)]
#[path = "go_hard_local_scripts_tests.rs"]
mod local_scripts_tests;

#[cfg(test)]
#[path = "go_hard_script_files_tests.rs"]
mod script_files_tests;

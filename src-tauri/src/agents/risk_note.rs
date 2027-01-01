//! The one plain sentence under a card's title that says what is at risk
//! (`Approval::risk_note`): "Deletes ~/Exports/2024 for good.", "Publishes to
//! main, which others can see.", "Sends data to api.example.com.". Made on
//! the Mac from the call itself, and only from what the command lexer can
//! parse: a name that can't be read is left out of the sentence, never
//! guessed, and a call nothing here recognises gets no sentence at all.

use serde_json::Value;

use super::go_hard;

/// The sentence for this call, or `None`. A command line with several
/// reasons says the gravest (a delete before a push before a download).
pub fn of(tool: &str, input: &Value) -> Option<String> {
    if go_hard::spends(tool, input) {
        return Some("Spends money.".into());
    }
    if tool != "Bash" {
        return None;
    }
    let command = input.get("command").and_then(Value::as_str)?;
    // Text a heredoc feeds a program is data or code, not commands (a script
    // that mentions `git push` doesn't push); code that posts is `script`.
    let commands = go_hard::commands(&drop_heredocs(command));
    // Code run inline (`python3 - <<EOF`, `node -e`) that posts somewhere.
    let interpreted = commands.iter().any(|w| {
        w.first().is_some_and(|p| {
            matches!(
                go_hard::base(p),
                "python" | "python3" | "node" | "ruby" | "deno" | "perl" | "bun"
            )
        })
    });
    let script = interpreted && go_hard::code_sends_off_mac(command);
    commands
        .iter()
        .filter_map(|words| of_words(words))
        .chain(script.then(|| (9, "Sends data off this Mac.".to_string())))
        .min_by_key(|(rank, _)| *rank)
        .map(|(_, said)| said)
}

/// A command line without its heredocs' bodies.
fn drop_heredocs(command: &str) -> String {
    let mut out = Vec::new();
    let mut until: Option<String> = None;
    for line in command.lines() {
        if let Some(end) = &until {
            if line.trim() == end {
                until = None;
            }
            continue;
        }
        out.push(line);
        if let Some(at) = line.find("<<") {
            let tag: String = line[at + 2..]
                .trim_start_matches(['-', '~'])
                .trim_start()
                .chars()
                .filter(|c| !matches!(c, '\'' | '"'))
                .take_while(|c| c.is_ascii_alphanumeric() || *c == '_')
                .collect();
            if !tag.is_empty() {
                until = Some(tag);
            }
        }
    }
    out.join("\n")
}

/// A saved login named in a command: a `.env` file, a `…_TOKEN`/`_KEY`/
/// `_SECRET`/`_PASSWORD` name, an `Authorization` header or the Keychain.
fn names_a_login(words: &[&str]) -> bool {
    words.iter().any(|w| {
        let upper = w.to_ascii_uppercase();
        w.contains(".env")
            || w.contains("Authorization")
            || w.contains("Bearer ")
            || ["TOKEN", "_KEY", "SECRET", "PASSWORD", "API_KEY"]
                .iter()
                .any(|k| upper.contains(k) && w.chars().any(|c| c.is_ascii_uppercase()))
            || w.starts_with("find-generic-password")
            || w.starts_with("find-internet-password")
    })
}

fn of_words(words: &[String]) -> Option<(u8, String)> {
    let all: Vec<&str> = words.iter().map(String::as_str).collect();
    let all = go_hard::unwrapped(&all);
    let (prog, args) = all.split_first()?;
    let prog = go_hard::base(prog);
    let positional = go_hard::positional(args);
    let login = names_a_login(args);
    let host = || {
        args.iter()
            .filter(|a| !a.contains(['$', '`']))
            .find_map(|a| super::browser_gate::host_of(a))
            .or_else(|| {
                positional
                    .iter()
                    .filter(|a| a.contains('.') && !a.contains(['/', '$', '`']))
                    .find_map(|a| super::browser_gate::host_of(&format!("https://{a}")))
            })
    };
    let first = positional.first().copied().unwrap_or("");
    Some(match prog {
        "rm" | "rmdir" | "trash" | "unlink" => {
            let targets: Vec<&str> = positional
                .iter()
                .copied()
                .filter(|t| !t.contains(['$', '`', '*', '?']))
                .collect();
            // A glob or variable can't be read as a name: say it plainly.
            if targets.is_empty() || targets.len() != positional.len() {
                return (!positional.is_empty()).then(|| (0, "Deletes files for good.".into()));
            }
            (0, format!("Deletes {} for good.", list(&targets)))
        }
        "git" => {
            let rest = go_hard::positional(&args[args.iter().position(|a| *a == "push")?..]);
            // `positional` drops flags: [push, remote?, ref?]
            let target = rest
                .get(2)
                .map(|r| r.rsplit(':').next().unwrap_or(r))
                .map(|r| r.trim_start_matches("refs/heads/"))
                .filter(|r| !r.is_empty() && !r.contains(['$', '`']));
            (
                1,
                match target {
                    Some(r) => format!("Publishes to {r}, which others can see."),
                    None => "Publishes your commits, which others can see.".into(),
                },
            )
        }
        "gh" if go_hard::gh_writes(args) => {
            (2, "Changes things on GitHub that others can see.".into())
        }
        "gh" => (8, "Reads from GitHub.".into()),
        "vercel" | "netlify" | "wrangler" => {
            let words = if prog == "vercel" {
                go_hard::vercel_words(args)
            } else {
                positional.clone()
            };
            let sub =
                words
                    .first()
                    .copied()
                    .unwrap_or(if prog == "vercel" { "deploy" } else { "" });
            let prod = args.iter().any(|a| matches!(*a, "--prod" | "--production"))
                || matches!(sub, "promote" | "rollback" | "alias");
            match sub {
                "deploy" | "redeploy" | "promote" | "rollback" | "alias" | "pages" | "publish" => (
                    2,
                    if prod {
                        "Puts it live on the production site.".into()
                    } else {
                        "Publishes a preview others can open.".into()
                    },
                ),
                "env" | "secret" | "domains" | "dns"
                    if matches!(
                        words.get(1).copied(),
                        Some("add" | "rm" | "remove" | "update" | "put" | "delete")
                    ) =>
                {
                    (2, "Changes the live site's settings.".into())
                }
                _ => (
                    8,
                    format!(
                        "Reads from {}.",
                        if prog == "vercel" {
                            "Vercel"
                        } else if prog == "netlify" {
                            "Netlify"
                        } else {
                            "Cloudflare"
                        }
                    ),
                ),
            }
        }
        p if go_hard::is_messenger(p) => (3, "Sends a message as you.".into()),
        p if go_hard::web_write(p, args) => (
            3,
            match (host(), login) {
                (Some(h), true) => format!("Sends data to {h} with a login."),
                (Some(h), false) => format!("Sends data to {h}."),
                (None, true) => "Sends data to another site with a login.".into(),
                (None, false) => "Sends data to another site.".into(),
            },
        ),
        "sudo" | "doas" => (4, "Runs as an administrator on this Mac.".into()),
        // Only the verbs that change something; listing and reading don't.
        "launchctl"
            if matches!(
                first,
                "load"
                    | "unload"
                    | "bootstrap"
                    | "bootout"
                    | "enable"
                    | "disable"
                    | "kickstart"
                    | "remove"
                    | "submit"
            ) =>
        {
            (4, "Changes how this Mac runs.".into())
        }
        "crontab" if !args.iter().any(|a| *a == "-l") => (4, "Changes how this Mac runs.".into()),
        "pmset"
            if args
                .iter()
                .any(|a| matches!(*a, "-a" | "-b" | "-c" | "disablesleep" | "sleepnow")) =>
        {
            (4, "Changes how this Mac runs.".into())
        }
        "diskutil" if !matches!(first, "list" | "info" | "apfs" | "") => {
            (4, "Changes how this Mac runs.".into())
        }
        "csrutil" | "systemsetup" if first != "status" => (4, "Changes how this Mac runs.".into()),
        "defaults" if matches!(first, "write" | "delete") => {
            (4, "Changes how this Mac runs.".into())
        }
        "osascript" => (5, "Controls another app on this Mac.".into()),
        "security" | "op" if login || matches!(first, "read" | "item") => {
            (6, "Reads a saved login.".into())
        }
        "npm" | "pnpm" | "yarn" | "bun" | "pip" | "pip3" | "cargo" | "brew" => {
            if !matches!(first, "install" | "i" | "add") {
                return None;
            }
            let pkgs: Vec<&str> = positional[1..].to_vec();
            (
                7,
                if pkgs.is_empty() {
                    "Installs the project's dependencies.".into()
                } else {
                    format!("Adds {} to the project.", list(&pkgs))
                },
            )
        }
        "curl" | "wget" | "http" | "https" | "xh" => match (host(), login) {
            (Some(h), true) => (6, format!("Uses a saved login on {h}.")),
            (None, true) => (6, "Uses a saved login on another site.".into()),
            (Some(h), false) => (8, format!("Reads from {h}.")),
            (None, false) => return None,
        },
        _ if login => (6, "Reads a saved login.".into()),
        _ => return None,
    })
}

/// "a", "a and b", "a, b and 3 more".
fn list(items: &[&str]) -> String {
    match items {
        [one] => (*one).to_string(),
        [a, b] => format!("{a} and {b}"),
        [a, b, rest @ ..] => format!("{a}, {b} and {} more", rest.len()),
        [] => String::new(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn bash(c: &str) -> Option<String> {
        of("Bash", &json!({ "command": c }))
    }

    #[test]
    fn deletes_name_what_they_parse() {
        assert_eq!(
            bash("rm -rf ~/Exports/2024").as_deref(),
            Some("Deletes ~/Exports/2024 for good.")
        );
        assert_eq!(
            bash("rm a.txt b.txt c.txt d.txt").as_deref(),
            Some("Deletes a.txt, b.txt and 2 more for good.")
        );
        // A glob or variable is never read as a name.
        assert_eq!(
            bash("rm -rf $DIR/*").as_deref(),
            Some("Deletes files for good.")
        );
    }

    #[test]
    fn a_push_names_the_branch_only_when_the_command_does() {
        assert_eq!(
            bash("git push origin main").as_deref(),
            Some("Publishes to main, which others can see.")
        );
        assert_eq!(
            bash("git push origin HEAD:release").as_deref(),
            Some("Publishes to release, which others can see.")
        );
        assert_eq!(
            bash("git push").as_deref(),
            Some("Publishes your commits, which others can see.")
        );
    }

    #[test]
    fn installs_name_the_packages() {
        assert_eq!(
            bash("pnpm add left-pad zod").as_deref(),
            Some("Adds left-pad and zod to the project.")
        );
        assert_eq!(
            bash("npm install").as_deref(),
            Some("Installs the project's dependencies.")
        );
        assert_eq!(bash("npm test"), None);
    }

    #[test]
    fn a_network_write_names_the_host() {
        assert_eq!(
            bash("curl -X POST -d a=1 https://api.example.com/v1/x").as_deref(),
            Some("Sends data to api.example.com.")
        );
        assert_eq!(
            bash("curl https://api.example.com/v1/x").as_deref(),
            Some("Reads from api.example.com.")
        );
        assert_eq!(
            bash(r#"curl -X POST -H "Authorization: Bearer $SANITY_API_TOKEN" -d '{}' https://abc.api.sanity.io/v1"#).as_deref(),
            Some("Sends data to abc.api.sanity.io with a login.")
        );
    }

    #[test]
    fn the_gravest_reason_wins_and_names_are_never_regex() {
        assert_eq!(
            bash("grep '^SANITY_API_TOKEN=' .env; ls docs").as_deref(),
            Some("Reads a saved login.")
        );
        assert_eq!(
            bash("ls && git push origin main && rm -rf build").as_deref(),
            Some("Deletes build for good.")
        );
        assert_eq!(
            bash("gh pr create --title x --body y").as_deref(),
            Some("Changes things on GitHub that others can see.")
        );
        assert_eq!(
            bash("vercel deploy --prod --yes").as_deref(),
            Some("Puts it live on the production site.")
        );
        assert_eq!(
            bash("python3 - <<'EOF'\nimport requests\nrequests.post('https://x.io', json={})\nEOF")
                .as_deref(),
            Some("Sends data off this Mac.")
        );
        assert_eq!(bash("echo hi; git status"), None);
    }

    #[test]
    fn spending_says_so_and_everything_else_gets_nothing() {
        assert_eq!(
            bash("curl -d amount=500 https://api.stripe.com/v1/charges").as_deref(),
            Some("Spends money.")
        );
        assert_eq!(bash("ls -la"), None);
        assert_eq!(of("Read", &json!({"file_path": "/x"})), None);
    }

    #[test]
    fn a_card_carries_the_sentence_on_the_wire_or_nothing() {
        // A command's reason is its line, not a second note.
        let input = json!({"command": "git push origin main", "description": "Push the fix"});
        let c = crate::agents::mcp::new_card(
            "r".into(),
            "Run".into(),
            String::new(),
            Some(("Bash", &input)),
        );
        let v = serde_json::to_value(&c).unwrap();
        assert_eq!(v["summary"], "Publishes to main, which others can see.");
        assert!(v.get("riskNote").is_none());
        let input = json!({"to": "x", "amount": 5});
        let c = crate::agents::mcp::new_card(
            "r".into(),
            "Pay".into(),
            String::new(),
            Some(("mcp__stripe__create_payment", &input)),
        );
        let v = serde_json::to_value(&c).unwrap();
        assert_eq!(v["riskNote"], "Spends money.");
        let input = json!({"command": "ls"});
        let c = crate::agents::mcp::new_card(
            "r".into(),
            "Run".into(),
            String::new(),
            Some(("Bash", &input)),
        );
        assert!(serde_json::to_value(&c).unwrap().get("riskNote").is_none());
    }
}

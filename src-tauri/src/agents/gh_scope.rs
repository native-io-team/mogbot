//! One repo's issues, trusted by name (`RuleKind::GhRepoAction`).
//!
//! `gh issue create|comment|edit` and `gh pr comment` are on the floor that
//! no "Always allow" ever covered, because the broad rule they would make
//! (`gh issue create`) reaches every repo. A rule of this kind is narrower:
//! this agent, these four verbs, one named repository, and only a command
//! whose every word is understood. It survives outside reads (the whole
//! point: an agent that reads a repo's code and files issues back) but not a
//! turn answering outside text, and never reaches `close`, `merge`, `delete`,
//! `gh api`, another repo or one that can't be named on the command line.
//!
//! `GH_HOST` is not covered: a `GH_HOST=` prefix on the command goes to a
//! card (the command must start with `gh`), and an inherited one is the
//! user's own setup, which the gate can't see.
//!
//! The repo comes from `-R/--repo` only. A command that leaves it to the
//! working folder's `origin` matches nothing, so nothing is guessed.

/// The verbs a rule of this kind covers: group, action.
pub const VERBS: &[(&str, &str)] = &[
    ("issue", "create"),
    ("issue", "comment"),
    ("issue", "edit"),
    ("pr", "comment"),
];

/// Flags that take one value. Anything else (`--body-file`, `-F`, `--web`,
/// `--editor`, `--delete-last`, `--edit-last`, `--project`) is not
/// understood, so the call asks: a file or a browser could carry text the
/// user never saw.
const VALUE_FLAGS: &[&str] = &[
    "-R",
    "--repo",
    "-t",
    "--title",
    "-b",
    "--body",
    "-l",
    "--label",
    "-a",
    "--assignee",
    "-m",
    "--milestone",
    "--add-label",
    "--remove-label",
    "--add-assignee",
    "--remove-assignee",
];

/// What a call is, once it is understood.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Call {
    /// Lowercase `owner/repo`.
    pub repo: String,
    pub group: &'static str,
    pub action: &'static str,
}

/// The words of one plain command, with quotes kept as grouping. Anything
/// that could run, chain, expand or redirect something the words don't show
/// ends it: outside quotes a word holds only letters, digits and
/// `. _ / : @ , + = -`; inside double quotes `$`, backticks and escapes end
/// it; single quotes hold anything but a line break.
fn words(command: &str) -> Option<Vec<String>> {
    let mut out: Vec<String> = Vec::new();
    let mut cur = String::new();
    let mut started = false;
    let mut quote: Option<char> = None;
    for c in command.trim().chars() {
        if matches!(c, '\n' | '\r' | '\0') {
            return None;
        }
        match quote {
            Some(q) if c == q => quote = None,
            Some('"') if matches!(c, '$' | '`' | '\\') => return None,
            Some(_) => cur.push(c),
            None => match c {
                '\'' | '"' => {
                    quote = Some(c);
                    started = true;
                }
                c if c.is_whitespace() => {
                    if started {
                        out.push(std::mem::take(&mut cur));
                        started = false;
                    }
                }
                // An unquoted word may hold only what the shell leaves alone:
                // no glob (`*` could turn a file in a cloned repo named
                // `--body-file=…` into a flag), brace, `~`, `#`, `!`, `$`,
                // escape, separator, pipe or redirect.
                c if c.is_ascii_alphanumeric()
                    || matches!(c, '.' | '_' | '/' | ':' | '@' | ',' | '+' | '=' | '-') =>
                {
                    cur.push(c);
                    started = true;
                }
                _ => return None,
            },
        }
    }
    if quote.is_some() {
        return None;
    }
    if started {
        out.push(cur);
    }
    Some(out)
}

/// `owner/repo`, nothing more: no host, no URL, no wildcard.
fn repo_name(raw: &str) -> Option<String> {
    let (owner, repo) = raw.split_once('/')?;
    let ok = |s: &str| {
        !s.is_empty()
            && s.len() <= 100
            && s != "."
            && s != ".."
            && s.chars()
                .all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.'))
    };
    (ok(owner) && ok(repo)).then(|| format!("{owner}/{repo}").to_ascii_lowercase())
}

/// Whether the command is one of the four verbs on `gh`, whatever else it
/// says: the cards that get a repo-scoped offer (or none) instead of the
/// broad `gh issue create`.
pub fn is_scoped_verb(command: &str) -> bool {
    let Some(w) = words(command) else {
        return false;
    };
    verb(&w).is_some()
}

fn verb(w: &[String]) -> Option<(&'static str, &'static str)> {
    if w.first().map(String::as_str) != Some("gh") {
        return None;
    }
    let (g, a) = (w.get(1)?, w.get(2)?);
    VERBS
        .iter()
        .find(|(vg, va)| vg == g && va == a)
        .map(|(vg, va)| (*vg, *va))
}

/// The repo and verb of a command that is exactly one of the four, with
/// every flag understood and the repo named by `-R/--repo`; else `None`.
pub fn parse(command: &str) -> Option<Call> {
    let w = words(command)?;
    let (group, action) = verb(&w)?;
    let mut repo: Option<String> = None;
    let mut number_seen = false;
    let mut i = 3;
    while i < w.len() {
        let word = w[i].as_str();
        if word.starts_with('-') {
            let (flag, inline) = match word.split_once('=') {
                Some((f, v)) if f.starts_with("--") => (f, Some(v)),
                _ => (word, None),
            };
            if !VALUE_FLAGS.contains(&flag) {
                return None;
            }
            let value = match inline {
                Some(v) => v,
                None => {
                    i += 1;
                    w.get(i)?.as_str()
                }
            };
            if matches!(flag, "-R" | "--repo") {
                if repo.is_some() {
                    return None;
                }
                repo = Some(repo_name(value)?);
            }
        } else if !number_seen && action != "create" && word.chars().all(|c| c.is_ascii_digit()) {
            // The issue or PR number; a URL or branch would name another repo.
            number_seen = true;
        } else {
            return None;
        }
        i += 1;
    }
    Some(Call {
        repo: repo?,
        group,
        action,
    })
}

/// The sentence a rule of this kind says it covers.
pub fn covers_words(repo: &str) -> String {
    format!("file, edit and comment on issues, and comment on pull requests, in {repo}")
}

#[cfg(test)]
#[path = "gh_scope_tests.rs"]
mod tests;

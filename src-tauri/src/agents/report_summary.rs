//! The short line for "N agents reported": what one agent's message to the
//! Chief says, in about 40 characters ("Drafted 10 intros, 2 skipped"). The
//! agent's own, when `message_agent` was given one; else the message's first
//! sentence. Made on the Mac, once, when the line is written, so the desk and
//! the phone show the same words instead of each guessing.

/// About how long the line runs: it sits on one row beside the agent's name.
pub const LIMIT: usize = 40;

/// The summary of a `from_agent` line, or none when there is nothing to say.
pub fn of(given: Option<&str>, text: &str) -> Option<String> {
    let own = given.map(flat).filter(|s| !s.is_empty());
    let line = own.unwrap_or_else(|| first_sentence(text));
    (!line.is_empty()).then(|| trimmed(&line))
}

/// Give a `from_agent` line its summary from its text, unless it has one (the
/// agent's own, from `message_agent`).
pub fn fill(message: &mut super::store::AgentMessage) {
    if message.kind == super::store::MessageKind::FromAgent && message.summary.is_none() {
        message.summary = of(None, &message.text);
    }
}

/// One line, spaces collapsed, markdown markers gone.
fn flat(s: &str) -> String {
    let words: Vec<&str> = s
        .split_whitespace()
        .map(|w| w.trim_matches(|c| matches!(c, '*' | '_' | '`' | '#' | '>')))
        .filter(|w| !w.is_empty() && *w != "-")
        .collect();
    words.join(" ")
}

/// Up to the first full stop, "!" or "?" followed by a space, or the first
/// line, whichever comes first.
fn first_sentence(text: &str) -> String {
    let line = text
        .lines()
        .map(flat)
        .find(|l| !l.is_empty())
        .unwrap_or_default();
    let chars: Vec<char> = line.chars().collect();
    for (i, c) in chars.iter().enumerate() {
        if matches!(c, '.' | '!' | '?') && chars.get(i + 1).is_none_or(|n| n.is_whitespace()) {
            return chars[..i].iter().collect::<String>().trim().to_string();
        }
    }
    line
}

/// At most [`LIMIT`] characters, cut at a word and ended with "…" when cut.
fn trimmed(line: &str) -> String {
    if line.chars().count() <= LIMIT {
        return line.to_string();
    }
    let cut: String = line.chars().take(LIMIT - 1).collect();
    let at_word = cut.rfind(' ').filter(|&i| i >= LIMIT / 2);
    let kept = match at_word {
        Some(i) => &cut[..i],
        None => cut.as_str(),
    };
    format!("{}…", kept.trim_end_matches([',', ';', ':', ' ']))
}

#[cfg(test)]
#[path = "report_summary_tests.rs"]
mod tests;

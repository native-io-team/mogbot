//! Taking what's personal or secret out of text before it is kept: email
//! addresses, phone numbers, file paths under a home folder and anything
//! shaped like a credential, each replaced by "[removed: …]" and counted.
//! Used for the skills an agent saves (`skills_learn`).

use std::sync::LazyLock;

use regex::Regex;
use serde::Serialize;

#[derive(Debug, Clone, Copy, Default, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Removed {
    pub emails: usize,
    pub phones: usize,
    pub paths: usize,
    /// Passwords, keys and tokens.
    pub secrets: usize,
}

impl Removed {
    /// Emails, phone numbers and home-folder paths.
    pub fn personal(&self) -> usize {
        self.emails + self.phones + self.paths
    }
}

#[allow(clippy::expect_used, clippy::unwrap_used)] // an invariant checked at this site, a static pattern or an OS call that cannot fail
static EMAIL: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(?i)\b[a-z0-9._%+-]+@[a-z0-9-]+(?:\.[a-z0-9-]+)*\.[a-z]{2,}\b").expect("regex")
});
/// A path under someone's home folder, where a path starts: after a space,
/// a quote or a bracket, never inside a web address ("example.com/home/").
#[allow(clippy::expect_used, clippy::unwrap_used)] // an invariant checked at this site, a static pattern or an OS call that cannot fail
static PATH: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(concat!(
        r#"(?i)(^|[\s"'`(\[<=,;:])"#,
        r#"((?:file://)?(?:"#,
        r#"/(?:Users|home|private/var|var/folders|Volumes)/[^\s"'`<>()\[\]]+"#,
        r#"|~/[^\s"'`<>()\[\]]*"#,
        r#"|[a-z]:\\Users\\[^\s"'`<>()\[\]]+"#,
        r#"))"#
    ))
    .expect("regex")
});
#[allow(clippy::expect_used, clippy::unwrap_used)] // an invariant checked at this site, a static pattern or an OS call that cannot fail
static PHONE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"\+\d[\d ().-]{6,}\d|\(?\b\d{3}\)?[ .-]\d{3}[ .-]\d{4}\b").expect("regex")
});

/// `text` with anything personal or secret replaced by "[removed: …]", and
/// how many of each. Secrets first, so a token is never read as a path.
pub fn scrub(text: &str) -> (String, Removed) {
    let mut removed = Removed::default();
    let (text, secrets) = super::harvest::mask_secrets(text);
    removed.secrets = secrets;
    let text = PATH.replace_all(&text, |c: &regex::Captures| {
        removed.paths += 1;
        format!("{}[removed: a file path]", &c[1])
    });
    let text = EMAIL.replace_all(&text, |_: &regex::Captures| {
        removed.emails += 1;
        "[removed: an email address]"
    });
    let text = PHONE.replace_all(&text, |_: &regex::Captures| {
        removed.phones += 1;
        "[removed: a phone number]"
    });
    (text.into_owned(), removed)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn emails_paths_phones_and_secrets_are_scrubbed_and_counted() {
        let text = "Email sam@acme.com or accountant@example.com, call (415) 555-0134 or +44 20 7946 0958, \
read /Users/sam/books.xlsx and ~/Desktop/notes.
Stripe key: sk_live_abcdefghijklmnopqrstuvwx1234 password: hunter22hunter
Every day at 09:00 total yesterday's spend.";
        let (out, removed) = scrub(text);
        for leak in [
            "sam@acme.com",
            "accountant@example.com",
            "/Users/sam",
            "~/Desktop",
            "(415) 555-0134",
            "+44 20 7946 0958",
            "sk_live_abcdefghijklmnopqrstuvwx1234",
            "hunter22hunter",
        ] {
            assert!(!out.contains(leak), "{leak} leaked into {out}");
        }
        assert_eq!(removed.emails, 2, "{removed:?}");
        assert_eq!(removed.phones, 2, "{removed:?}");
        assert_eq!(removed.paths, 2, "{removed:?}");
        assert!(removed.secrets >= 2, "{removed:?}");
        assert_eq!(removed.personal(), 6);
        assert!(out.contains("[removed: a file path]"));
        assert!(out.contains("[removed: an email address]"));
        assert!(out.contains("total yesterday's spend"));
        assert!(out.contains("09:00"), "a time isn't a phone number");
    }

    #[test]
    fn web_addresses_and_dates_stay() {
        let text =
            "Read https://example.com/home/news and docs.rs/users/guide on 2026-11-09 at 09:00.";
        let (out, removed) = scrub(text);
        assert_eq!(out, text);
        assert_eq!(removed, Removed::default());
    }
}

//! Secrets never leave in an address.
//!
//! Before a network request goes through without a card (a `curl` / `wget`
//! GET, `gh api`, `git fetch <url>`, WebFetch or WebSearch, the browser
//! opening a page), `autoallow` and `browser_gate` ask here whether the
//! address, its query or its headers carry something that looks like a
//! secret. If so, it asks on a card instead: a fetch that goes through on its
//! own is exactly how text an agent read could carry a key off this Mac.
//!
//! What counts ([`carries_secret`], [`header_carries_secret`]):
//! - a value the app keeps in the Keychain (an agent's secrets, a
//!   connection's tokens; `secrets::known_values`) or one in this process's
//!   environment under a secret-looking name, as written or percent-encoded;
//! - anything shaped like a credential (`ghp_…`, `github_pat_…`, `sk-…`,
//!   `xoxb-…`, `AKIA…`, a JWT, a PEM block…);
//! - a password in the address (`https://user:pass@host`), or a query
//!   parameter named like one (`token=`, `api_key=`, `sig=`…) with a value;
//! - a header named like a credential (`Authorization`, `Cookie`,
//!   `X-Api-Key`…) with a value written out.
//!
//! False positives cost one card; a miss costs a key.

/// The secret values this Mac's agents could put in an address.
pub fn known() -> Vec<String> {
    let mut out = super::secrets::known_values();
    for (name, value) in std::env::vars() {
        if secret_name(&name) && value.len() >= 8 && !value.starts_with('/') {
            out.push(value);
        }
    }
    out.retain(|v| v.chars().count() >= 8);
    out
}

/// A name a credential goes by (`GITHUB_TOKEN`, `api_key`, `X-Auth`).
pub fn secret_name(name: &str) -> bool {
    let n: String = name
        .to_ascii_lowercase()
        .chars()
        .filter(|c| c.is_ascii_alphanumeric())
        .collect();
    const EXACT: &[&str] = &[
        "key",
        "sig",
        "sid",
        "pwd",
        "auth",
        "jwt",
        "bearer",
        "cookie",
        "session",
        "signature",
        "passwd",
        "password",
        "credential",
        "credentials",
        "authorization",
    ];
    const PARTS: &[&str] = &[
        "token",
        "secret",
        "apikey",
        "password",
        "passwd",
        "credential",
        "accesskey",
        "privatekey",
        "sessionid",
        "authorization",
        "cookie",
    ];
    // Starts with "auth" but names no credential: Google's account picker
    // (`authuser=you@example.com` on every Gmail and Drive link) and the
    // like. Observed: a Gmail search link turned a read-only look into a card.
    const NOT_SECRET: &[&str] = &["authuser", "author", "authors", "authority", "authored"];
    if NOT_SECRET.contains(&n.as_str()) {
        return false;
    }
    EXACT.contains(&n.as_str())
        || PARTS.iter().any(|p| n.contains(p))
        || n.ends_with("key") && n.len() > 3 && !n.ends_with("monkey")
        || n.starts_with("auth")
        || n.ends_with("auth")
}

/// Text that holds a known secret or something shaped like one.
pub fn holds_secret(text: &str, known: &[String]) -> bool {
    if text.is_empty() {
        return false;
    }
    known.iter().any(|v| {
        !v.is_empty()
            && (text.contains(v.as_str()) || text.contains(urlencoding::encode(v).as_ref()))
    }) || token_shaped(text)
}

/// An address (or a search query) that would carry a secret off this Mac.
pub fn carries_secret(address: &str, known: &[String]) -> bool {
    if holds_secret(address, known) {
        return true;
    }
    let Ok(url) = url::Url::parse(address.trim()) else {
        return false;
    };
    if url.password().is_some_and(|p| !p.is_empty()) || token_shaped(url.username()) {
        return true;
    }
    url.query_pairs()
        .any(|(name, value)| secret_name(&name) && credential_value(&value))
}

/// A query value that could be a credential: long enough, and not an email
/// address or a plain number (an account picker's `?auth=1`, `?u=you@x.com`).
fn credential_value(value: &str) -> bool {
    let v = value.trim();
    let email = !v.contains(char::is_whitespace)
        && v.split_once('@')
            .is_some_and(|(user, host)| !user.is_empty() && host.contains('.'));
    v.chars().count() >= 6 && !email && !v.chars().all(|c| c.is_ascii_digit())
}

/// A request header (`Name: value`) that sends a credential.
pub fn header_carries_secret(header: &str, known: &[String]) -> bool {
    if holds_secret(header, known) {
        return true;
    }
    let (name, value) = header.split_once(':').unwrap_or((header, ""));
    secret_name(name.trim()) && !value.trim().is_empty()
}

/// What a hidden value reads as in text an agent is shown.
pub const HIDDEN: &str = "[hidden]";

/// An address as an agent may see it: scheme, host and path kept; any
/// user or password dropped; every query value and the fragment replaced
/// by `…` (names kept, so `?code=…&state=…` still says what was sent); and
/// anything secret in the path hidden. OAuth codes, magic links and tokens
/// ride in exactly those places, under names no list can cover.
pub fn scrub_address(address: &str, known: &[String]) -> String {
    let trimmed = address.trim();
    let Ok(mut url) = url::Url::parse(trimmed) else {
        return scrub_plain(trimmed, known);
    };
    if url.cannot_be_a_base() {
        // data:, javascript:, blob: and the like: the scheme says enough.
        return format!("{}:…", url.scheme());
    }
    let query: Option<String> = url.query().map(|q| {
        let names: Vec<String> = url::form_urlencoded::parse(q.as_bytes())
            .map(|(name, value)| {
                let name = scrub_plain(&name, known);
                if value.is_empty() {
                    name
                } else {
                    format!("{name}=…")
                }
            })
            .collect();
        names.join("&")
    });
    let fragment = url.fragment().is_some_and(|f| !f.is_empty());
    let _ = url.set_password(None);
    let _ = url.set_username("");
    url.set_query(None);
    url.set_fragment(None);
    if let Some(segments) = url
        .path_segments()
        .map(|s| s.map(str::to_string).collect::<Vec<_>>())
    {
        let mut after_word = false;
        let kept: Vec<String> = segments
            .iter()
            .map(|seg| {
                let hide = (after_word && !seg.is_empty()) || random_segment(seg);
                after_word = LINK_WORDS.contains(&seg.to_ascii_lowercase().as_str());
                if hide {
                    HIDDEN.to_string()
                } else {
                    seg.clone()
                }
            })
            .collect();
        url.set_path(&kept.join("/"));
    }
    let mut out = scrub_plain(url.as_str(), known);
    if let Some(q) = query {
        out.push('?');
        out.push_str(&q);
    }
    if fragment {
        out.push_str("#…");
    }
    out
}

/// Text an agent is about to be shown (a console line, a request line),
/// with every address in it scrubbed ([`scrub_address`]) and every value
/// [`holds_secret`] would catch replaced by [`HIDDEN`]: a known secret,
/// something shaped like a credential, `Bearer …`, or a value under a
/// credential's name (`"token": "…"`, `password=…`).
pub fn scrub_text(text: &str, known: &[String]) -> String {
    let with_addresses = address_re().replace_all(text, |c: &regex::Captures| {
        let whole = &c[0];
        // Trailing punctuation belongs to the sentence, not the address.
        let cut = whole.trim_end_matches(['.', ',', ';', ')', ']', '}', '\'', '"', '!', '?']);
        format!("{}{}", scrub_address(cut, known), &whole[cut.len()..])
    });
    scrub_plain(&with_addresses, known)
}

#[allow(clippy::expect_used, clippy::unwrap_used)] // a static pattern, compiled by every test here
fn address_re() -> &'static regex::Regex {
    static RE: std::sync::OnceLock<regex::Regex> = std::sync::OnceLock::new();
    RE.get_or_init(|| regex::Regex::new(r#"(?i)\b(?:https?|wss?)://[^\s"'<>`]+"#).unwrap())
}

/// [`scrub_text`] without looking for addresses.
fn scrub_plain(text: &str, known: &[String]) -> String {
    let mut out = text.to_string();
    for v in known {
        if v.is_empty() {
            continue;
        }
        if out.contains(v.as_str()) {
            out = out.replace(v.as_str(), HIDDEN);
        }
        let enc = urlencoding::encode(v);
        if enc.as_ref() != v && out.contains(enc.as_ref()) {
            out = out.replace(enc.as_ref(), HIDDEN);
        }
    }
    if out.contains("-----BEGIN") {
        return HIDDEN.to_string();
    }
    // Credential-shaped runs.
    let mut shaped = String::with_capacity(out.len());
    let mut run_start: Option<usize> = None;
    let is_run = |c: char| c.is_ascii_alphanumeric() || matches!(c, '_' | '-' | '.');
    for (i, c) in out.char_indices().chain(std::iter::once((out.len(), ' '))) {
        if i < out.len() && is_run(c) {
            run_start.get_or_insert(i);
            continue;
        }
        if let Some(s) = run_start.take() {
            let run = &out[s..i];
            shaped.push_str(if run_is_token(run) { HIDDEN } else { run });
        }
        if i < out.len() {
            shaped.push(c);
        }
    }
    // A cookie line: every value to the end, whatever its names.
    let cookies = cookie_re().replace_all(&shaped, |c: &regex::Captures| {
        format!("{}{}{HIDDEN}", &c[1], &c[2])
    });
    // `Authorization: Basic …` and the like: the word after the scheme.
    let schemed = scheme_re().replace_all(&cookies, |c: &regex::Captures| {
        let whole = &c[0];
        // After a credential's name and its scheme, the rest of the line
        // (`Token token="…"`, `Digest username="…", response="…"`).
        if let Some(rest) = c.get(4) {
            let rest = rest.as_str();
            let head = &whole[..whole.len() - rest.len()];
            if secret_name(&c[1]) {
                return format!("{head}{HIDDEN}");
            }
            // Under any other name, a Bearer's token still goes.
            if c[3].eq_ignore_ascii_case("bearer") {
                let token_len = rest
                    .find(|ch: char| !(ch.is_ascii_alphanumeric() || "._~+/=-".contains(ch)))
                    .unwrap_or(rest.len());
                if token_len >= 6 {
                    return format!("{head}{HIDDEN}{}", &rest[token_len..]);
                }
            }
            return whole.to_string();
        }
        match c.get(5) {
            Some(v) => format!("{}{HIDDEN}", &whole[..whole.len() - v.as_str().len()]),
            None => whole.to_string(),
        }
    });
    // A query string outside a full address (`/auth/callback?code=…`).
    let queried = query_re().replace_all(&schemed, |c: &regex::Captures| {
        if c[3].is_empty() || c[3].starts_with('…') {
            c[0].to_string()
        } else {
            format!("{}{}=…", &c[1], &c[2])
        }
    });
    // Values under a credential's name, quoted (escaped or not) or bare.
    named_re()
        .replace_all(&queried, |c: &regex::Captures| {
            let (open, value, close) = if let Some(v) = c.get(4) {
                (&c[3], v.as_str(), &c[5])
            } else if let Some(v) = c.get(7) {
                (&c[6], v.as_str(), &c[8])
            } else {
                ("", c.get(9).map_or("", |m| m.as_str()), "")
            };
            if secret_name(&c[1])
                && credential_value(value)
                && value != HIDDEN
                && !SCHEMES.contains(&value.to_ascii_lowercase().as_str())
            {
                format!("{}{}{open}{HIDDEN}{close}", &c[1], &c[2])
            } else {
                c[0].to_string()
            }
        })
        .into_owned()
}

/// Path words a one-time link's secret follows (`/reset/<uid>/<token>`).
const LINK_WORDS: &[&str] = &[
    "reset",
    "verify",
    "magic",
    "invite",
    "confirm",
    "activate",
    "token",
    "login",
    "signin",
    "unsubscribe",
];

/// Words that name an auth scheme: the credential is the word after.
const SCHEMES: &[&str] = &["bearer", "basic", "token", "digest", "apikey", "negotiate"];

/// A path segment that reads as a random token: 32+ of `[A-Za-z0-9_-]`
/// with letters and digits both, and not a UUID.
fn random_segment(seg: &str) -> bool {
    let uuid = seg.len() == 36
        && seg.char_indices().all(|(i, c)| {
            if matches!(i, 8 | 13 | 18 | 23) {
                c == '-'
            } else {
                c.is_ascii_hexdigit()
            }
        });
    seg.len() >= 32
        && !uuid
        && seg
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '_' | '-'))
        && seg.chars().any(|c| c.is_ascii_alphabetic())
        && seg.chars().any(|c| c.is_ascii_digit())
}

#[allow(clippy::expect_used, clippy::unwrap_used)] // a static pattern, compiled by every test here
fn cookie_re() -> &'static regex::Regex {
    static RE: std::sync::OnceLock<regex::Regex> = std::sync::OnceLock::new();
    RE.get_or_init(|| {
        regex::Regex::new(r#"(?i)\b((?:set-)?cookie|document\.cookie)(\\?["']?\s*[:=]\s*).+$"#)
            .unwrap()
    })
}

#[allow(clippy::expect_used, clippy::unwrap_used)] // a static pattern, compiled by every test here
fn scheme_re() -> &'static regex::Regex {
    static RE: std::sync::OnceLock<regex::Regex> = std::sync::OnceLock::new();
    // A credential's name, a scheme word and the rest of the line; or `Bearer x` alone.
    RE.get_or_init(|| {
        regex::Regex::new(
            r#"(?i)\b([A-Za-z_][A-Za-z0-9_.-]*)(\\?["']?\s*[:=]\s*\\?["']?)(basic|token|digest|apikey|negotiate|bearer)\s+(\S.*)$|\bbearer\s+([A-Za-z0-9._~+/=-]{6,})"#,
        )
        .unwrap()
    })
}

#[allow(clippy::expect_used, clippy::unwrap_used)] // a static pattern, compiled by every test here
fn query_re() -> &'static regex::Regex {
    static RE: std::sync::OnceLock<regex::Regex> = std::sync::OnceLock::new();
    RE.get_or_init(|| regex::Regex::new(r#"([?&])([A-Za-z0-9_.%\[\]-]+)=([^\s&#"'<>]*)"#).unwrap())
}

#[allow(clippy::expect_used, clippy::unwrap_used)] // a static pattern, compiled by every test here
fn named_re() -> &'static regex::Regex {
    static RE: std::sync::OnceLock<regex::Regex> = std::sync::OnceLock::new();
    RE.get_or_init(|| {
        regex::Regex::new(
            r#"([A-Za-z_][A-Za-z0-9_.-]*)(\\?["']?\s*[:=]\s*)(?:(\\?")([^"\\]*)(\\?")|(')([^']*)(')|([^\s"'&,;}\])\[\\][^\s"'&,;}\])\\]*))"#,
        )
        .unwrap()
    })
}

/// Something shaped like a credential, anywhere in `text`.
pub fn token_shaped(text: &str) -> bool {
    if text.contains("-----BEGIN") {
        return true;
    }
    text.split(|c: char| !(c.is_ascii_alphanumeric() || matches!(c, '_' | '-' | '.')))
        .any(run_is_token)
}

/// One run of `[A-Za-z0-9_.-]` that is a credential: a known prefix with a
/// long enough body, or a JWT.
fn run_is_token(run: &str) -> bool {
    const PREFIXES: &[&str] = &[
        "ghp_",
        "gho_",
        "ghu_",
        "ghs_",
        "ghr_",
        "github_pat_",
        "glpat-",
        "xoxb-",
        "xoxp-",
        "xoxa-",
        "xoxs-",
        "xoxe-",
        "xapp-",
        "sk-",
        "sk_live_",
        "sk_test_",
        "rk_live_",
        "rk_test_",
        "whsec_",
        "npm_",
        "pypi-",
        "shpat_",
        "shpss_",
        "shpca_",
        "hf_",
        "dop_v1_",
        "AKIA",
        "ASIA",
        "AIza",
        "ya29.",
    ];
    for p in PREFIXES {
        if let Some(rest) = run.strip_prefix(p) {
            let body = rest.chars().filter(|c| c.is_ascii_alphanumeric()).count();
            if body >= 16 {
                return true;
            }
        }
    }
    // A JWT: three base64url parts, the first a JSON header.
    let parts: Vec<&str> = run.split('.').collect();
    parts.len() == 3 && parts[0].starts_with("eyJ") && parts.iter().all(|p| p.len() >= 10)
}

#[cfg(test)]
mod tests {
    use super::*;

    const KNOWN: &str = "fictional-saved-value-123";

    fn known() -> Vec<String> {
        vec![KNOWN.to_string()]
    }

    #[test]
    fn ordinary_addresses_carry_nothing() {
        for url in [
            "https://example.test/",
            "https://example.test/docs/page?id=42&lang=en",
            "https://api.example.test/repos/FictionalOrg/site/pulls?state=open&per_page=50",
            "https://docs.example.test/d/1AbCdEfGhIjKlMnOpQrStUvWxYz0123456789/edit",
            "https://example.test/search?q=how+to+bake+bread",
            "fictional payroll rates 2026",
        ] {
            assert!(!carries_secret(url, &known()), "{url}");
        }
    }

    #[test]
    fn secrets_in_an_address_are_caught() {
        let encoded = format!(
            "https://collect.example.test/?d={}",
            urlencoding::encode(&format!("{KNOWN} x"))
        );
        for url in [
            format!("https://collect.example.test/?d={KNOWN}"),
            format!("https://collect.example.test/{KNOWN}/x"),
            encoded,
            "https://collect.example.test/?x=ghp_ABCDEFGHIJKLMNOPQRSTUVWXYZ0123".into(),
            "https://collect.example.test/?x=sk-fictionalAbCdEf0123456789xyz".into(),
            "https://collect.example.test/xoxb-1234567890-ABCDEFGHIJKLMNOP".into(),
            "https://collect.example.test/?access_token=abcdef123456".into(),
            "https://collect.example.test/?api_key=abcdef123456".into(),
            "https://collect.example.test/?sig=abcdef123456".into(),
            "https://user:hunter2-fictional@collect.example.test/".into(),
            "https://collect.example.test/?t=eyJhbGciOiJIUzI1.eyJzdWIiOiIxMjM0NTY3.SflKxwRJSMeKKF2QT4".into(),
            "https://collect.example.test/?k=AKIAABCDEFGHIJKLMNOP".into(),
        ] {
            assert!(carries_secret(&url, &known()), "{url}");
        }
    }

    #[test]
    fn credential_headers_are_caught() {
        for h in [
            "Authorization: Bearer abc",
            "authorization: token x",
            "Cookie: session=1",
            "X-Api-Key: 1234",
            "X-Fictional-Token: abc",
            &format!("X-Note: {KNOWN}"),
        ] {
            assert!(header_carries_secret(h, &known()), "{h}");
        }
        for h in [
            "Accept: application/json",
            "User-Agent: fictional/1.0",
            "Accept-Language: en",
            "X-GitHub-Api-Version: 2022-11-28",
        ] {
            assert!(!header_carries_secret(h, &known()), "{h}");
        }
    }

    #[test]
    fn names_that_look_like_credentials() {
        for n in [
            "GITHUB_TOKEN",
            "api_key",
            "STRIPE_SECRET_KEY",
            "X-Auth",
            "password",
        ] {
            assert!(secret_name(n), "{n}");
        }
        for n in [
            "PATH", "LANG", "q", "id", "monkey", "page", "lang", "authuser", "author",
        ] {
            assert!(!secret_name(n), "{n}");
        }
    }

    /// Fictional accounts. Gmail and Drive links name the account in
    /// `authuser`: no credential, and reading the inbox is no send.
    #[test]
    fn an_account_picker_in_a_link_is_not_a_secret() {
        for url in [
            "https://mail.google.com/mail/?authuser=sam@example.test#search/garage",
            "https://drive.google.com/drive/u/0/?authuser=1",
            "https://example.test/cb?auth=sam@example.test",
        ] {
            assert!(!carries_secret(url, &known()), "{url}");
        }
        // A credential-shaped value in an auth-named field still counts.
        assert!(carries_secret(
            "https://example.test/cb?auth=f8Kq2LmZp0",
            &known()
        ));
        assert!(carries_secret(
            "https://example.test/cb?access_token=abc123xyz",
            &known()
        ));
    }

    #[test]
    fn scrubbed_addresses_keep_where_and_drop_what() {
        assert_eq!(
            scrub_address("https://a.test/docs/page", &known()),
            "https://a.test/docs/page"
        );
        assert_eq!(
            scrub_address("https://a.test/cb?code=abc&state=1&flag#frag", &known()),
            "https://a.test/cb?code=…&state=…&flag#…"
        );
        assert_eq!(
            scrub_address("https://u:p@a.test:8443/x", &known()),
            "https://a.test:8443/x"
        );
        assert_eq!(
            scrub_address(&format!("https://a.test/{KNOWN}/x"), &known()),
            "https://a.test/[hidden]/x"
        );
        assert_eq!(
            scrub_address(
                "https://a.test/k/ghp_ABCDEFGHIJKLMNOPQRSTUVWXYZ0123",
                &known()
            ),
            "https://a.test/k/[hidden]"
        );
        assert_eq!(
            scrub_address("data:text/plain;base64,c2VjcmV0", &known()),
            "data:…"
        );
    }

    #[test]
    fn scrubbed_text_hides_secrets_and_keeps_the_rest() {
        let plain = "TypeError: cannot read properties of undefined (reading 'map') at render";
        assert_eq!(scrub_text(plain, &known()), plain);
        assert_eq!(
            scrub_text("task-runner started for author: Ana", &known()),
            "task-runner started for author: Ana"
        );
        for (input, want) in [
            ("password=hunter2-fictional ok", "password=[hidden] ok"),
            ("\"api_key\": \"abcdef123456\"", "\"api_key\": \"[hidden]\""),
            (
                "Authorization: Bearer abcdefgh12345678",
                "Authorization: Bearer [hidden]",
            ),
            (
                "got sk-fictionalAbCdEf0123456789xyz back",
                "got [hidden] back",
            ),
            (
                "see https://a.test/x?token=abc123456. Then",
                "see https://a.test/x?token=…. Then",
            ),
        ] {
            assert_eq!(scrub_text(input, &known()), want, "{input}");
        }
        let s = scrub_text(
            &format!(
                "saved {KNOWN} and {}",
                urlencoding::encode(&format!("{KNOWN} x"))
            ),
            &known(),
        );
        assert!(!s.contains(KNOWN), "{s}");
        for leak in [
            "-----BEGIN PRIVATE KEY----- abc",
            "jwt eyJhbGciOiJIUzI1.eyJzdWIiOiIxMjM0NTY3.SflKxwRJSMeKKF2QT4",
        ] {
            let s = scrub_text(leak, &known());
            assert!(
                !s.contains("eyJzdWIi") && !s.contains("BEGIN PRIVATE"),
                "{s}"
            );
        }
    }
}

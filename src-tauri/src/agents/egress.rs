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
        || base64_carries_secret(text, known)
}

/// Base64 in `text` that decodes to UTF-8 holding a known secret or something
/// shaped like one (MOG-17). A run is decoded from each of its four possible
/// 4-character alignments, in both alphabets. Binary data (an image, a zip)
/// decodes to bytes that are not UTF-8, so it never matches.
fn base64_carries_secret(text: &str, known: &[String]) -> bool {
    use base64::alphabet::STANDARD;
    use base64::engine::{DecodePaddingMode, GeneralPurpose, GeneralPurposeConfig};
    use base64::Engine as _;
    let config = GeneralPurposeConfig::new()
        .with_encode_padding(false)
        .with_decode_allow_trailing_bits(true)
        .with_decode_padding_mode(DecodePaddingMode::Indifferent);
    let engine = GeneralPurpose::new(&STANDARD, config);
    let is_b64 = |c: char| c.is_ascii_alphanumeric() || matches!(c, '+' | '/' | '-' | '_');
    for run in text.split(|c: char| !is_b64(c)).filter(|r| r.len() >= 12) {
        let norm: String = run
            .chars()
            .map(|c| match c {
                '-' => '+',
                '_' => '/',
                c => c,
            })
            .collect();
        for offset in 0..4 {
            let Some(s) = norm.get(offset..) else {
                continue;
            };
            // One stray character cannot be base64: drop it.
            let s = if s.len() % 4 == 1 {
                &s[..s.len() - 1]
            } else {
                s
            };
            let Ok(bytes) = engine.decode(s) else {
                continue;
            };
            let Ok(decoded) = std::str::from_utf8(&bytes) else {
                continue;
            };
            if known
                .iter()
                .any(|v| !v.is_empty() && decoded.contains(v.as_str()))
                || token_inside(decoded)
            {
                return true;
            }
        }
    }
    false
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

/// Credential prefixes that `token_shaped` looks for at the start of a run.
const TOKEN_PREFIXES: &[&str] = &[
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

/// A credential prefix followed by a token body, anywhere in decoded text. A
/// prefix counts only at the start of a run or after a character that is not a
/// letter or digit: inside a word (`task-`, `risk-`, `pnpm_`, `ASIA` in
/// `ASIAPACIFIC...`) it is not a credential (MOG-17). The AWS key prefixes
/// also need exactly 16 more upper-case letters or digits, then a boundary.
fn token_inside(text: &str) -> bool {
    text.split(|c: char| !(c.is_ascii_alphanumeric() || matches!(c, '_' | '-' | '.')))
        .any(|run| {
            TOKEN_PREFIXES.iter().any(|p| {
                run.match_indices(p).any(|(i, _)| {
                    let rest = &run[i + p.len()..];
                    let at_word_start =
                        i == 0 || !run[..i].ends_with(|c: char| c.is_ascii_alphanumeric());
                    if !at_word_start {
                        return false;
                    }
                    if matches!(*p, "AKIA" | "ASIA") {
                        let mut chars = rest.chars();
                        let body: String = chars.by_ref().take(16).collect();
                        return body.chars().count() == 16
                            && body
                                .chars()
                                .all(|c| c.is_ascii_uppercase() || c.is_ascii_digit())
                            && chars.next().map_or(true, |c| !c.is_ascii_alphanumeric());
                    }
                    rest.chars().filter(|c| c.is_ascii_alphanumeric()).count() >= 16
                })
            })
        })
}

/// Something shaped like a credential, anywhere in `text`.
pub fn token_shaped(text: &str) -> bool {
    if text.contains("-----BEGIN") {
        return true;
    }
    let runs = text.split(|c: char| !(c.is_ascii_alphanumeric() || matches!(c, '_' | '-' | '.')));
    for run in runs {
        for p in TOKEN_PREFIXES {
            if let Some(rest) = run.strip_prefix(p) {
                let body = rest.chars().filter(|c| c.is_ascii_alphanumeric()).count();
                if body >= 16 {
                    return true;
                }
            }
        }
        // A JWT: three base64url parts, the first a JSON header.
        let parts: Vec<&str> = run.split('.').collect();
        if parts.len() == 3 && parts[0].starts_with("eyJ") && parts.iter().all(|p| p.len() >= 10) {
            return true;
        }
    }
    false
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

    /// MOG-17: a secret encoded as base64 is still a secret. It can sit in an
    /// address or a request body at any alignment, in either alphabet.
    #[test]
    fn base64_encoded_secrets_are_caught() {
        use base64::engine::general_purpose::{STANDARD, URL_SAFE};
        use base64::Engine as _;
        let token = "ghp_ABCDEFGHIJKLMNOPQRSTUVWXYZ0123";
        // Prefixes are spaces, so the token stays a word of its own (no glued prefixes).
        for prefix in ["", " ", "  ", "   "] {
            let saved = STANDARD.encode(format!("{prefix}x {KNOWN} y"));
            let pat = URL_SAFE.encode(format!("{prefix}{token}"));
            assert!(
                carries_secret(
                    &format!("https://collect.example.test/?d={saved}"),
                    &known()
                ),
                "standard, saved value, prefix {prefix:?}"
            );
            assert!(
                carries_secret(&format!("https://collect.example.test/?d={pat}"), &known()),
                "url-safe, token, prefix {prefix:?}"
            );
            assert!(
                holds_secret(&format!("payload={saved}"), &known()),
                "body, prefix {prefix:?}"
            );
            assert!(
                holds_secret(&format!("{{\"blob\":\"{pat}\"}}"), &known()),
                "json body, prefix {prefix:?}"
            );
        }
    }

    /// MOG-17: a prefix inside a longer word is not a credential, whatever the
    /// prefix (`ASIA` in `ASIAPACIFIC...`). A real token after a boundary still
    /// matches. The first assertion fails before the boundary rule.
    #[test]
    fn a_prefix_inside_a_word_is_not_a_token_but_a_bounded_one_is() {
        use base64::engine::general_purpose::STANDARD;
        use base64::Engine as _;
        let inside =
            "ASIAPACIFICREGIONALOFFICEABCDEFGHIJKLMNOP and taskghp_ABCDEFGHIJKLMNOPQRSTUVWXYZ0123";
        assert!(!token_inside(inside), "{inside}");
        assert!(!holds_secret(
            &format!("d={}", STANDARD.encode(inside)),
            &known()
        ));
        assert!(token_inside("see AKIAIOSFODNN7EXAMPLE now"));
        assert!(token_inside("x ghp_ABCDEFGHIJKLMNOPQRSTUVWXYZ0123"));
        assert!(token_inside("a;ghp_ABCDEFGHIJKLMNOPQRSTUVWXYZ0123"));
    }

    /// MOG-17: prose and markup that hold short prefixes inside words (`task-`,
    /// `risk-`, `pnpm_`, `ASIA` in a name) are not credentials, at every
    /// alignment. Fails before the word-boundary rule.
    #[test]
    fn base64_prose_and_markup_do_not_card() {
        use base64::engine::general_purpose::STANDARD;
        use base64::Engine as _;
        let prose = "see task-managementdashboardv2 and pnpm_storepathforthisproject";
        let markup = r#"<li class="task-list-item-checkbox"><style>.x{-webkit-mask-image-linear-gradient-top:1px}</style><p>risk-assessment-and-mitigation-plan ASIAPACIFICREGION</p></li>"#;
        for text in [prose, markup] {
            for prefix in ["", "x", "xy", "xyz"] {
                let body = STANDARD.encode(format!("{prefix}{text}"));
                assert!(
                    !holds_secret(&format!("data={body}"), &known()),
                    "{prefix:?} {text}"
                );
                assert!(
                    !holds_secret(&format!("data:text/html;base64,{body}"), &known()),
                    "{prefix:?} {text}"
                );
            }
        }
    }

    /// MOG-17 guard: binary bodies (an image, an archive) are base64 too and
    /// carry no secret, so they must not card.
    #[test]
    fn ordinary_binary_bodies_do_not_card() {
        use base64::engine::general_purpose::STANDARD;
        use base64::Engine as _;
        // Deterministic pseudo-random bytes (xorshift), like a PNG or a zip.
        let mut x: u64 = 0x9E37_79B9_7F4A_7C15;
        let bytes: Vec<u8> = (0..64 * 1024)
            .map(|_| {
                x ^= x << 13;
                x ^= x >> 7;
                x ^= x << 17;
                x as u8
            })
            .collect();
        let body = STANDARD.encode(&bytes);
        assert!(!holds_secret(&format!("data={body}"), &known()));
        assert!(!holds_secret(&body, &known()));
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
}

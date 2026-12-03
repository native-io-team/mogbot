//! Keeping an agent's engine conversation resumable, whatever happens to the
//! engine's own copy of it.
//!
//! Claude Code keeps a conversation at `<config>/projects/<cwd folder>/<id>.jsonl`
//! and `--resume <id>` looks for it under the folder of the directory it runs
//! in, in the config folder it runs with. Codex keeps
//! `<home>/sessions/YYYY/MM/DD/rollout-…-<thread>.jsonl`. Any of these can
//! leave a turn with no conversation to resume: the transcript deleted from
//! under us (observed on 2026-11-06: `~/.claude/projects` itself recreated
//! that morning, 62 "is gone" restarts that day, none of the 62 lost
//! transcripts anywhere on disk, no account switch and no change of folder),
//! another account's folder (`wallet`), or another working folder (a bound
//! agent's copy of its project, `task`).
//!
//! So after every turn the app keeps its own copy of the agent's current
//! transcript in the agent's home ([`back_up`]), and before a resume it puts
//! the most complete copy it has where the engine will look ([`ensure`]).
//! Transcripts only grow (a compaction appends its summary), so the longest
//! copy is the most complete one; the newest breaks a tie.

use std::path::{Path, PathBuf};

use super::engine::Engine;
use super::wallet::{self, copy_dir, copy_replacing, modified, valid_session};

/// The folder in an agent's home that holds its copy.
pub const DIR: &str = ".session";

/// Claude Code's name for a working directory's folder under `projects/`:
/// every character but an ASCII letter or digit becomes `-` (observed on
/// 2.1.319: `/Library/Application Support/X` files under
/// `-Library-Application-Support-X`). Longer names Claude Code shortens its
/// own way, which isn't guessed at: `None`.
pub fn claude_folder(cwd: &Path) -> Option<String> {
    let cwd = std::fs::canonicalize(cwd).unwrap_or_else(|_| cwd.to_path_buf());
    let name: String = cwd
        .to_string_lossy()
        .chars()
        .map(|c| if c.is_ascii_alphanumeric() { c } else { '-' })
        .collect();
    (!name.is_empty() && name.len() <= 200).then_some(name)
}

fn len(path: &Path) -> u64 {
    std::fs::metadata(path).map(|m| m.len()).unwrap_or(0)
}

/// The most complete of `found`: the longest, then the newest.
fn best(found: &[PathBuf]) -> Option<&PathBuf> {
    found.iter().max_by_key(|p| (len(p), modified(p)))
}

/// Every `<root>/projects/*/<session>.jsonl`.
fn claude_copies(roots: &[PathBuf], session: &str) -> Vec<PathBuf> {
    let name = format!("{session}.jsonl");
    let mut out = Vec::new();
    for root in roots {
        for dir in std::fs::read_dir(root.join("projects"))
            .into_iter()
            .flatten()
            .flatten()
        {
            let file = dir.path().join(&name);
            if file.is_file() {
                out.push(file);
            }
        }
    }
    out
}

/// Every Codex rollout for `thread` under `<root>/sessions`, with its path
/// relative to `sessions`.
fn codex_copies(roots: &[PathBuf], thread: &str) -> Vec<(PathBuf, PathBuf)> {
    let suffix = format!("-{thread}.jsonl");
    let mut out = Vec::new();
    for root in roots {
        let sessions = root.join("sessions");
        let mut dirs = vec![(sessions.clone(), 0)];
        while let Some((dir, depth)) = dirs.pop() {
            for entry in std::fs::read_dir(&dir).into_iter().flatten().flatten() {
                let path = entry.path();
                if path.is_dir() && depth < 4 {
                    dirs.push((path, depth + 1));
                } else if path
                    .file_name()
                    .and_then(|n| n.to_str())
                    .is_some_and(|n| n.starts_with("rollout-") && n.ends_with(&suffix))
                {
                    if let Ok(rel) = path.strip_prefix(&sessions) {
                        out.push((path.clone(), rel.to_path_buf()));
                    }
                }
            }
        }
    }
    out
}

/// Every file under `dir`, `depth` folders deep at most.
fn files_under(dir: &Path, depth: usize) -> Vec<PathBuf> {
    let mut out = Vec::new();
    for entry in std::fs::read_dir(dir).into_iter().flatten().flatten() {
        let path = entry.path();
        if path.is_dir() && depth > 0 {
            out.extend(files_under(&path, depth - 1));
        } else if path.is_file() {
            out.push(path);
        }
    }
    out
}

/// Before resuming `session` in `cwd` with the config folder `target`: put
/// the most complete copy among `roots` (every account folder of the
/// engine) and the agent's own copy in `home` where the engine looks for
/// it. True when one was copied there. Nothing found anywhere is not an
/// error: the engine then says it has no such session, and the runner
/// starts a new one with the recent conversation.
pub fn ensure_in(
    engine: Engine,
    roots: &[PathBuf],
    target: &Path,
    cwd: &Path,
    home: &Path,
    session: &str,
) -> std::io::Result<bool> {
    if !valid_session(session) {
        return Ok(false);
    }
    let own = home.join(DIR);
    match engine {
        // Its sessions are in its own database, which the app doesn't copy.
        Engine::OpenCode => Ok(false),
        Engine::Claude => {
            let Some(folder) = claude_folder(cwd) else {
                // A folder name not known: the account carry still applies.
                return wallet::carry_claude(roots, target, session);
            };
            let dest_dir = target.join("projects").join(folder);
            let dest = dest_dir.join(format!("{session}.jsonl"));
            let mut found = claude_copies(roots, session);
            let kept = own.join(format!("{session}.jsonl"));
            if kept.is_file() {
                found.push(kept);
            }
            let Some(source) = best(&found).cloned() else {
                return Ok(false);
            };
            if source == dest || (dest.is_file() && len(&dest) >= len(&source)) {
                return Ok(false);
            }
            super::store::ensure_private_dir(&dest_dir)?;
            copy_replacing(&source, &dest)?;
            // Sub-agent transcripts and saved tool output live beside it.
            if let Some(side) = source.parent().map(|p| p.join(session)) {
                let to = dest_dir.join(session);
                if side.is_dir() && side != to {
                    copy_dir(&side, &to)?;
                }
            }
            Ok(true)
        }
        Engine::Codex => {
            let mut found = codex_copies(roots, session);
            found.extend(codex_copies(&[own.join("codex")], session));
            let Some((source, rel)) = found
                .iter()
                .max_by_key(|(p, _)| (len(p), modified(p)))
                .cloned()
            else {
                return Ok(false);
            };
            let dest = target.join("sessions").join(&rel);
            if source == dest || (dest.is_file() && len(&dest) >= len(&source)) {
                return Ok(false);
            }
            // Codex finds a thread by its file anywhere under `sessions`: a
            // longer copy elsewhere in the target replaces nothing, so the
            // stale one there goes.
            for (path, _) in codex_copies(&[target.to_path_buf()], session) {
                if path != dest {
                    let _ = std::fs::remove_file(path);
                }
            }
            if let Some(dir) = dest.parent() {
                super::store::ensure_private_dir(dir)?;
            }
            copy_replacing(&source, &dest)?;
            Ok(true)
        }
    }
}

/// The longest secret masked; a secret split across an append's start is
/// caught by reading this far back.
const SECRET_OVERLAP: u64 = 4096;

/// Write every one of `secrets` (8 characters or more) in `buf` over with
/// `*`, byte for byte.
pub fn mask(buf: &mut [u8], secrets: &[String]) -> bool {
    // Keys the agent read from a file (`.env`) aren't in the Keychain:
    // anything shaped like one (`egress::token_shaped`) goes too.
    let mut changed = mask_shaped(buf);
    for secret in secrets
        .iter()
        .map(String::as_bytes)
        .filter(|s| s.len() >= 8)
    {
        let mut i = 0;
        while i + secret.len() <= buf.len() {
            if buf[i..i + secret.len()] == *secret {
                buf[i..i + secret.len()].fill(b'*');
                changed = true;
                i += secret.len();
            } else {
                i += 1;
            }
        }
    }
    changed
}

/// Write over, byte for byte, every run in `buf` shaped like a credential
/// (a known prefix and 16 or more letters and digits after it, a JWT) and
/// every PEM block. A run right after a JSON escape (`\nghp_…`) counts from
/// the escape's letter on.
fn mask_shaped(buf: &mut [u8]) -> bool {
    let mut changed = false;
    // PEM blocks: from `-----BEGIN` to the end of `-----END …-----`, or to
    // the end of the line when the block is cut off.
    let mut i = 0;
    while let Some(p) = find(&buf[i..], b"-----BEGIN") {
        let start = i + p;
        let end = find(&buf[start..], b"-----END")
            .map(|e| {
                let after = start + e + 8;
                find(&buf[after..], b"-----").map_or(buf.len(), |d| after + d + 5)
            })
            .or_else(|| {
                buf[start..]
                    .iter()
                    .position(|&b| b == b'\n')
                    .map(|n| start + n)
            })
            .unwrap_or(buf.len());
        // Never past the end of the JSON string it sits in.
        let end = (start + 1..end)
            .find(|&k| buf[k] == b'"' && buf[k - 1] != b'\\')
            .unwrap_or(end);
        buf[start..end].fill(b'*');
        changed = true;
        i = end;
    }
    let run_byte = |b: u8| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'-' | b'.');
    let mut i = 0;
    while i < buf.len() {
        if !run_byte(buf[i]) {
            i += 1;
            continue;
        }
        let start = i;
        while i < buf.len() && run_byte(buf[i]) {
            i += 1;
        }
        // `\n`, `\t`, `\r` in JSON: the letter belongs to the escape.
        let from = if start > 0 && buf[start - 1] == b'\\' && i - start > 1 {
            start + 1
        } else {
            start
        };
        let Ok(run) = std::str::from_utf8(&buf[from..i]) else {
            continue;
        };
        if super::egress::token_shaped(run) {
            buf[from..i].fill(b'*');
            changed = true;
        }
    }
    changed
}

fn find(hay: &[u8], needle: &[u8]) -> Option<usize> {
    hay.windows(needle.len()).position(|w| w == needle)
}

/// [`mask`] the file from `from` (less an overlap), in place.
fn mask_file(path: &Path, from: u64, secrets: &[String]) -> std::io::Result<()> {
    use std::io::{Read, Seek, SeekFrom, Write};
    let at = modified(path);
    let start = from.saturating_sub(SECRET_OVERLAP);
    let mut f = std::fs::OpenOptions::new()
        .read(true)
        .write(true)
        .open(path)?;
    f.seek(SeekFrom::Start(start))?;
    let mut buf = Vec::new();
    f.read_to_end(&mut buf)?;
    if mask(&mut buf, secrets) {
        f.seek(SeekFrom::Start(start))?;
        f.write_all(&buf)?;
        if let Some(at) = at {
            let _ = f.set_modified(at);
        }
    }
    Ok(())
}

/// After a turn: keep the agent's own copy of `session` from `roots` in
/// `home`, and only that one (an earlier conversation's copy goes).
pub fn back_up_in(
    engine: Engine,
    roots: &[PathBuf],
    home: &Path,
    session: &str,
) -> std::io::Result<bool> {
    back_up_masked(engine, roots, home, session, &[])
}

/// [`back_up_in`], with every one of `secrets` in the copy written over by
/// as many `*` ([`mask`]): the copy keeps the engine's length, so it is
/// still continued in place and still resumes, but a key the agent printed
/// isn't kept in the app's own folder. The engine's own transcript (Claude
/// Code's `~/.claude/projects`, Codex's sessions) is the engine's, not ours.
pub fn back_up_masked(
    engine: Engine,
    roots: &[PathBuf],
    home: &Path,
    session: &str,
    secrets: &[String],
) -> std::io::Result<bool> {
    if !valid_session(session) {
        return Ok(false);
    }
    let own = home.join(DIR);
    match engine {
        // Its sessions are in its own database, which the app doesn't copy.
        Engine::OpenCode => Ok(false),
        Engine::Claude => {
            let found = claude_copies(roots, session);
            let Some(source) = best(&found) else {
                return Ok(false);
            };
            let name = format!("{session}.jsonl");
            let dest = own.join(&name);
            super::store::ensure_private_dir(&own)?;
            for entry in std::fs::read_dir(&own).into_iter().flatten().flatten() {
                if entry.file_name().to_string_lossy() != name && entry.path().is_file() {
                    let _ = std::fs::remove_file(entry.path());
                }
            }
            if dest.is_file() && len(&dest) == len(source) && modified(&dest) >= modified(source) {
                return Ok(false);
            }
            // Never replaced by a shorter copy (one the engine recreated
            // after its own was deleted): the longer one is the conversation.
            if len(&dest) > len(source) {
                return Ok(false);
            }
            // The engine only appends to its transcript, so a copy that is
            // still a prefix of it needs just the bytes after the copy's end.
            // Copying the whole file on every turn wrote the whole conversation
            // again (a 68 MB transcript, about every turn, on Julian's Mac).
            if dest.is_file() && is_prefix(&dest, source, secrets) {
                let from = len(&dest);
                let wrote = append_rest(source, &dest)?;
                if wrote {
                    mask_file(&dest, from, secrets)?;
                }
                return Ok(wrote);
            }
            copy_replacing(source, &dest)?;
            mask_file(&dest, 0, secrets)?;
            Ok(true)
        }
        Engine::Codex => {
            let found = codex_copies(roots, session);
            let Some((source, rel)) = found
                .iter()
                .max_by_key(|(p, _)| (len(p), modified(p)))
                .cloned()
            else {
                return Ok(false);
            };
            let base = own.join("codex");
            let dest = base.join("sessions").join(&rel);
            for path in files_under(&base.join("sessions"), 5) {
                if path != dest {
                    let _ = std::fs::remove_file(path);
                }
            }
            if len(&dest) > len(&source)
                || (dest.is_file()
                    && len(&dest) == len(&source)
                    && modified(&dest) >= modified(&source))
            {
                return Ok(false);
            }
            if let Some(dir) = dest.parent() {
                super::store::ensure_private_dir(dir)?;
            }
            copy_replacing(&source, &dest)?;
            mask_file(&dest, 0, secrets)?;
            Ok(true)
        }
    }
}

/// The longest tail compared when checking that a copy is a prefix of its
/// source: enough to catch a copy from another conversation or a rewritten
/// file, cheap to read every turn.
const PREFIX_CHECK: u64 = 64 * 1024;

/// Whether `copy` is a prefix of `source`, judged by the last bytes of
/// `copy` (a torn append is still a prefix, so it is continued, not redone).
fn is_prefix(copy: &Path, source: &Path, secrets: &[String]) -> bool {
    use std::io::{Read, Seek, SeekFrom};
    let (d, s) = (len(copy), len(source));
    if d == 0 || d > s {
        return false;
    }
    let n = d.min(PREFIX_CHECK);
    let tail = |p: &Path| -> Option<Vec<u8>> {
        let mut f = std::fs::File::open(p).ok()?;
        f.seek(SeekFrom::Start(d - n)).ok()?;
        let mut buf = vec![0u8; n as usize];
        f.read_exact(&mut buf).ok()?;
        Some(buf)
    };
    // The copy's secrets are masked: compare the source as it would be.
    match (tail(copy), tail(source)) {
        (Some(a), Some(mut b)) => {
            mask(&mut b, secrets);
            a == b
        }
        _ => false,
    }
}

/// Append what `source` has beyond `copy` to `copy`, in place, and keep its
/// modified time as the source's (the next turn's "nothing new" check reads
/// it). Returns whether anything was written.
fn append_rest(source: &Path, copy: &Path) -> std::io::Result<bool> {
    use std::io::{Seek, SeekFrom, Write};
    let from = len(copy);
    if len(source) <= from {
        return Ok(false);
    }
    let mut input = std::fs::File::open(source)?;
    input.seek(SeekFrom::Start(from))?;
    let mut rest = Vec::new();
    std::io::Read::read_to_end(&mut input, &mut rest)?;
    let mut out = std::fs::OpenOptions::new().append(true).open(copy)?;
    out.write_all(&rest)?;
    if let Some(at) = modified(source) {
        let _ = out.set_modified(at);
    }
    Ok(true)
}

/// Whether the agent's own copy of `session` is in `home`.
pub fn kept_in(engine: Engine, home: &Path, session: &str) -> bool {
    if !valid_session(session) {
        return false;
    }
    let own = home.join(DIR);
    match engine {
        Engine::Claude => own.join(format!("{session}.jsonl")).is_file(),
        Engine::Codex => !codex_copies(&[own.join("codex")], session).is_empty(),
        Engine::OpenCode => false,
    }
}

/// Whether a turn can pick `session` up: the engine has it in one of its
/// account folders, or the app kept a copy it puts back first.
pub fn resumable(agent_id: &str, engine: Engine, session: &str) -> bool {
    wallet::session_on_disk(engine, session)
        || super::store::agent_home(agent_id).is_ok_and(|home| kept_in(engine, &home, session))
}

/// [`ensure_in`] for a turn on `account`.
pub fn ensure(account: &wallet::Account, cwd: &Path, home: &Path, session: &str) -> bool {
    let roots = wallet::engine_folders(account.engine);
    ensure_in(
        account.engine,
        &roots,
        &wallet::folder(account),
        cwd,
        home,
        session,
    )
    .unwrap_or_else(|e| {
        tracing::warn!("[Agents] couldn't put a conversation back where its engine looks: {e}");
        false
    })
}

/// [`back_up_in`] for a turn that ran on `account`.
pub fn back_up(account: &wallet::Account, home: &Path, session: &str) {
    let roots = vec![wallet::folder(account)];
    let secrets = super::egress::known();
    if let Err(e) = back_up_masked(account.engine, &roots, home, session, &secrets) {
        tracing::warn!("[Agents] couldn't keep a copy of a conversation: {e}");
    }
}

/// The last entry of Claude Code's conversation `session` as it stands
/// (the most complete copy on this Mac, `home`'s kept one included): what
/// `--resume-session-at` keeps up to. `None` when there is no copy or no
/// entry in it.
pub fn claude_leaf(home: &Path, session: &str) -> Option<String> {
    if !valid_session(session) {
        return None;
    }
    let mut found = claude_copies(&wallet::engine_folders(Engine::Claude), session);
    let kept = home.join(DIR).join(format!("{session}.jsonl"));
    if kept.is_file() {
        found.push(kept);
    }
    let path = best(&found)?;
    leaf_in(path)
}

/// Past this, a Claude Code conversation starts afresh with a recap of the
/// chat: every resumed turn has the engine load the whole file, and the
/// app's copy of it is rewritten after each turn (one on Julian's Mac had
/// reached 1.05 GB).
pub const LONG_TRANSCRIPT: u64 = 100 * 1024 * 1024;

/// Whether Claude Code's conversation `session` (its largest copy on this
/// Mac, `home`'s kept one included) is past [`LONG_TRANSCRIPT`].
pub fn claude_too_long(home: &Path, session: &str) -> bool {
    claude_too_long_in(&wallet::engine_folders(Engine::Claude), home, session)
}

/// [`claude_too_long`] over the account folders `roots`.
pub fn claude_too_long_in(roots: &[PathBuf], home: &Path, session: &str) -> bool {
    if !valid_session(session) {
        return false;
    }
    let mut found = claude_copies(roots, session);
    found.push(home.join(DIR).join(format!("{session}.jsonl")));
    found.iter().map(|p| len(p)).max().unwrap_or(0) > LONG_TRANSCRIPT
}

/// The app's kept copies in `home` that a Claude Code account folder still
/// holds in full (as long or longer): removing one loses nothing, and the
/// next turn keeps a fresh copy. With their sizes.
pub fn redundant_copies(roots: &[PathBuf], home: &Path) -> Vec<(PathBuf, u64)> {
    let own = home.join(DIR);
    let mut out = Vec::new();
    for entry in std::fs::read_dir(&own).into_iter().flatten().flatten() {
        let path = entry.path();
        let is_file = std::fs::symlink_metadata(&path).is_ok_and(|m| m.is_file());
        let Some(session) = path
            .file_name()
            .and_then(|n| n.to_str())
            .and_then(|n| n.strip_suffix(".jsonl"))
        else {
            continue;
        };
        if !is_file || !valid_session(session) {
            continue;
        }
        let size = len(&path);
        if claude_copies(roots, session).iter().any(|c| len(c) >= size) {
            out.push((path, size));
        }
    }
    out
}

/// [`leaf_of`] for a transcript on disk, read from its end only as far as
/// the last main-chain entry. Transcripts reach a gigabyte; reading the
/// whole file for its last id spiked that much memory on every turn.
pub fn leaf_in(path: &Path) -> Option<String> {
    let mut lines = super::store::BackLines::open(path).ok()?;
    while let Some(line) = lines.next_line().ok()? {
        if let Some(id) = leaf_of(&String::from_utf8_lossy(&line)) {
            return Some(id);
        }
    }
    None
}

/// The id of the last main-chain entry in a Claude Code transcript (lines
/// with a `uuid`, not a sub-agent's `isSidechain` ones). Verified on
/// 2.1.322: resuming at that id with `--fork-session` keeps every turn up to
/// it and nothing after.
pub fn leaf_of(transcript: &str) -> Option<String> {
    transcript.lines().rev().find_map(|line| {
        if !line.contains("\"uuid\"") {
            return None;
        }
        let v: serde_json::Value = serde_json::from_str(line).ok()?;
        if v.get("isSidechain").and_then(serde_json::Value::as_bool) == Some(true) {
            return None;
        }
        v.get("uuid")?.as_str().map(str::to_string)
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Keys the agent printed from a file it read (not in the Keychain) are
    /// masked by their shape, byte for byte (CTO, 3 Dec).
    #[test]
    fn token_shaped_text_is_masked_at_the_same_length() {
        let pem = "-----BEGIN OPENSSH PRIVATE KEY-----\\nb3BlbnNzaC1rZXktdjEAAAAA\\n-----END OPENSSH PRIVATE KEY-----";
        let line = format!(
            "{{\"text\":\"GH=ghp_ABCDEFGHIJKLMNOPQRSTUVWXYZ0123\\nsk_live_abcdefghijklmnop1234 AKIAABCDEFGHIJKLMNOP {pem} done\"}}"
        );
        let mut buf = line.clone().into_bytes();
        assert!(mask(&mut buf, &[]));
        let out = String::from_utf8(buf).unwrap();
        assert_eq!(out.len(), line.len());
        for gone in ["ghp_", "sk_live_", "AKIA", "BEGIN", "b3BlbnNz"] {
            assert!(!out.contains(gone), "{gone}: {out}");
        }
        assert!(
            out.starts_with("{\"text\":\"GH=") && out.ends_with(" done\"}"),
            "{out}"
        );
        assert!(
            serde_json::from_str::<serde_json::Value>(&out).is_ok(),
            "{out}"
        );
        // A block cut off before its END stops at its string's end.
        let cut = "{\"a\":\"-----BEGIN RSA PRIVATE KEY-----\\nMIIabc\",\"b\":\"keep\"}";
        let mut buf = cut.as_bytes().to_vec();
        assert!(mask(&mut buf, &[]));
        let out = String::from_utf8(buf).unwrap();
        let v: serde_json::Value = serde_json::from_str(&out).unwrap();
        assert_eq!(v["b"], "keep");
        assert!(!out.contains("MIIabc"));
        // Ordinary text is left alone.
        let mut plain = b"{\"text\":\"sk-learn and npm_modules, task-123\"}".to_vec();
        assert!(!mask(&mut plain, &[]));
    }

    #[test]
    fn the_leaf_is_the_last_main_chain_entry() {
        let t = [
            r#"{"type":"user","uuid":"u1","parentUuid":null}"#,
            r#"{"type":"assistant","uuid":"a1","parentUuid":"u1"}"#,
            r#"{"type":"attachment","uuid":"x1","parentUuid":"a1"}"#,
            r#"{"type":"assistant","uuid":"s1","isSidechain":true}"#,
            r#"{"type":"last-prompt"}"#,
            "not json",
        ]
        .join("\n");
        assert_eq!(leaf_of(&t).as_deref(), Some("x1"));
        // From the file's end, across read chunks: the same answer.
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("t.jsonl");
        let pad = format!(
            "{{\"type\":\"user\",\"uuid\":\"old\",\"x\":\"{}\"}}\n",
            "y".repeat(200_000)
        );
        std::fs::write(&path, format!("{pad}{t}\n")).unwrap();
        assert_eq!(leaf_in(&path).as_deref(), Some("x1"));
        // Only sidechains and noise after the first entry: it walks back to it.
        std::fs::write(
            &path,
            format!("{pad}{}\n\n", r#"{"uuid":"s","isSidechain":true}"#),
        )
        .unwrap();
        assert_eq!(leaf_in(&path).as_deref(), Some("old"));
        assert_eq!(leaf_in(&dir.path().join("none.jsonl")), None);
    }

    /// A Claude account folder holding `session` at `size` bytes (sparse).
    fn engine_copy(root: &Path, session: &str, size: u64) {
        let dir = root.join("projects").join("-x");
        std::fs::create_dir_all(&dir).unwrap();
        let f = std::fs::File::create(dir.join(format!("{session}.jsonl"))).unwrap();
        f.set_len(size).unwrap();
    }

    #[test]
    fn a_long_conversation_is_told_apart_and_a_redundant_copy_found() {
        let tmp = tempfile::tempdir().unwrap();
        let (root, home) = (tmp.path().join("acct"), tmp.path().join("home"));
        let roots = vec![root.clone()];
        let s = "11111111-2222-3333-4444-555555555555";
        engine_copy(&root, s, 1024);
        assert!(!claude_too_long_in(&roots, &home, s));
        engine_copy(&root, s, LONG_TRANSCRIPT + 1);
        assert!(claude_too_long_in(&roots, &home, s));
        assert!(!claude_too_long_in(&roots, &home, "../x"));
        // The kept copy is redundant while the engine's is as long; not when
        // the engine's is shorter (or gone).
        std::fs::create_dir_all(home.join(DIR)).unwrap();
        let kept = home.join(DIR).join(format!("{s}.jsonl"));
        std::fs::File::create(&kept).unwrap().set_len(4096).unwrap();
        assert_eq!(redundant_copies(&roots, &home), vec![(kept.clone(), 4096)]);
        engine_copy(&root, s, 100);
        assert!(redundant_copies(&roots, &home).is_empty());
        assert!(redundant_copies(&[tmp.path().join("none")], &home).is_empty());
        assert_eq!(leaf_of(r#"{"type":"mode"}"#), None);
    }

    const SID: &str = "85100e7a-050c-4811-a26e-55203a85d28b";

    fn write(path: &Path, text: &str) {
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(path, text).unwrap();
    }

    #[test]
    fn claude_folder_names_follow_claude_code() {
        assert_eq!(
            claude_folder(Path::new(
                "/nowhere/Library/Application Support/Dash.bot/agents/a1"
            ))
            .as_deref(),
            Some("-nowhere-Library-Application-Support-Dash-bot-agents-a1")
        );
        assert_eq!(
            claude_folder(Path::new(&format!("/{}", "a".repeat(300)))),
            None
        );
    }

    #[test]
    fn a_growing_transcript_is_appended_to_its_copy_not_copied_again() {
        use std::io::Write;
        let dir = tempfile::tempdir().unwrap();
        let (mac, home, cwd) = (
            dir.path().join("mac"),
            dir.path().join("home"),
            dir.path().join("cwd"),
        );
        std::fs::create_dir_all(&cwd).unwrap();
        let folder = claude_folder(&cwd).unwrap();
        let live = mac
            .join("projects")
            .join(&folder)
            .join(format!("{SID}.jsonl"));
        write(&live, "one\ntwo\n");
        let roots = [mac.clone()];
        assert!(back_up_in(Engine::Claude, &roots, &home, SID).unwrap());
        let copy = home.join(DIR).join(format!("{SID}.jsonl"));
        let inode = |p: &Path| std::os::unix::fs::MetadataExt::ino(&std::fs::metadata(p).unwrap());
        let before = inode(&copy);

        // The engine appends a turn: the copy follows in place.
        std::fs::OpenOptions::new()
            .append(true)
            .open(&live)
            .unwrap()
            .write_all(b"three\n")
            .unwrap();
        assert!(back_up_in(Engine::Claude, &roots, &home, SID).unwrap());
        assert_eq!(std::fs::read_to_string(&copy).unwrap(), "one\ntwo\nthree\n");
        assert_eq!(
            inode(&copy),
            before,
            "the whole transcript was copied again instead of its new bytes appended"
        );
        // Nothing new again.
        assert!(!back_up_in(Engine::Claude, &roots, &home, SID).unwrap());
    }

    /// A key the agent printed isn't kept in the app's copy (security
    /// assessment #9, 3 Dec): masked byte for byte, so the copy still
    /// follows the engine's in place and still resumes.
    #[test]
    fn a_secret_in_the_transcript_is_masked_in_the_apps_copy() {
        use std::io::Write;
        let key = "sk_test_fictional0123456789".to_string();
        let dir = tempfile::tempdir().unwrap();
        let (mac, home, cwd) = (
            dir.path().join("mac"),
            dir.path().join("home"),
            dir.path().join("cwd"),
        );
        std::fs::create_dir_all(&cwd).unwrap();
        let folder = claude_folder(&cwd).unwrap();
        let live = mac
            .join("projects")
            .join(&folder)
            .join(format!("{SID}.jsonl"));
        write(&live, &format!("{{\"t\":\"key {key}\"}}\n"));
        let roots = [mac.clone()];
        let secrets = vec![key.clone()];
        assert!(back_up_masked(Engine::Claude, &roots, &home, SID, &secrets).unwrap());
        let copy = home.join(DIR).join(format!("{SID}.jsonl"));
        let text = std::fs::read_to_string(&copy).unwrap();
        assert!(!text.contains(&key), "{text}");
        assert_eq!(text.len() as u64, len(&live));
        assert!(text.contains(&"*".repeat(key.len())));
        let inode = |p: &Path| std::os::unix::fs::MetadataExt::ino(&std::fs::metadata(p).unwrap());
        let before = inode(&copy);

        // The next turn prints it again: appended in place and masked.
        std::fs::OpenOptions::new()
            .append(true)
            .open(&live)
            .unwrap()
            .write_all(format!("{{\"t\":\"again {key}\"}}\n").as_bytes())
            .unwrap();
        assert!(back_up_masked(Engine::Claude, &roots, &home, SID, &secrets).unwrap());
        let text = std::fs::read_to_string(&copy).unwrap();
        assert!(!text.contains(&key), "{text}");
        assert_eq!(text.len() as u64, len(&live));
        assert_eq!(inode(&copy), before, "copied again instead of appended");
        assert!(!back_up_masked(Engine::Claude, &roots, &home, SID, &secrets).unwrap());
        // With nothing to mask the copy is the engine's, byte for byte.
        let mut plain = b"no secret here".to_vec();
        assert!(!mask(&mut plain, &secrets));
    }

    #[test]
    fn a_deleted_claude_transcript_comes_back_from_the_agents_own_copy() {
        let dir = tempfile::tempdir().unwrap();
        let (mac, home, cwd) = (
            dir.path().join("mac"),
            dir.path().join("home"),
            dir.path().join("cwd"),
        );
        std::fs::create_dir_all(&cwd).unwrap();
        let folder = claude_folder(&cwd).unwrap();
        let live = mac
            .join("projects")
            .join(&folder)
            .join(format!("{SID}.jsonl"));
        write(&live, "one\ntwo\n");
        let roots = [mac.clone()];
        assert!(back_up_in(Engine::Claude, &roots, &home, SID).unwrap());
        // Nothing new: nothing copied again.
        assert!(!back_up_in(Engine::Claude, &roots, &home, SID).unwrap());

        // The engine's whole projects folder goes (as observed).
        std::fs::remove_dir_all(mac.join("projects")).unwrap();
        assert!(ensure_in(Engine::Claude, &roots, &mac, &cwd, &home, SID).unwrap());
        assert_eq!(std::fs::read_to_string(&live).unwrap(), "one\ntwo\n");
        // Already there: nothing to do.
        assert!(!ensure_in(Engine::Claude, &roots, &mac, &cwd, &home, SID).unwrap());
    }

    #[test]
    fn a_new_working_folder_gets_the_conversation_too() {
        let dir = tempfile::tempdir().unwrap();
        let (mac, home) = (dir.path().join("mac"), dir.path().join("home"));
        let (first, copy) = (dir.path().join("project"), dir.path().join("copy-2"));
        std::fs::create_dir_all(&first).unwrap();
        std::fs::create_dir_all(&copy).unwrap();
        let old = mac
            .join("projects")
            .join(claude_folder(&first).unwrap())
            .join(format!("{SID}.jsonl"));
        write(&old, "a\nb\n");
        write(
            &old.parent().unwrap().join(SID).join("subagents/x.jsonl"),
            "x",
        );
        let roots = [mac.clone()];
        assert!(ensure_in(Engine::Claude, &roots, &mac, &copy, &home, SID).unwrap());
        let moved = mac.join("projects").join(claude_folder(&copy).unwrap());
        assert_eq!(
            std::fs::read_to_string(moved.join(format!("{SID}.jsonl"))).unwrap(),
            "a\nb\n"
        );
        assert!(moved.join(SID).join("subagents/x.jsonl").is_file());
    }

    #[test]
    fn another_account_folder_gets_the_longest_copy() {
        let dir = tempfile::tempdir().unwrap();
        let (mac, work, home, cwd) = (
            dir.path().join("mac"),
            dir.path().join("work"),
            dir.path().join("home"),
            dir.path().join("cwd"),
        );
        std::fs::create_dir_all(&cwd).unwrap();
        let folder = claude_folder(&cwd).unwrap();
        let at = |root: &Path| {
            root.join("projects")
                .join(&folder)
                .join(format!("{SID}.jsonl"))
        };
        write(&at(&mac), "a\nb\nc\n");
        // A shorter copy the engine recreated there doesn't win.
        write(&at(&work), "c\n");
        let roots = [mac.clone(), work.clone()];
        assert!(ensure_in(Engine::Claude, &roots, &work, &cwd, &home, SID).unwrap());
        assert_eq!(std::fs::read_to_string(at(&work)).unwrap(), "a\nb\nc\n");
        // The backup keeps the longer one, too.
        back_up_in(Engine::Claude, std::slice::from_ref(&mac), &home, SID).unwrap();
        write(&at(&mac), "c\n");
        back_up_in(Engine::Claude, std::slice::from_ref(&mac), &home, SID).unwrap();
        assert_eq!(
            std::fs::read_to_string(home.join(DIR).join(format!("{SID}.jsonl"))).unwrap(),
            "a\nb\nc\n"
        );
    }

    #[test]
    fn only_the_current_conversation_is_kept() {
        let dir = tempfile::tempdir().unwrap();
        let (mac, home) = (dir.path().join("mac"), dir.path().join("home"));
        let other = "00000000-1111-2222-3333-444444444444";
        write(
            &mac.join("projects/f").join(format!("{other}.jsonl")),
            "old",
        );
        write(&mac.join("projects/f").join(format!("{SID}.jsonl")), "new");
        let roots = [mac.clone()];
        back_up_in(Engine::Claude, &roots, &home, other).unwrap();
        back_up_in(Engine::Claude, &roots, &home, SID).unwrap();
        let kept: Vec<String> = std::fs::read_dir(home.join(DIR))
            .unwrap()
            .flatten()
            .map(|e| e.file_name().to_string_lossy().into_owned())
            .collect();
        assert_eq!(kept, vec![format!("{SID}.jsonl")]);
        // Nothing that isn't a session id is looked for.
        assert!(!back_up_in(Engine::Claude, &roots, &home, "../x").unwrap());
    }

    #[test]
    fn a_deleted_codex_rollout_comes_back() {
        let dir = tempfile::tempdir().unwrap();
        let (codex, home, cwd) = (
            dir.path().join("codex"),
            dir.path().join("home"),
            dir.path().join("cwd"),
        );
        let thread = "019a1b2c-3d4e-7f60-8a9b-0c1d2e3f4a5b";
        let rel = format!("2026/11/06/rollout-2026-11-06T10-00-00-{thread}.jsonl");
        write(&codex.join("sessions").join(&rel), "r1\nr2\n");
        let roots = [codex.clone()];
        assert!(back_up_in(Engine::Codex, &roots, &home, thread).unwrap());
        assert!(kept_in(Engine::Codex, &home, thread));
        std::fs::remove_dir_all(codex.join("sessions")).unwrap();
        assert!(ensure_in(Engine::Codex, &roots, &codex, &cwd, &home, thread).unwrap());
        assert_eq!(
            std::fs::read_to_string(codex.join("sessions").join(&rel)).unwrap(),
            "r1\nr2\n"
        );
    }
}

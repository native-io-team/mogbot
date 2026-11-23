//! Files the user attaches to a message.
//!
//! Each one is copied into the agent's home at `attachments/<message-id>/`, so
//! the agent reads its own copy (the original can move or disappear) and the
//! chat keeps showing it. Deleting the agent deletes them with its home.
//!
//! The prompt names the absolute paths and Claude Code's Read tool does the
//! rest: it reads images and PDFs natively, and text as text.

use base64::Engine;
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};

use crate::errors::CommandError;

/// Per file. Claude Code's Read tool works well below this; anything bigger is
/// almost always a mistake (a video, a disk image) rather than context.
pub const MAX_FILE_BYTES: u64 = 25 * 1024 * 1024;
/// Per message. Frames taken from a video don't count (twelve of them could
/// never be sent otherwise); the video itself does.
pub const MAX_FILES: usize = 10;

/// Videos the agent is handed with frames (#101). Anything else that plays
/// (.avi, .mkv…) is an ordinary file and keeps [`MAX_FILE_BYTES`].
pub const VIDEO_EXTS: [&str; 4] = ["mp4", "mov", "m4v", "webm"];
pub const MAX_VIDEO_BYTES: u64 = 200 * 1024 * 1024;
pub const MAX_VIDEO_MS: u64 = 10 * 60_000;
/// Frames the sending device took from the video, in time order.
pub const MAX_FRAMES: usize = 16;
pub const MAX_FRAME_BYTES: u64 = 2 * 1024 * 1024;
/// A video is refused below this much free space on the Mac.
pub const MIN_FREE_FOR_VIDEO: u64 = 2_000_000_000;
/// The device's length and the Mac's own reading may differ by this much
/// before the Mac's is the one kept (it always is when it has one).
const LENGTH_SLACK_MS: u64 = 2_000;

pub const VIDEO_TOO_BIG: &str = "Too big. Videos can be up to 200 MB and 10 minutes.";
pub const ONE_VIDEO: &str = "You can send one video at a time.";
pub const MAC_FULL: &str = "Not enough room on this Mac. Free up space, then try again.";
pub const CANT_READ_VIDEO: &str = "Can't read this video. Export it again as an mp4.";

/// What an attachment is to the message: the video, one of its frames, or
/// (no role) an ordinary file.
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum Role {
    Video,
    Frame,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Attachment {
    pub name: String,
    /// Relative to the agent's home, e.g. `attachments/<message-id>/photo.png`.
    pub path: String,
    pub mime: String,
    pub size: u64,
    /// `video` or `frame`; none for an ordinary file (and every log written
    /// before videos).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub role: Option<Role>,
    /// A video's length, the Mac's own reading where it has one.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub duration_ms: Option<u64>,
    /// A video's frames, as paths relative to the home, in time order.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub frames: Vec<String>,
}

/// What the composer sends: a file on disk (picked or dropped) or bytes it
/// already holds (a pasted image), never both.
#[derive(Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OutgoingAttachment {
    pub name: String,
    #[serde(default)]
    pub path: Option<String>,
    /// Base64, for pasted images.
    #[serde(default)]
    pub data: Option<String>,
    /// At most one `video`; `frame` items belong to it, in time order.
    #[serde(default)]
    pub role: Option<Role>,
    /// The video's length as the sending device read it.
    #[serde(default)]
    pub duration_ms: Option<u64>,
}

/// What the composer shows for a file before it is sent.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FileInfo {
    pub path: String,
    pub name: String,
    pub mime: String,
    pub size: u64,
    /// `video` for a video it takes with frames, else `file`.
    pub kind: &'static str,
}

fn ext_of(name: &str) -> String {
    name.rsplit_once('.')
        .map(|(_, e)| e.to_ascii_lowercase())
        .unwrap_or_default()
}

/// A video this app hands over with frames, by its name.
pub fn is_video_name(name: &str) -> bool {
    VIDEO_EXTS.contains(&ext_of(name).as_str())
}

/// A video by its name or a plain video type (an upload's Content-Type).
pub fn is_video(name: &str, mime: Option<&str>) -> bool {
    is_video_name(name)
        || mime.is_some_and(|m| {
            matches!(
                m.split(';')
                    .next()
                    .unwrap_or("")
                    .trim()
                    .to_ascii_lowercase()
                    .as_str(),
                "video/mp4" | "video/quicktime" | "video/x-m4v" | "video/webm"
            )
        })
}

/// The most one file may be: a video's cap, or every other file's.
pub fn limit_for(name: &str, mime: Option<&str>) -> u64 {
    if is_video(name, mime) {
        MAX_VIDEO_BYTES
    } else {
        MAX_FILE_BYTES
    }
}

/// Free space allows a video: under [`MIN_FREE_FOR_VIDEO`] it doesn't; an
/// unknown reading does (never guess "full").
pub fn room_for_video(free: Option<u64>) -> bool {
    match free {
        Some(f) => f >= MIN_FREE_FOR_VIDEO,
        None => {
            tracing::info!("[Attachments] free space unknown; taking the video");
            true
        }
    }
}

fn mb(bytes: u64) -> String {
    format!("{:.0} MB", (bytes as f64 / (1024.0 * 1024.0)).ceil())
}

fn too_big(name: &str, size: u64) -> CommandError {
    CommandError::expected(format!(
        "{name} is {}. Files can be up to {}.",
        mb(size),
        mb(MAX_FILE_BYTES)
    ))
}

fn too_many() -> CommandError {
    CommandError::expected(format!("You can attach up to {MAX_FILES} files at a time."))
}

/// A user-supplied file name as a single safe path segment.
pub fn sanitize_name(name: &str) -> String {
    let base = name.rsplit(['/', '\\']).next().unwrap_or_default();
    let cleaned: String = base
        .chars()
        .map(|c| if c.is_control() || c == ':' { '_' } else { c })
        .collect();
    let cleaned = cleaned.trim().trim_start_matches('.').trim();
    let cleaned = if cleaned.is_empty() { "file" } else { cleaned };
    // Keep the extension when shortening: it's how the agent knows the type.
    if cleaned.chars().count() <= 120 {
        return cleaned.to_string();
    }
    let (stem, ext) = match cleaned.rfind('.') {
        Some(i) if cleaned.len() - i <= 10 => (&cleaned[..i], &cleaned[i..]),
        _ => (cleaned, ""),
    };
    let stem: String = stem.chars().take(120 - ext.chars().count()).collect();
    format!("{stem}{ext}")
}

pub fn mime_for(name: &str) -> &'static str {
    match ext_of(name).as_str() {
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "gif" => "image/gif",
        "webp" => "image/webp",
        "heic" => "image/heic",
        "svg" => "image/svg+xml",
        "pdf" => "application/pdf",
        "txt" | "log" => "text/plain",
        "md" | "markdown" => "text/markdown",
        "csv" => "text/csv",
        "json" => "application/json",
        "html" | "htm" => "text/html",
        "zip" => "application/zip",
        "doc" | "docx" => "application/msword",
        "xls" | "xlsx" => "application/vnd.ms-excel",
        "mp4" => "video/mp4",
        "mov" => "video/quicktime",
        "m4v" => "video/x-m4v",
        "webm" => "video/webm",
        _ => "application/octet-stream",
    }
}

/// Sizes and types for the chips, refusing up front what `save` would refuse.
pub fn inspect(paths: &[String]) -> Result<Vec<FileInfo>, CommandError> {
    if paths.len() > MAX_FILES {
        return Err(too_many());
    }
    paths
        .iter()
        .map(|p| {
            let path = PathBuf::from(p);
            let name = path
                .file_name()
                .map(|n| n.to_string_lossy().to_string())
                .unwrap_or_else(|| p.clone());
            let meta = std::fs::metadata(&path)
                .map_err(|_| CommandError::expected(format!("Couldn't read {name}.")))?;
            if meta.is_dir() {
                return Err(CommandError::expected(format!(
                    "{name} is a folder. Attach the files inside it instead."
                )));
            }
            // A video of any size comes back (the desk draws its own "Too
            // big" tile from `size`); sending one over 200 MB is refused.
            let video = is_video_name(&name);
            if !video && meta.len() > MAX_FILE_BYTES {
                return Err(too_big(&name, meta.len()));
            }
            Ok(FileInfo {
                path: p.clone(),
                mime: mime_for(&name).to_string(),
                name,
                size: meta.len(),
                kind: if video { "video" } else { "file" },
            })
        })
        .collect()
}

/// A name not already taken in `dir` ("photo.png", "photo 2.png", …).
fn unique_name(dir: &Path, name: &str) -> String {
    if !dir.join(name).exists() {
        return name.to_string();
    }
    let (stem, ext) = match name.rfind('.') {
        Some(i) if i > 0 => (&name[..i], &name[i..]),
        _ => (name, ""),
    };
    (2..)
        .map(|n| format!("{stem} {n}{ext}"))
        .find(|candidate| !dir.join(candidate).exists())
        .unwrap_or_else(|| name.to_string())
}

/// Copy or write every attachment into `<home>/attachments/<message_id>/`.
/// All or nothing: if one fails, the folder is removed and nothing is sent.
pub fn save(
    home: &Path,
    message_id: &str,
    incoming: Vec<OutgoingAttachment>,
) -> Result<Vec<Attachment>, CommandError> {
    let free = if incoming.iter().any(|a| a.role == Some(Role::Video)) {
        super::disk::free_now()
    } else {
        None
    };
    save_with_free(home, message_id, incoming, free)
}

/// [`save`] with the free-space reading given (tests can't share the
/// process-wide pretend reading: they run at once).
pub(crate) fn save_with_free(
    home: &Path,
    message_id: &str,
    incoming: Vec<OutgoingAttachment>,
    free: Option<u64>,
) -> Result<Vec<Attachment>, CommandError> {
    if incoming.is_empty() {
        return Ok(Vec::new());
    }
    let videos = incoming
        .iter()
        .filter(|a| a.role == Some(Role::Video))
        .count();
    let frames = incoming
        .iter()
        .filter(|a| a.role == Some(Role::Frame))
        .count();
    if incoming.len() - frames > MAX_FILES {
        return Err(too_many());
    }
    if videos > 1 {
        return Err(CommandError::expected(ONE_VIDEO));
    }
    if frames > 0 && videos == 0 {
        return Err(super::err_invalid("attachments", "frames need their video"));
    }
    if frames > MAX_FRAMES {
        return Err(super::err_invalid(
            "attachments",
            format!("at most {MAX_FRAMES} frames"),
        ));
    }
    if let Some(v) = incoming.iter().find(|a| a.role == Some(Role::Video)) {
        if !is_video_name(&v.name) {
            return Err(super::err_invalid("attachments", "not a video it takes"));
        }
        if !room_for_video(free) {
            return Err(CommandError::expected(MAC_FULL));
        }
    }
    let rel_dir = format!("attachments/{message_id}");
    let dir = home.join(&rel_dir);
    std::fs::create_dir_all(&dir).map_err(super::err_io)?;
    let result = incoming
        .into_iter()
        .map(|item| save_one(&dir, &rel_dir, item))
        .collect::<Result<Vec<_>, _>>()
        .map(link_frames);
    if result.is_err() {
        let _ = std::fs::remove_dir_all(&dir);
    }
    result
}

/// The video lists its frames' paths, in the order they came.
fn link_frames(mut saved: Vec<Attachment>) -> Vec<Attachment> {
    let frames: Vec<String> = saved
        .iter()
        .filter(|a| a.role == Some(Role::Frame))
        .map(|a| a.path.clone())
        .collect();
    if let Some(video) = saved.iter_mut().find(|a| a.role == Some(Role::Video)) {
        video.frames = frames;
    }
    saved
}

fn save_one(
    dir: &Path,
    rel_dir: &str,
    item: OutgoingAttachment,
) -> Result<Attachment, CommandError> {
    let name = unique_name(dir, &sanitize_name(&item.name));
    let dest = dir.join(&name);
    let (role, client_ms) = (item.role, item.duration_ms);
    let limit = match role {
        Some(Role::Video) => MAX_VIDEO_BYTES,
        Some(Role::Frame) => {
            if !matches!(mime_for(&name), "image/jpeg" | "image/png") {
                return Err(super::err_invalid(
                    "attachments",
                    "a frame is a jpeg or png",
                ));
            }
            MAX_FRAME_BYTES
        }
        None => MAX_FILE_BYTES,
    };
    // A frame over its cap is the sending app's mistake, not the user's.
    let over = |size: u64| match role {
        Some(Role::Video) => CommandError::expected(VIDEO_TOO_BIG),
        Some(Role::Frame) => super::err_invalid("attachments", "a frame is at most 2 MB"),
        None => too_big(&item.name, size),
    };
    let size = match (item.path, item.data) {
        (Some(source), None) => {
            let meta = std::fs::metadata(&source)
                .map_err(|_| CommandError::expected(format!("Couldn't read {}.", item.name)))?;
            if !meta.is_file() {
                return Err(CommandError::expected(format!(
                    "{} isn't a file.",
                    item.name
                )));
            }
            if meta.len() > limit {
                return Err(over(meta.len()));
            }
            std::fs::copy(&source, &dest).map_err(super::err_io)?
        }
        (None, Some(data)) => {
            // Base64 is 4/3 of the bytes; refuse before decoding a huge string.
            if data.len() as u64 > limit / 3 * 4 + 4 {
                return Err(over(data.len() as u64 / 4 * 3));
            }
            let bytes = base64::engine::general_purpose::STANDARD
                .decode(data.as_bytes())
                .map_err(|_| super::err_invalid("attachments", "not valid base64"))?;
            if bytes.len() as u64 > limit {
                return Err(over(bytes.len() as u64));
            }
            std::fs::write(&dest, &bytes).map_err(super::err_io)?;
            bytes.len() as u64
        }
        _ => {
            return Err(super::err_invalid(
                "attachments",
                "each attachment needs a path or data",
            ))
        }
    };
    let duration_ms = match role {
        Some(Role::Video) => Some(video_length(&dest, client_ms)?),
        _ => None,
    };
    Ok(Attachment {
        mime: mime_for(&name).to_string(),
        path: format!("{rel_dir}/{name}"),
        name,
        size,
        role,
        duration_ms,
        frames: Vec::new(),
    })
}

/// A saved video's length: the Mac's own reading of an mp4/mov/m4v where it
/// finds one, else what the device said; neither is "can't read", and over
/// ten minutes is too long whatever the size.
fn video_length(path: &Path, client_ms: Option<u64>) -> Result<u64, CommandError> {
    let own = if ext_of(&path.to_string_lossy()) == "webm" {
        None
    } else {
        std::fs::File::open(path)
            .ok()
            .and_then(|mut f| mp4_duration_ms(&mut f))
    };
    if let (Some(own), Some(theirs)) = (own, client_ms) {
        if own.abs_diff(theirs) > LENGTH_SLACK_MS {
            tracing::info!(
                own,
                theirs,
                "[Attachments] video length differs; keeping the Mac's"
            );
        }
    }
    let ms = own
        .or(client_ms)
        .ok_or_else(|| CommandError::expected(CANT_READ_VIDEO))?;
    if ms > MAX_VIDEO_MS {
        return Err(CommandError::expected(VIDEO_TOO_BIG));
    }
    Ok(ms)
}

/// An mp4/mov's length from its `moov/mvhd` box, reading only box headers
/// and that box (`moov` may be at either end, past a `mdat` of any size).
/// `None` for anything it can't follow: never a panic, never a guess.
pub fn mp4_duration_ms<R: std::io::Read + std::io::Seek>(r: &mut R) -> Option<u64> {
    use std::io::SeekFrom;
    let end = r.seek(SeekFrom::End(0)).ok()?;
    let (moov, moov_end) = find_box(r, 0, end, *b"moov")?;
    let (mvhd, mvhd_end) = find_box(r, moov, moov_end, *b"mvhd")?;
    r.seek(SeekFrom::Start(mvhd)).ok()?;
    let mut head = [0u8; 32];
    let have = (mvhd_end - mvhd).min(32) as usize;
    r.read_exact(&mut head[..have]).ok()?;
    let u32_at = |i: usize| u32::from_be_bytes([head[i], head[i + 1], head[i + 2], head[i + 3]]);
    let u64_at = |i: usize| (u64::from(u32_at(i)) << 32) | u64::from(u32_at(i + 4));
    let (timescale, duration) = match head[0] {
        0 if have >= 20 => (u32_at(12), u64::from(u32_at(16))),
        1 if have >= 32 => (u32_at(20), u64_at(24)),
        _ => return None,
    };
    // All ones is "unknown" in both versions.
    if timescale == 0 || duration == u64::from(u32::MAX) || duration == u64::MAX {
        return None;
    }
    Some((u128::from(duration) * 1000 / u128::from(timescale)).min(u128::from(u64::MAX)) as u64)
}

/// The first box of type `want` between `at` and `end`: where its contents
/// start and where it ends. Bounded: at most 64 boxes looked at per level.
fn find_box<R: std::io::Read + std::io::Seek>(
    r: &mut R,
    mut at: u64,
    end: u64,
    want: [u8; 4],
) -> Option<(u64, u64)> {
    use std::io::SeekFrom;
    for _ in 0..64 {
        if at.checked_add(8)? > end {
            return None;
        }
        r.seek(SeekFrom::Start(at)).ok()?;
        let mut h = [0u8; 8];
        r.read_exact(&mut h).ok()?;
        let small = u64::from(u32::from_be_bytes([h[0], h[1], h[2], h[3]]));
        let (header, size) = match small {
            1 => {
                let mut l = [0u8; 8];
                r.read_exact(&mut l).ok()?;
                (16, u64::from_be_bytes(l))
            }
            0 => (8, end - at),
            n => (8, n),
        };
        if size < header || at.checked_add(size)? > end {
            return None;
        }
        if h[4..8] == want {
            return Some((at + header, at + size));
        }
        at += size;
    }
    None
}

/// An image the chat draws, and so one the user can place among their words
/// as `[Image N]`: the same list as the composer's `isImageMime`.
pub fn is_shown_image(mime: &str) -> bool {
    matches!(
        mime,
        "image/png" | "image/jpeg" | "image/gif" | "image/webp" | "image/svg+xml"
    )
}

/// `[Image N] ` for the message's Nth shown image, in the order attached;
/// empty for anything else. The composer writes the same label into the
/// words where the user put that image (`src/lib/inlineImages.ts`).
pub fn image_labels<'a>(attachments: impl IntoIterator<Item = &'a Attachment>) -> Vec<String> {
    let mut n = 0;
    attachments
        .into_iter()
        .map(|a| {
            // A video's frames are the Mac's, never a picture the user placed.
            if a.role.is_none() && is_shown_image(&a.mime) {
                n += 1;
                format!("[Image {n}] ")
            } else {
                String::new()
            }
        })
        .collect()
}

/// The lines appended to the prompt so the agent knows what it was handed.
pub fn prompt_block(home: &Path, attachments: &[Attachment]) -> String {
    let mut out: Vec<String> = attachments
        .iter()
        .filter(|a| a.role == Some(Role::Video))
        .map(|a| video_line(home, a))
        .collect();
    let files: Vec<&Attachment> = attachments.iter().filter(|a| a.role.is_none()).collect();
    if !files.is_empty() {
        out.push(files_block(home, &files));
    }
    out.join("\n")
}

/// `[Video 0:42, 38 MB: /abs/launch.mov; frames: /abs/frame-01.jpg, …]`.
pub fn video_line(home: &Path, a: &Attachment) -> String {
    let secs = (a.duration_ms.unwrap_or(0) + 500) / 1000;
    let frames = if a.frames.is_empty() {
        "none".to_string()
    } else {
        a.frames
            .iter()
            .map(|f| home.join(f).display().to_string())
            .collect::<Vec<_>>()
            .join(", ")
    };
    format!(
        "[Video {}:{:02}, {}: {}; frames: {frames}]",
        secs / 60,
        secs % 60,
        mb(a.size),
        home.join(&a.path).display()
    )
}

fn files_block(home: &Path, attachments: &[&Attachment]) -> String {
    if attachments.is_empty() {
        return String::new();
    }
    let labels = image_labels(attachments.iter().copied());
    let lines = attachments
        .iter()
        .zip(&labels)
        .map(|(a, label)| {
            let kind = if a.mime.starts_with("image/") {
                " (image)"
            } else if a.mime == "application/pdf" {
                " (PDF)"
            } else {
                ""
            };
            format!("- {label}{}{kind}", home.join(&a.path).display())
        })
        .collect::<Vec<_>>()
        .join("\n");
    let placed = if labels.iter().any(|l| !l.is_empty()) {
        "; an [Image N] in the message marks where that image belongs"
    } else {
        ""
    };
    format!("[Attached, read them with the Read tool{placed}:\n{lines}]")
}

/// An attachment's absolute path, only if it really is one: a relative path
/// under the home's `attachments/` folder that still exists. The path comes
/// back from the frontend, so nothing else in (or outside) the home opens.
pub fn resolve(home: &Path, rel: &str) -> Result<PathBuf, CommandError> {
    let invalid = || super::err_invalid("path", "not an attachment");
    let rel = Path::new(rel);
    let safe = rel.starts_with("attachments")
        && rel
            .components()
            .all(|c| matches!(c, std::path::Component::Normal(_)));
    if !safe {
        return Err(invalid());
    }
    // Nothing under `attachments/` may be a symlink: the files there are
    // ones the app wrote, and a link an agent planted would otherwise serve
    // any file on the Mac as an "attachment".
    let mut full = home.to_path_buf();
    for part in rel.components() {
        full.push(part);
        match std::fs::symlink_metadata(&full) {
            Ok(m) if m.file_type().is_symlink() => return Err(invalid()),
            Ok(_) => {}
            Err(_) => return Err(CommandError::expected("That file isn't there any more.")),
        }
    }
    if !full.is_file() {
        return Err(CommandError::expected("That file isn't there any more."));
    }
    Ok(full)
}

/// The chat shows attachments through the asset protocol. The static scope
/// can't cover the agents folder (it's in app support, and the projects root
/// is configurable), so grant it at runtime: each agent's `attachments/`
/// folder only, never its home. CLAUDE.md, messages.jsonl and agents.json sit
/// beside them, and any script in the main frame could otherwise read them.
/// Called on every overview, so an agent created since gets its grant.
pub fn grant_asset_scope(app: &tauri::AppHandle) {
    use std::collections::HashSet;
    use std::sync::{LazyLock, Mutex};
    static GRANTED: LazyLock<Mutex<HashSet<PathBuf>>> = LazyLock::new(Default::default);
    let Ok(root) = super::store::agents_root() else {
        return;
    };
    let mut granted = GRANTED.lock().unwrap_or_else(|e| e.into_inner());
    for dir in attachment_dirs(&root) {
        if granted.contains(&dir) {
            continue;
        }
        if super::store::ensure_private_dir(&dir).is_err() {
            continue;
        }
        crate::commands::external_projects::grant_asset_scope(app, &dir);
        granted.insert(dir);
    }
}

/// `<root>/<agent id>/attachments` for every agent folder under `root`.
fn attachment_dirs(root: &Path) -> Vec<PathBuf> {
    let Ok(entries) = std::fs::read_dir(root) else {
        return Vec::new();
    };
    entries
        .flatten()
        .filter(|e| e.file_type().is_ok_and(|t| t.is_dir()))
        .map(|e| e.path().join("attachments"))
        .collect()
}

/// Remove `attachments/<id>/` folders the chat log never mentions: the
/// copies of a result card staged when the app quit or crashed (staging is in
/// memory, so the card is gone and nothing else would delete its files).
///
/// `log` is the raw `messages.jsonl` text, deliberately not the parsed
/// messages: a line this build can't parse must never make its files look
/// unreferenced. A folder whose name appears anywhere in it is kept (message
/// ids and attachment paths both contain it). An empty log removes nothing.
/// Anything modified after `older_than` is left alone, so a send racing the
/// startup sweep (files copied, message not yet written) is safe. Returns
/// how many folders went.
pub fn sweep_unreferenced(home: &Path, log: &str, older_than: std::time::SystemTime) -> usize {
    if log.trim().is_empty() {
        return 0;
    }
    let Ok(entries) = std::fs::read_dir(home.join("attachments")) else {
        return 0;
    };
    let mut removed = 0;
    for entry in entries.flatten() {
        let name = entry.file_name().to_string_lossy().to_string();
        let Ok(meta) = entry.metadata() else { continue };
        if !meta.is_dir() || name.len() < 4 || log.contains(name.as_str()) {
            continue;
        }
        if meta.modified().map_or(true, |t| t > older_than) {
            continue;
        }
        // Files sent in a room are in its thread, not in this agent's log.
        if super::rooms::any_log_mentions(&name) {
            continue;
        }
        if std::fs::remove_dir_all(entry.path()).is_ok() {
            removed += 1;
        }
    }
    removed
}

/// A tiny mp4 that says it is `ms` long (other modules' tests).
#[cfg(test)]
pub(crate) fn sample_mp4(ms: u32) -> Vec<u8> {
    tests::mp4(&tests::mvhd_v0(1000, ms), true)
}

#[cfg(test)]
mod tests {
    #[test]
    fn only_attachment_folders_are_offered_to_the_asset_protocol() {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path();
        std::fs::create_dir_all(root.join("a1")).unwrap();
        std::fs::create_dir_all(root.join("b2/attachments")).unwrap();
        std::fs::write(root.join("agents.json"), "{}").unwrap();
        let mut dirs = attachment_dirs(root);
        dirs.sort();
        assert_eq!(
            dirs,
            vec![root.join("a1/attachments"), root.join("b2/attachments")]
        );
    }

    use super::*;

    #[cfg(unix)]
    #[test]
    fn an_attachment_is_never_reached_through_a_symlink() {
        let home = tempfile::tempdir().unwrap();
        let outside = tempfile::tempdir().unwrap();
        let secret = outside.path().join(".env");
        std::fs::write(&secret, "KEY=1").unwrap();
        let dir = home.path().join("attachments/m1");
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("real.txt"), "ok").unwrap();
        std::os::unix::fs::symlink(&secret, dir.join("link.txt")).unwrap();
        std::os::unix::fs::symlink(outside.path(), home.path().join("attachments/out")).unwrap();
        assert!(resolve(home.path(), "attachments/m1/real.txt").is_ok());
        assert!(resolve(home.path(), "attachments/m1/link.txt").is_err());
        assert!(resolve(home.path(), "attachments/out/.env").is_err());
    }

    #[test]
    fn the_sweep_removes_only_folders_the_log_never_mentions() {
        let home = tempfile::tempdir().unwrap();
        for dir in ["m-kept", "m-named", "m-lost"] {
            let at = home.path().join("attachments").join(dir);
            std::fs::create_dir_all(&at).unwrap();
            std::fs::write(at.join("a.pdf"), b"x").unwrap();
        }
        // One message by id, one naming a file under another id (a card
        // riding on a change card), one line this build can't parse.
        let log = concat!(
            r#"{"id":"m-kept","kind":"user","text":"hi"}"#,
            "\n",
            r#"{"id":"x","attachments":[{"path":"attachments/m-named/a.pdf"}]}"#,
            "\n",
        );
        // Everything just made counts as too new: nothing goes.
        assert_eq!(
            sweep_unreferenced(home.path(), log, std::time::SystemTime::UNIX_EPOCH),
            0
        );
        let later = std::time::SystemTime::now() + std::time::Duration::from_secs(5);
        // An empty or missing log removes nothing.
        assert_eq!(sweep_unreferenced(home.path(), "", later), 0);
        assert_eq!(sweep_unreferenced(home.path(), log, later), 1);
        assert!(home.path().join("attachments/m-kept/a.pdf").is_file());
        assert!(home.path().join("attachments/m-named/a.pdf").is_file());
        assert!(!home.path().join("attachments/m-lost").exists());
        // No attachments folder at all is fine.
        let empty = tempfile::tempdir().unwrap();
        assert_eq!(sweep_unreferenced(empty.path(), log, later), 0);
    }

    #[test]
    fn logs_written_before_attachments_still_load() {
        let old = r#"{"id":"m","agentId":"a","ts":1,"kind":"user","text":"hi"}"#;
        let message: super::super::store::AgentMessage = serde_json::from_str(old).unwrap();
        assert!(message.attachments.is_empty());
        // And a message without any isn't written with an empty list.
        assert!(!serde_json::to_string(&message)
            .unwrap()
            .contains("attachments"));
    }

    #[test]
    fn names_become_one_safe_segment() {
        assert_eq!(sanitize_name("../../etc/passwd"), "passwd");
        assert_eq!(sanitize_name("C:\\Users\\me\\spec.pdf"), "spec.pdf");
        assert_eq!(sanitize_name(".env"), "env");
        assert_eq!(sanitize_name("  "), "file");
        let long = format!("{}.png", "a".repeat(300));
        let short = sanitize_name(&long);
        assert!(short.ends_with(".png"));
        assert_eq!(short.chars().count(), 120);
    }

    #[test]
    fn saves_files_and_pasted_bytes_and_names_them_in_the_prompt() {
        let home = tempfile::tempdir().unwrap();
        let src = home.path().join("source.pdf");
        std::fs::write(&src, b"%PDF-1.4").unwrap();
        let saved = save(
            home.path(),
            "m1",
            vec![
                OutgoingAttachment {
                    name: "spec.pdf".into(),
                    path: Some(src.display().to_string()),
                    data: None,
                    role: None,
                    duration_ms: None,
                },
                OutgoingAttachment {
                    name: "image.png".into(),
                    path: None,
                    data: Some(base64::engine::general_purpose::STANDARD.encode(b"png")),
                    role: None,
                    duration_ms: None,
                },
                OutgoingAttachment {
                    name: "image.png".into(),
                    path: None,
                    data: Some(base64::engine::general_purpose::STANDARD.encode(b"png2")),
                    role: None,
                    duration_ms: None,
                },
            ],
        )
        .unwrap();
        assert_eq!(saved[0].path, "attachments/m1/spec.pdf");
        assert_eq!(saved[0].size, 8);
        assert_eq!(saved[1].mime, "image/png");
        // Two pastes with the same name both survive.
        assert_eq!(saved[2].name, "image 2.png");
        let prompt = prompt_block(home.path(), &saved);
        // Images are numbered among images only, as the composer's [Image N].
        assert!(prompt.contains(&format!(
            "- [Image 1] {} (image)",
            home.path().join("attachments/m1/image.png").display()
        )));
        assert!(prompt.contains(&format!(
            "- [Image 2] {} (image)",
            home.path().join("attachments/m1/image 2.png").display()
        )));
        assert!(prompt.contains(&format!(
            "- {} (PDF)",
            home.path().join("attachments/m1/spec.pdf").display()
        )));
        assert!(prompt.contains("an [Image N] in the message marks where that image belongs"));
        assert!(prompt.contains("spec.pdf (PDF)"));
    }

    #[test]
    fn only_attachments_resolve() {
        let home = tempfile::tempdir().unwrap();
        std::fs::create_dir_all(home.path().join("attachments/m")).unwrap();
        std::fs::write(home.path().join("attachments/m/a.png"), b"x").unwrap();
        std::fs::write(home.path().join("CLAUDE.md"), b"x").unwrap();
        assert!(resolve(home.path(), "attachments/m/a.png").is_ok());
        assert!(resolve(home.path(), "CLAUDE.md").is_err());
        assert!(resolve(home.path(), "attachments/../CLAUDE.md").is_err());
        assert!(resolve(home.path(), "/etc/hosts").is_err());
        assert!(resolve(home.path(), "attachments/m/gone.png").is_err());
    }

    #[test]
    fn refuses_folders_too_many_and_leaves_nothing_behind() {
        let home = tempfile::tempdir().unwrap();
        let folder = home.path().join("dir");
        std::fs::create_dir(&folder).unwrap();
        let err = save(
            home.path(),
            "m2",
            vec![OutgoingAttachment {
                name: "dir".into(),
                path: Some(folder.display().to_string()),
                data: None,
                role: None,
                duration_ms: None,
            }],
        )
        .unwrap_err();
        assert!(err.to_string().contains("isn't a file"));
        assert!(!home.path().join("attachments/m2").exists());
        let many: Vec<String> = (0..=MAX_FILES).map(|i| format!("/tmp/{i}")).collect();
        assert!(inspect(&many).is_err());
        assert!(inspect(&[folder.display().to_string()])
            .unwrap_err()
            .to_string()
            .contains("folder"));
    }

    // ── Videos (#101) ──────────────────────────────────────────────────

    pub(super) fn mp4_box(kind: &[u8; 4], payload: &[u8]) -> Vec<u8> {
        let mut b = ((payload.len() + 8) as u32).to_be_bytes().to_vec();
        b.extend_from_slice(kind);
        b.extend_from_slice(payload);
        b
    }

    pub(super) fn mvhd_v0(timescale: u32, duration: u32) -> Vec<u8> {
        let mut p = vec![0u8; 4 + 8];
        p.extend_from_slice(&timescale.to_be_bytes());
        p.extend_from_slice(&duration.to_be_bytes());
        p.extend_from_slice(&[0u8; 80]);
        mp4_box(b"mvhd", &p)
    }

    fn mvhd_v1(timescale: u32, duration: u64) -> Vec<u8> {
        let mut p = vec![1u8, 0, 0, 0];
        p.extend_from_slice(&[0u8; 16]);
        p.extend_from_slice(&timescale.to_be_bytes());
        p.extend_from_slice(&duration.to_be_bytes());
        p.extend_from_slice(&[0u8; 80]);
        mp4_box(b"mvhd", &p)
    }

    /// ftyp, then moov and a small mdat in either order.
    pub(super) fn mp4(mvhd: &[u8], moov_first: bool) -> Vec<u8> {
        let ftyp = mp4_box(b"ftyp", b"isom\0\0\0\0");
        let moov = mp4_box(b"moov", mvhd);
        let mdat = mp4_box(b"mdat", &[7u8; 100]);
        let mut f = ftyp;
        if moov_first {
            f.extend(moov);
            f.extend(mdat);
        } else {
            f.extend(mdat);
            f.extend(moov);
        }
        f
    }

    fn length_of(bytes: &[u8]) -> Option<u64> {
        mp4_duration_ms(&mut std::io::Cursor::new(bytes))
    }

    #[test]
    fn the_length_is_read_from_the_mvhd_box() {
        assert_eq!(length_of(&mp4(&mvhd_v0(600, 25_200), true)), Some(42_000));
        assert_eq!(length_of(&mp4(&mvhd_v1(1000, 42_000), true)), Some(42_000));
        // moov after the media, as a camera writes it.
        assert_eq!(length_of(&mp4(&mvhd_v0(600, 25_200), false)), Some(42_000));
        // Unknown, zero timescale, nothing there, cut short: None, no panic.
        assert_eq!(length_of(&mp4(&mvhd_v0(600, u32::MAX), true)), None);
        assert_eq!(length_of(&mp4(&mvhd_v0(0, 10), true)), None);
        assert_eq!(length_of(b""), None);
        assert_eq!(length_of(b"not a video at all"), None);
        let whole = mp4(&mvhd_v0(600, 25_200), false);
        for cut in [10, 40, whole.len() - 50, whole.len() - 1] {
            assert_eq!(length_of(&whole[..cut]), None, "cut at {cut}");
        }
        // A box saying it is bigger than the file.
        let mut lying = mp4_box(b"moov", &mvhd_v0(600, 25_200));
        lying[..4].copy_from_slice(&u32::MAX.to_be_bytes());
        assert_eq!(length_of(&lying), None);
    }

    #[test]
    fn a_media_box_over_4_gb_is_stepped_over() {
        // A 64-bit `mdat` of 4.5 GB, then moov: a sparse file, no real bytes.
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("long.mov");
        let big: u64 = 4_500_000_000;
        let mut head = 1u32.to_be_bytes().to_vec();
        head.extend_from_slice(b"mdat");
        head.extend_from_slice(&big.to_be_bytes());
        let moov = mp4_box(b"moov", &mvhd_v0(1000, 61_000));
        {
            use std::io::{Seek, SeekFrom, Write};
            let mut f = std::fs::File::create(&path).unwrap();
            f.write_all(&head).unwrap();
            f.seek(SeekFrom::Start(big)).unwrap();
            f.write_all(&moov).unwrap();
        }
        let mut f = std::fs::File::open(&path).unwrap();
        assert_eq!(mp4_duration_ms(&mut f), Some(61_000));
    }

    fn file_at(dir: &Path, name: &str, bytes: &[u8]) -> String {
        let p = dir.join(name);
        std::fs::write(&p, bytes).unwrap();
        p.display().to_string()
    }

    fn picked(path: &str, role: Option<Role>, duration_ms: Option<u64>) -> OutgoingAttachment {
        OutgoingAttachment {
            name: Path::new(path)
                .file_name()
                .unwrap()
                .to_string_lossy()
                .into(),
            path: Some(path.to_string()),
            role,
            duration_ms,
            ..Default::default()
        }
    }

    const ROOMY: Option<u64> = Some(50_000_000_000);

    #[test]
    fn a_video_up_to_the_cap_is_saved_with_its_frames_and_named_in_the_prompt() {
        let src = tempfile::tempdir().unwrap();
        let home = tempfile::tempdir().unwrap();
        // The cap itself, sparse: 200 MiB to the byte, mvhd at the front.
        let video = src.path().join("launch-demo.mov");
        std::fs::write(&video, mp4(&mvhd_v0(600, 25_200), true)).unwrap();
        std::fs::OpenOptions::new()
            .write(true)
            .open(&video)
            .unwrap()
            .set_len(MAX_VIDEO_BYTES)
            .unwrap();
        let f1 = file_at(src.path(), "frame-01.jpg", b"jpg1");
        let f2 = file_at(src.path(), "frame-12.jpg", b"jpg2");
        let notes = file_at(src.path(), "notes.txt", b"hi");
        let saved = save_with_free(
            home.path(),
            "m1",
            vec![
                picked(
                    &video.display().to_string(),
                    Some(Role::Video),
                    Some(42_000),
                ),
                picked(&f1, Some(Role::Frame), None),
                picked(&f2, Some(Role::Frame), None),
                picked(&notes, None, None),
            ],
            ROOMY,
        )
        .unwrap();
        let v = &saved[0];
        assert_eq!(v.role, Some(Role::Video));
        assert_eq!(v.mime, "video/quicktime");
        assert_eq!(v.size, MAX_VIDEO_BYTES);
        assert_eq!(v.duration_ms, Some(42_000));
        assert_eq!(
            v.frames,
            vec!["attachments/m1/frame-01.jpg", "attachments/m1/frame-12.jpg"]
        );
        assert_eq!(saved[1].role, Some(Role::Frame));
        let h = home.path().display();
        assert_eq!(
            prompt_block(home.path(), &saved),
            format!(
                "[Video 0:42, 200 MB: {h}/attachments/m1/launch-demo.mov; frames: {h}/attachments/m1/frame-01.jpg, {h}/attachments/m1/frame-12.jpg]\n\
                 [Attached, read them with the Read tool:\n- {h}/attachments/m1/notes.txt]"
            )
        );
        // With no frames (Linux without gstreamer) it says so.
        let bare = Attachment {
            frames: Vec::new(),
            ..v.clone()
        };
        assert!(video_line(home.path(), &bare).ends_with("; frames: none]"));
    }

    #[test]
    fn a_video_over_200_mb_is_refused_naming_both_limits() {
        let src = tempfile::tempdir().unwrap();
        let home = tempfile::tempdir().unwrap();
        let video = src.path().join("big.mp4");
        std::fs::File::create(&video)
            .unwrap()
            .set_len(MAX_VIDEO_BYTES + 1)
            .unwrap();
        let path = video.display().to_string();
        let err = save_with_free(
            home.path(),
            "m2",
            vec![picked(&path, Some(Role::Video), Some(1_000))],
            ROOMY,
        )
        .unwrap_err();
        assert_eq!(err.to_string(), VIDEO_TOO_BIG);
        assert!(!home.path().join("attachments/m2").exists());
        // Inspect lets it through as a video with its real size, so the desk
        // can draw its own refusal before sending.
        let info = inspect(&[path]).unwrap();
        assert_eq!((info[0].kind, info[0].size), ("video", MAX_VIDEO_BYTES + 1));
    }

    #[test]
    fn the_desk_copy_of_the_mac_full_sentence_matches() {
        let ts = include_str!("../../../src/lib/agents.ts");
        assert!(ts.contains(&format!("VIDEO_MAC_FULL = '{MAC_FULL}'")));
    }

    #[test]
    fn a_video_over_ten_minutes_is_refused_even_when_small() {
        let src = tempfile::tempdir().unwrap();
        let home = tempfile::tempdir().unwrap();
        let v = file_at(src.path(), "long.mp4", &mp4(&mvhd_v0(1000, 601_000), true));
        // Even when the device says it is short.
        let err = save_with_free(
            home.path(),
            "m3",
            vec![picked(&v, Some(Role::Video), Some(30_000))],
            ROOMY,
        )
        .unwrap_err();
        assert_eq!(err.to_string(), VIDEO_TOO_BIG);
        assert!(!home.path().join("attachments/m3").exists());
    }

    #[test]
    fn the_macs_own_reading_of_the_length_wins_over_the_clients() {
        let src = tempfile::tempdir().unwrap();
        let home = tempfile::tempdir().unwrap();
        let v = file_at(src.path(), "clip.m4v", &mp4(&mvhd_v1(1000, 42_000), false));
        let saved = save_with_free(
            home.path(),
            "m4",
            vec![picked(&v, Some(Role::Video), Some(90_000))],
            ROOMY,
        )
        .unwrap();
        assert_eq!(saved[0].duration_ms, Some(42_000));
    }

    #[test]
    fn a_webm_without_a_length_is_refused_as_unreadable() {
        let src = tempfile::tempdir().unwrap();
        let home = tempfile::tempdir().unwrap();
        let v = file_at(src.path(), "screen.webm", b"\x1a\x45\xdf\xa3webm");
        let err = save_with_free(
            home.path(),
            "m5",
            vec![picked(&v, Some(Role::Video), None)],
            ROOMY,
        )
        .unwrap_err();
        assert_eq!(err.to_string(), CANT_READ_VIDEO);
        assert!(!home.path().join("attachments/m5").exists());
        // With the device's length it is taken at its word.
        let saved = save_with_free(
            home.path(),
            "m5b",
            vec![picked(&v, Some(Role::Video), Some(12_000))],
            ROOMY,
        )
        .unwrap();
        assert_eq!(saved[0].duration_ms, Some(12_000));
        assert_eq!(saved[0].mime, "video/webm");
    }

    #[test]
    fn two_videos_in_one_message_are_refused() {
        let src = tempfile::tempdir().unwrap();
        let home = tempfile::tempdir().unwrap();
        let a = file_at(src.path(), "a.mp4", &mp4(&mvhd_v0(600, 600), true));
        let b = file_at(src.path(), "b.mp4", &mp4(&mvhd_v0(600, 600), true));
        let err = save_with_free(
            home.path(),
            "m6",
            vec![
                picked(&a, Some(Role::Video), None),
                picked(&b, Some(Role::Video), None),
            ],
            ROOMY,
        )
        .unwrap_err();
        assert_eq!(err.to_string(), ONE_VIDEO);
        assert!(!home.path().join("attachments/m6").exists());
    }

    #[test]
    fn frames_dont_count_toward_the_ten_file_limit() {
        let src = tempfile::tempdir().unwrap();
        let home = tempfile::tempdir().unwrap();
        let v = file_at(src.path(), "v.mp4", &mp4(&mvhd_v0(600, 600), true));
        let mut items = vec![picked(&v, Some(Role::Video), None)];
        for i in 0..9 {
            items.push(picked(
                &file_at(src.path(), &format!("f{i}.txt"), b"x"),
                None,
                None,
            ));
        }
        for i in 0..MAX_FRAMES {
            let f = file_at(src.path(), &format!("frame-{i:02}.jpg"), b"j");
            items.push(picked(&f, Some(Role::Frame), None));
        }
        let saved = save_with_free(home.path(), "m7", items, ROOMY).unwrap();
        assert_eq!(saved.len(), 1 + 9 + MAX_FRAMES);
        assert_eq!(saved[0].frames.len(), MAX_FRAMES);
    }

    #[test]
    fn more_than_sixteen_frames_or_a_non_image_frame_is_refused() {
        let src = tempfile::tempdir().unwrap();
        let home = tempfile::tempdir().unwrap();
        let v = file_at(src.path(), "v.mp4", &mp4(&mvhd_v0(600, 600), true));
        let frame = file_at(src.path(), "frame.jpg", b"j");
        let text = file_at(src.path(), "frame.txt", b"t");
        let big = src.path().join("huge.png");
        std::fs::File::create(&big)
            .unwrap()
            .set_len(MAX_FRAME_BYTES + 1)
            .unwrap();
        let big = big.display().to_string();
        let with = |frames: Vec<OutgoingAttachment>| {
            let mut items = vec![picked(&v, Some(Role::Video), None)];
            items.extend(frames);
            items
        };
        let seventeen = (0..=MAX_FRAMES)
            .map(|_| picked(&frame, Some(Role::Frame), None))
            .collect();
        for (why, items) in [
            ("17 frames", with(seventeen)),
            (
                "a text frame",
                with(vec![picked(&text, Some(Role::Frame), None)]),
            ),
            (
                "a frame over 2 MB",
                with(vec![picked(&big, Some(Role::Frame), None)]),
            ),
            (
                "frames with no video",
                vec![picked(&frame, Some(Role::Frame), None)],
            ),
        ] {
            let err = save_with_free(home.path(), "m8", items, ROOMY).unwrap_err();
            // The sending app's mistake, not words for the user.
            assert!(
                matches!(err, CommandError::Validation { .. }),
                "{why}: {err:?}"
            );
            assert!(!home.path().join("attachments/m8").exists(), "{why}");
        }
    }

    #[test]
    fn under_two_gb_free_a_video_is_refused_and_nothing_is_left_behind() {
        let src = tempfile::tempdir().unwrap();
        let home = tempfile::tempdir().unwrap();
        let v = file_at(src.path(), "v.mp4", &mp4(&mvhd_v0(600, 600), true));
        let err = save_with_free(
            home.path(),
            "m9",
            vec![picked(&v, Some(Role::Video), None)],
            Some(MIN_FREE_FOR_VIDEO - 1),
        )
        .unwrap_err();
        assert_eq!(err.to_string(), MAC_FULL);
        assert!(!home.path().join("attachments/m9").exists());
        // At the line, and with no reading at all, it goes through.
        for free in [Some(MIN_FREE_FOR_VIDEO), None] {
            let id = format!("m9-{}", free.is_some());
            let videos = vec![picked(&v, Some(Role::Video), None)];
            assert!(save_with_free(home.path(), &id, videos, free).is_ok());
        }
    }

    #[test]
    fn logs_written_before_videos_still_load() {
        let old = r#"{"name":"a.png","path":"attachments/m/a.png","mime":"image/png","size":3}"#;
        let a: Attachment = serde_json::from_str(old).unwrap();
        assert_eq!((a.role, a.duration_ms, a.frames.len()), (None, None, 0));
        // And an ordinary file is written exactly as before.
        assert_eq!(serde_json::to_string(&a).unwrap(), old);
        let sent: OutgoingAttachment =
            serde_json::from_str(r#"{"name":"a.png","path":"/tmp/a.png"}"#).unwrap();
        assert_eq!((sent.role, sent.duration_ms), (None, None));
        let video: OutgoingAttachment = serde_json::from_str(
            r#"{"name":"v.mp4","path":"/x","role":"video","durationMs":42000}"#,
        )
        .unwrap();
        assert_eq!(
            (video.role, video.duration_ms),
            (Some(Role::Video), Some(42_000))
        );
    }

    #[test]
    fn ordinary_files_keep_the_25_mb_limit() {
        let src = tempfile::tempdir().unwrap();
        let home = tempfile::tempdir().unwrap();
        for name in ["archive.zip", "clip.avi"] {
            let big = src.path().join(name);
            std::fs::File::create(&big)
                .unwrap()
                .set_len(26 * 1024 * 1024)
                .unwrap();
            let path = big.display().to_string();
            let err = save_with_free(home.path(), "m10", vec![picked(&path, None, None)], ROOMY)
                .unwrap_err();
            assert_eq!(
                err.to_string(),
                format!("{name} is 26 MB. Files can be up to 25 MB.")
            );
            let shown = inspect(&[path]).unwrap_err().to_string();
            assert!(shown.contains("Files can be up to 25 MB"), "{shown}");
        }
        // A video picked as a video is shown as one.
        let v = file_at(src.path(), "v.MP4", b"x");
        assert_eq!(inspect(&[v]).unwrap()[0].kind, "video");
    }

    #[test]
    fn a_videos_frames_never_take_an_image_number() {
        let a = |mime: &str, role: Option<Role>| Attachment {
            name: "x".into(),
            path: "attachments/m/x".into(),
            mime: mime.into(),
            size: 1,
            role,
            ..Default::default()
        };
        let labels = image_labels(&[
            a("video/mp4", Some(Role::Video)),
            a("image/jpeg", Some(Role::Frame)),
            a("image/jpeg", Some(Role::Frame)),
            a("image/png", None),
        ]);
        assert_eq!(labels, vec!["", "", "", "[Image 1] "]);
    }
}

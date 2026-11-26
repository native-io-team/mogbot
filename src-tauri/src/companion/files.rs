//! The HTTP side of files: uploads in, blobs and attachments out.
//!
//! Every route takes `Authorization: Bearer <token>`, checked against the
//! registry like the socket's hello. An unknown or revoked token gets a bare
//! 401; anything the caller may not see (another device's blob, a path
//! outside the agent's attachments) is a bare 404, so a probe learns nothing.

use bytes::Bytes;
use http_body_util::BodyExt;
use hyper::body::Incoming;
use hyper::{header, HeaderMap, Method, Request, Response, StatusCode};
use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;

use super::server::{body, json_response, status_only, Body};
use super::wire::{RouteKind, WireError};
use super::{now_ms, Auth, Companion, DeviceRecord};
use crate::agents::attachments::{self, mime_for, MAX_FILE_BYTES};

/// An upload has this long to arrive in full: 25 MB over a slow cellular
/// link with room to spare, and a 200 MB video at about 0.35 MB/s.
const UPLOAD_TIMEOUT: Duration = Duration::from_secs(10 * 60);
/// And no gap between pieces of it longer than this, so a body that stops
/// arriving gives its connection back instead of holding it for ten minutes.
pub const UPLOAD_IDLE: Duration = Duration::from_secs(30);
/// Thumbnails are at most this wide (`?w=` above it is clamped).
pub const MAX_THUMB_WIDTH: u32 = 1024;
const MIN_THUMB_WIDTH: u32 = 16;
/// Images bigger than this aren't decoded at all: a 700 KB PNG can say it is
/// 12000 x 12000 and need over half a gigabyte to open.
pub const MAX_THUMB_PIXELS: u64 = 40_000_000;
/// What a decode may allocate, whatever the header said.
const MAX_THUMB_ALLOC: u64 = 256 * 1024 * 1024;
/// Thumbnails kept, by file and width (attachments never change).
const THUMBS_KEPT: usize = 128;
const THUMB_BYTES_KEPT: usize = 32 * 1024 * 1024;
/// A download's pieces, read from disk as they go: no file is ever read
/// into memory whole, so there is no cap on what the phone can open (the
/// owner, 20 Nov: "There shouldn't be a cap"). Uploads keep theirs.
const STREAM_CHUNK: usize = 256 * 1024;

/// The device behind the request's bearer token, if it may make this
/// request: a live token, from the tailnet user that paired it (when both
/// are known), inside the device's per-minute budget, which the socket's
/// requests share. Otherwise the response to send instead.
fn authorize(c: &Companion, headers: &HeaderMap) -> Result<DeviceRecord, Box<Response<Body>>> {
    let token = headers
        .get(header::AUTHORIZATION)
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.split_once(' '))
        .filter(|(scheme, token)| scheme.eq_ignore_ascii_case("bearer") && !token.trim().is_empty())
        .map(|(_, token)| token.trim().to_string());
    let Some(token) = token else {
        return Err(Box::new(status_only(StatusCode::UNAUTHORIZED)));
    };
    let device = match c.registry.authenticate(&token) {
        Auth::Device(d) => d,
        Auth::Revoked | Auth::Unknown => {
            return Err(Box::new(status_only(StatusCode::UNAUTHORIZED)))
        }
    };
    // Through this app's relay link (its per-launch secret, compared in
    // constant time) there's no tailnet login: the token is enough. Any
    // other request must come from the tailnet user who paired the phone.
    let relayed = super::relay::secret_ok(headers);
    if !relayed && !device.login_matches(super::limits::tailnet_login(headers).as_deref()) {
        return Err(Box::new(status_only(StatusCode::UNAUTHORIZED)));
    }
    if !c.allow_request(&device.id, now_ms()) {
        return Err(Box::new(refusal(
            StatusCode::TOO_MANY_REQUESTS,
            WireError::protocol(
                super::wire::ProtocolCode::RateLimited,
                "Too many requests. Try again in a minute.",
            ),
        )));
    }
    let route = if relayed {
        RouteKind::Relay
    } else {
        RouteKind::Tailscale
    };
    c.registry.touch(&device.id, now_ms() as i64, route, false);
    Ok(device)
}

fn refusal(status: StatusCode, e: impl Into<WireError>) -> Response<Body> {
    let mut res = json_response(&e.into());
    *res.status_mut() = status;
    res
}

/// `PUT /v1/blobs`: stage a file for a coming `agents.send`.
///
/// The room is held in the device's budget before a byte is read, the
/// bytes go straight to disk with a running cap (never all in memory), and
/// a revoke while it arrives stops it and removes what had arrived.
pub async fn upload(c: Arc<Companion>, req: Request<Incoming>) -> Response<Body> {
    let device = match authorize(&c, req.headers()) {
        Ok(d) => d,
        Err(res) => return *res,
    };
    let Some(_slot) = c
        .uploads
        .try_take(&device.id, super::limits::MAX_UPLOADS_PER_DEVICE)
    else {
        return refusal(
            StatusCode::TOO_MANY_REQUESTS,
            crate::errors::CommandError::expected(format!(
                "{} files are already uploading from this phone. Try again when one finishes.",
                super::limits::MAX_UPLOADS_PER_DEVICE
            )),
        );
    };
    let headers = req.headers();
    let declared = headers
        .get(header::CONTENT_LENGTH)
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.parse::<u64>().ok());
    let name = headers
        .get("x-name")
        .and_then(|v| v.to_str().ok())
        .and_then(|v| urlencoding::decode(v).ok())
        .map(|n| n.into_owned())
        .filter(|n| !n.trim().is_empty())
        .unwrap_or_else(|| "file".into());
    let mime = headers
        .get(header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .map(str::to_string);
    // A video may be up to 200 MB (#101), every other file 25 MB.
    let video = attachments::is_video(&name, mime.as_deref());
    let limit = attachments::limit_for(&name, mime.as_deref());
    if let Some(res) = refuse_up_front(video, declared, limit, crate::agents::disk::free_now()) {
        return res;
    }
    let reservation = match c
        .blobs
        .reserve(&device.id, declared.unwrap_or(limit), now_ms())
    {
        Ok(r) => r,
        // Over this phone's staging budget: the sentence says what to do.
        Err(e) => {
            tracing::info!(device = %device.id, "[Companion] upload: refused, staging full");
            return refusal(StatusCode::TOO_MANY_REQUESTS, e);
        }
    };
    let read = tokio::time::timeout(
        UPLOAD_TIMEOUT,
        read_upload(
            &c,
            &device.id,
            req.into_body(),
            &reservation.path,
            reservation.max,
        ),
    )
    .await;
    // One line per upload, so a picture that never arrived is visible here
    // (20 Nov: nothing was logged either way). Never its name.
    let how = match &read {
        Err(_) => "timed out",
        Ok(Upload::TooBig) => "too big",
        Ok(Upload::Stalled) => "stalled",
        Ok(Upload::Revoked) => "phone removed",
        Ok(Upload::Broken) => "broken off",
        Ok(Upload::Done(_)) => "arrived",
    };
    let bytes = match &read {
        Ok(Upload::Done(n)) => *n,
        _ => 0,
    };
    tracing::info!(device = %device.id, mime = mime.as_deref().unwrap_or("-"), bytes, "[Companion] upload: {how}");
    let size = match read {
        Err(_) => return status_only(StatusCode::REQUEST_TIMEOUT),
        Ok(Upload::TooBig) => return status_only(StatusCode::PAYLOAD_TOO_LARGE),
        Ok(Upload::Stalled) => return status_only(StatusCode::REQUEST_TIMEOUT),
        Ok(Upload::Revoked) => return status_only(StatusCode::UNAUTHORIZED),
        Ok(Upload::Broken) => return status_only(StatusCode::BAD_REQUEST),
        Ok(Upload::Done(size)) => size,
    };
    let clean = crate::agents::attachments::sanitize_name(&name);
    let mime = super::blobs::upload_mime(mime.as_deref(), &clean);
    match c.blobs.commit(reservation, &name, mime, size, now_ms()) {
        Ok(blob) => json_response(&blob.as_ref()),
        Err(_) if c.registry.get(&device.id).is_none() => status_only(StatusCode::UNAUTHORIZED),
        Err(e) => refusal(StatusCode::TOO_MANY_REQUESTS, e),
    }
}

/// What an upload is refused before a byte is read: over its cap by its
/// declared length (old phones show their own words for a bare 413, and
/// can't pick a video, so the sentence is for new ones), a video with no
/// length (its room is held by what it declares, never by the 200 MB cap),
/// or a video when the Mac is nearly full.
fn refuse_up_front(
    video: bool,
    declared: Option<u64>,
    limit: u64,
    free: Option<u64>,
) -> Option<Response<Body>> {
    if declared.is_some_and(|n| n > limit) {
        if !video {
            return Some(status_only(StatusCode::PAYLOAD_TOO_LARGE));
        }
        return Some(refusal(
            StatusCode::PAYLOAD_TOO_LARGE,
            crate::errors::CommandError::expected(attachments::VIDEO_TOO_BIG),
        ));
    }
    if !video {
        return None;
    }
    if declared.is_none() {
        return Some(status_only(StatusCode::LENGTH_REQUIRED));
    }
    if !attachments::room_for_video(free) {
        return Some(refusal(
            StatusCode::INSUFFICIENT_STORAGE,
            crate::errors::CommandError::expected(attachments::MAC_FULL),
        ));
    }
    None
}

enum Upload {
    Done(u64),
    TooBig,
    /// Nothing arrived for [`UPLOAD_IDLE`].
    Stalled,
    /// The device was removed while its file arrived.
    Revoked,
    Broken,
}

/// Write an upload to `path`, at most `max` bytes. Past that, the rest is
/// read and thrown away (up to as much again) before the 413, so a phone
/// streaming a body with no declared length hears "too large" rather than a
/// reset socket. The partial file is the reservation's to remove.
async fn read_upload(
    c: &Companion,
    device_id: &str,
    mut incoming: Incoming,
    path: &std::path::Path,
    max: u64,
) -> Upload {
    use std::io::Write;
    let mut opts = std::fs::OpenOptions::new();
    opts.write(true).create(true).truncate(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        opts.mode(0o600);
    }
    let Ok(mut file) = opts.open(path) else {
        return Upload::Broken;
    };
    let mut seen = 0u64;
    loop {
        let frame = match tokio::time::timeout(UPLOAD_IDLE, incoming.frame()).await {
            Err(_) => return Upload::Stalled,
            Ok(None) => break,
            Ok(Some(Err(_))) => return Upload::Broken,
            Ok(Some(Ok(frame))) => frame,
        };
        if c.registry.get(device_id).is_none() {
            return Upload::Revoked;
        }
        let Some(data) = frame.data_ref() else {
            continue;
        };
        seen += data.len() as u64;
        if seen <= max {
            if file.write_all(data).is_err() {
                return Upload::Broken;
            }
        } else if seen > MAX_FILE_BYTES * 2 || seen > max.saturating_mul(2) {
            return Upload::TooBig;
        }
    }
    if seen > max {
        return Upload::TooBig;
    }
    if file.flush().is_err() {
        return Upload::Broken;
    }
    Upload::Done(seen)
}

/// What a GET resolved to: a file on disk and how to label it.
struct Served {
    path: PathBuf,
    name: String,
    mime: String,
    /// Attachments never change once written; a blob is gone in an hour.
    immutable: bool,
}

/// `/v1/blobs/<id>` or `/v1/agents/<id>/attachments/<path…>`, for this device.
fn resolve(c: &Companion, device: &DeviceRecord, path: &str) -> Option<Served> {
    if let Some(id) = path.strip_prefix("/v1/blobs/") {
        let id = urlencoding::decode(id).ok()?;
        let blob = c.blobs.get(&device.id, &id, now_ms())?;
        return Some(Served {
            path: blob.path,
            name: blob.name,
            mime: blob.mime,
            immutable: false,
        });
    }
    let rest = path.strip_prefix("/v1/agents/")?;
    let (agent, rel) = rest.split_once("/attachments/")?;
    let agent = urlencoding::decode(agent).ok()?;
    let mut segments = vec!["attachments".to_string()];
    // Phone builds before the protocol fix asked for
    // `…/attachments/attachments/<id>/<name>` (the attachment's own path,
    // which starts with `attachments/`, under the route's prefix), and every
    // image there was a 404. Read that the same way; no message id is ever
    // called `attachments`.
    let rel = rel.strip_prefix("attachments/").unwrap_or(rel);
    for raw in rel.split('/') {
        let seg = urlencoding::decode(raw).ok()?.into_owned();
        // `attachments::resolve` refuses these too; a decoded slash would
        // smuggle a second segment past this split.
        if seg.is_empty() || seg == "." || seg == ".." || seg.contains(['/', '\\', '\0']) {
            return None;
        }
        segments.push(seg);
    }
    let rel = segments.join("/");
    let full = c.backend.attachment_file(&agent, &rel).ok()?;
    let name = segments.last().cloned().unwrap_or_default();
    Some(Served {
        path: full,
        mime: mime_for(&name).to_string(),
        name,
        immutable: true,
    })
}

/// `?w=<px>`, clamped; `None` when absent or not a number.
fn thumb_width(query: Option<&str>) -> Option<u32> {
    query?
        .split('&')
        .find_map(|kv| kv.strip_prefix("w="))
        .and_then(|w| w.parse::<u32>().ok())
        .map(|w| w.clamp(MIN_THUMB_WIDTH, MAX_THUMB_WIDTH))
}

/// Raster formats the image crate here decodes. SVG and HEIC are served as
/// they are.
fn thumbnailable(mime: &str) -> bool {
    matches!(
        mime,
        "image/png" | "image/jpeg" | "image/gif" | "image/webp"
    )
}

/// Why no thumbnail was made.
#[derive(Debug, PartialEq, Eq)]
pub enum NoThumb {
    /// Not an image this crate reads, or not one at all.
    Unreadable,
    /// More pixels than [`MAX_THUMB_PIXELS`], by its own header: not opened.
    TooManyPixels,
}

/// A JPEG no wider than `width` (never upscaled). The image's size is read
/// from its header first, and anything over the pixel budget is refused
/// before a byte of it is decoded; the decode itself is capped too.
pub fn thumbnail(path: &std::path::Path, width: u32) -> Result<Vec<u8>, NoThumb> {
    let reader = || {
        image::ImageReader::open(path)
            .and_then(|r| r.with_guessed_format())
            .map_err(|_| NoThumb::Unreadable)
    };
    let (w, h) = reader()?
        .into_dimensions()
        .map_err(|_| NoThumb::Unreadable)?;
    if u64::from(w) * u64::from(h) > MAX_THUMB_PIXELS {
        return Err(NoThumb::TooManyPixels);
    }
    let mut r = reader()?;
    let mut limits = image::Limits::default();
    limits.max_image_width = Some(w);
    limits.max_image_height = Some(h);
    limits.max_alloc = Some(MAX_THUMB_ALLOC);
    r.limits(limits);
    let img = r.decode().map_err(|_| NoThumb::Unreadable)?;
    let img = if img.width() > width {
        img.resize(width, u32::MAX, image::imageops::FilterType::Triangle)
    } else {
        img
    };
    let mut out = std::io::Cursor::new(Vec::new());
    let encoder = image::codecs::jpeg::JpegEncoder::new_with_quality(&mut out, 80);
    img.to_rgb8()
        .write_with_encoder(encoder)
        .map_err(|_| NoThumb::Unreadable)?;
    Ok(out.into_inner())
}

/// Thumbnails being made (a few at a time) and the ones already made.
pub struct Thumbs {
    slots: tokio::sync::Semaphore,
    made: std::sync::Mutex<std::collections::VecDeque<(String, Arc<Vec<u8>>)>>,
}

impl Default for Thumbs {
    fn default() -> Self {
        Thumbs {
            slots: tokio::sync::Semaphore::new(super::limits::MAX_THUMBNAILS_AT_ONCE),
            made: std::sync::Mutex::new(std::collections::VecDeque::new()),
        }
    }
}

impl Thumbs {
    /// The file, as it is now (size and modification time), at this width.
    fn key(path: &std::path::Path, width: u32) -> Option<String> {
        let m = std::fs::metadata(path).ok()?;
        let modified = m
            .modified()
            .ok()?
            .duration_since(std::time::UNIX_EPOCH)
            .ok()?
            .as_nanos();
        Some(format!("{}|{}|{modified}|{width}", path.display(), m.len()))
    }

    fn cached(&self, key: &str) -> Option<Arc<Vec<u8>>> {
        let made = self.made.lock().unwrap_or_else(|e| e.into_inner());
        made.iter().find(|(k, _)| k == key).map(|(_, v)| v.clone())
    }

    fn keep(&self, key: String, jpeg: Arc<Vec<u8>>) {
        let mut made = self.made.lock().unwrap_or_else(|e| e.into_inner());
        made.retain(|(k, _)| *k != key);
        made.push_back((key, jpeg));
        while made.len() > THUMBS_KEPT
            || made.iter().map(|(_, v)| v.len()).sum::<usize>() > THUMB_BYTES_KEPT
        {
            if made.pop_front().is_none() {
                break;
            }
        }
    }

    /// A thumbnail of `path`: from the cache, or made while holding one of
    /// the few slots, so a burst of requests queues instead of decoding
    /// side by side.
    pub async fn get(&self, path: PathBuf, width: u32) -> Result<Arc<Vec<u8>>, NoThumb> {
        let key = Self::key(&path, width).ok_or(NoThumb::Unreadable)?;
        if let Some(hit) = self.cached(&key) {
            return Ok(hit);
        }
        let _slot = self
            .slots
            .acquire()
            .await
            .map_err(|_| NoThumb::Unreadable)?;
        if let Some(hit) = self.cached(&key) {
            return Ok(hit);
        }
        let made = tokio::task::spawn_blocking(move || thumbnail(&path, width))
            .await
            .map_err(|_| NoThumb::Unreadable)??;
        let made = Arc::new(made);
        self.keep(key, made.clone());
        Ok(made)
    }
}

/// A single `bytes=a-b`, `bytes=a-` or `bytes=-n` range within `len`.
/// `Err` when it is a range but not one that can be satisfied.
/// A `Range` header that names bytes the file doesn't have (416).
#[derive(Debug, PartialEq, Eq)]
pub struct Unsatisfiable;

pub fn parse_range(header: Option<&str>, len: u64) -> Result<Option<(u64, u64)>, Unsatisfiable> {
    let Some(spec) = header.and_then(|h| h.trim().strip_prefix("bytes=")) else {
        return Ok(None);
    };
    if spec.contains(',') {
        // Several ranges: answer with the whole file, which is allowed.
        return Ok(None);
    }
    let (a, b) = spec.split_once('-').ok_or(Unsatisfiable)?;
    let (a, b) = (a.trim(), b.trim());
    let range = match (a.is_empty(), b.is_empty()) {
        (true, false) => {
            let n: u64 = b.parse().map_err(|_| Unsatisfiable)?;
            if n == 0 {
                return Err(Unsatisfiable);
            }
            (len.saturating_sub(n), len.saturating_sub(1))
        }
        (false, _) => {
            let start: u64 = a.parse().map_err(|_| Unsatisfiable)?;
            let end = if b.is_empty() {
                len.saturating_sub(1)
            } else {
                b.parse::<u64>()
                    .map_err(|_| Unsatisfiable)?
                    .min(len.saturating_sub(1))
            };
            (start, end)
        }
        (true, true) => return Err(Unsatisfiable),
    };
    if len == 0 || range.0 > range.1 || range.0 >= len {
        return Err(Unsatisfiable);
    }
    Ok(Some(range))
}

/// `GET` (or `HEAD`) a blob or an attachment.
pub async fn download(c: Arc<Companion>, req: Request<Incoming>) -> Response<Body> {
    let device = match authorize(&c, req.headers()) {
        Ok(d) => d,
        Err(res) => return *res,
    };
    let Some(served) = resolve(&c, &device, req.uri().path()) else {
        return status_only(StatusCode::NOT_FOUND);
    };
    let head = req.method() == Method::HEAD;
    let width = thumb_width(req.uri().query()).filter(|_| thumbnailable(&served.mime));
    let range_header = req
        .headers()
        .get(header::RANGE)
        .and_then(|v| v.to_str().ok())
        .map(str::to_string);

    if let Some(width) = width {
        match c.thumbs.get(served.path.clone(), width).await {
            Ok(jpeg) => {
                return respond(
                    Read {
                        bytes: Payload::Bytes(jpeg.as_ref().clone()),
                        mime: "image/jpeg".into(),
                        range: None,
                        total: None,
                        served,
                    },
                    head,
                )
            }
            // Refused rather than served whole: the original is the thing
            // too big to open, on the phone as much as here.
            Err(NoThumb::TooManyPixels) => return status_only(StatusCode::UNPROCESSABLE_ENTITY),
            // Not something we can read: the file as it is.
            Err(NoThumb::Unreadable) => {}
        }
    }
    let read = tokio::task::spawn_blocking(move || -> Result<Read, StatusCode> {
        let len = std::fs::metadata(&served.path)
            .map_err(|_| StatusCode::NOT_FOUND)?
            .len();
        let range = parse_range(range_header.as_deref(), len)
            .map_err(|_| StatusCode::RANGE_NOT_SATISFIABLE)?;
        // Never more than an attachment's cap in memory at once: a whole
        // file past it, or a range wider than it, is refused (a player asks
        // in ranges) (CTO review 2026-11-14).
        // Streamed from disk, whole or a range, whatever its size.
        let (start, count) = match range {
            Some((a, b)) => (a, b - a + 1),
            None => (0, len),
        };
        Ok(Read {
            bytes: Payload::File(served.path.clone(), start, count),
            mime: served.mime.clone(),
            range,
            total: Some(len),
            served,
        })
    })
    .await;
    let read = match read {
        Ok(Ok(r)) => r,
        Ok(Err(status)) => return status_only(status),
        Err(_) => return status_only(StatusCode::INTERNAL_SERVER_ERROR),
    };
    respond(read, head)
}

/// What a download answers with: bytes in hand, or a file streamed from disk.
enum Payload {
    Bytes(Vec<u8>),
    /// The file, from `start`, `count` bytes.
    File(PathBuf, u64, u64),
}

struct Read {
    bytes: Payload,
    mime: String,
    range: Option<(u64, u64)>,
    /// The file's full length, for `Accept-Ranges` (absent for a thumbnail).
    total: Option<u64>,
    served: Served,
}

/// A file from disk in [`STREAM_CHUNK`] pieces, each read off the async
/// threads; a read that fails ends the body short (the length then says so).
fn file_body(path: PathBuf, start: u64, count: u64) -> Body {
    use futures_util::StreamExt;
    use hyper::body::Frame;
    let pieces = futures_util::stream::unfold(Some((path, start, count)), |at| async move {
        let (path, offset, left) = at?;
        if left == 0 {
            return None;
        }
        let want = STREAM_CHUNK.min(usize::try_from(left).unwrap_or(STREAM_CHUNK));
        let read = tokio::task::spawn_blocking(move || -> std::io::Result<(PathBuf, Vec<u8>)> {
            use std::io::{Read as _, Seek, SeekFrom};
            let mut file = std::fs::File::open(&path)?;
            file.seek(SeekFrom::Start(offset))?;
            let mut buf = vec![0; want];
            let n = file.read(&mut buf)?;
            buf.truncate(n);
            Ok((path, buf))
        })
        .await;
        match read {
            Ok(Ok((_, buf))) if buf.is_empty() => None,
            Ok(Ok((path, buf))) => {
                let n = buf.len() as u64;
                Some((Bytes::from(buf), Some((path, offset + n, left - n))))
            }
            _ => None,
        }
    });
    let frames = pieces.map(|b| Ok::<_, hyper::Error>(Frame::data(b)));
    BodyExt::boxed(http_body_util::StreamBody::new(frames))
}

fn respond(read: Read, head: bool) -> Response<Body> {
    let (len, payload) = match read.bytes {
        Payload::Bytes(b) => (b.len() as u64, Payload::Bytes(b)),
        Payload::File(p, start, n) => (n, Payload::File(p, start, n)),
    };
    let mut res = Response::new(match (head, payload) {
        (true, _) => body(Bytes::new()),
        (false, Payload::Bytes(b)) => body(b),
        (false, Payload::File(path, start, n)) => file_body(path, start, n),
    });
    if read.range.is_some() {
        *res.status_mut() = StatusCode::PARTIAL_CONTENT;
    }
    let h = res.headers_mut();
    let mut set = |name: header::HeaderName, value: String| {
        if let Ok(v) = header::HeaderValue::from_str(&value) {
            h.insert(name, v);
        }
    };
    set(header::CONTENT_TYPE, read.mime);
    set(header::CONTENT_LENGTH, len.to_string());
    set(
        header::CACHE_CONTROL,
        if read.served.immutable {
            "private, max-age=86400".into()
        } else {
            "private, no-store".into()
        },
    );
    set(header::X_CONTENT_TYPE_OPTIONS, "nosniff".into());
    set(
        header::CONTENT_DISPOSITION,
        format!(
            "inline; filename*=UTF-8''{}",
            urlencoding::encode(&read.served.name)
        ),
    );
    if let Some(total) = read.total {
        set(header::ACCEPT_RANGES, "bytes".into());
        if let Some((start, end)) = read.range {
            set(
                header::CONTENT_RANGE,
                format!("bytes {start}-{end}/{total}"),
            );
        }
    }
    res
}

#[cfg(test)]
mod tests {
    use super::*;

    /// CTO review 2026-11-14: a whole attachment was read into memory,
    /// whatever its size.
    #[test]
    fn a_download_is_streamed_from_disk_a_range_or_whole_whatever_its_size() {
        let rt = tokio::runtime::Builder::new_current_thread()
            .build()
            .unwrap();
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("clip.mp4");
        let data: Vec<u8> = (0..(MAX_FILE_BYTES as u32 + 777))
            .map(|i| (i % 251) as u8)
            .collect();
        std::fs::write(&path, &data).unwrap();
        let collect = |start: u64, n: u64| {
            rt.block_on(async {
                file_body(path.clone(), start, n)
                    .collect()
                    .await
                    .unwrap()
                    .to_bytes()
            })
        };
        // Past the old 25 MB cap, whole: every byte, in order.
        assert!(collect(0, data.len() as u64) == data[..]);
        // A range in the middle, across piece boundaries.
        let (a, n) = (STREAM_CHUNK as u64 - 5, 3 * STREAM_CHUNK as u64 + 11);
        assert!(collect(a, n) == data[a as usize..(a + n) as usize]);
        // Nothing asked, nothing sent.
        assert!(collect(10, 0).is_empty());
    }

    #[test]
    fn ranges_are_single_and_inside_the_file() {
        assert_eq!(parse_range(None, 10), Ok(None));
        assert_eq!(parse_range(Some("bytes=0-3"), 10), Ok(Some((0, 3))));
        assert_eq!(parse_range(Some("bytes=4-"), 10), Ok(Some((4, 9))));
        assert_eq!(parse_range(Some("bytes=-3"), 10), Ok(Some((7, 9))));
        assert_eq!(parse_range(Some("bytes=5-100"), 10), Ok(Some((5, 9))));
        assert_eq!(parse_range(Some("bytes=0-1,4-5"), 10), Ok(None));
        assert!(parse_range(Some("bytes=10-"), 10).is_err());
        assert!(parse_range(Some("bytes=5-2"), 10).is_err());
        assert!(parse_range(Some("bytes=x-"), 10).is_err());
    }

    #[test]
    fn thumbnail_widths_are_clamped() {
        assert_eq!(thumb_width(Some("w=200")), Some(200));
        assert_eq!(thumb_width(Some("a=1&w=99999")), Some(MAX_THUMB_WIDTH));
        assert_eq!(thumb_width(Some("w=1")), Some(MIN_THUMB_WIDTH));
        assert_eq!(thumb_width(Some("w=big")), None);
        assert_eq!(thumb_width(None), None);
    }
}

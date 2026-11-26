//! Dictation: on-device Apple speech recognition, streamed to the webview.
//!
//! Why native rather than the webview's `webkitSpeechRecognition`: the
//! constructor exists in WKWebView, but whether it produces results inside an
//! app (as opposed to Safari) can't be proven without starting recognition,
//! and even when it works it gives no on-device guarantee, no vocabulary hints,
//! no audio level, and stops when the window isn't frontmost. Voice mode needs
//! all four. See docs/agents-roadmap.md, "Voice".
//!
//! Shape: `start_dictation` asks for permission if needed and starts one
//! session; everything after that arrives as `dictation://event` events
//! (`partial`, `final`, `level`, `error`, then always exactly one `ended`).
//! `stop_dictation` stops the microphone and lets the recognizer finish the
//! last words; `cancel_dictation` throws the session away.
//!
//! Segments: a recognition task ends on its own (a final result, a pause it
//! reports as "no speech", or the server's ~1 minute cap). While the user is
//! still dictating, the microphone keeps running and a fresh request and task
//! take over at once, so a session is several segments and only the user ends
//! it. Each segment closes with one `final`; the webview appends them.
//!
//! Threading: every AppKit/Speech object lives on the main thread in
//! `SESSION`. The recognizer delivers results on the main queue. Only the
//! audio tap runs elsewhere (the audio I/O thread); it touches nothing but the
//! current request (behind a lock, swapped per segment) and the emitter.

use crate::errors::CommandError;
use serde::Serialize;
use tauri::AppHandle;

/// The one event channel. Payload: [`DictationEvent`].
pub const DICTATION_EVENT: &str = "dictation://event";

#[derive(Debug, Clone, Copy, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum Permission {
    Granted,
    Denied,
    Restricted,
    NotDetermined,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DictationStatus {
    /// A recognizer exists for this Mac's language and is usable right now.
    pub supported: bool,
    /// Why `supported` is false, in a sentence the UI can show.
    pub reason: Option<String>,
    pub microphone: Permission,
    pub speech_recognition: Permission,
    /// Recognition runs on this Mac (audio never leaves it).
    pub on_device: bool,
    pub locale: Option<String>,
}

/// Why a start didn't become a session. Not an error: each is a state the
/// UI explains.
#[derive(Debug, Clone, Copy, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum DictationBlock {
    Microphone,
    SpeechRecognition,
    Unavailable,
    /// The running binary has no usage-description strings, so macOS would
    /// kill it on the permission request. Seen only in a misconfigured build.
    MissingUsageDescription,
    /// Windows and Linux: the speech model is still being fetched (once).
    Preparing,
}

#[derive(Debug, Serialize)]
#[serde(tag = "status", rename_all = "camelCase")]
pub enum DictationStart {
    Listening {
        session: u64,
        /// The microphone listening, by name, for "Can't hear you" (macOS).
        #[serde(skip_serializing_if = "Option::is_none")]
        mic: Option<String>,
    },
    Blocked {
        reason: DictationBlock,
    },
}

#[derive(Debug, Clone, Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum DictationEvent {
    /// The whole transcript so far (not a delta); earlier words may change.
    Partial {
        session: u64,
        text: String,
    },
    Final {
        session: u64,
        text: String,
    },
    /// Input loudness, 0..1, about fifteen times a second.
    Level {
        session: u64,
        level: f32,
    },
    Error {
        session: u64,
        message: String,
    },
    /// Listening has stopped and the words are being written out again
    /// (Whisper, then the names pass). `improved` or nothing follows, then
    /// `ended`.
    Improving {
        session: u64,
    },
    /// The dictation written out again: `text` replaces what this session
    /// put in the box; `raw` is Whisper's own words, before the names pass.
    Improved {
        session: u64,
        text: String,
        raw: String,
        tidied: bool,
    },
    /// It heard you but couldn't write it out: the recording is kept for
    /// `retry_dictation`, until the next dictation starts. `ended` follows.
    Unwritten {
        session: u64,
    },
    Ended {
        session: u64,
        cancelled: bool,
    },
}

fn emit(app: &AppHandle, event: DictationEvent) {
    use tauri::Emitter;
    if let Err(error) = app.emit(DICTATION_EVENT, event) {
        tracing::warn!(%error, "Failed to emit dictation event");
    }
}

/// Sessions being written out again; a cancel takes one out and its
/// result is dropped.
static IMPROVING: std::sync::Mutex<Vec<u64>> = std::sync::Mutex::new(Vec::new());

/// A recording that couldn't be written out, for Try again.
struct Kept {
    session: u64,
    samples: Vec<f32>,
    names: Vec<String>,
    context: Option<String>,
}

static KEPT: std::sync::Mutex<Option<Kept>> = std::sync::Mutex::new(None);

/// A new dictation lets the last unwritten one go.
pub(crate) fn forget_kept() {
    if let Ok(mut kept) = KEPT.lock() {
        *kept = None;
    }
}

/// After the microphone stops: write the dictation out again with Whisper
/// and the names pass, then end the session. With no model yet (it's
/// fetched in the background) or too little sound, it just ends. `ahead`
/// has written out the start of a long one already.
pub(crate) fn finish_listening(
    app: &AppHandle,
    session: u64,
    samples_16k: Vec<f32>,
    names: Vec<String>,
    context: Option<String>,
    ahead: Option<crate::voice::ahead::Ahead>,
) {
    let ended = move |app: &AppHandle| {
        emit(
            app,
            DictationEvent::Ended {
                session,
                cancelled: false,
            },
        )
    };
    if crate::voice::model::ready_path().is_none() {
        crate::voice::model::ensure(app);
        return ended(app);
    }
    if !crate::voice::pcm::worth_transcribing(&samples_16k) {
        return ended(app);
    }
    if let Ok(mut list) = IMPROVING.lock() {
        list.push(session);
    }
    emit(app, DictationEvent::Improving { session });
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let (said, rest, samples_16k) = match ahead {
            Some(ahead) => tokio::task::spawn_blocking(move || {
                let (said, rest) = ahead.finish(&samples_16k);
                (said, rest, samples_16k)
            })
            .await
            .unwrap_or_default(),
            None => (String::new(), samples_16k.clone(), samples_16k),
        };
        let improved =
            crate::voice::improve_rest(said, rest, names.clone(), context.clone(), None).await;
        let still_wanted = IMPROVING
            .lock()
            .map(|mut list| {
                let had = list.contains(&session);
                list.retain(|s| *s != session);
                had
            })
            .unwrap_or(false);
        if !still_wanted {
            return;
        }
        match improved {
            Some(i) => emit(
                &app,
                DictationEvent::Improved {
                    session,
                    text: i.text,
                    raw: i.raw,
                    tidied: i.tidied,
                },
            ),
            None if !samples_16k.is_empty() => {
                tracing::warn!(session, "[Dictation] heard but not written out; kept");
                if let Ok(mut kept) = KEPT.lock() {
                    *kept = Some(Kept {
                        session,
                        samples: samples_16k,
                        names,
                        context,
                    });
                }
                emit(&app, DictationEvent::Unwritten { session });
            }
            None => {}
        }
        ended(&app);
    });
}

/// Try again on a recording that couldn't be written out: the same
/// `improving`, `improved` or `unwritten`, then `ended`, for the same session.
#[tauri::command]
#[tracing::instrument(skip(app))]
pub fn retry_dictation(app: AppHandle, session: u64) -> Result<(), CommandError> {
    let kept = KEPT
        .lock()
        .ok()
        .and_then(|mut k| k.take_if(|k| k.session == session));
    let Some(kept) = kept else {
        return Err(CommandError::expected(
            "That recording is gone. Dictate it again.",
        ));
    };
    finish_listening(&app, session, kept.samples, kept.names, kept.context, None);
    Ok(())
}

/// Cancel a session that is being written out again. True if it was.
pub(crate) fn cancel_improving(app: &AppHandle, session: u64) -> bool {
    let had = IMPROVING
        .lock()
        .map(|mut list| {
            let had = list.contains(&session);
            list.retain(|s| *s != session);
            had
        })
        .unwrap_or(false);
    if had {
        emit(
            app,
            DictationEvent::Ended {
                session,
                cancelled: true,
            },
        );
    }
    had
}

/// Map an RMS amplitude to 0..1 over a -50 dB..0 dB window, which is roughly
/// "room tone" to "talking close to the mic".
pub fn level_from_rms(rms: f32) -> f32 {
    if !rms.is_finite() || rms <= 0.0 {
        return 0.0;
    }
    let db = 20.0 * rms.log10();
    ((db + 50.0) / 50.0).clamp(0.0, 1.0)
}

/// Vocabulary hints are cheap but not free; keep the list bounded.
/// A segment's final text. macOS sometimes closes a segment after a pause
/// with an empty final, or one holding only its last few words, though its
/// partials had the whole sentence: taking that final as said threw the
/// sentence away (issue #11). The final wins only when it carries at least
/// what the latest partial showed; otherwise the partial is kept.
pub fn final_text(final_said: &str, last_partial: &str) -> String {
    let said = final_said.trim();
    let heard = last_partial.trim();
    if said.is_empty() || (said.chars().count() < heard.chars().count() && heard.ends_with(said)) {
        last_partial.to_string()
    } else {
        final_said.to_string()
    }
}

pub fn clean_contextual_strings(strings: Vec<String>) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    for s in strings {
        let s = s.trim();
        if s.is_empty() || s.chars().count() > 64 || out.iter().any(|o| o == s) {
            continue;
        }
        out.push(s.to_string());
        if out.len() == 100 {
            break;
        }
    }
    out
}

/// Start listening. Prompts for microphone and speech-recognition access the
/// first time; a denied permission comes back as `Blocked`, not an error.
#[tauri::command]
#[tracing::instrument(skip(app, contextual_strings, context))]
pub async fn start_dictation(
    app: AppHandle,
    contextual_strings: Option<Vec<String>>,
    context: Option<String>,
) -> Result<DictationStart, CommandError> {
    // The better words need the model: fetched once, in the background.
    crate::voice::model::ensure(&app);
    forget_kept();
    // Load Whisper while you talk, so the better words come sooner.
    crate::voice::warm_up();
    // Your words lead Apple's live words too (the better pass adds them itself).
    let yours = crate::voice::words::load();
    let names = clean_contextual_strings(crate::voice::words::with_yours(
        &yours,
        contextual_strings.unwrap_or_default(),
    ));
    #[cfg(target_os = "macos")]
    {
        macos::start(app, names, context).await
    }
    #[cfg(not(target_os = "macos"))]
    {
        other::start(app, names, context)
    }
}

/// The Whisper model: here, coming (with how far), or failed.
#[tauri::command]
#[tracing::instrument]
pub fn dictation_model_status() -> crate::voice::model::ModelStatus {
    crate::voice::model::status()
}

/// Fetch the Whisper model now (again, after a failure).
#[tauri::command]
#[tracing::instrument(skip(app))]
pub fn dictation_model_download(app: AppHandle) -> crate::voice::model::ModelStatus {
    crate::voice::model::ensure(&app);
    crate::voice::model::status()
}

/// Stop the microphone and let the recognizer finish. The final text arrives
/// as a `final` event, then `ended`.
#[tauri::command]
#[tracing::instrument(skip(app))]
pub fn stop_dictation(app: AppHandle, session: u64) -> Result<(), CommandError> {
    #[cfg(target_os = "macos")]
    {
        macos::stop(app, session)
    }
    #[cfg(not(target_os = "macos"))]
    {
        other::stop(app, session)
    }
}

/// Discard the session: no final text, `ended` with `cancelled: true`.
#[tauri::command]
#[tracing::instrument(skip(app))]
pub fn cancel_dictation(app: AppHandle, session: u64) -> Result<(), CommandError> {
    #[cfg(target_os = "macos")]
    {
        macos::cancel(app, session)
    }
    #[cfg(not(target_os = "macos"))]
    {
        other::cancel(app, session)
    }
}

/// Windows and Linux: no live words, just the microphone; the words come
/// from Whisper when it stops. Without the model yet, it says so.
#[cfg(not(target_os = "macos"))]
mod other {
    use super::*;
    use std::sync::atomic::{AtomicU64, Ordering};
    use std::sync::Mutex;

    static NEXT_SESSION: AtomicU64 = AtomicU64::new(1);

    struct Session {
        id: u64,
        recording: crate::voice::capture::Recording,
        ahead: crate::voice::ahead::Ahead,
        names: Vec<String>,
        context: Option<String>,
    }

    static SESSION: Mutex<Option<Session>> = Mutex::new(None);

    pub fn start(
        app: AppHandle,
        names: Vec<String>,
        context: Option<String>,
    ) -> Result<DictationStart, CommandError> {
        if crate::voice::model::ready_path().is_none() {
            return Ok(DictationStart::Blocked {
                reason: DictationBlock::Preparing,
            });
        }
        let id = NEXT_SESSION.fetch_add(1, Ordering::SeqCst);
        let level_app = app.clone();
        let recording = crate::voice::capture::start(move |level| {
            emit(&level_app, DictationEvent::Level { session: id, level })
        })
        .map_err(CommandError::expected)?;
        let ahead = crate::voice::ahead::Ahead::start(recording.heard(), names.clone());
        let old = SESSION.lock().ok().and_then(|mut s| {
            s.replace(Session {
                id,
                recording,
                ahead,
                names,
                context,
            })
        });
        if let Some(old) = old {
            drop(old.recording);
            emit(
                &app,
                DictationEvent::Ended {
                    session: old.id,
                    cancelled: true,
                },
            );
        }
        tracing::info!(session = id, "[Dictation] listening");
        Ok(DictationStart::Listening {
            session: id,
            mic: None,
        })
    }

    fn take(session: u64) -> Option<Session> {
        let mut s = SESSION.lock().ok()?;
        if s.as_ref().map(|c| c.id) == Some(session) {
            s.take()
        } else {
            None
        }
    }

    pub fn stop(app: AppHandle, session: u64) -> Result<(), CommandError> {
        let Some(current) = take(session) else {
            return Ok(());
        };
        let Session {
            recording,
            ahead,
            names,
            context,
            ..
        } = current;
        let samples = recording.finish();
        finish_listening(&app, session, samples, names, context, Some(ahead));
        Ok(())
    }

    pub fn cancel(app: AppHandle, session: u64) -> Result<(), CommandError> {
        if let Some(current) = take(session) {
            drop(current.recording);
            emit(
                &app,
                DictationEvent::Ended {
                    session,
                    cancelled: true,
                },
            );
        } else {
            cancel_improving(&app, session);
        }
        Ok(())
    }
}

#[cfg(target_os = "macos")]
mod macos {
    use super::*;
    use objc2::rc::Retained;
    use objc2::runtime::{AnyClass, AnyObject, Bool};
    use objc2::{class, msg_send, sel};
    use objc2_foundation::NSString;
    use std::cell::{Cell, RefCell};
    use std::panic::{catch_unwind, AssertUnwindSafe};
    use std::sync::atomic::{AtomicU64, Ordering};
    use std::sync::{Arc, Mutex};
    use std::time::{Duration, Instant};
    use tokio::sync::oneshot;

    #[link(name = "Speech", kind = "framework")]
    extern "C" {}
    #[link(name = "AVFoundation", kind = "framework")]
    extern "C" {
        static AVMediaTypeAudio: &'static NSString;
    }

    /// `SFSpeechRecognitionTaskHintDictation`.
    const TASK_HINT_DICTATION: isize = 1;
    /// How long a stopped session may take to deliver its final text.
    const FINISH_TIMEOUT: Duration = Duration::from_secs(3);
    /// Level events per second.
    const LEVELS_PER_SECOND: f64 = 15.0;
    /// A segment shorter than this that ends on its own counts as a failure;
    /// this many in a row end the session instead of looping.
    const QUICK_SEGMENT: Duration = Duration::from_secs(1);
    const MAX_QUICK_SEGMENTS: u32 = 3;

    static NEXT_SESSION: AtomicU64 = AtomicU64::new(1);

    /// An `SFSpeechAudioBufferRecognitionRequest`, shared between the main
    /// thread (which swaps it per segment and ends it) and the audio thread
    /// (which appends buffers, as Apple's own samples do from the tap).
    struct SharedRequest(Retained<AnyObject>);
    // SAFETY: only `appendAudioPCMBuffer:` and `endAudio` are sent to it from
    // more than one thread, always under the slot's lock.
    unsafe impl Send for SharedRequest {}

    /// The request the audio tap feeds. Swapped when a segment rolls over.
    type RequestSlot = Arc<Mutex<SharedRequest>>;

    struct Session {
        id: u64,
        recognizer: Retained<AnyObject>,
        contextual: Vec<String>,
        engine: Retained<AnyObject>,
        request: RequestSlot,
        task: Option<Retained<AnyObject>>,
        /// Which task's results count; older tasks are ignored.
        segment: u64,
        segment_started: Instant,
        quick_segments: u32,
        /// This segment's latest partial text, in case it ends without a final.
        heard: String,
        capturing: bool,
        /// The `AVAudioEngineConfigurationChange` observer; removed on teardown.
        observer: Option<Retained<AnyObject>>,
        /// Everything heard, 16 kHz mono, for Whisper when it stops.
        recording: Recording,
        /// Long ones written out while they're spoken.
        ahead: Option<crate::voice::ahead::Ahead>,
        /// The conversation, for the names pass.
        context: Option<String>,
    }

    /// Filled by the audio tap; taken at the end.
    type Recording = Arc<Mutex<Vec<f32>>>;

    /// How a session ends.
    #[derive(Clone, Copy, PartialEq, Eq)]
    enum End {
        /// The words are in: write them out again, then end.
        Done,
        /// Stopped, but Apple's final words never came: the same, and the
        /// recognition task is cancelled.
        Late,
        /// Thrown away.
        Cancelled,
    }

    thread_local! {
        /// Main thread only.
        static SESSION: RefCell<Option<Session>> = const { RefCell::new(None) };
    }

    fn mic_permission(raw: isize) -> Permission {
        // AVAuthorizationStatus
        match raw {
            3 => Permission::Granted,
            2 => Permission::Denied,
            1 => Permission::Restricted,
            _ => Permission::NotDetermined,
        }
    }

    fn speech_permission(raw: isize) -> Permission {
        // SFSpeechRecognizerAuthorizationStatus (a different order)
        match raw {
            3 => Permission::Granted,
            1 => Permission::Denied,
            2 => Permission::Restricted,
            _ => Permission::NotDetermined,
        }
    }

    fn mic_status() -> Permission {
        let Some(cls) = AnyClass::get("AVCaptureDevice") else {
            return Permission::NotDetermined;
        };
        let raw: isize =
            unsafe { msg_send![cls, authorizationStatusForMediaType: AVMediaTypeAudio] };
        mic_permission(raw)
    }

    fn speech_status() -> Permission {
        let Some(cls) = AnyClass::get("SFSpeechRecognizer") else {
            return Permission::NotDetermined;
        };
        let raw: isize = unsafe { msg_send![cls, authorizationStatus] };
        speech_permission(raw)
    }

    /// `[[SFSpeechRecognizer alloc] init]`: the recognizer for the user's
    /// language, or `None` if that language isn't supported.
    fn recognizer() -> Option<Retained<AnyObject>> {
        let cls = AnyClass::get("SFSpeechRecognizer")?;
        unsafe {
            let alloc: *mut AnyObject = msg_send![cls, alloc];
            let obj: *mut AnyObject = msg_send![alloc, init];
            Retained::from_raw(obj)
        }
    }

    fn ns_to_string(obj: *mut AnyObject) -> Option<String> {
        if obj.is_null() {
            return None;
        }
        // SAFETY: callers pass an NSString*.
        Some(unsafe { &*(obj as *const NSString) }.to_string())
    }

    fn has_usage_descriptions() -> bool {
        unsafe {
            let bundle: *mut AnyObject = msg_send![class!(NSBundle), mainBundle];
            if bundle.is_null() {
                return false;
            }
            [
                "NSMicrophoneUsageDescription",
                "NSSpeechRecognitionUsageDescription",
            ]
            .iter()
            .all(|key| {
                let key = NSString::from_str(key);
                let value: *mut AnyObject = msg_send![bundle, objectForInfoDictionaryKey: &*key];
                !value.is_null()
            })
        }
    }

    /// Read-only: never prompts.
    pub fn status() -> DictationStatus {
        let microphone = mic_status();
        let speech_recognition = speech_status();
        let Some(rec) = recognizer() else {
            return DictationStatus {
                supported: false,
                reason: Some(
                    concat!(
                        "Speech recognition doesn't support this ",
                        crate::computer::noun!(),
                        "'s language."
                    )
                    .into(),
                ),
                microphone,
                speech_recognition,
                on_device: false,
                locale: None,
            };
        };
        unsafe {
            let available: bool = msg_send![&*rec, isAvailable];
            let on_device: bool = msg_send![&*rec, supportsOnDeviceRecognition];
            let locale: *mut AnyObject = msg_send![&*rec, locale];
            let locale = if locale.is_null() {
                None
            } else {
                let id: *mut AnyObject = msg_send![locale, localeIdentifier];
                ns_to_string(id)
            };
            DictationStatus {
                supported: available,
                reason: (!available)
                    .then(|| "Speech recognition isn't available right now.".into()),
                microphone,
                speech_recognition,
                on_device,
                locale,
            }
        }
    }

    type Reply<T> = Arc<Mutex<Option<oneshot::Sender<T>>>>;

    fn reply<T>(tx: &Reply<T>, value: T) {
        if let Some(tx) = tx.lock().ok().and_then(|mut t| t.take()) {
            let _ = tx.send(value);
        }
    }

    async fn request_mic() -> Permission {
        let (tx, rx) = oneshot::channel::<bool>();
        let tx: Reply<bool> = Arc::new(Mutex::new(Some(tx)));
        let Some(cls) = AnyClass::get("AVCaptureDevice") else {
            return Permission::NotDetermined;
        };
        {
            // ObjC copies the block; ours must drop before the await (not Send).
            let handler = block2::RcBlock::new(move |granted: Bool| reply(&tx, granted.as_bool()));
            unsafe {
                let _: () = msg_send![
                    cls,
                    requestAccessForMediaType: AVMediaTypeAudio,
                    completionHandler: &*handler
                ];
            }
        }
        match rx.await {
            Ok(true) => Permission::Granted,
            _ => mic_status(),
        }
    }

    async fn request_speech() -> Permission {
        let (tx, rx) = oneshot::channel::<isize>();
        let tx: Reply<isize> = Arc::new(Mutex::new(Some(tx)));
        let Some(cls) = AnyClass::get("SFSpeechRecognizer") else {
            return Permission::NotDetermined;
        };
        {
            let handler = block2::RcBlock::new(move |status: isize| reply(&tx, status));
            unsafe {
                let _: () = msg_send![cls, requestAuthorization: &*handler];
            }
        }
        rx.await
            .map(speech_permission)
            .unwrap_or_else(|_| speech_status())
    }

    pub async fn start(
        app: AppHandle,
        contextual: Vec<String>,
        context: Option<String>,
    ) -> Result<DictationStart, CommandError> {
        let blocked = |reason| Ok(DictationStart::Blocked { reason });
        let st = status();
        if !st.supported {
            return blocked(DictationBlock::Unavailable);
        }
        // Asking without the Info.plist strings makes macOS kill the process.
        let needs_prompt = st.microphone == Permission::NotDetermined
            || st.speech_recognition == Permission::NotDetermined;
        if needs_prompt && !has_usage_descriptions() {
            return blocked(DictationBlock::MissingUsageDescription);
        }

        let mic = match st.microphone {
            Permission::NotDetermined => request_mic().await,
            p => p,
        };
        if mic != Permission::Granted {
            return blocked(DictationBlock::Microphone);
        }
        let speech = match st.speech_recognition {
            Permission::NotDetermined => request_speech().await,
            p => p,
        };
        if speech != Permission::Granted {
            return blocked(DictationBlock::SpeechRecognition);
        }

        let (tx, rx) = oneshot::channel::<Result<(u64, Option<String>), String>>();
        let tx: Reply<Result<(u64, Option<String>), String>> = Arc::new(Mutex::new(Some(tx)));
        let panic_tx = Arc::clone(&tx);
        let main_app = app.clone();
        app.run_on_main_thread(move || {
            let result = catch_unwind(AssertUnwindSafe(|| begin(&main_app, &contextual, context)))
                .unwrap_or_else(|_| Err("Internal error while starting dictation".into()));
            reply(&panic_tx, result);
        })
        .map_err(|e| CommandError::from(format!("Could not start dictation: {e}")))?;
        drop(tx);

        match rx.await {
            Ok(Ok((session, mic))) => Ok(DictationStart::Listening { session, mic }),
            Ok(Err(message)) => Err(CommandError::expected(message)),
            Err(_) => Err(CommandError::from("Dictation didn't start")),
        }
    }

    /// Main thread. A request configured for dictation.
    fn new_request(rec: &AnyObject, contextual: &[String]) -> Result<Retained<AnyObject>, String> {
        unsafe {
            let request_cls =
                AnyClass::get("SFSpeechAudioBufferRecognitionRequest").ok_or(concat!(
                    "Speech recognition isn't available on this ",
                    crate::computer::noun!(),
                    "."
                ))?;
            let request: Retained<AnyObject> = Retained::from_raw(msg_send![request_cls, new])
                .ok_or("Couldn't create a request")?;
            let _: () = msg_send![&*request, setShouldReportPartialResults: true];
            let _: () = msg_send![&*request, setTaskHint: TASK_HINT_DICTATION];
            let on_device: bool = msg_send![rec, supportsOnDeviceRecognition];
            if on_device {
                let _: () = msg_send![&*request, setRequiresOnDeviceRecognition: true];
            }
            let punct: bool = msg_send![&*request, respondsToSelector: sel!(setAddsPunctuation:)];
            if punct {
                let _: () = msg_send![&*request, setAddsPunctuation: true];
            }
            if !contextual.is_empty() {
                let array: Retained<AnyObject> =
                    Retained::from_raw(msg_send![class!(NSMutableArray), new])
                        .ok_or("Couldn't create a list")?;
                for s in contextual {
                    let s = NSString::from_str(s);
                    let _: () = msg_send![&*array, addObject: &*s];
                }
                let _: () = msg_send![&*request, setContextualStrings: &*array];
            }
            Ok(request)
        }
    }

    /// Main thread. Starts recognising `request`; results arrive on the main
    /// queue tagged with this session and segment.
    fn new_task(
        app: &AppHandle,
        rec: &AnyObject,
        request: &AnyObject,
        id: u64,
        segment: u64,
    ) -> Option<Retained<AnyObject>> {
        let result_app = app.clone();
        let handler = block2::RcBlock::new(move |result: *mut AnyObject, error: *mut AnyObject| {
            let _ = catch_unwind(AssertUnwindSafe(|| {
                on_result(&result_app, id, segment, result, error)
            }));
        });
        unsafe {
            let task: *mut AnyObject = msg_send![
                rec,
                recognitionTaskWithRequest: request,
                resultHandler: &*handler
            ];
            Retained::retain(task)
        }
    }

    /// Main thread. Builds the request, starts the microphone, starts the
    /// recognition task.
    fn begin(
        app: &AppHandle,
        contextual: &[String],
        context: Option<String>,
    ) -> Result<(u64, Option<String>), String> {
        // One session at a time: a new start replaces any old one.
        if let Some(old) = SESSION.with(|s| s.borrow_mut().take()) {
            teardown(app, old, End::Cancelled);
        }

        let rec = recognizer().ok_or(concat!(
            "Speech recognition doesn't support this ",
            crate::computer::noun!(),
            "'s language."
        ))?;
        let id = NEXT_SESSION.fetch_add(1, Ordering::Relaxed);

        unsafe {
            let queue: *mut AnyObject = msg_send![class!(NSOperationQueue), mainQueue];
            let _: () = msg_send![&*rec, setQueue: queue];

            let request = new_request(&rec, contextual)?;
            let slot: RequestSlot = Arc::new(Mutex::new(SharedRequest(request)));

            let engine_cls =
                AnyClass::get("AVAudioEngine").ok_or("Audio capture isn't available")?;
            let engine: Retained<AnyObject> =
                Retained::from_raw(msg_send![engine_cls, new]).ok_or("Couldn't open audio")?;
            let input: *mut AnyObject = msg_send![&*engine, inputNode];
            if input.is_null() {
                return Err("No microphone found.".into());
            }
            let mic = choose_microphone(input);
            let recording: Recording = Arc::new(Mutex::new(Vec::new()));
            let ahead =
                crate::voice::ahead::Ahead::start(Arc::clone(&recording), contextual.to_vec());
            let sample_rate = start_capture(app, &engine, &slot, &recording, id)?;
            tracing::info!(session = id, sample_rate, "[Dictation] listening");
            let observer = watch_route_changes(app, &engine, id);

            // Main queue (set above).
            let task = {
                let request = slot.lock().map_err(|_| "Dictation failed to start")?;
                new_task(app, &rec, &request.0, id, 0)
            };

            SESSION.with(|s| {
                *s.borrow_mut() = Some(Session {
                    id,
                    recognizer: rec,
                    contextual: contextual.to_vec(),
                    engine,
                    request: slot,
                    task,
                    segment: 0,
                    segment_started: Instant::now(),
                    quick_segments: 0,
                    heard: String::new(),
                    capturing: true,
                    observer,
                    recording,
                    ahead: Some(ahead),
                    context,
                })
            });
            Ok((id, mic))
        }
    }

    /// Main thread. Point the engine's input at the microphone dictation
    /// should use (`dictation_mic`): the built-in mic instead of a Bluetooth
    /// headset's, so music doesn't drop to call quality and capture isn't cut
    /// off by the headset switching profiles.
    unsafe fn choose_microphone(input: *mut AnyObject) -> Option<String> {
        let Some(choice) = crate::commands::dictation_mic::core_audio::pick() else {
            tracing::warn!("[Dictation] no default microphone");
            return None;
        };
        if let Some(device) = choice.device {
            let unit: *mut std::ffi::c_void = msg_send![input, audioUnit];
            let set = crate::commands::dictation_mic::core_audio::set_device(unit, device);
            tracing::info!(
                mic = %choice.name,
                avoided_bluetooth = choice.avoided_bluetooth,
                set,
                "[Dictation] microphone"
            );
        } else {
            tracing::info!(mic = %choice.name, transport = ?choice.transport, "[Dictation] microphone");
        }
        Some(choice.name).filter(|n| !n.trim().is_empty())
    }

    /// Main thread. Install the tap on the input's current format and start
    /// the engine. Also used to recover after a route change, so it removes
    /// any old tap first. Returns the input's sample rate.
    unsafe fn start_capture(
        app: &AppHandle,
        engine: &AnyObject,
        slot: &RequestSlot,
        recording: &Recording,
        id: u64,
    ) -> Result<f64, String> {
        let input: *mut AnyObject = msg_send![engine, inputNode];
        if input.is_null() {
            return Err("No microphone found.".into());
        }
        let _: () = msg_send![input, removeTapOnBus: 0usize];
        let format: *mut AnyObject = msg_send![input, outputFormatForBus: 0usize];
        let sample_rate: f64 = if format.is_null() {
            0.0
        } else {
            msg_send![format, sampleRate]
        };
        if sample_rate <= 0.0 {
            return Err("No microphone found.".into());
        }

        // Audio I/O thread. Feeds the recognizer and reports loudness.
        let tap_request = Arc::clone(slot);
        let tap_recording = Arc::clone(recording);
        let max_samples = (crate::voice::MAX_SECONDS * crate::voice::pcm::RATE as f32) as usize;
        let tap_app = app.clone();
        let frames_per_level = (sample_rate / LEVELS_PER_SECOND) as u64;
        let frames = Cell::new(0u64);
        let peak = Cell::new(0f32);
        let tap = block2::RcBlock::new(move |buffer: *mut AnyObject, _when: *mut AnyObject| {
            if buffer.is_null() {
                return;
            }
            let _ = catch_unwind(AssertUnwindSafe(|| {
                objc2::rc::autoreleasepool(|_| {
                    if let Ok(request) = tap_request.lock() {
                        let _: () = msg_send![&*request.0, appendAudioPCMBuffer: buffer];
                    }
                    let len: u32 = msg_send![buffer, frameLength];
                    let channels: *const *const f32 = msg_send![buffer, floatChannelData];
                    if channels.is_null() || len == 0 {
                        return;
                    }
                    let samples = std::slice::from_raw_parts(*channels, len as usize);
                    if let Ok(mut heard) = tap_recording.lock() {
                        if heard.len() < max_samples {
                            heard.extend(crate::voice::pcm::to_16k(samples, sample_rate as u32));
                        }
                    }
                    let rms = (samples.iter().map(|s| s * s).sum::<f32>() / len as f32).sqrt();
                    peak.set(peak.get().max(level_from_rms(rms)));
                    frames.set(frames.get() + len as u64);
                    if frames.get() >= frames_per_level {
                        emit(
                            &tap_app,
                            DictationEvent::Level {
                                session: id,
                                level: peak.get(),
                            },
                        );
                        frames.set(0);
                        peak.set(0.0);
                    }
                });
            }));
        });
        let _: () = msg_send![
            input,
            installTapOnBus: 0usize,
            bufferSize: 1024u32,
            format: format,
            block: &*tap
        ];
        let _: () = msg_send![engine, prepare];
        let mut err: *mut AnyObject = std::ptr::null_mut();
        let started: bool = msg_send![engine, startAndReturnError: &mut err];
        if !started {
            let _: () = msg_send![input, removeTapOnBus: 0usize];
            let desc = if err.is_null() {
                None
            } else {
                ns_to_string(msg_send![err, localizedDescription])
            };
            return Err(desc.unwrap_or_else(|| "The microphone couldn't start.".into()));
        }
        Ok(sample_rate)
    }

    /// Main thread. When the audio route changes under a running session
    /// (headphones plugged in or out, a Bluetooth headset switching
    /// profiles), AVAudioEngine stops itself. Restart capture on the new
    /// route so the session keeps hearing instead of going silent.
    unsafe fn watch_route_changes(
        app: &AppHandle,
        engine: &AnyObject,
        id: u64,
    ) -> Option<Retained<AnyObject>> {
        let center: *mut AnyObject = msg_send![class!(NSNotificationCenter), defaultCenter];
        let queue: *mut AnyObject = msg_send![class!(NSOperationQueue), mainQueue];
        let name = NSString::from_str("AVAudioEngineConfigurationChangeNotification");
        let handler_app = app.clone();
        let block = block2::RcBlock::new(move |_note: *mut AnyObject| {
            let _ = catch_unwind(AssertUnwindSafe(|| {
                SESSION.with(|s| {
                    let mut s = s.borrow_mut();
                    let Some(session) = s.as_mut().filter(|c| c.id == id && c.capturing) else {
                        return;
                    };
                    let engine = Retained::clone(&session.engine);
                    let slot = Arc::clone(&session.request);
                    let recording = Arc::clone(&session.recording);
                    match start_capture(&handler_app, &engine, &slot, &recording, id) {
                        Ok(rate) => tracing::info!(session = id, rate, "[Dictation] route changed; listening again"),
                        Err(error) => {
                            tracing::warn!(session = id, %error, "[Dictation] route changed; couldn't restart");
                            emit(&handler_app, DictationEvent::Error { session: id, message: error });
                        }
                    }
                });
            }));
        });
        let observer: *mut AnyObject = msg_send![
            center,
            addObserverForName: &*name,
            object: engine,
            queue: queue,
            usingBlock: &*block
        ];
        Retained::retain(observer)
    }

    /// `kAFAssistantErrorDomain` 1110 is "no speech detected"; 216 and
    /// `kLSRErrorDomain` 301 are our own cancel/stop. None is worth showing.
    fn is_benign(code: isize) -> bool {
        matches!(code, 1110 | 216 | 301 | 203)
    }

    /// Main thread (the recognizer's queue).
    fn on_result(
        app: &AppHandle,
        id: u64,
        segment: u64,
        result: *mut AnyObject,
        error: *mut AnyObject,
    ) {
        let current = SESSION.with(|s| {
            s.try_borrow()
                .ok()
                .and_then(|s| s.as_ref().map(|s| (s.id, s.segment)))
        });
        if current != Some((id, segment)) {
            return;
        }
        let mut done = false;
        let mut failed = false;
        unsafe {
            if !result.is_null() {
                let best: *mut AnyObject = msg_send![result, bestTranscription];
                let text = if best.is_null() {
                    None
                } else {
                    ns_to_string(msg_send![best, formattedString])
                }
                .unwrap_or_default();
                let is_final: bool = msg_send![result, isFinal];
                let text = SESSION.with(|s| {
                    let mut s = s.borrow_mut();
                    let Some(s) = s.as_mut() else { return text };
                    if is_final {
                        final_text(&text, &std::mem::take(&mut s.heard))
                    } else {
                        s.heard = text.clone();
                        text
                    }
                });
                if is_final {
                    emit(app, DictationEvent::Final { session: id, text });
                    done = true;
                } else {
                    emit(app, DictationEvent::Partial { session: id, text });
                }
            }
            if !error.is_null() {
                let code: isize = msg_send![error, code];
                if !is_benign(code) {
                    let message = ns_to_string(msg_send![error, localizedDescription])
                        .unwrap_or_else(|| "Dictation stopped unexpectedly.".into());
                    tracing::warn!(code, %message, "Dictation error");
                    failed = true;
                    emit(
                        app,
                        DictationEvent::Error {
                            session: id,
                            message,
                        },
                    );
                }
                done = true;
            }
        }
        if !done {
            return;
        }
        let Some(mut session) = SESSION.with(|s| s.borrow_mut().take()) else {
            return;
        };
        // Ended on an error or a pause before saying final: keep what was heard.
        let heard = std::mem::take(&mut session.heard);
        if !heard.is_empty() {
            emit(
                app,
                DictationEvent::Final {
                    session: id,
                    text: heard,
                },
            );
        }
        // The task ended by itself while the user is still talking: carry on.
        if session.capturing && !failed && next_segment(app, &mut session) {
            SESSION.with(|s| *s.borrow_mut() = Some(session));
        } else {
            teardown(app, session, End::Done);
        }
    }

    /// Main thread. Swaps in a fresh request and task under the running
    /// microphone. False if it couldn't, or if segments keep ending at once.
    fn next_segment(app: &AppHandle, session: &mut Session) -> bool {
        if session.segment_started.elapsed() < QUICK_SEGMENT {
            session.quick_segments += 1;
            if session.quick_segments >= MAX_QUICK_SEGMENTS {
                tracing::warn!("Dictation segments keep ending immediately; stopping");
                return false;
            }
        } else {
            session.quick_segments = 0;
        }
        let request = match new_request(&session.recognizer, &session.contextual) {
            Ok(request) => request,
            Err(error) => {
                tracing::warn!(%error, "Couldn't continue dictation");
                return false;
            }
        };
        session.segment += 1;
        session.segment_started = Instant::now();
        session.task = new_task(
            app,
            &session.recognizer,
            &request,
            session.id,
            session.segment,
        );
        match session.request.lock() {
            Ok(mut slot) => *slot = SharedRequest(request),
            Err(_) => return false,
        }
        session.task.is_some()
    }

    unsafe fn stop_capture(session: &mut Session) {
        if !session.capturing {
            return;
        }
        session.capturing = false;
        let _: () = msg_send![&*session.engine, stop];
        let input: *mut AnyObject = msg_send![&*session.engine, inputNode];
        if !input.is_null() {
            let _: () = msg_send![input, removeTapOnBus: 0usize];
        }
        if let Ok(request) = session.request.lock() {
            let _: () = msg_send![&*request.0, endAudio];
        }
    }

    /// Main thread. The session must already be out of `SESSION`, because
    /// `cancel` can call the result handler re-entrantly.
    fn teardown(app: &AppHandle, mut session: Session, end: End) {
        let cancelled = end == End::Cancelled;
        unsafe {
            if let Some(observer) = session.observer.take() {
                let center: *mut AnyObject = msg_send![class!(NSNotificationCenter), defaultCenter];
                let _: () = msg_send![center, removeObserver: &*observer];
            }
            stop_capture(&mut session);
            tracing::info!(session = session.id, cancelled, "[Dictation] ended");
            if end != End::Done {
                if let Some(task) = &session.task {
                    let _: () = msg_send![&**task, cancel];
                }
            }
        }
        if cancelled {
            emit(
                app,
                DictationEvent::Ended {
                    session: session.id,
                    cancelled,
                },
            );
            return;
        }
        let heard =
            std::mem::take(&mut *session.recording.lock().unwrap_or_else(|e| e.into_inner()));
        finish_listening(
            app,
            session.id,
            heard,
            std::mem::take(&mut session.contextual),
            session.context.take(),
            session.ahead.take(),
        );
    }

    fn on_main(
        app: &AppHandle,
        f: impl FnOnce(&AppHandle) + Send + 'static,
    ) -> Result<(), CommandError> {
        let main_app = app.clone();
        app.run_on_main_thread(move || {
            let _ = catch_unwind(AssertUnwindSafe(|| f(&main_app)));
        })
        .map_err(|e| CommandError::from(format!("Dictation: {e}")))
    }

    pub fn stop(app: AppHandle, session: u64) -> Result<(), CommandError> {
        on_main(&app, move |app| {
            SESSION.with(|s| {
                if let Some(current) = s.borrow_mut().as_mut().filter(|c| c.id == session) {
                    unsafe { stop_capture(current) };
                }
            });
            // The final result normally lands well inside this.
            let timeout_app = app.clone();
            tauri::async_runtime::spawn(async move {
                tokio::time::sleep(FINISH_TIMEOUT).await;
                let _ = finish_late(timeout_app, session);
            });
        })
    }

    pub fn cancel(app: AppHandle, session: u64) -> Result<(), CommandError> {
        on_main(&app, move |app| {
            let taken = SESSION.with(|s| {
                let mut s = s.borrow_mut();
                if s.as_ref().map(|c| c.id) == Some(session) {
                    s.take()
                } else {
                    None
                }
            });
            match taken {
                Some(current) => teardown(app, current, End::Cancelled),
                None => {
                    cancel_improving(app, session);
                }
            }
        })
    }

    /// Stopped, and Apple's final words never came: end on what was heard.
    fn finish_late(app: AppHandle, session: u64) -> Result<(), CommandError> {
        on_main(&app, move |app| {
            let taken = SESSION.with(|s| {
                let mut s = s.borrow_mut();
                if s.as_ref().map(|c| c.id) == Some(session) {
                    s.take()
                } else {
                    None
                }
            });
            if let Some(current) = taken {
                teardown(app, current, End::Late);
            }
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_short_or_empty_final_keeps_the_sentence_heard() {
        let heard = "Book a table for four at eight tonight";
        // Empty after a pause: the partial stands.
        assert_eq!(final_text("", heard), heard);
        // Only its last words: the partial stands.
        assert_eq!(final_text("eight tonight", heard), heard);
        // A whole final, even reworded or repunctuated, is what was said.
        assert_eq!(
            final_text("Book a table for four at 8 tonight.", heard),
            "Book a table for four at 8 tonight."
        );
        assert_eq!(final_text("Hello", ""), "Hello");
    }

    #[test]
    fn level_maps_decibels_to_unit_range() {
        assert_eq!(level_from_rms(0.0), 0.0);
        assert_eq!(level_from_rms(f32::NAN), 0.0);
        assert_eq!(level_from_rms(1.0), 1.0);
        assert!((level_from_rms(0.01) - 0.2).abs() < 0.01); // -40 dB
        assert_eq!(level_from_rms(0.000_01), 0.0); // -100 dB clamps
    }

    #[test]
    fn contextual_strings_are_trimmed_deduped_and_bounded() {
        let long = "x".repeat(65);
        let cleaned = clean_contextual_strings(vec![
            " Chief of Staff ".into(),
            "Chief of Staff".into(),
            "".into(),
            long,
            "Acme Site".into(),
        ]);
        assert_eq!(cleaned, vec!["Chief of Staff", "Acme Site"]);
        let many = (0..150).map(|i| format!("agent {i}")).collect();
        assert_eq!(clean_contextual_strings(many).len(), 100);
    }

    #[test]
    fn events_serialize_with_kind_tag() {
        let json = serde_json::to_value(DictationEvent::Partial {
            session: 3,
            text: "hi".into(),
        })
        .unwrap();
        assert_eq!(json["kind"], "partial");
        assert_eq!(json["session"], 3);
        let start = serde_json::to_value(DictationStart::Blocked {
            reason: DictationBlock::SpeechRecognition,
        })
        .unwrap();
        assert_eq!(start["status"], "blocked");
        assert_eq!(start["reason"], "speechRecognition");
    }
}

//! Dictation that gets the words right, on every computer.
//!
//! What was heard is written out again when the person stops talking, by
//! Whisper (large-v3-turbo, through whisper.cpp) on this computer, with the
//! team's names as its hint, then given one short pass by a small model that
//! knows those names and the conversation, to fix only what was misheard.
//! Same on macOS, Windows and Linux; the phone sends its recording here.
//!
//! - [`model`]: the one-time download of the Whisper model (574 MB), checked
//!   against its SHA-256 before it is used.
//! - [`pcm`]: audio in: resampling to 16 kHz, and the phone's WAV.
//! - [`transcribe`]: Whisper itself.
//! - [`tidy`]: the names pass (Claude Code's Haiku, no tools, nothing of the
//!   user's setup); skipped, never guessed, when it can't run.
//! - `capture` (Windows and Linux): the microphone. macOS records from the
//!   same AVAudioEngine tap that feeds Apple's live words (commands/dictation.rs).
//!
//! Nothing here leaves the computer except the names pass, which goes to the
//! engine the user already runs their agents on.

pub mod ahead;
pub mod model;
pub mod pcm;
pub mod tidy;
pub mod transcribe;
pub mod words;

use std::future::Future;
use std::time::Duration;
use tokio::time::Instant;

#[cfg(not(target_os = "macos"))]
pub mod capture;

/// Below this much speech there is nothing worth writing out again (and
/// Whisper invents words in near silence).
pub const MIN_SECONDS: f32 = 0.4;
/// Whisper's own limit per call is 30 s windows; it walks longer audio
/// itself. Past this a dictation is cut, so one can't hold the computer.
pub const MAX_SECONDS: f32 = 10.0 * 60.0;

/// What a finished dictation became.
#[derive(Debug, Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Improved {
    /// The words to put in the message box.
    pub text: String,
    /// Whisper's words before the names pass (what Undo puts back when there
    /// was no live transcript to go back to).
    pub raw: String,
    /// The names pass ran and changed something.
    pub tidied: bool,
}

/// Under this long left before the answer is due, the names pass isn't
/// started: the words as heard go back in time instead (issue #74).
pub const NAMES_PASS_LEAST: Duration = Duration::from_secs(2);

/// Load Whisper now, in the background, when the model is on this computer:
/// someone has started talking, or opened a chat on the phone.
pub fn warm_up() {
    if let Some(path) = model::ready_path() {
        transcribe::warm(path);
    }
}

/// [`warm_up`] for a chat opened on the phone: only when someone dictated
/// in the last day. Opening chats used to keep the ~0.8 GB model loaded all
/// day for people who never dictate (CTO review 2026-11-14); a dictation
/// still loads it, and anyone who dictates gets it warm as before.
pub fn warm_up_for_chat() {
    if transcribe::dictated_within(std::time::Duration::from_secs(24 * 60 * 60)) {
        warm_up();
    }
}

/// Write out 16 kHz mono audio again and tidy it, answered by `due` when
/// someone is waiting on it (the phone). `None` when the model isn't here
/// yet, there was too little sound, or Whisper failed: the caller keeps what
/// it had.
pub async fn improve(
    samples_16k: Vec<f32>,
    vocabulary: Vec<String>,
    context: Option<String>,
    due: Option<Instant>,
) -> Option<Improved> {
    improve_rest(String::new(), samples_16k, vocabulary, context, due).await
}

/// The names pass, within what is left before `due`: not started with under
/// [`NAMES_PASS_LEAST`] to go, cut off at `due` otherwise. `None` (the words
/// as Whisper heard them) either way, so the answer is in time with them
/// rather than late with nothing: a phone told "busy" drops the whole
/// dictation. Without a `due`, the pass takes its own time (12 s at most).
pub async fn names_pass_in_time<F>(due: Option<Instant>, pass: impl FnOnce() -> F) -> Option<String>
where
    F: Future<Output = Option<String>>,
{
    let Some(due) = due else {
        return pass().await;
    };
    let left = due.saturating_duration_since(Instant::now());
    if left < NAMES_PASS_LEAST {
        tracing::info!(
            left_ms = left.as_millis() as u64,
            "[Dictation] no time left for the names pass"
        );
        return None;
    }
    match tokio::time::timeout(left, pass()).await {
        Ok(tidied) => tidied,
        Err(_) => {
            tracing::info!("[Dictation] the names pass ran out of time");
            None
        }
    }
}

/// [`improve`] for a dictation partly written out already ([`ahead`]):
/// `said` is those words, `rest` the audio after them.
pub async fn improve_rest(
    said: String,
    rest: Vec<f32>,
    vocabulary: Vec<String>,
    context: Option<String>,
    due: Option<Instant>,
) -> Option<Improved> {
    let rest_worth = pcm::worth_transcribing(&rest);
    if !rest_worth && said.trim().is_empty() {
        return None;
    }
    let path = model::ready_path()?;
    // Your own words first (typed in, or learned from your fixes), then the
    // app's name, then the team's.
    let yours = tokio::task::spawn_blocking(words::load)
        .await
        .unwrap_or_default();
    let vocabulary = words::with_yours(&yours, vocabulary);
    let fixes = yours.fix_lines();
    let names = vocabulary.clone();
    let started = std::time::Instant::now();
    let rest_said = if rest_worth {
        tokio::task::spawn_blocking(move || transcribe::transcribe(&path, &rest, &names))
            .await
            .ok()?
            .map_err(|error| tracing::warn!(%error, "[Dictation] Whisper failed"))
            .ok()?
    } else {
        String::new()
    };
    let heard_ms = started.elapsed().as_millis();
    let raw = ahead::join(&[said, rest_said]);
    if raw.trim().is_empty() {
        return None;
    }
    let tidied = names_pass_in_time(due, || {
        tidy::tidy(&raw, &vocabulary, &fixes, context.as_deref())
    })
    .await;
    tracing::info!(
        heard_ms,
        total_ms = started.elapsed().as_millis() as u64,
        tidied = tidied.is_some(),
        "[Dictation] written out again"
    );
    Some(match tidied {
        Some(text) if text != raw => Improved {
            text,
            raw,
            tidied: true,
        },
        _ => Improved {
            text: raw.clone(),
            raw,
            tidied: false,
        },
    })
}

#[cfg(test)]
mod in_time_tests {
    use super::*;
    use std::sync::atomic::{AtomicBool, Ordering};

    /// Issue #74: Whisper used the time up. With under two seconds to go the
    /// pass isn't started, and the words as heard go back.
    #[tokio::test]
    async fn a_names_pass_with_no_time_left_isnt_started() {
        let started = AtomicBool::new(false);
        let due = Instant::now() + Duration::from_secs(1);
        let tidied = names_pass_in_time(Some(due), || async {
            started.store(true, Ordering::SeqCst);
            Some("Tidied".to_string())
        })
        .await;
        assert_eq!(tidied, None);
        assert!(!started.load(Ordering::SeqCst), "started with 1 s to go");
    }

    /// A pass that would take its full 12 s is cut off when the answer is
    /// due, not after it.
    #[tokio::test]
    async fn a_slow_names_pass_is_cut_off_when_the_answer_is_due() {
        let begun = Instant::now();
        let due = begun + NAMES_PASS_LEAST + Duration::from_millis(200);
        let tidied = names_pass_in_time(Some(due), || async {
            tokio::time::sleep(Duration::from_secs(12)).await;
            Some("Tidied".to_string())
        })
        .await;
        assert_eq!(tidied, None);
        assert!(
            begun.elapsed() < Duration::from_secs(5),
            "{:?}",
            begun.elapsed()
        );
    }

    /// In time, and with no one waiting (the desk), the pass's words count.
    #[tokio::test]
    async fn a_names_pass_in_time_or_unhurried_is_taken() {
        let due = Instant::now() + Duration::from_secs(10);
        let quick = names_pass_in_time(Some(due), || async {
            tokio::time::sleep(Duration::from_millis(50)).await;
            Some("Tidied".to_string())
        });
        assert_eq!(quick.await.as_deref(), Some("Tidied"));
        let unhurried = names_pass_in_time(None, || async {
            tokio::time::sleep(Duration::from_millis(50)).await;
            Some("Tidied".to_string())
        });
        assert_eq!(unhurried.await.as_deref(), Some("Tidied"));
    }
}

#[cfg(test)]
mod tests {
    /// The real thing, on this computer's model: `MOGBOT_DICTATION_WAV=<file>
    /// cargo test voice::tests::writes_out_a_recording -- --ignored --nocapture`.
    #[tokio::test]
    #[ignore = "needs the downloaded model and a recording"]
    async fn writes_out_a_recording() {
        let path = std::env::var("MOGBOT_DICTATION_WAV").expect("MOGBOT_DICTATION_WAV");
        let samples = super::pcm::parse_wav(&std::fs::read(path).unwrap()).unwrap();
        let names: Vec<String> = [
            "Lobeva Site",
            "Mogbot Builder",
            "Maverick Rock",
            "Tailscale",
            "Mogbot",
        ]
        .iter()
        .map(|s| s.to_string())
        .collect();
        let started = std::time::Instant::now();
        let out = super::improve(samples, names, None, None)
            .await
            .expect("words");
        println!("{:?} in {:?}", out, started.elapsed());
        assert!(!out.text.is_empty());
    }

    /// Whisper alone, by beams: `MOGBOT_DICTATION_WAV=<file> cargo test
    /// voice::tests::whisper_by_beams -- --ignored --nocapture`.
    #[test]
    #[ignore]
    fn whisper_by_beams() {
        let path = std::env::var("MOGBOT_DICTATION_WAV").expect("MOGBOT_DICTATION_WAV");
        let samples = super::pcm::parse_wav(&std::fs::read(path).unwrap()).unwrap();
        let model = super::model::ready_path().expect("model");
        let names = vec!["Mogbot".to_string(), "Mogbot Builder".to_string()];
        let _ = super::transcribe::transcribe_with(&model, &samples, &names, 1);
        for beams in [5, 2, 1, 5, 2, 1] {
            let t = std::time::Instant::now();
            let out = super::transcribe::transcribe_with(&model, &samples, &names, beams).unwrap();
            println!("beams {beams}: {:?} {out}", t.elapsed());
        }
    }
}

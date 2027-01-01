//! A turn's retries run one after another, never nested: an attempt's poll
//! frame is over half a MiB in a debug build, and two of them on one 2 MiB
//! tokio worker stack overflowed a "say hi" on a real agents folder whose
//! engine session was gone (the fresh-session retry).

use super::*;
use std::sync::atomic::{AtomicUsize, Ordering};

/// Stands in for an attempt's poll frame (587 KB measured in a debug
/// build): one fits a 2 MiB stack, two nested don't.
const ATTEMPT_FRAME: usize = 1_100 * 1024;

/// On a thread with tokio's default worker stack (2 MiB).
fn on_a_worker_stack<T: Send + 'static>(f: impl FnOnce() -> T + Send + 'static) -> T {
    std::thread::Builder::new()
        .stack_size(2 * 1024 * 1024)
        .spawn(f)
        .unwrap()
        .join()
        .unwrap()
}

#[test]
fn retries_run_one_after_another_on_a_worker_sized_stack() {
    let (ended, prompts) = on_a_worker_stack(|| {
        let rt = tokio::runtime::Builder::new_current_thread()
            .build()
            .unwrap();
        let calls = AtomicUsize::new(0);
        let seen = std::sync::Mutex::new(Vec::new());
        let ended = rt.block_on(attempts("say hi".into(), true, |prompt, fresh| {
            let n = calls.fetch_add(1, Ordering::SeqCst);
            seen.lock().unwrap().push((prompt.clone(), fresh));
            async move {
                // A big local in the attempt's own poll frame, as run_attempt has.
                {
                    let mut frame = std::mem::MaybeUninit::<[u8; ATTEMPT_FRAME]>::uninit();
                    std::hint::black_box(&mut frame);
                }
                tokio::task::yield_now().await;
                Ok(if n < 3 {
                    Attempt::Again(format!("{prompt}+recap"))
                } else {
                    Attempt::Ended(Ended::Finished)
                })
            }
        }));
        (ended.unwrap(), seen.into_inner().unwrap())
    });
    assert_eq!(ended, Ended::Finished);
    assert_eq!(
        prompts,
        vec![
            ("say hi".to_string(), true),
            ("say hi+recap".to_string(), false),
            ("say hi+recap+recap".to_string(), false),
            ("say hi+recap+recap+recap".to_string(), false),
        ]
    );
}

#[test]
fn an_error_ends_the_attempts() {
    let rt = tokio::runtime::Builder::new_current_thread()
        .build()
        .unwrap();
    let r = rt.block_on(attempts("x".into(), true, |_, _| async {
        Err::<Attempt, _>(CommandError::expected("no"))
    }));
    assert!(r.is_err());
}

/// The overflow came from the attempt calling `run_turn` from inside itself.
#[test]
fn an_attempt_never_runs_a_turn_from_inside_itself() {
    let src = include_str!("turn.rs");
    let start = src.find("async fn run_attempt(").unwrap() + "async fn run_attempt(".len();
    let body = &src[start..];
    let body = &body[..body.find("\n}\n").unwrap()];
    for call in ["run_turn(", "run_attempt(", "Box::pin("] {
        assert!(
            !body.contains(call),
            "run_attempt calls {call}: a retry nested in the attempt that asked for it"
        );
    }
}

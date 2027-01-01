//! The switchboard: one agent asking another (`message_agent`) and waiting
//! for the answer, the way an engine waits for its own helper.
//!
//! The teammate runs as itself (its own session, logins, memory, project and
//! engine). The asker's tool call waits on the end of the teammate's turn
//! that answers it ([`answer`], called from `after_turn::return_results`,
//! which runs however that turn ends) for at most [`window`]. The reply is
//! the tool's result, in the same turn: no answer turn, no "[nothing new]".
//!
//! Past the window, or when the user writes to the asker meanwhile
//! ([`cancel_for`]), the call returns saying who is still on it, the
//! hand-off is written down (`handoffs`), and the teammate's answer starts
//! one asker turn when it lands, marked as work for the user.
//!
//! Refused at once, in the live turn: a call that would wait on itself (the
//! teammate is waiting, directly or through others, on the asker), and a
//! chain of waiting agents deeper than [`MAX_DEPTH`]. The edges are only the
//! calls waiting now, in memory: a restart leaves none, and what was asked
//! carries on through the inbox and `handoffs.jsonl`.

use crate::agents::store::AgentRef;
use std::collections::HashMap;
use std::sync::{Arc, LazyLock, Mutex};
use std::time::Duration;
use tokio::sync::{oneshot, Notify};

/// How long a call waits: the approval cards' budget, under every engine's
/// own tool timeout (Claude Code's is raised by `MCP_TOOL_TIMEOUT`; Codex and
/// OpenCode allow 300s and more).
pub const WINDOW: Duration = Duration::from_secs(240);

/// How many agents may wait on each other in one chain: A waits on B waits on
/// C waits on D. A fourth would wait on the third, and so on.
pub const MAX_DEPTH: usize = 3;

/// The window, or `AGENTS_CALL_WINDOW_SECS` (the rig shortens it so a job
/// past the window doesn't take four real minutes; 5 to 240 only, so it can
/// never be made longer than the engines' tool timeouts).
pub fn window() -> Duration {
    std::env::var("AGENTS_CALL_WINDOW_SECS")
        .ok()
        .and_then(|s| s.trim().parse::<u64>().ok())
        .map(|s| Duration::from_secs(s.clamp(5, WINDOW.as_secs())))
        .unwrap_or(WINDOW)
}

struct Call {
    asker: String,
    target: String,
    /// Taken by the answer; gone when the asker stopped waiting.
    tx: Option<oneshot::Sender<String>>,
    cancel: Arc<Notify>,
    /// Why `cancel` fired: the teammate put the ask off to answer its user
    /// first ([`put_off`]), rather than the asker's user writing.
    put_off: bool,
}

static CALLS: LazyLock<Mutex<HashMap<String, Call>>> = LazyLock::new(Default::default);

fn calls() -> std::sync::MutexGuard<'static, HashMap<String, Call>> {
    CALLS.lock().unwrap_or_else(|e| e.into_inner())
}

/// Why a call is refused before anything is sent.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Refusal {
    /// The teammate is itself waiting on the asker's answer.
    WaitsOnYou,
    /// The teammate is waiting, through others, on the asker.
    Cycle,
    /// The chain of waiting agents is already [`MAX_DEPTH`] deep.
    TooDeep,
}

/// The edges now: who waits on whom (asker → target), one per call.
fn edges(map: &HashMap<String, Call>) -> Vec<(String, String)> {
    map.values()
        .filter(|c| c.tx.is_some())
        .map(|c| (c.asker.clone(), c.target.clone()))
        .collect()
}

/// Whether `from` waits, directly or through others, on `to`.
fn reaches(edges: &[(String, String)], from: &str, to: &str) -> bool {
    let mut seen: Vec<&str> = Vec::new();
    let mut stack = vec![from];
    while let Some(at) = stack.pop() {
        if at == to {
            return true;
        }
        if seen.contains(&at) {
            continue;
        }
        seen.push(at);
        stack.extend(
            edges
                .iter()
                .filter(|(a, _)| a == at)
                .map(|(_, b)| b.as_str()),
        );
    }
    false
}

/// The longest chain of waiting calls that ends at `agent` (0: nobody waits on it).
fn depth_into(edges: &[(String, String)], agent: &str, guard: usize) -> usize {
    if guard == 0 {
        return 0;
    }
    edges
        .iter()
        .filter(|(_, b)| b == agent)
        .map(|(a, _)| 1 + depth_into(edges, a, guard - 1))
        .max()
        .unwrap_or(0)
}

/// Whether `asker` may wait on `target` now.
pub fn check(asker: &str, target: &str) -> Result<(), Refusal> {
    let map = calls();
    check_edges(&edges(&map), asker, target)
}

fn check_edges(edges: &[(String, String)], asker: &str, target: &str) -> Result<(), Refusal> {
    if edges.iter().any(|(a, b)| a == target && b == asker) {
        return Err(Refusal::WaitsOnYou);
    }
    if reaches(edges, target, asker) {
        return Err(Refusal::Cycle);
    }
    if depth_into(edges, asker, 16) + 1 > MAX_DEPTH {
        return Err(Refusal::TooDeep);
    }
    Ok(())
}

/// The words a refusal is relayed in: the asker must tell the user.
pub fn refusal_text(why: &Refusal, target: &str) -> String {
    match why {
        Refusal::WaitsOnYou => format!(
            "Not sent: {target} is waiting for your answer to what it asked you. Finish your reply: it goes back to {target} by itself."
        ),
        Refusal::Cycle => format!(
            "Not sent: {target} is already waiting, through other agents, on you, so asking it would wait in a circle. Do this part yourself, or tell the user what's blocked."
        ),
        Refusal::TooDeep => format!(
            "Not sent: {MAX_DEPTH} agents are already waiting on each other in this chain, so {target} can't be added to it. Do this part yourself, or tell the user where things stand."
        ),
    }
}

/// A call waiting: held by the asker's tool call. Dropped without an answer
/// (the window passed, the user wrote, the turn was stopped), its hand-off
/// is written down and the teammate's answer comes as a new turn.
pub struct Waiting {
    pub id: String,
    rx: Option<oneshot::Receiver<String>>,
    cancel: Arc<Notify>,
    asker: AgentRef,
    target: AgentRef,
    what: String,
    /// The wait is over and its outcome taken (answered, or written down).
    done: bool,
}

/// Open call `id` (the request's inbox id) from `asker` to `target`, asking `what`.
pub fn open(id: &str, asker: &AgentRef, target: &AgentRef, what: &str) -> Waiting {
    let (tx, rx) = oneshot::channel();
    let cancel = Arc::new(Notify::new());
    calls().insert(
        id.to_string(),
        Call {
            asker: asker.id.clone(),
            target: target.id.clone(),
            tx: Some(tx),
            cancel: cancel.clone(),
            put_off: false,
        },
    );
    Waiting {
        id: id.to_string(),
        rx: Some(rx),
        cancel,
        asker: asker.clone(),
        target: target.clone(),
        what: what.to_string(),
        done: false,
    }
}

/// How a wait ended.
#[derive(Debug, PartialEq, Eq)]
pub enum Outcome {
    Answered(String),
    StillOnIt,
    UserWrote,
    /// The teammate's user wrote to it while it was answering: it answers
    /// them first and this ask waits for a turn of its own after
    /// (`drain::take_batch`).
    PutOff,
}

/// Stop waiting on call `id` without its answer, under the lock an answer
/// is sent under, and write the hand-off down in the same step: an answer
/// sent before this is returned; one sent after finds no call, and the
/// hand-off it settles (`handoffs`) is already on disk. Never both, never
/// neither, and never an answer that finds nothing written down.
fn stop_waiting(
    id: &str,
    rx: Option<&mut oneshot::Receiver<String>>,
    asker: &AgentRef,
    target: &AgentRef,
    what: &str,
) -> Result<String, bool> {
    let mut map = calls();
    let put_off = map.remove(id).is_some_and(|c| c.put_off);
    if let Some(Ok(text)) = rx.map(|rx| rx.try_recv()) {
        return Ok(text);
    }
    super::handoffs::open(id, asker, target, what);
    Err(put_off)
}

impl Waiting {
    /// Wait for the answer, the window, or the user writing to the asker.
    pub async fn wait(&mut self, window: Duration) -> Outcome {
        let Some(rx) = self.rx.as_mut() else {
            return Outcome::StillOnIt;
        };
        let ended = tokio::select! {
            got = &mut *rx => match got {
                Ok(text) => {
                    self.done = true;
                    calls().remove(&self.id);
                    return Outcome::Answered(text);
                }
                Err(_) => Outcome::StillOnIt,
            },
            _ = tokio::time::sleep(window) => Outcome::StillOnIt,
            _ = self.cancel.notified() => Outcome::UserWrote,
        };
        self.done = true;
        match stop_waiting(&self.id, Some(rx), &self.asker, &self.target, &self.what) {
            Ok(text) => Outcome::Answered(text),
            Err(true) => Outcome::PutOff,
            Err(false) => ended,
        }
    }
}

impl Drop for Waiting {
    fn drop(&mut self) {
        // Dropped mid-wait (the asker's turn was stopped): nobody waits on
        // this call any more, so it is written down and an answer arriving
        // now goes the background way. The entry stays only as long as the
        // call is live, so the wait graph holds only real waits.
        if !self.done {
            let _ = stop_waiting(
                &self.id,
                self.rx.as_mut(),
                &self.asker,
                &self.target,
                &self.what,
            );
        }
        calls().remove(&self.id);
    }
}

/// The teammate's turn that answered call `id` ended with `text`: hand it to
/// the asker's waiting tool call. False when nobody waits on it any more
/// (the answer must go the background way).
pub fn answer(id: &str, text: &str) -> bool {
    // Sent under the lock, so it can't cross a wait ending (`Waiting::wait`).
    let mut map = calls();
    match map.get_mut(id).and_then(|c| c.tx.take()) {
        Some(tx) => tx.send(text.to_string()).is_ok(),
        None => false,
    }
}

/// Whether call `id` still has a tool call waiting on it.
pub fn live(id: &str) -> bool {
    calls().get(id).is_some_and(|c| c.tx.is_some())
}

/// The user wrote to `asker`: every call it is waiting on stops waiting now
/// (the teammates carry on; their answers come as new turns).
pub fn cancel_for(asker: &str) {
    for c in calls().values().filter(|c| c.asker == asker) {
        c.cancel.notify_one();
    }
}

/// `target`'s user wrote to it while it was answering call `id`: the asker
/// stops waiting now (told the ask was put off, not that its own user
/// wrote), so no wait is left pointing at a turn that is now the user's.
/// False when nobody waits on it any more.
pub fn put_off(id: &str) -> bool {
    let mut map = calls();
    match map.get_mut(id).filter(|c| c.tx.is_some()) {
        Some(c) => {
            c.put_off = true;
            c.cancel.notify_one();
            true
        }
        None => false,
    }
}

/// Whether `agent` is waiting on a teammate's answer now.
pub fn waiting(agent: &str) -> bool {
    calls().values().any(|c| c.asker == agent && c.tx.is_some())
}

/// The lower of two independence levels: what a handed-off job runs at.
pub fn lower(
    a: crate::agents::independence::Level,
    b: crate::agents::independence::Level,
) -> crate::agents::independence::Level {
    use crate::agents::independence::Level;
    let rank = |l: Level| match l {
        Level::Often => 0,
        Level::Judgement => 1,
        Level::GoHard => 2,
        Level::FullSend => 3,
    };
    if rank(a) <= rank(b) {
        a
    } else {
        b
    }
}

/// A waiting call lends its turn slot to the agents it waits on, so waiting
/// agents can never hold every slot while the ones they wait for queue
/// behind them. Given back when the wait ends: forgotten now if a permit is
/// free, else as soon as one is (the total is never raised for good).
pub struct Lent {
    slots: Arc<tokio::sync::Semaphore>,
}

pub fn lend(slots: Arc<tokio::sync::Semaphore>) -> Lent {
    slots.add_permits(1);
    Lent { slots }
}

impl Drop for Lent {
    fn drop(&mut self) {
        if self.slots.forget_permits(1) == 1 {
            return;
        }
        let slots = self.slots.clone();
        tauri::async_runtime::spawn(async move {
            if let Ok(p) = slots.acquire_owned().await {
                p.forget();
            }
        });
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn e(list: &[(&str, &str)]) -> Vec<(String, String)> {
        list.iter()
            .map(|(a, b)| (a.to_string(), b.to_string()))
            .collect()
    }

    #[test]
    fn a_teammate_waiting_on_the_asker_is_refused() {
        assert_eq!(
            check_edges(&e(&[("b", "a")]), "a", "b"),
            Err(Refusal::WaitsOnYou)
        );
        assert_eq!(
            check_edges(&e(&[("b", "c"), ("c", "a")]), "a", "b"),
            Err(Refusal::Cycle)
        );
        assert_eq!(check_edges(&e(&[("b", "c")]), "a", "b"), Ok(()));
    }

    #[test]
    fn a_chain_past_three_is_refused() {
        let chain = e(&[("a", "b"), ("b", "c")]);
        assert_eq!(check_edges(&chain, "c", "d"), Ok(()), "three deep");
        let chain = e(&[("a", "b"), ("b", "c"), ("c", "d")]);
        assert_eq!(check_edges(&chain, "d", "x"), Err(Refusal::TooDeep));
    }

    #[test]
    fn the_lower_level_wins() {
        use crate::agents::independence::Level;
        assert_eq!(lower(Level::FullSend, Level::Often), Level::Often);
        assert_eq!(lower(Level::Judgement, Level::GoHard), Level::Judgement);
    }

    fn r(id: &str) -> AgentRef {
        AgentRef {
            id: id.into(),
            name: id.into(),
        }
    }

    fn open(id: &str, asker: &str, target: &str) -> Waiting {
        super::open(id, &r(asker), &r(target), "the ask")
    }

    /// Hand-offs are written under a scratch root, never the real one.
    #[test]
    fn an_answer_reaches_the_waiting_call_and_a_dropped_wait_goes_background() {
        let _serial = crate::agents::store::tests_lock();
        let dir = tempfile::tempdir().unwrap();
        crate::agents::store::set_root_for_tests(Some(dir.path().to_path_buf()));
        tokio::runtime::Builder::new_current_thread()
            .enable_time()
            .build()
            .unwrap()
            .block_on(waits());
        crate::agents::store::set_root_for_tests(None);
    }

    async fn waits() {
        let mut w = open("call-1", "asker-1", "helper-1");
        assert!(live("call-1"));
        assert!(answer("call-1", "done"));
        assert_eq!(
            w.wait(Duration::from_secs(1)).await,
            Outcome::Answered("done".into())
        );
        drop(w);
        assert!(!live("call-1"));
        assert!(!answer("call-1", "late"), "nobody waits: background");

        let mut w = open("call-2", "asker-2", "helper-2");
        cancel_for("asker-2");
        assert_eq!(w.wait(Duration::from_secs(5)).await, Outcome::UserWrote);
        drop(w);
        let mut w = open("call-3", "asker-3", "helper-3");
        assert_eq!(w.wait(Duration::from_millis(20)).await, Outcome::StillOnIt);

        // The teammate's user wrote to it mid-answer: the asker is told the
        // ask was put off (not that its own user wrote), and no wait is
        // left pointing at the teammate.
        let mut w = open("call-4", "asker-4", "helper-4");
        assert!(put_off("call-4"));
        assert_eq!(w.wait(Duration::from_secs(5)).await, Outcome::PutOff);
        assert!(!waiting("asker-4"));
        assert!(!put_off("call-4"), "nobody waits any more");
    }

    #[test]
    fn a_lent_slot_is_given_back() {
        let s = Arc::new(tokio::sync::Semaphore::new(2));
        {
            let _l = lend(s.clone());
            assert_eq!(s.available_permits(), 3);
        }
        assert_eq!(s.available_permits(), 2);
    }
}

//! The user's controls over an agent's turns: stop (and what that drops), start fresh, interrupt.

use super::*;

/// Change an agent's settings, for the editor and the Chief's
/// `update_agent` alike. `moves_session` (a new engine or project) is
/// refused while the user drives it, and checked under the inbox lock a
/// take-over is claimed under, so the two can't interleave. An engine
/// switch also drops a preamble left for the old conversation.
pub fn update_settings<F: FnOnce(&mut store::Agent)>(
    agent_id: &str,
    moves_session: bool,
    change: F,
) -> Result<store::Agent, CommandError> {
    let _ = moves_session;
    let mut runtimes = RUNTIMES.lock().unwrap_or_else(|e| e.into_inner());
    let mut switched = false;
    let updated = store::update(agent_id, |a| {
        let before = a.engine;
        change(a);
        switched = a.engine != before;
    })?;
    if switched {
        if let Some(r) = runtimes.get_mut(agent_id) {
            r.interrupted = None;
            r.interrupted_in = None;
        }
    }
    Ok(updated)
}

/// Stop the turn in progress and drop anything queued behind it. Nothing
/// dropped goes unanswered: another agent's request is told it was stopped
/// before it started, and a scheduled run settles as stopped.
pub fn stop(app: &AppHandle, agent_id: &str) -> bool {
    let (stopped, dropped) = stop_queue(agent_id, false);
    tell_dropped(app, agent_id, dropped, Dropped::Stopped);
    // Its cards are withdrawn: they wait through a turn ending or a restart
    // (`expiry::verdict`), but never past the user's Stop.
    super::expiry::sweep_agent(app, agent_id, super::expiry::Moment::Stopped);
    stopped
}

/// Pause: stop the turn in progress, but keep what waited behind it. The
/// user's and other agents' queued messages (rooms too) are held, in order,
/// for Resume (`paused`); a queued routine or "When…" run is refused and told
/// so, as a Stop would. Whatever is sent after the pause follows the pause's
/// own rules (`paused::gate`): the user's words run at once, ahead of the held.
pub fn stop_for_pause(app: &AppHandle, agent_id: &str) -> bool {
    let (stopped, refused) = pause_queue(agent_id);
    tell_dropped(app, agent_id, refused, Dropped::Stopped);
    super::expiry::sweep_agent(app, agent_id, super::expiry::Moment::Stopped);
    stopped
}

/// [`stop_for_pause`]'s part under the lock: what was refused, and whether a
/// turn was told to stop. What is kept is written to `held.json` before the
/// queue on disk is emptied, so a crash between the two can only repeat a
/// message, never lose one.
pub(super) fn pause_queue(agent_id: &str) -> (bool, Vec<Inbound>) {
    let mut runtimes = RUNTIMES.lock().unwrap_or_else(|e| e.into_inner());
    let Some(runtime) = runtimes.get_mut(agent_id) else {
        return (false, Vec::new());
    };
    // What the engine already read is part of the turn being stopped: it
    // stays queued only until the turn ends (`steer::finish`), so keeping it
    // would run it twice on Resume.
    let heard = super::steer::heard_ids(runtime);
    let all: Vec<Inbound> = runtime.queue.drain(..).collect();
    let (kept, refused) =
        super::paused::split_queue(all.into_iter().filter(|m| !heard.contains(&m.id)).collect());
    // The queue's copy on disk is emptied only once the held copy is. A
    // failed write leaves what was kept (and only that: not the routines
    // refused, nor what the engine read) in the inbox file instead, so the
    // words survive a quit; the held copy stays in memory and is retried.
    let kept_copy: VecDeque<Inbound> = kept.iter().cloned().collect();
    if super::paused::hold_all(agent_id, kept) {
        save_inbox(agent_id, &runtime.queue);
    } else {
        save_inbox(agent_id, &kept_copy);
    }
    runtime.interrupt = false;
    let stopped = match &runtime.cancel {
        Some(cancel) => {
            update_mark(agent_id, |m| m.stopped = true);
            cancel.notify_one();
            true
        }
        None => false,
    };
    (stopped, refused)
}

/// Stop only what this agent was doing for a room: what was asked of it
/// there and hasn't started is dropped (whoever asked is told), and a turn
/// answering there is stopped. Anything said to it elsewhere stays queued.
pub fn stop_in_room(app: &AppHandle, agent_id: &str, room_id: &str) -> bool {
    let (stopped, dropped) = stop_in_room_queue(agent_id, room_id);
    let any = stopped || !dropped.is_empty();
    tell_dropped(app, agent_id, dropped, Dropped::Stopped);
    any
}

/// [`stop_in_room`]'s part under the lock: whether a turn there was told to
/// stop, and the asks there it dropped (queued or held).
pub(super) fn stop_in_room_queue(agent_id: &str, room_id: &str) -> (bool, Vec<Inbound>) {
    let conversation = rooms::conversation_id(room_id);
    let here = |m: &Inbound| m.conversation.as_deref() == Some(conversation.as_str());
    let mut dropped = super::paused::take_where(agent_id, here);
    let mut runtimes = RUNTIMES.lock().unwrap_or_else(|e| e.into_inner());
    let Some(runtime) = runtimes.get_mut(agent_id) else {
        return (false, dropped);
    };
    let (gone, kept): (VecDeque<Inbound>, VecDeque<Inbound>) = std::mem::take(&mut runtime.queue)
        .into_iter()
        .partition(here);
    runtime.queue = kept;
    if !gone.is_empty() {
        save_inbox(agent_id, &runtime.queue);
    }
    dropped.extend(gone);
    let answering = runtime.running && runtime.conversation.as_deref() == Some(&conversation);
    let stopped = match (answering, &runtime.cancel) {
        (true, Some(cancel)) => {
            update_mark(agent_id, |m| m.stopped = true);
            runtime.interrupt = false;
            cancel.notify_one();
            true
        }
        _ => false,
    };
    (stopped, dropped)
}

/// [`stop`] for an agent about to be deleted: from now on nothing more is
/// queued for it (`admit` refuses), so no turn starts while the delete waits
/// for the dying one. [`undelete`] if the delete then fails.
pub fn stop_for_delete(app: &AppHandle, agent_id: &str) -> bool {
    let (stopped, dropped) = stop_queue(agent_id, true);
    tell_dropped(app, agent_id, dropped, Dropped::Stopped);
    stopped
}

/// The delete [`stop_for_delete`] was for didn't happen: take messages again.
pub fn undelete(agent_id: &str) {
    if let Some(r) = RUNTIMES
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .get_mut(agent_id)
    {
        r.deleting = false;
    }
}

/// [`stop`]'s part under the lock: what it dropped, and whether a turn (or
/// a wait for a slot) was told to stop. `deleting` also closes the queue.
pub(super) fn stop_queue(agent_id: &str, deleting: bool) -> (bool, Vec<Inbound>) {
    let mut runtimes = RUNTIMES.lock().unwrap_or_else(|e| e.into_inner());
    if deleting {
        runtimes.entry(agent_id.to_string()).or_default().deleting = true;
    }
    let Some(runtime) = runtimes.get_mut(agent_id) else {
        return (false, Vec::new());
    };
    let mut dropped: Vec<Inbound> = runtime.queue.drain(..).collect();
    // A plain Stop leaves what a pause held: it waits for Resume, which is
    // the user's way of saying go on. A delete ends the agent: nobody will
    // ever resume it, so those who asked are told.
    if deleting {
        dropped.extend(super::paused::take_all(agent_id));
    }
    save_inbox(agent_id, &runtime.queue);
    runtime.interrupt = false;
    let stopped = match &runtime.cancel {
        Some(cancel) => {
            // Should the app go before the turn ends: never picked up.
            update_mark(agent_id, |m| m.stopped = true);
            cancel.notify_one();
            true
        }
        None => false,
    };
    (stopped, dropped)
}

/// Who is owed word about messages a Stop dropped before they started:
/// each agent that asked (once each, not for its own replies), and each
/// scheduled run.
pub(super) fn dropped_debts(dropped: &[Inbound]) -> (Vec<(AgentRef, u8)>, Vec<String>) {
    let mut askers: Vec<(AgentRef, u8)> = Vec::new();
    for m in dropped {
        if let (From::Agent { sender, hop }, false) = (&m.from, m.reply) {
            if !askers.iter().any(|(a, _)| a.id == sender.id) {
                askers.push((sender.clone(), *hop));
            }
        }
    }
    let tickets = dropped.iter().filter_map(|m| m.ticket.clone()).collect();
    (askers, tickets)
}

/// Why messages left the queue without a turn taking them.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum Dropped {
    /// The user stopped the agent.
    Stopped,
    /// The agent is being deleted.
    Deleting,
    /// Its worker died (a panic) before taking them.
    Failed,
}

pub(super) fn tell_dropped(app: &AppHandle, agent_id: &str, dropped: Vec<Inbound>, why: Dropped) {
    // A room that asked hears it won't be answered, once per room.
    let mut asked_in: Vec<&str> = dropped
        .iter()
        .filter_map(|m| m.room.as_ref().map(|r| r.room_id.as_str()))
        .collect();
    asked_in.dedup();
    for room in asked_in {
        let line = match why {
            Dropped::Stopped => "was stopped before answering.",
            Dropped::Deleting => "is being deleted, so it won't answer.",
            Dropped::Failed => "couldn't start on this: something went wrong running it.",
        };
        rooms::dropped(app, agent_id, room, line);
    }
    let (askers, tickets) = dropped_debts(&dropped);
    if !tickets.is_empty() {
        // A failure settles as the turn's error line says (retried or reported).
        let settle_as = (why != Dropped::Failed).then_some("Stopped");
        super::runs::turn_ended(app, agent_id, &tickets, settle_as, None);
    }
    if askers.is_empty() {
        return;
    }
    let Ok(me) = store::get(agent_id) else { return };
    let text = match why {
        Dropped::Stopped => format!("{} was stopped before it started on your request.", me.name),
        Dropped::Deleting => format!(
            "{} is being deleted, so it won't take your request.",
            me.name
        ),
        Dropped::Failed => format!(
            "{} couldn't start on your request: something went wrong running it.",
            me.name
        ),
    };
    let sender = AgentRef {
        id: me.id.clone(),
        name: me.name.clone(),
    };
    // A call still waited on hears it in the asker's turn (`switchboard`).
    let mut answered: Vec<String> = Vec::new();
    let mut later: Vec<(String, String)> = Vec::new();
    for m in &dropped {
        if let (From::Agent { sender, .. }, false, Some(call)) = (&m.from, m.reply, &m.call) {
            if super::switchboard::answer(call, &text) {
                answered.push(sender.id.clone());
            } else {
                later.push((sender.id.clone(), call.clone()));
            }
        }
    }
    for (to, hop) in askers {
        if answered.contains(&to.id) {
            continue;
        }
        give_answer(app, &to, &sender, text.clone(), hop, false);
    }
    // Settled after it was given, so the asker hears it as its answer.
    for (asker, call) in later {
        super::handoffs::settle(&asker, &call, "stopped");
    }
}

/// After a Stop: wait (at most `bound`) for the agent's worker to finish,
/// so what the dying turn records lands before, say, its folder is deleted.
pub async fn wait_until_idle(agent_id: &str, bound: Duration) -> bool {
    let until = tokio::time::Instant::now() + bound;
    loop {
        if !is_working(agent_id) {
            return true;
        }
        if tokio::time::Instant::now() >= until {
            return false;
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
}

/// The agent is gone: so is what the runner kept for it.
pub fn forget(agent_id: &str) {
    RUNTIMES
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .remove(agent_id);
}

/// The divider a fresh start leaves in the chat.
pub const FRESH_LINE: &str = "Started fresh · memory kept";

/// Start the agent's next turn in a new conversation on the same engine,
/// with its instructions and memory and no recap (`Agent::start_fresh`). The
/// chat stays, with a divider where the new conversation begins.
pub fn start_fresh(app: &AppHandle, agent_id: &str) -> Result<store::Agent, CommandError> {
    let (agent, line) = begin_fresh(agent_id)?;
    announce(app, line, false)?;
    Ok(agent)
}

/// `start_fresh` up to telling the UI: the refusals, the reset and the
/// divider in the log, all while no turn can start. The inbox lock is held
/// from the busy check to the divider, so a message sent meanwhile either
/// started first (and this is refused) or starts after, in the new
/// conversation: never a turn that read the old session and writes it back
/// under a divider saying it's gone. Two at once record one divider.
pub(super) fn begin_fresh(agent_id: &str) -> Result<(store::Agent, AgentMessage), CommandError> {
    begin_fresh_as(agent_id, FRESH_LINE, false)
}

/// [`begin_fresh`] with its divider's words. `worker`: asked by the agent's
/// own worker between turns (a tidy, `tidy`), which is the turn "running":
/// refused instead when anything is queued for it.
pub(super) fn begin_fresh_as(
    agent_id: &str,
    text: &str,
    worker: bool,
) -> Result<(store::Agent, AgentMessage), CommandError> {
    // Read before the inbox lock, which every agent's status waits on. A
    // card is only ever raised by a running turn, which the busy check
    // below refuses, so nothing can slip in between.
    let name = store::get(agent_id)?.name;
    let waiting_on_you = !store::pending_approvals(agent_id)?.is_empty();
    let mut runtimes = RUNTIMES.lock().unwrap_or_else(|e| e.into_inner());
    let mine = runtimes.get(agent_id);
    // A running or waiting turn is in the old conversation, and would record
    // it again when its session is confirmed.
    let busy = if worker {
        mine.is_some_and(|r| !r.queue.is_empty())
    } else {
        mine.is_some_and(|r| r.running || r.queued)
    };
    if busy {
        return Err(CommandError::expected(format!(
            "{name} is working. Start fresh once it's done, or stop it first."
        )));
    }
    // A card still waiting belongs to a turn in the old conversation.
    if waiting_on_you {
        return Err(CommandError::expected(format!(
            "{name} is waiting on your answer to a request. Answer it first, then start fresh."
        )));
    }
    // Another agent working on its request answers into the conversation
    // that asked: starting fresh now, the answer would arrive out of nowhere.
    if let Some(peer) = owes_reply(&runtimes, agent_id) {
        let peer = store::get(&peer).map_or_else(|_| "Another agent".to_string(), |p| p.name);
        return Err(CommandError::expected(format!(
            "{peer} is still working on something {name} asked for. Start fresh once it has answered."
        )));
    }
    let mut had = true;
    let agent = store::update(agent_id, |a| {
        had = a.has_conversation();
        if had {
            a.start_fresh();
        }
    })?;
    if !had {
        return Err(CommandError::expected(format!(
            "{name}'s next message already starts a new conversation."
        )));
    }
    // Whatever the next turn was to be told first (an interruption, a
    // hand-back) was about the conversation just left.
    if let Some(r) = runtimes.get_mut(agent_id) {
        r.interrupted = None;
        r.interrupted_in = None;
        r.nudge = None;
    }
    // Nor does what it read outside.
    super::exposure::forget(agent_id);
    let mut line = new_message(agent_id, MessageKind::Note, text);
    line.fresh = true;
    store::append_message(&line)?;
    drop(runtimes);
    Ok((agent, line))
}

/// The chat's line for "Compact now".
pub const COMPACT_LINE: &str = "Compacting the conversation now";

/// "Compact now": the engine compacts the agent's conversation in a turn of
/// its own, queued like any message (`enqueue_user_in`), so it never runs
/// beside another turn. Claude Code gets `/compact` as the prompt; Codex is
/// asked to compact its thread (`tidy::request_compaction`); OpenCode has no
/// request to make and is refused. Refused while the agent is working.
pub fn compact_now(app: &AppHandle, agent_id: &str) -> Result<(), CommandError> {
    let agent = store::get(agent_id)?;
    if is_working(agent_id) {
        return Err(CommandError::expected(format!(
            "{} is working. Compact once it's done.",
            agent.name
        )));
    }
    if agent.engine == Engine::OpenCode {
        return Err(CommandError::expected(format!(
            "{} runs on OpenCode, which compacts on its own and can't be asked to.",
            agent.name
        )));
    }
    if !agent.has_conversation() {
        return Err(CommandError::expected(format!(
            "{} has no conversation to compact yet.",
            agent.name
        )));
    }
    if agent.engine == Engine::Codex {
        super::super::tidy::request_compaction(agent_id);
    }
    record(app, new_message(agent_id, MessageKind::Note, COMPACT_LINE))?;
    enqueue_user_in(
        app,
        agent_id,
        &uuid::Uuid::new_v4().to_string(),
        super::super::tidy::compact_prompt(),
        None,
        None,
    );
    Ok(())
}

/// Another agent with a request from `agent_id` it hasn't answered yet:
/// working on it (owed), or not started on it (queued).
pub(super) fn owes_reply(runtimes: &HashMap<String, Runtime>, agent_id: &str) -> Option<String> {
    runtimes
        .iter()
        .find_map(|(id, r)| {
            let asked = r.owed.iter().any(|a| a.id == agent_id)
            || r.queue.iter().any(|m| {
                !m.reply && matches!(&m.from, From::Agent { sender, .. } if sender.id == agent_id)
            })
            // Held for a pause is still asked, only waiting for Resume.
            || super::paused::held_any(id, |m| {
                !m.reply && matches!(&m.from, From::Agent { sender, .. } if sender.id == agent_id)
            });
            (id != agent_id && asked).then(|| id.clone())
        })
        // A paused agent that only has its held.json (after a restart) has no
        // runtime to look in.
        .or_else(|| super::paused::holder_of_ask_from(agent_id))
}

/// Stop the turn in progress so what's queued in the agent's own chat runs
/// now, as the next turn, so the message the user interrupted for is the
/// one answered. That turn
/// is told what it was doing when it was cut off, if it was doing it in the
/// same chat. Nothing queued there, nothing to interrupt for: false.
///
/// `message_id` (the desk's Send now on one message) names the message it
/// is for: that chat's waiting messages go first, and a message that no
/// longer waits (read already, gone, never the user's own) stops nothing.
/// `None` (the phone, ⌘↵ from older callers) interrupts for the queue as
/// it stands.
pub fn interrupt(agent_id: &str, message_id: Option<&str>) -> bool {
    let mut runtimes = RUNTIMES.lock().unwrap_or_else(|e| e.into_inner());
    let Some(runtime) = runtimes.get_mut(agent_id) else {
        return false;
    };
    if !runtime.running || runtime.queue.is_empty() {
        return false;
    }
    let Some(cancel) = runtime.cancel.clone() else {
        return false;
    };
    if let Some(id) = message_id {
        if !prioritize_message(runtime, id) {
            return false;
        }
        // Asked for already (a second click): the message is first now, and
        // the turn is told to stop once, not twice.
        if runtime.interrupt {
            save_inbox(agent_id, &runtime.queue);
            return true;
        }
    }
    save_inbox(agent_id, &runtime.queue);
    runtime.interrupt = true;
    cancel.notify_one();
    true
}

/// A stale button must never stop another job. The chosen message and the
/// user's own waiting messages before it in the same chat go to the front,
/// in order; everything else keeps its order behind them.
fn prioritize_message(runtime: &mut Runtime, id: &str) -> bool {
    let direct = |m: &Inbound| {
        matches!(m.from, From::User)
            && m.room.is_none()
            && !m.routine
            && !m.outside
            && m.resume == 0
    };
    let heard = super::steer::heard_ids(runtime);
    let waiting = |m: &Inbound| direct(m) && !heard.contains(&m.id);
    let Some(index) = runtime
        .queue
        .iter()
        .position(|m| !id.is_empty() && m.id == id && waiting(m))
    else {
        return false;
    };
    let place = place_of(runtime.queue[index].conversation.as_deref());
    let (first, rest): (Vec<_>, Vec<_>) = runtime
        .queue
        .drain(..=index)
        .partition(|m| waiting(m) && place_of(m.conversation.as_deref()) == place);
    for message in first.into_iter().chain(rest).rev() {
        runtime.queue.push_front(message);
    }
    true
}

#[cfg(test)]
#[test]
fn send_now_targets_only_waiting_user_messages_in_order() {
    let mut runtime = Runtime::default();
    for (id, chat) in [
        ("other", "b"),
        ("first", "a"),
        ("routine", "a"),
        ("chosen", "a"),
        ("later", "b"),
    ] {
        let mut m = user_inbound(id, id.into(), Some(id.into()));
        m.conversation = Some(chat.into());
        m.routine = id == "routine";
        runtime.queue.push_back(m);
    }
    assert!(!prioritize_message(&mut runtime, "gone"));
    assert!(!prioritize_message(&mut runtime, "routine"));
    assert_eq!(runtime.queue[0].id, "other");
    assert!(prioritize_message(&mut runtime, "chosen"));
    assert_eq!(same_place_prefix(&runtime.queue), 2);
    assert_eq!(
        runtime
            .queue
            .iter()
            .map(|m| m.id.as_str())
            .collect::<Vec<_>>(),
        ["first", "chosen", "other", "routine", "later"]
    );
}

/// The app's own quiet turn (a memory tidy, a compaction) gives way: it is
/// cut off as an interruption, which a quiet turn takes without a line, and
/// the tidy tries again after the next turn. False when the turn in progress
/// isn't the app's own: that one is the user's work, and isn't cut off.
pub fn give_way_if_quiet(agent_id: &str) -> bool {
    if !super::tidy::is_quiet(agent_id) {
        return false;
    }
    let mut runtimes = RUNTIMES.lock().unwrap_or_else(|e| e.into_inner());
    let Some(runtime) = runtimes.get_mut(agent_id) else {
        return false;
    };
    let Some(cancel) = runtime.cancel.clone().filter(|_| runtime.running) else {
        return false;
    };
    runtime.interrupt = true;
    cancel.notify_one();
    true
}

/// Whether the agent is only tidying between turns: its own quiet turn, or
/// the moment between the tidy's two steps (its status still says so).
pub fn only_tidying(agent_id: &str) -> bool {
    if super::tidy::is_quiet(agent_id) {
        return true;
    }
    let runtimes = RUNTIMES.lock().unwrap_or_else(|e| e.into_inner());
    runtimes.get(agent_id).is_some_and(|r| {
        r.running
            && r.status
                .as_ref()
                .and_then(|s| s.activity.as_deref())
                .is_some_and(|a| a == super::tidy::ACTIVITY)
    })
}

/// Keep or Discard while the agent only tidies: the tidy gives way and this
/// waits (at most `bound`) for the turn to end. True once nothing runs.
pub async fn clear_tidy(agent_id: &str, bound: Duration) -> bool {
    let until = tokio::time::Instant::now() + bound;
    loop {
        if !in_turn(agent_id) {
            return true;
        }
        if !only_tidying(agent_id) || tokio::time::Instant::now() >= until {
            return false;
        }
        give_way_if_quiet(agent_id);
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
}

/// Called when a turn's cancel fired: whether it was an interruption, and if
/// so, leave the next turn its preamble.
pub(super) fn take_interrupt(agent_id: &str) -> bool {
    let mut runtimes = RUNTIMES.lock().unwrap_or_else(|e| e.into_inner());
    let Some(runtime) = runtimes.get_mut(agent_id) else {
        return false;
    };
    if !std::mem::take(&mut runtime.interrupt) {
        return false;
    }
    let activity = runtime.status.as_ref().and_then(|s| s.activity.clone());
    let was = runtime.prompt.as_deref().unwrap_or("");
    // A room turn's prompt is what it was asked there, quoted under the
    // app's headers (`rooms::asks`): its note never says the user sent it.
    let in_room = runtime
        .conversation
        .as_deref()
        .and_then(rooms::of_conversation)
        .is_some();
    runtime.interrupted = Some(match in_room {
        true => prompts::interrupted_in_room(was, activity.as_deref()),
        false => prompts::interrupted(was, activity.as_deref()),
    });
    runtime.interrupted_in = place_of(runtime.conversation.as_deref());
    true
}

/// An interruption that came after the turn's reply was complete: nothing
/// was cut off, so the next turn isn't told it was.
pub(super) fn forget_interrupt(agent_id: &str) {
    if let Some(r) = RUNTIMES
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .get_mut(agent_id)
    {
        r.interrupt = false;
    }
}

/// Forget what [`take_interrupt`] left for the next turn.
pub(super) fn clear_interrupted(agent_id: &str) {
    if let Some(r) = RUNTIMES
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .get_mut(agent_id)
    {
        r.interrupted = None;
        r.interrupted_in = None;
    }
}

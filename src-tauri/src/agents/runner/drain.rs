//! The worker: takes the next batch from the inbox (one conversation per turn), runs turns until the queue is empty, and the guards that make a panicking worker say so.

use super::*;

/// What a turn is handed: its batch of messages, composed.
pub(super) struct Batch {
    pub(super) prompt: String,
    pub(super) routine: bool,
    /// A turn picked back up after it was cut off: which pick-up (0: not one).
    pub(super) resume: u8,
    /// The first message's text: what a bound agent's copy is named after.
    pub(super) request: String,
    /// What the user said in the turn's messages (empty when none was the
    /// user's): what the labels-only guard reads.
    pub(super) user_said: String,
    /// The conversation it answers in, when its messages said.
    pub(super) conversation: Option<String>,
    /// Asked in a room: its prompt is the room's, written as the turn starts
    /// (`rooms::prompt`), from who asked and what they said.
    pub(super) room: Option<(super::rooms::RoomRef, Vec<(super::rooms::Asker, String)>)>,
}

/// Said by the user themselves: not a room ask another member made.
fn users_own(m: &Inbound) -> bool {
    matches!(m.from, From::User)
        && m.room
            .as_ref()
            .is_none_or(|r| r.asker == super::rooms::Asker::User)
}

/// Take everything queued as the next turn, or `None` when the queue was
/// emptied meanwhile (a Stop). The turn's mark is written *before* the
/// batch leaves the queue (and `inbox.json`), so there is no moment when a
/// quit would leave neither: the next launch always says the turn didn't
/// finish.
pub(super) fn take_batch(agent_id: &str) -> Option<Batch> {
    let mut runtimes = RUNTIMES.lock().unwrap_or_else(|e| e.into_inner());
    let runtime = runtimes.entry(agent_id.to_string()).or_default();
    if runtime.queue.is_empty() {
        return None;
    }
    // Under the lock, like the inbox write below, so the two land in order
    // and name the same messages.
    // One conversation per turn: what was said in one is never folded into
    // a turn answering another. The rest waits for the next turn, in order.
    let take = same_place_prefix(&runtime.queue);
    // A turn answers the user or a teammate's ask, never both: what it says
    // last goes back to the teammate, so the user's words must never be in
    // it (`one_kind`). What waits goes back to the front, in order.
    let prefix: Vec<Inbound> = runtime.queue.drain(..take).collect();
    let (took, mut wait) = one_kind(agent_id, prefix, runtime.interrupted.is_some());
    // The user's message joins a turn that was answering teammates (it was
    // interrupted for it): the turn is the user's now. Their asks are put
    // back, unanswered, for a turn of their own after this one, and nobody
    // is owed this turn's words; a teammate still waiting is told its ask
    // was put off, so no wait points at a turn that is now the user's.
    let took_over = runtime.interrupted.is_some()
        && took.iter().any(|m| matches!(m.from, From::User))
        && !runtime.asks.is_empty();
    let mut put_off: Vec<String> = Vec::new();
    if took_over {
        let mut back = std::mem::take(&mut runtime.asks);
        for m in &back {
            if let Some(call) = &m.call {
                super::switchboard::put_off(call);
            }
            if let From::Agent { sender, .. } = &m.from {
                if !put_off.contains(&sender.name) {
                    put_off.push(sender.name.clone());
                }
            }
        }
        back.append(&mut wait);
        wait = back;
        runtime.owed.clear();
        runtime.calls.clear();
        runtime.level_cap = None;
        runtime.for_user = false;
        runtime.agent_in = false;
    }
    for m in wait.into_iter().rev() {
        if !runtime
            .queue
            .iter()
            .any(|q| !m.id.is_empty() && q.id == m.id)
        {
            runtime.queue.push_front(m);
        }
    }
    let take = took.len();
    for m in took.into_iter().rev() {
        runtime.queue.push_front(m);
    }
    let took: Vec<Inbound> = runtime.queue.iter().take(take).cloned().collect();
    write_mark(
        agent_id,
        TurnMark {
            batch: took.iter().map(|m| m.id.clone()).collect(),
            resumes: took.iter().map(|m| m.resume).max().unwrap_or(0),
            took,
            ..TurnMark::default()
        },
    );
    let batch: Vec<Inbound> = runtime.queue.drain(..take).collect();
    // The turn has them now: the held copy was only a crash backup (a Resume
    // whose queue write failed leaves one), and a second Pause/Resume or a
    // relaunch must not run them again.
    for m in &batch {
        super::paused::drop_held(agent_id, &m.id);
    }
    save_inbox(agent_id, &runtime.queue);
    runtime.batch_ids = batch.iter().map(|m| m.id.clone()).collect();
    runtime.conversation = batch.first().and_then(|m| m.conversation.clone());
    let routine = batch.iter().all(|m| m.routine);
    let resume = batch.iter().map(|m| m.resume).max().unwrap_or(0);
    // Its cost is a routine's only if nothing else was in it, nor in the
    // interrupted turn it replaces (whose cost carries over in `turn_usage`).
    runtime.turn_mixed |= !routine;
    // The user's own words in it: carried over from an interrupted turn.
    let users = batch.iter().any(|m| {
        users_own(m)
            && (m.ticket.is_none() || m.ticket.as_deref().is_some_and(approved_ticket))
            && (!m.routine || m.ticket.as_deref().is_some_and(approved_ticket))
            && !m.outside
            && m.resume == 0
    });
    runtime.user_asked = users || (runtime.interrupted.is_some() && runtime.user_asked);
    let mut words: Vec<String> = batch
        .iter()
        .filter(|m| users_own(m) && m.ticket.is_none() && !m.routine && !m.outside && m.resume == 0)
        .map(|m| m.text.clone())
        .collect();
    if batch
        .iter()
        .any(|m| matches!(m.from, From::Agent { .. }) && !m.outside)
    {
        if let Some(relayed) = RELAYED
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .remove(agent_id)
        {
            words.push(relayed);
        }
    }
    runtime.user_text = words.join("\n");
    // Outside text taints the turn, and the turn that *replaces* it (an
    // interruption carries its prompt over). Never the next turn after one
    // that finished: a worker runs turns back to back while its queue isn't
    // empty, and the user's own "Use it" queued behind a "When…" turn was
    // sealed as outside text (`fromOutside` on its cards).
    runtime.outside =
        batch.iter().any(|m| m.outside) || (runtime.outside && runtime.interrupted.is_some());
    runtime.typed = typed_of(&batch, runtime.outside);
    let request = batch.first().map(|m| m.text.clone()).unwrap_or_default();
    let user_said = batch
        .iter()
        .filter(|m| matches!(m.from, From::User) && m.room.is_none())
        .map(|m| m.text.as_str())
        .collect::<Vec<_>>()
        .join("\n");
    // The turn inherits the deepest hop it is answering; a user message
    // in the batch resets the chain.
    // An app note, like the user, starts the chain over: it owes no agent.
    runtime.noted = batch.iter().any(|m| matches!(m.from, From::App))
        || (runtime.interrupted.is_some() && runtime.noted);
    runtime.agent_in = batch.iter().any(|m| matches!(m.from, From::Agent { .. }))
        || (runtime.interrupted.is_some() && runtime.agent_in);
    runtime.origin = if batch.iter().any(|m| m.from.here()) {
        None
    } else {
        batch.iter().rev().find_map(|m| match &m.from {
            From::Agent { sender, .. } => Some(sender.id.clone()),
            From::User | From::App => None,
        })
    };
    runtime.hop = if batch.iter().any(|m| m.from.here()) {
        0
    } else {
        batch
            .iter()
            .filter_map(|m| match &m.from {
                From::Agent { hop, .. } => Some(*hop),
                From::User | From::App => None,
            })
            .max()
            .unwrap_or(0)
    };
    // Asked in a room: the deepest hop it answers, so a member it brings in
    // can't begin a fresh chain of its own.
    let room = batch.first().and_then(|m| m.room.clone()).map(|mut room| {
        room.hop = batch
            .iter()
            .filter_map(|m| m.room.as_ref().map(|r| r.hop))
            .max()
            .unwrap_or(room.hop);
        runtime.hop = runtime.hop.max(room.hop);
        let asked = batch
            .iter()
            .filter_map(|m| m.room.as_ref().map(|r| (r.asker.clone(), m.text.clone())))
            .collect::<Vec<_>>();
        (room, asked)
    });
    // An interrupted turn's debts carry over to the turn that replaces it.
    // An answer to a request this agent made on someone else's behalf owes
    // them the outcome (see [`ONWARD`]), so it goes back up the chain.
    let mut onward: HashMap<String, Vec<AgentRef>> = HashMap::new();
    // Answers to requests made for the user: told to the user (`switchboard`).
    let mut for_user: HashSet<String> = HashSet::new();
    // Past the hop cap nothing new can be handed out, so an answer that owes
    // nobody further up is the chain's last word: the user hears it.
    let spent = chain_spent(runtime.hop);
    for m in &batch {
        let From::Agent { sender, .. } = &m.from else {
            continue;
        };
        let to = if m.reply {
            let up = onward_for(agent_id, &sender.id);
            // A teammate's answer that came after the asker stopped waiting
            // is always told to the user (`switchboard`).
            if up.is_empty() {
                for_user.insert(sender.id.clone());
            }
            onward.insert(sender.id.clone(), up.clone());
            up
        } else {
            vec![sender.clone()]
        };
        for to in to {
            if to.id != agent_id && !runtime.owed.iter().any(|a| a.id == to.id) {
                runtime.owed.push(to);
            }
        }
    }
    runtime.for_user = !for_user.is_empty() || (runtime.interrupted.is_some() && runtime.for_user);
    // The calls it answers, and the lowest level among those who asked
    // (`switchboard`): an interrupted turn's carry over to its replacement.
    if runtime.interrupted.is_none() {
        runtime.calls.clear();
        runtime.level_cap = None;
        runtime.asks.clear();
    }
    runtime.asks.extend(
        batch
            .iter()
            .filter(|m| asks_an_answer(agent_id, m))
            .cloned(),
    );
    for m in &batch {
        if let (From::Agent { sender, .. }, false, Some(call)) = (&m.from, m.reply, &m.call) {
            runtime.calls.push((call.clone(), sender.id.clone()));
        }
        // A teammate's level, or the member's that brought this one in.
        if let (From::Agent { .. }, Some(cap)) | (From::User, Some(cap)) = (&m.from, m.cap) {
            runtime.level_cap = Some(match runtime.level_cap {
                Some(now) => super::switchboard::lower(now, cap),
                None => cap,
            });
        }
    }
    // So do its scheduled runs: settled when this turn ends.
    runtime
        .tickets
        .extend(batch.iter().filter_map(|m| m.ticket.clone()));
    runtime.turn_gen = runtime.turn_gen.wrapping_add(1);
    runtime.waits = 0;
    runtime.cancel = Some(Arc::new(Notify::new()));
    runtime.interrupt = false;
    let prompt = match spent {
        // What a room asked, quoted under who asked it: never the user's own
        // words in this chat (the interruption note quotes it too).
        _ if room.is_some() => {
            super::rooms::asks(&room.as_ref().map(|r| r.1.clone()).unwrap_or_default())
        }
        true => format!(
            "{}{}",
            prompts::chain_spent(runtime.owed.is_empty()),
            compose(&batch, &onward)
        ),
        false => compose(&batch, &onward),
    };
    runtime.prompt = Some(prompt.clone());
    // What an interrupted turn left is told only to a turn in the same place;
    // otherwise it waits for one (or goes when the agent is idle again).
    let place = place_of(runtime.conversation.as_deref());
    let preamble = if runtime.interrupted.is_some() && runtime.interrupted_in == place {
        runtime.interrupted_in = None;
        let was = runtime.interrupted.take().unwrap_or_default();
        // What it was answering comes back as a turn of its own: this one
        // answers the user only.
        match put_off.is_empty() {
            true => was,
            false => prompts::interrupted_for_user(&put_off),
        }
    } else {
        String::new()
    };
    // The labels-only note, and the Chief's notes about a level the user
    // plainly wants changed (`level_hint`).
    let nudge = match room {
        // The labels-only note belongs to the agent's own chat, where it was earned.
        Some(_) => String::new(),
        None => runtime.nudge.take().unwrap_or_default() + &super::level_hint::take(agent_id),
    };
    let conversation = runtime.conversation.clone();
    // Disk low: every turn opens with it, wherever it answers (`disk`).
    let disk = super::disk::turn_note();
    // A conversation with a page: one line, so the turn keeps it current (`page`).
    let page = super::page::turn_note(
        agent_id,
        conversation
            .as_deref()
            .unwrap_or(super::conversations::FIRST),
    );
    // A room's prompt is written when the turn starts (`drain_turns`).
    let prompt = match room {
        Some(_) => format!("{disk}{preamble}"),
        None => format!("{nudge}{disk}{page}{preamble}{prompt}"),
    };
    Some(Batch {
        prompt,
        routine,
        resume,
        request,
        user_said,
        conversation,
        room,
    })
}

/// A teammate's message whose turn owes it an answer: its ask, or the
/// answer to an ask this agent made on another's behalf (`ONWARD`).
pub(super) fn asks_an_answer(agent_id: &str, m: &Inbound) -> bool {
    match &m.from {
        From::Agent { sender, .. } => !m.reply || !onward_for(agent_id, &sender.id).is_empty(),
        _ => false,
    }
}

/// What one turn takes of the queue's front (`prefix`, one place): the
/// user's (and the app's, and plain answers) or one teammate's asks, never
/// both, so a teammate's answer never carries words meant for the user. A
/// turn that replaces an interrupted one (`joined`: the user interrupted
/// for their message) takes the user's first; otherwise the front decides,
/// so asks never starve behind the user. Returns (taken, put back).
pub(super) fn one_kind(
    agent_id: &str,
    prefix: Vec<Inbound>,
    joined: bool,
) -> (Vec<Inbound>, Vec<Inbound>) {
    let ask = |m: &Inbound| asks_an_answer(agent_id, m);
    let asker = |m: &Inbound| match &m.from {
        From::Agent { sender, .. } => Some(sender.id.clone()),
        _ => None,
    };
    let first = match prefix.first() {
        Some(m) => m,
        None => return (prefix, Vec::new()),
    };
    let (took, wait): (Vec<Inbound>, Vec<Inbound>) = if !joined && ask(first) {
        let who = asker(first);
        // Each call has its own waiter or saved return conversation.
        // Combining them can send a late answer to the live waiter.
        let call = first.call.clone();
        prefix
            .into_iter()
            .partition(|m| ask(m) && asker(m) == who && m.call == call)
    } else {
        prefix.into_iter().partition(|m| !ask(m))
    };
    match took.is_empty() {
        // Only asks after an interruption. Still keep each call separate.
        true => one_kind(agent_id, wait, false),
        false => (took, wait),
    }
}

#[test]
fn two_calls_from_one_asker_keep_separate_answers() {
    for interrupted in [false, true] {
        let request = |id: &str| {
            let sender = AgentRef {
                id: "chief".into(),
                name: "Chief".into(),
            };
            let mut m = agent_inbound(id.into(), sender, 1, false, false);
            m.call = Some(id.into());
            m
        };
        let (batch, rest) = one_kind("helper", vec![request("a"), request("b")], interrupted);
        assert_eq!(batch.len(), 1);
        assert_eq!(rest.len(), 1);
        assert_eq!(rest[0].call.as_deref(), Some("b"));
    }
}

/// Where something was said, as one key: one of the agent's own
/// conversations other than the first, or `None` for the first (and an
/// inbox from before conversations, which is where it was said).
pub(super) fn place_of(conversation: Option<&str>) -> Option<String> {
    match conversation {
        Some(c) if c != super::conversations::FIRST => Some(format!("conversation:{c}")),
        _ => None,
    }
}

/// How many of the queue's first messages were said in the same place (one
/// of the agent's own conversations): what one turn takes.
pub(super) fn same_place_prefix(queue: &VecDeque<Inbound>) -> usize {
    let place = |m: &Inbound| place_of(m.conversation.as_deref());
    let Some(first) = queue.front().map(place) else {
        return 0;
    };
    queue.iter().take_while(|m| place(m) == first).count()
}

/// The queue is empty: the worker is done. Decided under the same lock
/// `push` checks `running` under, so a message pushed now either is seen
/// here or starts a new worker. Returns what an interrupted turn that was
/// never replaced (the queue was stopped) still owes, to settle.
pub(super) fn finish_if_idle(agent_id: &str) -> Option<Idle> {
    let mut runtimes = RUNTIMES.lock().unwrap_or_else(|e| e.into_inner());
    let runtime = runtimes.entry(agent_id.to_string()).or_default();
    if !runtime.queue.is_empty() {
        return None;
    }
    runtime.running = false;
    runtime.queued = false;
    runtime.cancel = None;
    let hop = std::mem::take(&mut runtime.hop);
    runtime.origin = None;
    runtime.prompt = None;
    runtime.interrupted = None;
    runtime.interrupted_in = None;
    runtime.turn_usage = super::usage::UsageTotals::default();
    runtime.turn_mixed = false;
    runtime.outside = false;
    runtime.typed = None;
    runtime.user_asked = false;
    runtime.for_user = false;
    runtime.level_cap = None;
    runtime.noted = false;
    runtime.agent_in = false;
    runtime.user_text.clear();
    runtime.asks.clear();
    Some(Idle {
        owed: std::mem::take(&mut runtime.owed),
        calls: std::mem::take(&mut runtime.calls),
        tickets: std::mem::take(&mut runtime.tickets),
        hop,
    })
}

/// What a worker going idle still owes (see [`finish_if_idle`]).
pub(super) struct Idle {
    pub(super) owed: Vec<AgentRef>,
    pub(super) calls: Vec<(String, String)>,
    pub(super) tickets: Vec<String>,
    /// The hop of the last turn, from before the reset: word sent for it
    /// travels one further, and not past [`MAX_HOPS`].
    pub(super) hop: u8,
}

/// The scheduled runs the agent's current turn answers.
pub(super) fn turn_tickets(agent_id: &str) -> Vec<String> {
    let runtimes = RUNTIMES.lock().unwrap_or_else(|e| e.into_inner());
    runtimes
        .get(agent_id)
        .map(|r| r.tickets.clone())
        .unwrap_or_default()
}

pub(super) fn take_tickets(agent_id: &str) -> Vec<String> {
    let mut runtimes = RUNTIMES.lock().unwrap_or_else(|e| e.into_inner());
    runtimes
        .get_mut(agent_id)
        .map(|r| std::mem::take(&mut r.tickets))
        .unwrap_or_default()
}

/// The words for an agent that delegated to a turn that was stopped.
pub(super) fn stopped_reason(note: Option<&str>) -> String {
    match note {
        None => "it was stopped before it finished.".to_string(),
        Some(TIMEOUT_NOTE) => "it ran out of time (3 hours) before it finished.".to_string(),
        Some(note) => note.to_string(),
    }
}

/// The last resort for a worker that died mid-turn. A panic in a turn is
/// caught in [`drain`] and handled as a failed turn ([`after_panic`]); this
/// fires only if that handling panics too (or the guard is used bare). It
/// runs while unwinding, where a second panic aborts the whole app, so it
/// only resets the agent's in-memory state (one lock, field writes) and
/// leaves everything else (status, chat line, delegators, scheduled runs,
/// the restart) to a task spawned for it.
pub(super) struct DrainGuard {
    pub(super) app: Option<AppHandle>,
    pub(super) agent_id: String,
    pub(super) armed: bool,
    /// A batch was taken off the queue since this worker started: anything
    /// queued now is newer, so a fresh worker is worth starting for it.
    pub(super) progressed: bool,
}

pub(super) const PANIC_LINE: &str =
    "Something went wrong running this agent, so that turn didn't finish. Send your message again.";

impl Drop for DrainGuard {
    fn drop(&mut self) {
        // A worker dropped without panicking is the runtime shutting down
        // (the app quitting): its mark stays for the next launch to report.
        if !self.armed || !std::thread::panicking() || QUITTING.load(Ordering::SeqCst) {
            return;
        }
        let reset = reset_after_panic(&self.agent_id, self.progressed);
        if let Some(app) = self.app.clone() {
            let agent_id = self.agent_id.clone();
            tauri::async_runtime::spawn(
                async move { after_panic_or_release(&app, &agent_id, reset) },
            );
        }
    }
}

/// What a panicked worker left, after its runtime was reset.
pub(super) struct PanicReset {
    pub(super) owed: Vec<AgentRef>,
    pub(super) tickets: Vec<String>,
    /// Messages are still queued and a new worker was claimed for them.
    pub(super) restart: bool,
    /// The dead turn's hop, from before the reset: word to its delegators
    /// travels one further, and not past [`MAX_HOPS`].
    pub(super) hop: u8,
    /// Queued messages dropped with it (it died before taking them), whose
    /// senders are told.
    pub(super) dropped: Vec<Inbound>,
}

/// Drain the agent's queue, one turn at a time, until it is empty. A panic
/// anywhere in it is caught and handled as a failed turn, never left as an
/// agent "working" forever with every later message queued behind nothing.
pub(super) async fn drain(app: AppHandle, agent_id: String) {
    use futures_util::FutureExt;
    let mut guard = DrainGuard {
        app: Some(app.clone()),
        agent_id: agent_id.clone(),
        armed: true,
        progressed: false,
    };
    let run = drain_turns(&app, &agent_id, &mut guard.progressed);
    let panicked = std::panic::AssertUnwindSafe(run)
        .catch_unwind()
        .await
        .is_err();
    end_drain(&mut guard, panicked, |reset| {
        after_panic(&app, &agent_id, reset)
    });
}

pub(super) async fn drain_turns(app: &AppHandle, agent_id: &str, progressed: &mut bool) {
    let app = app.clone();
    let agent_id = agent_id.to_string();
    // What the last run left for this agent is dealt with first.
    wait_for_recovery(&agent_id).await;
    loop {
        if let Some(idle) = finish_if_idle(&agent_id) {
            set_status(&app, &agent_id, Status::idle());
            // Stale dependency and build folders in its home go (`disk`).
            super::disk::after_idle(&agent_id);
            // An interrupted turn whose replacement never ran (stopped).
            let why = "it was stopped before it finished.";
            let name = store::get(&agent_id).map(|a| a.name).unwrap_or_default();
            let mut answered: Vec<String> = Vec::new();
            let mut later: Vec<&(String, String)> = Vec::new();
            for c in &idle.calls {
                if super::switchboard::answer(&c.0, &format!("{name} couldn't finish: {why}")) {
                    answered.push(c.1.clone());
                } else {
                    later.push(c);
                }
            }
            for to in idle.owed.iter().filter(|to| !answered.contains(&to.id)) {
                tell_couldnt_finish(
                    &app,
                    &agent_id,
                    to,
                    "it was stopped before it finished.",
                    idle.hop,
                );
            }
            for (call, asker) in later {
                super::handoffs::settle(asker, call, "stopped");
            }
            if !idle.tickets.is_empty() {
                super::runs::turn_ended(&app, &agent_id, &idle.tickets, Some("Stopped"), None);
            }
            return;
        }
        set_queued(&agent_id, true);
        let waiting = std::time::Instant::now();
        let permit = wait_for_slot(&app, &agent_id).await;
        let slot_wait = waiting.elapsed();
        set_queued(&agent_id, false);
        // No slot: the wait was stopped. Whatever arrived since is decided again.
        let Some(_permit) = permit else { continue };
        let Some(batch) = take_batch(&agent_id) else {
            continue;
        };
        crate::timing::turn_taken(&agent_id, slot_wait);
        *progressed = true;
        let Batch {
            prompt,
            routine,
            resume,
            request,
            user_said,
            conversation,
            room,
        } = batch;
        // Its conversation's session, loaded before anything reads the
        // agent's session for this turn (`conversations::swap`).
        if let Some(to) = conversation.as_deref() {
            load_conversation(&app, &agent_id, to);
        }
        // A room's turn reads the room as it is now; one deleted or left
        // while this waited has nothing to answer and nowhere to say it.
        let prompt = match &room {
            Some((r, asked)) => match super::rooms::prompt(&agent_id, r, asked) {
                Some(text) => format!("{prompt}{text}"),
                None => {
                    clear_mark(&agent_id);
                    super::rooms::left(&app, &agent_id);
                    continue;
                }
            },
            None => prompt,
        };
        // Working from the moment the turn is taken, not from when its
        // engine is spawned: its copy, its account and its engine are made
        // ready first, and that took 0.5 to 1.1s on the fake engine (more
        // for a bound agent's first copy), with the chat showing nothing.
        // The working line says "Thinking" until the first step.
        set_status(
            &app,
            &agent_id,
            Status {
                state: "working",
                activity: None,
                since: Some(store::now_ms()),
                work: None,
                room: None,
            },
        );
        // A bound agent works in its own copy of its project (`task`): the
        // open one, or one made now. Refused (too many copies, no disk) is
        // the turn's failure; it never falls back to the user's folder.
        let prepared = super::task::prepare(&app, &agent_id, &request).await;
        let made = match &prepared {
            Ok(Some((copy, true))) => Some(copy.clone()),
            _ => None,
        };
        // Where it works, as it stood before the turn touched it. On disk
        // too, so a turn cut short by a quit still gets its card.
        let start = match &prepared {
            Ok(_) => turn_start(&agent_id).await,
            Err(_) => None,
        };
        if let Some((project, tree)) = &start {
            update_mark(&agent_id, |m| {
                m.project = Some(project.to_string_lossy().into_owned());
                m.tree = Some(tree.clone());
            });
        }
        // Where its copy stood, for going back in the code too
        // (`rewind_code`). Once per turn, before any attempt: a pick-up
        // after a cut-off turn keeps the point its first start noted.
        if let (Ok(Some((copy, _))), Some((dir, tree)), 0) = (&prepared, &start, resume) {
            let messages = read_mark(&agent_id).map(|m| m.batch).unwrap_or_default();
            let here = store::get(&agent_id)
                .map(|a| super::conversations::loaded(&a).to_string())
                .ok();
            if let (Some(here), true) = (here, dir == std::path::Path::new(&copy.path)) {
                super::rewind_code::note(&agent_id, &here, &messages, copy, tree).await;
            }
        }
        let since = store::now_ms();
        super::work::begin(&agent_id, since);
        // A bound agent works in its project (its copy is the project's).
        let current = store::get(&agent_id).ok();
        let bound = current.as_ref().and_then(|a| a.project.clone());
        super::workplace::begin(&agent_id, bound.as_deref().map(std::path::Path::new));
        // What its conversation read outside stays with that conversation.
        let resumes = current.as_ref().and_then(|a| a.session_id.as_deref());
        // Outside text it was asked to answer (a "When…" routine's items,
        // someone else's Slack message) is read just as surely as a web page,
        // and stays in this conversation after the capped turn ends.
        // A fork of a session that read outside content carries it (`rewind`).
        let forked_outside = current.as_ref().is_some_and(|a| {
            super::rewind::carries_outside(
                &agent_id,
                super::conversations::loaded(a),
                resumes.is_some(),
            )
        });
        super::exposure::begin_turn(
            &agent_id,
            resumes,
            batch_outside(&agent_id) || forked_outside,
        );
        super::full_send::begin(&agent_id);
        // A site allowed on a late card is this turn's only in that card's
        // conversation, and never when the turn answers outside text.
        crate::agents::data_out::begin_turn(
            &agent_id,
            current.as_ref().map_or(super::conversations::FIRST, |a| {
                super::conversations::loaded(a)
            }),
            batch_outside(&agent_id),
        );
        super::results::discard(&agent_id);
        super::dev_servers::begin(&agent_id);
        if let Some(copy) = &made {
            let label = format!(
                "Started a copy of {}",
                super::project::folder_name(&copy.project)
            );
            super::work::on_step(&agent_id, super::work::StepKind::Project, &label, since);
        }
        let result = match prepared {
            Ok(_) => run_on_accounts(&app, &agent_id, &prompt, routine, resume).await,
            Err(e) => Err(e),
        };
        // An engine that died is picked up inside (`run_on_accounts`); one
        // that died again is a failure like any other, said as interrupted.
        let result = result.and_then(|ended| match ended {
            Ended::Died(text) => Err(CommandError::expected(text)),
            // Settled inside too; its own words, if it ever gets here.
            Ended::ModelGone { detail, .. } => Err(CommandError::expected(
                super::failure::cli_failure("The engine", &detail).unwrap_or(detail),
            )),
            Ended::ExpiredLogin => Err(CommandError::expected("Please sign in again.")),
            ended => Ok(ended),
        });
        if QUITTING.load(Ordering::SeqCst) {
            // The app is going: the mark stays, for the next launch to report.
            return;
        }
        clear_mark(&agent_id);
        // Nothing waits on its cards now: they close, rather than ask on.
        super::expiry::sweep_agent(&app, &agent_id, super::expiry::Moment::TurnEnded);
        // What the turn changed goes before its failure, so a failed turn still
        // ends on its error line (Retry and the sidebar's failure read the newest line).
        // Then its result card, if it shared one: on the change card when
        // there is one (one card, not two), otherwise as its own message.
        let mut shared = super::results::take(&agent_id);
        if let Some((project, from)) = start {
            shared = record_changes(&app, &agent_id, project, from, shared).await;
        }
        if let Some(mut card) = shared {
            card.ts = store::now_ms();
            let _ = record(&app, card);
        }
        // What "Full send" sent without asking, in one plain line.
        if let Some(line) = super::full_send::take_summary(&agent_id) {
            let _ = record_in_turn(&app, new_message(&agent_id, MessageKind::Note, line));
        }
        // A "Test it" run closes with its turn (a line if it never reported).
        super::preview_test::turn_ended(&app, &agent_id, since);
        // A copy made for a turn that changed nothing (a question) goes again.
        if let Some(copy) = &made {
            super::task::drop_if_unused(&app, &agent_id, copy).await;
        }
        // Asked during this turn to work in the project itself: what it did
        // in the copy goes into the project now, not at its next message.
        super::task::bring_in(&app, &agent_id).await;
        // A turn that finished without a word (or left helpers behind) ends
        // on one line saying so, its timeline under it: never silence.
        let left = super::turn_end::take(&agent_id);
        if let (Some(left), Ok(Ended::Finished)) = (left, &result) {
            if let Some(line) = super::turn_end::closing_line(left, showed_since(&agent_id, since))
            {
                if let Ok(line) =
                    record_in_turn(&app, new_message(&agent_id, MessageKind::Note, line))
                {
                    super::work::anchor_on(&line);
                }
            }
        }
        // What it parked: under its reply, or up the hand-off with its answer
        // (`parked`). An interrupted turn's carry over to the next.
        if !matches!(result, Ok(Ended::Interrupted)) {
            super::parked::end_turn(&app, &agent_id);
        }
        // The error line (below) is the last thing a failed turn leaves, so
        // its timeline hangs under that; anything else's is settled now.
        if result.is_ok() {
            super::work::finish(&app, &agent_id, store::now_ms());
        }
        // How the scheduled runs it answered settle: `None` reads the turn's
        // own last line (an error, or not).
        let mut settle_as: Option<&str> = None;
        let finished = matches!(result, Ok(Ended::Finished));
        // Signed out or out of usage: one "needs you" per account (`notify::account_out`).
        let mut account_out: Option<(String, String)> = None;
        match result {
            // Made an error above.
            Ok(Ended::Died(_) | Ended::ExpiredLogin | Ended::ModelGone { .. }) => {}
            Ok(Ended::Interrupted) => {
                // Its debts and scheduled runs carry over to the next turn.
                turn_notice(&app, &agent_id);
                if room.is_some() {
                    super::rooms::left(&app, &agent_id);
                }
                continue;
            }
            Ok(Ended::Stopped(note)) => {
                // Whoever delegated this hears it was stopped, rather than nothing.
                return_results(&app, &agent_id, since, Some(stopped_reason(note)));
                settle_as = Some(note.unwrap_or("Stopped"));
            }
            Ok(Ended::Finished) => {
                notify::account_back(&account_key(&agent_id));
                // The engine keeps its own list: the app adds no follow-up,
                // kept task or nudge after a turn (16 Dec 2026).
                leave_labels_only_note(&agent_id, &user_said, since);
                return_results(&app, &agent_id, since, None)
            }
            Err(err) => {
                let engine = store::get(&agent_id).map(|a| a.engine).unwrap_or_default();
                // Cut off and not picked up: Continue, not Retry. Every
                // account of its engine out: the wallet's own line.
                let (text, failure) = match super::wallet::take_all_out(&agent_id) {
                    _ if take_cut_off(&agent_id) => {
                        (err.to_string(), super::failure::Failure::INTERRUPTED)
                    }
                    Some((line, resets_at)) => (
                        line,
                        super::failure::Failure {
                            kind: super::failure::FailureKind::UsageLimit,
                            resets_at,
                            account: None,
                        },
                    ),
                    None => super::failure::describe_now(engine, &err.to_string()),
                };
                // Signed out on an added account, as the try that failed
                // saw it: the line names it and its button opens it.
                let on = take_signed_out_on(&agent_id)
                    .filter(|_| failure.kind == super::failure::FailureKind::SignedOut);
                let (text, failure) = match on {
                    Some(name) => (
                        signed_out_on_line(Engine::Claude, &name),
                        super::failure::Failure {
                            account: Some(name),
                            ..failure
                        },
                    ),
                    None => (text, failure),
                };
                // Signed out: the plan reading kept belonged to a login that isn't here.
                if failure.kind == super::failure::FailureKind::SignedOut {
                    if let Some(from) = super::wallet::reading_from(engine) {
                        super::usage_plan::forget_reading(engine, &from);
                    }
                }
                if failure.kind == super::failure::FailureKind::SignedOut
                    && super::quota::clear(engine, store::now_ms())
                {
                    let _ = app.emit(EVENT_QUOTA, ());
                }
                account_out = notify::account_out_words(failure.kind, &text)
                    .map(|body| (account_key(&agent_id), body));
                let mut line = new_message(&agent_id, MessageKind::Error, text.clone());
                line.failure = Some(failure);
                // Nothing goes silent: a line the disk couldn't take is still
                // said, as an alert (desk and phone), with the disk as the why.
                if let Err(e) = record_in_turn(&app, line) {
                    let why = if super::is_disk_full(&e.to_string()) {
                        super::DISK_FULL_LINE.to_string()
                    } else {
                        text.clone()
                    };
                    notify::alert_user(&app, &agent_id, &why);
                }
                super::work::finish(&app, &agent_id, store::now_ms());
                return_results(&app, &agent_id, since, Some(text));
            }
        }
        // A scheduled run that failed is retried, or reported (`agents::runs`);
        // a turn that finished having only run routines is charged to them.
        let (spent, mixed) = take_turn_usage(&agent_id);
        let spent = (finished && !mixed).then_some(spent);
        let tickets = take_tickets(&agent_id);
        if !tickets.is_empty() {
            super::runs::turn_ended(&app, &agent_id, &tickets, settle_as, spent.as_ref());
        }
        if let Some((key, body)) = account_out {
            notify::account_out(&app, &agent_id, &key, &body);
        }
        // A room hears who the reply hands over to (its @mentions); an
        // answer to a member's call went back to it instead.
        if let Some((r, asked)) = &room {
            let answered_call = asked
                .iter()
                .any(|(a, _)| matches!(a, super::rooms::Asker::Asks { .. }));
            if !answered_call {
                let outside = from_outside(&agent_id);
                super::rooms::turn_ended(&app, &agent_id, r, since, finished, outside);
            }
            super::rooms::left(&app, &agent_id);
        }
        turn_notice(&app, &agent_id);
    }
}

/// The turn's notification, if the user is waiting on it (`user_waits_on`):
/// a turn answering only other agents posts and pushes nothing.
fn turn_notice(app: &AppHandle, agent_id: &str) {
    if !user_waits_on(agent_id) && notify::drop_held(agent_id) {
        tracing::info!(
            agent = agent_id,
            "[Agents] no notification: the turn answered only other agents"
        );
    }
    notify::turn_ended(app, agent_id);
}

/// The account a turn of this agent runs on, as one key: its engine and the
/// account it last ran on (`wallet::last_on`), else the engine's sign-in on
/// this Mac.
fn account_key(agent_id: &str) -> String {
    let engine = store::get(agent_id).map(|a| a.engine).unwrap_or_default();
    let account = super::wallet::last_on(agent_id, engine)
        .map(|a| a.id)
        .unwrap_or_else(|| "this-mac".into());
    format!("{engine:?}:{account}")
}

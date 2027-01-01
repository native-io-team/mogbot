//! Getting work to an agent: every way a message reaches its inbox (the user, a routine, outside text, another agent's request or answer), the seal on its memory while it answers outside text, and starting its worker.

use super::*;

/// Queue a message for an agent and make sure a worker is draining its inbox.
/// From another agent, it is a request: the turn that handles it answers it.
pub fn enqueue(app: &AppHandle, agent_id: &str, text: String, from: From) {
    push(
        app,
        agent_id,
        Inbound {
            call: None,
            cap: None,
            id: String::new(),
            text,
            from,
            reply: false,
            routine: false,
            ticket: None,
            room: None,
            outside: false,
            resume: 0,
            typed: None,
            conversation: None,
        },
    );
}

/// Queue the user's own message, under its chat message's id: the turn that
/// answers it knows which line in the log it is (see [`with_recap`]), and the
/// same message is never queued twice. `typed`: the user's words as typed in
/// this agent's own chat, on the desk or the phone (`agents_send`), without
/// what the app adds to the prompt; `None` for a message the app writes for
/// them from a button.
pub fn enqueue_user(
    app: &AppHandle,
    agent_id: &str,
    message_id: &str,
    text: String,
    typed: Option<String>,
) {
    enqueue_user_in(app, agent_id, message_id, text, typed, None);
}

/// [`enqueue_user`] in one of the agent's conversations: the one the user
/// sent it in (`None`: the one its engine has loaded).
pub fn enqueue_user_in(
    app: &AppHandle,
    agent_id: &str,
    message_id: &str,
    text: String,
    typed: Option<String>,
    conversation: Option<String>,
) {
    // They're up: quiet hours hold nothing for a while (`quiet`).
    if typed.is_some() {
        super::quiet::user_wrote(store::now_ms());
        // A teammate it is waiting on carries on; the user comes first
        // (`switchboard`).
        super::switchboard::cancel_for(agent_id);
    }
    let mut inbound = user_inbound(message_id, text, typed);
    inbound.conversation = conversation;
    push(app, agent_id, inbound);
}

pub(super) fn user_inbound(message_id: &str, text: String, typed: Option<String>) -> Inbound {
    Inbound {
        call: None,
        cap: None,
        id: message_id.to_string(),
        text,
        from: From::User,
        reply: false,
        routine: false,
        ticket: None,
        room: None,
        outside: false,
        resume: 0,
        typed,
        conversation: None,
    }
}

/// The user's own words when the latest of what a turn answers is a message
/// they typed in this chat: never another agent's message, a routine,
/// outside text or a notice the app queued. Every typed message in
/// the batch counts ("Always a lot to do with those" / "you're always
/// allowed to do those"), but only when the last one is typed.
pub(super) fn typed_of(batch: &[Inbound], outside: bool) -> Option<String> {
    let plain = |m: &Inbound| matches!(m.from, From::User) && !m.routine && !m.outside;
    let last = batch.last()?;
    if outside || !plain(last) || last.typed.is_none() {
        return None;
    }
    let said: Vec<&str> = batch
        .iter()
        .filter(|m| plain(m))
        .filter_map(|m| m.typed.as_deref())
        .collect();
    Some(said.join("\n"))
}

/// What the user typed that the agent's turn in progress answers, when that
/// is the latest thing it answers ([`typed_of`]). `remember_permission` is
/// refused without it.
pub fn typed_input(agent_id: &str) -> Option<String> {
    RUNTIMES
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .get(agent_id)
        .filter(|r| r.running && !r.outside)
        .and_then(|r| r.typed.clone())
}

/// Scheduled wakes the user OK'd themselves, on a card (`routine_steps`):
/// the turn answering one counts as answering them, as a typed message
/// does. Kept in memory: a wake resumed after a restart no longer counts.
pub(super) static APPROVED_TICKETS: LazyLock<Mutex<HashSet<String>>> =
    LazyLock::new(|| Mutex::new(HashSet::new()));

/// The user pressed Go ahead for the wake carrying `ticket`.
pub fn approve_ticket(ticket: &str) {
    let mut set = APPROVED_TICKETS.lock().unwrap_or_else(|e| e.into_inner());
    if set.len() > 200 {
        set.clear();
    }
    set.insert(ticket.to_string());
}

pub(super) fn approved_ticket(ticket: &str) -> bool {
    APPROVED_TICKETS
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .contains(ticket)
}

/// Queue the turn a check-in wakes the agent for: one of its routines
/// (`routine`), or a one-time check-in. `ticket` is the scheduled run it
/// answers (`runs::issue`), settled however the turn ends.
pub fn enqueue_scheduled(
    app: &AppHandle,
    agent_id: &str,
    text: String,
    routine: bool,
    ticket: String,
) {
    enqueue_scheduled_in(app, agent_id, text, routine, ticket, None);
}

/// [`enqueue_scheduled`] in the conversation the routine was set up in
/// (`CheckIn::conversation`; `None`: the first, where every routine made
/// before conversations was).
pub fn enqueue_scheduled_in(
    app: &AppHandle,
    agent_id: &str,
    text: String,
    routine: bool,
    ticket: String,
    conversation: Option<String>,
) {
    let conversation = Some(
        conversation
            .filter(|c| super::conversations::exists(agent_id, c))
            .unwrap_or_else(|| super::conversations::FIRST.to_string()),
    );
    push(
        app,
        agent_id,
        Inbound {
            call: None,
            cap: None,
            id: String::new(),
            text,
            from: From::User,
            reply: false,
            routine,
            ticket: Some(ticket),
            room: None,
            outside: false,
            resume: 0,
            typed: None,
            conversation,
        },
    );
}

/// Queue a message another assistant sent the Chief over Remote Access
/// (`ask_chief`). It's outside text: the turn is capped and sealed the same
/// way as any other text that didn't come from the user here.
pub fn enqueue_assistant(app: &AppHandle, agent_id: &str, text: String) {
    enqueue_assistant_for(app, agent_id, "", text);
}

/// [`enqueue_assistant`] under the id of the chat line that shows it (a
/// note), so whoever queued it can tell which turn took it
/// (a caller holding the id). Still outside text: sealed and capped all the same.
pub fn enqueue_assistant_for(app: &AppHandle, agent_id: &str, message_id: &str, text: String) {
    push(
        app,
        agent_id,
        Inbound {
            call: None,
            cap: None,
            id: message_id.to_string(),
            text,
            from: From::User,
            reply: false,
            routine: false,
            ticket: None,
            room: None,
            outside: true,
            resume: 0,
            typed: None,
            conversation: None,
        },
    );
}

/// Queue a "When…" routine's wake: like a scheduled one, but what it
/// carries came from outside (see [`from_outside`]).
pub fn enqueue_from_outside(app: &AppHandle, agent_id: &str, text: String, ticket: String) {
    enqueue_from_outside_in(app, agent_id, text, ticket, None);
}

/// [`enqueue_from_outside`] in the conversation the routine was set up in.
pub fn enqueue_from_outside_in(
    app: &AppHandle,
    agent_id: &str,
    text: String,
    ticket: String,
    conversation: Option<String>,
) {
    push(
        app,
        agent_id,
        Inbound {
            call: None,
            cap: None,
            id: String::new(),
            text,
            from: From::User,
            reply: false,
            routine: true,
            ticket: Some(ticket),
            room: None,
            outside: true,
            resume: 0,
            typed: None,
            conversation,
        },
    );
}

/// Queue a turn for a member of a room: asked there by the user, or brought
/// in by another member's @mention (`agents::rooms`), in the member's own
/// conversation for that room. `outside`: the reply that brought it in
/// answered text from outside, and the taint goes with it; `cap`: that
/// member's level, which this turn won't exceed.
pub fn enqueue_room(
    app: &AppHandle,
    agent_id: &str,
    text: String,
    room: super::rooms::RoomRef,
    outside: bool,
    cap: Option<super::independence::Level>,
) {
    push(app, agent_id, room_inbound(text, room, outside, cap));
}

/// What [`enqueue_room`] queues.
pub(super) fn room_inbound(
    text: String,
    room: super::rooms::RoomRef,
    outside: bool,
    cap: Option<super::independence::Level>,
) -> Inbound {
    let mut inbound = user_inbound("", text, None);
    inbound.id = store::new_id();
    inbound.conversation = Some(super::rooms::conversation_id(&room.room_id));
    inbound.room = Some(room);
    inbound.outside = outside;
    inbound.cap = cap;
    inbound
}

/// Whether the agent was asked in a room's `conversation` and hasn't
/// started on it (busy elsewhere, waiting for a slot, or held while paused).
pub fn queued_for_room(agent_id: &str, conversation: &str) -> bool {
    let here = |m: &Inbound| m.conversation.as_deref() == Some(conversation);
    if super::paused::held_any(agent_id, here) {
        return true;
    }
    let runtimes = RUNTIMES.lock().unwrap_or_else(|e| e.into_inner());
    runtimes.get(agent_id).is_some_and(|r| {
        let answering = r.running && !r.queued && r.conversation.as_deref() == Some(conversation);
        r.queue.iter().any(here) && !answering
    })
}

/// Whether the agent's turn in progress answers text from outside (a
/// "When…" routine's items), or replaced one that did. Such a turn needs a
/// card to change the team, set up routines or edit its memory.
/// Whether the batch the agent's current turn answers carries outside text,
/// running or about to.
pub(super) fn batch_outside(agent_id: &str) -> bool {
    RUNTIMES
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .get(agent_id)
        .is_some_and(|r| r.outside)
}

pub fn from_outside(agent_id: &str) -> bool {
    RUNTIMES
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .get(agent_id)
        .is_some_and(|r| r.running && r.outside)
}

/// Whether the agent's turn in progress is a routine's run (it holds a
/// scheduled run's ticket): a page it updates says "by a routine".
pub fn in_routine(agent_id: &str) -> bool {
    RUNTIMES
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .get(agent_id)
        .is_some_and(|r| r.running && !r.tickets.is_empty())
}

/// The name of the routine the agent's turn in progress runs, when it runs
/// exactly one: a page it updates names it ("by Weekly report").
pub fn routine_running(agent_id: &str) -> Option<String> {
    if !in_routine(agent_id) {
        return None;
    }
    super::runs::routine_named(agent_id, &turn_tickets(agent_id))
}

/// What a turn answering outside text is told about itself, so it doesn't
/// report the browser it wasn't given as broken (`prompts::OUTSIDE_TURN`).
pub fn outside_note(outside: bool) -> Option<&'static str> {
    outside.then_some(super::prompts::OUTSIDE_TURN)
}

/// What a turn answering outside text adds to Claude Code's command line:
/// its own CLAUDE.md (instructions and memory) can't be written. Bash still
/// asks through `approve`, so nothing writes it without a card.
pub fn outside_turn_args(home: &Path) -> Vec<String> {
    let file = home.join("CLAUDE.md");
    let file = super::super::reach::claude_rule_path(&file.to_string_lossy());
    // `//` makes it an absolute path in a permission rule.
    let rule = |tool: &str| format!("{tool}(/{file})");
    vec![
        "--disallowedTools".to_string(),
        ["Edit", "Write", "MultiEdit", "NotebookEdit"]
            .iter()
            .map(|t| rule(t))
            .collect::<Vec<_>>()
            .join(","),
    ]
}

/// Holds a turn's CLAUDE.md as it began, for a turn answering outside text:
/// if the turn changed it anyway (Codex has no such rule; a Bash write the
/// user allowed), it's put back when the turn ends, unless the app itself
/// wrote it meanwhile (the user editing memory or instructions).
pub struct MemorySeal {
    pub(super) agent_id: String,
    pub(super) path: std::path::PathBuf,
    pub(super) before: Option<Vec<u8>>,
    pub(super) writes: u64,
    /// AGENTS.md as the turn began: Codex has no rule against writing it,
    /// and a file of its own there would be Codex's project doc and folded
    /// into memory (`crossover::sync_instructions`).
    pub(super) home: std::path::PathBuf,
    pub(super) agents_before: super::crossover::AgentsDoc,
    pub(super) app: AppHandle,
}

impl MemorySeal {
    pub fn hold(app: &AppHandle, agent_id: &str, home: &Path) -> MemorySeal {
        let path = home.join("CLAUDE.md");
        MemorySeal {
            agent_id: agent_id.to_string(),
            before: std::fs::read(&path).ok(),
            writes: store::claude_md_writes(&path),
            path,
            home: home.to_path_buf(),
            agents_before: super::crossover::agents_doc(home),
            app: app.clone(),
        }
    }
}

/// Put a CLAUDE.md back as it was before a turn answering outside text,
/// if the turn changed it and the app itself didn't write it meanwhile.
/// Returns whether it was put back.
pub fn put_back_claude_md(path: &Path, before: Option<&[u8]>, writes_before: u64) -> bool {
    let Some(before) = before else { return false };
    if std::fs::read(path).ok().as_deref() == Some(before) {
        return false;
    }
    if store::claude_md_writes(path) != writes_before {
        tracing::info!(path = %path.display(), "[Agents] CLAUDE.md changed during an outside-text turn, by the app too: kept");
        return false;
    }
    store::restore_claude_md(path, before).is_ok()
}

impl Drop for MemorySeal {
    fn drop(&mut self) {
        let claude = put_back_claude_md(&self.path, self.before.as_deref(), self.writes);
        let agents = super::crossover::put_back_agents_md(&self.home, &self.agents_before);
        if claude || agents {
            let line = new_message(
                &self.agent_id,
                MessageKind::Note,
                "This turn answered a “When…” routine's items, which came from outside, and it changed its instructions or memory. That was put back. Ask it yourself if you want the change.",
            );
            let _ = record(&self.app, line);
        }
    }
}

/// Queue an agent's answer to a request `agent_id` sent it.
pub fn enqueue_reply(app: &AppHandle, agent_id: &str, text: String, sender: AgentRef, hop: u8) {
    enqueue_reply_from(app, agent_id, text, sender, hop, false);
}

/// [`enqueue_reply`], carrying the outside taint of the sender's turn (see
/// [`from_outside`]): what a turn answering a "When…" routine's items says
/// to another agent is as much outside text as the items were.
pub fn enqueue_reply_from(
    app: &AppHandle,
    agent_id: &str,
    text: String,
    sender: AgentRef,
    hop: u8,
    outside: bool,
) {
    push(
        app,
        agent_id,
        agent_inbound(text, sender, hop, true, outside),
    );
}

/// How an answer owed to an agent that asked reaches it, sent on behalf of
/// a turn at `hop`: as a turn one hop further, or, past [`HOME_HOPS`] (a
/// cycle of answers, never an honest chain), shown in its chat without a
/// turn (with a line saying why, and the answer kept for its next turn).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum AnswerWay {
    Turn(u8),
    ShowOnly,
    /// Not an answer to anything `to` is waiting for (it never asked, or its
    /// ask was answered already): shown, and read at its next turn.
    News,
}

/// Whether `asker` is waiting on an answer from `sender`: an ask it handed
/// `sender` that is still open (`handoffs`). One answer settles it, so a
/// second is news.
pub(super) fn waits_on(asker: &str, sender: &str) -> bool {
    super::handoffs::open_for(asker)
        .iter()
        .any(|h| h.to.id == sender)
}

/// [`answer_way`], for an answer to an ask (`asked`) or only news.
pub(super) fn answer_way_for(asked: bool, hop: u8) -> AnswerWay {
    match asked {
        true => answer_way(hop),
        false => AnswerWay::News,
    }
}

/// What the agent's next turn is told about a teammate's news: read, not
/// answered, and not in place of what it is doing.
pub(super) fn news_note(sender: &str, text: &str) -> String {
    const MAX: usize = 2_000;
    let mut said: String = text.trim().chars().take(MAX).collect();
    if text.trim().chars().count() > MAX {
        said.push('…');
    }
    format!(
        "[For your information: {sender} (another agent, not the user) sent this while you weren't asking it anything; it is in this chat. No reply needed, and it doesn't replace what you were asked to do:\n\n{said}]\n\n"
    )
}

/// [`MAX_HOPS`] stops new delegations, never the trip home: an answer past
/// it still starts the asker's turn, which is told the chain is spent
/// ([`chain_spent`]). Observed: 814 answers in three weeks came back past
/// the cap and started nobody, so the Chief never told the user the result.
pub(super) fn answer_way(hop: u8) -> AnswerWay {
    let next = hop.saturating_add(1);
    if next <= HOME_HOPS {
        AnswerWay::Turn(next)
    } else {
        AnswerWay::ShowOnly
    }
}

/// The hop an answer sent with `message_agent` from the agent's turn in
/// progress travels at: like [`give_answer`]'s, past [`MAX_HOPS`] up to
/// [`HOME_HOPS`]. `None` only past the backstop.
pub fn answer_hop(agent_id: &str) -> Option<u8> {
    match answer_way(current_hop(agent_id)) {
        AnswerWay::Turn(next) => Some(next),
        AnswerWay::ShowOnly | AnswerWay::News => None,
    }
}

/// Whether a turn at `hop` has spent the chain: it may answer whoever asked
/// it, but `message_agent` won't hand anything new out from it.
pub(super) fn chain_spent(hop: u8) -> bool {
    reply_hop(hop).is_none()
}

/// The line under an answer that came back past [`HOME_HOPS`]: whose answer
/// is waiting and how to carry on. The answer itself goes into the asker's
/// next turn here ([`held_answer_note`]), whatever the user says.
pub(super) fn chain_end_line(asker: &str, sender: &str) -> String {
    format!(
        "{sender}'s answer is waiting: agents had passed this back and forth too many times, so {asker} wasn't started on it. Say anything here and {asker} picks it up."
    )
}

/// What the asker's next turn in its own chat is told about an answer held
/// at [`HOME_HOPS`], so the user's next word delivers it.
pub(super) fn held_answer_note(sender: &str, text: &str) -> String {
    const MAX: usize = 4_000;
    let mut said: String = text.trim().chars().take(MAX).collect();
    if text.trim().chars().count() > MAX {
        said.push('…');
    }
    format!(
        "[While you weren't running, {sender} answered your request (another agent, not the user; it is in this chat):\n\n{said}\n\nTell the user what it means for what they asked, alongside whatever else this turn is about.]\n\n"
    )
}

/// Give an agent that asked the answer it is owed: queued as a turn, at any
/// depth up to [`HOME_HOPS`]. Past [`MAX_HOPS`] that turn is told the chain
/// is spent. Past [`HOME_HOPS`] (only a cycle gets there) the answer is shown
/// in the asker's chat with one line saying whose answer waits, and its next
/// turn there is handed it.
pub(super) fn give_answer(
    app: &AppHandle,
    to: &AgentRef,
    sender: &AgentRef,
    text: String,
    hop: u8,
    outside: bool,
) {
    give_answer_in(app, to, sender, text, hop, outside, None);
}

pub(super) fn give_answer_in(
    app: &AppHandle,
    to: &AgentRef,
    sender: &AgentRef,
    text: String,
    hop: u8,
    outside: bool,
    destination: Option<String>,
) {
    if store::get(&to.id).is_err() {
        return;
    }
    // In the conversation that asked, wherever the asker is now.
    let asked = destination
        .filter(|c| conversations::exists(&to.id, c) || rooms::member_of(&to.id, c))
        .or_else(|| conversations::asked_in(&to.id, &sender.id));
    let way = answer_way_for(waits_on(&to.id, &sender.id), hop);
    let mut line = new_message(&to.id, MessageKind::FromAgent, text.clone());
    line.peer = Some(sender.clone());
    line.conversation = asked.clone();
    let _ = record(app, line);
    // A paused asker: the answer is in its chat (above) and the user is
    // told now; it is held for the asker's next turn too, never only held.
    if store::get(&to.id).is_ok_and(|a| a.paused) {
        notify::alert_user(
            app,
            &to.id,
            &format!(
                "{} answered {} (paused): it's in {}'s chat.",
                sender.name, to.name, to.name
            ),
        );
    }
    match way {
        AnswerWay::Turn(next) => {
            let mut answer = agent_inbound(text, sender.clone(), next, true, outside);
            answer.conversation = asked;
            push(app, &to.id, answer);
        }
        // Only news: shown (above) and read at its next turn, never a turn
        // of its own, so it can't push aside the job it was handed.
        AnswerWay::News => {
            tracing::info!(to = %to.id, from = %sender.id, "[Agents] news from a teammate shown, read at the next turn");
            if !outside {
                super::after_turn::add_nudge(&to.id, &news_note(&sender.name, &text));
            }
        }
        AnswerWay::ShowOnly => {
            tracing::warn!(to = %to.id, from = %sender.id, hop, "[Agents] answer past the backstop shown, held for the asker's next turn");
            let note = chain_end_line(&to.name, &sender.name);
            let mut note = new_message(&to.id, MessageKind::Note, note);
            note.conversation = asked;
            let _ = record(app, note);
            // Outside text never rides into a turn as a hidden note.
            if !outside {
                super::after_turn::add_nudge(&to.id, &held_answer_note(&sender.name, &text));
            }
        }
    }
}

/// A request from another agent (`message_agent`), carrying the outside
/// taint of the sender's turn.
pub fn enqueue_request(
    app: &AppHandle,
    agent_id: &str,
    text: String,
    sender: AgentRef,
    hop: u8,
    outside: bool,
) {
    // Its answer goes back to the conversation asking now.
    super::conversations::note_asked(&sender.id, agent_id);
    push(
        app,
        agent_id,
        agent_inbound(text, sender, hop, false, outside),
    );
}

/// A `message_agent` call (`switchboard`): the request, queued under the
/// call's id, carrying the asker's level (the turn answering it runs at no
/// higher, `policy::chosen_level`) and the outside taint of its turn.
#[allow(clippy::too_many_arguments)]
pub fn enqueue_call(
    app: &AppHandle,
    agent_id: &str,
    call: &str,
    text: String,
    sender: AgentRef,
    hop: u8,
    outside: bool,
    cap: super::independence::Level,
    room: Option<super::rooms::RoomRef>,
) {
    super::conversations::note_asked(&sender.id, agent_id);
    let mut inbound = agent_inbound(text, sender, hop, false, outside);
    inbound.id = call.to_string();
    inbound.call = Some(call.to_string());
    inbound.cap = Some(cap);
    // Asked by a member in a room: answered there (`rooms::call_into`).
    if let Some(room) = room {
        inbound.conversation = Some(super::rooms::conversation_id(&room.room_id));
        inbound.room = Some(room);
    }
    push(app, agent_id, inbound);
}

/// What another agent's request (or answer, `reply`) queues.
pub(super) fn agent_inbound(
    text: String,
    sender: AgentRef,
    hop: u8,
    reply: bool,
    outside: bool,
) -> Inbound {
    Inbound {
        call: None,
        cap: None,
        id: String::new(),
        text,
        from: From::Agent { sender, hop },
        reply,
        routine: false,
        ticket: None,
        room: None,
        outside,
        resume: 0,
        typed: None,
        conversation: None,
    }
}

/// `from` is messaging `to`. If `from`'s turn is answering a request `to`
/// sent, this message is that answer: it settles the debt, so the turn's
/// final words aren't sent back as well. Returns whether it was an answer.
/// Whether the turn in progress for `from` owes `to` an answer (`to` asked
/// it something): a reply to it is an answer, not new work handed out.
pub fn owes(from: &str, to: &str) -> bool {
    RUNTIMES
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .get(from)
        .is_some_and(|r| r.owed.iter().any(|a| a.id == to))
}

/// Which turn this agent is on, counted per agent (0 before its first).
pub fn turn_number(agent_id: &str) -> u64 {
    RUNTIMES
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .get(agent_id)
        .map(|r| r.turn_gen)
        .unwrap_or(0)
}

pub fn settle(from: &str, to: &str) -> bool {
    let mut runtimes = RUNTIMES.lock().unwrap_or_else(|e| e.into_inner());
    let Some(owed) = runtimes.get_mut(from).map(|r| &mut r.owed) else {
        return false;
    };
    let before = owed.len();
    owed.retain(|a| a.id != to);
    owed.len() < before
}

pub(super) fn push(app: &AppHandle, agent_id: &str, mut inbound: Inbound) {
    if inbound.id.is_empty() {
        inbound.id = store::new_id();
    }
    // A paused agent takes only the user's own words (`paused`).
    let Some(inbound) = super::paused::gate(app, agent_id, inbound) else {
        return;
    };
    let mut inbound = inbound;
    if inbound.conversation.is_none() {
        inbound.conversation = Some(conversation_for(agent_id, &inbound));
    }
    let admitted = {
        let mut runtimes = RUNTIMES.lock().unwrap_or_else(|e| e.into_inner());
        // Read under the lock, where a pause drains the queue.
        let paused = store::get(agent_id).is_ok_and(|a| a.paused);
        admit_or_hold(&mut runtimes, agent_id, paused, inbound)
    };
    match admitted {
        Entry::Held => super::paused::after_hold(app, agent_id),
        Entry::Refused(m) => tell_dropped(app, agent_id, vec![*m], Dropped::Stopped),
        Entry::Admitted(Ok(true)) => start_worker(app, agent_id),
        Entry::Admitted(Ok(false)) => {}
        // Being deleted: whoever asked hears it won't be done.
        Entry::Admitted(Err(refused)) => {
            tell_dropped(app, agent_id, vec![*refused], Dropped::Deleting)
        }
    }
}

/// What came of a message at the queue's door.
pub(super) enum Entry {
    Held,
    Refused(Box<Inbound>),
    Admitted(Result<bool, Box<Inbound>>),
}

/// Under the runtime lock: a message that passed the gate while the agent
/// wasn't paused is decided again if it has been paused since (a pause drains
/// the queue under this lock, so what is admitted after it would run), then
/// queued, and handed to the turn in progress when the engine takes it.
pub(super) fn admit_or_hold(
    runtimes: &mut HashMap<String, Runtime>,
    agent_id: &str,
    paused: bool,
    inbound: Inbound,
) -> Entry {
    let inbound = match super::paused::decide(agent_id, paused, inbound) {
        super::paused::Decision::Queue(m) => m,
        super::paused::Decision::Held => return Entry::Held,
        super::paused::Decision::Refused(m) => return Entry::Refused(Box::new(m)),
    };
    let runtime = runtimes.entry(agent_id.to_string()).or_default();
    // Into the turn in progress too, when its engine takes it mid-turn
    // (`steer`); it is queued either way, until the engine has read it.
    super::steer::offer(runtime, &inbound);
    let admitted = runtime.admit(inbound);
    if admitted.is_ok() {
        save_inbox(agent_id, &runtime.queue);
    }
    Entry::Admitted(admitted)
}

/// The conversation a message that didn't say goes to: an answer to the
/// conversation that asked for it, anything else to the one the agent's
/// engine has loaded (where it was working).
pub(super) fn conversation_for(agent_id: &str, inbound: &Inbound) -> String {
    if let (From::Agent { sender, .. }, true) = (&inbound.from, inbound.reply) {
        if let Some(asked) = super::conversations::asked_in(agent_id, &sender.id) {
            return asked;
        }
    }
    store::get(agent_id)
        .map(|a| super::conversations::loaded(&a).to_string())
        .unwrap_or_else(|_| super::conversations::FIRST.to_string())
}

/// Load conversation `to`'s session for the turn about to start. Whatever
/// the next turn was to be told first belonged to the one left, so it
/// waits there (`interrupted_in` is per place).
pub(super) fn load_conversation(app: &AppHandle, agent_id: &str, to: &str) {
    let mut swapped = false;
    store::update(agent_id, |a| swapped = super::conversations::swap(a, to))
        .or_log("the conversation an agent's turn runs in");
    if swapped {
        tracing::info!(agent = %agent_id, conversation = %to, "[Agents] loaded a conversation for its turn");
        let _ = app.emit(EVENT_REGISTRY, ());
    }
}

/// After a turn in a room: the agent's session goes back to the
/// conversation the user is in, so what the app says to it between turns
/// lands in its own chat, not the room's (`rooms::left`).
pub fn back_to_own_conversation(app: &AppHandle, agent_id: &str) {
    load_conversation(app, agent_id, &super::conversations::current(agent_id));
}

pub(super) fn start_worker(app: &AppHandle, agent_id: &str) {
    let app = app.clone();
    let agent_id = agent_id.to_string();
    tauri::async_runtime::spawn(async move { drain(app, agent_id).await });
}

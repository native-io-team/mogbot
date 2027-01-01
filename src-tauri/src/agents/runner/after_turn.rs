//! Between and after turns: tidying a long conversation, usage and follow-up bookkeeping, answers owed to delegators, and the changed-files card.

use super::*;

/// Whether anything is queued for the agent.

/// What the turn (and any it replaced) cost, and whether anything but a
/// routine was in it; reset for the next.
pub(super) fn take_turn_usage(agent_id: &str) -> (super::usage::UsageTotals, bool) {
    let mut runtimes = RUNTIMES.lock().unwrap_or_else(|e| e.into_inner());
    runtimes
        .get_mut(agent_id)
        .map(|r| {
            (
                std::mem::take(&mut r.turn_usage),
                std::mem::take(&mut r.turn_mixed),
            )
        })
        .unwrap_or_default()
}

pub(super) fn add_turn_usage(agent_id: &str, turn: &super::usage::UsageTotals) {
    let mut runtimes = RUNTIMES.lock().unwrap_or_else(|e| e.into_inner());
    if let Some(r) = runtimes.get_mut(agent_id) {
        r.turn_usage.add(turn);
    }
}

/// Tell one agent that delegated to `agent_id` that it couldn't finish.
/// `hop` is the turn's, read before its runtime was reset.
pub(super) fn tell_couldnt_finish(
    app: &AppHandle,
    agent_id: &str,
    to: &AgentRef,
    why: &str,
    hop: u8,
) {
    let Ok(me) = store::get(agent_id) else { return };
    let text = format!("{} couldn't finish: {why}", me.name);
    let sender = AgentRef {
        id: me.id.clone(),
        name: me.name.clone(),
    };
    give_answer(app, to, &sender, text, hop, false);
}

/// The user asked for text and the turn that just finished sent only files
/// with short labels: its next turn in this chat is told so, quietly
/// (`share_text`). Nothing is shown to the user.
/// The same for a reply that gave up instead of doing ("I have no Slack
/// tool", "they'd need to say yes", plumbing in the user's words): its next
/// turn is told what to do instead (`agency`).
/// Whether the turn that began at `since` put something in front of the
/// user other than notes: a reply, a result or change card, a card to
/// answer, an error, a message it sent.
pub(super) fn showed_since(agent_id: &str, since: i64) -> bool {
    store::messages(agent_id, 40)
        .unwrap_or_default()
        .iter()
        .any(|m| m.ts >= since && shows_user(m.kind))
}

pub(super) fn shows_user(kind: MessageKind) -> bool {
    !matches!(
        kind,
        MessageKind::User | MessageKind::Note | MessageKind::FromAgent
    )
}

pub(super) fn leave_labels_only_note(agent_id: &str, user_said: &str, since: i64) {
    let replies: Vec<AgentMessage> = store::messages(agent_id, 40)
        .unwrap_or_default()
        .into_iter()
        .filter(|m| m.ts >= since)
        .collect();
    set_labels_only_note(agent_id, user_said, &replies);
}

pub(super) fn set_labels_only_note(agent_id: &str, user_said: &str, replies: &[AgentMessage]) {
    let labels = (!user_said.trim().is_empty())
        .then(|| super::share_text::labels_only_note(user_said, replies))
        .flatten();
    // The level this turn ran at: a turn answering outside text is capped,
    // and asks by design.
    let level = store::get(agent_id)
        .map(|a| super::policy::independence_for(&a, from_outside(agent_id)))
        .unwrap_or_default();
    let lazy = super::agency::lazy_reply_note(replies, level);
    let note: String = labels.into_iter().chain(lazy).collect();
    if note.is_empty() {
        return;
    }
    let mut runtimes = RUNTIMES.lock().unwrap_or_else(|e| e.into_inner());
    runtimes.entry(agent_id.to_string()).or_default().nudge = Some(note);
}

/// Add a hidden note for the agent's next turn in its own chat, after any
/// already waiting.
pub(super) fn add_nudge(agent_id: &str, note: &str) {
    let mut runtimes = RUNTIMES.lock().unwrap_or_else(|e| e.into_inner());
    let r = runtimes.entry(agent_id.to_string()).or_default();
    r.nudge = Some(r.nudge.take().unwrap_or_default() + note);
}

pub(super) fn take_owed(agent_id: &str) -> Vec<AgentRef> {
    let mut runtimes = RUNTIMES.lock().unwrap_or_else(|e| e.into_inner());
    runtimes
        .get_mut(agent_id)
        .map(|r| std::mem::take(&mut r.owed))
        .unwrap_or_default()
}

/// A turn that answered other agents' requests is over: what it said (or why
/// it couldn't finish) goes back to each of them, so delegated work always
/// reports back and the agent never has to spend a tool call on it.
pub(super) fn return_results(app: &AppHandle, agent_id: &str, since: i64, error: Option<String>) {
    let owed = take_owed(agent_id);
    let calls = take_calls(agent_id);
    if owed.is_empty() {
        return;
    }
    let hop = current_hop(agent_id);
    let error_for_tasks = error.clone();
    // A turn answering outside text passes the taint to whoever it answers.
    let outside = from_outside(agent_id);
    let Ok(me) = store::get(agent_id) else { return };
    let said = final_answer(&store::messages(agent_id, 40).unwrap_or_default(), since);
    let stopped = error
        .as_deref()
        .is_some_and(|e| e.starts_with("it was stopped"));
    let text = match (error, said) {
        (Some(e), _) => format!("{} couldn't finish: {e}", me.name),
        (None, None) => format!("{} finished without saying anything.", me.name),
        (None, Some(said)) => said,
    };
    // What it parked goes up with its answer, onto one go-live card (`parked`).
    let waiting = super::parked::take_told_up(agent_id);
    let text = match &waiting {
        Some(line) => format!("{text}\n\n[{line}]"),
        None => text,
    };
    // The result card it shared, by title, so the asker can name it.
    let cards: Vec<String> = store::messages(agent_id, 40)
        .unwrap_or_default()
        .into_iter()
        .filter(|m| m.ts >= since)
        .filter_map(|m| m.result.map(|r| r.title))
        .collect();
    let reply = match cards.as_slice() {
        [] => text.clone(),
        titles => format!(
            "{text}\n\n[Result card in {}'s chat: {}]",
            me.name,
            titles.join("; ")
        ),
    };
    let sender = AgentRef {
        id: me.id.clone(),
        name: me.name.clone(),
    };
    let outcome = match (&error_for_tasks, stopped) {
        (None, _) if waiting.is_some() => "waiting on you",
        (None, _) => "answered",
        (Some(_), true) => "stopped",
        (Some(_), false) => "failed",
    };
    // A call still waited on gets the reply as its tool result, in the
    // asker's own turn (`switchboard`). Every other call was written down
    // when its asker stopped waiting: settled here, and the asker's turn is
    // started with the answer, marked as work for the user.
    let mut answered: Vec<String> = Vec::new();
    let mut later: Vec<&(String, String)> = Vec::new();
    for c in &calls {
        if super::switchboard::answer(&c.0, &reply) {
            answered.push(c.1.clone());
        } else {
            later.push(c);
        }
    }
    // Given before its hand-off is settled: an asker with one open hears it
    // as the answer it waits for (a turn); anyone else, as news (`give_answer`).
    for to in owed {
        if answered.contains(&to.id) {
            continue;
        }
        let destination = later
            .iter()
            .find(|(_, asker)| asker == &to.id)
            .and_then(|(call, asker)| super::handoffs::destination(asker, call));
        give_answer_in(app, &to, &sender, reply.clone(), hop, outside, destination);
    }
    for (call, asker) in later {
        super::handoffs::settle(asker, call, outcome);
    }
}

/// The answer a turn gives a teammate that asked: its last words, not every
/// line it said on the way (a teammate gets one answer per ask, and the
/// lines before it were the turn thinking aloud). `None`: it said nothing.
pub(super) fn final_answer(messages: &[AgentMessage], since: i64) -> Option<String> {
    messages
        .iter()
        .rev()
        .find(|m| m.kind == MessageKind::Agent && m.ts >= since && !m.text.trim().is_empty())
        .map(|m| m.text.clone())
}

/// The `message_agent` calls the turn in progress answered (see `Runtime::calls`).
pub(super) fn take_calls(agent_id: &str) -> Vec<(String, String)> {
    let mut runtimes = RUNTIMES.lock().unwrap_or_else(|e| e.into_inner());
    runtimes
        .get_mut(agent_id)
        .map(|r| std::mem::take(&mut r.calls))
        .unwrap_or_default()
}

/// For a bound agent whose project is a git repository: where it works (its
/// copy, or the project itself) and a snapshot of that working tree, taken
/// before the turn starts.
pub(super) async fn turn_start(agent_id: &str) -> Option<(std::path::PathBuf, String)> {
    let agent = store::get(agent_id).ok()?;
    let dir = match super::task::active(&agent) {
        Some(copy) => std::path::PathBuf::from(&copy.path),
        None => std::path::PathBuf::from(agent.project?),
    };
    let tree = super::project::snapshot(&dir).await?;
    Some((dir, tree))
}

/// After the turn: if it changed files in the project, one card saying which.
/// Runs however the turn ended; edits made before a Stop are still made.
///
/// `result`: the turn's staged result card. It rides on the change card (with
/// the staged message's id, which its copied files are filed under) and
/// `None` comes back; with no change card it comes back to be recorded alone.
pub(super) async fn record_changes(
    app: &AppHandle,
    agent_id: &str,
    project: std::path::PathBuf,
    from: String,
    result: Option<AgentMessage>,
) -> Option<AgentMessage> {
    // In a copy, the card lists everything in the copy so far.
    let copy = store::get(agent_id)
        .ok()
        .and_then(|a| a.copy)
        .filter(|c| std::path::Path::new(&c.path) == project);
    let summary = match &copy {
        Some(copy) => super::task::record_turn(agent_id, copy, &from).await,
        None => super::project::summary(&project, &from).await,
    };
    let Some(summary) = summary else {
        return result;
    };
    let files = match summary.file_count {
        1 => "1 file".to_string(),
        n => format!("{n} files"),
    };
    let name = super::project::folder_name(&summary.project);
    let text = match copy {
        Some(_) => format!("Changed {files} in a copy of {name}"),
        None => format!("Changed {files} in {name}"),
    };
    let mut message = new_message(agent_id, MessageKind::Changes, text);
    message.changes = Some(summary);
    if let Some(card) = result {
        message = super::results::ride_on(message, card);
    }
    let _ = record(app, message);
    None
}

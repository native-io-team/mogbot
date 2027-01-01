//! A message the user just sent, between its line in the chat and its place
//! in the agent's queue. Sending writes the line first, then does a few
//! other things (a typed yes, an answer to the engine's question) before the
//! message is queued and the queue saved. An app that died in between left
//! a line in the chat that nobody answered and nothing flagged; the long
//! unattended run (`examples/agents_fake/marathon.rs`) found it 10 times in
//! about 160 kills.
//!
//! So a send leaves a note (`<home>/sending/<message id>.json`) before its
//! line is written, and takes it away once the message is queued or answered
//! some other way ([`Sending`]'s drop). A note still there at launch is a
//! message the chat shows as sent that no queue holds: it goes back in the
//! queue, and recovery says so, like any message still waiting when the app
//! closed (`recovery::resent_note`).

use super::*;

fn folder(agent_id: &str) -> Option<std::path::PathBuf> {
    store::agent_home(agent_id).ok().map(|h| h.join("sending"))
}

/// The note for one send, taken away when this is dropped: on every way out
/// of the send, whether it was queued, answered a question, or failed.
pub struct Sending {
    path: Option<std::path::PathBuf>,
}

impl Drop for Sending {
    fn drop(&mut self) {
        if let Some(path) = self.path.take() {
            let _ = std::fs::remove_file(path);
        }
    }
}

/// Leave the note for a message about to be written into the chat. Best
/// effort: a note that can't be written costs only this safety net.
pub fn sending(
    agent_id: &str,
    message_id: &str,
    prompt: &str,
    typed: Option<&str>,
    conversation: &str,
) -> Sending {
    let Some(dir) = folder(agent_id) else {
        return Sending { path: None };
    };
    let mut inbound = user_inbound(message_id, prompt.to_string(), typed.map(String::from));
    inbound.conversation = Some(conversation.to_string());
    let path = dir.join(format!("{message_id}.json"));
    let written = serde_json::to_value(&inbound)
        .and_then(|mut v| {
            secrets::redact_value(&mut v);
            serde_json::to_vec(&v)
        })
        .ok()
        .is_some_and(|json| store::write_atomic(&path, &json).is_ok());
    if !written {
        tracing::warn!(agent = %agent_id, "[Agents] couldn't note a send in progress");
    }
    Sending {
        path: written.then_some(path),
    }
}

/// At launch: the messages the chat shows as sent that neither the saved
/// queue (`queued`) nor a cut-off turn (`taken`) holds. Every note is
/// removed; one for a message that never reached the chat is dropped.
pub(super) fn take_unsent(agent_id: &str, queued: &[Inbound], taken: &[String]) -> Vec<Inbound> {
    let Some(dir) = folder(agent_id) else {
        return Vec::new();
    };
    let mut notes: Vec<Inbound> = Vec::new();
    for entry in std::fs::read_dir(&dir).into_iter().flatten().flatten() {
        let path = entry.path();
        if let Some(note) = std::fs::read(&path)
            .ok()
            .and_then(|b| serde_json::from_slice::<Inbound>(&b).ok())
        {
            notes.push(note);
        }
        let _ = std::fs::remove_file(&path);
    }
    let _ = std::fs::remove_dir(&dir);
    notes.retain(|n| {
        !n.id.is_empty()
            && !queued.iter().any(|q| q.id == n.id)
            && !taken.iter().any(|t| *t == n.id)
    });
    if notes.is_empty() {
        return notes;
    }
    // Only what the chat shows: a send cut off before its line was written
    // was never shown as sent.
    let ids: Vec<String> = notes.iter().map(|n| n.id.clone()).collect();
    let shown: Vec<String> = store::messages_where(agent_id, &|m| ids.contains(&m.id))
        .unwrap_or_default()
        .into_iter()
        .map(|m| m.id)
        .collect();
    notes.retain(|n| shown.contains(&n.id));
    notes.sort_by(|a, b| {
        shown
            .iter()
            .position(|s| *s == a.id)
            .cmp(&shown.iter().position(|s| *s == b.id))
    });
    if !notes.is_empty() {
        tracing::warn!(
            agent = %agent_id,
            count = notes.len(),
            "[Agents] sent messages the last run never queued: queued now"
        );
    }
    notes
}

#[cfg(test)]
#[path = "sending_tests.rs"]
mod tests;

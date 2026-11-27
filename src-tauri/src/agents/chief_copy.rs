//! Every card another agent asks also shows in the Chief of Staff's chat, so
//! one place answers them all (designs/chief-cards/spec-chief-approvals.md).
//!
//! The copy is the same request, not a new one: a line in the Chief's chat
//! carrying the card as a [`DecideItem`], read live from the asking agent's
//! chat ([`super::admin::apply`]) and answered under that agent's id, through
//! the one claim every copy goes through (`answer_gate`). The first answer
//! wins; the other chat shows it answered. A secret card is never copied: the
//! Chief's chat gets one line pointing to the agent's chat, where the masked
//! field is, so no other chat ever takes the value.

use tauri::AppHandle;

use super::admin::DecideItem;
use super::runner;
use super::store::{self, Agent, AgentMessage, AgentRef, MessageKind};

/// What the Chief's chat shows for one card asked in another agent's chat.
#[derive(Debug, Clone, PartialEq)]
pub enum Copy {
    /// The card itself, answerable there (boxed: a card is ~2.4 KB, a pointer 24 B).
    Card(Box<DecideItem>),
    /// A secret: a line that sends the user to the agent's chat.
    Pointer(String),
}

/// The line for a secret card: where to go, never the field.
pub fn secret_line(name: &str) -> String {
    format!("{name} needs a secret. Open its chat to enter it.")
}

/// Pure: whether `card`, just asked in `asker`'s chat, is copied to the
/// Chief's, and as what. Not the Chief's own cards (it is the Chief's chat),
/// not a session prompt (`decisions` already posts it in every chat it names),
/// not an import's consent or review (the Chief's alone), not a line in a
/// room (the room is already where the user answers its members), and only
/// while it waits.
pub fn copy_for(asker: &Agent, card: &AgentMessage) -> Option<Copy> {
    if asker.is_main || card.kind != MessageKind::Approval || card.room.is_some() {
        return None;
    }
    let approval = card.approval.as_ref()?;
    if approval.status != store::ApprovalStatus::Pending
        || approval.prompt.is_some()
        || approval.connector.is_some()
    {
        return None;
    }
    if approval.secret.is_some() {
        return Some(Copy::Pointer(secret_line(&asker.name)));
    }
    Some(Copy::Card(Box::new(DecideItem {
        agent_id: asker.id.clone(),
        agent_name: asker.name.clone(),
        approval: approval.clone(),
    })))
}

/// The Chief's line for a [`Copy`]: a card line has no words of its own
/// (the card says it all, under the asking agent's key and name); a secret's
/// pointer names the agent, so its chat opens from the line.
pub fn line_for(chief_id: &str, asker: &Agent, copy: Copy) -> AgentMessage {
    match copy {
        Copy::Card(item) => {
            let mut line = runner::new_message(chief_id, MessageKind::Agent, String::new());
            line.decide = vec![*item];
            line
        }
        Copy::Pointer(text) => {
            let mut line = runner::new_message(chief_id, MessageKind::Note, text);
            line.peer = Some(AgentRef {
                id: asker.id.clone(),
                name: asker.name.clone(),
            });
            line
        }
    }
}

/// After a card is recorded in its agent's chat: its copy in the Chief's,
/// quietly (the card itself already notified). Whether one was written.
pub fn copy(app: &AppHandle, card: &AgentMessage) -> bool {
    if card.kind != MessageKind::Approval {
        return false;
    }
    let Ok(all) = store::list() else {
        return false;
    };
    let Some(asker) = all.iter().find(|a| a.id == card.agent_id) else {
        return false;
    };
    let Some(chief) = all.iter().find(|a| a.is_main) else {
        return false;
    };
    let Some(copy) = copy_for(asker, card) else {
        return false;
    };
    runner::record_quietly(app, line_for(&chief.id, asker, copy)).is_ok()
}

#[cfg(test)]
#[path = "chief_copy_tests.rs"]
mod tests;

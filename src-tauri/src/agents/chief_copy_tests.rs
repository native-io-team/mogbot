use super::*;
use serde_json::json;

fn agent(id: &str, name: &str, is_main: bool) -> Agent {
    serde_json::from_value(json!({
        "id": id, "name": name, "role": "", "shape": 0, "color": "red",
        "createdAt": 0, "isMain": is_main
    }))
    .unwrap()
}

fn asked(agent_id: &str, approval: serde_json::Value) -> AgentMessage {
    let mut m = runner::new_message(agent_id, MessageKind::Approval, String::new());
    m.approval = Some(serde_json::from_value(approval).unwrap());
    m
}

fn plain(status: &str) -> serde_json::Value {
    json!({ "requestId": "r1", "title": "Post to the feed?", "detail": "x", "status": status })
}

fn secret() -> serde_json::Value {
    json!({
        "requestId": "k1", "title": "Secure input · kite_key", "detail": "x", "status": "pending",
        "secret": { "name": "kite_key", "purpose": "Read the Kite dashboard", "kind": "api_key", "fields": [], "reference": "" }
    })
}

#[test]
fn another_agents_waiting_card_is_copied_whole_under_its_name() {
    let lead = agent("lead", "Lead Gen", false);
    let card = asked("lead", plain("pending"));
    let Some(Copy::Card(item)) = copy_for(&lead, &card) else {
        panic!("expected the card itself");
    };
    assert_eq!(item.agent_id, "lead");
    assert_eq!(item.agent_name, "Lead Gen");
    assert_eq!(item.approval.request_id, "r1");
    assert_eq!(Some(&item.approval), card.approval.as_ref());
}

#[test]
fn the_chiefs_own_cards_are_not_copied_into_its_own_chat() {
    let chief = agent("chief", "Chief of Staff", true);
    assert_eq!(copy_for(&chief, &asked("chief", plain("pending"))), None);
}

#[test]
fn only_a_waiting_card_is_copied() {
    let lead = agent("lead", "Lead Gen", false);
    for status in ["allowed", "denied", "expired"] {
        assert_eq!(
            copy_for(&lead, &asked("lead", plain(status))),
            None,
            "{status}"
        );
    }
}

#[test]
fn a_room_card_stays_in_its_room() {
    let lead = agent("lead", "Lead Gen", false);
    let mut card = asked("lead", plain("pending"));
    card.room = Some("room-1".into());
    assert_eq!(copy_for(&lead, &card), None);
}

#[test]
fn a_line_that_is_not_a_card_is_never_copied() {
    let lead = agent("lead", "Lead Gen", false);
    let mut line = asked("lead", plain("pending"));
    line.kind = MessageKind::Agent;
    assert_eq!(copy_for(&lead, &line), None);
}

#[test]
fn a_secret_card_is_only_a_pointer_to_the_agents_chat() {
    let lead = agent("lead", "Lead Gen", false);
    let copy = copy_for(&lead, &asked("lead", secret())).unwrap();
    assert_eq!(
        copy,
        Copy::Pointer("Lead Gen needs a secret. Open its chat to enter it.".into())
    );
    let line = line_for("chief", &lead, copy);
    assert_eq!(line.agent_id, "chief");
    assert_eq!(line.kind, MessageKind::Note);
    assert!(
        line.approval.is_none() && line.decide.is_empty(),
        "no copy holds the field"
    );
    assert_eq!(line.peer.as_ref().map(|p| p.id.as_str()), Some("lead"));
}

#[test]
fn a_card_line_in_the_chiefs_chat_has_no_words_and_carries_the_card() {
    let lead = agent("lead", "Lead Gen", false);
    let card = asked("lead", plain("pending"));
    let line = line_for("chief", &lead, copy_for(&lead, &card).unwrap());
    assert_eq!(line.agent_id, "chief");
    assert_eq!(line.kind, MessageKind::Agent);
    assert!(line.text.is_empty());
    assert!(
        line.approval.is_none(),
        "not a second card: the Chief's pending count stays"
    );
    assert_eq!(line.decide.len(), 1);
    assert_eq!(line.decide[0].agent_id, "lead");
}

/// Source check: the copy is made once per card, for the card as recorded
/// with its notification, never for a quiet copy (which would copy copies).
#[test]
fn record_copies_a_card_only_when_it_is_announced() {
    let src = include_str!("runner/record.rs");
    let at = src
        .find("crate::agents::chief_copy::copy(app, &message);")
        .expect("record_as copies cards to the Chief");
    let before = &src[..at];
    let guard = before.rfind("if alert {").expect("guarded");
    assert!(
        at - guard < 40,
        "the copy sits directly under `if alert`: {}",
        &src[guard..at]
    );
    assert_eq!(src.matches("chief_copy::copy(").count(), 1);
}

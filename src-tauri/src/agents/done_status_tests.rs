use super::*;
use crate::agents::checker::BarSource;
use crate::agents::runner::new_message;

fn m(kind: MessageKind, text: &str) -> AgentMessage {
    new_message("a1", kind, text)
}

#[test]
fn the_ask_is_the_users_newest_line_read_by_the_lines_before_it() {
    let mut page = vec![m(MessageKind::User, "old ask")];
    for i in 0..8 {
        page.push(m(MessageKind::Agent, &format!("reply {i}")));
    }
    page.push(m(MessageKind::Note, "Interrupted"));
    page.push(m(MessageKind::User, "Where?!"));
    let (ask, before) = ask_and_before(&page, "Designer").unwrap();
    assert_eq!(ask.text, "Where?!");
    // The newest six, oldest first, named; notes left out.
    assert_eq!(before.len(), checker::MAX_BEFORE);
    assert_eq!(before.first().unwrap(), "Designer: reply 2");
    assert_eq!(before.last().unwrap(), "Designer: reply 7");
}

#[test]
fn an_ask_already_answered_or_empty_gets_no_line() {
    let page = vec![
        m(MessageKind::User, "send it"),
        m(MessageKind::Agent, "Sent."),
    ];
    assert!(ask_and_before(&page, "X").is_none());
    let page = vec![m(MessageKind::User, "  ")];
    assert!(ask_and_before(&page, "X").is_none());
    assert!(ask_and_before(&[m(MessageKind::Agent, "hi")], "X").is_none());
    // A room's line is never this chat's ask.
    let mut roomed = m(MessageKind::User, "in the room");
    roomed.room = Some("r1".into());
    assert!(ask_and_before(&[roomed], "X").is_none());
}

#[test]
fn running_until_closed_then_claimed_never_verified() {
    let mut j = Job::new("a1", "msg:1", "ask", "The link.", BarSource::Written, 1);
    assert_eq!(shown(&j).state, DoneState::Running);
    j.status = Status::Claimed;
    assert_eq!(shown(&j).state, DoneState::Claimed);
    // Even a job a checker verified reads Claimed here: no screen says
    // Verified until a checker passes its eval.
    j.status = Status::Verified;
    assert_eq!(shown(&j).state, DoneState::Claimed);
    assert_eq!(shown(&j).text, "The link.");
}

#[test]
fn each_user_message_gets_its_own_line_and_nothing_else_does() {
    let ask = m(MessageKind::User, "the pictures");
    let other = m(MessageKind::User, "thanks");
    let reply = m(MessageKind::Agent, "Here.");
    let mut j = Job::new(
        "a1",
        &task_id(&ask.id),
        "the pictures",
        "The pictures.",
        BarSource::Written,
        1,
    );
    j.ask_msg = Some(ask.id.clone());
    let mut page = vec![ask, reply, other];
    apply_jobs(&[j], &mut page);
    assert_eq!(page[0].done_check.as_ref().unwrap().text, "The pictures.");
    assert!(page[1].done_check.is_none());
    assert!(page[2].done_check.is_none());
    // Shown, never kept: the log line carries no done-check.
    let raw = serde_json::to_string(&m(MessageKind::User, "x")).unwrap();
    assert!(!raw.contains("doneCheck"));
    let shown = serde_json::to_value(&page[0]).unwrap();
    assert_eq!(shown["doneCheck"]["state"], "running");
}

#[test]
fn none_means_not_an_ask() {
    assert!(checker::is_not_an_ask("none"));
    assert!(checker::is_not_an_ask(" None. "));
    assert!(!checker::is_not_an_ask(
        "None of the pictures, or why not and when."
    ));
    assert!(!checker::is_not_an_ask("The link."));
}

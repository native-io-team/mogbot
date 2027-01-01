use super::*;

fn scratch(f: impl FnOnce()) {
    let _serial = store::tests_lock();
    let dir = tempfile::tempdir().unwrap();
    store::set_root_for_tests(Some(dir.path().to_path_buf()));
    f();
    store::set_root_for_tests(None);
}

fn agent() -> store::Agent {
    store::create(store::NewAgent {
        name: "Sender".into(),
        role: String::new(),
        instructions: String::new(),
        shape: None,
        color: None,
        is_main: false,
    })
    .unwrap()
}

/// A line in the chat for a message, as `agents_send` writes it.
fn shown(agent_id: &str, text: &str) -> AgentMessage {
    let m = new_message(agent_id, MessageKind::User, text);
    store::append_message(&m).unwrap();
    m
}

#[test]
fn a_finished_send_leaves_nothing_behind() {
    scratch(|| {
        let a = agent();
        let m = shown(&a.id, "hello");
        drop(sending(&a.id, &m.id, "hello", Some("hello"), "c1"));
        assert!(take_unsent(&a.id, &[], &[]).is_empty());
    });
}

#[test]
fn a_send_cut_off_after_its_line_is_queued_at_launch() {
    scratch(|| {
        let a = agent();
        let m = shown(&a.id, "do the thing");
        // The app died here: the note was never taken away.
        std::mem::forget(sending(
            &a.id,
            &m.id,
            "do the thing",
            Some("do the thing"),
            "c1",
        ));
        let back = take_unsent(&a.id, &[], &[]);
        assert_eq!(back.len(), 1);
        assert_eq!(back[0].id, m.id);
        assert_eq!(back[0].text, "do the thing");
        assert_eq!(back[0].conversation.as_deref(), Some("c1"));
        assert!(matches!(back[0].from, From::User));
        // Read once: the next launch finds nothing.
        assert!(take_unsent(&a.id, &[], &[]).is_empty());
    });
}

#[test]
fn a_send_cut_off_before_its_line_is_dropped() {
    scratch(|| {
        let a = agent();
        let id = store::new_id();
        std::mem::forget(sending(&a.id, &id, "never shown", None, "c1"));
        assert!(take_unsent(&a.id, &[], &[]).is_empty());
    });
}

#[test]
fn a_message_already_queued_or_taken_is_not_sent_twice() {
    scratch(|| {
        let a = agent();
        let queued = shown(&a.id, "in the inbox");
        let taken = shown(&a.id, "in the turn");
        std::mem::forget(sending(&a.id, &queued.id, "in the inbox", None, "c1"));
        std::mem::forget(sending(&a.id, &taken.id, "in the turn", None, "c1"));
        let mut inbox = user_inbound(&queued.id, "in the inbox".into(), None);
        inbox.conversation = Some("c1".into());
        assert!(take_unsent(&a.id, &[inbox], std::slice::from_ref(&taken.id)).is_empty());
    });
}

#[test]
fn several_cut_off_sends_come_back_in_the_order_they_were_sent() {
    scratch(|| {
        let a = agent();
        let first = shown(&a.id, "first");
        let second = shown(&a.id, "second");
        std::mem::forget(sending(&a.id, &second.id, "second", None, "c1"));
        std::mem::forget(sending(&a.id, &first.id, "first", None, "c1"));
        let back: Vec<String> = take_unsent(&a.id, &[], &[])
            .into_iter()
            .map(|m| m.text)
            .collect();
        assert_eq!(back, ["first", "second"]);
    });
}

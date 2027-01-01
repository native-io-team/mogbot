//! Rooms on the runner (child of runner.rs): a room ask is an ordinary turn
//! in the member's own conversation for that room, and whatever that turn
//! records belongs to the room's thread.
use super::*;
use crate::agents::independence::Level;
use crate::agents::rooms::{self, Asker, RoomRef};

fn scratch(f: impl FnOnce()) {
    let _serial = store::tests_lock();
    let dir = tempfile::tempdir().unwrap();
    store::set_root_for_tests(Some(dir.path().to_path_buf()));
    f();
    store::set_root_for_tests(None);
}

fn agent(name: &str) -> store::Agent {
    store::create(store::NewAgent {
        name: name.into(),
        role: String::new(),
        instructions: String::new(),
        shape: None,
        color: None,
        is_main: false,
    })
    .unwrap()
}

fn asked(room: &str, text: &str, hop: u8, asker: Asker, cap: Option<Level>) -> Inbound {
    let room = RoomRef {
        room_id: room.into(),
        hop,
        asker,
    };
    room_inbound(text.into(), room, false, cap)
}

fn queue(id: &str, items: Vec<Inbound>) {
    let mut runtimes = RUNTIMES.lock().unwrap();
    let r = runtimes.entry(id.to_string()).or_default();
    r.queue = items.into();
    r.running = true;
}

fn forget(id: &str) {
    RUNTIMES.lock().unwrap().remove(id);
}

#[test]
fn the_users_room_ask_is_a_turn_in_the_members_room_conversation() {
    scratch(|| {
        let a = agent("Finance");
        std::fs::create_dir_all(store::agent_home(&a.id).unwrap()).unwrap();
        queue(
            &a.id,
            vec![asked("r1", "Close the month?", 0, Asker::User, None)],
        );
        let batch = take_batch(&a.id).unwrap();
        assert_eq!(batch.conversation.as_deref(), Some("room-r1"));
        let (room, asks) = batch.room.expect("a room turn");
        assert_eq!(room.room_id, "r1");
        assert_eq!(asks, [(Asker::User, "Close the month?".to_string())]);
        // The room's prompt is written when the turn starts, from the room.
        assert!(!batch.prompt.contains("Close the month?"));
        assert!(batch.user_said.is_empty(), "never the labels-only guard's");
        let rt = RUNTIMES.lock().unwrap();
        let r = rt.get(&a.id).unwrap();
        assert!(r.user_asked);
        assert_eq!(r.level_cap, None, "the member's own level");
        assert_eq!(
            r.prompt
                .as_deref()
                .map(|p| p.contains("[The user asked you]")),
            Some(true)
        );
        drop(rt);
        forget(&a.id);
    });
}

#[test]
fn a_member_brought_in_carries_its_hop_and_the_lower_level_and_is_not_the_user() {
    scratch(|| {
        let b = agent("Ops");
        std::fs::create_dir_all(store::agent_home(&b.id).unwrap()).unwrap();
        let handed = asked(
            "r1",
            "@Ops can you check the numbers?",
            3,
            Asker::Agent {
                name: "Finance".into(),
            },
            Some(Level::Often),
        );
        // Paused, a member's hand-over waits for Resume; the user's own runs.
        assert_eq!(super::paused::fate(&handed), super::paused::Fate::Hold);
        assert_eq!(
            super::paused::fate(&asked("r1", "hi", 0, Asker::User, None)),
            super::paused::Fate::Run
        );
        queue(&b.id, vec![handed]);
        let batch = take_batch(&b.id).unwrap();
        assert_eq!(batch.room.unwrap().0.hop, 3);
        let rt = RUNTIMES.lock().unwrap();
        let r = rt.get(&b.id).unwrap();
        assert_eq!(
            r.hop, 3,
            "a message_agent from it can't start a fresh chain"
        );
        assert_eq!(r.level_cap, Some(Level::Often));
        assert!(!r.user_asked, "another member's words are not the user's");
        assert!(r.user_text.is_empty());
        drop(rt);
        forget(&b.id);
    });
}

#[test]
fn a_turn_answers_one_room_or_its_own_chat_never_both() {
    scratch(|| {
        let a = agent("Finance");
        std::fs::create_dir_all(store::agent_home(&a.id).unwrap()).unwrap();
        let mut own = user_inbound("u1", "In my own chat".into(), None);
        own.conversation = Some(conversations::FIRST.into());
        queue(
            &a.id,
            vec![
                asked("r1", "In the room", 0, Asker::User, None),
                own,
                asked("r2", "In another room", 0, Asker::User, None),
            ],
        );
        let first = take_batch(&a.id).unwrap();
        assert_eq!(first.conversation.as_deref(), Some("room-r1"));
        let rt = RUNTIMES.lock().unwrap();
        assert_eq!(
            rt.get(&a.id).unwrap().queue.len(),
            2,
            "the rest waits, in order"
        );
        drop(rt);
        forget(&a.id);
    });
}

#[test]
fn a_rooms_stop_drops_only_what_was_asked_there() {
    scratch(|| {
        let a = agent("Finance");
        std::fs::create_dir_all(store::agent_home(&a.id).unwrap()).unwrap();
        let mut own = user_inbound("u1", "Mine".into(), None);
        own.conversation = Some(conversations::FIRST.into());
        queue(
            &a.id,
            vec![asked("r1", "Room ask", 0, Asker::User, None), own],
        );
        RUNTIMES.lock().unwrap().get_mut(&a.id).unwrap().running = false;
        assert!(queued_for_room(&a.id, &rooms::conversation_id("r1")));
        assert!(!queued_for_room(&a.id, &rooms::conversation_id("r2")));
        let (stopped, dropped) = stop_in_room_queue(&a.id, "r1");
        assert!(!stopped);
        assert_eq!(dropped.len(), 1);
        let rt = RUNTIMES.lock().unwrap();
        let left: Vec<&str> = rt
            .get(&a.id)
            .unwrap()
            .queue
            .iter()
            .map(|m| m.text.as_str())
            .collect();
        assert_eq!(left, ["Mine"]);
        drop(rt);
        assert!(!queued_for_room(&a.id, &rooms::conversation_id("r1")));
        forget(&a.id);
    });
}

#[test]
fn what_a_room_turn_records_belongs_to_the_room_and_a_parked_step_shows_there() {
    scratch(|| {
        let a = agent("Finance");
        // The turn's conversation is loaded while it runs (`load_conversation`).
        store::update(&a.id, |x| {
            conversations::swap(x, &rooms::conversation_id("r1"));
        })
        .unwrap();
        // A go-live card for a parked step is recorded in the turn without
        // saying where (`parked::end_turn`, `record_in_turn`): stamped with
        // the loaded conversation, it is the room's.
        let card = conversations::stamped(&new_message(&a.id, MessageKind::Approval, ""));
        assert_eq!(room_of(&card).as_deref(), Some("r1"));
        let reply = conversations::stamped(&new_message(&a.id, MessageKind::Agent, "Done."));
        assert_eq!(room_of(&reply).as_deref(), Some("r1"));
        let error = conversations::stamped(&new_message(&a.id, MessageKind::Error, "Failed"));
        assert_eq!(
            room_of(&error).as_deref(),
            Some("r1"),
            "nothing goes silent there"
        );
        // What another member sent it there is shown as that member's ask.
        let sent = conversations::stamped(&new_message(&a.id, MessageKind::FromAgent, "Q"));
        assert_eq!(room_of(&sent), None);
        // Its own chat's lines are its own.
        let mut own = new_message(&a.id, MessageKind::Agent, "Hi");
        own.conversation = Some(conversations::FIRST.into());
        assert_eq!(room_of(&own), None);
        // Back to its own chat after the turn: nothing more is the room's.
        store::update(&a.id, |x| {
            conversations::swap(x, conversations::FIRST);
        })
        .unwrap();
        let note = conversations::stamped(&new_message(&a.id, MessageKind::Note, "Model changed"));
        assert_eq!(room_of(&note), None);
    });
}

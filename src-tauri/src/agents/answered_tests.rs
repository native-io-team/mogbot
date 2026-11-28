use super::*;

const DAY: i64 = 24 * 3600 * 1000;
const NOW: i64 = 1_800_000_000_000;

fn entry(q: &Asked, pick: &str, at: i64) -> Entry {
    Entry {
        key: q.key.clone(),
        owner: q.owner.clone(),
        owner_name: q.owner_name.clone(),
        words: q.words.clone(),
        refs: q.refs.clone(),
        pick: pick.into(),
        at,
        chat: "Chief of Staff".into(),
        card: Some("m1".into()),
        device: None,
    }
}

fn book(entries: Vec<Entry>) -> Book {
    Book { entries }
}

#[test]
fn a_key_is_the_owner_the_words_and_the_commit() {
    let k = key_for(
        "Mogbot Phone",
        "Should pictures sit where the words put them? (d428dae80)",
        "",
    );
    assert!(k.starts_with("mogbot-phone/"), "{k}");
    assert!(k.ends_with("@d428dae"), "{k}");
}

#[test]
fn rewording_the_filler_and_the_order_keeps_the_key() {
    let a = key_for(
        "Phone",
        "Do you want pictures where the words put them?",
        "",
    );
    let b = key_for("Phone", "Pictures where the words put them, ok?", "");
    assert_eq!(a, b);
}

#[test]
fn another_commit_or_issue_is_another_key() {
    let a = key_for("Phone", "Pictures where the words put them", "#111");
    let b = key_for("Phone", "Pictures where the words put them", "#112");
    assert_ne!(a, b);
}

#[test]
fn another_owner_is_another_key() {
    assert_ne!(
        key_for("Phone", "Where does staging live", ""),
        key_for("Desk", "Where does staging live", "")
    );
}

#[test]
fn commits_and_issues_are_read_from_the_words() {
    assert_eq!(
        refs_of("see D428DAE80 and #111, #89 too"),
        vec!["#111", "#89", "d428dae"]
    );
    // A plain word made of hex letters is not a commit.
    assert!(refs_of("a decade of facade defaced").is_empty());
}

#[test]
fn the_same_key_answered_earlier_is_a_repeat() {
    let q = asked("Phone", "Pictures where the words put them", "#111");
    let b = book(vec![entry(&q, "Yes, ship it", NOW - 2 * DAY)]);
    let again = asked(
        "Phone",
        "Should pictures go where the words put them?",
        "#111",
    );
    assert!(similar(&b, &again, NOW).is_some());
}

#[test]
fn a_reworded_question_with_the_same_references_is_still_a_repeat() {
    let q = asked(
        "Phone",
        "Where should the pictures sit in a long reply, by the words or at the end",
        "#111",
    );
    let b = book(vec![entry(&q, "By the words", NOW - DAY)]);
    let again = asked(
        "Phone",
        "Regarding a long reply, do pictures belong at the end or by the words",
        "#111",
    );
    assert_ne!(q.key, again.key, "this one only matches by likeness");
    assert!(similar(&b, &again, NOW).is_some());
}

#[test]
fn a_new_commit_or_issue_is_a_real_new_question() {
    let q = asked("Phone", "Pictures where the words put them", "#111");
    let b = book(vec![entry(&q, "Yes", NOW - DAY)]);
    let new = asked("Phone", "Pictures where the words put them", "#130");
    assert!(similar(&b, &new, NOW).is_none());
}

#[test]
fn a_loose_match_lapses_after_a_week_but_the_same_key_holds_a_month() {
    let q = asked(
        "Phone",
        "Where should the pictures sit in a long reply, by the words or at the end",
        "",
    );
    let b = book(vec![entry(&q, "By the words", NOW - 10 * DAY)]);
    let loose = asked(
        "Phone",
        "Regarding a long reply, do pictures belong at the end or by the words",
        "",
    );
    assert!(similar(&b, &loose, NOW).is_none());
    assert!(similar(&b, &q, NOW).is_some());
    assert!(
        similar(&b, &q, NOW + 25 * DAY).is_none(),
        "gone after 30 days"
    );
}

#[test]
fn another_owners_answer_never_blocks() {
    let q = asked("Phone", "Where does staging live", "");
    let b = book(vec![entry(&q, "Vercel", NOW)]);
    assert!(similar(&b, &asked("Desk", "Where does staging live", ""), NOW).is_none());
}

#[test]
fn the_refusal_and_the_line_carry_the_earlier_answer() {
    let q = asked("Phone", "Where does staging live", "");
    let e = entry(&q, "Vercel", NOW - 2 * DAY);
    assert_eq!(
        already_line(&e, NOW),
        "Already answered: Vercel (2 days ago, in Chief of Staff)"
    );
    let told = refusal(&e, NOW);
    assert!(
        told.contains("Already answered: Vercel") && told.contains("reask"),
        "{told}"
    );
}

#[test]
fn adding_the_same_key_replaces_and_old_ones_go() {
    let q = asked("Phone", "Where does staging live", "");
    let mut b = book(vec![entry(&q, "Netlify", NOW - 40 * DAY)]);
    add(&mut b, entry(&q, "Vercel", NOW), NOW);
    assert_eq!(b.entries.len(), 1);
    assert_eq!(b.entries[0].pick, "Vercel");
    let other = asked("Phone", "Which colour", "");
    b.entries.push(entry(&other, "Blue", NOW - 31 * DAY));
    prune(&mut b, NOW);
    assert_eq!(b.entries.len(), 1);
}

#[test]
fn the_tool_lists_newest_first_and_narrows_by_owner_and_topic() {
    let a = asked("Phone", "Where does staging live", "");
    let c = asked("Desk", "Which colour for the key", "");
    let b = book(vec![
        entry(&a, "Vercel", NOW - 3 * DAY),
        entry(&c, "Blue", NOW - DAY),
    ]);
    let all = render(&b, None, None, NOW);
    assert!(
        all.find("Blue").unwrap() < all.find("Vercel").unwrap(),
        "{all}"
    );
    let phone = render(&b, Some("phone"), None, NOW);
    assert!(
        phone.contains("Vercel") && !phone.contains("Blue"),
        "{phone}"
    );
    let topic = render(&b, None, Some("colour"), NOW);
    assert!(
        topic.contains("Blue") && !topic.contains("Vercel"),
        "{topic}"
    );
    assert!(render(&b, None, Some("zebra"), NOW).starts_with("Nothing answered"));
}

#[test]
fn every_agents_briefing_says_check_first_and_the_chiefs_adds_the_latest_in_600() {
    assert!(briefing(&Book::default(), true, NOW).is_none());
    let mut b = Book::default();
    for i in 0..30 {
        let q = asked(
            "Phone",
            &format!("Question number {i} about something long and wordy here"),
            "",
        );
        add(
            &mut b,
            entry(&q, "A fairly long pick in the user's own words", NOW - i),
            NOW,
        );
    }
    let agent = briefing(&b, false, NOW).unwrap();
    assert!(
        agent.contains("answered_questions") && !agent.contains("Latest"),
        "{agent}"
    );
    let chief = briefing(&b, true, NOW).unwrap();
    assert!(
        chief.contains("Latest:") && chief.chars().count() <= BRIEFING_CAP,
        "{}",
        chief.chars().count()
    );
}

#[test]
fn record_answer_needs_the_users_own_typed_words() {
    assert!(typed_pick_ok(None, "Vercel").is_err());
    assert!(typed_pick_ok(Some("go with vercel for staging"), "Vercel").is_ok());
    assert!(typed_pick_ok(Some("go with vercel"), "Netlify please").is_err());
    assert!(typed_pick_ok(Some("go with vercel"), "  ").is_err());
}

#[test]
fn a_record_answer_call_names_its_question_by_key_or_by_words() {
    let by_key = asked_from_args(
        &serde_json::json!({ "key": "phone/staging-live@#111" }),
        "Chief",
    )
    .unwrap();
    assert_eq!(by_key.key, "phone/staging-live@#111");
    assert_eq!(by_key.owner, "phone");
    let by_words = asked_from_args(
        &serde_json::json!({ "question": "Where does staging live", "owner": "Phone" }),
        "Chief",
    )
    .unwrap();
    assert_eq!(
        by_words.key,
        key_for("Phone", "Where does staging live", "")
    );
    assert!(asked_from_args(&serde_json::json!({}), "Chief").is_none());
}

fn card_message(chat: &str, question: &str) -> store::AgentMessage {
    let mut m = super::super::runner::new_message(chat, store::MessageKind::Agent, "");
    m.blocks = Some(serde_json::json!({
        "v": 1,
        "items": [{ "kind": "choices", "question": question, "options": [{ "label": "Yes", "reply": "Yes" }, { "label": "No", "reply": "No" }] }]
    }));
    m
}

#[test]
fn an_answer_on_a_card_is_written_down_for_every_chat() {
    let _serial = store::tests_lock();
    let dir = tempfile::tempdir().unwrap();
    store::set_root_for_tests(Some(dir.path().to_path_buf()));
    let card = card_message("a1", "Where should staging live?");
    let log = vec![card.clone()];
    assert!(record_from_log(&log, &card.id, "Vercel", "Chief of Staff"));
    let book = read();
    store::set_root_for_tests(None);
    assert_eq!(book.entries.len(), 1);
    assert_eq!(book.entries[0].pick, "Vercel");
    assert_eq!(book.entries[0].chat, "Chief of Staff");
    assert_eq!(book.entries[0].card.as_deref(), Some(card.id.as_str()));
}

#[test]
fn a_message_that_asks_nothing_writes_nothing() {
    let _serial = store::tests_lock();
    let dir = tempfile::tempdir().unwrap();
    store::set_root_for_tests(Some(dir.path().to_path_buf()));
    let plain = super::super::runner::new_message("a1", store::MessageKind::Agent, "hello");
    let ok = record_from_log(&[plain.clone()], &plain.id, "yes", "Chief");
    let missing = record_from_log(&[], "nope", "yes", "Chief");
    let book = read();
    store::set_root_for_tests(None);
    assert!(!ok && !missing && book.entries.is_empty());
}

/// `send_in` must call it for every card it answers, before the Chief's own
/// branch: the one place every device's answer passes.
#[test]
fn send_in_records_every_answered_card() {
    let src = include_str!("../commands/agents.rs");
    let at = src
        .find("agents::answered::record_from_log(")
        .expect("send_in records the answer");
    let chief = src
        .find("if recipient.is_main && message.attachments.is_empty()")
        .expect("the Chief's branch");
    assert!(
        at < chief,
        "the answer is written before the Chief's branch can return"
    );
    // Inside the `if let Some(card) = message.answers` block that opens it:
    // the opener is the nearest one before the call, and nothing closes it in between.
    let opener = "if let Some(card) = message.answers.clone() {";
    let open = src[..at]
        .rfind(opener)
        .expect("only for a message that answers a card");
    let between = &src[open..at];
    assert!(
        !between.lines().any(|l| l == "    }"),
        "the record sits beside the answered branch, not inside it"
    );
}

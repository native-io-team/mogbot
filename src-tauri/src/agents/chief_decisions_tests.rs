use super::*;
use serde_json::json;

fn agent(id: &str, name: &str, is_main: bool) -> Agent {
    serde_json::from_value(json!({
        "id": id, "name": name, "role": "", "shape": 0, "color": "red",
        "createdAt": 0, "isMain": is_main
    }))
    .unwrap()
}

fn team() -> Vec<Agent> {
    vec![
        agent("chief", "Chief of Staff", true),
        agent("nb", "Native Builder", false),
        agent("lead", "Lead Gen", false),
    ]
}

fn ids() -> impl FnMut() -> String {
    let mut n = 0;
    move || {
        n += 1;
        format!("d{n}")
    }
}

/// One item, its pick second as the Chief wrote it.
fn item(owner: &str, question: &str) -> Value {
    json!({
        "owner": owner,
        "explanation": "Where the staging site lives. Vercel already runs Native App.",
        "question": question,
        "options": [
            { "label": "Netlify", "example": "Works, but needs a second login." },
            { "label": "Vercel", "example": "Each push gives a preview link.", "why": "Native App already runs there.", "recommended": true }
        ]
    })
}

fn queued(n: usize) -> Queue {
    let list: Vec<Value> = (0..n)
        .map(|i| item("Native Builder", &format!("Question {i}?")))
        .collect();
    let mut q = Queue::default();
    add(
        &mut q,
        parse(&json!({ "items": list }), &team(), ids()).unwrap(),
    )
    .unwrap();
    q
}

/// Show the next one, as `show_next` does, on card `card`.
fn show(q: &mut Queue, card: &str) -> Option<usize> {
    let i = next_to_show(q)?;
    q.items[i].state = State::Shown;
    q.items[i].card = Some(card.to_string());
    Some(i)
}

#[test]
fn the_chiefs_pick_comes_first_with_its_why_and_the_owner_by_name() {
    let items = parse(
        &json!({ "items": [item("native builder", "Where should staging live?")] }),
        &team(),
        ids(),
    )
    .unwrap();
    let it = &items[0];
    assert_eq!(it.owner.id, "nb");
    assert_eq!(it.owner.name, "Native Builder");
    assert_eq!(it.options[0].label, "Vercel");
    assert!(it.options[0].recommended);
    assert_eq!(
        it.options[0].why.as_deref(),
        Some("Native App already runs there.")
    );
    assert_eq!(it.options[1].label, "Netlify");
    assert_eq!(
        it.options[1].reply, "Netlify",
        "a reply defaults to its label, as any choice"
    );
    assert_eq!((it.at, it.of), (1, 1));
    assert_eq!(step_line(it), None, "one alone has no 1 of 1");
}

#[test]
fn a_decision_needs_another_agent_a_pick_and_a_why() {
    let t = team();
    let err = |v: Value| parse(&json!({ "items": [v] }), &t, ids()).unwrap_err();
    assert!(err(item("Chief of Staff", "Q?")).contains("never you"));
    assert!(err(item("Nobody", "Q?")).contains("no agent called Nobody"));
    let mut no_pick = item("lead", "Q?");
    no_pick["options"][1]["recommended"] = json!(false);
    assert!(err(no_pick).contains("recommended"));
    let mut no_why = item("lead", "Q?");
    no_why["options"][1]["why"] = Value::Null;
    assert!(err(no_why).contains("`why`"));
    let mut long_why = item("lead", "Q?");
    long_why["options"][1]["why"] = json!("x".repeat(blocks::MAX_WHY + 1));
    assert!(err(long_why).contains("why"));
}

#[test]
fn queued_decisions_show_one_at_a_time_in_order() {
    let mut q = queued(3);
    assert_eq!(
        q.items
            .iter()
            .map(|i| step_line(i).unwrap())
            .collect::<Vec<_>>(),
        ["1 of 3", "2 of 3", "3 of 3"]
    );
    assert_eq!(show(&mut q, "c1"), Some(0));
    assert_eq!(
        next_to_show(&q),
        None,
        "never a second while one is on screen"
    );
    assert!(answered(&mut q, "c1"));
    assert_eq!(show(&mut q, "c2"), Some(1));
    assert_eq!(next_to_show(&q), None);
    assert!(later(&mut q, "c2"));
    assert_eq!(show(&mut q, "c3"), Some(2), "Not now moves on to the next");
    assert!(answered(&mut q, "c3"));
    assert_eq!(next_to_show(&q), None, "nothing left waiting");
    assert_eq!(q.items[1].state, State::Parked, "the parked one stays open");
}

#[test]
fn not_now_never_answers_even_a_send() {
    let mut v = item("lead", "Send the follow-up to Globex now?");
    v["options"] = json!([
        { "label": "Send it", "reply": "Send the follow-up now.", "example": "The email goes out now.", "why": "They asked yesterday.", "recommended": true },
        { "label": "Hold it", "example": "Nothing goes out." }
    ]);
    let mut q = Queue::default();
    add(
        &mut q,
        parse(&json!({ "items": [v] }), &team(), ids()).unwrap(),
    )
    .unwrap();
    show(&mut q, "c1");
    assert!(later(&mut q, "c1"));
    assert_eq!(q.items[0].state, State::Parked);
    assert_ne!(
        q.items[0].state,
        State::Answered,
        "Not now picks nothing, the Chief's pick included"
    );
    // Parked again: still parked, still open.
    assert!(later(&mut q, "c1"));
    assert_eq!(q.items[0].state, State::Parked);
    // The user's own pick later still counts, once.
    assert!(answered(&mut q, "c1"));
    assert!(!later(&mut q, "c1"), "an answered one never goes back");
    assert_eq!(q.items[0].state, State::Answered);
    // A Not now on a card that isn't a queued decision does nothing.
    assert!(!later(&mut q, "elsewhere"));
}

#[test]
fn a_full_queue_refuses_more() {
    let mut q = queued(MAX_ITEMS);
    let more = parse(
        &json!({ "items": (0..MAX_ITEMS).map(|_| item("lead", "Q?")).collect::<Vec<_>>() }),
        &team(),
        ids(),
    )
    .unwrap();
    assert!(add(&mut q, more).unwrap_err().contains("already open"));
}

#[test]
fn a_pick_on_the_chiefs_card_goes_to_its_owner() {
    let t = team();
    let it = &parse(
        &json!({ "items": [item("lead", "What should the follow-up say?")] }),
        &t,
        ids(),
    )
    .unwrap()[0];
    let mut set = blocks::parse(&message_args(it)).unwrap();
    blocks::check_owner(&mut set, &t[0], &t).unwrap();
    let mut card =
        super::super::runner::new_message("chief", MessageKind::Agent, it.explanation.clone());
    card.blocks = Some(serde_json::to_value(&set).unwrap());
    let plain = super::super::runner::new_message("chief", MessageKind::Agent, "Hi");
    let log = vec![plain.clone(), card.clone()];
    let owner = owner_of(&log, &card.id, &t).expect("the card's owner");
    assert_eq!(
        (owner.id.as_str(), owner.name.as_str()),
        ("lead", "Lead Gen")
    );
    // The block names it, so the card can say who for.
    let drawn = card.blocks.as_ref().unwrap()["items"][0].clone();
    assert_eq!(drawn["owner"], "lead");
    assert_eq!(drawn["ownerName"], "Lead Gen");
    assert_eq!(drawn["decision"], it.id.as_str());
    // A card with no owner, or one whose owner left the team, stays the Chief's.
    assert_eq!(owner_of(&log, &plain.id, &t), None);
    assert_eq!(owner_of(&log, "missing", &t), None);
    let without_lead: Vec<Agent> = t.iter().filter(|a| a.id != "lead").cloned().collect();
    assert_eq!(owner_of(&log, &card.id, &without_lead), None);
    assert_eq!(
        sent_line("Lead Gen", " Keep it short "),
        "Sent to Lead Gen: “Keep it short”"
    );
}

#[test]
fn only_the_chiefs_choices_name_an_owner() {
    let t = team();
    let args = json!({ "blocks": [{ "kind": "choices", "question": "Q?", "options": ["A", "B"], "owner": "Lead Gen" }] });
    let mut set = blocks::parse(&args).unwrap();
    assert!(blocks::check_owner(&mut set, &t[1], &t)
        .unwrap_err()
        .contains("Only the Chief"));
    let mut set = blocks::parse(&args).unwrap();
    blocks::check_owner(&mut set, &t[0], &t).unwrap();
    let Body::Choices(c) = &set.items[0].body else {
        panic!()
    };
    assert_eq!(c.owner.as_deref(), Some("lead"));
    let mut nobody = blocks::parse(&json!({ "blocks": [{ "kind": "choices", "question": "Q?", "options": ["A", "B"], "owner": "Nobody" }] })).unwrap();
    assert!(blocks::check_owner(&mut nobody, &t[0], &t).is_err());
}

/// "An example for every option": the Chief's prompt says so and the app
/// holds it, naming the option that has none.
#[test]
fn every_option_needs_an_example() {
    let t = team();
    let mut bare = item("lead", "Q?");
    bare["options"][0]["example"] = Value::Null;
    let e = parse(&json!({ "items": [bare] }), &t, ids()).unwrap_err();
    assert!(e.contains("options[1]") && e.contains("`example`"), "{e}");
    let kept = parse(&json!({ "items": [item("lead", "Q?")] }), &t, ids()).unwrap();
    assert_eq!(
        kept[0].options[0].example.as_deref(),
        Some("Each push gives a preview link.")
    );
    assert_eq!(
        kept[0].options[1].example.as_deref(),
        Some("Works, but needs a second login.")
    );
}

/// The shape the Chief used before: "Example: …" in `description` still
/// reads, as the example.
#[test]
fn an_old_example_in_the_description_moves_to_example() {
    let mut old = item("lead", "Q?");
    old["options"][0] =
        json!({ "label": "Netlify", "description": "Example: works, but needs a second login." });
    let it = &parse(&json!({ "items": [old] }), &team(), ids()).unwrap()[0];
    let netlify = it.options.iter().find(|o| o.label == "Netlify").unwrap();
    assert_eq!(
        netlify.example.as_deref(),
        Some("works, but needs a second login.")
    );
    assert_eq!(netlify.description, None);
}

/// The Chief's tool says the three things the card needs: one question per
/// item, an example on every option, its pick first.
#[test]
fn the_tool_tells_the_chief_one_question_an_example_each_and_its_pick() {
    assert!(DESCRIPTION.contains("ONE short question per item"));
    assert!(DESCRIPTION.contains("EVERY option has one"));
    assert!(DESCRIPTION.contains("pick first"));
    let schema = schema().to_string();
    assert!(
        schema.contains(r#""required":["label","example"]"#),
        "{schema}"
    );
}

// ---- never the same question twice (`answered`) ----

fn answered_book(
    owner: &str,
    question: &str,
    explanation: &str,
    pick: &str,
    at: i64,
) -> answered::Book {
    let q = answered::asked(owner, question, explanation);
    answered::Book {
        entries: vec![answered::Entry {
            key: q.key,
            owner: q.owner,
            owner_name: q.owner_name,
            words: q.words,
            refs: q.refs,
            pick: pick.into(),
            at,
            chat: "Native Builder".into(),
            card: None,
            device: None,
        }],
    }
}

#[test]
fn a_question_the_user_already_answered_is_not_queued_again() {
    let items = parse(
        &json!({ "items": [item("nb", "Where should staging live?")] }),
        &team(),
        ids(),
    )
    .unwrap();
    let book = answered_book(
        "Native Builder",
        "Where should staging live?",
        "Where the staging site lives. Vercel already runs Native App.",
        "Vercel",
        1_000,
    );
    let (kept, refused) = split_answered(items, &book, 1_000 + 3600 * 1000);
    assert!(kept.is_empty());
    assert_eq!(refused.len(), 1);
    assert!(
        refused[0].line.starts_with("Already answered: Vercel"),
        "{}",
        refused[0].line
    );
}

#[test]
fn a_reask_with_its_reason_is_queued_and_the_rest_are_keyed() {
    let mut a = item("nb", "Where should staging live?");
    a["reask"] = json!("Vercel's price changed");
    let b = item("lead", "Which list first?");
    let items = parse(&json!({ "items": [a, b] }), &team(), ids()).unwrap();
    let book = answered_book(
        "Native Builder",
        "Where should staging live?",
        "Where the staging site lives. Vercel already runs Native App.",
        "Vercel",
        1_000,
    );
    let (kept, refused) = split_answered(items, &book, 2_000);
    assert!(refused.is_empty());
    assert_eq!(kept.len(), 2);
    assert!(kept.iter().all(|i| !i.key.is_empty()));
    assert_eq!(kept[0].reask.as_deref(), Some("Vercel's price changed"));
    // The reason travels to the card.
    assert_eq!(
        message_args(&kept[0])["blocks"][0]["reask"],
        "Vercel's price changed"
    );
}

#[test]
fn another_owner_asking_the_same_words_is_not_a_repeat() {
    let items = parse(
        &json!({ "items": [item("lead", "Where should staging live?")] }),
        &team(),
        ids(),
    )
    .unwrap();
    let book = answered_book(
        "Native Builder",
        "Where should staging live?",
        "Where the staging site lives. Vercel already runs Native App.",
        "Vercel",
        1_000,
    );
    let (kept, _) = split_answered(items, &book, 2_000);
    assert_eq!(kept.len(), 1);
}

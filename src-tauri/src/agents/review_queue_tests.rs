use super::*;

const NOW: i64 = 1_800_000_000_000;
const SHA: &str = "d428dae";

fn queue() -> Queue {
    let mut q = Queue::default();
    shown(
        &mut q,
        "native/staging-site-live",
        "Where should the staging site live?",
        None,
        NOW,
    );
    shown(
        &mut q,
        "acme/fix-first-pricing",
        "Which fix first?",
        Some(SHA),
        NOW + 1,
    );
    q
}

#[test]
fn a_shown_item_keeps_the_users_exact_words_once_answered() {
    let mut q = queue();
    let words = "Vercel, and  keep it short — NOT Netlify";
    assert!(answered(
        &mut q,
        "native/staging-site-live",
        words,
        NOW + 10
    ));
    let item = q
        .items
        .iter()
        .find(|i| i.id == "native/staging-site-live")
        .unwrap();
    assert_eq!(item.status, Status::Answered);
    assert_eq!(item.words.as_deref(), Some(words));
    // The render carries them word for word.
    assert!(render(&q, RECAP_CAP, NOW + 20).contains(&format!("“{words}”")));
}

#[test]
fn an_answer_to_a_question_the_chief_never_showed_makes_no_item() {
    let mut q = queue();
    assert!(!answered(&mut q, "other/never-shown", "yes", NOW));
    assert_eq!(q.items.len(), 2);
}

#[test]
fn showing_again_never_moves_an_item_back() {
    let mut q = queue();
    answered(&mut q, "acme/fix-first-pricing", "A", NOW + 5);
    mark(&mut q, "acme/fix-first-pricing", Status::Live, SHA, NOW + 6).unwrap();
    shown(
        &mut q,
        "acme/fix-first-pricing",
        "Which fix first?",
        None,
        NOW + 50,
    );
    let item = q
        .items
        .iter()
        .find(|i| i.id == "acme/fix-first-pricing")
        .unwrap();
    assert_eq!(item.status, Status::Live);
    assert_eq!(item.words.as_deref(), Some("A"));
    assert_eq!(q.items.len(), 2);
}

#[test]
fn the_chief_cannot_call_an_unanswered_item_live_or_without_proof() {
    let mut q = queue();
    let id = "native/staging-site-live";
    assert!(mark(&mut q, id, Status::Live, SHA, NOW)
        .unwrap_err()
        .contains("answered"));
    answered(&mut q, id, "Vercel", NOW);
    for bad in ["", "done", "it is live", "abc", "ftp://x.y/z", "zzzzzzz"] {
        assert!(mark(&mut q, id, Status::Live, bad, NOW).is_err(), "{bad}");
    }
    assert!(mark(&mut q, id, Status::Answered, SHA, NOW).is_err());
    assert!(mark(&mut q, id, Status::Shown, SHA, NOW).is_err());
    assert!(mark(&mut q, "no-such", Status::Live, SHA, NOW).is_err());
    mark(&mut q, id, Status::Live, "https://acme.vercel.app/", NOW).unwrap();
    assert_eq!(q.items[0].status, Status::Live);
    assert_eq!(
        q.items[0].reference.as_deref(),
        Some("https://acme.vercel.app/")
    );
}

#[test]
fn the_chief_has_no_way_to_write_the_users_words() {
    let mut q = queue();
    let before = q.items.clone();
    // Every Chief-facing write: shown (a title), mark (a status and proof).
    mark(&mut q, "acme/fix-first-pricing", Status::Live, SHA, NOW).unwrap_err();
    assert_eq!(
        q.items, before,
        "an unanswered item isn't touched, words stay empty"
    );
    assert!(q.items.iter().all(|i| i.words.is_none()));
}

#[test]
fn the_text_keeps_whole_items_newest_first_and_never_clips_the_words() {
    let mut q = Queue::default();
    for n in 0..40 {
        let id = format!("a/item-{n}");
        shown(&mut q, &id, &format!("Item number {n}"), None, NOW + n);
        answered(&mut q, &id, &format!("my exact words number {n}"), NOW + n);
    }
    let text = render(&q, 900, NOW + 100);
    assert!(text.chars().count() <= 900);
    let lines: Vec<&str> = text.lines().collect();
    assert!(lines.len() > 3 && lines.len() < 40);
    // Newest first, every kept line whole.
    assert!(lines[0].contains("Item number 39"));
    for l in &lines {
        let n: usize = l
            .split("Item number ")
            .nth(1)
            .unwrap()
            .split(' ')
            .next()
            .unwrap()
            .parse()
            .unwrap();
        assert!(l.contains(&format!("“my exact words number {n}”")), "{l}");
    }
}

#[test]
fn only_the_chief_gets_the_briefing_and_an_empty_queue_adds_nothing() {
    let q = queue();
    assert!(briefing(&q, false, NOW).is_none());
    assert!(briefing(&Queue::default(), true, NOW).is_none());
    let b = briefing(&q, true, NOW).unwrap();
    assert!(b.contains("BEFORE serving") && b.contains("Which fix first?"));
    assert!(recap_block(&Queue::default(), NOW).is_none());
}

#[test]
fn old_and_surplus_items_are_dropped_but_a_recent_one_stays() {
    let mut q = queue();
    shown(&mut q, "z/old", "Old", None, NOW);
    q.items.last_mut().unwrap().updated_at = NOW - KEEP_MS - 1;
    prune(&mut q, NOW);
    assert!(q.items.iter().all(|i| i.id != "z/old"));
    for n in 0..(KEEP_ITEMS + 20) {
        shown(&mut q, &format!("b/{n}"), "x", None, NOW + n as i64);
    }
    assert!(q.items.len() <= KEEP_ITEMS);
}

#[test]
fn a_recap_carries_the_queue_verbatim_even_with_no_chat_lines() {
    let mut q = queue();
    answered(&mut q, "native/staging-site-live", "Vercel please", NOW);
    let block = recap_block(&q, NOW + 5).unwrap();
    let with =
        crate::agents::runner::recap_prompt_with_queue("HEAD", &[], &[], Some(&block), "go on");
    assert!(with.starts_with("HEAD"));
    assert!(with.contains("“Vercel please”") && with.contains("Which fix first?"));
    assert!(with.find("[Review queue").unwrap() < with.find("[New message]").unwrap());
    // Nobody else's recap changes.
    let plain =
        crate::agents::runner::recap_prompt_with("HEAD", &["- You: hi".to_string()], &[], "go on");
    assert!(!plain.contains("Review queue"));
    assert_eq!(
        crate::agents::runner::recap_prompt_with_queue("HEAD", &[], &[], None, "go on"),
        "go on"
    );
}

// The call sites (they need an app or a live turn, so they are held by what
// the source says, as for `answered`).
#[test]
fn the_app_writes_the_queue_where_a_card_posts_and_an_answer_lands() {
    let mcp = include_str!("mcp.rs");
    let post = &mcp[mcp.find("pub(crate) async fn post_blocks").unwrap()..];
    let stamp = post.find("answered::stamp").unwrap();
    let shown = post
        .find("review_queue::shown_from(&set)")
        .expect("the Chief's cards are written down");
    assert!(
        shown > stamp,
        "after the repeat check, so a refused card isn't an item"
    );
    assert!(
        post[..shown].rfind("caller.is_main").unwrap() > stamp,
        "only the Chief's own cards"
    );
    let answered_rs = include_str!("answered.rs");
    let record = &answered_rs[answered_rs.find("pub fn record(").unwrap()..];
    assert!(record.contains("review_queue::record_answered(&q.key, pick)"));
}

#[test]
fn every_chief_turn_and_every_recap_reads_it() {
    let prompt = include_str!("runner/prompt.rs");
    // The call itself, whitespace aside: the live queue, for the Chief only.
    let flat: String = prompt.split_whitespace().collect();
    assert!(
        flat.contains("review_queue::briefing(&crate::agents::review_queue::read(),agent.is_main,")
    );
    let recap = include_str!("runner/recap.rs");
    let with_recap = &recap[recap.find("pub(super) fn with_recap(").unwrap()
        ..recap
            .find("pub(in crate::agents) fn with_recap_as")
            .unwrap()];
    assert!(with_recap.contains("review_queue_for(agent_id)"));
    let as_ = &recap[recap
        .find("pub(in crate::agents) fn with_recap_as")
        .unwrap()..recap.find("pub(super) fn recap_log").unwrap()];
    assert!(as_.contains("review_queue_for(agent_id)"));
}

#[test]
fn the_tool_is_the_chiefs_only() {
    let mcp = include_str!("mcp.rs");
    let at = mcp.find("name: super::review_queue::TOOL").unwrap();
    assert!(mcp[at..at + 200].contains("main_only: true"));
}

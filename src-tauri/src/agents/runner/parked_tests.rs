//! A card never stops the work and is never forgotten (child of parked.rs):
//! the grace and the parked answer, what a parked step is, the go-live card
//! a hand-off ends on, late answers, dedupe and expiry.

use super::*;
use crate::agents::expiry::{self, Moment};
use crate::agents::mcp;
use crate::agents::store::{Approval, ApprovalStatus, NewAgent};
use serde_json::json;

fn with_root<F: FnOnce()>(f: F) {
    let _serial = store::tests_lock();
    let dir = tempfile::tempdir().unwrap();
    store::set_root_for_tests(Some(dir.path().to_path_buf()));
    f();
    store::set_root_for_tests(None);
}

fn agent(name: &str) -> store::Agent {
    store::create(NewAgent {
        name: name.into(),
        role: "Ships the site".into(),
        instructions: String::new(),
        shape: None,
        color: None,
        is_main: false,
    })
    .unwrap()
}

fn card(id: &str, tool: &str, input: serde_json::Value) -> Approval {
    let mut a = mcp::new_card(
        id.into(),
        "Run a command".into(),
        String::new(),
        Some((tool, &input)),
    );
    a.summary = Some(format!("Publish the experts ({id})"));
    a
}

fn post(agent_id: &str, approval: Approval, ts: i64) -> AgentMessage {
    let mut m = new_message(agent_id, MessageKind::Approval, "");
    m.ts = ts;
    m.conversation = Some("second".into());
    m.approval = Some(approval);
    store::append_message(&m).unwrap();
    store::refresh_pending(agent_id);
    m
}

#[test]
fn a_call_waits_a_short_grace_then_is_parked_not_refused() {
    assert_eq!(mcp::PARK_GRACE_SECS, 20);
    assert_eq!(mcp::approval_wait(), std::time::Duration::from_secs(20));
    // Well inside every engine's own tool timeout.
    assert!(mcp::PARK_GRACE_SECS + 60 < mcp::APPROVAL_WAIT_SECS + 60);
    // What the engine is told: parked, carry on, don't route around it,
    // list it at the end. Never "stop".
    let told = mcp::NOT_YET;
    for words in [
        "Parked, not refused",
        "Carry on with everything else",
        "don't work around it by another route",
        "Waiting on you",
    ] {
        assert!(told.contains(words), "{words}");
    }
    assert!(!told.contains("then stop"));
    assert!(!plan_grant::WAITING.contains("then stop"));
    // An answer inside the grace is the one the call gets, inline.
    assert_eq!(
        mcp::read_wait(Some(Some(true)), || None),
        mcp::Answer::Allowed
    );
    assert_eq!(mcp::read_wait(None, || None), mcp::Answer::NotYet);
}

#[test]
fn a_turn_remembers_what_it_parked_once_until_it_ends() {
    note_parked("parked-a", "r1");
    note_parked("parked-a", "r1");
    note_parked("parked-a", "r2");
    assert_eq!(
        take_parked("parked-a"),
        vec!["r1".to_string(), "r2".to_string()]
    );
    assert!(take_parked("parked-a").is_empty());
}

#[test]
fn a_parked_card_is_a_step_with_its_kind_target_and_exact_call() {
    with_root(|| {
        let b = agent("Memberstack");
        let input = json!({ "command": "git push origin main" });
        let a = card("r1", "Bash", input.clone());
        let item = item_for(&b, &a).unwrap();
        assert_eq!(item.agent.name, "Memberstack");
        assert_eq!(item.tool.as_deref(), Some("Bash"));
        assert_eq!(item.input.as_ref(), Some(&input));
        assert_eq!(item.words, "Publish the experts (r1)");
        // Answered already: not parked.
        let mut done = a.clone();
        done.status = ApprovalStatus::Allowed;
        assert!(item_for(&b, &done).is_none());
        // A card with no call behind it (a push, an "OK?") is granted by its ask.
        let mut push = a;
        push.tool = None;
        push.input = None;
        let item = item_for(&b, &push).unwrap();
        assert_eq!(item.key, expiry::key_for(&push));
        assert!(item.tool.is_none());
    });
}

/// The owner, 19 Dec 2026: a teammate's `vercel deploy` with no `cd` went on
/// the go-live card with the teammate's own id as its place ("… (3f9c…)"):
/// the command was read in its home, whose folder is its id. A card never
/// shows an agent's id, and the step is still granted as the exact call.
#[test]
fn a_go_live_step_never_names_an_agents_id_as_its_place() {
    with_root(|| {
        let root = agent("3D Lab");
        let b = agent("Chief of Staff");
        let input = json!({ "command": "vercel deploy --scope acme-team --yes" });
        let mut a = card("d1", "Bash", input.clone());
        a.summary = Some("Publishes a preview others can open.".into());
        let item = item_for(&b, &a).unwrap();
        assert_eq!(item.kind, Kind::Deploy);
        assert_ne!(item.target, b.id);
        assert_eq!(item.target, "acme-team");
        assert_eq!(item.input.as_ref(), Some(&input));
        let plan = go_live_plan(&root.id, &[item]);
        let shown = format!(
            "{}\n{}",
            plan_grant::card_detail(&plan),
            plan_grant::plan_summary(&plan)
        );
        assert!(
            !shown.contains(&b.id) && !shown.contains(&root.id),
            "{shown}"
        );
        assert!(shown.contains("Chief of Staff: Publishes a preview others can open."));
        // The broker sends this line back for its folder before any card.
        assert!(plan_grant::folder_unnamed(&b, "Bash", &input));

        // Named on the line, the folder is what the card shows. Unix only: a
        // Windows path's backslashes are escapes on a shell line.
        #[cfg(unix)]
        {
            let project = tempfile::tempdir().unwrap();
            let dir = project.path().join("02-jarak");
            std::fs::create_dir_all(&dir).unwrap();
            let input = json!({
                "command": format!("cd {} && vercel deploy --scope acme-team --yes", dir.display())
            });
            assert!(!plan_grant::folder_unnamed(&b, "Bash", &input));
            let item = item_for(&b, &card("d2", "Bash", input)).unwrap();
            assert_eq!(
                (item.kind, item.target.as_str()),
                (Kind::Deploy, "02-jarak")
            );
        }
    });
}

/// The owner, 17 Dec 2026: the Chief handed the experts publish to the
/// Memberstack agent, which parked it in its own chat. Now the hand-off ends
/// on ONE go-live card in the Chief's chat, naming who does each step.
#[test]
fn a_hand_off_ends_on_one_go_live_card_naming_each_teammate() {
    with_root(|| {
        let chief = agent("Chief");
        let b = agent("Memberstack");
        let one = item_for(
            &b,
            &card("r1", "Bash", json!({ "command": "git push origin main" })),
        )
        .unwrap();
        let two = item_for(
            &chief,
            &card("r2", "Bash", json!({ "command": "vercel --prod" })),
        )
        .unwrap();
        let plan = go_live_plan(&chief.id, &[one.clone(), two.clone()]);
        assert_eq!(plan.actions.len(), 2);
        assert_eq!(
            plan.actions[0].summary,
            "Memberstack: Publish the experts (r1)"
        );
        assert_eq!(plan.actions[1].summary, "Publish the experts (r2)");
        // Kept beside the chat, so a late Allow (days later, after a
        // restart) still knows what each step grants and whose it is.
        save(&chief.id, "golive-1", &[one.clone(), two.clone()]);
        assert_eq!(load(&chief.id, "golive-1"), Some(vec![one, two]));
        assert_eq!(load(&chief.id, "other"), None);
        // What each agent is told when it's answered.
        let yes = go_live_prompt("Chief", "Publish the experts", true);
        assert!(yes.contains("allowed") && yes.contains("report"));
        let no = go_live_prompt("Chief", "Publish the experts", false);
        assert!(no.contains("said no") && no.contains("another way"));
    });
}

#[test]
fn the_waiting_line_lists_every_parked_step() {
    with_root(|| {
        let b = agent("Ops");
        let items: Vec<Parked> = ["r1", "r2"]
            .iter()
            .map(|id| item_for(&b, &card(id, "Bash", json!({ "command": "git push" }))).unwrap())
            .collect();
        assert_eq!(
            waiting_line(&items),
            "Waiting on you: Publish the experts (r1) · Publish the experts (r2)"
        );
    });
}

/// A late Allow tells the agent to do exactly that and finish; a late No to
/// adjust and report. Both name the ask in its plain words.
#[test]
fn late_answers_say_what_to_do_next() {
    let a = card("r1", "Bash", json!({ "command": "git push origin main" }));
    let yes = mcp::late_allow_prompt(&a);
    assert!(yes.contains("Publish the experts (r1)"));
    assert!(yes.contains("Do it now, exactly that"));
    assert!(yes.contains("report"));
    let no = mcp::late_deny_prompt(&a);
    assert!(no.contains("said no") && no.contains("Publish the experts (r1)"));
    assert!(no.contains("report"));
}

/// A late answer goes to the conversation the card was raised in, wherever
/// the agent is now: the card record carries it.
#[test]
fn a_parked_card_remembers_its_conversation() {
    with_root(|| {
        let b = agent("Ops");
        post(
            &b.id,
            card("r1", "Bash", json!({ "command": "git push" })),
            store::now_ms(),
        );
        let m = store::card(&b.id, "r1").unwrap();
        assert_eq!(m.conversation.as_deref(), Some("second"));
    });
}

/// Only the same request, by its exact inputs, waits on an open card: a
/// Bash call's reworded `description` doesn't make it another ask, a
/// different command with the same summary line does.
#[test]
fn only_the_same_action_can_wait_on_a_parked_card() {
    with_root(|| {
        let b = agent("Ops");
        let push = card("r1", "Bash", json!({ "command": "git push" }));
        post(&b.id, push, store::now_ms());
        let lookup = |command: &str| {
            let input = json!({ "command": command, "description": "Try again" });
            let retry = card("r1", "Bash", input);
            mcp::open_card_id_for(&b.id, &expiry::key_for(&retry))
        };
        assert_eq!(lookup("git push").as_deref(), Some("r1"));
        assert_eq!(lookup("git push --force"), None);
    });
}

/// Two long messages that share the start the card shows are two asks.
#[test]
fn a_shared_display_prefix_does_not_make_two_messages_the_same() {
    let key = |end: &str| {
        let body = "x".repeat(1300) + end;
        expiry::tool_key("mcp__mail__send", &json!({ "body": body }))
    };
    assert_ne!(key("a"), key("b"));
}

/// Unanswered for a day, a card expires, and the agent is told.
#[test]
fn an_unanswered_card_expires_after_a_day_with_a_line() {
    assert_eq!(expiry::CARD_STAYS_SECS, 24 * 3600);
    assert_eq!(
        expiry::expired_line("Push to main"),
        "Expired unanswered: Push to main. Ask again if you still want it."
    );
    with_root(|| {
        let b = agent("Ops");
        let now = store::now_ms();
        post(
            &b.id,
            card("r1", "Bash", json!({ "command": "git push" })),
            now,
        );
        let hour = 3_600_000;
        assert!(expiry::sweep_store(&b.id, Moment::Tick, now + 23 * hour, &|_| false).is_empty());
        let gone = expiry::sweep_store(&b.id, Moment::Tick, now + 24 * hour, &|_| false);
        assert_eq!(gone.len(), 1);
        assert!(expiry::stale_tells(gone[0].approval.as_ref().unwrap()));
    });
}

/// 64 cards expiring at once leave one line per conversation, and the next
/// turn is told once, naming at most five.
#[test]
fn many_expired_cards_leave_one_line_per_conversation() {
    let mut cards: Vec<(Option<String>, String)> =
        (1..=63).map(|i| (None, format!("Push {i}"))).collect();
    cards.push((Some("second".into()), "Send the email".into()));
    let (lines, told) = expiry::expired_notes(&cards);
    assert_eq!(lines.len(), 2);
    assert_eq!(lines[0].0, None);
    assert!(lines[0].1.starts_with(
        "63 requests expired unanswered. Ask again if you still want any.\n- Push 1\n- Push 2\n"
    ));
    assert_eq!(lines[0].1.lines().count(), 64);
    assert_eq!(
        lines[1],
        (
            Some("second".into()),
            "Expired unanswered: Send the email. Ask again if you still want it.".into()
        )
    );
    assert_eq!(
        told,
        "64 requests expired unanswered: Push 1 · Push 2 · Push 3 · Push 4 · Push 5 and 59 more. Ask again if you still want any."
    );
    let (_, one) = expiry::expired_notes(&cards[..1]);
    assert_eq!(
        one,
        "Expired unanswered: Push 1. Ask again if you still want it."
    );
}

fn as_ref(a: &store::Agent) -> AgentRef {
    AgentRef {
        id: a.id.clone(),
        name: a.name.clone(),
    }
}

/// Put `agent` in a running turn: answering `asker` alone (a hand-off), or
/// with the user's own message in it.
fn in_turn(agent: &store::Agent, asker: Option<&store::Agent>, user_asked: bool) {
    lock!(RUNTIMES).insert(
        agent.id.clone(),
        Runtime {
            running: true,
            origin: asker.filter(|_| !user_asked).map(|a| a.id.clone()),
            user_asked,
            owed: asker.map(as_ref).into_iter().collect(),
            ..Default::default()
        },
    );
}

/// The owner, 18 Dec 2026: 13 of a day's 26 cards were a teammate's ask
/// shown a second time. A teammate (here "Map Lab", fictional) working on a
/// job the Chief handed it raised a card in its own chat, with a "Map Lab is
/// waiting on your OK in its chat" line in the Chief's; when its turn ended
/// the card closed and the same ask came back as a go-live card in the
/// Chief's chat. Now such an ask goes straight to the go-live card.
#[test]
fn a_teammates_ask_on_a_handed_off_job_goes_straight_to_the_go_live_card() {
    with_root(|| {
        let chief = agent("Chief");
        let lab = agent("Map Lab");
        // Answering the Chief alone: straight up, to the Chief.
        in_turn(&lab, Some(&chief), false);
        assert_eq!(hands_up_to(&lab.id).map(|a| a.id), Some(chief.id.clone()));
        assert!(straight_to_go_live(&lab.id));
        // The user's own message is in the turn: they are right there, so
        // the card and its grace stay in this chat.
        in_turn(&lab, Some(&chief), true);
        assert!(!straight_to_go_live(&lab.id));
        // The user's own turn, nobody to hand up to.
        in_turn(&lab, None, true);
        assert!(hands_up_to(&lab.id).is_none());
        assert!(!straight_to_go_live(&lab.id));
        // Its asker was deleted since: the card stays where it can be seen.
        in_turn(&lab, Some(&chief), false);
        store::delete(&chief.id).unwrap();
        assert!(!straight_to_go_live(&lab.id));
        // Not in a turn at all.
        lock!(RUNTIMES).remove(&lab.id);
        assert!(!straight_to_go_live(&lab.id));
    });
    assert!(goes_straight_up(true, true));
    assert!(!goes_straight_up(true, false));
    assert!(!goes_straight_up(false, true));
}

/// What `set_aside_now` does to the records: the step is kept for the
/// go-live card, and the teammate's own card is closed at once, so nothing
/// waits in its chat and it isn't counted as needing the user. One ask, one
/// card: the go-live card.
#[test]
fn a_step_set_aside_as_it_is_asked_leaves_no_card_waiting_in_the_teammates_chat() {
    with_root(|| {
        let chief = agent("Chief");
        let lab = agent("Map Lab");
        let input =
            json!({ "command": "curl -d 'area=1,2,3,4' https://maps.example/api/interpreter" });
        let mut asked = card("r1", "Bash", input.clone());
        asked.summary = Some(
            "This task sends data to maps.example. Allow lets it send there again without asking, until the task finishes."
                .into(),
        );
        post(&lab.id, asked.clone(), store::now_ms());
        assert_eq!(store::get(&lab.id).unwrap().pending_approvals, 1);
        // Kept as a step, exactly as asked.
        let item = item_for(&lab, &asked).unwrap();
        assert!(keep_set_aside(&lab.id, item.clone()));
        assert!(set_aside_already(&lab.id, &expiry::key_for(&asked)));
        // The same ask again in the same turn is still one step, and
        // `mcp::ask_inner` raises no second card for it.
        assert!(!keep_set_aside(&lab.id, item.clone()));
        // Another call is another step.
        let other = card("r2", "Bash", json!({ "command": "git push origin main" }));
        assert!(!set_aside_already(&lab.id, &expiry::key_for(&other)));
        // Its own card closes at once.
        store::expire_card(&lab.id, "r1", expiry::Expiry::MovedOn).unwrap();
        store::refresh_pending(&lab.id);
        assert_eq!(store::get(&lab.id).unwrap().pending_approvals, 0);
        assert!(store::pending_approvals(&lab.id).unwrap().is_empty());
        let closed = store::find_approval(&lab.id, "r1").unwrap().unwrap();
        assert_eq!(closed.status, ApprovalStatus::Expired);
        // A closed card can't be parked a second time when the turn ends.
        assert!(item_for(&lab, &closed).is_none());
        // The turn ends: the step is taken once, and the Chief's go-live
        // card lists it once, named with the agent that prepared it.
        let early = take_set_aside(&lab.id);
        assert_eq!(early, vec![item.clone()]);
        assert!(take_set_aside(&lab.id).is_empty());
        let steps = join_steps(&[], &early);
        let plan = go_live_plan(&chief.id, &steps);
        assert_eq!(plan.actions.len(), 1);
        assert_eq!(
            plan.actions[0].summary,
            "Map Lab: This task sends data to maps.example. Allow lets it send there again without asking, until the task finishes."
        );
        // Allow on it grants the exact call it asked for.
        assert_eq!(steps[0].tool.as_deref(), Some("Bash"));
        assert_eq!(steps[0].input.as_ref(), Some(&input));
    });
}

/// A turn's steps for its go-live card: cards still up in its chat first,
/// then those set aside early, the same ask never twice.
#[test]
fn early_and_parked_steps_join_without_repeats() {
    with_root(|| {
        let lab = agent("Map Lab");
        let a = item_for(&lab, &card("r1", "Bash", json!({ "command": "git push" }))).unwrap();
        let b = item_for(
            &lab,
            &card("r2", "Bash", json!({ "command": "vercel --prod" })),
        )
        .unwrap();
        // The same call asked again under another card id.
        let again = item_for(&lab, &card("r3", "Bash", json!({ "command": "git push" }))).unwrap();
        let steps = join_steps(std::slice::from_ref(&a), &[again, b.clone(), b.clone()]);
        assert_eq!(steps, vec![a, b]);
    });
}

/// A teammate's browser step on the go-live card says what is clicked and
/// where, not only that something goes out. Fictional.
#[test]
fn a_browser_step_on_the_go_live_card_says_what_it_clicks() {
    let input = json!({ "ref": "ref_4" });
    let mut a = mcp::new_card(
        "c1".into(),
        "Click “Save” on app.fictional-farm.example".into(),
        String::new(),
        Some(("mcp__user_chrome__click", &input)),
    );
    a.summary = Some(
        "The app can't tell what this click does, so it's asking. The app can't see the text being sent; open Details or the page to check."
            .into(),
    );
    assert_eq!(
        words_of(&a),
        "Click “Save” on app.fictional-farm.example · the app can't tell what this click does"
    );
    let step = Parked {
        agent: AgentRef {
            id: "lead".into(),
            name: "Farm App Lead".into(),
        },
        request_id: "c1".into(),
        words: words_of(&a),
        tool: a.tool.clone(),
        input: a.input.clone(),
        key: "k".into(),
        plan: None,
        kind: Kind::Request,
        target: String::new(),
    };
    // A browser step's card stays in its own chat; the answer says where.
    assert!(on_a_page(step.tool.as_deref()));
    assert!(!on_a_page(Some("Bash")) && !on_a_page(None));
    let push = Parked {
        words: "Push the site".into(),
        tool: Some("Bash".into()),
        ..step.clone()
    };
    let told = told_up("Farm App Lead", "Chief", &[step.clone()], &[push]);
    assert!(
        told.contains("on one card in Chief's chat): Push the site"),
        "{told}"
    );
    assert!(
        told.contains("on its card in Farm App Lead's chat): Click “Save”"),
        "{told}"
    );
    let plan = go_live_plan("chief", &[step]);
    assert_eq!(
        plan.actions[0].summary,
        "Farm App Lead: Click “Save” on app.fictional-farm.example · the app can't tell what this click does"
    );
    // Any other card keeps its plain line.
    let other = card("c2", "Bash", json!({ "command": "git push" }));
    assert_eq!(words_of(&other), "Publish the experts (c2)");
}

//! Nested hand-offs (child of runner.rs): an answer to a request an agent
//! made while answering someone else reports back up the chain.

use super::*;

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

fn who(a: &store::Agent) -> AgentRef {
    AgentRef {
        id: a.id.clone(),
        name: a.name.clone(),
    }
}

fn says(text: &str, sender: &store::Agent, reply: bool) -> Inbound {
    agent_inbound(text.into(), who(sender), 2, reply, false)
}

fn queue(agent_id: &str, m: Inbound) {
    let mut rt = RUNTIMES.lock().unwrap();
    let r = rt.entry(agent_id.to_string()).or_default();
    r.running = true;
    r.queue.push_back(m);
}

/// Chief → Planner → Copywriter: the copywriter's answer reaches a Planner
/// turn that owes the Chief, so the Chief hears the outcome (it used to be
/// posted in Planner's own chat, and the Chief waited for good).
#[test]
fn an_answer_to_a_request_made_for_someone_else_goes_back_up() {
    scratch(|| {
        let chief = agent("Chief");
        let planner = agent("Planner");
        let copy = agent("Copywriter");

        // Planner is answering the Chief's request when it asks Copywriter.
        queue(&planner.id, says("Draft the launch post", &chief, false));
        take_batch(&planner.id).unwrap();
        note_onward(&planner.id, &copy.id);
        // Its turn ends (its interim words go to the Chief, as before).
        assert_eq!(take_owed(&planner.id).len(), 1);

        // Copywriter's answer arrives in a new Planner turn.
        queue(
            &planner.id,
            says("Reworded in the house voice.", &copy, true),
        );
        let batch = take_batch(&planner.id).unwrap();
        assert!(batch.prompt.contains("goes back to Chief automatically"));
        assert!(!batch.prompt.contains("tell the user"));
        let owed = take_owed(&planner.id);
        assert_eq!(
            owed.iter().map(|a| a.id.as_str()).collect::<Vec<_>>(),
            [chief.id.as_str()]
        );

        // A request Planner sends with nobody waiting on it carries nothing
        // up: the next answer is Planner's to tell the user.
        note_onward(&planner.id, &copy.id);
        queue(&planner.id, says("Here's another.", &copy, true));
        let batch = take_batch(&planner.id).unwrap();
        assert!(batch.prompt.contains("tell the user"));
        assert!(take_owed(&planner.id).is_empty());

        for a in [&chief, &planner, &copy] {
            RUNTIMES.lock().unwrap().remove(&a.id);
        }
    });
}

fn chief() -> store::Agent {
    store::create(store::NewAgent {
        name: "Chief".into(),
        role: String::new(),
        instructions: String::new(),
        shape: None,
        color: None,
        is_main: true,
    })
    .unwrap()
}

fn user(text: &str) -> Inbound {
    Inbound {
        call: None,
        cap: None,
        id: String::new(),
        text: text.into(),
        from: From::User,
        reply: false,
        routine: false,
        ticket: None,
        room: None,
        outside: false,
        resume: 0,
        typed: None,
        conversation: None,
    }
}

/// The worker going idle, as after a turn.
fn finish(agent_id: &str) {
    assert!(finish_if_idle(agent_id).is_some());
}

/// A card that expired in Planner can be raised again when the user asks
/// through the Chief ("try again"): the Chief relaying the user's own words
/// is as good as the user writing to Planner.
#[test]
fn the_chief_relaying_the_users_try_again_lets_an_expired_card_ask_again() {
    scratch(|| {
        let chief = chief();
        let planner = agent("Planner");
        let key = super::super::expiry::ask_key("Post to the feed?", "Fri 10am");
        super::super::expiry::remember(&planner.id, key.clone());

        // The Chief working on its own (another agent's message): no lift.
        queue(&chief.id, says("Status?", &planner, false));
        take_batch(&chief.id).unwrap();
        assert!(!relay_lifts_expired(&chief, &planner.id));
        assert!(super::super::expiry::already_expired(&planner.id, &key));
        finish(&chief.id);

        // A routine of the Chief's isn't the user either.
        let mut routine = user("Morning brief");
        routine.routine = true;
        routine.ticket = Some("t1".into());
        queue(&chief.id, routine);
        take_batch(&chief.id).unwrap();
        assert!(!relay_lifts_expired(&chief, &planner.id));
        finish(&chief.id);

        // An ordinary agent passing on its user's words has no such say.
        let helper = agent("Helper");
        queue(&helper.id, user("try again"));
        take_batch(&helper.id).unwrap();
        assert!(!relay_lifts_expired(&helper, &planner.id));
        assert!(super::super::expiry::already_expired(&planner.id, &key));

        // The user's own "try again", passed on by the Chief: lifted.
        queue(&chief.id, user("try again"));
        take_batch(&chief.id).unwrap();
        assert!(relay_lifts_expired(&chief, &planner.id));
        assert!(!super::super::expiry::already_expired(&planner.id, &key));

        for a in [&chief, &planner, &helper] {
            RUNTIMES.lock().unwrap().remove(&a.id);
        }
    });
}

/// An agent working for another one raises a card: the Chief's chat, where
/// the user is talking, gets a line naming it (the name links to its chat).
#[test]
fn a_delegated_agents_card_is_pointed_to_where_the_user_is_talking() {
    scratch(|| {
        let chief = chief();
        let planner = agent("Planner");
        queue(&planner.id, says("Schedule the post", &chief, false));
        take_batch(&planner.id).unwrap();
        assert!(delegated(&planner.id));
        assert_eq!(
            card_pointer("Planner", "Post to the feed?"),
            "Planner is waiting on your OK in its chat: Post to the feed"
        );
        finish(&planner.id);
        // Asked by the user in its own chat: the card is where they are.
        queue(&planner.id, user("Schedule it"));
        take_batch(&planner.id).unwrap();
        assert!(!delegated(&planner.id));
        for a in [&chief, &planner] {
            RUNTIMES.lock().unwrap().remove(&a.id);
        }
    });
}

/// One pointer per wait: a card joining others still waiting adds no line,
/// and a new wait soon after the last pointer adds none either.
#[test]
fn one_pointer_stands_for_an_agents_cards_while_they_wait() {
    let now = 1_800_000_000_000;
    assert!(pointer_due(1, None, now));
    // Another card of its own is still open: the last line still says so.
    assert!(!pointer_due(2, None, now));
    assert!(!pointer_due(3, Some(now - POINTER_QUIET_MS * 4), now));
    // Its earlier cards answered, but the last line was minutes ago.
    assert!(!pointer_due(1, Some(now - 60_000), now));
    assert!(pointer_due(1, Some(now - POINTER_QUIET_MS), now));
}

/// Only a turn answering nothing but scheduled runs may end with no post.
#[test]
fn only_a_check_in_alone_may_finish_with_nothing_new() {
    scratch(|| {
        let sweeper = agent("Sweeper");
        let mut fired = user("[Scheduled check-in you set: sweep the inbox]");
        fired.routine = true;
        fired.ticket = Some("t-sweep".into());
        queue(&sweeper.id, fired.clone());
        take_batch(&sweeper.id).unwrap();
        assert!(quiet_check_in(&sweeper.id));
        finish(&sweeper.id);
        take_tickets(&sweeper.id);

        // The user wrote too: their message gets an answer.
        queue(&sweeper.id, fired);
        queue(&sweeper.id, user("anything from the bank?"));
        take_batch(&sweeper.id).unwrap();
        assert!(!quiet_check_in(&sweeper.id));
        RUNTIMES.lock().unwrap().remove(&sweeper.id);
    });
}

/// A teammate's answer that comes as a turn came after the asker stopped
/// waiting (`switchboard`): it is always told to the user, never
/// "[nothing new]"; one asked on another agent's behalf goes up the chain.
#[test]
fn every_late_answer_is_told_never_nothing_new() {
    scratch(|| {
        let chief = agent("Chief");
        let ops = agent("Ops");
        let helper = agent("Helper");

        // Two answers come back to Ops: both told to the user.
        queue(&ops.id, says("Noted, nothing to patch.", &chief, true));
        queue(&ops.id, says("Helper confirmed it too.", &chief, true));
        let batch = take_batch(&ops.id).unwrap();
        assert!(!batch.prompt.contains("[nothing new]"));
        assert!(batch.prompt.contains("tell the user now"));
        assert!(user_waits_on(&ops.id), "the user hears it");
        finish(&ops.id);

        // An answer to a request made for the Chief carries its outcome up.
        queue(&ops.id, says("Check the Node versions.", &chief, false));
        take_batch(&ops.id).unwrap();
        note_onward(&ops.id, &helper.id);
        take_owed(&ops.id);
        finish(&ops.id);
        queue(&ops.id, says("All on 22.x.", &helper, true));
        let batch = take_batch(&ops.id).unwrap();
        assert!(!batch.prompt.contains("[nothing new]"));
        assert!(batch.prompt.contains("goes back to Chief automatically"));
        RUNTIMES.lock().unwrap().remove(&ops.id);
    });
}

/// Three deep: each level is noted as it asks, so the outcome climbs.
#[test]
fn a_three_level_chain_reports_all_the_way_up() {
    scratch(|| {
        let chief = agent("Chief");
        let a = agent("Alpha");
        let b = agent("Bravo");
        let c = agent("Charlie");

        queue(&a.id, says("go", &chief, false));
        take_batch(&a.id).unwrap();
        note_onward(&a.id, &b.id);
        take_owed(&a.id);

        queue(&b.id, says("go", &a, false));
        take_batch(&b.id).unwrap();
        note_onward(&b.id, &c.id);
        take_owed(&b.id);

        // Charlie answers Bravo: Bravo now owes Alpha.
        queue(&b.id, says("done", &c, true));
        take_batch(&b.id).unwrap();
        assert_eq!(take_owed(&b.id)[0].id, a.id);
        // Bravo's outcome answers Alpha: Alpha now owes the Chief.
        queue(&a.id, says("done", &b, true));
        take_batch(&a.id).unwrap();
        assert_eq!(take_owed(&a.id)[0].id, chief.id);

        for x in [&chief, &a, &b, &c] {
            RUNTIMES.lock().unwrap().remove(&x.id);
        }
    });
}

/// A `message_agent` call: the turn answering it knows the call (so its end
/// reaches the waiting tool call) and runs at no higher a level than the
/// agent that asked (`switchboard`, `policy::chosen_level`).
#[test]
fn a_call_is_answered_by_its_turn_at_the_lower_level() {
    use crate::agents::independence::Level;
    scratch(|| {
        let asker = agent("Careful");
        let helper = agent("Bold");
        crate::agents::independence::set_level(Level::FullSend, 1).unwrap();
        assert_eq!(
            crate::agents::policy::chosen_level(&helper),
            Level::FullSend
        );

        let mut ask = says("Post the update.", &asker, false);
        ask.call = Some("call-x".into());
        ask.cap = Some(Level::Often);
        queue(&helper.id, ask);
        let batch = take_batch(&helper.id).unwrap();
        assert!(batch.prompt.contains("is waiting for your reply"));
        assert_eq!(
            RUNTIMES.lock().unwrap()[&helper.id].calls,
            vec![("call-x".to_string(), asker.id.clone())]
        );
        assert_eq!(
            crate::agents::policy::chosen_level(&helper),
            Level::Often,
            "a handed-off job runs at the lower level"
        );
        assert_eq!(
            crate::agents::policy::own_level(&helper),
            Level::FullSend,
            "its own setting is unchanged"
        );
        // Its end hands the reply to the waiting call.
        let mut waiting =
            switchboard::open("call-x", &who(&asker), &who(&helper), "Post the update.");
        let calls = take_calls(&helper.id);
        assert!(switchboard::answer(&calls[0].0, "Posted."));
        let got = tokio::runtime::Builder::new_current_thread()
            .enable_time()
            .build()
            .unwrap()
            .block_on(waiting.wait(Duration::from_secs(1)));
        assert_eq!(got, switchboard::Outcome::Answered("Posted.".into()));
        finish(&helper.id);
        // The next job, from the user, runs at its own level again.
        queue(&helper.id, user("hi"));
        take_batch(&helper.id).unwrap();
        assert_eq!(
            crate::agents::policy::chosen_level(&helper),
            Level::FullSend
        );
        RUNTIMES.lock().unwrap().remove(&helper.id);
    });
}

// ---------------------------------------------------------------------------
// Reply routing (17 Dec 2026, seen live): the Janitor sent the Chief a status
// note; the Chief's turn answering it was interrupted for the user's own
// message, and from then on the Chief's bubbles meant for the user were also
// delivered to the Janitor, each starting a Janitor turn that repeated
// another agent's news, and the jobs the Chief handed it never started.
// ---------------------------------------------------------------------------

fn line(kind: MessageKind, text: &str, ts: i64) -> AgentMessage {
    let mut m = new_message("a", kind, text);
    m.ts = ts;
    m
}

fn ask_with_call(text: &str, sender: &store::Agent, call: &str) -> Inbound {
    let mut m = says(text, sender, false);
    m.id = call.into();
    m.call = Some(call.into());
    m
}

/// (a) A teammate that asked gets the turn's last words, never the lines
/// it said on the way (nor anything from before the turn).
#[test]
fn a_teammate_gets_the_final_answer_not_every_bubble() {
    let log = vec![
        line(MessageKind::Agent, "Before this turn.", 10),
        line(MessageKind::Agent, "I'm reading the list first.", 100),
        line(MessageKind::Note, "Scheduled a routine", 110),
        line(MessageKind::Agent, "Disk is fine: 36 GiB free.", 120),
        line(MessageKind::Agent, "   ", 130),
    ];
    assert_eq!(
        after_turn::final_answer(&log, 50).as_deref(),
        Some("Disk is fine: 36 GiB free.")
    );
    assert_eq!(after_turn::final_answer(&log, 200), None);
}

/// (b) The user's message joins a turn that was answering a teammate: the
/// turn becomes the user's (it owes nobody, so nothing it says or asks for
/// goes to the teammate), the teammate's wait is ended as put off, and its
/// ask is answered by a turn of its own right after, exactly once.
#[test]
fn the_users_message_takes_over_and_the_teammates_ask_waits_its_turn() {
    scratch(|| {
        let chief = chief();
        let janitor = agent("Janitor");
        let fisher = agent("Fisher");
        let mut waiting =
            switchboard::open("call-j", &who(&janitor), &who(&chief), "Disk is at 9 GiB.");
        queue(
            &chief.id,
            ask_with_call("Disk is at 9 GiB.", &janitor, "call-j"),
        );
        let batch = take_batch(&chief.id).unwrap();
        assert!(batch.prompt.contains("Janitor is waiting for your reply"));
        assert!(owes(&chief.id, &janitor.id));

        // The user interrupts for their own message (`control::interrupt`).
        {
            let mut rt = RUNTIMES.lock().unwrap();
            let r = rt.get_mut(&chief.id).unwrap();
            r.prompt = Some("Disk is at 9 GiB.".into());
            r.interrupt = true;
        }
        assert!(take_interrupt(&chief.id));
        queue(&chief.id, user("Overnight run: hand these out."));
        let batch = take_batch(&chief.id).unwrap();
        assert!(batch.prompt.contains("This turn is the user's"));
        assert!(batch.prompt.contains("Overnight run"));
        assert!(!batch.prompt.contains("is waiting for your reply"));
        assert!(!owes(&chief.id, &janitor.id), "the user's turn owes nobody");
        assert!(take_calls(&chief.id).is_empty());
        // What it hands out now is for the user, not on the Janitor's behalf.
        note_onward(&chief.id, &fisher.id);
        assert!(onward_for(&chief.id, &fisher.id).is_empty());
        // The Janitor stops waiting, told it was put off; it's written down.
        let got = tokio::runtime::Builder::new_current_thread()
            .enable_time()
            .build()
            .unwrap()
            .block_on(waiting.wait(Duration::from_secs(1)));
        assert_eq!(got, switchboard::Outcome::PutOff);
        assert_eq!(handoffs::open_for(&janitor.id).len(), 1);
        drop(waiting);

        // Next, the ask, alone: the reply to it goes to the Janitor, once.
        let batch = take_batch(&chief.id).unwrap();
        assert!(batch.prompt.contains("Janitor is waiting for your reply"));
        assert!(!batch.prompt.contains("Overnight run"));
        assert_eq!(take_owed(&chief.id).len(), 1);
        assert_eq!(
            take_calls(&chief.id),
            vec![("call-j".to_string(), janitor.id.clone())]
        );
        assert!(take_batch(&chief.id).is_none(), "asked once, answered once");
        for a in [&chief, &janitor, &fisher] {
            RUNTIMES.lock().unwrap().remove(&a.id);
        }
    });
}

/// (b) Queued together, the user's message and a teammate's ask are two
/// turns: whichever came first goes first, and neither starves.
#[test]
fn a_turn_answers_the_user_or_a_teammate_never_both() {
    scratch(|| {
        let chief = chief();
        let janitor = agent("Janitor");
        queue(&chief.id, user("What's on today?"));
        queue(&chief.id, says("Disk is low.", &janitor, false));
        let first = take_batch(&chief.id).unwrap();
        assert!(first.prompt.contains("What's on today?"));
        assert!(!first.prompt.contains("Disk is low."));
        assert!(!owes(&chief.id, &janitor.id));
        let second = take_batch(&chief.id).unwrap();
        assert!(second.prompt.contains("Disk is low."));
        assert!(owes(&chief.id, &janitor.id));
        finish(&chief.id);

        queue(&chief.id, says("Disk is low again.", &janitor, false));
        queue(&chief.id, user("And tomorrow?"));
        let first = take_batch(&chief.id).unwrap();
        assert!(first.prompt.contains("Disk is low again."));
        assert!(!first.prompt.contains("And tomorrow?"));
        // Its end gives the Janitor its answer (`return_results`).
        assert_eq!(take_owed(&chief.id).len(), 1);
        let second = take_batch(&chief.id).unwrap();
        assert!(second.prompt.contains("And tomorrow?"));
        assert!(!owes(&chief.id, &janitor.id));
        RUNTIMES.lock().unwrap().remove(&chief.id);
        RUNTIMES.lock().unwrap().remove(&janitor.id);
    });
}

/// (c) A teammate's message that isn't an answer to an ask still open
/// (it never asked, or its one answer came already) is news: no turn.
#[test]
fn news_from_a_teammate_starts_no_turn() {
    scratch(|| {
        let chief = chief();
        let janitor = agent("Janitor");
        // Nothing asked: news.
        assert!(!waits_on(&janitor.id, &chief.id));
        assert_eq!(answer_way_for(false, 1), AnswerWay::News);
        assert_eq!(answer_way_for(true, 1), AnswerWay::Turn(2));
        // The Janitor's ask was written down when it stopped waiting: the
        // answer to it is a turn; once settled, a second copy is news.
        handoffs::open("call-n", &who(&janitor), &who(&chief), "Disk is low");
        assert!(waits_on(&janitor.id, &chief.id));
        assert!(!waits_on(&chief.id, &janitor.id), "asks are one-way");
        handoffs::settle(&janitor.id, "call-n", "answered");
        assert!(!waits_on(&janitor.id, &chief.id));
        let note = news_note("Chief", "OUT-030 is done.");
        assert!(note.contains("OUT-030 is done."));
        assert!(note.contains("No reply needed"));
        assert!(note.contains("doesn't replace what you were asked to do"));
    });
}

/// (d) The job a teammate was handed runs as a job: an answer queued
/// beside it waits for a turn of its own, and news is read alongside the
/// job without replacing it.
#[test]
fn a_handed_job_is_never_displaced_by_news() {
    scratch(|| {
        let chief = chief();
        let janitor = agent("Janitor");
        queue(
            &janitor.id,
            says("Find what keeps building into /tmp/rel115.", &chief, false),
        );
        queue(&janitor.id, says("OUT-030 is done.", &chief, true));
        after_turn::add_nudge(&janitor.id, &news_note("Chief", "OUT-063 is mostly done."));
        let batch = take_batch(&janitor.id).unwrap();
        assert!(batch
            .prompt
            .contains("Find what keeps building into /tmp/rel115."));
        assert!(batch.prompt.contains("do what it asks in this turn"));
        assert!(!batch.prompt.contains("tell the user now"));
        assert!(batch
            .prompt
            .contains("doesn't replace what you were asked to do"));
        assert!(!batch.prompt.contains("OUT-030 is done."));
        let next = take_batch(&janitor.id).unwrap();
        assert!(next.prompt.contains("OUT-030 is done."));
        RUNTIMES.lock().unwrap().remove(&janitor.id);
        RUNTIMES.lock().unwrap().remove(&chief.id);
    });
}

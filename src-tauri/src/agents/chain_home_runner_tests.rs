//! The hop cap stops new delegations, never the trip home (child of
//! runner.rs). Built from this Mac's history: 814 answers in three weeks came
//! back past the cap, were shown with "…wasn't started on it", and the agent
//! that asked (usually the Chief) never told the user.
use super::*;

fn scratch(f: impl FnOnce()) {
    let _serial = store::tests_lock();
    let dir = tempfile::tempdir().unwrap();
    store::set_root_for_tests(Some(dir.path().to_path_buf()));
    f();
    store::set_root_for_tests(None);
}

fn agent(name: &str, is_main: bool) -> store::Agent {
    store::create(store::NewAgent {
        name: name.into(),
        role: String::new(),
        instructions: String::new(),
        shape: None,
        color: None,
        is_main,
    })
    .unwrap()
}

fn who(a: &store::Agent) -> AgentRef {
    AgentRef {
        id: a.id.clone(),
        name: a.name.clone(),
    }
}

fn start(id: &str, items: Vec<Inbound>) -> Batch {
    {
        let mut runtimes = RUNTIMES.lock().unwrap();
        let r = runtimes.entry(id.to_string()).or_default();
        r.queue = items.into();
        r.running = true;
    }
    drain::take_batch(id).expect("a batch")
}

fn done(id: &str) {
    RUNTIMES.lock().unwrap().remove(id);
    ONWARD.lock().unwrap().clear();
}

/// 2026-11-26 21:19: the Chief's Assistant reported "AEO confirmed batch 03
/// is done…" at hop 6, and the app wrote "…so Chief of Staff wasn't started
/// on it". Now the answer starts the Chief one hop past the cap, told the
/// chain is spent and to tell the user; and it can't hand anything new out.
#[test]
fn the_chiefs_answer_past_the_cap_starts_it_and_it_tells_the_user() {
    scratch(|| {
        let chief = agent("Chief of Staff", true);
        let helper = agent("Chief's Assistant", false);
        let AnswerWay::Turn(hop) = answer_way(MAX_HOPS) else {
            panic!("an answer at the cap must start the asker");
        };
        let answer = agent_inbound(
            "AEO confirmed batch 03 is done and live.".into(),
            who(&helper),
            hop,
            true,
            false,
        );
        let batch = start(&chief.id, vec![answer]);
        assert!(
            batch.prompt.contains("reached its limit"),
            "told the chain is spent: {}",
            batch.prompt
        );
        assert!(batch.prompt.contains("Tell the user now what you have"));
        assert!(batch.prompt.contains("AEO confirmed batch 03 is done"));
        // Its last word is for the user: never "[nothing new]", and it may
        // notify.
        assert!(RUNTIMES.lock().unwrap()[&chief.id].for_user);
        // No new delegation from here.
        assert_eq!(next_hop(&chief.id), None);
        done(&chief.id);
    });
}

/// Chief → Builder → Fidelity QA, with QA's answer coming back past the cap:
/// Builder's turn owes the Chief (it asked on the Chief's behalf), so it is
/// told to finish and say the outcome, which goes on up; and an answer it
/// sends the Chief with `message_agent` still travels.
#[test]
fn a_mid_chain_answer_past_the_cap_goes_on_up() {
    scratch(|| {
        let chief = agent("Chief of Staff", true);
        let builder = agent("Mogbot Builder", false);
        let qa = agent("Fidelity QA", false);
        ONWARD
            .lock()
            .unwrap()
            .insert((builder.id.clone(), qa.id.clone()), vec![who(&chief)]);
        let answer = agent_inbound(
            "All 12 pages pass.".into(),
            who(&qa),
            MAX_HOPS + 1,
            true,
            false,
        );
        let batch = start(&builder.id, vec![answer]);
        assert!(batch.prompt.contains("reached its limit"));
        assert!(batch.prompt.contains("say the outcome"));
        assert!(!batch.prompt.contains("Tell the user now"));
        assert!(batch.prompt.contains("goes back to Chief of Staff"));
        assert!(owes(&builder.id, &chief.id));
        // Its answer home is allowed; new work isn't.
        assert_eq!(next_hop(&builder.id), None);
        assert_eq!(answer_hop(&builder.id), Some(MAX_HOPS + 2));
        assert_eq!(answer_way(MAX_HOPS + 1), AnswerWay::Turn(MAX_HOPS + 2));
        done(&builder.id);
    });
}

/// Within the cap nothing changes: no "spent" note, and a delegation goes.
#[test]
fn within_the_cap_a_turn_is_not_told_the_chain_is_spent() {
    scratch(|| {
        let chief = agent("Chief of Staff", true);
        let helper = agent("Helper", false);
        let answer = agent_inbound("Done.".into(), who(&helper), 2, true, false);
        let batch = start(&chief.id, vec![answer]);
        assert!(!batch.prompt.contains("reached its limit"));
        assert_eq!(next_hop(&chief.id), Some(3));
        done(&chief.id);
    });
}

/// The user's own word resets the chain, even with an answer past the cap
/// in the same turn.
#[test]
fn the_users_message_resets_a_spent_chain() {
    scratch(|| {
        let chief = agent("Chief of Staff", true);
        let helper = agent("Helper", false);
        let answer = agent_inbound("Done.".into(), who(&helper), MAX_HOPS + 3, true, false);
        let user = user_inbound(
            &store::new_id(),
            "where are we".into(),
            Some("where are we".into()),
        );
        let batch = start(&chief.id, vec![answer, user]);
        assert!(!batch.prompt.contains("reached its limit"));
        assert_eq!(next_hop(&chief.id), Some(1));
        done(&chief.id);
    });
}

/// The backstop: a cycle of answers can't go on. Past it the answer is
/// held for the asker's next turn, with the line naming whose it is.
#[test]
fn past_the_backstop_the_answer_is_held_for_the_next_turn() {
    assert_eq!(answer_way(HOME_HOPS), AnswerWay::ShowOnly);
    let note = held_answer_note("Writer", "  The draft is in drafts/launch.md.  ");
    assert!(note.contains("Writer answered your request"));
    assert!(note.contains("The draft is in drafts/launch.md."));
    assert!(note.contains("Tell the user"));
    let long = "x".repeat(10_000);
    assert!(held_answer_note("Writer", &long).chars().count() < 4_400);
}

/// The way home always fits under the backstop: a chain at hop n is at
/// most n agents deep, so from the deepest answer at the cap the asker and
/// every agent above it are at most MAX_HOPS answers away.
#[test]
fn an_honest_trip_home_never_reaches_the_backstop() {
    // Depth 6 (every hop a new request), answered at the cap.
    let mut hop = MAX_HOPS;
    for _level in 0..MAX_HOPS {
        match answer_way(hop) {
            AnswerWay::Turn(next) => hop = next,
            AnswerWay::ShowOnly | AnswerWay::News => {
                panic!("dropped on the way home at hop {hop}")
            }
        }
    }
    assert_eq!(hop, HOME_HOPS);
}

//! An answer picks its job back up (`agents/job_resume.rs`). Every agent,
//! job and card here is made up.
use super::*;
use crate::agents::expiry::{self, Moment};
use crate::agents::store::MessageKind;
use crate::agents::{mcp, runner};

const HOUR: i64 = 3_600_000;

fn in_scratch(f: impl FnOnce(&str)) {
    let _serial = store::tests_lock();
    let dir = tempfile::tempdir().unwrap();
    store::set_root_for_tests(Some(dir.path().to_path_buf()));
    let agent = store::create(store::NewAgent {
        name: "Juniper".into(),
        role: String::new(),
        instructions: String::new(),
        shape: None,
        color: None,
        is_main: false,
    })
    .unwrap();
    f(&agent.id);
    store::set_root_for_tests(None);
}

pub(crate) fn job(agent_id: &str, title: &str, state: State) -> String {
    let (id, _) = tasks::add(agent_id, title, tasks::Source::User, None);
    tasks::set(agent_id, &id, state, None).unwrap();
    id
}

fn raise(agent_id: &str, request_id: &str, detail: &str) -> Approval {
    let card = mcp::new_card(
        request_id.into(),
        "Run a command".into(),
        detail.into(),
        None,
    );
    let mut m = runner::new_message(agent_id, MessageKind::Approval, "");
    m.approval = Some(card.clone());
    store::append_message(&m).unwrap();
    card
}

fn state_of(agent_id: &str, id: &str) -> State {
    tasks::find(agent_id, id).unwrap().state
}

/// The card is raised while the agent works its footer job. The turn ends,
/// the agent moves on to another job, and two hours later the user answers:
/// the card is still up, and the answer puts the footer job back in front
/// with what was answered.
#[test]
fn a_card_answered_two_hours_later_resumes_its_job() {
    in_scratch(|a| {
        let footer = job(a, "Ship the pricing footer", State::Doing);
        let card = raise(a, "rq1", "git push origin footer");
        let raised = store::find_approval(a, "rq1").unwrap().unwrap();
        assert_eq!(raised.request_id, card.request_id);
        // The turn ends; the agent picks up something else.
        let later = store::now_ms() + 2 * HOUR;
        assert!(expiry::sweep_store(a, Moment::TurnEnded, later, &|_| false).is_empty());
        let other = job(a, "Tidy the changelog", State::Doing);
        assert_eq!(state_of(a, &footer), State::Next);
        assert_eq!(
            store::find_approval(a, "rq1").unwrap().unwrap().status,
            store::ApprovalStatus::Pending,
            "still up after its turn ended"
        );
        assert_eq!(job_of_card(a, "rq1").as_deref(), Some(footer.as_str()));

        let note = late_note(a, &card, true, None).expect("its job resumes");
        assert!(
            note.contains(&format!("Back to your job {footer}")),
            "{note}"
        );
        assert!(note.contains("Ship the pricing footer"), "{note}");
        assert!(note.contains("git push origin footer"), "{note}");
        assert!(note.contains("Do exactly that now"), "{note}");
        assert_eq!(state_of(a, &footer), State::Doing);
        assert_eq!(state_of(a, &other), State::Next, "one doing line at a time");
    });
}

#[test]
fn a_late_deny_resumes_the_job_and_says_not_to_run_it() {
    in_scratch(|a| {
        let footer = job(a, "Ship the pricing footer", State::Doing);
        let card = raise(a, "rq1", "git push origin footer");
        tasks::set(a, &footer, State::Waiting, Some("the user's OK")).unwrap();
        let note = late_note(a, &card, false, Some("push to staging instead")).unwrap();
        assert!(note.contains("said no"), "{note}");
        assert!(note.contains("Don't run it"), "{note}");
        assert!(note.contains("\"push to staging instead\""), "{note}");
        assert!(!note.contains("Do exactly that"), "{note}");
        assert_eq!(state_of(a, &footer), State::Doing);
    });
}

#[test]
fn a_card_with_no_job_or_a_finished_one_changes_nothing() {
    in_scratch(|a| {
        let card = raise(a, "rq0", "npm run lint");
        assert_eq!(job_of_card(a, "rq0"), None);
        assert_eq!(late_note(a, &card, true, None), None);

        let done = job(a, "Ship the pricing footer", State::Doing);
        let card = raise(a, "rq1", "git push origin footer");
        tasks::set(a, &done, State::Done, None).unwrap();
        assert_eq!(late_note(a, &card, true, None), None, "never revived");
        assert_eq!(state_of(a, &done), State::Done);
    });
}

#[test]
fn a_card_shown_again_keeps_its_first_job() {
    in_scratch(|a| {
        let first = job(a, "Ship the pricing footer", State::Doing);
        let card = raise(a, "rq1", "git push origin footer");
        job(a, "Tidy the changelog", State::Doing);
        // The same card written again (another chat line for it).
        let mut m = runner::new_message(a, MessageKind::Approval, "");
        m.approval = Some(card);
        store::append_message(&m).unwrap();
        assert_eq!(job_of_card(a, "rq1").as_deref(), Some(first.as_str()));
    });
}

#[test]
fn stop_still_withdraws_a_jobs_card() {
    in_scratch(|a| {
        job(a, "Ship the pricing footer", State::Doing);
        raise(a, "rq1", "git push origin footer");
        let closed = expiry::sweep_store(a, Moment::Stopped, store::now_ms(), &|_| false);
        assert_eq!(closed.len(), 1);
    });
}

#[test]
fn a_teammates_answer_names_the_job_that_asked() {
    in_scratch(|a| {
        let footer = job(a, "Ship the pricing footer", State::Doing);
        note_asked(a, "helper1");
        job(a, "Tidy the changelog", State::Doing);
        let text = on_reply(a, "helper1", "Prices confirmed.".into());
        assert!(
            text.starts_with(&format!(
                "[This answers what you asked for your job {footer}"
            )),
            "{text}"
        );
        assert!(text.ends_with("Prices confirmed."));
        assert_eq!(state_of(a, &footer), State::Doing);
        // Another helper's answer, asked for nothing: unchanged.
        assert_eq!(on_reply(a, "helper2", "Hi".into()), "Hi");
    });
}

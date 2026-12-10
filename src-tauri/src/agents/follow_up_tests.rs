//! Follow-ups (child of follow_up.rs): which endings are promises, which
//! "can't"s are checked, and the bounds. Fictional team and wording.

use super::*;

#[test]
fn an_explicit_promise_to_act_now_is_found() {
    for text in [
        "Found the two invoices. I'll check Slack for the launch thread next.",
        "The build is green. Next I'll run the audit on the staging site.",
        "Got it. Let me pull the latest numbers from the sheet.",
        "Drafts are in your folder. I'm going to review them against the brief now.",
        "Thanks. I’ll go ahead and fix the broken links.",
        "On it: I'll go through the open tickets.",
    ] {
        assert!(promise(text).is_some(), "{text}");
    }
    assert_eq!(
        promise("Found it. I'll check Slack for the launch thread next.").as_deref(),
        Some("I'll check Slack for the launch thread next.")
    );
}

#[test]
fn questions_waits_later_times_and_report_backs_are_not_promises() {
    for text in [
        "Want me to check Slack next?",
        "I'll check Slack once you've shared the channel.",
        "When Finance replies I'll update the sheet.",
        "I'll run the audit tomorrow at 9.",
        "I'll check back at 14:30.",
        "I'll let you know when it's done.",
        "I'll keep an eye on it.",
        "I won't send anything until you say so.",
        "Let me know which one you want.",
        "I'll be here if you need anything.",
        "I'll remember that for next time.",
        // An earlier promise the reply then moved past isn't its ending.
        "I'll check the logs. They show a timeout in the importer. The fix is in the PR, and the tests pass. Nothing else is open.",
        "Done: the report is in your folder.",
        // Offers waiting on the user's go-ahead (observed 2026-11-08).
        "The fix is committed locally. Say the word and I'll run it next.",
        "I'll deploy it with your OK.",
        "Happy to, I'll run the sweep whenever you want.",
        "If you'd like, I'll draft the reply.",
        "I'll check the other inbox if so.",
    ] {
        assert_eq!(promise(text), None, "{text}");
    }
}

#[test]
fn a_cant_about_a_known_service_is_found_and_others_are_not() {
    let found = cant_reach("Sorry, I can't read your Gmail from here. Everything else is done.");
    assert_eq!(found.len(), 1);
    assert_eq!(found[0].1.id, "gmail");
    assert!(found[0].0.contains("can't read your Gmail"));
    assert_eq!(
        cant_reach("I don’t have access to Slack in this session.")[0]
            .1
            .id,
        "slack"
    );
    for text in [
        "Gmail is quiet today: nothing new.",
        "I can't send that email without your OK.",
        "Can you check your Gmail?",
        "You can't read Gmail from the phone app.",
        "I can't find the invoice in the folder.",
    ] {
        assert!(cant_reach(text).is_empty(), "{text}");
    }
}

#[test]
fn a_cant_passed_on_from_another_agent_is_not_this_agents_claim() {
    for text in [
        "The Chief also reports that the scout couldn't read Slack because your Chrome isn't connected.",
        "Ledger told me it can't access Gmail today.",
        "According to the Chief, we can't read Slack yet.",
    ] {
        assert!(cant_reach(text).is_empty(), "{text}");
    }
    // Its own claim still counts.
    assert_eq!(
        cant_reach("I can't read Slack: your Chrome isn't connected.").len(),
        1
    );
}

#[test]
fn a_cant_about_the_browser_is_not_contradicted_by_a_browser_being_on() {
    assert!(about_the_browser(
        "I can't read Slack: your Chrome isn't connected."
    ));
    assert!(about_the_browser(
        "I can't open Slack in the agents' browser, it's signed out."
    ));
    assert!(!about_the_browser(
        "I don't have access to Slack in this session."
    ));
    let way = |f: super::super::team_reach::Facts| {
        super::super::team_reach::ways(
            &f,
            super::super::team_reach::service_named("slack").unwrap(),
        )
    };
    let ways = way(super::super::team_reach::Facts {
        chrome: true,
        agents_browser: true,
        ..Default::default()
    });
    assert_eq!(ways.len(), 2);
    assert!(ways
        .iter()
        .all(|w| super::super::team_reach::is_browser_way(w)));
    let connected = way(super::super::team_reach::Facts {
        connections: vec!["Slack (acme)".into()],
        ..Default::default()
    });
    assert!(!super::super::team_reach::is_browser_way(&connected[0]));
}

fn gmail() -> &'static Service {
    super::super::team_reach::service_named("gmail").unwrap()
}

#[test]
fn the_decision_runs_a_promise_only_when_nothing_followed_and_nothing_waits() {
    let reply = "Got it. I'll check Slack for the launch thread next.";
    let turn = Turn {
        last_reply: Some(reply),
        ..Default::default()
    };
    assert_eq!(
        decide(&turn, &[]),
        Decision::FollowUp("Said it would: “I'll check Slack for the launch thread next.”".into())
    );
    for t in [
        Turn {
            acted_after: true,
            ..turn.clone()
        },
        Turn {
            waiting: true,
            ..turn.clone()
        },
        Turn {
            card_open: true,
            ..turn.clone()
        },
        Turn {
            last_reply: None,
            ..turn.clone()
        },
    ] {
        assert_eq!(decide(&t, &[]), Decision::Nothing, "{t:?}");
    }
}

#[test]
fn a_contradicted_cant_is_followed_up_with_who_can() {
    let turn = Turn {
        last_reply: Some("I can't read Gmail, sorry."),
        acted_after: true,
        ..Default::default()
    };
    let c: Vec<Contradicted> = vec![(
        "I can't read Gmail, sorry.".into(),
        gmail(),
        vec!["Inbox: the Gmail connector in its engine (as of its last turn)".into()],
    )];
    let Decision::FollowUp(note) = decide(&turn, &c) else {
        panic!("not followed up");
    };
    assert!(note.contains("Inbox: the Gmail connector"), "{note}");
    // Nobody can: a plain "can't" stands.
    assert_eq!(decide(&turn, &[]), Decision::Nothing);
}

/// #117: "can't" for want of access, with nothing tried, gets one follow-up
/// naming the routes (a fork for a read-only repo among them).
#[test]
fn an_untried_cant_is_followed_up_with_the_routes() {
    let said = "I can't open a PR on that repo because I only have read-only access.";
    let turn = Turn {
        last_reply: Some(said),
        ..Default::default()
    };
    let Decision::FollowUp(note) = decide(&turn, &[]) else {
        panic!("not followed up");
    };
    assert!(note.contains(&format!("“{said}”")), "{note}");
    assert!(note.contains("a read-only repo can be forked"), "{note}");
    assert!(
        note.contains("say the real reason and what you tried"),
        "{note}"
    );
    assert!(
        note.contains("Never around a rule the user set, a card, or the floor."),
        "{note}"
    );
    for text in [
        "I don't have permission to push to the client's repo, so the fix is on my branch.",
        "I’m unable to post there from here.",
        "We can't create the issue: the repo is read only.",
    ] {
        assert!(untried_cant(text).is_some(), "{text}");
    }
    // Still bounded like any follow-up: not after it acted, handed off or
    // raised a card.
    for t in [
        Turn {
            acted_after: true,
            ..turn.clone()
        },
        Turn {
            waiting: true,
            ..turn.clone()
        },
        Turn {
            card_open: true,
            ..turn.clone()
        },
    ] {
        assert_eq!(decide(&t, &[]), Decision::Nothing, "{t:?}");
    }
}

/// What stands: what it tried, an honest reason, the floor, a question,
/// someone else's finding, and "can't" about the work, not access.
#[test]
fn a_tried_or_honest_cant_stands() {
    for text in [
        "I tried a fork and gh: both refused (the org blocks forks), so I can't open the PR.",
        "I can't open Linear: you aren't signed in to it in that Chrome profile.",
        "I can't pay the invoice, that needs you.",
        "I can't type a password for you.",
        "Can I have access to the repo?",
        "The Chief reports that I can't reach the repo with read access.",
        "I can't find the invoice in the folder.",
        "I can't tell which draft you meant.",
        "I can't send that email without your OK.",
        "Done: the PR is up from my fork.",
    ] {
        assert_eq!(untried_cant(text), None, "{text}");
    }
}

/// The CTO's read of #117: a refusal that follows a rule, a card, someone's
/// OK, the floor or a sign-in is never pushed around it; "tool" alone isn't
/// access. One case each.
/// Short stand words are whole words: "domain", "maintains", "discard" and a
/// "$" with no number don't switch the check off (Builder's read of f7a23e444).
#[test]
fn short_stand_words_count_only_as_whole_words() {
    for text in [
        "I can't reach the domain registrar, I don't have access.",
        "I can't send that email, I don't have access to the account.",
        "I can't open that, I don't have access. I'll discard the draft.",
        "I can't push to the repo that maintains the site, I don't have access.",
        "I can't open the $HOME folder, I don't have access.",
    ] {
        assert!(untried_cant(text).is_some(), "{text}");
    }
    for text in [
        "I don't have access, and the plan costs $20 a month.",
        "I don't have access: the token is read-only for me.",
    ] {
        assert_eq!(untried_cant(text), None, "{text}");
    }
}

#[test]
fn a_rule_following_or_sign_in_cant_stands() {
    for text in [
        // 1. Rules, read-only for me, someone's OK.
        "I'm not allowed to push to main.",
        "I can't write to Native OS, it's read-only for me.",
        "I'm not allowed to send that without Julian's OK.",
        // 2. The reason in another sentence of the reply.
        "I can't open the PR. It needs Julian's OK on the card.",
        "I can't push to that repo with my access. Julian's rule is no pushes this week.",
        // 3. Money and signing in.
        "I'm not allowed to make purchases.",
        "I don't have access, the login expired.",
        "I don't have access until you connect Stripe.",
        // 4. "tool" about the work, not access.
        "I can't tell from the tool output whether it ran.",
    ] {
        assert_eq!(untried_cant(text), None, "{text}");
    }
    // The read-only PR still fires.
    assert!(
        untried_cant("I can't open a PR on that repo because I only have read-only access.")
            .is_some()
    );
}

fn check_in(follow_up: bool) -> CheckIn {
    let mut c: CheckIn = serde_json::from_value(serde_json::json!({
        "id": "f1", "note": "n", "nextAt": 0, "createdAt": 0
    }))
    .unwrap();
    c.follow_up = follow_up;
    c
}

#[test]
fn one_waiting_and_a_few_a_day_at_most() {
    let now = 10 * DAY_MS;
    assert!(room_for_one(&[], &[], now));
    assert!(room_for_one(&[check_in(false)], &[], now));
    assert!(
        !room_for_one(&[check_in(true)], &[], now),
        "one already waits"
    );
    let today = vec![now - 1000; MAX_PER_DAY];
    assert!(!room_for_one(&[], &today, now));
    let yesterday = vec![now - DAY_MS - 1; MAX_PER_DAY];
    assert!(room_for_one(&[], &yesterday, now));
}

#[test]
fn a_follow_ups_wake_quotes_the_reply_and_allows_nothing_new() {
    use chrono::FixedOffset;
    let mut c = check_in(true);
    c.note = promise_note("I'll check Slack next.");
    let firing = super::super::schedule::Firing {
        agent_id: "a".into(),
        check_in: c,
        late: false,
        next: None,
        also: Vec::new(),
        manual: false,
        retry: None,
        waited: false,
    };
    let p = super::super::schedule::wake_prompt(&FixedOffset::east_opt(0).unwrap(), &firing, 0);
    assert!(p.starts_with("[A follow-up the app recorded"), "{p}");
    assert!(p.contains("“I'll check Slack next.”"), "{p}");
    assert!(p.contains(super::super::schedule::NOTHING_NEW));
    assert!(!p.contains("you set"), "{p}");
}

#[test]
fn the_user_writing_first_folds_it_into_their_turn() {
    let _serial = store::tests_lock();
    let root = tempfile::tempdir().unwrap();
    store::set_root_for_tests(Some(root.path().to_path_buf()));
    let agent = store::create(store::NewAgent {
        name: "Inbox".into(),
        role: "Mail".into(),
        instructions: "Reads the inbox.".into(),
        shape: None,
        color: None,
        is_main: false,
    })
    .unwrap();
    record(&agent.id, &promise_note("I'll check Slack next."), 1).unwrap();
    // A second can't be added while one waits.
    record(&agent.id, "another", 2).unwrap();
    assert_eq!(store::get(&agent.id).unwrap().check_ins.len(), 1);
    let note = fold_into_user_turn(&agent.id).unwrap();
    assert!(note.contains("I'll check Slack next."), "{note}");
    assert!(store::get(&agent.id).unwrap().check_ins.is_empty());
    assert_eq!(fold_into_user_turn(&agent.id), None);
    store::set_root_for_tests(None);
}

/* ------------------------------------------- asked before looking */

#[test]
fn a_question_for_a_fact_is_found_and_a_decision_is_not() {
    for text in [
        "I searched your work inbox and found nothing. Where is the thread with the ski barons?",
        "Nothing in the shared drive. Do you have the signed contract?",
        "Couldn't find it. Which account did they email you on?",
        "Checked Slack. Can you send me the invoice number?",
    ] {
        assert!(lookup_question(text).is_some(), "{text}");
    }
    for text in [
        "Drafted both. Should I send the first one?",
        "Two venues fit. Which one do you prefer?",
        "The plan is ready. Want me to go ahead?",
        "Where is the thread? I found it in the end, it's in the launch folder.",
        "I found the thread and replied.",
    ] {
        let found = lookup_question(text);
        assert!(found.is_none(), "{text}: {found:?}");
    }
}

fn steps(
    list: &[(super::super::work::StepKind, &str)],
) -> Vec<(super::super::work::StepKind, String)> {
    list.iter().map(|(k, l)| (*k, l.to_string())).collect()
}

fn ski_sources() -> Sources {
    Sources {
        mail: vec![
            "connected: Gmail (jo@work.example)".into(),
            "the user's own Chrome, on mail.google.com".into(),
        ],
        chrome_profiles: vec!["Work".into(), "Personal".into()],
    }
}

#[test]
fn the_ski_barons_miss_names_what_it_didnt_search() {
    use super::super::work::StepKind;
    // It searched the work Gmail only, then asked.
    let done = steps(&[(StepKind::Tool, "Searched Gmail · jo@work.example")]);
    let left = unsearched(&ski_sources(), &done);
    assert_eq!(
        left,
        vec![
            "mail: the user's own Chrome, on mail.google.com".to_string(),
            "the user's Chrome (profiles: Work, Personal)".to_string(),
            "your chat and the team's (search them)".to_string(),
            concat!("files on this ", crate::computer::noun!()).to_string(),
        ]
    );
    let reply = "Nothing in your work Gmail. Where is the thread with the ski barons?";
    let turn = Turn {
        last_reply: Some(reply),
        unsearched: left,
        ..Default::default()
    };
    let Decision::FollowUp(note) = decide(&turn, &[]) else {
        panic!("no nudge")
    };
    assert!(note.starts_with(
        "Asked “Where is the thread with the ski barons?” before looking everywhere."
    ));
    assert!(note.contains("profiles: Work, Personal"));
    assert!(note.contains("mail.google.com"));
}

#[test]
fn what_it_searched_is_left_out() {
    use super::super::work::StepKind;
    let done = steps(&[
        (StepKind::Tool, "Searched Gmail · jo@work.example"),
        (StepKind::Web, "Used your Chrome · mail.google.com"),
        (StepKind::Read, "Looked back through the chat"),
        (StepKind::Search, "Searched for “ski”"),
    ]);
    // Chrome used, but two profiles: the other one is still named.
    assert_eq!(
        unsearched(&ski_sources(), &done),
        vec!["each of the user's Chrome profiles, not just one (Work, Personal)".to_string()]
    );
    let one_profile = Sources {
        chrome_profiles: vec!["Personal".into()],
        ..ski_sources()
    };
    assert!(unsearched(&one_profile, &done).is_empty());
    // Chrome steps elsewhere don't count as mail searched in Chrome.
    let elsewhere = steps(&[
        (StepKind::Tool, "Searched Gmail · jo@work.example"),
        (StepKind::Web, "Used your Chrome · docs.example.com"),
    ]);
    assert!(unsearched(&one_profile, &elsewhere)
        .contains(&"mail: the user's own Chrome, on mail.google.com".to_string()));
}

#[test]
fn a_lookup_nudge_waits_like_the_others_and_needs_somewhere_left() {
    let reply = "Nothing in the work inbox. Which account did they email you on?";
    let turn = Turn {
        last_reply: Some(reply),
        unsearched: vec!["the user's Chrome (profiles: Personal)".into()],
        ..Default::default()
    };
    assert!(matches!(decide(&turn, &[]), Decision::FollowUp(_)));
    for t in [
        Turn {
            unsearched: Vec::new(),
            ..turn.clone()
        },
        Turn {
            card_open: true,
            ..turn.clone()
        },
        Turn {
            waiting: true,
            ..turn.clone()
        },
        Turn {
            acted_after: true,
            ..turn.clone()
        },
    ] {
        assert_eq!(decide(&t, &[]), Decision::Nothing, "{t:?}");
    }
    // A decision question never gets one, however much is left.
    let decision = Turn {
        last_reply: Some("Both drafts are ready. Should I send the first one?"),
        ..turn.clone()
    };
    assert_eq!(decide(&decision, &[]), Decision::Nothing);
}

use super::*;
use chrono::NaiveDate;

fn facts() -> Facts {
    Facts {
        open_job: true,
        own_chat: true,
        progressed: true,
        ..Facts::default()
    }
}

fn at(h: u32, m: u32) -> chrono::NaiveDateTime {
    // A Wednesday.
    NaiveDate::from_ymd_opt(2026, 12, 2)
        .unwrap()
        .and_hms_opt(h, m, 0)
        .unwrap()
}

#[test]
fn continues_an_open_user_task_after_a_finished_turn() {
    assert_eq!(decide(&facts()), Decision::CarryOn { idle_turns: 0 });
}

#[test]
fn no_open_job_leaves_it_alone() {
    let f = Facts {
        open_job: false,
        ..facts()
    };
    assert_eq!(decide(&f), Decision::Leave);
}

#[test]
fn waits_on_a_pending_question_or_approval() {
    for f in [
        Facts {
            card_open: true,
            ..facts()
        },
        Facts {
            asked_user: true,
            ..facts()
        },
    ] {
        assert!(matches!(decide(&f), Decision::Hold { .. }));
    }
}

#[test]
fn waits_on_a_teammate_when_it_handed_work_off() {
    let f = Facts {
        waiting_on_other: true,
        ..facts()
    };
    assert!(matches!(decide(&f), Decision::Hold { .. }));
}

#[test]
fn two_turns_with_nothing_new_stop_it_with_one_line_and_the_task_waits() {
    let first = Facts {
        progressed: false,
        ..facts()
    };
    assert_eq!(decide(&first), Decision::CarryOn { idle_turns: 1 });
    let second = Facts {
        progressed: false,
        idle_turns: 1,
        ..facts()
    };
    // It won't end there with no next step: one hidden turn asks for it.
    assert_eq!(decide(&second), Decision::AskNextStep { idle_turns: 2 });
    let third = Facts {
        progressed: false,
        idle_turns: 2,
        next_step_asked: true,
        ..facts()
    };
    assert_eq!(
        decide(&third),
        Decision::Stall {
            why: Stall::NoProgress,
            idle_turns: 3
        }
    );
    assert!(stall_line("Site", &Stall::NoProgress).contains("no next step"));
}

#[test]
fn the_next_step_ask_never_goes_past_the_caps() {
    let at_cap = Facts {
        progressed: false,
        idle_turns: 1,
        turns: CAP,
        ..facts()
    };
    assert!(matches!(decide(&at_cap), Decision::Stall { .. }));
    let day_used = Facts {
        progressed: false,
        idle_turns: 1,
        day_turns: DAY_CAP,
        ..facts()
    };
    assert!(matches!(decide(&day_used), Decision::Stall { .. }));
}

#[test]
fn progress_after_the_ask_gives_the_next_stall_its_ask_again() {
    let mut job = Job {
        next_step_asked: true,
        ..Job::default()
    };
    apply(&mut job, &Decision::CarryOn { idle_turns: 0 }, 1);
    assert!(!job.next_step_asked);
    apply(&mut job, &Decision::AskNextStep { idle_turns: 2 }, 2);
    assert!(job.next_step_asked);
    assert_eq!(job.turns, 2, "the ask counts as a carry-on");
}

#[test]
fn a_turn_with_a_real_step_or_result_resets_the_count() {
    let f = Facts {
        progressed: true,
        idle_turns: 1,
        ..facts()
    };
    assert_eq!(decide(&f), Decision::CarryOn { idle_turns: 0 });
}

#[test]
fn a_routine_room_outside_or_taken_over_turn_never_carries_on() {
    let f = Facts {
        own_chat: false,
        ..facts()
    };
    assert_eq!(decide(&f), Decision::Leave);
}

#[test]
fn save_my_limits_and_pause_stop_it() {
    assert_eq!(
        decide(&Facts {
            save_limits: true,
            ..facts()
        }),
        Decision::Leave
    );
    assert_eq!(
        decide(&Facts {
            paused: true,
            ..facts()
        }),
        Decision::Leave
    );
}

#[test]
fn the_cap_stops_it_and_says_so() {
    let f = Facts {
        turns: CAP,
        ..facts()
    };
    assert_eq!(
        decide(&f),
        Decision::Stall {
            why: Stall::Cap,
            idle_turns: 0
        }
    );
    let under = Facts {
        turns: CAP - 1,
        ..facts()
    };
    assert_eq!(decide(&under), Decision::CarryOn { idle_turns: 0 });
    let line = stall_line("Site", &Stall::Cap);
    assert!(line.contains("12") && line.contains("40"));
}

#[test]
fn the_carry_on_text_names_the_done_when_and_the_due_time() {
    let mut t = tasks::new_task_for_tests("Publish the staging page", State::Doing);
    let job = Job {
        done_when: "the preview loads".into(),
        due_at: 2_000,
        turns: 2,
        ..Job::default()
    };
    t.job = Some(job.clone());
    let text = carry_on_text(&t, &job, 1_000);
    assert!(text.contains("Publish the staging page"));
    assert!(text.contains("the preview loads"));
    assert!(text.contains("hears back by"));
    assert!(text.contains("Carry-on 3 of 12"));
    let late = carry_on_text(&t, &job, 9_000);
    assert!(late.contains("has passed"));
}

#[test]
fn the_default_due_is_the_top_of_the_hour_after_next_inside_working_hours() {
    assert_eq!(default_due(at(14, 20)), at(16, 0));
    assert_eq!(default_due(at(9, 0)), at(11, 0));
}

#[test]
fn outside_working_hours_the_default_due_is_half_past_nine() {
    assert_eq!(
        default_due(at(17, 40)),
        NaiveDate::from_ymd_opt(2026, 12, 3)
            .unwrap()
            .and_hms_opt(9, 30, 0)
            .unwrap()
    );
    assert_eq!(default_due(at(6, 10)), at(9, 30));
    // Friday evening goes to Monday.
    let fri = NaiveDate::from_ymd_opt(2026, 12, 4)
        .unwrap()
        .and_hms_opt(20, 0, 0)
        .unwrap();
    assert_eq!(
        default_due(fri),
        NaiveDate::from_ymd_opt(2026, 12, 7)
            .unwrap()
            .and_hms_opt(9, 30, 0)
            .unwrap()
    );
}

#[test]
fn pick_takes_the_soonest_open_user_job_and_skips_stalled_and_waiting_ones() {
    let job = |due| {
        Some(Job {
            due_at: due,
            ..Job::default()
        })
    };
    let mut a = tasks::new_task_for_tests("a", State::Next);
    a.job = job(500);
    let mut b = tasks::new_task_for_tests("b", State::Doing);
    b.job = job(100);
    let mut c = tasks::new_task_for_tests("c", State::Next);
    c.job = Some(Job {
        due_at: 1,
        stalled: Some(Stall::Cap),
        ..Job::default()
    });
    let mut d = tasks::new_task_for_tests("d", State::Waiting);
    d.job = job(0);
    let plain = tasks::new_task_for_tests("e", State::Next);
    let all = vec![a, b.clone(), c, d, plain];
    assert_eq!(pick(&all, 5).map(|t| t.title.as_str()), Some("b"));
}

#[test]
fn only_a_change_or_a_real_send_counts_and_reads_and_lookups_do_not() {
    let ours = |t: &str| format!("mcp__{}__{t}", crate::agents::prompts::SERVER_KEY);
    for t in [
        "message_agent",
        "share_file",
        "share_result",
        "bring_to_user",
        "request_login",
    ] {
        assert!(tool_acts(&ours(t)), "{t}");
    }
    // Listing teammates, looking up what the team did, and the task list read.
    for t in [
        "list_agents",
        "team_requests",
        "team_lookup",
        "search_my_chat",
        "tasks",
        "task_update",
        "task_add",
    ] {
        assert!(!tool_acts(&ours(t)), "{t}");
    }
    for t in ["Edit", "Write", "MultiEdit", "NotebookEdit"] {
        assert!(tool_acts(t), "{t}");
    }
    for t in [
        "Read",
        "Grep",
        "Glob",
        "LS",
        "WebFetch",
        "WebSearch",
        "Bash",
    ] {
        assert!(!tool_acts(t), "{t}");
    }
}

#[test]
fn a_bash_read_does_not_count_and_the_work_loop_asks_the_classifier() {
    // Bash is decided by the command, in on_action; `tool_acts` never says yes to it.
    let src = std::fs::read_to_string(concat!(env!("CARGO_MANIFEST_DIR"), "/src/agents/work.rs"))
        .unwrap();
    let flat: String = src.split_whitespace().collect::<Vec<_>>().join(" ");
    assert!(flat.contains("super::keep_going::bash_acts(agent_id, c)"));
    let kg = std::fs::read_to_string(concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/src/agents/keep_going.rs"
    ))
    .unwrap();
    let kg: String = kg.split_whitespace().collect::<Vec<_>>().join(" ");
    assert!(kg.contains("classify_command(command, ctx) != super::autoallow::Class::Read"));
    assert!(kg.contains("bash_counts(command, &ctx)"));
}

#[test]
fn bash_reads_give_no_progress_and_writes_do() {
    let home = "/Users/fictional-tester";
    let own = format!("{home}/Library/Application Support/FictionalApp/agents/a1");
    let ctx = super::super::autoallow::Ctx {
        home: home.into(),
        own_home: own.clone().into(),
        cwd: own.clone().into(),
        scratch: vec![own.into()],
        app_data: vec![format!("{home}/Library/Application Support/FictionalApp").into()],
        ..Default::default()
    };
    for c in ["ls", "git status", "cat notes.md"] {
        assert!(!bash_counts(c, &ctx), "{c}");
    }
    for c in [
        "git push origin main",
        "echo hi > out.txt",
        "curl -X POST https://example.com/x",
    ] {
        assert!(bash_counts(c, &ctx), "{c}");
    }
}

#[test]
fn the_drain_calls_the_driver_after_return_results_in_the_finished_arm() {
    let src = std::fs::read_to_string(concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/src/agents/runner/drain.rs"
    ))
    .unwrap();
    // Comments out, whitespace flattened: the call must sit right after
    // `return_results(.., None);` in the Finished arm.
    let code: String = src
        .lines()
        .filter(|l| !l.trim_start().starts_with("//"))
        .collect::<Vec<_>>()
        .join(" ");
    let flat: String = code.split_whitespace().collect::<Vec<_>>().join(" ");
    assert!(
        flat.contains(
            "return_results(&app, &agent_id, since, None); crate::agents::keep_going::after_turn("
        ),
        "keep_going::after_turn must follow return_results in the Finished arm"
    );
    assert_eq!(flat.matches("keep_going::after_turn(").count(), 1);
}

#[test]
fn the_day_cap_stops_a_job_that_keeps_resetting_its_twelve() {
    let f = Facts {
        day_turns: DAY_CAP,
        turns: 3,
        ..facts()
    };
    assert_eq!(
        decide(&f),
        Decision::Stall {
            why: Stall::DayCap,
            idle_turns: 0
        }
    );
    let line = stall_line("Site", &Stall::DayCap);
    assert!(line.contains("40") && line.contains("12"));
}

#[test]
fn the_delegator_resumes_when_the_answer_arrives() {
    let waiting = Facts {
        waiting_on_other: true,
        idle_turns: 1,
        ..facts()
    };
    assert_eq!(decide(&waiting), Decision::Hold { idle_turns: 1 });
    // The turn that took the teammate's answer: nothing is waited on now.
    let answered = Facts {
        waiting_on_other: false,
        progressed: true,
        idle_turns: 1,
        ..facts()
    };
    assert_eq!(decide(&answered), Decision::CarryOn { idle_turns: 0 });
}

#[test]
fn saying_working_on_it_and_updating_its_own_task_is_no_progress() {
    // Its own task_update, notes and reads leave nothing the app counts.
    assert!(!progress_of(false, false, false, false));
}

#[test]
fn a_result_a_changed_file_a_hand_off_or_the_users_word_is_progress() {
    assert!(progress_of(false, true, false, false));
    assert!(progress_of(false, false, true, false));
    assert!(progress_of(true, false, false, false));
    assert!(progress_of(false, false, false, true));
}

#[test]
fn quiet_hours_hold_notifications_not_work() {
    let src = include_str!("keep_going.rs");
    let code = src.split("#[cfg(test)]").next().unwrap();
    assert!(!code.to_lowercase().contains("quiet_hours") && !code.contains("quiet::"));
}

#[test]
fn a_plain_task_add_makes_a_job() {
    let mut list = Vec::new();
    for source in [Source::User, Source::Assigned] {
        let (id, _) = tasks::add_in(&mut list, format!("{source:?} ask"), source, None, 1_000);
        let t = list.iter().find(|t| t.id == id).unwrap();
        let job = t.job.as_ref().expect("every ask is a job");
        assert!(job.due_at > 1_000 && job.done_when.is_empty());
    }
    // A teammate's message_agent ask and the agent's own step are not jobs:
    // an ask is closed by its reply, which a hidden own-chat turn can't send.
    for source in [Source::Own, Source::Agent] {
        let (id, _) = tasks::add_in(&mut list, format!("{source:?} line"), source, None, 1_000);
        assert!(list.iter().find(|t| t.id == id).unwrap().job.is_none());
    }
}

#[test]
fn an_assigned_or_requested_job_carries_on_after_the_turn_that_answered_a_request() {
    // Owed answers don't exclude the turn; outside text, rooms and tickets do.
    assert!(own_turn(true, false, false));
    assert!(!own_turn(false, false, false));
    assert!(!own_turn(true, true, false));
    assert!(!own_turn(true, false, true));
    let src = include_str!("runner/after_turn.rs");
    let flat: String = src.split_whitespace().collect::<Vec<_>>().join(" ");
    assert!(
        flat.contains("keep_going::own_turn(r.tickets.is_empty(), r.outside, r.room.is_some())")
    );
    assert!(!flat.contains("fn job_eligible(agent_id: &str) -> bool { RUNTIMES .lock() .unwrap_or_else(|e| e.into_inner()) .get(agent_id) .is_some_and(|r| { r.tickets.is_empty() && !r.outside && r.room.is_none() && r.owed.is_empty()"));
}

#[test]
fn a_carry_on_turn_is_itself_eligible_so_the_chain_goes_past_one() {
    // A carry-on is From::App with no owed answer, no ticket, no room.
    assert!(own_turn(true, false, false));
    let first = Facts {
        turns: 0,
        ..facts()
    };
    let second = Facts {
        turns: 1,
        ..facts()
    };
    assert_eq!(decide(&first), Decision::CarryOn { idle_turns: 0 });
    assert_eq!(decide(&second), Decision::CarryOn { idle_turns: 0 });
}

#[test]
fn a_stalled_job_restarts_on_the_users_word() {
    let mut cap = tasks::new_task_for_tests("a", State::Doing);
    cap.job = Some(Job {
        turns: CAP,
        idle_turns: 1,
        stalled: Some(Stall::Cap),
        ..Job::default()
    });
    assert!(tasks::restart(&mut cap, 5, true));
    let j = cap.job.as_ref().unwrap();
    assert_eq!((j.turns, j.idle_turns, j.stalled.clone()), (0, 0, None));

    let mut day = tasks::new_task_for_tests("b", State::Doing);
    day.job = Some(Job {
        day_turns: DAY_CAP,
        stalled: Some(Stall::DayCap),
        ..Job::default()
    });
    assert!(tasks::restart(&mut day, 5, true));
    assert_eq!(day.job.as_ref().unwrap().day_turns, 0);

    let mut idle = tasks::new_task_for_tests("c", State::Waiting);
    idle.job = Some(Job {
        idle_turns: 2,
        stalled: Some(Stall::NoProgress),
        ..Job::default()
    });
    assert!(tasks::restart(&mut idle, 5, false));
    assert_eq!(idle.state, State::Doing);

    let mut fine = tasks::new_task_for_tests("d", State::Doing);
    fine.job = Some(Job::default());
    assert!(!tasks::restart(&mut fine, 5, true));
    let mut done = tasks::new_task_for_tests("e", State::Done);
    done.job = Some(Job {
        stalled: Some(Stall::Cap),
        ..Job::default()
    });
    assert!(!tasks::restart(&mut done, 5, true));
}

#[test]
fn the_users_typed_message_restarts_stalled_jobs() {
    let src = include_str!("runner/inbox.rs");
    let flat: String = src.split_whitespace().collect::<Vec<_>>().join(" ");
    assert!(flat.contains("super::quiet::user_wrote(store::now_ms()); // A stalled job picks up again on their word (`keep_going`). crate::agents::keep_going::user_spoke(agent_id, typed.as_deref());"));
}

#[test]
fn browser_actions_count_and_reads_dont_by_full_tool_name() {
    let chrome = crate::user_chrome::tools::SERVER_KEY;
    let own = crate::agent_browser::tools::SERVER_KEY;
    for server in [chrome, own] {
        for tool in [
            "click",
            "type",
            "press",
            "navigate",
            "open",
            "attach_image",
            "close_tab",
        ] {
            assert!(
                browser_acts(&format!("mcp__{server}__{tool}")),
                "{server} {tool}"
            );
        }
        for tool in [
            "read_page",
            "find",
            "get_text",
            "tabs",
            "scroll",
            "wait_for",
            "screenshot",
        ] {
            assert!(
                !browser_acts(&format!("mcp__{server}__{tool}")),
                "{server} {tool}"
            );
        }
    }
    // A bare name or another server's `click` is not ours.
    assert!(!browser_acts("click"));
    assert!(!browser_acts("mcp__figma__click"));
}

#[test]
fn a_browser_action_this_turn_is_progress_and_one_before_it_is_not() {
    note_act("kg-test-agent", 1_000);
    assert!(acted_since("kg-test-agent", 900));
    assert!(!acted_since("kg-test-agent", 1_001));
    assert!(!acted_since("kg-nobody", 0));
}

#[test]
fn describe_tool_marks_acting_browser_calls() {
    let chrome = crate::user_chrome::tools::SERVER_KEY;
    let click = crate::agents::work::describe_tool(&format!("mcp__{chrome}__click"), None).unwrap();
    assert!(click.acts);
    let read =
        crate::agents::work::describe_tool(&format!("mcp__{chrome}__read_page"), None).unwrap();
    assert!(!read.acts);
}

#[test]
fn any_word_restarts_a_no_progress_stop_but_cap_and_day_cap_need_keep_going() {
    let stalled = |why: Stall| {
        let mut t = tasks::new_task_for_tests("Publish the staging page", State::Doing);
        t.job = Some(Job {
            turns: CAP,
            day_turns: DAY_CAP,
            stalled: Some(why),
            ..Job::default()
        });
        t
    };
    // Not explicit: only the no-progress stop moves.
    let mut idle = stalled(Stall::NoProgress);
    assert!(tasks::restart(&mut idle, 9, false));
    for why in [Stall::Cap, Stall::DayCap] {
        let mut t = stalled(why);
        assert!(!tasks::restart(&mut t, 9, false));
        let j = t.job.as_ref().unwrap();
        assert!(
            j.stalled.is_some() && j.day_turns == DAY_CAP,
            "a plain word must not zero the guard"
        );
    }
    // Explicit: they move, and the day's count resets only here.
    let mut t = stalled(Stall::DayCap);
    assert!(tasks::restart(&mut t, 9, true));
    assert_eq!(t.job.as_ref().unwrap().day_turns, 0);
}

#[test]
fn keep_going_words_and_naming_the_task_are_explicit() {
    assert!(says_keep_going("ok keep going on it"));
    assert!(says_keep_going("Carry on"));
    assert!(!says_keep_going("what's the weather"));
    for yes in [
        "keep going",
        "continue",
        "Continue.",
        "ok, go on",
        "please keep going!",
        "No, keep going",
        "please do keep going",
    ] {
        assert!(says_keep_going(yes), "{yes}");
    }
    for no in [
        "don't continue",
        "please don't keep going",
        "do not carry on",
        "never keep going",
        "discontinued the plan",
        "we can go on about the logo for a while, but the site needs the new hero first",
    ] {
        assert!(!says_keep_going(no), "{no}");
    }
    assert!(names_task(
        "how is publish the staging page going",
        "Publish the staging page"
    ));
    assert!(!names_task(
        "what's the weather",
        "Publish the staging page"
    ));
    assert!(!names_task("anything", ""));
}

#[test]
fn a_day_cap_stop_is_picked_again_once_the_day_rolls() {
    let mut t = tasks::new_task_for_tests("a", State::Doing);
    t.job = Some(Job {
        day_start: 1_000,
        day_turns: DAY_CAP,
        stalled: Some(Stall::DayCap),
        ..Job::default()
    });
    let all = vec![t];
    assert!(pick(&all, 1_000 + DAY_MS - 1).is_none());
    assert!(pick(&all, 1_000 + DAY_MS).is_some());
    // The cap stop itself never rolls over.
    let mut c = tasks::new_task_for_tests("c", State::Doing);
    c.job = Some(Job {
        day_start: 1_000,
        stalled: Some(Stall::Cap),
        ..Job::default()
    });
    assert!(pick(&[c], 1_000 + 5 * DAY_MS).is_none());
}

#[test]
fn a_message_agent_ask_is_never_picked_even_with_a_job_on_an_old_line() {
    let mut t = tasks::new_task_for_tests("ask", State::Doing);
    t.source = Source::Agent;
    t.job = Some(Job::default());
    assert!(pick(&[t], 5).is_none());
}

#[test]
fn the_day_cap_line_promises_only_the_next_turn() {
    let kg = std::fs::read_to_string(concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/src/agents/keep_going.rs"
    ))
    .unwrap();
    assert!(kg.contains("It carries on with its next turn tomorrow"));
    assert!(!kg.contains("picks up tomorrow"));
}

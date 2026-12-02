use super::*;
use crate::agents::tasks::{new_task_for_tests, Job};

fn row(agent: &str, id: &str, title: &str, job: Job) -> Row {
    let mut task = new_task_for_tests(title, State::Next);
    task.id = id.into();
    task.source = Source::User;
    task.job = Some(job);
    Row {
        agent_id: agent.to_lowercase(),
        agent: agent.into(),
        task,
    }
}

fn target(owner: &str, task: &str, bar: &str, due: Option<i64>) -> Target {
    Target {
        owner: owner.into(),
        task: task.into(),
        done_when: bar.into(),
        due_in_minutes: due,
    }
}

#[test]
fn every_open_goal_needs_a_target_not_only_the_hot_ones() {
    let rows = vec![
        row("Maverick", "a1b2c3d4", "Equipment page", Job::default()),
        row("Marketing", "e5f6a7b8", "Launch copy", Job::default()),
        row(
            "Phone",
            "c9d0e1f2",
            "Lost-Mac alert",
            Job {
                done_when: "QA passes on iPhone and Android".into(),
                deadline: true,
                ..Job::default()
            },
        ),
    ];
    // Only the hot one: the other one is named, with what it lacks.
    let hot = [target(
        "Maverick",
        "a1b2c3d4",
        "all 9 rows pass the pair walk",
        Some(480),
    )];
    let lacking = missing(&rows, &hot);
    assert_eq!(
        lacking,
        vec!["Marketing’s “Launch copy” (e5f6a7b8): no bar, no time".to_string()]
    );
    // A target is a bar: an empty one isn't; a line already carrying a bar
    // and a time counts with no target.
    let blank = [hot[0].clone(), target("marketing", "e5f6", "  ", Some(60))];
    assert_eq!(missing(&rows, &blank).len(), 1);
    let all = [
        hot[0].clone(),
        target(
            "marketing",
            "e5f6",
            "3 drafts mined from real posts",
            Some(420),
        ),
    ];
    assert!(missing(&rows, &all).is_empty());
    // A target naming no open goal is reported, not silently dropped.
    let stray = [target("Ghost", "zzzz9999", "x", Some(5))];
    assert_eq!(unknown(&rows, &stray), vec!["Ghost zzzz9999".to_string()]);
}

#[test]
fn only_open_unheld_asks_are_goals() {
    let mut r = row("Mail", "a", "x", Job::default());
    assert!(is_open_goal(&r.task));
    r.task.state = State::Done;
    assert!(!is_open_goal(&r.task));
    let mut own = row("Mail", "b", "y", Job::default());
    own.task.source = Source::Own;
    assert!(!is_open_goal(&own.task));
    let mut waiting = row("Mail", "w2", "v", Job::default());
    waiting.task.state = State::Waiting;
    assert!(
        !is_open_goal(&waiting.task),
        "waiting on the user, who is leaving"
    );
    let held = row(
        "Mail",
        "c",
        "z",
        Job {
            held: true,
            ..Job::default()
        },
    );
    assert!(!is_open_goal(&held.task));
    let mut plain = row("Mail", "d", "w", Job::default());
    plain.task.job = None;
    assert!(!is_open_goal(&plain.task));
}

/// The real path: refused while a goal lacks a target, then each target is
/// written on its line as a bar and a time.
#[test]
fn the_plan_is_refused_until_complete_then_written_on_each_line() {
    let _serial = crate::agents::store::tests_lock();
    let root = tempfile::tempdir().unwrap();
    crate::agents::store::set_root_for_tests(Some(root.path().to_path_buf()));
    struct Tidy;
    impl Drop for Tidy {
        fn drop(&mut self) {
            crate::agents::store::set_root_for_tests(None);
        }
    }
    let _tidy = Tidy;
    let mk = |name: &str, is_main: bool| {
        store::create(store::NewAgent {
            name: name.into(),
            role: "Builds".into(),
            instructions: "Builds.".into(),
            shape: None,
            color: None,
            is_main,
        })
        .unwrap()
    };
    let chief = mk("Chief", true);
    let dev = mk("Layout", false);
    let (a, _) = tasks::add(&dev.id, "Equipment page", Source::User, None);
    let (b, _) = tasks::add(&dev.id, "Rates page", Source::User, None);
    let only_a = json!({ "back_in_minutes": 480, "targets": [
        { "owner": "Layout", "task": a, "done_when": "Equipment passes the pair walk", "due_in_minutes": 300 }
    ]});
    let refused = plan(&chief, &only_a).unwrap_err();
    assert!(
        refused.contains("1 of 2 open goals have no target") && refused.contains("Rates page"),
        "{refused}"
    );
    assert!(plan(&dev, &only_a).unwrap_err().contains("Chief's"));
    let both = json!({ "back_in_minutes": 480, "targets": [
        { "owner": "Layout", "task": a, "done_when": "Equipment passes the pair walk", "due_in_minutes": 300 },
        { "owner": "Layout", "task": b, "done_when": "Rates shows all 14 rates" }
    ]});
    let (said, line) = plan(&chief, &both).unwrap();
    assert!(said.starts_with("Set: 2 open goals"), "{said}");
    assert!(
        line.contains("Equipment passes the pair walk")
            && line.contains("Rates shows all 14 rates"),
        "{line}"
    );
    let ja = tasks::find(&dev.id, &a).unwrap().job.unwrap();
    let jb = tasks::find(&dev.id, &b).unwrap().job.unwrap();
    assert!(ja.deadline && jb.deadline);
    // No time given for b: it is due when the user is back.
    assert_eq!(jb.due_at - jb.set_at, 480 * 60_000);
    assert_eq!(ja.due_at - ja.set_at, 300 * 60_000);
    // Now both carry a target: an empty plan is accepted.
    assert!(plan(&chief, &json!({ "back_in_minutes": 60, "targets": [] })).is_ok());
}

/// A user's own time is never moved by a target: only a line with no time
/// gets one, and that one is the team's (no card to the user).
#[test]
fn a_target_never_moves_the_users_own_time() {
    use crate::agents::tasks::set_goal;
    let mut users = Job::default();
    crate::agents::deadline::apply_due(&mut users, 5_000_000, 1_000);
    let away = Goal {
        done_when: "Dana has the Friday date in writing".into(),
        due_in_minutes: Some(600),
    };
    set_goal(&mut users, &away, 2_000);
    assert_eq!((users.due_at, users.set_at), (5_000_000, 1_000));
    assert!(users.deadline && !users.team_time);
    assert_eq!(users.done_when, "Dana has the Friday date in writing");

    let mut none = Job::default();
    set_goal(&mut none, &away, 2_000);
    assert!(none.deadline && none.team_time);
    assert_eq!(none.due_at, 2_000 + 600 * 60_000);
    // The Chief re-planning moves its own target, with fresh pace checks,
    // and it stays the team's.
    none.paced = 2;
    none.warned_at = 2_500;
    let sooner = Goal {
        due_in_minutes: Some(5),
        ..away.clone()
    };
    set_goal(&mut none, &sooner, 3_000);
    assert_eq!(none.due_at, 3_000 + 5 * 60_000);
    assert_eq!((none.set_at, none.paced, none.warned_at), (3_000, 0, 0));
    assert!(none.deadline && none.team_time);
    // A Hold off the user chose survives a re-plan.
    none.held = true;
    set_goal(&mut none, &away, 3_500);
    assert!(none.held && none.team_time);
    none.held = false;
    // The user giving a time makes it theirs.
    crate::agents::deadline::apply_due(&mut none, 9_000_000, 4_000);
    assert!(!none.team_time);
}

/// A miss on the team's own time never asks the user: the card is a line,
/// the can't-make card is refused, and the Chief's prompt says whose time it is.
#[test]
fn the_teams_own_time_never_asks_the_user() {
    use crate::agents::deadline::{for_time, Says, TEAM_TIME_NOTE};
    assert_eq!(for_time(Says::Card, true), Says::Line);
    assert_eq!(for_time(Says::Card, false), Says::Card);
    assert_eq!(for_time(Says::Nothing, true), Says::Nothing);
    let team = Job {
        deadline: true,
        team_time: true,
        ..Job::default()
    };
    assert!(!crate::agents::deadline_ask::may_ask(&team));
    let users = Job {
        team_time: false,
        ..team.clone()
    };
    assert!(crate::agents::deadline_ask::may_ask(&users));
    assert!(TEAM_TIME_NOTE.contains("not one the user gave"));
    // A missed team time goes to the Chief, never the user.
    use crate::agents::deadline::past_due_tell;
    assert!(past_due_tell(&team).contains("tell the Chief"));
    assert!(!past_due_tell(&team).contains("tell the user right"));
    assert_eq!(past_due_tell(&users), "tell the user right away");
}

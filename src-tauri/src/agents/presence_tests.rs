use super::*;
use serde_json::json;

const MIN: i64 = 60_000;

fn signals(locked: bool, idle_min: Option<i64>) -> Signals {
    Signals {
        locked,
        idle_ms: idle_min.map(|m| m * MIN),
    }
}

#[test]
fn auto_is_at_the_desk_until_idle_reaches_the_setting() {
    let s = Saved::default();
    assert_eq!(effective(&s, signals(false, Some(0)), 0), Status::Desk);
    assert_eq!(effective(&s, signals(false, Some(9)), 0), Status::Desk);
    assert_eq!(effective(&s, signals(false, Some(10)), 0), Status::Away);
    let s = Saved {
        idle_minutes: 30,
        ..Saved::default()
    };
    assert_eq!(effective(&s, signals(false, Some(10)), 0), Status::Desk);
}

#[test]
fn idle_that_cant_be_read_never_says_away() {
    assert_eq!(
        effective(&Saved::default(), signals(false, None), 0),
        Status::Desk
    );
}

#[test]
fn a_locked_screen_is_away_even_over_a_manual_desk_pick() {
    let s = Saved {
        mode: Mode::Desk,
        ..Saved::default()
    };
    assert_eq!(effective(&s, signals(true, Some(0)), 0), Status::Away);
    // Unlocking goes back to the pick, however long the idle.
    assert_eq!(effective(&s, signals(false, Some(600)), 0), Status::Desk);
}

#[test]
fn a_manual_away_holds_while_the_user_types() {
    let s = Saved {
        mode: Mode::Away,
        ..Saved::default()
    };
    assert_eq!(effective(&s, signals(false, Some(0)), 0), Status::Away);
}

#[test]
fn a_pick_with_an_end_goes_back_to_auto_at_that_time() {
    let s = Saved {
        mode: Mode::Away,
        until: Some(100 * MIN),
        ..Saved::default()
    };
    assert_eq!(s.mode_at(99 * MIN), Mode::Away);
    assert_eq!(s.mode_at(100 * MIN), Mode::Auto);
    assert_eq!(
        effective(&s, signals(false, Some(0)), 100 * MIN),
        Status::Desk
    );
}

#[test]
fn the_default_rules_keep_the_screen_off_at_the_desk_and_hold_banners_away() {
    let s = Saved::default();
    assert!(!s.rules(Status::Desk).screen);
    // "Ping me for messages" starts off at the desk (B mock).
    assert!(s.rules(Status::Desk).hold_banners);
    assert!(s.rules(Status::Away).keep_batch);
    assert!(s.rules(Status::Away).screen);
    assert!(s.rules(Status::Away).hold_banners);
}

#[test]
fn an_old_file_without_rules_reads_with_the_defaults() {
    let s: Saved = serde_json::from_value(json!({ "mode": "away" })).unwrap();
    assert_eq!(s.mode, Mode::Away);
    assert_eq!(s.idle_minutes, DEFAULT_IDLE_MINUTES);
    assert_eq!(s.desk, Rules::DESK);
    assert_eq!(s.away, Rules::AWAY);
}

#[test]
fn transitions_name_going_away_and_coming_back_once_each() {
    let mut cell = None;
    assert_eq!(
        transition(&mut cell, Status::Desk, 1),
        Shift::First(Status::Desk)
    );
    assert_eq!(transition(&mut cell, Status::Desk, 2), Shift::None);
    assert_eq!(transition(&mut cell, Status::Away, 3), Shift::WentAway);
    assert_eq!(transition(&mut cell, Status::Away, 4), Shift::None);
    assert_eq!(
        transition(&mut cell, Status::Desk, 5),
        Shift::CameBack { away_since: 3 }
    );
}

#[test]
fn starting_up_away_is_no_departure() {
    let mut cell = None;
    assert_eq!(
        transition(&mut cell, Status::Away, 1),
        Shift::First(Status::Away)
    );
}

#[test]
fn the_tool_reads_modes_ends_and_idle() {
    let (m, u, i) = wanted(&json!({ "mode": "away", "for_minutes": 30 }), 0).unwrap();
    assert_eq!(m, Some(Mode::Away));
    assert_eq!(u, Some(Some(30 * MIN)));
    assert_eq!(i, None);
    // A pick without an end clears an old one.
    let (_, u, _) = wanted(&json!({ "mode": "desk" }), 0).unwrap();
    assert_eq!(u, Some(None));
    // Only the idle wait leaves the pick alone.
    let (m, u, i) = wanted(&json!({ "idle_minutes": 20 }), 0).unwrap();
    assert_eq!((m, u, i), (None, None, Some(20)));
}

#[test]
fn the_tool_refuses_what_it_cant_mean() {
    for bad in [
        json!({}),
        json!({ "mode": "gone" }),
        json!({ "mode": "away", "for_minutes": 0 }),
        json!({ "mode": "auto", "for_minutes": 30 }),
        // An end with no pick would end the user's own pick (CTO, 2 Dec).
        json!({ "idle_minutes": 240, "for_minutes": 1 }),
        json!({ "for_minutes": 5 }),
        json!({ "idle_minutes": 0 }),
        json!({ "idle_minutes": 1000 }),
    ] {
        assert!(wanted(&bad, 0).is_err(), "{bad}");
    }
}

#[test]
fn the_tool_is_never_for_outside_text() {
    assert!(call(&json!({ "mode": "away" }), true, 0).is_err());
}

#[test]
fn the_briefing_line_says_what_the_status_allows() {
    let desk = describe(
        Now {
            status: Status::Desk,
            since: 0,
        },
        Rules::DESK,
    );
    assert!(desk.contains("at their desk"));
    assert!(desk.contains("open no window"));
    assert!(desk.contains("queue_for_away"));
    let away = describe(
        Now {
            status: Status::Away,
            since: 0,
        },
        Rules::AWAY,
    );
    assert!(away.contains("is away"));
    assert!(away.contains("may use the screen"));
    assert!(!away.contains("open no window"));
    // No clock: the prompt must not change between turns.
    assert!(!desk.chars().any(|c| c.is_ascii_digit()));
}

#[test]
fn a_locked_screen_reads_as_away_in_the_label() {
    let s = Saved {
        mode: Mode::Desk,
        ..Saved::default()
    };
    assert!(label(&s).contains("locked screen still counts as away"));
}

#[test]
fn at_the_desk_the_engine_gets_no_browser() {
    let env = engine_env(false);
    assert!(env.contains(&("BROWSER", "none")));
    assert!(env.contains(&("MOGBOT_DESK", "1")));
    assert!(engine_env(true).is_empty());
}

#[test]
fn settings_and_the_phone_change_only_what_they_name() {
    let c: Change = serde_json::from_value(json!({ "idleMinutes": 20 })).unwrap();
    assert_eq!(c.mode, None);
    assert_eq!(c.until, None);
    let c: Change = serde_json::from_value(json!({ "mode": "away", "until": null })).unwrap();
    assert_eq!(c.mode, Some(Mode::Away));
    assert_eq!(c.until, Some(None));
}

#[test]
fn a_change_from_settings_is_checked() {
    let past: Change = serde_json::from_value(json!({ "mode": "away", "until": 5 })).unwrap();
    assert!(checked(past, 10).is_err());
    let auto_end: Change = serde_json::from_value(json!({ "mode": "auto", "until": 50 })).unwrap();
    assert!(checked(auto_end, 10).is_err());
    let idle: Change = serde_json::from_value(json!({ "idleMinutes": 0 })).unwrap();
    assert!(checked(idle, 10).is_err());
    let ok: Change = serde_json::from_value(json!({ "mode": "desk", "until": 50 })).unwrap();
    assert!(checked(ok, 10).is_ok());
}

#[test]
fn the_desk_never_gets_the_screen_from_settings() {
    let c: Change = serde_json::from_value(json!({
        "desk": { "screen": true, "holdBanners": false, "welcomeBack": true, "runQueue": true }
    }))
    .unwrap();
    let s = applied(Saved::default(), &c);
    assert!(!s.desk.screen);
    // The rest of the block is taken as asked.
    let c: Change = serde_json::from_value(json!({
        "desk": { "screen": false, "holdBanners": true, "welcomeBack": false, "runQueue": true }
    }))
    .unwrap();
    let s = applied(Saved::default(), &c);
    assert!(s.desk.hold_banners && !s.desk.welcome_back);
}

#[test]
fn an_old_rules_block_reads_with_welcome_back_and_the_queue_on() {
    let r: Rules = serde_json::from_value(json!({ "screen": true, "holdBanners": true })).unwrap();
    assert!(r.welcome_back && r.run_queue && r.keep_batch);
}

#[test]
fn a_new_pick_clears_an_old_end_unless_it_brings_its_own() {
    let s = Saved {
        mode: Mode::Away,
        until: Some(99),
        ..Saved::default()
    };
    let c: Change = serde_json::from_value(json!({ "mode": "desk" })).unwrap();
    assert_eq!(applied(s.clone(), &c).until, None);
    let c: Change = serde_json::from_value(json!({ "mode": "desk", "until": 500 })).unwrap();
    assert_eq!(applied(s, &c).until, Some(500));
}

#[test]
fn an_agent_asks_before_any_change_that_brings_away_sooner() {
    let desk = Saved {
        mode: Mode::Desk,
        ..Saved::default()
    };
    let auto = Saved::default();
    // Away, Auto over a desk pick, an end on a desk pick, a shorter idle wait.
    assert!(could_bring_away(&auto, &json!({ "mode": "away" }), 0));
    assert!(could_bring_away(&desk, &json!({ "mode": "auto" }), 0));
    assert!(could_bring_away(
        &desk,
        &json!({ "mode": "desk", "for_minutes": 5 }),
        0
    ));
    assert!(could_bring_away(&auto, &json!({ "idle_minutes": 1 }), 0));
    // What only keeps the user at the desk longer goes through.
    assert!(!could_bring_away(&auto, &json!({ "mode": "desk" }), 0));
    assert!(!could_bring_away(&desk, &json!({ "mode": "desk" }), 0));
    assert!(!could_bring_away(&auto, &json!({ "mode": "auto" }), 0));
    assert!(!could_bring_away(&auto, &json!({ "idle_minutes": 30 }), 0));
    let away = Saved {
        mode: Mode::Away,
        ..Saved::default()
    };
    assert!(!could_bring_away(&away, &json!({ "mode": "auto" }), 0));
}

/// The tool's handler asks on the wider rule, not only for "away".
#[test]
fn the_tool_asks_on_any_change_that_brings_away_sooner() {
    let src = include_str!("mcp.rs");
    let arm = &src[src.find("super::presence::TOOL => {").expect("the arm")..];
    let arm = &arm[..arm
        .find("super::away_queue::TOOL =>")
        .expect("the next arm")];
    assert!(arm.contains("super::presence::could_bring_away("));
    assert!(arm.contains("!runner::users_own_ask(&caller.id)"));
    assert!(!arm.contains("== Some(\"away\")"));
}

#[test]
fn an_end_alone_never_slips_past_the_card() {
    let desk = Saved {
        mode: Mode::Desk,
        ..Saved::default()
    };
    // Refused outright, so it can't end the desk pick without asking.
    assert!(wanted(&json!({ "idle_minutes": 240, "for_minutes": 1 }), 0).is_err());
    assert!(!could_bring_away(
        &desk,
        &json!({ "idle_minutes": 240, "for_minutes": 1 }),
        0
    ));
}

//! Speaking up (child of speak_up.rs): which open jobs are blocked, by
//! what, what they'd need, and once a day. Fictional team.

use super::*;
use chrono::Utc;

const MIN: i64 = 60_000;
const HOUR: i64 = 60 * MIN;

fn now() -> i64 {
    Utc.with_ymd_and_hms(2026, 12, 9, 12, 0, 0)
        .unwrap()
        .timestamp_millis()
}

fn seat(id: &str, out: Option<Option<i64>>) -> Seat {
    Seat {
        id: id.into(),
        name: id.into(),
        signed_in: Some(true),
        out,
        windows: Vec::new(),
    }
}

fn job(owner: &str, engine: Engine, wake_at: i64) -> OpenJob {
    OpenJob {
        owner: owner.into(),
        engine,
        pinned: None,
        ask: "Close the November books and send the summary".into(),
        wake_at,
    }
}

fn engines(claude: Vec<Seat>, codex: Vec<Seat>) -> Vec<EngineSeats> {
    vec![
        EngineSeats {
            engine: Engine::Claude,
            seats: claude,
            paces: Vec::new(),
        },
        EngineSeats {
            engine: Engine::Codex,
            seats: codex,
            paces: Vec::new(),
        },
    ]
}

fn world(jobs: Vec<OpenJob>, engines: Vec<EngineSeats>) -> World {
    World {
        jobs,
        engines,
        free_disk: Some(40 * GB),
    }
}

#[test]
fn every_account_out_past_the_next_run_is_said_with_what_it_needs() {
    let n = now();
    let w = world(
        vec![job("Finance", Engine::Claude, n + 2 * HOUR)],
        engines(
            vec![
                seat("a", Some(Some(n + 5 * HOUR))),
                seat("b", Some(Some(n + 6 * HOUR))),
            ],
            vec![seat("c", None)],
        ),
    );
    let said = lines(&w, &Utc, n);
    assert_eq!(said.len(), 1);
    assert_eq!(said[0].key, "usage:Claude Code");
    assert!(!said[0].estimate);
    assert_eq!(
        said[0].text,
        "Blocked by usage: Finance's “Close the November books and send the summary” (next run 14:00). Every Claude Code account it can use is out of usage until 17:00, as reported. It would need another Claude Code account, or switch Finance to Codex."
    );
    // No other engine with room: only the account.
    let w = world(
        w.jobs.clone(),
        engines(
            vec![seat("a", Some(Some(n + 5 * HOUR)))],
            vec![seat("c", Some(None))],
        ),
    );
    assert!(lines(&w, &Utc, n)[0]
        .text
        .ends_with("It would need another Claude Code account."));
}

#[test]
fn room_at_the_next_run_says_nothing() {
    let n = now();
    let wake = n + 2 * HOUR;
    // One account has room.
    let w = world(
        vec![job("Finance", Engine::Claude, wake)],
        engines(
            vec![seat("a", Some(Some(n + 5 * HOUR))), seat("b", None)],
            vec![],
        ),
    );
    assert!(lines(&w, &Utc, n).is_empty());
    // Out now, but refilled before it runs.
    let w = world(
        vec![job("Finance", Engine::Claude, wake)],
        engines(vec![seat("a", Some(Some(n + HOUR)))], vec![]),
    );
    assert!(lines(&w, &Utc, n).is_empty());
    // No jobs, nothing said, whatever the accounts.
    let w = world(vec![], engines(vec![seat("a", Some(None))], vec![]));
    assert!(lines(&w, &Utc, n).is_empty());
}

#[test]
fn a_pinned_account_out_is_blocked_even_with_another_free() {
    let n = now();
    let mut j = job("Mail", Engine::Claude, n);
    j.pinned = Some("a".into());
    let w = world(
        vec![j],
        engines(
            vec![seat("a", Some(Some(n + 3 * HOUR))), seat("b", None)],
            vec![],
        ),
    );
    let said = lines(&w, &Utc, n);
    assert_eq!(said.len(), 1);
    assert!(said[0].text.contains("until 15:00, as reported"));
}

#[test]
fn a_pace_that_runs_out_first_is_said_as_an_estimate() {
    let n = now();
    let mut e = engines(vec![seat("a", None)], vec![]);
    e[0].paces.push((
        "a".into(),
        Pace {
            estimate: true,
            kind: "five_hour".into(),
            resets_at: n + 4 * HOUR,
            reaches_at: n + HOUR,
            readings: 5,
            span_minutes: 90,
        },
    ));
    let w = world(
        vec![job("Finance", Engine::Claude, n + 2 * HOUR)],
        e.clone(),
    );
    let said = lines(&w, &Utc, n);
    assert_eq!(said.len(), 1);
    assert!(said[0].estimate);
    assert!(said[0]
        .text
        .starts_with("Likely blocked by usage, an estimate from recent use: Finance's"));
    assert!(said[0]
        .text
        .contains("runs out around 13:00, and the refill is 16:00"));
    // It runs before the pace runs out: nothing.
    let w = world(vec![job("Finance", Engine::Claude, n + 30 * MIN)], e);
    assert!(lines(&w, &Utc, n).is_empty());
}

#[test]
fn no_signed_in_account_names_the_engine_and_the_switch() {
    let n = now();
    let mut signed_out = seat("c", None);
    signed_out.signed_in = Some(false);
    let w = world(
        vec![job("Research", Engine::Codex, n)],
        engines(vec![seat("a", None)], vec![signed_out]),
    );
    let said = lines(&w, &Utc, n);
    assert_eq!(said.len(), 1);
    assert_eq!(said[0].key, "account:Codex");
    assert_eq!(
        said[0].text,
        "Blocked: Research's “Close the November books and send the summary”. It runs on Codex, and no Codex account is signed in. It would need a signed-in Codex account, or switch Research to Claude Code."
    );
}

#[test]
fn disk_under_the_floor_says_how_much_to_free() {
    let n = now();
    let mut w = world(
        vec![job("Finance", Engine::Claude, n)],
        engines(vec![seat("a", None)], vec![]),
    );
    w.free_disk = Some(1_200_000_000);
    let said = lines(&w, &Utc, n);
    assert_eq!(said.len(), 1);
    assert_eq!(said[0].key, "disk");
    assert!(said[0].text.contains("1.2 GB free, under the 5.0 GB floor"));
    // Floor 5 GB + 2 GB margin − 1.2 GB = 5.8, rounded up.
    assert!(said[0].text.ends_with("It would need about 6 GB freed."));
    w.free_disk = Some(super::super::disk::FLOOR_BYTES);
    assert!(lines(&w, &Utc, n).is_empty());
}

#[test]
fn jobs_with_one_cause_share_a_line_and_long_asks_are_cut() {
    let n = now();
    let mut long = job("Ops", Engine::Claude, n);
    long.ask =
        "Rebuild the whole staging environment from scratch and then rerun every eval suite twice"
            .into();
    let w = world(
        vec![
            job("Finance", Engine::Claude, n),
            long,
            job("Mail", Engine::Claude, n),
        ],
        engines(vec![seat("a", Some(None))], vec![]),
    );
    let said = lines(&w, &Utc, n);
    assert_eq!(said.len(), 1);
    assert!(said[0].text.contains("with no refill time reported"));
    assert!(said[0]
        .text
        .contains("Ops's “Rebuild the whole staging environment from scratch and then…”"));
    assert!(said[0].text.contains("Mail's"));
}

#[test]
fn each_cause_is_said_once_a_day() {
    let n = now();
    let mut said = BTreeMap::new();
    assert!(due(&said, "disk", n));
    said.insert("disk".to_string(), n);
    assert!(!due(&said, "disk", n + 23 * HOUR));
    assert!(due(&said, "usage:Claude Code", n + HOUR));
    assert!(due(&said, "disk", n + DAY_MS));
}

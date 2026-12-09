use super::*;

fn job() -> Job {
    Job::new(
        "owner",
        "t1",
        "work on the motion",
        "A clip of the new motion on his link, or why not and when.",
        BarSource::Written,
        1_000,
    )
}

fn res(reply: &str) -> OwnerResult {
    OwnerResult {
        steps: String::new(),
        reply: reply.into(),
    }
}

fn ret(m: &str) -> Outcome {
    Outcome::Return { missing: m.into() }
}

fn spend(wall: u64, cost: Option<f64>) -> Spend {
    Spend {
        wall_ms: wall,
        cost_usd: cost,
        ..Default::default()
    }
}

/* ------------------------------------------------------------ states */

#[test]
fn a_send_closes_it_verified() {
    let mut j = job();
    j.claim(res("clip: https://x.test/c.mp4"), 2_000).unwrap();
    assert_eq!(j.status, Status::Checking);
    assert_eq!(j.apply(Outcome::Send, None, 3_000), Next::Send);
    assert_eq!(j.status, Status::Verified);
    assert_eq!(j.closed_at, Some(3_000));
}

#[test]
fn a_return_gives_one_more_go_with_whats_missing() {
    let mut j = job();
    j.claim(res("working on it"), 2_000).unwrap();
    let next = j.apply(ret("no clip, only progress"), None, 3_000);
    let Next::OneMoreGo { note } = next else {
        panic!("{next:?}")
    };
    assert!(note.contains("no clip, only progress"), "{note}");
    assert_eq!(j.status, Status::Returned);
    assert_eq!(j.closed_at, None);
    j.claim(res("clip: https://x.test/c.mp4"), 4_000).unwrap();
    assert_eq!(j.apply(Outcome::Send, None, 5_000), Next::Send);
    assert_eq!(j.status, Status::Verified);
    assert_eq!(j.goes(), 2);
}

#[test]
fn returned_on_the_last_go_is_claimed() {
    let mut j = job();
    j.claim(res("a"), 2_000).unwrap();
    j.apply(ret("no clip"), None, 3_000);
    j.claim(res("b"), 4_000).unwrap();
    let next = j.apply(ret("still no clip"), None, 5_000);
    assert_eq!(
        next,
        Next::Claimed {
            why: "Returned twice; still missing: still no clip".into()
        }
    );
    assert_eq!(j.status, Status::Claimed);
    assert_eq!(j.goes(), MAX_GOES);
}

#[test]
fn a_check_that_couldnt_run_is_never_verified() {
    let mut j = job();
    j.claim(res("a"), 2_000).unwrap();
    let next = j.apply(
        Outcome::Failed {
            why: "timed out".into(),
        },
        None,
        3_000,
    );
    assert!(matches!(next, Next::Claimed { .. }), "{next:?}");
    assert_eq!(j.status, Status::Claimed);
}

#[test]
fn a_closed_job_takes_no_more_dones() {
    let mut j = job();
    j.claim(res("a"), 2_000).unwrap();
    j.apply(Outcome::Send, None, 3_000);
    assert!(j.claim(res("again"), 4_000).is_err());
    assert_eq!(j.goes(), 1);
}

#[test]
fn one_check_at_a_time_until_it_goes_stale() {
    let mut j = job();
    j.claim(res("a"), 2_000).unwrap();
    assert!(j.claim(res("b"), 2_000 + STALE_CHECK_MS - 1).is_err());
    assert_eq!(j.goes(), 1);
    // The check never came back: the new done replaces that go.
    j.claim(res("c"), 2_000 + STALE_CHECK_MS).unwrap();
    assert_eq!(j.goes(), 1);
    assert_eq!(j.attempts[0].result.reply, "c");
}

#[test]
fn the_ask_is_kept_word_for_word() {
    let ask = "have we pushed maverick updates??  (he set Fri)";
    let j = Job::new("o", "t", ask, "bar", BarSource::Given, 0);
    assert_eq!(j.ask, ask);
    let long = "y".repeat(checker::MAX_ASK + 10);
    assert_eq!(
        Job::new("o", "t", &long, "bar", BarSource::Given, 0)
            .ask
            .chars()
            .count(),
        checker::MAX_ASK
    );
}

#[test]
fn words_for_the_user() {
    assert_eq!(Status::Verified.word(), "Verified");
    assert_eq!(Status::Claimed.word(), "Claimed");
    assert!(Status::Claimed.is_closed() && Status::Verified.is_closed());
    assert!(!Status::Returned.is_closed());
}

/* ------------------------------------------------------------ record */

#[test]
fn a_record_survives_a_round_trip() {
    let dir = tempfile::tempdir().unwrap();
    let p = dir.path().join("jobs.json");
    let mut j = job();
    j.claim(res("a"), 2_000).unwrap();
    j.apply(ret("no clip"), Some(spend(4_000, Some(0.01))), 3_000);
    edit_at(&p, |jobs| put(jobs, j.clone())).unwrap();
    assert_eq!(read_from(&p), vec![j.clone()]);
    // Put replaces the job on the same line.
    let mut k = j.clone();
    k.claim(res("b"), 5_000).unwrap();
    edit_at(&p, |jobs| put(jobs, k.clone())).unwrap();
    assert_eq!(read_from(&p), vec![k]);
}

#[test]
fn closed_jobs_are_capped_open_ones_kept() {
    let mut jobs = Vec::new();
    for i in 0..(KEEP_CLOSED + 5) {
        let mut j = Job::new("o", &format!("c{i}"), "a", "b", BarSource::Given, i as i64);
        j.claim(res("r"), i as i64).unwrap();
        j.apply(Outcome::Send, None, i as i64);
        jobs.push(j);
    }
    jobs.push(Job::new("o", "open", "a", "b", BarSource::Given, 0));
    prune(&mut jobs);
    assert_eq!(jobs.len(), KEEP_CLOSED + 1);
    assert!(jobs.iter().any(|j| j.task_id == "open"));
    assert!(
        !jobs.iter().any(|j| j.task_id == "c0"),
        "the oldest closed go"
    );
}

/* ------------------------------------------------------------ numbers */

#[test]
fn the_numbers_come_from_the_record() {
    let mut a = job();
    a.bar_spend = vec![spend(3_000, Some(0.002))];
    a.claim(res("x"), 1).unwrap();
    a.apply(Outcome::Send, Some(spend(4_000, Some(0.01))), 2);
    let mut b = Job::new("o", "t2", "a", "b", BarSource::Given, 0);
    b.claim(res("x"), 1).unwrap();
    b.apply(ret("m"), Some(spend(6_000, Some(0.02))), 2);
    b.claim(res("y"), 3).unwrap();
    b.apply(ret("m"), Some(spend(8_000, Some(0.03))), 4);
    let s = spend_summary(&[a, b]);
    assert_eq!((s.jobs, s.checks, s.bar_calls), (2, 3, 1));
    assert_eq!((s.verified, s.claimed, s.returns), (1, 1, 2));
    assert_eq!(s.checks_per_job, 1.5);
    assert_eq!(s.check_p50_ms, 6_000);
    assert_eq!(s.check_p95_ms, 8_000);
    assert!((s.cost_usd - 0.062).abs() < 1e-9);
    assert!((s.cost_per_job_usd.unwrap() - 0.031).abs() < 1e-9);
}

#[test]
fn no_cost_per_job_unless_every_call_reported() {
    let mut a = job();
    a.claim(res("x"), 1).unwrap();
    a.apply(Outcome::Send, Some(spend(4_000, None)), 2);
    let s = spend_summary(&[a]);
    assert_eq!(s.cost_per_job_usd, None);
    assert_eq!(s.calls_with_cost, 0);
    assert_eq!(s.check_p50_ms, 4_000);
}

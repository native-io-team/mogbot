//! `agent_waits`: a wait between agents goes to the Chief once.

use super::*;

const H: i64 = 3_600_000;

fn team() -> Vec<Mate> {
    [
        "seo:SEO",
        "access:Access",
        "builder:Mogbot Builder",
        "chief:Chief of Staff",
    ]
    .iter()
    .map(|s| {
        let (id, name) = s.split_once(':').unwrap();
        Mate {
            id: id.into(),
            name: name.into(),
        }
    })
    .collect()
}

fn waiting(title: &str, on: &str, since: i64) -> Task {
    let mut t = tasks::new_task_for_tests(title, State::Waiting);
    t.waiting_on = Some(on.into());
    t.updated_at = since;
    t
}

#[test]
fn a_wait_between_agents_is_told_to_the_chief_once() {
    let me = &team()[0];
    let open = vec![waiting(
        "Publish the AEO page",
        "Access to finish the Search Console login",
        0,
    )];

    // Not yet: under 4 hours.
    assert!(due(me, &open, &team(), &BTreeSet::new(), 3 * H).is_empty());

    let first = due(me, &open, &team(), &BTreeSet::new(), 5 * H);
    assert_eq!(first.len(), 1);
    assert_eq!(
        first[0].1,
        "SEO has been waiting 5h on Access for \"Publish the AEO page\". Worth a nudge to Access, or a word with SEO."
    );

    // Told once: the next tick, and days later, say nothing.
    let told: BTreeSet<String> = first.iter().map(|(k, _)| k.clone()).collect();
    assert!(due(me, &open, &team(), &told, 6 * H).is_empty());
    assert!(due(me, &open, &team(), &told, 72 * H).is_empty());

    // Set to Waiting again later: a new wait, told once more.
    let again = vec![waiting(
        "Publish the AEO page",
        "Access to finish the Search Console login",
        80 * H,
    )];
    assert_eq!(due(me, &again, &team(), &told, 85 * H).len(), 1);
}

#[test]
fn only_waits_on_a_teammate_count() {
    let me = &team()[0];
    let t = |on: &str| waiting("x", on, 0);
    // The user's waits are the user's re-raise, not the Chief's.
    assert!(waits_on_teammate(&t("the user's OK on the card"), &me.id, &team()).is_none());
    assert!(waits_on_teammate(&t("your OK, then Access"), &me.id, &team()).is_none());
    // A name as written: "access to Stripe" isn't the Access agent.
    assert!(waits_on_teammate(&t("access to Stripe"), &me.id, &team()).is_none());
    // Not its own name, and longer names whole.
    assert!(waits_on_teammate(&t("SEO data"), &me.id, &team()).is_none());
    assert_eq!(
        waits_on_teammate(&t("Mogbot Builder's review"), &me.id, &team()).map(|m| m.id.as_str()),
        Some("builder")
    );
    // A line that isn't waiting isn't a wait.
    let mut next = t("Access");
    next.state = State::Next;
    assert!(waits_on_teammate(&next, &me.id, &team()).is_none());
}

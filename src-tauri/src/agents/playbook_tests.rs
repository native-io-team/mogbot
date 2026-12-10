//! `playbook`: sorting, the budget, never dropping a line, and the shown split.

use super::*;
use crate::agents::memory;

const FIXTURE: &str = "# Builder\n\n## Instructions\n\nDo the work, then show it.\n\n## Memory\n\nThings worth remembering between conversations. Keep this short and current.\n- Never push to main without Julian's yes; always ask on a card.\n- Builds: use CARGO_INCREMENTAL=0 and the shared target dir.\n- The releases repo lives at ~/Desktop/Projects/mogbot-releases.\n- In progress: community push frame, branch cb-push, tip 3cbf31166 waiting on the proof run.\n- Draft-mac tip 154634d85 then a5ed09ec6 merged into trial-113h.\n- Shipped the onboarding fix on 2 Dec.\n- Lesson (28 Nov): never trust a stale build log; check the binary's mtime.\n- Maya reviews release notes.\n";

fn texts<'a>(it: impl Iterator<Item = &'a Placed>) -> Vec<String> {
    it.map(|p| p.entry.text.clone()).collect()
}

#[test]
fn standing_rules_and_places_stay_in_the_playbook() {
    assert_eq!(
        classify("Never push to main without Julian's yes; always ask on a card."),
        (Place::Playbook, Why::StandingRule)
    );
    assert_eq!(
        classify("Lesson (28 Nov): never trust a stale build log; check the binary's mtime."),
        (Place::Playbook, Why::StandingRule),
        "a dated line that is a rule stays"
    );
    assert_eq!(
        classify("The releases repo lives at ~/Desktop/Projects/mogbot-releases."),
        (Place::Playbook, Why::WhereSomethingIs)
    );
    assert_eq!(
        classify("Maya reviews release notes."),
        (Place::Playbook, Why::NoDateOrStatus)
    );
}

#[test]
fn status_and_dated_lines_go_to_the_archive() {
    assert_eq!(
        classify("In progress: community push frame, branch cb-push, tip 3cbf31166 waiting on the proof run."),
        (Place::Archive, Why::StatusOfWork)
    );
    assert_eq!(
        classify("Draft-mac tip 154634d85 then a5ed09ec6 merged into trial-113h."),
        (Place::Archive, Why::StatusOfWork)
    );
    assert_eq!(
        classify("Shipped the onboarding fix on 2 Dec."),
        (Place::Archive, Why::DatedEvent)
    );
    assert_eq!(
        classify("Release 1.1.3 went out 2026-12-02."),
        (Place::Archive, Why::DatedEvent)
    );
}

#[test]
fn the_split_places_every_line_once_in_memory_order() {
    let split = plan(FIXTURE);
    let all: Vec<String> = memory::entries(FIXTURE)
        .into_iter()
        .map(|e| e.text)
        .collect();
    assert_eq!(all.len(), 8);
    assert_eq!(texts(split.lines.iter()), all, "every entry, in order");
    assert_eq!(
        texts(split.archive()),
        vec![
            "In progress: community push frame, branch cb-push, tip 3cbf31166 waiting on the proof run.",
            "Draft-mac tip 154634d85 then a5ed09ec6 merged into trial-113h.",
            "Shipped the onboarding fix on 2 Dec.",
        ]
    );
    assert_eq!(
        split.playbook().count() + split.archive().count(),
        all.len()
    );
}

#[test]
fn the_playbook_fits_the_budget() {
    // Small budget: the lines that read least like rules move first.
    let split = plan_with_budget(FIXTURE, 40);
    assert!(split.playbook_tokens <= 40, "{}", split.playbook_tokens);
    let kept = texts(split.playbook());
    assert!(
        kept.contains(
            &"Never push to main without Julian's yes; always ask on a card.".to_string()
        ),
        "the strongest rule stays: {kept:?}"
    );
    assert!(split.archive().any(|p| p.why == Why::OverBudget));
    assert_eq!(
        split.lines.len(),
        8,
        "the budget moves lines, never drops them"
    );

    // A memory far over 2k tokens of rules is held to the real budget.
    let mut big = String::from("## Memory\n\n");
    for i in 0..400 {
        big.push_str(&format!(
            "- Rule {i}: never run two cargo builds on the shared target at once.\n"
        ));
    }
    let split = plan(&big);
    assert!(
        split.playbook_tokens <= BUDGET_TOKENS,
        "{}",
        split.playbook_tokens
    );
    assert!(split.playbook().count() > 50, "it keeps as much as fits");
    assert_eq!(split.lines.len(), 400);
}

#[test]
fn the_preview_shows_both_sides_and_adds_up() {
    let shown = render(&plan(FIXTURE));
    assert!(
        shown.contains("Playbook, in every turn: 5 lines"),
        "{shown}"
    );
    assert!(
        shown.contains("Archive, found with recall: 3 lines."),
        "{shown}"
    );
    assert!(
        shown.contains("- Shipped the onboarding fix on 2 Dec.  (a dated event)"),
        "{shown}"
    );
    assert!(
        shown.contains("Nothing is dropped: 5 + 3 = 8 lines."),
        "{shown}"
    );
}

fn home_with(raw: &str) -> tempfile::TempDir {
    let dir = tempfile::tempdir().unwrap();
    std::fs::write(dir.path().join("CLAUDE.md"), raw).unwrap();
    dir
}

#[test]
fn apply_moves_lines_without_dropping_any() {
    let home = home_with(FIXTURE);
    let split = plan(FIXTURE);
    let done = apply_in(home.path(), &split.fingerprint, "2026-12-08").unwrap();
    assert_eq!((done.kept, done.archived), (5, 3));

    let after = std::fs::read_to_string(home.path().join("CLAUDE.md")).unwrap();
    let stays: Vec<String> = memory::entries(&after)
        .into_iter()
        .map(|e| e.text)
        .collect();
    assert_eq!(stays, texts(split.playbook()));
    let filed = read_archive(home.path());
    assert_eq!(
        filed.iter().map(|a| a.text.clone()).collect::<Vec<_>>(),
        texts(split.archive())
    );
    assert!(filed
        .iter()
        .all(|a| a.filed == "2026-12-08" && !a.why.is_empty()));

    // Everything outside the memory's archived lines is byte for byte as it was.
    assert!(after
        .starts_with("# Builder\n\n## Instructions\n\nDo the work, then show it.\n\n## Memory\n"));
    assert!(after.contains("- Maya reviews release notes.\n"));

    // Every original line is in exactly one place.
    let mut union: Vec<String> = stays.clone();
    union.extend(filed.iter().map(|a| a.text.clone()));
    union.sort();
    let mut original: Vec<String> = memory::entries(FIXTURE)
        .into_iter()
        .map(|e| e.text)
        .collect();
    original.sort();
    assert_eq!(union, original);

    // Running it again moves nothing and duplicates nothing.
    let again = apply_in(home.path(), &plan(&after).fingerprint, "2026-12-09").unwrap();
    assert_eq!(again.archived, 0);
    assert_eq!(read_archive(home.path()).len(), 3);
}

#[test]
fn a_changed_memory_is_refused() {
    let home = home_with(FIXTURE);
    let shown = plan(FIXTURE);
    let edited = format!("{FIXTURE}- A line the agent added after the preview.\n");
    std::fs::write(home.path().join("CLAUDE.md"), &edited).unwrap();

    let err = apply_in(home.path(), &shown.fingerprint, "2026-12-08").unwrap_err();
    assert!(
        err.to_string()
            .contains("changed since the split was shown"),
        "{err}"
    );
    assert_eq!(
        std::fs::read_to_string(home.path().join("CLAUDE.md")).unwrap(),
        edited
    );
    assert!(!archive_path(home.path()).exists(), "nothing filed");
}

#[test]
fn the_playbook_text_points_at_the_archive_and_holds_the_budget() {
    let after_split = "## Memory\n\n- Never push to main.\n- Maya reviews release notes.\n";
    let text = text_from(after_split, 3);
    assert_eq!(
        text,
        "- Never push to main.\n- Maya reviews release notes.\n(Your archive holds 3 older lines; recall(\"a few words\") finds them.)\n"
    );
    assert_eq!(
        text_from(after_split, 0),
        "- Never push to main.\n- Maya reviews release notes.\n"
    );

    let mut big = String::from("## Memory\n\n");
    for i in 0..400 {
        big.push_str(&format!(
            "- Rule {i}: never run two cargo builds on the shared target at once.\n"
        ));
    }
    let text = text_from(&big, 0);
    assert!(
        estimate_tokens(&text) <= BUDGET_TOKENS + 40,
        "{}",
        estimate_tokens(&text)
    );
    assert!(
        text.contains("more memory lines didn't fit here; recall"),
        "{text}"
    );
    assert!(text.starts_with("- Rule 0:"), "memory order is kept");
}

#[test]
fn an_unreadable_archive_line_is_skipped_not_fatal() {
    let home = tempfile::tempdir().unwrap();
    std::fs::write(
        archive_path(home.path()),
        "{\"text\":\"kept\",\"filed\":\"2026-12-08\",\"why\":\"a dated event\"}\nnot json\n\n",
    )
    .unwrap();
    let all = read_archive(home.path());
    assert_eq!(all.len(), 1);
    assert_eq!(all[0].text, "kept");
}

//! `recall`: ranking, citations, caps, and finding what the split filed.

use super::*;
use crate::agents::playbook;
use serde_json::json;

fn doc(source: Source, number: usize, text: &str) -> Doc {
    Doc {
        source,
        number,
        text: text.to_string(),
        filed: (source == Source::Archive).then(|| "2026-12-08".to_string()),
    }
}

fn corpus() -> Vec<Doc> {
    vec![
        doc(
            Source::Memory,
            1,
            "Never push to main without Julian's yes.",
        ),
        doc(
            Source::Memory,
            2,
            "Cargo: one build at a time on the shared target.",
        ),
        doc(
            Source::Archive,
            1,
            "Waited on the cargo slot behind Access on 2 Dec; Builder freed it at 07:00.",
        ),
        doc(
            Source::Archive,
            2,
            "Draft-mac tip 154634d85 merged into trial-113h.",
        ),
        doc(
            Source::Archive,
            3,
            "Maya reviews release notes before they go out.",
        ),
    ]
}

#[test]
fn the_best_match_comes_first() {
    let hits = search(&corpus(), "cargo slot");
    assert_eq!(
        hits[0].doc.text,
        corpus()[2].text,
        "both words beat one: {hits:?}"
    );
    assert_eq!(hits.len(), 2, "only lines with a query word");
    assert!(hits[0].score > hits[1].score);

    let hits = search(&corpus(), "who reviews release notes");
    assert_eq!(hits[0].doc.text, corpus()[4].text);
}

#[test]
fn a_word_finds_its_longer_forms() {
    let docs = vec![doc(Source::Memory, 1, "Builds run on the shared target.")];
    assert_eq!(search(&docs, "build").len(), 1);
    // Short words match only whole.
    let docs = vec![doc(Source::Memory, 1, "The domain moved.")];
    assert!(search(&docs, "do main").is_empty());
}

#[test]
fn hits_are_cited_by_where_they_live() {
    let out = render("cargo slot", &search(&corpus(), "cargo slot"), MAX_HITS);
    assert!(
        out.starts_with("2 of 2 matches for \"cargo slot\":\n"),
        "{out}"
    );
    assert!(
        out.contains("- [archive 1, filed 2026-12-08] Waited on the cargo slot"),
        "{out}"
    );
    assert!(
        out.contains("- [memory 2] Cargo: one build at a time"),
        "{out}"
    );
}

#[test]
fn the_answer_is_capped() {
    let long = "the cargo slot rule ".repeat(40);
    let docs: Vec<Doc> = (1..=50).map(|i| doc(Source::Archive, i, &long)).collect();
    let hits = search(&docs, "cargo slot");
    assert_eq!(hits.len(), 50);
    let out = render("cargo slot", &hits, 50);
    assert!(out.chars().count() <= MAX_CHARS, "{}", out.chars().count());
    let shown = out.lines().filter(|l| l.starts_with("- [")).count();
    assert!(shown <= MAX_HITS && shown >= 1, "{shown}");
    assert!(out
        .lines()
        .filter(|l| l.starts_with("- ["))
        .all(|l| l.chars().count() <= MAX_HIT_CHARS + 40));
    assert!(out.contains("more not shown"), "{out}");
}

#[test]
fn no_words_or_no_match_say_so() {
    let home = tempfile::tempdir().unwrap();
    assert!(answer_in(home.path(), &json!({ "query": "  the of " }))
        .starts_with("Say what to look for"));
    assert_eq!(
        render("zebra", &[], MAX_HITS),
        "Nothing in your memory or archive matches \"zebra\". Try other words, or it was never noted."
    );
}

#[test]
fn recall_finds_what_the_split_filed_and_what_memory_still_holds() {
    let home = tempfile::tempdir().unwrap();
    let raw = "## Memory\n\n- Never push to main without a yes.\n- In progress: community push frame, branch cb-push, tip 3cbf31166 waiting on the proof run.\n";
    std::fs::write(home.path().join("CLAUDE.md"), raw).unwrap();
    let split = playbook::plan(raw);
    playbook::apply_in(home.path(), &split.fingerprint, "2026-12-08").unwrap();

    let out = answer_in(home.path(), &json!({ "query": "community push" }));
    assert!(
        out.contains("[archive 1, filed 2026-12-08] In progress: community push frame"),
        "{out}"
    );
    let out = answer_in(home.path(), &json!({ "query": "push main" }));
    assert!(out.contains("[memory 1] Never push to main"), "{out}");
}

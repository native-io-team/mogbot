use super::*;

/// The agent's own words win, flattened to one line.
#[test]
fn an_agents_own_summary_is_used_over_the_text() {
    let s = of(
        Some("Drafted 10 intros,\n 2 skipped"),
        "Here is a long report. It goes on.",
    );
    assert_eq!(s.as_deref(), Some("Drafted 10 intros, 2 skipped"));
}

/// With none given, the first sentence is the summary.
#[test]
fn without_one_the_first_sentence_is_the_summary() {
    let s = of(
        None,
        "Drafted 10 intros, 2 skipped. The two had no email on file.",
    );
    assert_eq!(s.as_deref(), Some("Drafted 10 intros, 2 skipped"));
    let s = of(None, "**Done!** Sent the deck.");
    assert_eq!(s.as_deref(), Some("Done"));
}

/// A long first sentence is cut at a word to about 40 characters, with "…".
#[test]
fn a_long_sentence_is_trimmed_at_a_word_to_about_forty_characters() {
    let s = of(None, "I went through every single open pull request on the repository and found nothing blocking.")
        .unwrap();
    assert!(s.chars().count() <= LIMIT, "{s}");
    assert!(s.ends_with('…'), "{s}");
    assert_eq!(s, "I went through every single open pull…");
}

/// A version number's dot is not the end of the sentence; blank text says nothing.
#[test]
fn dots_inside_words_do_not_end_it_and_blank_text_has_none() {
    assert_eq!(
        of(None, "Shipped v1.1.3 to the beta. Done.").as_deref(),
        Some("Shipped v1.1.3 to the beta")
    );
    assert_eq!(of(None, "  \n "), None);
    assert_eq!(of(Some("   "), "Ok. Fine."), Some("Ok".into()));
}

fn from_agent(text: &str) -> crate::agents::store::AgentMessage {
    crate::agents::runner::new_message("chief", crate::agents::store::MessageKind::FromAgent, text)
}

/// A line the app writes without a summary gets one; one that has it keeps it;
/// only an agent's line gets one at all.
#[test]
fn a_line_without_a_summary_gets_the_first_sentence_and_one_with_keeps_its_own() {
    let mut line = from_agent("Drafted 10 intros, 2 skipped. Two had no email.");
    fill(&mut line);
    assert_eq!(
        line.summary.as_deref(),
        Some("Drafted 10 intros, 2 skipped")
    );
    let mut own = from_agent("A long report. More.");
    own.summary = Some("Fixed the build".into());
    fill(&mut own);
    assert_eq!(own.summary.as_deref(), Some("Fixed the build"));
    let mut user = from_agent("Hello there.");
    user.kind = crate::agents::store::MessageKind::User;
    fill(&mut user);
    assert_eq!(user.summary, None);
}

/// Every from_agent line the app records goes through `fill`, and
/// `message_agent` takes the agent's own summary.
#[test]
fn recording_fills_it_and_message_agent_takes_the_agents_own() {
    let record = include_str!("runner/record.rs");
    assert!(record.contains("report_summary::fill(&mut message)"));
    let mcp = include_str!("mcp.rs");
    assert!(mcp.contains(r#"report_summary::of(arg(args, "summary"), body)"#));
    assert!(mcp.contains(r#""summary": { "type": "string""#));
}

/// The summary is stored and read back with the line, and a line from before
/// it reads with none.
#[test]
fn the_summary_survives_the_log() {
    let mut line = from_agent("Done.");
    line.summary = Some("Done".into());
    let back: crate::agents::store::AgentMessage =
        serde_json::from_str(&serde_json::to_string(&line).unwrap()).unwrap();
    assert_eq!(back.summary.as_deref(), Some("Done"));
    let mut v = serde_json::to_value(&line).unwrap();
    v.as_object_mut().unwrap().remove("summary");
    let old: crate::agents::store::AgentMessage = serde_json::from_value(v).unwrap();
    assert_eq!(old.summary, None);
}

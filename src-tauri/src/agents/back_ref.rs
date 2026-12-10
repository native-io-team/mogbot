//! A message that points back at something said before ("the ski barons
//! thing I told you about", "what ever happened to the initiative") gets a
//! hidden note on its turn: find it in every place it could have been said
//! before acting or asking.
//!
//! Why: agents matched such a message to the nearest name in their own
//! chat and acted on the guess, never opening the user's mail or Slack
//! where it was really said; or reported a stalled piece of work with no
//! cause, no date and the user's choices left in prose. The follow-up
//! nudge (`follow_up`) only fires once a reply asks the user, which these
//! turns never did. Words only: the phrase list is the whole test, so a
//! miss costs nothing and a false hit costs one extra search.

/// Lower-case phrases that point back at an earlier conversation.
const PHRASES: [&str; 23] = [
    "i told you",
    "told you about",
    "i mentioned",
    "i asked you",
    "i asked for",
    "like i said",
    "as i said",
    "we talked about",
    "we discussed",
    "remember the",
    "what ever happened",
    "whatever happened",
    "what about the",
    "did you ever",
    "did we ever",
    "where are we on",
    "where did we land",
    "the thing i",
    "that thing",
    "from before",
    "from earlier",
    "last week",
    "the other day",
];

/// Whether the user's own words point back at something said before.
pub fn points_back(text: &str) -> bool {
    let t = text.to_lowercase().replace('\u{2019}', "'");
    PHRASES.iter().any(|p| t.contains(p))
}

/// The hidden note for that turn, ready for the runner's nudge slot.
pub fn note() -> String {
    "[A note from the app, not the user: their message points back at something said before. \
     Before acting or asking, look for it in every place it could have been said, each its own step, \
     even after one finds a match (a chat often holds only part of it): your chat and the team's \
     (search_my_chat, agent: \"team\"), then their mail, Slack and calendar in their own Chrome. \
     Your first sentence answers what they asked, from what you found; then say where you found it. \
     If it is work that stopped, say when and why from what you found, \
     who owns it now and by when, and put every choice still waiting on them in front of them \
     now, together on one card. \
     Don't mention this note.]\n\n"
        .to_string()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_cases_that_went_wrong_point_back() {
        assert!(points_back(
            "Keep working keep pushing nothing live also do the ski barons thing I told you about"
        ));
        assert!(points_back(
            "Ok grind hard on Mogbot what ever happened to the initiative we started for this week???"
        ));
        assert!(points_back(
            "how I asked for that, you know, app, a few days ago"
        ));
        assert!(points_back(
            "What\u{2019}s happening with what we discussed?"
        ));
    }

    #[test]
    fn a_plain_ask_does_not() {
        // About now, not something said before: answer it first.
        assert!(!points_back(
            "what happened to inline images? I cant see them now either"
        ));
        assert!(!points_back("Make the homepage headline shorter"));
        assert!(!points_back("ok thanks"));
        assert!(!points_back("Send me the numbers for today"));
    }

    #[test]
    fn the_note_names_every_place_and_the_card() {
        let n = note();
        for w in [
            "search_my_chat",
            "mail",
            "Slack",
            "calendar",
            "Chrome",
            "one card",
        ] {
            assert!(n.contains(w), "{w}");
        }
        assert!(n.ends_with("]\n\n"));
    }
}

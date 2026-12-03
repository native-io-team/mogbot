//! Welcome back: one line in the Chief's chat when the user returns to the
//! desk (`presence`), composed from the app's records with no model turn, the
//! same way as the morning brief (`brief`): what each agent did while they
//! were away, cards waiting (oldest first), what failed, what the away queue
//! ran, and how many desk notifications were held.
//!
//! Desk banners held while away live here too ([`hold`]): approvals never
//! wait (`notify::post`), phone pushes still go, and the held ones are only
//! counted on the way back, never replayed.
//!
//! At most once per return, and not at all for a short absence with nothing
//! to say ([`SHORT_MS`]).

use std::sync::Mutex;

use super::store::{self, MessageKind};

pub const HEAD: &str = "Welcome back";
/// An absence shorter than this posts only when something waits.
pub const SHORT_MS: i64 = 15 * 60_000;

/// Desk banners held while away, per agent: (agent id, name, how many).
static HELD: Mutex<Vec<(String, String, usize)>> = Mutex::new(Vec::new());

/// A desk banner held while away: who posted it, counted per agent.
pub fn hold(agent_id: &str, agent_name: &str) {
    let mut held = HELD.lock().unwrap_or_else(|e| e.into_inner());
    match held.iter_mut().find(|(id, _, _)| id == agent_id) {
        Some((_, _, n)) => *n += 1,
        None => held.push((agent_id.to_string(), agent_name.to_string(), 1)),
    }
}

/// How many of this agent's messages wait for the welcome back (the Tasks
/// panel's "Held for you" row). Zero once the user is back.
pub fn held_for(agent_id: &str) -> usize {
    HELD.lock()
        .unwrap_or_else(|e| e.into_inner())
        .iter()
        .find(|(id, _, _)| id == agent_id)
        .map_or(0, |(_, _, n)| *n)
}

/// Who posted, once each, in the order first held; the count starts again.
fn take_held() -> Vec<String> {
    std::mem::take(&mut *HELD.lock().unwrap_or_else(|e| e.into_inner()))
        .into_iter()
        .map(|(_, name, _)| name)
        .collect()
}

fn hm(ms: i64) -> String {
    use chrono::TimeZone;
    chrono::Local
        .timestamp_millis_opt(ms)
        .single()
        .map(|t| t.format("%H:%M").to_string())
        .unwrap_or_default()
}

/// The text, from the brief's own lines for the time away. `None` when there
/// is nothing worth a line. Pure apart from the clock's zone.
pub fn compose(
    brief: Option<String>,
    away_since: i64,
    held: &[String],
    ran: &[super::away_queue::Item],
) -> Option<String> {
    let mut extra = Vec::new();
    if !ran.is_empty() {
        extra.push(String::new());
        extra.push("**Ran while you were away**".into());
        for item in ran.iter().take(8) {
            let who = store::get(&item.agent_id)
                .map(|a| a.name)
                .unwrap_or_else(|_| "An agent".into());
            extra.push(format!("- {who}: {}", item.what));
        }
    }
    if !held.is_empty() {
        extra.push(String::new());
        let names = match held {
            [a] => a.clone(),
            [a, b] => format!("{a} and {b}"),
            [a, b, rest @ ..] => format!("{a}, {b} and {} more", rest.len()),
            [] => String::new(),
        };
        extra.push(format!("Notifications held for you: {names}."));
    }
    let body = match brief {
        Some(b) => {
            // The brief's opening line, renamed: "Morning brief, Tuesday 2
            // December: 2 cards wait for you." → "Welcome back (away since
            // 14:02): 2 cards wait for you."
            let mut lines = b.lines();
            let first = lines.next().unwrap_or_default();
            let gist = first.split_once(": ").map(|(_, g)| g).unwrap_or(first);
            let rest: Vec<&str> = lines.collect();
            let mut out = vec![format!("{HEAD} (away since {}): {gist}", hm(away_since))];
            out.extend(rest.iter().map(|l| l.to_string()));
            out
        }
        None if extra.is_empty() => return None,
        None => vec![format!("{HEAD} (away since {}).", hm(away_since))],
    };
    let mut out = body;
    out.extend(extra);
    Some(out.join("\n"))
}

/// "Keep the batch for my return" off: what was held while away comes back
/// as one notification instead of a count in the welcome back.
pub fn release_held(app: &tauri::AppHandle) {
    let held = take_held();
    let Some(body) = held_line(&held) else {
        return;
    };
    let Some(chief) = store::list()
        .ok()
        .and_then(|l| l.into_iter().find(|a| a.is_main))
    else {
        return;
    };
    super::notify::alert_user(app, &chief.id, &body);
}

/// "Held for you: Finance, Inbox and 1 more posted." Pure. Not "while you were
/// away": with Ping me off, banners held at the desk share the list.
pub fn held_line(held: &[String]) -> Option<String> {
    let names = match held {
        [] => return None,
        [a] => a.clone(),
        [a, b] => format!("{a} and {b}"),
        [a, b, rest @ ..] => format!("{a}, {b} and {} more", rest.len()),
    };
    Some(format!("Held for you: {names} posted."))
}

/// The user is back: the held banners leave the count now, as one
/// notification or as the names for the welcome back, so "Held for you" never
/// outlives the absence and no name is dropped: with the welcome back off,
/// nothing would carry the names, so they go out as the one notification too.
pub fn back_at_desk(app: &tauri::AppHandle, saved: &super::presence::Saved) -> Vec<String> {
    match route(saved.away.keep_batch, saved.desk.welcome_back) {
        Back::Notify => {
            release_held(app);
            Vec::new()
        }
        Back::Welcome => take_held(),
    }
}

/// Where the held names go on the way back.
#[derive(Debug, PartialEq, Eq)]
enum Back {
    /// One notification now ([`release_held`]).
    Notify,
    /// The welcome back's "Notifications held for you" line.
    Welcome,
}

/// Pure: the welcome back carries the names only when the batch is kept for
/// the return and a welcome back will be posted; every other case notifies.
fn route(keep_batch: bool, welcome_back: bool) -> Back {
    if keep_batch && welcome_back {
        Back::Welcome
    } else {
        Back::Notify
    }
}

/// The user is back at the desk: post the line in the Chief's chat. `held` is
/// what [`back_at_desk`] took off the count.
pub fn post(app: &tauri::AppHandle, away_since: i64, now: i64, held: Vec<String>) {
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let facts =
            tokio::task::spawn_blocking(move || super::brief::facts_now(None, away_since, now))
                .await;
        let brief = match facts {
            // A short absence speaks only for what waits or failed; the
            // routines planned today aren't news on the way back.
            Ok(Ok(mut f)) => {
                f.today.clear();
                let short = now - away_since < SHORT_MS;
                if short && f.waiting.is_empty() && f.failed.is_empty() {
                    None
                } else {
                    super::brief::compose(&f, false, &chrono::Local, now)
                }
            }
            _ => None,
        };
        let ran = super::away_queue::take_released();
        let Some(text) = compose(brief, away_since, &held, &ran) else {
            return;
        };
        let Some(chief) = store::list()
            .ok()
            .and_then(|l| l.into_iter().find(|a| a.is_main))
        else {
            return;
        };
        let message = super::runner::new_message(&chief.id, MessageKind::Agent, text);
        if let Err(e) = super::runner::record(&app, message) {
            tracing::warn!(error = %e, "welcome back");
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_brief_opening_becomes_welcome_back() {
        let brief = "Morning brief, Tuesday 2 December: 2 cards wait for you.\n\n**Needs you**\n- Scout: Send the post?".to_string();
        let got = compose(Some(brief), 0, &[], &[]).unwrap();
        assert!(got.starts_with("Welcome back (away since "));
        assert!(got.contains("): 2 cards wait for you."));
        assert!(got.contains("- Scout: Send the post?"));
        assert!(!got.contains("Morning brief"));
    }

    #[test]
    fn nothing_to_say_posts_nothing() {
        assert_eq!(compose(None, 0, &[], &[]), None);
    }

    #[test]
    fn held_banners_are_counted_not_replayed() {
        let held = vec!["Finance".to_string(), "Inbox".into(), "Scout".into()];
        let got = compose(None, 0, &held, &[]).unwrap();
        assert!(got.contains("Notifications held for you: Finance, Inbox and 1 more."));
        assert!(!got.contains("while you were away"));
    }

    #[test]
    fn a_batch_not_kept_says_who_posted_in_one_line() {
        assert_eq!(held_line(&[]), None);
        assert_eq!(
            held_line(&["Finance".into(), "Inbox".into(), "Scout".into()]).as_deref(),
            Some("Held for you: Finance, Inbox and 1 more posted.")
        );
    }

    /// The held list is one per process: its tests take turns.
    static HELD_TESTS: std::sync::Mutex<()> = std::sync::Mutex::new(());

    #[test]
    fn a_banner_held_twice_by_one_agent_counts_once() {
        let _one = HELD_TESTS.lock().unwrap_or_else(|e| e.into_inner());
        let _ = take_held();
        hold("fin", "Finance");
        hold("fin", "Finance");
        assert_eq!(take_held(), vec!["Finance".to_string()]);
    }

    #[test]
    fn held_messages_are_counted_per_agent_until_the_welcome_back() {
        let _one = HELD_TESTS.lock().unwrap_or_else(|e| e.into_inner());
        let _ = take_held();
        hold("lead", "Lead Gen");
        hold("fin", "Finance");
        hold("lead", "Lead Gen");
        hold("lead", "Lead Gen");
        assert_eq!(held_for("lead"), 3);
        assert_eq!(held_for("fin"), 1);
        assert_eq!(held_for("scout"), 0);
        assert_eq!(
            take_held(),
            vec!["Lead Gen".to_string(), "Finance".to_string()]
        );
        assert_eq!(held_for("lead"), 0);
    }

    #[test]
    fn a_return_never_drops_the_held_names() {
        assert_eq!(route(true, true), Back::Welcome);
        assert_eq!(route(true, false), Back::Notify, "welcome back off: notify");
        assert_eq!(route(false, true), Back::Notify);
        assert_eq!(route(false, false), Back::Notify);
    }

    #[test]
    fn a_return_clears_the_count_also_with_the_welcome_back_off() {
        let _one = HELD_TESTS.lock().unwrap_or_else(|e| e.into_inner());
        let _ = take_held();
        hold("lead", "Lead Gen");
        hold("lead", "Lead Gen");
        // The Notify route's release_held takes them for its one line.
        assert_eq!(
            held_line(&take_held()).as_deref(),
            Some("Held for you: Lead Gen posted.")
        );
        assert_eq!(held_for("lead"), 0, "the count clears");
        hold("fin", "Finance");
        assert_eq!(take_held(), vec!["Finance".to_string()]);
        assert_eq!(held_for("fin"), 0);
    }

    #[test]
    fn the_count_clears_before_the_panel_is_told() {
        let src = include_str!("presence.rs");
        let back = &src[src
            .find("Shift::CameBack { away_since } =>")
            .expect("the arm")..];
        let clear = back
            .find("welcome_back::back_at_desk(")
            .expect("cleared on return");
        let post = back.find("welcome_back::post(").expect("the welcome back");
        let emit = back.find("Emitter::emit(app, EVENT").expect("the event");
        assert!(
            clear < post && post < emit,
            "cleared, then posted, then the event"
        );
        assert!(
            !back[..emit].contains("release_held("),
            "only through back_at_desk"
        );
    }
}

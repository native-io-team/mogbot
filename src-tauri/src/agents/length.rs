//! How long a conversation may grow before it's summarised: one choice for
//! the whole app, from the size chip by the composer or Settings → Agents.
//!
//! **400K** (the default): Claude Code compacts mid-turn as a 400k window
//! would (about 367k), and the app tidies between turns from
//! [`super::tidy::TIDY_TOKENS`]. On a 1M model every request re-reads the
//! whole conversation, so a long chat costs each message up to 2.5× more at
//! 1M than at 400k: this keeps a week's limits from going in days.
//!
//! **Full 1M**: Claude Code compacts as the model's whole window would (near
//! 967k on 1M models), and the app's tidy waits for
//! [`super::tidy::TIDY_PERCENT`] of the window instead of
//! [`super::tidy::TIDY_TOKENS`]. On a 200k model both choices are the same:
//! Claude Code caps the window at the model's.
//!
//! Set through `CLAUDE_CODE_AUTO_COMPACT_WINDOW`, which outranks the user's
//! own `autoCompactWindow`, a 1M kept from Claude Code's one-time prompt and
//! its `/autocompact`, so the app's choice is the one that holds.

use serde::{Deserialize, Serialize};
use std::sync::Mutex;

use super::store;
use crate::errors::CommandError;

/// Settings and the chat read the choice again on this.
pub const EVENT: &str = "agents-conversation-length-changed";

const FILE: &str = "conversation-length.json";

/// The 400K choice's window, in tokens.
pub const STANDARD_WINDOW: u64 = 400_000;

/// The full choice's window: Claude Code caps it at the model's own.
pub const FULL_WINDOW: u64 = 1_000_000;

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Length {
    /// Summarised near 400k: the default.
    #[default]
    Standard,
    /// The model's whole window.
    Full,
}

impl Length {
    /// The window Claude Code is told to compact as.
    pub fn claude_window(self) -> u64 {
        match self {
            Length::Standard => STANDARD_WINDOW,
            Length::Full => FULL_WINDOW,
        }
    }
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Saved {
    #[serde(default)]
    length: Length,
}

static LOCK: Mutex<()> = Mutex::new(());

fn path() -> Result<std::path::PathBuf, CommandError> {
    Ok(store::agents_root()?.join(FILE))
}

/// The choice: 400K until the user picks the full window.
pub fn get() -> Length {
    let _guard = LOCK.lock().unwrap_or_else(|e| e.into_inner());
    path()
        .ok()
        .and_then(|p| super::survive::read_kept::<Saved>(&p, "Conversation length"))
        .unwrap_or_default()
        .length
}

pub fn set(length: Length) -> Result<Length, CommandError> {
    let _guard = LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let json = serde_json::to_vec_pretty(&Saved { length }).map_err(super::err_other)?;
    store::write_atomic(&path()?, &json)?;
    Ok(length)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_default_is_400k() {
        assert_eq!(Length::default(), Length::Standard);
        assert_eq!(Length::Standard.claude_window(), 400_000);
        assert_eq!(Length::Full.claude_window(), 1_000_000);
    }

    #[test]
    fn saved_as_a_plain_word() {
        let json = serde_json::to_string(&Saved {
            length: Length::Full,
        })
        .unwrap();
        assert_eq!(json, r#"{"length":"full"}"#);
        let old: Saved = serde_json::from_str("{}").unwrap();
        assert_eq!(old.length, Length::Standard);
    }
}

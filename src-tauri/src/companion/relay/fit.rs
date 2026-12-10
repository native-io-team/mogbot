//! A frame for the phone that fits the relay.
//!
//! The relay closes a phone's socket with 1009 for any payload past its limit
//! (`channel::MAX_PAYLOAD`, 1 MiB less 64), and the phone asks again at once, so
//! one reply that is too big becomes a loop. Over the relay every frame goes
//! through [`fit`]: a reply to a messages read gives up its *oldest* messages and
//! says there are more (the phone pages back with `before`, as it always does);
//! any other long text is cut with a marker; a reply that still can't fit becomes
//! an error the phone can show, never a frame that kills its socket. The direct
//! (Tailscale) path has no such limit and is never touched.
//!
//! What is measured is the frame as the relay gets it: the session wrapper puts
//! the text inside a JSON string, so every quote and newline in it is escaped once
//! more (`wire_len`). Before this, a frame was measured before that wrapper, and a
//! 1,046,872-byte text went out as 1,100,117 bytes and was refused (10 Dec log:
//! "over the relay's payload limit and was not sent"). Frames now target
//! [`SEND_MAX`], well under the limit, so the seal's tag and the wrapper's fields
//! can never push one over.

use serde_json::{json, Value};

use super::super::wire::{ProtocolCode, ServerFrame, WireError};

/// What a frame may take on the wire (measured by [`wire_len`]): 900 KiB, well
/// under the relay's payload limit, so the seal and the session wrapper never
/// push a frame over it.
pub const SEND_MAX: usize = 900 * 1024;
/// Text longer than these is cut, longest limit first, until the frame fits.
const CUTS: [usize; 5] = [16 * 1024, 8 * 1024, 4 * 1024, 2 * 1024, 512];
const MARKER: &str = "… [cut: too long to send to the phone]";

/// The bytes a frame's text takes once the session wrapper has put it inside its
/// `"d"` string (every quote and newline escaped once more). The numbers are
/// the widest a frame number can be.
fn wire_len(text: &str) -> usize {
    json!({ "t": "q", "n": u64::MAX, "a": u64::MAX, "d": text })
        .to_string()
        .len()
}

/// The wire size of a frame value, as [`fit`] will send it.
fn size(v: &Value) -> usize {
    serde_json::to_string(v).map_or(usize::MAX, |s| wire_len(&s))
}

/// The bytes `s` takes inside a JSON string (its escaped length).
fn escaped_len(s: &str) -> usize {
    serde_json::to_string(s).map_or(0, |x| x.len() - 2)
}

fn messages_mut<'a>(frame: &'a mut Value, slot: &str) -> Option<&'a mut Vec<Value>> {
    frame.get_mut(slot)?.get_mut("messages")?.as_array_mut()
}

/// Drop the oldest of the messages in `frame[slot]` until the frame fits, and
/// say there is more. Estimates first (each message's escaped size is what it
/// adds to the wire), then measures the whole frame and drops more if needed.
fn drop_oldest(frame: &mut Value, slot: &str) {
    let mut total = size(frame);
    let sizes: Vec<usize> = match messages_mut(frame, slot) {
        Some(list) => list
            .iter()
            .map(|m| escaped_len(&m.to_string()) + 1)
            .collect(),
        None => return,
    };
    let mut drop = 0;
    while total > SEND_MAX && drop + 1 < sizes.len() {
        total = total.saturating_sub(sizes[drop]);
        drop += 1;
    }
    let mut dropped = 0;
    if let Some(list) = messages_mut(frame, slot) {
        list.drain(..drop);
        dropped = drop;
    }
    // The estimate can be a few bytes short of the exact wire size.
    while size(frame) > SEND_MAX {
        let Some(list) = messages_mut(frame, slot) else {
            break;
        };
        if list.len() < 2 {
            break;
        }
        list.remove(0);
        dropped += 1;
    }
    if dropped > 0 {
        if let Some(obj) = frame.get_mut(slot).and_then(Value::as_object_mut) {
            obj.insert("more".into(), Value::Bool(true));
        }
    }
}

fn cut_strings(v: &mut Value, limit: usize) {
    match v {
        Value::String(s) if s.len() > limit => {
            let mut end = limit;
            while !s.is_char_boundary(end) {
                end -= 1;
            }
            s.truncate(end);
            s.push_str(MARKER);
        }
        Value::Array(a) => a.iter_mut().for_each(|x| cut_strings(x, limit)),
        Value::Object(o) => o.values_mut().for_each(|x| cut_strings(x, limit)),
        _ => {}
    }
}

/// `frame` made to fit, or false when nothing short of dropping it would.
fn shrink(frame: &mut Value, slot: &str) -> bool {
    if size(frame) <= SEND_MAX {
        return true;
    }
    drop_oldest(frame, slot);
    for limit in CUTS {
        if size(frame) <= SEND_MAX {
            return true;
        }
        if let Some(v) = frame.get_mut(slot) {
            cut_strings(v, limit);
        }
    }
    size(frame) <= SEND_MAX
}

/// The text to send for `text`: itself when it fits, a smaller one when it
/// can be made to, an error reply for a reply that can't, `None` for an
/// event that can't (the phone catches up from its cursor).
pub fn fit(text: String) -> Option<String> {
    if wire_len(&text) <= SEND_MAX {
        return Some(text);
    }
    let Ok(mut frame) = serde_json::from_str::<Value>(&text) else {
        return None;
    };
    let kind = frame
        .get("t")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();
    let slot = match kind.as_str() {
        "res" => "result",
        "evt" => "event",
        _ => return None,
    };
    if shrink(&mut frame, slot) {
        if let Ok(s) = serde_json::to_string(&frame) {
            if wire_len(&s) <= SEND_MAX {
                tracing::warn!(
                    from = text.len(),
                    to = s.len(),
                    "[Relay] a frame for the phone was trimmed to fit the relay"
                );
                return Some(s);
            }
        }
    }
    if kind == "res" {
        let id = frame.get("id").and_then(Value::as_u64).unwrap_or(0);
        let err = ServerFrame::response(
            id,
            Err(WireError::protocol(
                ProtocolCode::TooLarge,
                "This answer is too big to send to the phone.",
            )),
        );
        tracing::warn!(
            from = text.len(),
            "[Relay] a reply for the phone was too big even trimmed"
        );
        return serde_json::to_string(&err).ok();
    }
    tracing::warn!(
        from = text.len(),
        "[Relay] an event for the phone was too big and was left out"
    );
    None
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::companion::relay::channel::MAX_PAYLOAD;

    fn chat(n: usize, each: usize) -> String {
        chat_with(n, |i| format!("{i}{}", "x".repeat(each)))
    }

    fn chat_with(n: usize, text: impl Fn(usize) -> String) -> String {
        let messages: Vec<Value> = (0..n)
            .map(|i| json!({ "id": format!("m{i:03}"), "ts": i, "kind": "agent", "text": text(i) }))
            .collect();
        json!({ "t": "res", "id": 7, "ok": true,
                "result": { "messages": messages, "asOf": {"epoch": "e", "seq": 1}, "more": false } })
        .to_string()
    }

    #[test]
    fn a_frame_that_fits_is_untouched() {
        let t = chat(3, 100);
        assert_eq!(fit(t.clone()).unwrap(), t);
    }

    #[test]
    fn a_chat_one_and_a_half_times_the_limit_gives_up_its_oldest_and_says_there_is_more() {
        let each = SEND_MAX * 3 / 2 / 100;
        let t = chat(100, each);
        assert!(t.len() > SEND_MAX);
        let out = fit(t).unwrap();
        assert!(wire_len(&out) <= SEND_MAX, "{}", wire_len(&out));
        let v: Value = serde_json::from_str(&out).unwrap();
        let list = v["result"]["messages"].as_array().unwrap();
        assert!(list.len() > 40 && list.len() < 100);
        // The newest are kept, in order, untouched.
        assert_eq!(list.last().unwrap()["id"], "m099");
        assert_eq!(
            list.last().unwrap()["text"].as_str().unwrap().len(),
            each + 2
        );
        assert_eq!(v["result"]["more"], true);
        assert_eq!(v["id"], 7);
    }

    #[test]
    fn a_two_megabyte_history_goes_out_in_frames_under_the_limit() {
        // 100 messages of 20 KB: 2 MB of history, as a phone's first read may ask for.
        let t = chat(100, 20_000);
        assert!(t.len() >= 2_000_000);
        let out = fit(t).unwrap();
        assert!(wire_len(&out) <= SEND_MAX, "{}", wire_len(&out));
        assert!(wire_len(&out) + 20 <= MAX_PAYLOAD);
        let v: Value = serde_json::from_str(&out).unwrap();
        let list = v["result"]["messages"].as_array().unwrap();
        assert!(!list.is_empty());
        assert_eq!(list.last().unwrap()["id"], "m099");
        assert_eq!(v["result"]["more"], true);
    }

    #[test]
    fn a_two_megabyte_history_full_of_quotes_and_newlines_still_fits_once_wrapped() {
        // Escaping roughly doubles these, so the text alone looks small: this is
        // the case that was refused on the Mac (1,046,872 text, 1,100,117 sent).
        let t = chat_with(60, |_| "say \"hi\"\n\\ ".repeat(4_000));
        assert!(t.len() >= 2_000_000);
        let out = fit(t).unwrap();
        assert!(wire_len(&out) <= SEND_MAX, "{}", wire_len(&out));
        assert!(wire_len(&out) + 20 <= MAX_PAYLOAD);
        let v: Value = serde_json::from_str(&out).unwrap();
        assert_eq!(v["result"]["more"], true);
    }

    #[test]
    fn one_enormous_message_is_cut_with_a_marker() {
        let out = fit(chat(1, SEND_MAX * 2)).unwrap();
        assert!(wire_len(&out) <= SEND_MAX);
        assert!(out.contains("cut: too long"));
        let v: Value = serde_json::from_str(&out).unwrap();
        assert_eq!(v["result"]["messages"].as_array().unwrap().len(), 1);
    }

    #[test]
    fn many_enormous_messages_still_fit() {
        let out = fit(chat(40, SEND_MAX / 10)).unwrap();
        assert!(wire_len(&out) <= SEND_MAX);
    }

    #[test]
    fn a_reply_with_nothing_to_trim_becomes_an_error() {
        let keys: serde_json::Map<String, Value> = (0..SEND_MAX / 6)
            .map(|i| (format!("k{i}"), json!(i)))
            .collect();
        let t = json!({ "t": "res", "id": 9, "ok": true, "result": keys }).to_string();
        assert!(t.len() > SEND_MAX);
        let out = fit(t).unwrap();
        let v: Value = serde_json::from_str(&out).unwrap();
        assert_eq!(v["t"], "res");
        assert_eq!(v["id"], 9);
        assert_eq!(v["ok"], false);
    }

    #[test]
    fn an_event_that_cannot_fit_is_left_out_and_a_big_one_is_cut() {
        let big = json!({ "t": "evt", "seq": 3, "event": { "type": "agents.message",
            "message": { "id": "m", "text": "y".repeat(SEND_MAX * 2) } } })
        .to_string();
        let out = fit(big).unwrap();
        assert!(wire_len(&out) <= SEND_MAX);
        assert!(out.contains(r#""seq":3"#));
        assert!(fit("z".repeat(SEND_MAX * 2)).is_none());
    }

    #[test]
    fn text_is_cut_on_a_character_boundary() {
        let t = json!({ "t": "res", "id": 1, "ok": true,
            "result": { "text": "é".repeat(SEND_MAX) } })
        .to_string();
        let out = fit(t).unwrap();
        assert!(serde_json::from_str::<Value>(&out).is_ok());
    }
}

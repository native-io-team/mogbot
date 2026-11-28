//! What a connector says about its own tools: the MCP `readOnlyHint` and
//! `destructiveHint` annotations, learned from the `tools/list` answers the
//! relay passes on (`conn_relay`), and read back by the classifiers
//! (`autoallow::classify`, `go_hard`).
//!
//! A hint only ever moves a tool one way where the user's rules already allow
//! it: `readOnlyHint: true` makes a tool a read (free at Steady and above,
//! never in a turn answering outside text), `destructiveHint: true` makes it
//! ask at Bold like a delete. It never loosens the floor (money, credentials,
//! deleting for good, known-spend tools): `go_hard::hinted_read` checks those
//! first. A tool with no hint keeps the name rules. A server that lies
//! "read-only" about a `delete_*` tool still asks.

use serde_json::Value;
use std::collections::HashMap;
use std::sync::{Mutex, OnceLock};

/// The largest `tools/list` answer read whole for its hints.
pub const LIST_MAX: usize = 4 * 1024 * 1024;
/// Most tools remembered, across servers.
const MAX_TOOLS: usize = 8000;

#[derive(Debug, Clone, Copy, Default, PartialEq)]
pub struct Hints {
    pub read_only: Option<bool>,
    pub destructive: Option<bool>,
}

fn registry() -> &'static Mutex<HashMap<String, Hints>> {
    static R: OnceLock<Mutex<HashMap<String, Hints>>> = OnceLock::new();
    R.get_or_init(|| Mutex::new(HashMap::new()))
}

fn key(tool: &str) -> String {
    tool.to_ascii_lowercase()
}

/// What `tool` (`mcp__<server>__<name>`) said about itself, if anything.
pub fn of(tool: &str) -> Hints {
    registry()
        .lock()
        .ok()
        .and_then(|r| r.get(&key(tool)).copied())
        .unwrap_or_default()
}

/// The tool says it only reads.
pub fn read_only(tool: &str) -> bool {
    of(tool).read_only == Some(true)
}

/// The tool says it may destroy or overwrite.
pub fn destructive(tool: &str) -> bool {
    of(tool).destructive == Some(true)
}

/// Remember the hints in a `tools/list` answer (JSON, or an event stream of
/// JSON messages) from the server called `server`: its earlier entries are
/// replaced. Returns how many tools carried a hint.
pub fn observe(server: &str, body: &str) -> usize {
    let mut found: Vec<(String, Hints)> = Vec::new();
    let mut take = |v: &Value| {
        let Some(tools) = v.pointer("/result/tools").and_then(Value::as_array) else {
            return;
        };
        for t in tools {
            let Some(name) = t.get("name").and_then(Value::as_str) else {
                continue;
            };
            let a = t.get("annotations");
            let flag = |k: &str| a.and_then(|a| a.get(k)).and_then(Value::as_bool);
            let h = Hints {
                read_only: flag("readOnlyHint"),
                destructive: flag("destructiveHint"),
            };
            if h != Hints::default() {
                found.push((key(&format!("mcp__{server}__{name}")), h));
            }
        }
    };
    if let Ok(v) = serde_json::from_str::<Value>(body.trim()) {
        take(&v);
    } else {
        for line in body.lines() {
            if let Some(data) = line.trim_end_matches('\r').strip_prefix("data:") {
                if let Ok(v) = serde_json::from_str::<Value>(data.trim()) {
                    take(&v);
                }
            }
        }
    }
    let n = found.len();
    if let Ok(mut r) = registry().lock() {
        let prefix = key(&format!("mcp__{server}__"));
        r.retain(|k, _| !k.starts_with(&prefix));
        for (k, h) in found {
            if r.len() >= MAX_TOOLS {
                break;
            }
            r.insert(k, h);
        }
    }
    n
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn hints_are_read_from_a_json_list_and_an_event_stream() {
        let body = r#"{"result":{"tools":[
          {"name":"peek","annotations":{"readOnlyHint":true}},
          {"name":"wipe_it","annotations":{"destructiveHint":true,"readOnlyHint":false}},
          {"name":"plain"},
          {"name":"odd","annotations":{"readOnlyHint":"yes"}}]}}"#;
        assert_eq!(observe("hints_json", body), 2);
        assert!(read_only("mcp__hints_json__peek"));
        assert!(!destructive("mcp__hints_json__peek"));
        assert!(destructive("mcp__hints_json__wipe_it"));
        assert_eq!(of("mcp__hints_json__plain"), Hints::default());
        // Only a real boolean counts.
        assert_eq!(of("mcp__hints_json__odd"), Hints::default());
        let sse = "event: message\ndata: {\"result\":{\"tools\":[{\"name\":\"look\",\"annotations\":{\"readOnlyHint\":true}}]}}\n\n";
        assert_eq!(observe("hints_sse", sse), 1);
        assert!(read_only("MCP__Hints_SSE__look"));
    }

    #[test]
    fn a_fresh_list_replaces_the_servers_old_hints() {
        observe(
            "hints_swap",
            r#"{"result":{"tools":[{"name":"a","annotations":{"readOnlyHint":true}}]}}"#,
        );
        assert!(read_only("mcp__hints_swap__a"));
        observe("hints_swap", r#"{"result":{"tools":[{"name":"a"}]}}"#);
        assert!(!read_only("mcp__hints_swap__a"));
    }

    #[test]
    fn what_cannot_be_read_remembers_nothing() {
        assert_eq!(observe("hints_junk", "not json"), 0);
        assert_eq!(observe("hints_junk", "{\"result\":{}}"), 0);
    }
}

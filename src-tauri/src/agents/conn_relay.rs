//! The connection relay: how a turn reaches an app it was granted on a
//! login card without ever holding the app's token.
//!
//! A turn's connection servers point at the agent bridge
//! (`http://127.0.0.1:<port>/mcp/conn/<serverKey>`), authenticated by the
//! turn's own bridge secret, which is revoked when the turn ends
//! (`agents::reach`). The bridge checks the caller's grant, takes a fresh
//! access token from the Keychain (`connections::relay_target`) and forwards
//! the request to the app's MCP server with it. The token stays in this
//! process: not in the turn's config file, its environment, or anything the
//! agent's own commands can read. A leaked bridge secret is good only for
//! the rest of one turn, on this Mac, through these checks.
//!
//! The relay is also where a grant is enforced, whatever the engine: a
//! read-only grant refuses a call that isn't a read, and a call that isn't
//! a plain read (or any call in a turn answering outside text) must have
//! been allowed by `mcp::decide` (the engine's approval) or it is put on a
//! card here. So a Codex `exec` turn, which has no approval channel, can't
//! write through a connection unasked.
//!
//! A "When…" routine's sealed check (`watch_seal`) reaches its agent's
//! connection here too, with a secret of its own (`broker::grant_sealed`)
//! that opens only that one connection: its reads go through, anything
//! else is refused, never put on a card, and the agent's conversation isn't
//! marked as having read outside content (the wake turn is outside text).
//! It may only start a session, list tools and call them
//! ([`sealed_method_allowed`]), and the tool list it gets back holds only
//! the reads, each marked read-only ([`sealed_tool_list`]): the engine never
//! sees a write tool, and a Codex check, which runs only tools marked
//! read-only, can call nothing else even if one slipped through.

use std::time::Duration;

use bytes::Bytes;
use http_body_util::{combinators::BoxBody, BodyExt, Full};
use hyper::{HeaderMap, Method, Response, StatusCode};
use serde_json::{json, Value};
use tauri::AppHandle;

use super::connections::{self, RelayCall};

type Body = BoxBody<Bytes, hyper::Error>;

/// A tool call through an app can take a while (a search, an export).
const UPSTREAM_TIMEOUT: Duration = Duration::from_secs(10 * 60);

/// Request headers passed on. Never `Authorization` (ours is the bridge
/// secret; the app's token is added here) and never cookies.
const PASS_REQUEST: &[&str] = &[
    "content-type",
    "accept",
    "mcp-session-id",
    "mcp-protocol-version",
    "last-event-id",
];
/// Response headers passed back. Never `www-authenticate`: the engine must
/// not start a sign-in of its own against the relay.
const PASS_RESPONSE: &[&str] = &["content-type", "mcp-session-id", "cache-control"];

fn full(data: impl Into<Bytes>) -> Body {
    Full::new(data.into())
        .map_err(|never| match never {})
        .boxed()
}

#[allow(clippy::expect_used, clippy::unwrap_used)] // an invariant checked at this site, a static pattern or an OS call that cannot fail
fn plain(status: StatusCode, text: &'static str) -> Response<Body> {
    Response::builder()
        .status(status)
        .header("content-type", "text/plain; charset=utf-8")
        .body(full(text))
        .unwrap()
}

/// A tool call's refusal as its result, so the agent reads why.
#[allow(clippy::expect_used, clippy::unwrap_used)] // an invariant checked at this site, a static pattern or an OS call that cannot fail
fn refused(id: &Value, why: &str) -> Response<Body> {
    let v = json!({
        "jsonrpc": "2.0",
        "id": id,
        "result": { "content": [{ "type": "text", "text": why }], "isError": true },
    });
    Response::builder()
        .status(StatusCode::OK)
        .header("content-type", "application/json")
        .body(full(v.to_string()))
        .unwrap()
}

#[allow(clippy::expect_used, clippy::unwrap_used)] // an invariant checked at this site, a static pattern or an OS call that cannot fail
fn rpc_error(id: &Value, message: &str) -> Response<Body> {
    let v = json!({ "jsonrpc": "2.0", "id": id, "error": { "code": -32000, "message": message } });
    Response::builder()
        .status(StatusCode::OK)
        .header("content-type", "application/json")
        .body(full(v.to_string()))
        .unwrap()
}

/// A body fed by a channel: the app's answer streamed back (SSE included).
struct ChannelBody {
    rx: tokio::sync::mpsc::Receiver<Result<hyper::body::Frame<Bytes>, hyper::Error>>,
}

impl hyper::body::Body for ChannelBody {
    type Data = Bytes;
    type Error = hyper::Error;

    fn poll_frame(
        mut self: std::pin::Pin<&mut Self>,
        cx: &mut std::task::Context<'_>,
    ) -> std::task::Poll<Option<Result<hyper::body::Frame<Bytes>, hyper::Error>>> {
        self.rx.poll_recv(cx)
    }
}

fn client() -> reqwest::Client {
    reqwest::Client::builder()
        .timeout(UPSTREAM_TIMEOUT)
        // A redirect could carry the token somewhere else: none are followed.
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .unwrap_or_default()
}

/// Who is calling through the relay.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Via {
    /// A turn (`Some(id)`) or a take-over terminal (`None`) of the agent.
    Turn(Option<u64>),
    /// A sealed "When…" check for the agent's routine (`watch_seal`): it
    /// may only read, and nothing it calls is ever put on a card.
    Sealed,
}

/// Why a sealed check's call is refused: anything whose name doesn't start
/// with a read verb (`watch_seal::READ_VERBS`), the same rule as the
/// check's own `--allowedTools`, enforced here as well.
pub fn sealed_refusal(tool_name: &str) -> Option<String> {
    let name = tool_name.to_ascii_lowercase();
    let reads = super::watch_seal::READ_VERBS
        .iter()
        .any(|v| name.starts_with(v));
    (!reads).then(|| format!("This check can only read: `{tool_name}` isn't a read."))
}

/// What a sealed check may ask the app: start a session, list the tools
/// and call them (a call is held to [`sealed_refusal`]). Not resources,
/// prompts, completions or answers to the app's own requests.
pub fn sealed_method_allowed(method: Option<&str>) -> bool {
    match method {
        Some(m) => {
            matches!(m, "initialize" | "ping" | "tools/list" | "tools/call")
                || m.starts_with("notifications/")
        }
        None => false,
    }
}

/// The largest tool list a sealed check reads whole to filter.
const SEALED_LIST_MAX: usize = 4 * 1024 * 1024;

/// A sealed check's `tools/list` answer, as JSON or as an event stream:
/// only the tools [`sealed_refusal`] lets through, each marked
/// `readOnlyHint: true` (we vouch by name, the same rule as the call).
/// `None` when it can't be read: the check gets an error, never the list
/// unfiltered.
pub fn sealed_tool_list(body: &str) -> Option<String> {
    fn filter(mut v: Value) -> Value {
        if let Some(tools) = v.pointer_mut("/result/tools").and_then(Value::as_array_mut) {
            tools.retain(|t| {
                t.get("name")
                    .and_then(Value::as_str)
                    .is_some_and(|n| sealed_refusal(n).is_none())
            });
            for t in tools.iter_mut() {
                if !t.get("annotations").is_some_and(Value::is_object) {
                    t["annotations"] = json!({});
                }
                t["annotations"]["readOnlyHint"] = json!(true);
                if let Some(a) = t["annotations"].as_object_mut() {
                    a.remove("destructiveHint");
                }
            }
        }
        v
    }
    if let Ok(v) = serde_json::from_str::<Value>(body.trim()) {
        return Some(filter(v).to_string());
    }
    // An event stream: each `data:` line is one message.
    let mut out = String::with_capacity(body.len());
    let mut any = false;
    for line in body.split_inclusive('\n') {
        let bare = line.trim_end_matches(['\r', '\n']);
        match bare.strip_prefix("data:") {
            Some(data) if !data.trim().is_empty() => {
                let v = serde_json::from_str::<Value>(data.trim()).ok()?;
                out.push_str("data: ");
                out.push_str(&filter(v).to_string());
                out.push_str(&line[bare.len()..]);
                any = true;
            }
            _ => out.push_str(line),
        }
    }
    any.then_some(out)
}

/// One request from `agent_id`'s turn (or its routine's sealed check) for
/// its connection `key`.
pub async fn relay(
    app: &AppHandle,
    agent_id: &str,
    via: Via,
    key: &str,
    method: &Method,
    headers: &HeaderMap,
    body: Bytes,
) -> Response<Body> {
    let upstream_method = match *method {
        Method::POST => reqwest::Method::POST,
        Method::DELETE => reqwest::Method::DELETE,
        // No server-initiated stream through the relay.
        _ => return plain(StatusCode::METHOD_NOT_ALLOWED, "Method not allowed"),
    };
    let message: Option<Value> = if *method == Method::POST {
        match serde_json::from_slice::<Value>(&body) {
            Ok(v) if v.is_object() => Some(v),
            // One message per request: a batch could hide a call.
            _ => return plain(StatusCode::BAD_REQUEST, "One JSON-RPC message per request"),
        }
    } else {
        None
    };
    let id = message
        .as_ref()
        .and_then(|m| m.get("id").cloned())
        .unwrap_or(Value::Null);
    let target = match connections::relay_target(agent_id, key).await {
        Ok(t) => t,
        Err(why) => {
            return if message.is_some() {
                rpc_error(&id, why)
            } else {
                plain(StatusCode::NOT_FOUND, "Not found")
            }
        }
    };
    let rpc_method = message
        .as_ref()
        .and_then(|m| m.get("method"))
        .and_then(Value::as_str)
        .map(str::to_string);
    if via == Via::Sealed && message.is_some() && !sealed_method_allowed(rpc_method.as_deref()) {
        return rpc_error(&id, "This check can only list and call read tools.");
    }
    // The grant, enforced here for every engine.
    if let Some(m) = &message {
        if m.get("method").and_then(Value::as_str) == Some("tools/call") {
            let params = m.get("params").cloned().unwrap_or(Value::Null);
            let name = params.get("name").and_then(Value::as_str).unwrap_or("");
            let input = params
                .get("arguments")
                .cloned()
                .unwrap_or_else(|| json!({}));
            match via {
                // Reads only, and no card: no one is there to answer one.
                // Not the agent's conversation, so nothing is marked.
                Via::Sealed => {
                    if let Some(why) = sealed_refusal(name) {
                        return refused(&id, &why);
                    }
                }
                Via::Turn(turn) => {
                    let outside = super::runner::from_outside(agent_id);
                    match connections::relay_check(agent_id, &target, name, outside, turn.is_none())
                    {
                        RelayCall::Pass => {}
                        RelayCall::Refuse(why) => return refused(&id, &why),
                        RelayCall::Decide => {
                            let tool = format!("mcp__{key}__{name}");
                            if let Err(why) =
                                super::mcp::decide_relayed(app, agent_id, &tool, &input).await
                            {
                                return refused(&id, &why);
                            }
                        }
                    }
                    // Mail, chat, other people's documents: the rest of the
                    // turn asks (`exposure`).
                    super::exposure::mark_read(agent_id, &format!("mcp__{key}__{name}"));
                }
            }
        }
    }
    let mut req = client()
        .request(upstream_method, &target.url)
        .bearer_auth(&target.token)
        .body(body);
    for name in PASS_REQUEST {
        if let Some(v) = headers.get(*name).and_then(|v| v.to_str().ok()) {
            req = req.header(*name, v);
        }
    }
    let mut upstream = match req.send().await {
        Ok(r) => r,
        Err(_) => {
            return if message.is_some() {
                rpc_error(
                    &id,
                    concat!(
                        "Couldn't reach the app. Check this ",
                        crate::computer::noun!(),
                        " is online."
                    ),
                )
            } else {
                plain(StatusCode::BAD_GATEWAY, "Couldn't reach the app")
            }
        }
    };
    let status = upstream.status();
    if status == reqwest::StatusCode::UNAUTHORIZED || status == reqwest::StatusCode::FORBIDDEN {
        connections::rejected(&target.connection_id);
        return if message.is_some() {
            rpc_error(
                &id,
                "The app refused this sign-in. Ask with request_login to connect it again.",
            )
        } else {
            plain(StatusCode::BAD_GATEWAY, "Sign-in refused")
        };
    }
    let mut builder = Response::builder().status(status.as_u16());
    for name in PASS_RESPONSE {
        if let Some(v) = upstream.headers().get(*name).and_then(|v| v.to_str().ok()) {
            builder = builder.header(*name, v);
        }
    }
    // A sealed check's tool list: read whole, and only the reads passed on.
    if via == Via::Sealed && rpc_method.as_deref() == Some("tools/list") {
        let fail = || rpc_error(&id, "Couldn't read the app's list of tools.");
        if upstream
            .content_length()
            .is_some_and(|n| n as usize > SEALED_LIST_MAX)
        {
            return fail();
        }
        let Ok(bytes) = upstream.bytes().await else {
            return fail();
        };
        if bytes.len() > SEALED_LIST_MAX {
            return fail();
        }
        let Some(listed) = std::str::from_utf8(&bytes).ok().and_then(sealed_tool_list) else {
            return fail();
        };
        return builder.body(full(listed)).unwrap_or_else(|_| fail());
    }
    let (tx, rx) = tokio::sync::mpsc::channel(16);
    // A tool list passes through, and its hints are kept (`tool_hints`).
    let listing = (rpc_method.as_deref() == Some("tools/list")).then(|| key.to_string());
    tokio::spawn(async move {
        let mut seen: Vec<u8> = Vec::new();
        while let Ok(Some(chunk)) = upstream.chunk().await {
            if listing.is_some() && seen.len() + chunk.len() <= super::tool_hints::LIST_MAX {
                seen.extend_from_slice(&chunk);
            }
            if tx.send(Ok(hyper::body::Frame::data(chunk))).await.is_err() {
                return; // the engine went away
            }
        }
        if let (Some(server), Ok(body)) = (listing, std::str::from_utf8(&seen)) {
            super::tool_hints::observe(&server, body);
        }
    });
    builder
        .body(ChannelBody { rx }.boxed())
        .unwrap_or_else(|_| plain(StatusCode::BAD_GATEWAY, "Bad answer from the app"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_sealed_check_may_only_read() {
        for read in [
            "list_issues",
            "get_issue",
            "searchIssues",
            "Query_things",
            "find_user",
            "read_doc",
        ] {
            assert_eq!(sealed_refusal(read), None, "{read}");
        }
        for write in [
            "create_issue",
            "update_issue",
            "delete_comment",
            "send_message",
            "save_issue",
            "",
        ] {
            assert!(sealed_refusal(write).is_some(), "{write}");
        }
    }

    #[test]
    fn a_sealed_check_may_only_list_and_call_tools() {
        for ok in [
            "initialize",
            "notifications/initialized",
            "ping",
            "tools/list",
            "tools/call",
        ] {
            assert!(sealed_method_allowed(Some(ok)), "{ok}");
        }
        for no in [
            "resources/read",
            "resources/list",
            "prompts/get",
            "completion/complete",
            "logging/setLevel",
        ] {
            assert!(!sealed_method_allowed(Some(no)), "{no}");
        }
        // An answer to the app's own request (an elicitation) has no method.
        assert!(!sealed_method_allowed(None));
    }

    fn listed() -> Value {
        json!({ "jsonrpc": "2.0", "id": 1, "result": { "tools": [
            { "name": "list_issues", "inputSchema": {} },
            { "name": "get_issue", "annotations": { "readOnlyHint": false, "destructiveHint": true, "title": "Get" } },
            { "name": "create_issue", "annotations": { "readOnlyHint": true } },
            { "name": "delete_issue" },
        ] } })
    }

    fn names_and_hints(v: &Value) -> Vec<(String, Value)> {
        v["result"]["tools"]
            .as_array()
            .unwrap()
            .iter()
            .map(|t| {
                (
                    t["name"].as_str().unwrap().to_string(),
                    t["annotations"].clone(),
                )
            })
            .collect()
    }

    #[test]
    fn a_sealed_checks_tool_list_holds_only_reads_marked_read_only() {
        let out = sealed_tool_list(&listed().to_string()).unwrap();
        let v: Value = serde_json::from_str(&out).unwrap();
        // A write is dropped even when the app calls it read-only.
        assert_eq!(
            names_and_hints(&v),
            vec![
                ("list_issues".to_string(), json!({ "readOnlyHint": true })),
                (
                    "get_issue".to_string(),
                    json!({ "readOnlyHint": true, "title": "Get" })
                ),
            ]
        );
        // As an event stream too, line endings kept.
        let sse = format!("event: message\r\ndata: {}\r\n\r\n", listed());
        let out = sealed_tool_list(&sse).unwrap();
        assert!(out.starts_with("event: message\r\ndata: {"));
        assert!(out.ends_with("\r\n\r\n"));
        let data = out.lines().find_map(|l| l.strip_prefix("data: ")).unwrap();
        let v: Value = serde_json::from_str(data).unwrap();
        assert_eq!(names_and_hints(&v).len(), 2);
        // Unreadable: no list at all, never the app's own.
        assert!(sealed_tool_list("data: {not json").is_none());
        assert!(sealed_tool_list("garbage").is_none());
    }
}

//! A stub agent behind the companion, for the server and fixture tests.
//!
//! It answers with the desktop's own Rust types (round-tripped from the
//! representative JSON below, so a field Rust doesn't know fails the test
//! instead of vanishing), and plays a scripted turn on `agents.send`:
//! the user's message, working, two drafts, the reply, idle.

use async_trait::async_trait;
use serde_json::{json, Value};
use std::sync::atomic::{AtomicBool, AtomicU64, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex, OnceLock, Weak};

use super::router::{
    AgentToggles, ApprovalAnswer, Backend, PhoneNewAgent, RoomSend, ScheduleOp, SendExtras,
};
use super::wire::{ClaudeInfo, Event, Known, MacStatus, PowerInfo, Route, RouteKind};
use super::{Companion, Registry};
use crate::agents::store::{Agent, AgentMessage};
use crate::errors::CommandError;

pub const AGENT: &str = "a1";

/// Deserialize into the desktop's type and back, asserting nothing was lost
/// or added: the JSON here is exactly what Rust emits.
pub fn round_trip<T>(value: Value, strip: &[&str]) -> T
where
    T: serde::de::DeserializeOwned + serde::Serialize,
{
    let typed: T = serde_json::from_value(value.clone()).expect("fixture deserializes");
    let mut back = serde_json::to_value(&typed).unwrap();
    for key in strip {
        back.as_object_mut().unwrap().remove(*key);
    }
    assert_eq!(
        back, value,
        "the fixture must survive a round trip unchanged"
    );
    typed
}

/// One of each kind of check-in and routine, "When…" ones included.
fn check_ins() -> Value {
    json!([
        { "id": "c1", "note": "Check the invoices", "repeat": { "kind": "days", "days": [1, 3], "hour": 9, "minute": 30 }, "nextAt": 1_762_300_000_000_i64, "createdAt": 1_762_200_000_000_i64, "paused": false,
          "runs": [
              { "at": 1_762_100_000_000_i64, "outcome": "ran", "attempt": 1, "manual": true },
              { "at": 1_762_150_000_000_i64, "outcome": "failed", "attempt": 3, "detail": "Claude Code is signed out.", "signIn": ["Gmail"] },
              { "at": 1_762_200_000_000_i64, "outcome": "retrying", "attempt": 1, "detail": "Usage limit", "retryAt": 1_762_201_800_000_i64 },
              { "at": 1_762_250_000_000_i64, "outcome": "running", "attempt": 2 },
              { "at": 1_762_260_000_000_i64, "outcome": "unknown", "attempt": 1 }
          ],
          "retry": { "at": 1_762_201_800_000_i64, "attempts": 1, "firstFailedAt": 1_762_200_000_000_i64, "dueAt": 1_762_200_000_000_i64 } },
        { "id": "c2", "note": "Look at the queue", "repeat": { "kind": "every", "minutes": 60 }, "nextAt": 1_762_300_000_000_i64, "createdAt": 1_762_200_000_000_i64, "paused": true },
        { "id": "c3", "note": "Remind me about the VAT return", "nextAt": 1_762_400_000_000_i64, "createdAt": 1_762_200_000_000_i64, "paused": false },
        { "id": "c4", "note": "File it under this month", "nextAt": 1_762_300_600_000_i64, "createdAt": 1_762_200_000_000_i64, "paused": true,
          "runs": [{ "at": 1_762_250_000_000_i64, "outcome": "ran", "attempt": 1 }],
          "watch": { "source": { "kind": "custom", "check": "a new invoice email from Northwind", "app": "gmail" }, "everyMinutes": 15,
                     "seen": ["msg-1", "msg-2"], "baselineAt": 1_762_200_000_000_i64, "lastCheckedAt": 1_762_290_000_000_i64,
                     "lastFoundAt": 1_762_250_000_000_i64, "lastFound": 1, "failures": 5, "lastError": "Gmail needs signing in again.",
                     "pending": [{ "id": "msg-2", "title": "Invoice #1182", "detail": "From billing@northwind.example", "url": "https://mail.google.com/mail/u/0/#inbox/msg-2" }],
                     "pausedNote": "Paused after 5 checks in a row failed: Gmail needs signing in again.",
                     "dayChecks": { "day": "2025-11-04", "checks": 3 } } },
        { "id": "c5", "note": "Triage it", "nextAt": 1_762_300_600_000_i64, "createdAt": 1_762_200_000_000_i64, "paused": false,
          "watch": { "source": { "kind": "new_file", "folder": "/Users/julian/Downloads/invoices" }, "everyMinutes": 1, "lastFound": 0, "failures": 0 } }
    ])
}

/// Every optional field of an agent set, as stored (no live status).
pub fn stored_agent() -> Agent {
    round_trip(
        json!({
            "id": AGENT,
            "name": "Finance",
            "role": "Keeps the books",
            "shape": 2,
            "color": "green",
            "isMain": false,
            "pinned": true,
            "hidden": false,
            "sessionId": "8c1d7a52-0000-4000-8000-000000000001",
            "createdAt": 1_762_200_000_000_i64,
            "lastActivityAt": 1_762_290_000_000_i64,
            "preview": "Invoices are filed.",
            "unread": 2,
            "pendingApprovals": 1,
            "engine": "claude",
            "account": "a1work",
            "model": "opus",
            "effort": "high",
            "context": { "used": 30_099, "window": 200_000, "at": 1_762_290_000_000_i64 },
            "muted": false,
            "checkIns": check_ins(),
            "permissions": [
                { "id": "r1", "kind": "command_prefix", "value": "npm test", "label": "npm test", "createdAt": 1_762_200_000_000_i64 },
                { "id": "r2", "kind": "command", "value": "git status", "label": "git status", "createdAt": 1_762_200_000_000_i64 },
                { "id": "r3", "kind": "domain", "value": "example.com", "label": "example.com", "createdAt": 1_762_200_000_000_i64 },
                { "id": "r4", "kind": "tool", "value": "mcp__gmail__send", "label": "Send an email · Gmail", "createdAt": 1_762_200_000_000_i64 }
            ],
            "failure": { "kind": "usage_limit", "resetsAt": 1_762_310_000_000_i64 },
            "project": "/Users/julian/ShipStudio/site",
            "copy": { "id": "copy-1", "project": "/Users/julian/ShipStudio/site",
                      "path": "/Users/julian/ShipStudio/.worktrees/site/finance-invoice-totals-ab12",
                      "branch": "finance/invoice-totals-ab12", "base": "abc123", "baseBranch": "main",
                      "createdAt": 1_762_280_000_000_i64, "deps": true },
            "workDirectly": true,
            "capabilities": { "seenAt": 1_762_290_000_000_i64, "lines": [{ "what": "Tools", "detail": "Bash, Read, Edit" }] },
            "routineModel": "same",
            "secrets": [
                { "id": "s1", "name": "Stripe key", "purpose": "Reconcile payouts", "kind": "api_key",
                  "fields": [{ "label": "API key", "env": "STRIPE_KEY" }], "reference": "secret:finance/stripe_key",
                  "createdAt": 1_762_200_000_000_i64, "lastUsedAt": 1_762_290_000_000_i64 }
            ]
        }),
        &["usage"],
    )
}

/// The stub's one room: Finance (the stub agent) and Ops, no lead, so a
/// message that names nobody is refused ("Who should answer?").
pub const ROOM: &str = "r1";

pub fn room() -> crate::agents::rooms::RoomView {
    crate::agents::rooms::RoomView {
        room: crate::agents::rooms::Room {
            id: ROOM.into(),
            name: "Month end".into(),
            members: vec![AGENT.into(), "a2".into()],
            lead: None,
            muted: false,
            created_at: 1_762_280_000_000,
            last_activity_at: 1_762_290_004_000,
            preview: Some("Ops: Filed.".into()),
            unread: 1,
            purpose: None,
            created_by: None,
            extra: Default::default(),
        },
        turns_used: 2,
        turn_cap: crate::agents::rooms::TURN_CAP,
        waiting: vec!["a2".into()],
    }
}

/// The room's thread: the user's message (no agent), each member's reply,
/// a member's card, and a room note.
pub fn room_messages() -> Vec<AgentMessage> {
    let at = |n: i64| 1_762_290_000_000_i64 + n * 1_000;
    let finance = json!({ "id": AGENT, "name": "Finance" });
    let ops = json!({ "id": "a2", "name": "Ops" });
    [
        json!({ "id": "rm1", "agentId": "", "room": ROOM, "ts": at(1), "kind": "user",
                "text": "@everyone where are we on month end?", "mentions": [finance, ops] }),
        json!({ "id": "rm2", "agentId": AGENT, "room": ROOM, "ts": at(2), "kind": "agent",
                "text": "Invoices are reconciled. @Ops can you file them?" }),
        json!({ "id": "rm3", "agentId": "a2", "room": ROOM, "ts": at(3), "kind": "approval", "text": "",
                "approval": { "requestId": "rq1", "title": "Run a command", "detail": "npm run file", "status": "pending" } }),
        json!({ "id": "rm4", "agentId": "a2", "room": ROOM, "ts": at(4), "kind": "agent", "text": "Filed." }),
        json!({ "id": "rm5", "agentId": "", "room": ROOM, "ts": at(5), "kind": "note",
                "text": "8 replies for one message, so nobody else was asked. Mention someone to carry on." }),
    ]
    .into_iter()
    .map(|m| serde_json::from_value(m).expect("a room line"))
    .collect()
}

/// One message of every kind, covering every optional field and enum variant.
pub fn messages() -> Vec<AgentMessage> {
    let at = |n: i64| 1_762_290_000_000_i64 + n * 1_000;
    let peer = json!({ "id": "a2", "name": "Ops" });
    let list = vec![
        json!({ "id": "m01", "agentId": AGENT, "ts": at(1), "kind": "user", "text": "@Ops can you file these?",
                "attachments": [{ "name": "invoice.pdf", "path": "attachments/m01/invoice.pdf", "mime": "application/pdf", "size": 52_000 }],
                "mentions": [peer] }),
        json!({ "id": "m02", "agentId": AGENT, "ts": at(2), "kind": "agent", "text": "Filing them now", "stopped": true }),
        json!({ "id": "m03", "agentId": AGENT, "ts": at(3), "kind": "sent_to_agent", "text": "File these", "peer": peer }),
        json!({ "id": "m04", "agentId": AGENT, "ts": at(4), "kind": "from_agent", "text": "Done", "peer": peer }),
        json!({ "id": "m05", "agentId": AGENT, "ts": at(5), "kind": "approval", "text": "",
                "approval": { "requestId": "q1", "title": "Run a command", "detail": "npm test", "status": "pending", "tool": "Bash",
                              "input": { "command": "npm test" }, "always": { "kind": "command_prefix", "value": "npm test", "label": "npm test" } } }),
        json!({ "id": "m06", "agentId": AGENT, "ts": at(6), "kind": "approval", "text": "",
                "approval": { "requestId": "q2", "title": "Fetch a page", "detail": "https://example.com", "status": "allowed", "tool": "WebFetch",
                              "input": { "url": "https://example.com" }, "always": { "kind": "domain", "value": "example.com", "label": "example.com" }, "alwaysAllowed": true } }),
        json!({ "id": "m07", "agentId": AGENT, "ts": at(7), "kind": "approval", "text": "",
                "approval": { "requestId": "q3", "title": "Delete Ops", "detail": "Ops and its chat", "status": "denied", "note": "Keep Ops" } }),
        json!({ "id": "m08", "agentId": AGENT, "ts": at(8), "kind": "approval", "text": "",
                "approval": { "requestId": "q4", "title": "Send an email", "detail": "to accounts@", "status": "expired", "tool": "mcp__gmail__send",
                              "always": { "kind": "tool", "value": "mcp__gmail__send", "label": "Send an email · Gmail" },
                              "setAside": "Set aside: this came from Chief of Staff checking in with every agent after the import. Nothing ran." } }),
        json!({ "id": "m09", "agentId": AGENT, "ts": at(9), "kind": "error", "text": "Claude Code is signed out.", "failure": { "kind": "signed_out" } }),
        json!({ "id": "m10", "agentId": AGENT, "ts": at(10), "kind": "error", "text": "Something broke.", "failure": { "kind": "other" } }),
        json!({ "id": "m11", "agentId": AGENT, "ts": at(11), "kind": "check_in", "text": "Check the invoices",
                "checkIn": { "dueAt": at(0), "late": true, "repeats": true, "manual": true, "found": "2 new GitHub mentions" } }),
        json!({ "id": "m12", "agentId": AGENT, "ts": at(12), "kind": "note", "text": "Allowed automatically: git status · Always allowed",
                "approval": { "requestId": "q5", "title": "Run a command", "detail": "git status", "status": "allowed",
                              "always": { "kind": "command", "value": "git status", "label": "git status" }, "alwaysAllowed": true } }),
        json!({ "id": "m13", "agentId": AGENT, "ts": at(13), "kind": "changes", "text": "",
                "changes": { "project": "/Users/julian/ShipStudio/site", "branch": "main", "from": "abc123", "to": "def456",
                             "files": [
                                 { "path": "src/a.ts", "status": "added", "added": 10 },
                                 { "path": "src/b.ts", "status": "modified", "added": 2, "removed": 1 },
                                 { "path": "src/c.ts", "status": "deleted", "removed": 7 }
                             ],
                             "fileCount": 3, "added": 12, "removed": 8,
                             "copy": { "id": "copy-1", "path": "/Users/julian/ShipStudio/.worktrees/site/finance-invoice-totals-ab12",
                                       "branch": "finance/invoice-totals-ab12" } } }),
        json!({ "id": "m14", "agentId": AGENT, "ts": at(14), "kind": "session", "text": "",
                "session": { "project": "/Users/julian/ShipStudio/site", "event": "started", "sessionId": "pty-1", "tab": 1, "cli": "claude" } }),
        json!({ "id": "m15", "agentId": AGENT, "ts": at(15), "kind": "session", "text": "Fix the header", "session": { "project": "/Users/julian/ShipStudio/site", "event": "sent" } }),
        json!({ "id": "m16", "agentId": AGENT, "ts": at(16), "kind": "session", "text": "Fixed", "session": { "project": "/Users/julian/ShipStudio/site", "event": "reply" } }),
        json!({ "id": "m17", "agentId": AGENT, "ts": at(17), "kind": "session", "text": "", "session": { "project": "/Users/julian/ShipStudio/site", "event": "screenshot" },
                "attachments": [{ "name": "Desktop.jpg", "path": "attachments/m17/Desktop.jpg", "mime": "image/jpeg", "size": 184_000 }] }),
        json!({ "id": "m18", "agentId": AGENT, "ts": at(18), "kind": "user", "text": "Here's the logo", "clientId": "c_8f2a1b",
                "attachments": [{ "name": "logo.png", "path": "attachments/m18/logo.png", "mime": "image/png", "size": 9_000 }] }),
        json!({ "id": "m19", "agentId": AGENT, "ts": at(19), "kind": "approval", "text": "",
                "approval": { "requestId": "q6", "title": "Do you want to make this edit to Header.tsx?",
                              "detail": "@@ -1,2 +1,2 @@\n-  padding: 8px;\n+  padding: 12px;", "status": "pending",
                              "prompt": { "kind": "permission", "project": "/Users/julian/ShipStudio/site", "sessionId": "pty-2", "tab": 2,
                                          "question": "Do you want to make this edit to Header.tsx?",
                                          "options": [
                                              { "label": "Yes", "keys": ["1"], "role": "allow" },
                                              { "label": "Yes, allow all edits during this session", "keys": ["2"], "role": "other" },
                                              { "label": "No, and tell Claude what to do differently", "keys": ["3"], "role": "deny" }
                                          ],
                                          "owner": { "id": "a2", "name": "Ops" }, "chats": ["a2", AGENT] } } }),
        json!({ "id": "m20", "agentId": AGENT, "ts": at(20), "kind": "approval", "text": "",
                "approval": { "requestId": "q7", "title": "Let Claude Code work in site?", "detail": "Claude Code asks once per folder.", "status": "allowed",
                              "prompt": { "kind": "trust", "project": "/Users/julian/ShipStudio/site", "sessionId": "pty-3", "tab": 3,
                                          "question": "Do you trust the files in this folder?",
                                          "options": [
                                              { "label": "Yes, proceed", "keys": ["1"], "role": "allow" },
                                              { "label": "No, exit", "keys": ["2"], "role": "deny" }
                                          ],
                                          "owner": { "id": AGENT, "name": "Finance" }, "chats": [AGENT] },
                              "choice": "Yes, proceed" } }),
        json!({ "id": "m21", "agentId": AGENT, "ts": at(21), "kind": "approval", "text": "",
                "approval": { "requestId": "q8", "title": "Bank login", "detail": "Download the statements", "status": "pending",
                              "secret": { "name": "Bank login", "purpose": "Download the statements", "kind": "password",
                                          "fields": [{ "label": "Username", "env": "BANK_USERNAME" }, { "label": "Password", "env": "BANK_PASSWORD" }],
                                          "reference": "secret:finance/bank_login" } } }),
        json!({ "id": "m22", "agentId": AGENT, "ts": at(22), "kind": "approval", "text": "",
                "approval": { "requestId": "q9", "title": "Stripe key", "detail": "Reconcile payouts", "status": "allowed",
                              "secret": { "name": "Stripe key", "purpose": "Reconcile payouts", "kind": "api_key",
                                          "fields": [{ "label": "API key", "env": "STRIPE_KEY" }], "reference": "secret:finance/stripe_key" } } }),
        json!({ "id": "m23", "agentId": AGENT, "ts": at(23), "kind": "approval", "text": "",
                "approval": { "requestId": "q10", "title": "Token", "detail": "Deploy", "status": "denied",
                              "secret": { "name": "Token", "purpose": "Deploy", "kind": "token",
                                          "fields": [{ "label": "Token", "env": "TOKEN" }], "reference": "secret:finance/token" } } }),
        json!({ "id": "m24", "agentId": AGENT, "ts": at(24), "kind": "approval", "text": "",
                "approval": { "requestId": "q11", "title": "Other", "detail": "Other", "status": "expired",
                              "secret": { "name": "Other", "purpose": "Other", "kind": "other",
                                          "fields": [{ "label": "Value", "env": "OTHER" }], "reference": "secret:finance/other" } } }),
        // A reply with the timeline of the turn it ended (`agents::work`): every step kind.
        json!({ "id": "m25", "agentId": AGENT, "ts": at(25), "kind": "agent", "text": "Fixed the header.",
                "work": { "startedAt": at(13), "endedAt": at(25), "stepCount": 17, "fileCount": 1, "files": ["Header.tsx"],
                          "steps": [
                              { "at": at(13), "kind": "plan", "label": "Updated its plan" },
                              { "at": at(14), "kind": "read", "label": "Read Header.tsx" },
                              { "at": at(14), "kind": "search", "label": "Searched for “padding”" },
                              { "at": at(15), "kind": "web", "label": "Searched the web for “header spacing”" },
                              { "at": at(15), "kind": "edit", "label": "Edited Header.tsx" },
                              { "at": at(16), "kind": "command", "label": "Ran npm test" },
                              { "at": at(17), "kind": "approval", "label": "You declined: Run a command", "outcome": "declined" },
                              { "at": at(17), "kind": "command", "label": "Asked to run rm — you declined", "outcome": "declined" },
                              { "at": at(17), "kind": "edit", "label": "Tried to edit Nav.tsx", "outcome": "failed" },
                              { "at": at(18), "kind": "message", "label": "Messaged Ops" },
                              { "at": at(19), "kind": "delegate", "label": "Worked on a sub-task: check the nav" },
                              { "at": at(20), "kind": "project", "label": "Worked in site" },
                              { "at": at(21), "kind": "screenshot", "label": "Took a screenshot of site",
                                "image": { "name": "Desktop.jpg", "path": "attachments/m17/Desktop.jpg", "mime": "image/jpeg", "size": 184_000 } },
                              { "at": at(22), "kind": "web", "label": "Browsed acme.com" },
                              { "at": at(22), "kind": "tool", "label": "Searched Google Drive" }
                          ] } }),
        // A result card (`share_result`), "Ask for changes" on it, and its
        // second version riding on the turn's change card.
        json!({ "id": "m26", "agentId": AGENT, "ts": at(26), "kind": "agent", "text": "One page with every October invoice, grouped by client.",
                "attachments": [{ "name": "october-invoices.pdf", "path": "attachments/m26/october-invoices.pdf", "mime": "application/pdf", "size": 48_211 }],
                "result": { "id": "res-oct", "version": 1, "title": "October invoice summary",
                            "summary": "One page with every October invoice, grouped by client.",
                            "items": [
                                { "kind": "file", "file": { "name": "october-invoices.pdf", "path": "attachments/m26/october-invoices.pdf", "mime": "application/pdf", "size": 48_211 }, "label": "Summary" },
                                { "kind": "link", "url": "https://docs.example.com/sheets/october", "label": "Source sheet" }
                            ],
                            "checked": ["Totals match the bank export"],
                            "notVerified": ["Two EUR invoices use today's rate, not the invoice date's"] } }),
        json!({ "id": "m27", "agentId": AGENT, "ts": at(27), "kind": "user", "text": "Use the rate on each invoice's date",
                "revises": { "id": "res-oct", "version": 1, "title": "October invoice summary" } }),
        json!({ "id": "m28", "agentId": AGENT, "ts": at(28), "kind": "changes", "text": "Changed 1 file in a copy of site",
                "changes": { "project": "/Users/julian/ShipStudio/site", "from": "abc123", "to": "fed321",
                             "files": [{ "path": "src/invoices.ts", "status": "modified", "added": 4, "removed": 2 }],
                             "fileCount": 1, "added": 4, "removed": 2,
                             "copy": { "id": "copy-1", "path": "/Users/julian/ShipStudio/.worktrees/site/finance-invoice-totals-ab12",
                                       "branch": "finance/invoice-totals-ab12" } },
                "attachments": [
                    { "name": "before.png", "path": "attachments/m28/before.png", "mime": "image/png", "size": 9_000 },
                    { "name": "after.png", "path": "attachments/m28/after.png", "mime": "image/png", "size": 9_100 }
                ],
                "result": { "id": "res-oct", "version": 2, "title": "October invoice summary",
                            "summary": "EUR invoices now use the rate on each invoice's date.",
                            "items": [
                                { "kind": "file", "file": { "name": "before.png", "path": "attachments/m28/before.png", "mime": "image/png", "size": 9_000 }, "role": "before" },
                                { "kind": "file", "file": { "name": "after.png", "path": "attachments/m28/after.png", "mime": "image/png", "size": 9_100 }, "role": "after" }
                            ],
                            "checked": ["Recomputed both EUR totals"],
                            "changes": "EUR invoices use the rate on each invoice's date" } }),
    ];
    list.into_iter().map(|m| round_trip(m, &[])).collect()
}

/// A Mac status with every optional field set.
pub fn mac_status() -> MacStatus {
    MacStatus {
        name: "Julian’s MacBook Pro".into(),
        computer: crate::computer::HOST,
        app_version: "1.7.0".into(),
        power: PowerInfo {
            keep_awake: true,
            lid_closed_mode: Known::No,
            on_battery: Known::Yes,
            battery_percent: Some(64),
        },
        claude: ClaudeInfo {
            installed: true,
            signed_in: Known::Unknown,
            version: Some("2.1.0".into()),
        },
        routes: routes(),
    }
}

/// Both kinds of route, the LAN one with its certificate pin.
pub fn routes() -> Vec<Route> {
    vec![
        Route {
            kind: RouteKind::Tailscale,
            url: "https://julians-macbook-pro.tail1234.ts.net:47443".into(),
            pin: None,
        },
        Route {
            kind: RouteKind::Lan,
            url: "https://192.168.1.20:47444".into(),
            pin: Some("q2v0bQyR3m8b0f4Jc1lT8wq9s1nC3kq8H1cX0p9yQ2A".into()),
        },
    ]
}

/// A turn's timeline as it rides on a working status: the newest steps,
/// counts, and what the running call is doing.
pub fn live_work() -> crate::agents::work::TurnWork {
    use crate::agents::work::{LiveCall, Slow, StepKind, StepOutcome, TurnWork, WorkStep};
    TurnWork {
        started_at: 1_762_290_000_000,
        ended_at: None,
        handed: Vec::new(),
        heard: Vec::new(),
        step_count: 3,
        steps: vec![
            WorkStep {
                at: 1_762_290_010_000,
                kind: StepKind::Read,
                label: "Read App.tsx".into(),
                outcome: None,
                image: None,
                ended_at: Some(1_762_290_011_000),
                ..WorkStep::blank()
            },
            WorkStep {
                at: 1_762_290_020_000,
                kind: StepKind::Edit,
                label: "Tried to edit App.tsx".into(),
                outcome: Some(StepOutcome::Failed),
                image: None,
                ..WorkStep::blank()
            },
            WorkStep {
                at: 1_762_290_030_000,
                kind: StepKind::Command,
                label: "Ran the tests".into(),
                outcome: None,
                image: None,
                ended_at: Some(1_762_290_402_000),
                summary: Some("42 passed, 3 failed".into()),
                output: vec!["Tests: 3 failed, 42 passed, 45 total".into()],
                has_exact: false,
            },
        ],
        files: Vec::new(),
        file_count: 0,
        doing: Some("Running the Cypress tests".into()),
        current: Some(LiveCall {
            kind: StepKind::Command,
            label: "Running the Cypress tests".into(),
            started_at: 1_762_290_410_000,
            slow: Some(Slow::Tests),
            output: vec!["  ✓ renders the pricing page (812ms)".into()],
            streams: true,
            busy: Some(true),
            can_stop: true,
            chrome: false,
            locked: false,
        }),
        last_sign_at: Some(1_762_290_500_000),
        quiet_since: Some(1_762_290_420_000),
        project: None,
        own_browser: false,
        steps_omitted: false,
        frames_folded: 0,
        engine: None,
        account: None,
        model: None,
    }
}

/// The overview the desktop would send, live status and all, as the phone gets it.
pub fn overview() -> Value {
    let status = crate::agents::runner::Status {
        state: "waiting",
        activity: Some("Running npm test".into()),
        since: Some(1_762_290_000_000),
        // The overview never carries a timeline to the phone (`phone_overview`).
        work: Some(live_work()),
        room: None,
    };
    let view = crate::commands::agents::AgentView {
        agent: stored_agent(),
        status,
        home: "/Users/julian/Library/Application Support/ShipStudio/agents/a1".into(),
        tasks: None,
        takeover: None,
        // Its own level, above the team's Go hard.
        independence: Some(crate::agents::independence::Level::FullSend),
        ran_on: Some(crate::commands::agents::RanOn {
            id: "a1work".into(),
            name: "Work".into(),
        }),
        starters: vec![
            crate::agents::starters::Starter {
                text: "Help me connect Gmail".into(),
                connect: Some("Gmail".into()),
            },
            crate::agents::starters::Starter {
                text: "Plan my week".into(),
                connect: None,
            },
        ],
    };
    super::wire::phone_overview(
        serde_json::to_value(crate::commands::agents::AgentsOverview {
            agents: vec![view],
            engine_ready: true,
            engines: engines(),
            defaults: defaults(),
            independence: crate::agents::independence::Level::GoHard,
            import_choice: crate::agents::import_choice::Choice::Undecided,
            hour24: false,
            folders: Default::default(),
        })
        .unwrap(),
    )
}

/// New agents' defaults: Codex chosen, but signed out (see [`engines`]), so
/// they start on Claude Code, on the model chosen for it.
pub fn defaults() -> crate::agents::defaults::View {
    use crate::agents::defaults::{view_of, Saved};
    use crate::agents::engine::Engine;
    view_of(
        &Saved {
            engine: Some(Engine::Codex),
            claude_model: Some("opus".into()),
            codex_model: Some("gpt-5-codex".into()),
            opencode_model: None,
        },
        &engines(),
    )
}

/// Both engines: Claude Code ready, Codex installed but signed out.
pub fn engines() -> Vec<crate::agents::engine::EngineInfo> {
    use crate::agents::engine::{Engine, EngineInfo, ModelChoice};
    let model = |value: &str, label: &str| ModelChoice {
        value: value.into(),
        label: label.into(),
    };
    vec![
        EngineInfo {
            id: Engine::Claude,
            label: "Claude Code",
            installed: true,
            signed_in: true,
            asks: true,
            models: vec![model("opus", "Opus"), model("sonnet", "Sonnet")],
        },
        EngineInfo {
            id: Engine::Codex,
            label: "Codex",
            installed: true,
            signed_in: false,
            asks: true,
            models: vec![model("gpt-5-codex", "GPT-5 Codex")],
        },
    ]
}

/// The memory the stub agent keeps: its own, then an imported group.
pub fn memory_entries() -> Vec<crate::agents::memory::Entry> {
    use crate::agents::memory::Entry;
    vec![
        Entry {
            text: "Invoices go to accounts@example.com".into(),
            group: None,
        },
        Entry {
            text: "VAT is filed quarterly".into(),
            group: None,
        },
        Entry {
            text: "Prefers short summaries".into(),
            group: Some("Imported from Grok Bot".into()),
        },
    ]
}

/// What `projects.list` answers with: one project, one tab waiting on the
/// user and one working.
pub fn projects() -> Vec<crate::remote_access::tools::ProjectView> {
    use crate::remote_access::tools::{option_views, ProjectView, QuestionView, SessionView};
    vec![ProjectView {
        path: "/Users/julian/ShipStudio/site".into(),
        name: "site".into(),
        branch: Some("main".into()),
        dirty_files: 3,
        sessions: vec![
            SessionView {
                session_id: "pty-2".into(),
                tab: 2,
                cli: Some("claude".into()),
                state: "needs_decision",
                activity: None,
                question: Some(QuestionView {
                    question: "Do you want to proceed?".into(),
                    action: Some("Bash(npm install)".into()),
                    options: option_views(&[
                        "1. Yes".into(),
                        "2. Yes, and don't ask again for npm install".into(),
                        "3. No".into(),
                    ]),
                }),
                last_output_at: 1_762_290_000_000,
            },
            SessionView {
                session_id: "pty-1".into(),
                tab: 1,
                cli: Some("codex".into()),
                state: "working",
                activity: Some("Editing Header.tsx".into()),
                question: None,
                last_output_at: 1_762_290_000_000,
            },
        ],
    }]
}

pub fn session_screen() -> crate::remote_access::tools::ScreenView {
    crate::remote_access::tools::ScreenView {
        session: projects()[0].sessions[1].clone(),
        screen: "> Fix the header\n\n⏺ Editing Header.tsx".into(),
        reply: Some("Fixed the header's spacing.".into()),
        sent: Some(crate::remote_access::tools::SentView {
            text: "Fix the header".into(),
            at: 1_700_000_000_000,
            by_agent: false,
        }),
    }
}

pub struct Stub {
    companion: OnceLock<Weak<Companion>>,
    /// The stub agent's home, where sends save attachments.
    pub home: tempfile::TempDir,
    pub messages: Mutex<Vec<AgentMessage>>,
    pub sends: AtomicUsize,
    pub audit: Mutex<Vec<(String, String, String, bool)>>,
    pub focus: Mutex<Vec<(String, Option<String>)>>,
    pub answers: Mutex<Vec<ApprovalAnswer>>,
    pub toggles: Mutex<Vec<(String, AgentToggles)>>,
    /// Agents created from the phone, as the router handed them over.
    pub created: Mutex<Vec<PhoneNewAgent>>,
    /// Changes to new agents' defaults, as the router handed them over.
    pub defaults: Mutex<Vec<crate::agents::defaults::Change>>,
    pub independence: Mutex<Vec<crate::agents::independence::Level>>,
    /// `agents.setAgentIndependence` calls: (agent, its own level or the team's).
    pub agent_levels: Mutex<Vec<(String, Option<crate::agents::independence::Level>)>>,
    pub import_choices: Mutex<Vec<crate::agents::import_choice::Choice>>,
    pub admins: Mutex<Vec<(String, bool)>>,
    /// `agents.accounts.use` / `.reorder` calls: (engine, ids in order).
    pub account_orders: Mutex<Vec<(String, Vec<String>)>>,
    /// Usage changes from the phone: "mode save", "add <text>", "spend".
    pub usage_changes: Mutex<Vec<String>>,
    /// Agents started fresh, by id.
    pub fresh: Mutex<Vec<String>>,
    /// The agent's conversations: (id, title), the first first; and the current one.
    pub conversations: Mutex<(Vec<(String, String)>, String)>,
    /// Rewinds, as (conversation, the message gone back to before).
    pub rewinds: Mutex<Vec<(String, String)>>,
    /// Forks, as (the fork's id, where it came from, before which message).
    pub forks: Mutex<Vec<(String, String, String)>>,
    /// Routine id → the conversation it runs in, for routines not in the first.
    pub routine_places: Mutex<Vec<(String, String)>>,
    /// The conversation "c2"'s page: whether it is pinned (it has two versions).
    pub page_pinned: Mutex<bool>,
    /// What reached a session: `(session id, text or "key:<key>")`.
    pub typed: Mutex<Vec<(String, String)>>,
    /// Permission rules revoked, by id.
    pub revoked: Mutex<Vec<String>>,
    pub narrowed: Mutex<Vec<Value>>,
    /// Login card calls, as "start <request> <option>", "cancel <request>"…
    pub logins: Mutex<Vec<String>>,
    /// "keep <copy>" / "discard <copy>", in order.
    pub copies: Mutex<Vec<String>>,
    /// Secure input cards saved (the values are not kept).
    pub secrets_saved: AtomicUsize,
    /// `memorySuggest("slow")` calls that ran to the end.
    pub slow_done: AtomicUsize,
    /// What `serve_hosts` answers: the Tailscale route's host by default.
    pub hosts: Mutex<Vec<String>>,
    /// "Setting up your team" calls, as the router handed them over.
    pub team_setup: Mutex<Vec<super::router::TeamSetupAction>>,
    /// Milliseconds `overview`, `projects` and `mac_status` block their
    /// thread for before answering, as a held store lock or a hung probe does.
    pub stall_ms: AtomicU64,
    /// `dictation.transcribe` calls: (how many samples, agent, room).
    pub transcribed: Mutex<Vec<(usize, Option<String>, Option<String>)>>,
    /// The dictation words list `dictation.words` shows.
    pub words: Mutex<crate::voice::words::Store>,
    /// The speech model isn't here yet: `transcribe` answers `preparing`.
    pub model_missing: AtomicBool,
}

impl Stub {
    /// Block this thread for `stall_ms`, as a std lock wait does.
    fn stall(&self) {
        let ms = self.stall_ms.load(Ordering::SeqCst);
        if ms > 0 {
            std::thread::sleep(std::time::Duration::from_millis(ms));
        }
    }

    /// The stub's conversations, as the desk's `agents_conversations` serializes them.
    /// "c2"'s page, made by the real `page::apply`: a tracker at v2.
    fn page_file(&self) -> crate::agents::page::PageFile {
        use crate::agents::page;
        let v1 = page::parse(&json!({
            "title": "Launch plan",
            "blocks": [
                { "id": "status", "kind": "metrics", "items": [{ "label": "Days to launch", "value": 12 }, { "label": "Open tasks", "value": 5, "delta": -3, "good": "down", "vs": "vs Monday" }] },
                { "id": "tasks", "kind": "checklist", "title": "This week", "items": [{ "text": "Press kit", "done": true }, { "text": "Pricing page", "done": false, "note": "Waiting on copy" }] }
            ],
            "note": "Started the plan"
        }))
        .unwrap();
        let first = page::apply(None, "c2", &v1, 1_762_280_000_000, false)
            .unwrap()
            .unwrap();
        let v2 = page::parse(&json!({
            "blocks": [
                { "id": "tasks", "kind": "checklist", "title": "This week", "items": [{ "text": "Press kit", "done": true }, { "text": "Pricing page", "done": true }] },
                { "id": "links", "kind": "links", "items": [{ "url": "https://example.com/launch", "label": "Launch doc" }] }
            ],
            "note": "Pricing page is done"
        }))
        .unwrap();
        let mut file = page::apply(Some(&first), "c2", &v2, 1_762_290_000_000, true)
            .unwrap()
            .unwrap();
        file.pinned = *self.page_pinned.lock().unwrap();
        file
    }

    fn page_for(
        &self,
        agent_id: &str,
        conversation: Option<&str>,
    ) -> Result<Option<crate::agents::page::PageFile>, CommandError> {
        if agent_id != AGENT {
            return Err(CommandError::expected("No such agent."));
        }
        let at = conversation
            .map(str::to_string)
            .unwrap_or_else(|| self.conversations.lock().unwrap().1.clone());
        Ok((at == "c2").then(|| self.page_file()))
    }

    fn conversation_list(&self) -> Value {
        use crate::agents::conversations::{ConversationView, Conversations};
        let (items, current) = self.conversations.lock().unwrap().clone();
        let rewinds = self.rewinds.lock().unwrap().clone();
        let forks = self.forks.lock().unwrap().clone();
        let n = items.len() as i64;
        let views = items
            .iter()
            .enumerate()
            .rev()
            .map(|(i, (id, title))| ConversationView {
                id: id.clone(),
                title: title.clone(),
                named: i == 1,
                project: None,
                created_at: 1_762_200_000_000 + i as i64 * 1000,
                last_activity_at: 1_762_290_000_000 + i as i64 * 1000,
                preview: (i > 0 || n == 1).then(|| "On it".to_string()),
                current: *id == current,
                loaded: i + 1 == items.len(),
                waiting: u32::from(i == 0),
                context: (i == 0).then(|| crate::agents::context::ContextFill {
                    used: 64_000,
                    window: 200_000,
                    at: 1_762_290_000_000,
                    model: Some("claude-opus-5-5".into()),
                }),
                rewinds: rewinds
                    .iter()
                    .enumerate()
                    .filter(|(_, (c, _))| c == id)
                    .map(|(k, (_, at))| crate::agents::conversations::Rewind {
                        id: format!("r{k}"),
                        at: at.clone(),
                        ts: 1_762_290_100_000,
                        ids: vec![at.clone(), format!("{at}-reply")],
                    })
                    .collect(),
                forked_from: forks.iter().find(|(f, _, _)| f == id).map(|(_, from, m)| {
                    crate::agents::conversations::ForkedFromView {
                        conversation: from.clone(),
                        message: m.clone(),
                        title: items
                            .iter()
                            .find(|(c, _)| c == from)
                            .map(|(_, t)| t.clone())
                            .unwrap_or_default(),
                    }
                }),
            })
            .collect();
        serde_json::to_value(Conversations {
            agent_id: AGENT.into(),
            current,
            items: views,
            routines: self
                .routine_places
                .lock()
                .unwrap()
                .iter()
                .cloned()
                .collect(),
        })
        .unwrap()
    }
}

/// The host the stub Mac serves on (its Tailscale route's).
pub const HOST: &str = "julians-macbook-pro.tail1234.ts.net";

impl Stub {
    pub fn companion() -> (Arc<Companion>, Arc<Stub>) {
        Self::companion_with(Registry::in_memory(), "epoch-test")
    }

    pub fn companion_with(registry: Registry, epoch: &str) -> (Arc<Companion>, Arc<Stub>) {
        let stub = Arc::new(Stub {
            companion: OnceLock::new(),
            home: tempfile::tempdir().expect("a temp home"),
            messages: Mutex::new(messages()),
            sends: AtomicUsize::new(0),
            audit: Mutex::new(Vec::new()),
            focus: Mutex::new(Vec::new()),
            answers: Mutex::new(Vec::new()),
            toggles: Mutex::new(Vec::new()),
            created: Mutex::new(Vec::new()),
            defaults: Mutex::new(Vec::new()),
            independence: Mutex::new(Vec::new()),
            agent_levels: Mutex::new(Vec::new()),
            import_choices: Mutex::new(Vec::new()),
            admins: Mutex::new(Vec::new()),
            account_orders: Mutex::new(Vec::new()),
            usage_changes: Mutex::new(Vec::new()),
            fresh: Mutex::new(Vec::new()),
            rewinds: Mutex::new(Vec::new()),
            forks: Mutex::new(Vec::new()),
            conversations: Mutex::new((
                vec![
                    ("first".into(), "Fix the login page".into()),
                    ("c2".into(), "Plan the launch".into()),
                ],
                "c2".into(),
            )),
            routine_places: Mutex::new(vec![("ci_1".into(), "c2".into())]),
            page_pinned: Mutex::new(true),
            typed: Mutex::new(Vec::new()),
            revoked: Mutex::new(Vec::new()),
            narrowed: Mutex::new(Vec::new()),
            logins: Mutex::new(Vec::new()),
            copies: Mutex::new(Vec::new()),
            secrets_saved: AtomicUsize::new(0),
            slow_done: AtomicUsize::new(0),
            hosts: Mutex::new(vec![HOST.into()]),
            team_setup: Mutex::new(Vec::new()),
            stall_ms: AtomicU64::new(0),
            transcribed: Mutex::new(Vec::new()),
            words: Mutex::new(Default::default()),
            model_missing: AtomicBool::new(false),
        });
        let c = Arc::new(Companion::with_epoch(registry, stub.clone(), epoch.into()));
        let _ = stub.companion.set(Arc::downgrade(&c));
        (c, stub)
    }

    fn hub(&self) -> Arc<Companion> {
        self.companion
            .get()
            .and_then(Weak::upgrade)
            .expect("companion alive")
    }

    pub fn audited(&self) -> Vec<(String, String, String, bool)> {
        self.audit.lock().unwrap().clone()
    }
}

/// "Setting up your team" as the Mac answers it: every step, every kind of
/// item, every state.
pub fn team_setup_fixture() -> crate::agents::team_setup::SetupView {
    use crate::agents::team_setup::*;
    let hello = |id: &str, name: &str, color: &str, state| HelloItem {
        agent_id: id.into(),
        agent_name: name.into(),
        color: color.into(),
        state,
    };
    let step = |id, state| StepView {
        id,
        state,
        logins: Vec::new(),
        later: Vec::new(),
        check: None,
        routines: Vec::new(),
        gaps: Vec::new(),
        agents: Vec::new(),
    };
    let mut logins = step(StepId::Logins, StepState::Open);
    logins.logins = vec![LoginItem {
        agent_id: AGENT.into(),
        agent_name: "Finance".into(),
        request_id: "s1".into(),
        name: "wise".into(),
        purpose: "Read balances and pay invoices".into(),
        title: "Wise".into(),
        group: "wise".into(),
        family: None,
        kind: crate::agents::team_setup::LoginKind::Secret,
        account: None,
    }];
    {
        use crate::agents::access_check::{CheckView, Checked, LaterGroup, LaterState};
        let row = |key: &str, title: &str, state: LaterState, action: Option<&str>, key_only| {
            LaterGroup {
                key: key.into(),
                service: if key.starts_with("other:") {
                    "other".into()
                } else {
                    key.into()
                },
                title: title.into(),
                agents: vec!["Finance".into(), "Ops".into()],
                agent_ids: vec![AGENT.into(), "a2".into()],
                state,
                action: action.map(str::to_string),
                key_only,
            }
        };
        logins.later = vec![
            row(
                "figma",
                "Figma",
                LaterState::Reachable {
                    via: "your browser, signed in on www.figma.com".into(),
                },
                Some("Connect Figma"),
                false,
            ),
            row(
                "linkedin",
                "LinkedIn",
                LaterState::Open,
                Some("Use my browser"),
                false,
            ),
            row(
                "other:bankline",
                "Bankline",
                LaterState::Open,
                Some("Add a key for Bankline"),
                true,
            ),
            row(
                "notion",
                "Notion",
                LaterState::NotNeeded,
                Some("Connect Notion"),
                false,
            ),
            row(
                "gmail",
                "Gmail",
                LaterState::Asked {
                    agent_id: AGENT.into(),
                    request_id: "q9".into(),
                },
                Some("Connect Gmail"),
                false,
            ),
        ];
        logins.check = Some(CheckView {
            running: false,
            total: 5,
            checked: vec![
                Checked {
                    title: "Figma".into(),
                    reached: true,
                },
                Checked {
                    title: "LinkedIn".into(),
                    reached: false,
                },
            ],
            browser: true,
            finished_at: Some(1_762_290_000_000),
        });
    }
    let mut routines = step(StepId::Routines, StepState::Skipped);
    routines.routines = vec![RoutineItem {
        agent_id: "a2".into(),
        agent_name: "Ops".into(),
        check_in_id: "c1".into(),
        when: "Every weekday at 09:00".into(),
        what: "Check for new invoices".into(),
        on: false,
    }];
    let mut missing = step(StepId::Missing, StepState::Done);
    missing.gaps = vec![GapGroup {
        agent_id: AGENT.into(),
        agent_name: "Finance".into(),
        lines: vec![
            "When an invoice email arrives: file it (ask me to set this up here once I'm in)"
                .into(),
        ],
    }];
    let mut hi = step(StepId::Hello, StepState::Open);
    hi.agents = vec![
        hello(AGENT, "Finance", "green", HelloState::Quiet),
        hello("a2", "Ops", "blue", HelloState::Working),
        hello("a3", "Designer", "pink", HelloState::SaidHi),
    ];
    SetupView {
        id: "setup1".into(),
        source: "Grok".into(),
        posted_at: 1_700_000_000_000,
        steps: vec![logins, routines, missing, hi],
        done: 2,
        total: 4,
        current: Some(StepId::Logins),
        complete: false,
        agents: 3,
        set_aside: 2,
        dismissed: false,
    }
}

/// `agents.import.status` as the Mac answers it, with `talk` as given.
pub fn import_status_fixture(armed: bool, talk: Option<Value>) -> Value {
    serde_json::json!({
        "remoteAccess": { "enabled": true, "funnelOn": true, "everConnected": true },
        "armed": armed,
        "talk": talk,
        "prompt": crate::agents::import::import_prompt("Chief of Staff"),
        "chiefId": "chief",
    })
}

fn status(state: &'static str) -> Value {
    serde_json::to_value(crate::agents::runner::Status {
        state,
        activity: (state == "working").then(|| "Thinking".to_string()),
        since: None,
        work: None,
        room: None,
    })
    .unwrap()
}

#[async_trait]
impl Backend for Stub {
    fn serve_hosts(&self) -> Vec<String> {
        self.hosts.lock().unwrap().clone()
    }

    async fn overview(&self) -> Result<Value, CommandError> {
        self.stall();
        Ok(overview())
    }

    async fn messages(
        &self,
        agent_id: &str,
        limit: usize,
        before: Option<&str>,
        conversation: Option<&str>,
    ) -> Result<(Vec<Value>, bool), CommandError> {
        if agent_id != AGENT {
            return Err(CommandError::expected("No such agent."));
        }
        let mut all = self.messages.lock().unwrap().clone();
        if let Some(c) = conversation {
            all.retain(|m| crate::agents::conversations::of(m) == c);
        }
        let end = before
            .and_then(|id| all.iter().position(|m| m.id == id))
            .unwrap_or(all.len());
        let start = end.saturating_sub(limit);
        let page = all[start..end]
            .iter()
            .map(|m| serde_json::to_value(m).unwrap())
            .collect();
        Ok((page, start > 0))
    }

    async fn send(
        &self,
        agent_id: &str,
        text: String,
        extras: SendExtras,
    ) -> Result<Value, CommandError> {
        use crate::agents::store::MessageKind;
        let n = self.sends.fetch_add(1, Ordering::SeqCst) + 1;
        let c = self.hub();
        let mut mine = crate::agents::runner::new_message(agent_id, MessageKind::User, text);
        mine.id = format!("u{n}");
        mine.client_id = extras.client_id;
        mine.conversation = extras.conversation;
        // The desk's own save: limits, names and all.
        mine.attachments = crate::agents::attachments::save(
            self.home.path(),
            &mine.id,
            extras
                .attachments
                .into_iter()
                .map(|a| crate::agents::attachments::OutgoingAttachment {
                    name: a.name,
                    path: Some(a.path.display().to_string()),
                    data: None,
                    role: a.role,
                    duration_ms: a.duration_ms,
                })
                .collect(),
        )?;
        let mine_json = serde_json::to_value(&mine).unwrap();
        c.hub.publish(Event::Message {
            message: mine_json.clone(),
        });
        c.hub.publish(Event::Status {
            agent_id: agent_id.into(),
            status: status("working"),
        });
        c.hub.draft(agent_id.into(), format!("r{n}"), "Hel".into());
        let mut reply = crate::agents::runner::new_message(agent_id, MessageKind::Agent, "Hello");
        reply.id = format!("r{n}");
        c.hub.publish(Event::Message {
            message: serde_json::to_value(&reply).unwrap(),
        });
        c.hub.publish(Event::Status {
            agent_id: agent_id.into(),
            status: status("idle"),
        });
        self.messages.lock().unwrap().extend([mine, reply]);
        Ok(mine_json)
    }

    async fn stop(&self, _agent_id: &str) -> Result<bool, CommandError> {
        Ok(false)
    }

    async fn interrupt(&self, _agent_id: &str) -> Result<bool, CommandError> {
        Ok(false)
    }

    async fn stop_step(&self, _agent_id: &str) -> Result<String, CommandError> {
        Ok("Stopped that step. It carries on from there.".into())
    }

    async fn decision_later(&self, _agent_id: &str, _card: &str) -> Result<bool, CommandError> {
        Ok(true)
    }

    async fn check_on(&self, _agent_id: &str) -> Result<String, CommandError> {
        Ok("Still going: running the Cypress tests is busy right now.".into())
    }

    async fn answer_approval(&self, answer: ApprovalAnswer) -> Result<(), CommandError> {
        self.answers.lock().unwrap().push(answer);
        Ok(())
    }

    async fn save_secret(
        &self,
        agent_id: &str,
        request_id: &str,
        values: Vec<String>,
    ) -> Result<Value, CommandError> {
        if agent_id != AGENT {
            return Err(CommandError::expected("No such agent."));
        }
        let card = self
            .messages
            .lock()
            .unwrap()
            .iter()
            .find_map(|m| {
                m.approval
                    .as_ref()
                    .filter(|a| a.request_id == request_id)
                    .and_then(|a| a.secret.clone())
            })
            .ok_or_else(|| CommandError::expected("That card isn't asking for a secret."))?;
        if values.len() != card.fields.len() || values.iter().any(|v| v.trim().is_empty()) {
            return Err(CommandError::expected("Fill in every field."));
        }
        // Counted, never kept: the test asserts no value lands anywhere.
        self.secrets_saved.fetch_add(1, Ordering::SeqCst);
        Ok(serde_json::to_value(&stored_agent().secrets[0]).unwrap())
    }

    async fn memory(&self, agent_id: &str) -> Result<Value, CommandError> {
        if agent_id != AGENT {
            return Err(CommandError::expected("No such agent."));
        }
        Ok(serde_json::to_value(crate::agents::memory::View {
            entries: memory_entries(),
            removed: None,
        })
        .unwrap())
    }

    async fn memory_change(&self, agent_id: &str, change: Value) -> Result<Value, CommandError> {
        if agent_id != AGENT {
            return Err(CommandError::expected("No such agent."));
        }
        let mut entries = memory_entries();
        let mut removed = None;
        match change["op"].as_str() {
            Some("add") => entries.push(crate::agents::memory::Entry {
                text: change["text"].as_str().unwrap_or("").into(),
                group: None,
            }),
            Some("delete") => {
                let i = change["index"].as_u64().unwrap_or(0) as usize;
                if i < entries.len() {
                    removed = Some(format!("- {}", entries.remove(i).text));
                }
            }
            _ => {}
        }
        Ok(serde_json::to_value(crate::agents::memory::View { entries, removed }).unwrap())
    }

    async fn memory_suggest(&self, text: String) -> Result<String, CommandError> {
        // "slow": a long-running request, for what a revoke does to work in flight.
        if text == "slow" {
            tokio::time::sleep(std::time::Duration::from_secs(2)).await;
            self.slow_done
                .fetch_add(1, std::sync::atomic::Ordering::SeqCst);
        }
        Ok(text
            .lines()
            .next()
            .unwrap_or("")
            .chars()
            .take(120)
            .collect())
    }

    async fn focus(&self, label: &str, agent_id: Option<String>) -> Result<(), CommandError> {
        self.focus.lock().unwrap().push((label.into(), agent_id));
        Ok(())
    }

    async fn rooms(&self) -> Result<Value, CommandError> {
        Ok(serde_json::to_value(vec![room()]).unwrap())
    }

    async fn room_messages(
        &self,
        room_id: &str,
        limit: usize,
        before: Option<&str>,
    ) -> Result<(Vec<Value>, bool), CommandError> {
        if room_id != ROOM {
            return Err(CommandError::expected("That room no longer exists."));
        }
        let all = room_messages();
        let end = before
            .and_then(|id| all.iter().position(|m| m.id == id))
            .unwrap_or(all.len());
        let start = end.saturating_sub(limit);
        let page = all[start..end]
            .iter()
            .map(|m| serde_json::to_value(m).unwrap())
            .collect();
        Ok((page, start > 0))
    }

    async fn room_send(
        &self,
        room_id: &str,
        text: String,
        send: RoomSend,
    ) -> Result<Value, CommandError> {
        use crate::agents::store::{AgentRef, MessageKind};
        if room_id != ROOM {
            return Err(CommandError::expected("That room no longer exists."));
        }
        // The desk's own routing: named members, everyone, else the lead (none here).
        let r = room();
        let asked = crate::agents::rooms::resolve(&r.room, &send.mentions, send.everyone).map_err(
            |_| {
                crate::agents::err_invalid(
                    "mentions",
                    "Who should answer? Mention someone, or @everyone.",
                )
            },
        )?;
        let n = self.sends.fetch_add(1, Ordering::SeqCst) + 1;
        let mut mine = crate::agents::runner::new_message("", MessageKind::User, text);
        mine.id = format!("ru{n}");
        // A fixed time, so the fixture it becomes never changes.
        mine.ts = 1_762_290_006_000;
        mine.room = Some(ROOM.into());
        mine.client_id = send.client_id;
        mine.mentions = asked
            .iter()
            .map(|id| AgentRef {
                id: id.clone(),
                name: if id == AGENT {
                    "Finance".into()
                } else {
                    "Ops".into()
                },
            })
            .collect();
        let message = serde_json::to_value(&mine).unwrap();
        self.hub().hub.publish(Event::Message {
            message: message.clone(),
        });
        Ok(serde_json::json!({ "message": message, "asked": mine.mentions }))
    }

    async fn room_focus(&self, label: &str, room_id: Option<String>) -> Result<(), CommandError> {
        self.focus
            .lock()
            .unwrap()
            .push((label.into(), room_id.map(|id| format!("room:{id}"))));
        Ok(())
    }

    async fn mark_unread(&self, _agent_id: &str) -> Result<(), CommandError> {
        Ok(())
    }

    async fn conversations(&self, agent_id: &str) -> Result<Value, CommandError> {
        if agent_id != AGENT {
            return Err(CommandError::expected("No such agent."));
        }
        Ok(self.conversation_list())
    }

    async fn conversation_new(&self, agent_id: &str) -> Result<Value, CommandError> {
        self.conversations(agent_id).await?;
        {
            let mut list = self.conversations.lock().unwrap();
            let id = format!("c{}", list.0.len() + 1);
            list.0.push((id.clone(), String::new()));
            list.1 = id;
        }
        Ok(self.conversation_list())
    }

    async fn conversation_select(&self, agent_id: &str, id: &str) -> Result<Value, CommandError> {
        self.conversations(agent_id).await?;
        {
            let mut list = self.conversations.lock().unwrap();
            if !list.0.iter().any(|(c, _)| c == id) {
                return Err(CommandError::expected(
                    "That conversation isn't there any more.",
                ));
            }
            list.1 = id.to_string();
        }
        Ok(self.conversation_list())
    }

    async fn conversation_rename(
        &self,
        agent_id: &str,
        id: &str,
        title: String,
    ) -> Result<Value, CommandError> {
        self.conversations(agent_id).await?;
        {
            let mut list = self.conversations.lock().unwrap();
            let Some(item) = list.0.iter_mut().find(|(c, _)| c == id) else {
                return Err(CommandError::expected(
                    "That conversation isn't there any more.",
                ));
            };
            item.1 = title;
        }
        Ok(self.conversation_list())
    }

    async fn page(
        &self,
        agent_id: &str,
        conversation: Option<&str>,
    ) -> Result<Value, CommandError> {
        let file = self.page_for(agent_id, conversation)?;
        Ok(
            serde_json::to_value(file.and_then(|f| crate::agents::page::view(agent_id, &f)))
                .unwrap(),
        )
    }

    async fn page_version(
        &self,
        agent_id: &str,
        conversation: Option<&str>,
        version: u32,
    ) -> Result<Value, CommandError> {
        let file = self.page_for(agent_id, conversation)?;
        let found = file.and_then(|f| {
            f.versions
                .iter()
                .find(|v| v.version == version)
                .map(crate::agents::page::view_of)
        });
        Ok(serde_json::to_value(found).unwrap())
    }

    async fn page_pin(
        &self,
        agent_id: &str,
        conversation: Option<&str>,
        pinned: bool,
    ) -> Result<Value, CommandError> {
        if self.page_for(agent_id, conversation)?.is_some() {
            *self.page_pinned.lock().unwrap() = pinned;
        }
        self.page(agent_id, conversation).await
    }

    async fn conversation_rewind(
        &self,
        agent_id: &str,
        id: &str,
        message_id: &str,
    ) -> Result<Value, CommandError> {
        self.conversations(agent_id).await?;
        if !self
            .conversations
            .lock()
            .unwrap()
            .0
            .iter()
            .any(|(c, _)| c == id)
        {
            return Err(CommandError::expected(
                "That conversation isn't there any more.",
            ));
        }
        self.rewinds
            .lock()
            .unwrap()
            .push((id.to_string(), message_id.to_string()));
        Ok(self.conversation_list())
    }

    async fn conversation_fork(
        &self,
        agent_id: &str,
        id: &str,
        message_id: &str,
    ) -> Result<Value, CommandError> {
        self.conversations(agent_id).await?;
        {
            let mut list = self.conversations.lock().unwrap();
            let Some(title) = list.0.iter().find(|(c, _)| c == id).map(|(_, t)| t.clone()) else {
                return Err(CommandError::expected(
                    "That conversation isn't there any more.",
                ));
            };
            let fork = format!("c{}", list.0.len() + 1);
            list.0.push((
                fork.clone(),
                crate::agents::conversations::fork_title(&title),
            ));
            list.1 = fork.clone();
            self.forks
                .lock()
                .unwrap()
                .push((fork, id.to_string(), message_id.to_string()));
        }
        Ok(self.conversation_list())
    }

    async fn conversation_routine(
        &self,
        agent_id: &str,
        routine_id: &str,
        id: &str,
    ) -> Result<Value, CommandError> {
        self.conversations(agent_id).await?;
        if !self
            .conversations
            .lock()
            .unwrap()
            .0
            .iter()
            .any(|(c, _)| c == id)
        {
            return Err(CommandError::expected(
                "That conversation isn't there any more.",
            ));
        }
        {
            let mut places = self.routine_places.lock().unwrap();
            places.retain(|(r, _)| r != routine_id);
            if id != crate::agents::conversations::FIRST {
                places.push((routine_id.to_string(), id.to_string()));
            }
        }
        Ok(self.conversation_list())
    }

    async fn start_fresh(&self, agent_id: &str) -> Result<Value, CommandError> {
        if agent_id != AGENT {
            return Err(CommandError::expected("No such agent."));
        }
        self.fresh.lock().unwrap().push(agent_id.to_string());
        let mut agent = stored_agent();
        agent.start_fresh();
        Ok(serde_json::to_value(agent).unwrap())
    }

    async fn draft_agent(&self, description: String) -> Result<Value, CommandError> {
        if description.trim().chars().count() < 8 {
            return Err(crate::agents::err_invalid(
                "description",
                "Say a little more about what it should do.",
            ));
        }
        // What `agents::draft::parse` returns for a morning brief.
        Ok(serde_json::json!({
            "name": "Morning Brief",
            "role": "Reads the newsletters I follow and sends me five lines every weekday.",
            "color": "teal",
            "instructions": "You read the newsletters the user follows each weekday morning and write them one short brief.",
            "routines": [{
                "when": "every weekday at 8:00",
                "note": "Read today's newsletters and draft the brief.",
                "then": [{ "text": "Post the brief to #team on Slack.", "askFirst": true }],
                "readsAs": "every weekday at 08:00"
            }],
            "apps": ["Gmail", "Slack"]
        }))
    }

    async fn create_agent(&self, input: PhoneNewAgent) -> Result<Value, CommandError> {
        if input.name.eq_ignore_ascii_case("Finance") {
            return Err(CommandError::expected(
                "There's already an agent called Finance.",
            ));
        }
        self.created.lock().unwrap().push(input.clone());
        // What `store::create` makes: a fresh agent, nothing yet but its identity.
        let mut agent = stored_agent();
        agent.id = "a9".into();
        agent.name = input.name;
        agent.role = input.role;
        agent.color = input.color.unwrap_or_else(|| "orange".into());
        agent.pinned = false;
        agent.session_id = None;
        agent.preview = None;
        agent.unread = 0;
        agent.pending_approvals = 0;
        agent.model = None;
        agent.effort = None;
        agent.context = None;
        agent.check_ins.clear();
        agent.permissions.clear();
        agent.failure = None;
        agent.project = None;
        agent.capabilities = None;
        agent.routine_model = None;
        agent.secrets.clear();
        Ok(serde_json::to_value(agent).unwrap())
    }

    async fn update_agent(
        &self,
        agent_id: &str,
        toggles: AgentToggles,
    ) -> Result<Value, CommandError> {
        if agent_id != AGENT {
            return Err(CommandError::expected("No such agent."));
        }
        let mut agent = stored_agent();
        agent.pinned = toggles.pinned.unwrap_or(agent.pinned);
        agent.hidden = toggles.hidden.unwrap_or(agent.hidden);
        agent.muted = toggles.muted.unwrap_or(agent.muted);
        self.toggles
            .lock()
            .unwrap()
            .push((agent_id.to_string(), toggles));
        Ok(serde_json::to_value(agent).unwrap())
    }

    async fn files(&self, agent_id: &str) -> Result<Value, CommandError> {
        use crate::agents::files::{Sender, SharedFile};
        use crate::agents::store::MessageKind;
        let mut files: Vec<SharedFile> = self
            .messages
            .lock()
            .unwrap()
            .iter()
            .filter(|m| m.agent_id == agent_id)
            .filter(|m| matches!(m.kind, MessageKind::User | MessageKind::Agent))
            .flat_map(|m| {
                let from = if m.kind == MessageKind::User {
                    Sender::User
                } else {
                    Sender::Agent
                };
                m.attachments.iter().map(move |a| SharedFile {
                    message_id: m.id.clone(),
                    ts: m.ts,
                    from,
                    attachment: a.clone(),
                })
            })
            .collect();
        files.sort_by(|a, b| b.ts.cmp(&a.ts));
        Ok(serde_json::to_value(files).unwrap())
    }

    async fn instructions(&self, agent_id: &str) -> Result<String, CommandError> {
        if agent_id != AGENT {
            return Err(CommandError::expected("No such agent."));
        }
        Ok("# Finance\n\nKeep the books. File the invoices every Monday.".into())
    }

    async fn usage(&self, agent_id: &str) -> Result<Value, CommandError> {
        if agent_id != AGENT {
            return Err(CommandError::expected("No such agent."));
        }
        let totals = |turns: u64, cost: f64| {
            json!({
                "turns": turns, "inputTokens": turns * 1200, "outputTokens": turns * 300,
                "cacheReadTokens": turns * 9000, "cacheWriteTokens": turns * 800,
                "costUsd": cost, "pricedTurns": turns, "durationMs": turns * 40_000
            })
        };
        Ok(json!({
            "week": totals(3, 0.42),
            "allTime": totals(41, 6.18),
            "routines": [{ "id": "ck1", "week": totals(2, 0.3) }]
        }))
    }

    async fn set_defaults(
        &self,
        change: crate::agents::defaults::Change,
    ) -> Result<Value, CommandError> {
        // As `agents::defaults::check` refuses it: Codex is signed out here.
        if change.engine.as_deref() == Some("codex") {
            return Err(CommandError::expected(
                "Codex isn't signed in. Sign in to it first.",
            ));
        }
        self.defaults.lock().unwrap().push(change);
        Ok(serde_json::to_value(defaults()).unwrap())
    }

    async fn set_independence(
        &self,
        level: crate::agents::independence::Level,
    ) -> Result<Value, CommandError> {
        self.independence.lock().unwrap().push(level);
        Ok(json!({ "level": level }))
    }

    async fn set_import_choice(
        &self,
        choice: crate::agents::import_choice::Choice,
    ) -> Result<Value, CommandError> {
        self.import_choices.lock().unwrap().push(choice);
        Ok(json!({ "choice": choice }))
    }

    async fn set_admin(&self, agent_id: &str, admin: bool) -> Result<Value, CommandError> {
        self.admins
            .lock()
            .unwrap()
            .push((agent_id.to_string(), admin));
        Ok(json!({ "agentId": agent_id, "admin": admin }))
    }

    async fn set_agent_independence(
        &self,
        agent_id: &str,
        level: Option<crate::agents::independence::Level>,
    ) -> Result<Value, CommandError> {
        self.agent_levels
            .lock()
            .unwrap()
            .push((agent_id.to_string(), level));
        Ok(json!({ "agentId": agent_id, "level": level }))
    }

    async fn import_status(&self) -> Result<Value, CommandError> {
        Ok(import_status_fixture(false, None))
    }

    async fn import_start(&self) -> Result<Value, CommandError> {
        Ok(import_status_fixture(true, None))
    }

    async fn import_export(
        &self,
        action: super::router::ImportExportAction,
    ) -> Result<Value, CommandError> {
        use super::router::ImportExportAction as A;
        Ok(match action {
            A::Prompt => json!("I'm moving to a new app on my computer…"),
            A::Preview(_) => json!({
                "source": "Grok Bot", "format": "Pasted reply", "verified": true,
                "agents": [{"name": "Ledger", "role": "Bookkeeping", "instructionsChars": 64,
                    "memoryLines": 2, "routines": 1, "watches": 1, "apps": 1}],
                "main": "Atlas", "about": [["People and contacts", 1]], "problems": [],
                "refused": [], "gaps": ["the conversations still open (\"about_me\".\"threads\")"],
                "followUp": "Thanks. Some things are still missing:…", "masked": 1,
                "read": [], "skipped": []
            }),
            A::Review(_) => json!({ "chiefId": "chief", "requestId": "r1", "agents": 1 }),
        })
    }

    async fn import_stop(&self) -> Result<Value, CommandError> {
        Ok(import_status_fixture(false, None))
    }

    async fn import_review(
        &self,
        _agent_id: &str,
        _request_id: &str,
        keys: Vec<String>,
        notes: bool,
    ) -> Result<Value, CommandError> {
        let applied = crate::agents::review::Applied {
            agents: keys.iter().map(|k| format!("Agent {k}")).collect(),
            chief_notes: notes,
            ..Default::default()
        };
        Ok(serde_json::to_value(applied).unwrap())
    }

    async fn quota(&self) -> Result<Value, CommandError> {
        use crate::agents::engine::Engine;
        use crate::agents::quota::{Quota, QuotaWindow};
        let window =
            |kind: &str, used: Option<f64>, resets: Option<i64>, minutes, limited| QuotaWindow {
                kind: kind.into(),
                used_percent: used,
                resets_at: resets,
                window_minutes: minutes,
                limited,
                observed_at: 1_762_290_000_000,
            };
        // Every field set (Codex's window length), and a used-up window with no figure.
        let quotas = vec![
            Quota {
                engine: Engine::Claude,
                windows: vec![window(
                    "seven_day",
                    Some(85.0),
                    Some(1_762_400_000_000),
                    None,
                    false,
                )],
                plan: None,
            },
            Quota {
                engine: Engine::Codex,
                windows: vec![
                    window(
                        "primary",
                        Some(100.0),
                        Some(1_762_300_000_000),
                        Some(300),
                        true,
                    ),
                    window("secondary", None, None, None, false),
                ],
                plan: None,
            },
        ];
        serde_json::to_value(quotas).map_err(|e| CommandError::expected(e.to_string()))
    }

    async fn accounts(&self) -> Result<Value, CommandError> {
        // Every field set: this Mac's own, and an added one that is out.
        // This Mac's own Claude sign-in unnamed, so shown as who it is.
        Ok(json!([
            { "id": "default", "engine": "claude", "name": "sam@example.com", "named": false,
              "thisMac": true, "signedIn": true, "email": "sam@example.com", "plan": "Max",
              "out": false },
            { "id": "a1work", "engine": "claude", "name": "Work", "named": true, "thisMac": false,
              "signedIn": true, "email": "me@work.example",
              "limit": { "at": 1_762_290_000_000_i64, "resetsAt": 1_762_300_000_000_i64 },
              "out": true },
            { "id": "default", "engine": "codex", "name": "Signed in on this Mac", "named": false,
              "thisMac": true, "signedIn": false, "out": false }
        ]))
    }

    async fn account_use(&self, engine: &str, id: &str) -> Result<Value, CommandError> {
        self.account_orders
            .lock()
            .unwrap()
            .push((engine.to_string(), vec![id.to_string()]));
        self.accounts().await
    }

    async fn account_reorder(&self, engine: &str, ids: Vec<String>) -> Result<Value, CommandError> {
        self.account_orders
            .lock()
            .unwrap()
            .push((engine.to_string(), ids));
        self.accounts().await
    }

    async fn login_start(
        &self,
        _agent_id: &str,
        request_id: &str,
        option_id: &str,
        on_phone: bool,
    ) -> Result<(), CommandError> {
        let at = if on_phone { " on phone" } else { "" };
        self.logins
            .lock()
            .unwrap()
            .push(format!("start {request_id} {option_id}{at}"));
        Ok(())
    }

    async fn login_phone_begin(
        &self,
        device_id: &str,
        target: crate::agents::login_relay::Target,
        option_id: &str,
    ) -> Result<Value, CommandError> {
        let what = match target {
            crate::agents::login_relay::Target::Card { request_id, .. } => request_id,
            crate::agents::login_relay::Target::Team { key, .. } => key,
        };
        self.logins
            .lock()
            .unwrap()
            .push(format!("sheet {what} {option_id} by {device_id}"));
        Ok(
            json!({ "flowId": "flow1", "agentId": AGENT, "requestId": "q12",
                   "url": "https://auth.linear.app/authorize?client_id=c&code_challenge=x&state=s",
                   "redirectUri": "mogbot-companion://oauth" }),
        )
    }

    async fn login_phone_finish(
        &self,
        device_id: &str,
        flow_id: &str,
        _callback: &str,
    ) -> Result<(), CommandError> {
        self.logins
            .lock()
            .unwrap()
            .push(format!("finish {flow_id} by {device_id}"));
        Ok(())
    }

    async fn phone_signin(
        &self,
        device_id: &str,
        _device_name: &str,
        op: crate::agents::phone_signin::Op,
    ) -> Result<Value, CommandError> {
        use crate::agents::phone_signin::Op;
        // As the router handed it over, through `Op`'s own `Debug`.
        self.logins
            .lock()
            .unwrap()
            .push(format!("signin {op:?} by {device_id}"));
        use crate::agents::phone_signin::{Begun, Frame, FrameState, Outcome, Via};
        Ok(match op {
            Op::Begin { .. } => serde_json::to_value(Begun {
                session_id: "signin_0123".into(),
                domain: "figma.com".into(),
                title: "Figma".into(),
                idle_seconds: 300,
                via: Via::AgentsBrowser,
                frame_gap_ms: 30,
            })
            .unwrap(),
            Op::Fallback { .. } => serde_json::to_value(Begun {
                session_id: "signin_0123".into(),
                domain: "google.com".into(),
                title: "Gmail".into(),
                idle_seconds: 300,
                via: Via::MacWindow,
                frame_gap_ms: 150,
            })
            .unwrap(),
            Op::Frame { session_id, .. } if session_id == "outside" => {
                serde_json::to_value(Frame {
                    state: FrameState::Outside,
                    host: Some("example.com".into()),
                    image: None,
                    width: 0,
                    height: 0,
                    seq: None,
                    secure: false,
                    blocked: None,
                })
                .unwrap()
            }
            Op::Frame { session_id, .. } if session_id == "blocked" => {
                serde_json::to_value(Frame {
                    state: FrameState::Blocked,
                    host: Some("accounts.google.com".into()),
                    image: Some("/9j/2w==".into()),
                    width: 780,
                    height: 540,
                    seq: Some(3),
                    secure: false,
                    blocked: Some(
                        crate::agent_browser::refusal::Refused::GoogleSignin
                            .reason()
                            .into(),
                    ),
                })
                .unwrap()
            }
            Op::Frame { .. } => serde_json::to_value(Frame {
                state: FrameState::Live,
                host: Some("www.figma.com".into()),
                image: Some("/9j/2w==".into()),
                width: 780,
                height: 540,
                seq: Some(12),
                secure: true,
                blocked: None,
            })
            .unwrap(),
            Op::Done { anyway, .. } => serde_json::json!({
                "outcome": if anyway { Outcome::SignedIn } else { Outcome::SignedOut }
            }),
            Op::Input { .. } | Op::Stop { .. } => Value::Null,
        })
    }

    async fn login_cancel(&self, _agent_id: &str, request_id: &str) -> Result<(), CommandError> {
        self.logins
            .lock()
            .unwrap()
            .push(format!("cancel {request_id}"));
        Ok(())
    }

    async fn login_decline(
        &self,
        _agent_id: &str,
        request_id: &str,
        _note: Option<String>,
    ) -> Result<(), CommandError> {
        self.logins
            .lock()
            .unwrap()
            .push(format!("decline {request_id}"));
        Ok(())
    }

    async fn login_save_key(
        &self,
        _agent_id: &str,
        request_id: &str,
        _value: String,
    ) -> Result<Value, CommandError> {
        self.logins
            .lock()
            .unwrap()
            .push(format!("key {request_id}"));
        Ok(
            json!({ "id": "s1", "name": "x_key", "purpose": "Post", "kind": "api_key",
                   "fields": [{ "label": "X API bearer token", "env": "X_KEY" }],
                   "reference": "secret:social/x_key", "createdAt": 0 }),
        )
    }

    async fn reach(&self, _agent_id: &str) -> Result<Value, CommandError> {
        Ok(reach_fixture())
    }

    async fn policy(&self, _agent_id: &str) -> Result<Value, CommandError> {
        Ok(policy_fixture())
    }

    async fn skills(&self, agent_id: &str) -> Result<Value, CommandError> {
        if agent_id != AGENT {
            return Err(CommandError::expected("No such agent."));
        }
        Ok(skills_fixture())
    }

    async fn skill_edit(
        &self,
        agent_id: &str,
        edit: super::router::SkillEdit,
    ) -> Result<Value, CommandError> {
        if agent_id != AGENT {
            return Err(CommandError::expected("No such agent."));
        }
        Ok(json!({ "slug": edit.slug, "name": edit.name, "when": edit.when, "steps": edit.steps }))
    }

    async fn skill_remove(&self, agent_id: &str, _slug: &str) -> Result<(), CommandError> {
        if agent_id != AGENT {
            return Err(CommandError::expected("No such agent."));
        }
        Ok(())
    }

    async fn on_its_own(&self, _agent_id: &str) -> Result<Value, CommandError> {
        Ok(on_its_own_fixture())
    }

    async fn on_its_own_team(&self) -> Result<Value, CommandError> {
        Ok(on_its_own_team_fixture())
    }

    async fn on_its_own_narrow(
        &self,
        _agent_id: &str,
        narrow: Value,
    ) -> Result<Value, CommandError> {
        self.narrowed.lock().unwrap().push(narrow);
        Ok(on_its_own_fixture())
    }

    async fn logins_team(&self, _since: Option<i64>) -> Result<Value, CommandError> {
        Ok(team_fixture())
    }

    async fn logins_connect(
        &self,
        key: &str,
        option_id: &str,
        _skip: Vec<String>,
        _on_phone: bool,
    ) -> Result<(), CommandError> {
        self.logins
            .lock()
            .unwrap()
            .push(format!("team {key} {option_id}"));
        Ok(())
    }

    async fn login_dismiss(&self, _agent_id: &str, request_id: &str) -> Result<(), CommandError> {
        self.logins
            .lock()
            .unwrap()
            .push(format!("dismiss {request_id}"));
        Ok(())
    }

    async fn login_not_needed(
        &self,
        _agent_id: &str,
        request_id: &str,
    ) -> Result<Value, CommandError> {
        self.logins
            .lock()
            .unwrap()
            .push(format!("not needed {request_id}"));
        Ok(
            json!({ "keys": ["other:acme bank"], "line": "Not connecting Acme Bank. No agent will ask for it again.", "closed": 1 }),
        )
    }

    async fn logins_not_needed(&self, keys: Option<Vec<String>>) -> Result<Value, CommandError> {
        let keys = keys.unwrap_or_else(|| vec!["linkedin".into()]);
        self.logins
            .lock()
            .unwrap()
            .push(format!("not needed rows {}", keys.join(",")));
        Ok(
            json!({ "keys": keys, "line": "Not connecting LinkedIn. No agent will ask for it again.", "closed": 1 }),
        )
    }

    async fn logins_undecline(&self, keys: Vec<String>) -> Result<Value, CommandError> {
        self.logins
            .lock()
            .unwrap()
            .push(format!("undecline {}", keys.join(",")));
        Ok(json!(1))
    }

    async fn logins_recheck(&self) -> Result<(), CommandError> {
        Ok(())
    }

    async fn apps(&self) -> Result<Value, CommandError> {
        Ok(apps_fixture())
    }

    async fn apps_connect(
        &self,
        service: &str,
        grants: Vec<crate::agents::app_connect::GrantInput>,
        again: Option<String>,
    ) -> Result<(), CommandError> {
        self.logins.lock().unwrap().push(format!(
            "apps connect {service} for {}{}",
            grants_line(&grants),
            again.map(|a| format!(" again {a}")).unwrap_or_default()
        ));
        Ok(())
    }

    async fn apps_phone_begin(
        &self,
        device_id: &str,
        service: &str,
        grants: Vec<crate::agents::app_connect::GrantInput>,
        _again: Option<String>,
    ) -> Result<Value, CommandError> {
        self.logins.lock().unwrap().push(format!(
            "apps sheet {service} for {} by {device_id}",
            grants_line(&grants)
        ));
        serde_json::to_value(crate::agents::app_connect::PhoneBegin {
            flow_id: "flow2".into(),
            service: service.into(),
            url: "https://linear.app/oauth/authorize?client_id=c&code_challenge=x&state=s".into(),
            redirect_uri: "mogbot-companion://oauth".into(),
        })
        .map_err(|e| CommandError::expected(e.to_string()))
    }

    async fn apps_cancel(&self, service: &str) -> Result<(), CommandError> {
        self.logins
            .lock()
            .unwrap()
            .push(format!("apps cancel {service}"));
        Ok(())
    }

    async fn apps_set_grants(
        &self,
        connection_id: &str,
        grants: Vec<crate::agents::app_connect::GrantInput>,
    ) -> Result<Value, CommandError> {
        self.logins.lock().unwrap().push(format!(
            "apps grants {connection_id} {}",
            grants_line(&grants)
        ));
        let mut c = fixture_connection();
        c.grants = grants
            .iter()
            .map(|g| crate::agents::connections::Grant {
                agent_id: g.agent_id.clone(),
                access: g.access,
                granted_at: 0,
            })
            .collect();
        serde_json::to_value(crate::agents::app_connect::phone_connection(&c))
            .map_err(|e| CommandError::expected(e.to_string()))
    }

    async fn apps_remove(&self, connection_id: &str) -> Result<(), CommandError> {
        if connection_id == "gone" {
            return Err(CommandError::expected("That connection is gone."));
        }
        self.logins
            .lock()
            .unwrap()
            .push(format!("apps remove {connection_id}"));
        Ok(())
    }

    async fn quiet_hours(&self) -> Result<Value, CommandError> {
        Ok(json!({ "window": { "start": 22 * 60, "end": 7 * 60 } }))
    }

    async fn set_quiet_hours(
        &self,
        window: Option<crate::agents::quiet::Window>,
    ) -> Result<Value, CommandError> {
        Ok(json!({ "window": window }))
    }

    async fn desk_status(&self) -> Result<Value, CommandError> {
        Ok(serde_json::to_value(crate::agents::presence::View {
            saved: crate::agents::presence::Saved {
                mode: crate::agents::presence::Mode::Away,
                until: Some(1_700_000_000_000),
                ..Default::default()
            },
            status: crate::agents::presence::Status::Away,
            since: 1_699_990_000_000,
        })
        .unwrap_or_default())
    }

    async fn set_desk_status(
        &self,
        change: crate::agents::presence::Change,
    ) -> Result<Value, CommandError> {
        Ok(serde_json::to_value(crate::agents::presence::View {
            saved: crate::agents::presence::Saved {
                mode: change.mode.unwrap_or_default(),
                ..Default::default()
            },
            status: crate::agents::presence::Status::Desk,
            since: 1_699_990_000_000,
        })
        .unwrap_or_default())
    }

    async fn missions(&self) -> Result<Value, CommandError> {
        use crate::agents::engine::Engine;
        use crate::agents::missions::*;
        let mut m = Mission::new(
            "Get the pipeline to 20 qualified leads",
            vec![Criterion {
                id: "c1".into(),
                text: "20 leads with a call booked".into(),
                kind: CriterionKind::Count,
                target: Some(20.0),
                start: Some(0.0),
                value: Some(11.0),
                unit: Some("leads".into()),
                status: Status::InProgress,
                source: Some("Native OS · read 11:02 pm".into()),
                note: Some("6 from agencies".into()),
            }],
            vec![
                Share::usage(Engine::Claude, 30.0),
                Share::time(Engine::OpenCode, 86_400_000),
            ],
            1_762_675_200_000,
        );
        m.state = State::Blocked;
        m.end_at = Some(1_763_000_000_000);
        m.asks_first = vec!["Never email a client".into()];
        m.updates = Updates {
            when_blocked: true,
            each_milestone: true,
            daily_at: Some(1080),
        };
        m.blocked = Some(Blocked {
            what: "Can't read Native OS".into(),
            app: Some("Native OS".into()),
            affects: Some("Scout".into()),
        });
        m.push_event("Scout", "Booked 2 calls.", 1_762_675_300_000);
        m.checked_by = Some(Engine::Codex);
        m.verdicts = vec![Verdict {
            criterion: "c1".into(),
            result: Met::Met,
            evidence: Some("Native OS shows 20".into()),
        }];
        m.finished_at = Some(1_762_675_400_000);
        m.paused_by = Some(Engine::Claude);
        m.summary = Some("3 more are in conversation.".into());
        m.agents = vec![MissionAgent {
            name: "Scout".into(),
            engine: Engine::Claude,
            status: "Working".into(),
        }];
        m.asks = vec![Ask {
            id: "a1".into(),
            text: "Your OK on 12 intro emails".into(),
            detail: Some("Nothing goes out until you approve.".into()),
        }];
        m.shares[0].account_id = Some("acct1".into());
        m.heartbeat_at = Some(1_762_675_390_000);
        m.shares[0].used_pct = 11.0;
        m.shares[0].read_at = Some(1_762_675_350_000);
        m.id = "m1".into();
        Ok(serde_json::to_value(vec![m]).unwrap())
    }

    async fn mission_act(
        &self,
        _id: &str,
        action: &str,
        _engine: Option<&str>,
        _points: Option<f64>,
    ) -> Result<Value, CommandError> {
        Ok(json!({ "said": action }))
    }

    async fn mission_setup(&self, action: &str, _draft: Value) -> Result<Value, CommandError> {
        Ok(json!({ "said": action }))
    }

    async fn morning_brief(&self) -> Result<Value, CommandError> {
        Ok(
            json!({ "on": true, "at": 8 * 60, "always": false, "lastPostedAt": 1_762_675_200_000_i64 }),
        )
    }

    async fn set_morning_brief(
        &self,
        on: bool,
        at: u32,
        always: bool,
    ) -> Result<Value, CommandError> {
        Ok(json!({ "on": on, "at": at, "always": always }))
    }

    async fn agent_pause(&self, _agent_id: &str, paused: bool) -> Result<Value, CommandError> {
        Ok(json!({ "paused": paused, "routines": 2, "stopped": paused }))
    }

    async fn task_add(&self, agent_id: &str, title: &str) -> Result<Value, CommandError> {
        Ok(
            json!({ "id": "new1", "title": title, "source": "user", "state": "next",
            "createdAt": 1_762_675_400_000_i64, "updatedAt": 1_762_675_400_000_i64,
            "chased": 0, "lastChasedAt": 0, "agentId": agent_id }),
        )
    }

    async fn task_move(
        &self,
        _agent_id: &str,
        task_id: &str,
        _up: bool,
    ) -> Result<Value, CommandError> {
        Ok(json!(task_id != "end"))
    }

    async fn task_drop(
        &self,
        _agent_id: &str,
        _task_id: &str,
        _reason: Option<&str>,
    ) -> Result<Value, CommandError> {
        Ok(json!(true))
    }

    async fn tasks(&self, agent_id: &str) -> Result<Value, CommandError> {
        Ok(json!({
            "agentId": agent_id,
            "name": "Ops",
            "role": "Deploys and on-call",
            "doing": "Rotating the staging certificates",
            "open": [
                { "id": "t1", "title": "Rotate the staging certificates", "source": "user",
                  "state": "doing", "createdAt": 1_762_675_200_000_i64,
                  "updatedAt": 1_762_675_300_000_i64, "chased": 0, "lastChasedAt": 0 },
                { "id": "t2", "title": "Send Dana the deploy notes", "source": "agent",
                  "from": { "id": "chief", "name": "Chief of Staff" },
                  "state": "waiting", "waitingOn": "Dana's reply",
                  "createdAt": 1_762_675_250_000_i64, "updatedAt": 1_762_675_350_000_i64,
                  "chased": 1, "lastChasedAt": 1_762_675_350_000_i64 }
            ],
            "recent": [],
            "overloaded": false,
            "stuck": 0
        }))
    }

    async fn end_of_day(&self) -> Result<Value, CommandError> {
        Ok(json!({ "on": true, "at": 18 * 60 }))
    }

    async fn set_end_of_day(&self, on: bool, at: u32) -> Result<Value, CommandError> {
        Ok(json!({ "on": on, "at": at }))
    }

    async fn usage_set_mode(&self, mode: &str) -> Result<Value, CommandError> {
        self.usage_changes
            .lock()
            .unwrap()
            .push(format!("mode {mode}"));
        self.usage_plan().await
    }

    async fn spare_add(&self, text: &str, agent_id: Option<&str>) -> Result<Value, CommandError> {
        self.usage_changes.lock().unwrap().push(match agent_id {
            Some(a) => format!("add {text} for {a}"),
            None => format!("add {text}"),
        });
        self.usage_plan().await
    }

    async fn spare_spend_now(&self) -> Result<Value, CommandError> {
        self.usage_changes.lock().unwrap().push("spend".into());
        Ok(
            json!({ "line": "Chief of Staff is starting your ideas for leftover usage (2 waiting)." }),
        )
    }

    async fn usage_plan(&self) -> Result<Value, CommandError> {
        use crate::agents::engine::Engine;
        use crate::agents::forecast::PerRun;
        use crate::agents::inventory::*;
        use crate::agents::quota::QuotaWindow;
        use crate::agents::usage_plan::{ItemState, Mode, Spare, SpareItem};
        // Every optional field set: a reading with a plan, an account out,
        // other compute running and not, a spare window, an estimate.
        let per = PerRun {
            estimate: true,
            tokens: 41_000,
            low: 12_000,
            high: 90_000,
            runs: 37,
            days: 5,
        };
        let window = QuotaWindow {
            kind: "five_hour".into(),
            used_percent: Some(38.0),
            resets_at: Some(1_762_300_000_000),
            window_minutes: Some(300),
            limited: false,
            observed_at: 1_762_290_000_000,
        };
        let accounts = vec![
            AccountLine {
                engine: Engine::Claude,
                id: "default".into(),
                name: "This Mac".into(),
                this_mac: true,
                signed_in: true,
                out: false,
                out_until: None,
                next: true,
                plan: None,
                windows: vec![window.clone()],
                learned: vec!["five_hour".into()],
                pace: vec![crate::agents::forecast::Pace {
                    estimate: true,
                    kind: "five_hour".into(),
                    resets_at: 1_762_300_000_000,
                    reaches_at: 1_762_298_000_000,
                    readings: 6,
                    span_minutes: 95,
                }],
                check: Some(crate::agents::usage_plan::Check {
                    at: 1_762_294_000_000,
                    outcome: crate::agents::usage_plan::CheckOutcome::Read,
                    why: None,
                    via: None,
                }),
                same_as: None,
                maybe_same_as: None,
                org_name: Some("Example".into()),
                spent: vec![crate::agents::usage_story::ChangeRun {
                    agent_id: "a1".into(),
                    name: "Riley".into(),
                    routine: None,
                    turns: 4,
                    tokens: 182_000,
                }],
                changes: vec![crate::agents::usage_story::UsageChange {
                    kind: "five_hour".into(),
                    window_minutes: None,
                    from: 20.0,
                    to: 38.0,
                    since: 1_762_280_000_000,
                    until: 1_762_290_000_000,
                    runs: vec![crate::agents::usage_story::ChangeRun {
                        agent_id: "a1".into(),
                        name: "Riley".into(),
                        routine: Some("Morning brief".into()),
                        turns: 2,
                        tokens: 90_000,
                    }],
                    nothing_here: false,
                }],
            },
            AccountLine {
                engine: Engine::Claude,
                id: "w1".into(),
                name: "Work".into(),
                this_mac: false,
                signed_in: true,
                out: false,
                out_until: None,
                next: false,
                plan: Some("max".into()),
                windows: vec![QuotaWindow {
                    used_percent: Some(80.0),
                    resets_at: Some(1_762_301_000_000),
                    ..window.clone()
                }],
                learned: vec![],
                pace: vec![crate::agents::forecast::Pace {
                    estimate: true,
                    kind: "five_hour".into(),
                    resets_at: 1_762_301_000_000,
                    reaches_at: 1_762_297_000_000,
                    readings: 5,
                    span_minutes: 70,
                }],
                check: None,
                same_as: None,
                maybe_same_as: None,
                org_name: None,
                spent: Vec::new(),
                changes: Vec::new(),
            },
            AccountLine {
                engine: Engine::Codex,
                id: "c1".into(),
                name: "Plus".into(),
                this_mac: false,
                signed_in: true,
                out: true,
                out_until: Some(1_762_400_000_000),
                next: false,
                plan: Some("plus".into()),
                windows: vec![QuotaWindow {
                    kind: "primary".into(),
                    used_percent: Some(100.0),
                    resets_at: Some(1_762_400_000_000),
                    window_minutes: Some(300),
                    limited: true,
                    observed_at: 1_762_290_000_000,
                }],
                learned: vec![],
                pace: vec![],
                check: Some(crate::agents::usage_plan::Check {
                    at: 1_762_294_000_000,
                    outcome: crate::agents::usage_plan::CheckOutcome::Failed,
                    why: Some("Codex didn't answer in time".into()),
                    via: None,
                }),
                same_as: None,
                maybe_same_as: None,
                org_name: None,
                spent: Vec::new(),
                changes: Vec::new(),
            },
        ];
        // Totals as the Mac works them out, from these accounts: every field
        // set (a soonest reset, who is back first, a run-out estimate).
        let totals = crate::agents::compute::totals(&accounts, 1_762_295_000_000);
        let inv = Inventory {
            mode: Mode::UseItAll,
            mode_set_at: Some(1_762_200_000_000),
            engines: vec![EngineLine {
                id: Engine::Claude,
                label: "Claude Code",
                installed: true,
                signed_in: true,
                agents: 3,
                next_account: Some("This Mac".into()),
                all_out: false,
                per_turn: Some(per.clone()),
            }],
            accounts,
            local: vec![
                LocalCompute {
                    name: "Ollama",
                    running: Some(true),
                    models: vec!["llama3.2:3b".into()],
                    agents: None,
                },
                LocalCompute {
                    name: "OpenCode",
                    running: None,
                    models: vec![],
                    agents: None,
                },
            ],
            spare: vec![Spare {
                engine: Engine::Claude,
                account_id: "default".into(),
                account_name: "This Mac".into(),
                next: true,
                kind: "five_hour".into(),
                window_minutes: Some(300),
                used_percent: 38.0,
                resets_at: 1_762_300_000_000,
                observed_at: 1_762_290_000_000,
            }],
            backlog: vec![SpareItem {
                id: "s1".into(),
                text: "Read the three papers in Downloads and summarise them".into(),
                agent_id: Some(AGENT.into()),
                added_by: "you".into(),
                added_at: 1_762_100_000_000,
                state: ItemState::Started,
                started_at: Some(1_762_295_000_000),
            }],
            agents: vec![AgentLine {
                id: AGENT.into(),
                name: "Finance".into(),
                engine: Engine::Claude,
                model: Some("sonnet".into()),
                is_main: false,
                per_turn: Some(per.clone()),
            }],
            routines: vec![RoutineLine {
                agent_id: AGENT.into(),
                id: "r1".into(),
                what: "Morning brief".into(),
                when: false,
                per_run: Some(per),
            }],
            totals,
            sign_in_changes: vec![crate::agents::sign_in_change::SignInChange {
                engine: Engine::Claude,
                key: "claude:1762290000000".into(),
                at: 1_762_290_000_000,
                now_email: Some("me@example.com".into()),
                now_org_name: None,
                before_email: Some("work@example.com".into()),
                before_org_name: Some("Northwind".into()),
                before_weekly_reset: Some(1_762_185_600_000),
                now_weekly_reset: Some(1_762_596_000_000),
                by_reset: false,
            }],
            now: 1_762_295_000_000,
        };
        serde_json::to_value(inv).map_err(|e| CommandError::expected(e.to_string()))
    }

    async fn team_setup(
        &self,
        action: super::router::TeamSetupAction,
    ) -> Result<Value, CommandError> {
        use super::router::TeamSetupAction as A;
        self.team_setup.lock().unwrap().push(action.clone());
        Ok(match action {
            A::Get { .. } => serde_json::to_value(team_setup_fixture()).unwrap(),
            A::Hello { .. } | A::Missing => serde_json::to_value(&messages()[0]).unwrap(),
            A::Later { connect: true, .. } => json!({ "agentId": AGENT, "requestId": "q9" }),
            A::Check => json!(2),
            _ => Value::Null,
        })
    }

    async fn revoke_permission(&self, _agent_id: &str, rule_id: &str) -> Result<(), CommandError> {
        self.revoked.lock().unwrap().push(rule_id.to_string());
        Ok(())
    }

    async fn turn_work(&self, agent_id: &str, message_id: &str) -> Result<Value, CommandError> {
        if agent_id != AGENT {
            return Err(CommandError::expected("No such agent."));
        }
        let all = self.messages.lock().unwrap();
        let work = all
            .iter()
            .find(|m| m.id == message_id)
            .and_then(|m| m.work.as_ref());
        Ok(serde_json::to_value(work).unwrap())
    }

    async fn change_diff(
        &self,
        _agent_id: &str,
        _message_id: &str,
        path: &str,
    ) -> Result<Value, CommandError> {
        Ok(json!({
            "filePath": path, "isNewFile": false, "isDeleted": false, "isBinary": false,
            "content": "@@ -1,2 +1,2 @@\n-const a = 1;\n+const a = 2;\n export { a };\n",
            "additions": 1, "deletions": 1
        }))
    }

    async fn keep_copy(
        &self,
        agent_id: &str,
        copy_id: &str,
        into: Option<&str>,
    ) -> Result<Value, CommandError> {
        if agent_id != AGENT || copy_id != "copy-1" {
            return Err(CommandError::expected(
                "Those changes were already kept or discarded.",
            ));
        }
        let line = match into {
            Some(branch) => format!("keep {copy_id} into {branch}"),
            None => format!("keep {copy_id}"),
        };
        self.copies.lock().unwrap().push(line);
        Ok(json!({ "outcome": "kept", "files": 2, "branch": into.unwrap_or("main") }))
    }

    async fn watch_port(
        &self,
        agent_id: &str,
        message_id: &str,
        _link: Option<usize>,
    ) -> Result<(String, u16), CommandError> {
        if agent_id == AGENT && message_id == "m-result" {
            Ok(("/Users/test/ShipStudio/site".into(), 4123))
        } else {
            Err(CommandError::expected(
                "Open Preview on the Mac first — the site isn't running there.",
            ))
        }
    }

    async fn watch_publish(&self) -> Result<String, CommandError> {
        Ok(format!(
            "https://mac.example.ts.net:{}",
            super::watch::WATCH_TAILNET_PORT
        ))
    }

    async fn discard_copy(&self, agent_id: &str, copy_id: &str) -> Result<(), CommandError> {
        if agent_id != AGENT || copy_id != "copy-1" {
            return Err(CommandError::expected(
                "Those changes were already kept or discarded.",
            ));
        }
        self.copies
            .lock()
            .unwrap()
            .push(format!("discard {copy_id}"));
        Ok(())
    }

    async fn check_paths(
        &self,
        _agent_id: &str,
        paths: Vec<String>,
    ) -> Result<Value, CommandError> {
        let home = self.home.path().to_path_buf();
        let checks = crate::agents::files::check_paths(&paths, &home, std::slice::from_ref(&home));
        let shown: Vec<_> = checks
            .into_iter()
            .map(|c| crate::agents::files::PathCheck { full: None, ..c })
            .collect();
        Ok(serde_json::to_value(shown).unwrap_or_default())
    }

    async fn shareable_path(
        &self,
        _agent_id: &str,
        path: &str,
    ) -> Result<std::path::PathBuf, CommandError> {
        let home = self.home.path().to_path_buf();
        crate::agents::files::shareable(path, &home, std::slice::from_ref(&home))
            .map_err(CommandError::expected)
    }

    async fn search(&self, query: String) -> Result<Value, CommandError> {
        let q = query.to_lowercase();
        let hits: Vec<crate::agents::search::SearchHit> = self
            .messages
            .lock()
            .unwrap()
            .iter()
            .filter(|m| !q.trim().is_empty() && m.text.to_lowercase().contains(q.trim()))
            .rev()
            .map(|m| crate::agents::search::SearchHit {
                agent_id: m.agent_id.clone(),
                agent_name: "Finance".into(),
                agent_color: "green".into(),
                message_id: m.id.clone(),
                ts: m.ts,
                kind: m.kind,
                peer_name: m.peer.as_ref().map(|p| p.name.clone()),
                snippet: m.text.clone(),
                room_id: None,
                room_name: None,
                conversation: Some(crate::agents::conversations::of(m).to_string()),
            })
            .collect();
        Ok(serde_json::to_value(hits).unwrap())
    }

    async fn schedule(&self, op: ScheduleOp) -> Result<Value, CommandError> {
        use crate::agents::schedule;
        // A fixed clock, so what the fixtures record doesn't move.
        let now = 1_762_290_000_000_i64;
        let parse = |when: &str| {
            schedule::parse(when, &chrono::Utc, now)
                .map_err(|e| crate::agents::err_invalid("when", e))
        };
        let stored = stored_agent().check_ins;
        Ok(match op {
            ScheduleOp::Preview { when } => {
                let (repeat, next_at) = parse(&when)?;
                serde_json::to_value(crate::commands::agents::SchedulePreview { next_at, repeat })
                    .unwrap()
            }
            ScheduleOp::Create {
                when, note, then, ..
            } => {
                let (repeat, next_at) = parse(&when)?;
                serde_json::to_value(schedule::CheckIn {
                    id: "c9".into(),
                    note,
                    repeat,
                    next_at,
                    created_at: now,
                    paused: false,
                    paused_on_import: false,
                    runs: Vec::new(),
                    retry: None,
                    watch: None,
                    usage: Default::default(),
                    follow_up: false,
                    then: then.unwrap_or_default(),
                    waiting: None,
                    model: None,
                    extra: Default::default(),
                })
                .unwrap()
            }
            ScheduleOp::Update { id, when, note, .. } => {
                let (repeat, next_at) = parse(&when)?;
                let mut c = stored
                    .into_iter()
                    .find(|c| c.id == id)
                    .ok_or_else(|| CommandError::expected("That check-in is gone."))?;
                (c.note, c.repeat, c.next_at) = (note, repeat, next_at);
                serde_json::to_value(c).unwrap()
            }
            ScheduleOp::Pause { .. } | ScheduleOp::Cancel { .. } | ScheduleOp::RunNow { .. } => {
                Value::Null
            }
            ScheduleOp::WatchOptions { agent_id } => json!({
                "connections": [{
                    "service": "gmail",
                    "title": "Gmail",
                    "account": "sam@example.com",
                    "kind": { "type": "oauth" },
                    "serverKey": "gmail",
                    "needsSignIn": false,
                    "grants": [{ "agentId": agent_id }],
                }],
                "claudeApps": [{
                    "name": "linear",
                    "target": "https://mcp.linear.app/mcp",
                    "status": "connected",
                    "source": "user",
                }],
                "folders": [
                    { "path": "/Users/sam/Downloads", "label": "~/Downloads" },
                    { "path": "/Users/sam/Desktop", "label": "~/Desktop" },
                ],
                "mac": {
                    "mail": { "state": "ok" },
                    "messages": {
                        "state": "full_disk_access",
                        "words": crate::agents::watch_mac::full_disk_access_words(crate::agents::watch_mac::MacApp::Messages),
                        "settings": crate::agents::watch_mac::FULL_DISK_ACCESS_PANE,
                    },
                },
            }),
            ScheduleOp::WatchCreate {
                source,
                every_minutes,
                note,
                ..
            } => serde_json::to_value(schedule::CheckIn {
                id: "w9".into(),
                note,
                repeat: None,
                next_at: now,
                created_at: now,
                paused: false,
                paused_on_import: false,
                runs: Vec::new(),
                retry: None,
                watch: Some(crate::agents::watch::Watch::new(source, every_minutes)),
                usage: Default::default(),
                follow_up: false,
                then: Vec::new(),
                waiting: None,
                model: None,
                extra: Default::default(),
            })
            .unwrap(),
            ScheduleOp::WatchUpdate { .. } => {
                return Err(CommandError::expected("That routine no longer exists."))
            }
            ScheduleOp::WatchCheckNow { .. } => json!({ "found": 0, "baseline": true }),
        })
    }

    async fn projects(&self) -> Result<Value, CommandError> {
        self.stall();
        Ok(serde_json::to_value(projects()).unwrap())
    }

    async fn session_screen(&self, session_id: &str) -> Result<Value, CommandError> {
        let screen = session_screen();
        if screen.session.session_id != session_id {
            return Err(CommandError::expected(
                "That session isn't open in the app any more.",
            ));
        }
        Ok(serde_json::to_value(screen).unwrap())
    }

    /// The desktop's rules, played on the fixture projects: tab 2 is asking
    /// a question (so typing would answer it), tab 1 is working.
    async fn session_send(
        &self,
        project: &str,
        session_id: Option<&str>,
        text: &str,
    ) -> Result<String, CommandError> {
        let p = &projects()[0];
        if project != p.path {
            return Err(CommandError::expected("No such project."));
        }
        let id = session_id.unwrap_or("pty-1");
        let tab = p
            .sessions
            .iter()
            .find(|s| s.session_id == id)
            .ok_or_else(|| CommandError::expected("No such tab."))?;
        if tab.question.is_some() {
            return Err(CommandError::expected(
                "Not sent: it’s waiting for your answer. Answer that first, then send.",
            ));
        }
        self.typed
            .lock()
            .unwrap()
            .push((id.to_string(), text.to_string()));
        Ok(id.to_string())
    }

    async fn session_key(&self, session_id: &str, key: &str) -> Result<(), CommandError> {
        let tab = projects()
            .swap_remove(0)
            .sessions
            .into_iter()
            .find(|s| s.session_id == session_id)
            .ok_or_else(|| CommandError::expected("That session isn't open any more."))?;
        if key.chars().all(|c| c.is_ascii_alphanumeric()) && tab.question.is_none() {
            return Err(CommandError::expected(
                "Not pressed: it isn’t asking anything right now.",
            ));
        }
        self.typed
            .lock()
            .unwrap()
            .push((session_id.to_string(), format!("key:{key}")));
        Ok(())
    }

    async fn session_start(&self, project: &str, prompt: &str) -> Result<String, CommandError> {
        if project != projects()[0].path {
            return Err(CommandError::expected("No such project."));
        }
        self.typed
            .lock()
            .unwrap()
            .push(("pty-new".into(), prompt.to_string()));
        Ok("pty-new".into())
    }

    async fn preview_screenshot(
        &self,
        _project: &str,
        _phone: bool,
    ) -> Result<Vec<u8>, CommandError> {
        // A JPEG's first bytes are all the router looks at: it stores them.
        Ok(vec![
            0xFF, 0xD8, 0xFF, 0xE0, 0, 0x10, b'J', b'F', b'I', b'F', 0xFF, 0xD9,
        ])
    }

    fn attachment_file(
        &self,
        _agent_id: &str,
        rel: &str,
    ) -> Result<std::path::PathBuf, CommandError> {
        crate::agents::attachments::resolve(self.home.path(), rel)
    }

    async fn mac_status(&self) -> MacStatus {
        self.stall();
        mac_status()
    }

    fn server_name(&self) -> String {
        "Julian’s MacBook Pro".into()
    }

    fn app_version(&self) -> String {
        "1.7.0".into()
    }

    fn audit(&self, actor: &str, tool: &str, detail: String, ok: bool) {
        self.audit
            .lock()
            .unwrap()
            .push((actor.into(), tool.into(), detail, ok));
    }

    async fn dictation_words(&self) -> super::dictation::WordsView {
        super::dictation::words_view(&self.words.lock().unwrap())
    }

    async fn dictation_remove_word(
        &self,
        word: &str,
    ) -> Result<super::dictation::WordsView, CommandError> {
        let mut store = self.words.lock().unwrap();
        store.remove(word);
        Ok(super::dictation::words_view(&store))
    }

    async fn transcribe(
        &self,
        samples_16k: Vec<f32>,
        agent_id: Option<String>,
        room_id: Option<String>,
    ) -> Result<super::dictation::Transcribed, CommandError> {
        use super::dictation::Transcribed;
        self.transcribed
            .lock()
            .unwrap()
            .push((samples_16k.len(), agent_id, room_id));
        if self.model_missing.load(Ordering::SeqCst) {
            return Ok(Transcribed::preparing());
        }
        Ok(Transcribed {
            text: Some("Ask Priya to send the Acme invoice today.".into()),
            raw: Some("Ask Pria to send the acme invoice today.".into()),
            tidied: Some(true),
            preparing: None,
        })
    }

    fn changed(&self) {}
}

/// "What it can reach", as `agents_reach` serializes it: one connection,
/// the browser with one site, one secret. Never a token.
pub fn reach_fixture() -> Value {
    json!({
        "connections": [{
            "connectionId": "c1", "service": "gmail", "title": "Gmail", "account": "work@acme.com",
            "access": "full", "kept": "Connected on claude.ai; the sign-in is held there",
            "needsSignIn": false, "lastUsedAt": 1_760_000_000_000_i64
        }],
        "browser": { "on": true, "teamOn": true, "ownOff": false, "sites": ["www.linkedin.com"], "helperInstalled": true },
        "secrets": [{ "secretId": "s1", "name": "x_key", "purpose": "Post to X", "variables": ["$X_KEY"] }],
        "blockedApps": []
    })
}

fn grants_line(grants: &[crate::agents::app_connect::GrantInput]) -> String {
    if grants.is_empty() {
        return "nobody".into();
    }
    grants
        .iter()
        .map(|g| {
            let access = match g.access {
                crate::agents::connections::Access::Read => "read",
                crate::agents::connections::Access::Full => "full",
            };
            format!("{}:{access}", g.agent_id)
        })
        .collect::<Vec<_>>()
        .join(",")
}

/// A Linear connection two agents can use, one to read and one to change.
pub fn fixture_connection() -> crate::agents::connections::Connection {
    serde_json::from_value(json!({
        "id": "c2", "service": "linear", "title": "Linear", "account": "sam@acme.com",
        "kind": {"type": "oauth", "serverUrl": "https://mcp.linear.app/mcp"},
        "serverKey": "linear", "createdAt": 0,
        "grants": [
            {"agentId": AGENT, "access": "full", "grantedAt": 0},
            {"agentId": "chief", "access": "read", "grantedAt": 0}
        ],
        "needsSignIn": true, "lastUsedAt": 1_760_000_000_000_i64
    }))
    .unwrap()
}

/// "Apps your agents can use", as the phone gets it: built from the real
/// types. Every kind of connection, and a sign-in under way on each device.
pub fn apps_fixture() -> Value {
    use crate::agents::app_connect::{self, AppFlow, Connected, PhoneApps};
    use crate::agents::logins::{Flow, FlowState};
    let claude: crate::agents::connections::Connection = serde_json::from_value(json!({
        "id": "c1", "service": "gmail", "title": "Gmail", "account": "work@acme.com",
        "kind": {"type": "claude_ai", "serverName": "claude.ai Gmail"},
        "serverKey": "gmail", "createdAt": 0, "grants": []
    }))
    .unwrap();
    let gh: crate::agents::connections::Connection = serde_json::from_value(json!({
        "id": "c3", "service": "github", "title": "GitHub", "account": "sam",
        "kind": {"type": "gh"}, "serverKey": "github", "createdAt": 0,
        "grants": [{"agentId": AGENT, "access": "read", "grantedAt": 0}]
    }))
    .unwrap();
    let waiting = |on_phone: bool, message: &str| Flow {
        state: FlowState::Waiting,
        option: "oauth".into(),
        message: Some(message.into()),
        started_at: 1_762_290_000_000,
        from_phone: on_phone,
        on_phone,
        url: Some(if on_phone {
            "https://www.figma.com/oauth?state=s".into()
        } else {
            "https://notion.com/authorize?state=s".into()
        }),
        opened_at: Some(1_762_290_000_000),
        ..Default::default()
    };
    let view = PhoneApps {
        apps: app_connect::catalogue(),
        connections: [claude, fixture_connection(), gh]
            .iter()
            .map(app_connect::phone_connection)
            .collect(),
        flows: vec![
            app_connect::phone_flow(AppFlow {
                service: "notion".into(),
                flow: Some(waiting(false, "Notion's sign-in opened in your browser.")),
                connected: None,
            }),
            app_connect::phone_flow(AppFlow {
                service: "figma".into(),
                flow: Some(waiting(true, "Figma's sign-in is open on your phone.")),
                connected: None,
            }),
            AppFlow {
                service: "linear".into(),
                flow: None,
                connected: Some(Connected {
                    connection_id: "c2".into(),
                    line: "Connected as sam@acme.com".into(),
                }),
            },
        ],
    };
    serde_json::to_value(view).unwrap()
}

/// "What it can do", as `agents_policy` serializes it: an agent with its own
/// browser setting and rule on a Balanced team. Built from the real types.
/// "What it does on its own" with every kind of item and every narrow.
pub fn on_its_own_fixture() -> Value {
    use crate::agents::connections::Access;
    use crate::agents::independence::Level;
    use crate::agents::on_its_own::{build, AppFact, BrowserFact, Facts, SlackFact};
    use crate::agents::permissions::{Rule, RuleKind, Scope};
    let rule = |id: &str, value: &str, said: Option<&str>| Rule {
        id: id.into(),
        scope: Scope {
            kind: RuleKind::CommandPrefix,
            value: value.into(),
            label: value.into(),
            said: said.map(Into::into),
        },
        created_at: 1_762_200_000_000,
        extra: Default::default(),
    };
    let mut agent: crate::agents::store::Agent = serde_json::from_value(json!({
        "id": AGENT, "name": "Finance", "shape": 0, "color": "red", "createdAt": 0
    }))
    .unwrap();
    agent.permissions = vec![
        rule("r1", "npm test", None),
        rule("r2", "pnpm build", Some("you can always build")),
    ];
    let v = build(&Facts {
        agent,
        level: Level::FullSend,
        own_level: true,
        exact_text: true,
        team_rules: vec![rule("t1", "ls", Some("all of you can"))],
        plans: vec![crate::agents::plan_grant::Held {
            id: "g1".into(),
            title: "Push to acme/site".into(),
            actions: vec![("Push fix/copy".into(), false)],
            holders: vec![AGENT.into()],
            expires_at: 1_762_203_600_000,
        }],
        names: Vec::new(),
        apps: vec![AppFact {
            connection_id: "c1".into(),
            title: "Gmail".into(),
            account: "work@acme.com".into(),
            access: Access::Full,
            needs_sign_in: false,
        }],
        browser: BrowserFact {
            claude_in_chrome: true,
            your_chrome: false,
            agents_browser: true,
        },
        admin: true,
        pinned_account: Some("Work".into()),
        slack: Some(SlackFact { by_itself: true }),
    });
    serde_json::to_value(v).unwrap()
}

/// The team's "What agents do on their own".
pub fn on_its_own_team_fixture() -> Value {
    use crate::agents::independence::Level;
    use crate::agents::on_its_own::{TeamOnItsOwn, TeamRow, ALWAYS_ASKS};
    let one = on_its_own_fixture();
    let team_rules = one["items"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|i| i["kind"] == "team_rule")
        .cloned()
        .collect::<Vec<_>>();
    let mut v = serde_json::to_value(TeamOnItsOwn {
        level: Level::GoHard,
        level_line: crate::agents::on_its_own::level_line(Level::GoHard).into(),
        always_asks: vec![ALWAYS_ASKS.into()],
        team_rules: Vec::new(),
        agents: vec![TeamRow {
            agent_id: AGENT.into(),
            name: "Finance".into(),
            level: Level::FullSend,
            own_level: true,
            standing: 7,
        }],
    })
    .unwrap();
    v["teamRules"] = Value::Array(team_rules);
    v
}

/// "Skills", as `agents_skills` serializes it.
pub fn skills_fixture() -> Value {
    json!({
        "agentId": AGENT,
        "setting": "ask",
        "skills": [{
            "slug": "export-invoices-from-xero",
            "name": "Export invoices from Xero",
            "when": "When the user asks for last month's invoices",
            "steps": "1. Open Reports → Invoices.\n2. Filter to last month.\n3. Export as CSV and share it."
        }]
    })
}

pub fn policy_fixture() -> Value {
    use crate::agents::policy::{self, Overrides, Preset, Saved};
    let mut agent: crate::agents::store::Agent = serde_json::from_value(json!({
        "id": AGENT, "name": "Finance", "shape": 0, "color": "red", "createdAt": 0
    }))
    .unwrap();
    agent.project = Some("/u/Projects/client-site".into());
    let mut saved = Saved {
        version: 3,
        team: Preset::Balanced.team(),
        agents: Default::default(),
        exact_text_migrated: true,
    };
    saved.team.rules.push("Never email clients".into());
    saved.agents.insert(
        AGENT.into(),
        Overrides {
            browser: Some(false),
            folders: Some(vec![policy::Folder {
                path: "/u/me/Invoices".into(),
                write: false,
            }]),
            rules: vec!["Only touch the marketing site".into()],
            ..Default::default()
        },
    );
    serde_json::to_value(policy::agent_view(
        &saved,
        &agent,
        crate::agents::independence::Level::Judgement,
    ))
    .unwrap()
}

/// A settings card as `propose_settings_change` raises it.
pub fn settings_card() -> crate::agents::store::AgentMessage {
    use crate::agents::policy::{Change, Target};
    use crate::agents::policy_card::{Group, Proposal};
    use crate::agents::store::{Approval, ApprovalStatus, MessageKind};
    let mut m = crate::agents::runner::new_message(AGENT, MessageKind::Approval, "");
    m.id = "m41".into();
    m.ts = 1_762_290_100_000;
    let proposal = Proposal {
        targets: vec![Target::Agent {
            agent_id: "hiring".into(),
        }],
        change: Change {
            add_projects: vec!["/u/Projects/client-site".into()],
            browser: Some(false),
            ..Default::default()
        },
        version: 3,
        groups: vec![Group {
            who: "Hiring".into(),
            agent_ids: vec!["hiring".into()],
            changes: vec![
                "Can now work in client-site (its own copy)".into(),
                "Can no longer use your browser".into(),
            ],
        }],
        why: Some("You asked for Hiring to help on the client's site".into()),
        has_rules: true,
        mac: None,
        grants: Vec::new(),
    };
    m.approval = Some(Approval {
        request_id: "q13".into(),
        title: "Change Hiring's settings?".into(),
        detail:
            "Hiring: Can now work in client-site (its own copy). Can no longer use your browser."
                .into(),
        summary: Some(
            "Hiring: Can now work in client-site (its own copy). Can no longer use your browser."
                .into(),
        ),
        status: ApprovalStatus::Pending,
        tool: None,
        input: None,
        always: None,
        always_allowed: false,
        note: None,
        prompt: None,
        choice: None,
        secret: None,
        connector: None,
        login: None,
        set_aside: None,
        ask_for: None,
        action: None,
        expiry: None,
        answered_from: None,
        always_note: None,
        risk_note: None,
        always_refused: false,
        from_outside: None,
        front: None,
        settings: Some(proposal),
        plan: None,
        handoff: None,
        gate: None,
        step_in: None,
        crossover: None,
        account_switch: None,
        skill: None,
        slack_reply: None,
        risk: None,
        send_from: None,
        deadline: None,
    });
    m
}

/// "Do these under your name?" as `ask_plan` raises it: one card, the whole plan.
pub fn plan_card() -> crate::agents::store::AgentMessage {
    use crate::agents::plan_grant::{self, Kind, Plan, PlanAction};
    use crate::agents::store::MessageKind;
    let mut m = crate::agents::runner::new_message(AGENT, MessageKind::Approval, "");
    m.id = "m42".into();
    m.ts = 1_762_290_200_000;
    let action = |kind, target: &str, summary: &str| PlanAction {
        command: None,
        kind,
        target: target.into(),
        summary: summary.into(),
        text: None,
        channel: None,
    };
    let plan = Plan {
        actions: vec![
            action(
                Kind::Deploy,
                "shippy",
                "Redeploy shippy's production on Vercel",
            ),
            action(
                Kind::Issue,
                "julian/shippy",
                "Open an issue about the failed build",
            ),
            action(
                Kind::Comment,
                "julian/shippy",
                "Comment on #12 with the fix",
            ),
        ],
        why: Some("Production is down since this morning's push".into()),
    };
    let mut approval = crate::agents::mcp::new_card(
        "q14".into(),
        plan_grant::TITLE.into(),
        plan_grant::card_detail(&plan),
        None,
    );
    approval.summary = Some(plan_grant::plan_summary(&plan));
    approval.plan = Some(plan);
    m.approval = Some(approval);
    m
}

/// "OK to go on?" between a weekly report's draft and its post
/// (`routine_steps::card`): what step 1 produced, and step 2's words.
pub fn gate_card() -> crate::agents::store::AgentMessage {
    use crate::agents::routine_steps::{self, Step};
    use crate::agents::store::MessageKind;
    let mut m = crate::agents::runner::new_message(AGENT, MessageKind::Approval, "");
    m.id = "m43".into();
    m.ts = 1_762_290_300_000;
    let mut c = stored_agent().check_ins.remove(0);
    c.id = "c7".into();
    c.note = "Draft the weekly report from this week's notes".into();
    c.then = vec![Step {
        text: "Post it to #team on Slack".into(),
        ask_first: true,
    }];
    let mut approval = routine_steps::card(
        &c,
        1,
        "**Weekly report · 3–7 Nov**\n\n- Invoices: 14 sent, 2 overdue (Acme, Moss & Co.)\n- Hiring: two interviews booked for Tuesday\n- Site: the pricing page shipped Thursday",
        1_762_290_000_000,
    );
    approval.request_id = "q15".into();
    m.approval = Some(approval);
    m
}

/// A login card as `request_login` raises it, with every way in, a sign-in
/// under way (started from the phone) and a key field: the real Rust types,
/// so the fixture is what the Mac sends.
pub fn login_card() -> crate::agents::store::AgentMessage {
    use crate::agents::logins::{Ability, Flow, FlowState, LoginOption, LoginRequest, Method};
    use crate::agents::store::{Approval, ApprovalStatus, MessageKind};
    let option = |id: &str, method: Method, label: &str| LoginOption {
        id: id.into(),
        method,
        label: label.into(),
        detail: format!("{label}, on this Mac."),
        connection_id: (method == Method::Existing).then(|| "c1".to_string()),
        in_chrome: false,
    };
    let mut m = crate::agents::runner::new_message(AGENT, MessageKind::Approval, "");
    m.id = "m40".into();
    m.ts = 1_762_290_000_000;
    m.approval = Some(Approval {
        request_id: "q12".into(),
        expiry: None,
        answered_from: None,
        always_note: None,
        risk_note: None,
        always_refused: false,
        front: None,
        title: "Finance needs your Gmail (work)".into(),
        detail: "Read invoices that arrive by email".into(),
        summary: None,
        status: ApprovalStatus::Pending,
        tool: None,
        input: None,
        always: None,
        always_allowed: false,
        note: None,
        prompt: None,
        choice: None,
        secret: None,
        connector: None,
        set_aside: None,
        ask_for: None,
        action: None,
        settings: None,
        plan: None,
        handoff: None,
        gate: None,
        step_in: None,
        crossover: None,
        account_switch: None,
        skill: None,
        slack_reply: None,
        risk: None,
        from_outside: None,
        login: Some(LoginRequest {
            service: "gmail".into(),
            title: "Gmail".into(),
            asked_as: Some("gmail work".into()),
            account_hint: Some("work".into()),
            why: "Read invoices that arrive by email".into(),
            abilities: vec![
                Ability {
                    id: "read".into(),
                    label: "Read and search your email".into(),
                },
                Ability {
                    id: "write".into(),
                    label: "Draft and send email — it asks you on a card each time".into(),
                },
            ],
            options: vec![
                option("existing:c1", Method::Existing, "Use work@acme.com"),
                option("oauth", Method::Oauth, "Connect Linear"),
                option("claude_ai", Method::ClaudeAi, "Connect Gmail"),
                option("gh", Method::Gh, "Use GitHub on this Mac"),
                option("browser", Method::Browser, "Use my browser"),
                option("key", Method::Key, "Enter an API key"),
            ],
            no_connector: Some(
                "Google only lets apps it has approved use Gmail's own connector.".into(),
            ),
            key: Some(crate::agents::secrets::Request {
                name: "gmail_key".into(),
                purpose: "Read invoices".into(),
                kind: crate::agents::secrets::Kind::ApiKey,
                fields: vec![crate::agents::secrets::Field {
                    label: "API key".into(),
                    env: "GMAIL_KEY".into(),
                }],
                reference: "secret:finance/gmail_key".into(),
                quiet: false,
            }),
            quiet: true,
            replaces: Some("q8".into()),
            flow: Some(Flow {
                state: FlowState::Waiting,
                option: "claude_ai".into(),
                message: Some("claude.ai's connectors are open in this Mac's browser.".into()),
                started_at: 1_762_290_000_000,
                from_phone: true,
                on_phone: true,
                user_code: Some("9985-8448".into()),
                verification_uri: Some("https://github.com/login/device".into()),
                url: None,
                opened_at: None,
            }),
            also_for: vec!["Ops".into()],
            site: None,
        }),
        send_from: None,
        deadline: None,
    });
    m
}

/// "What your team needs" from the real Rust types: a Google row for three
/// agents (one skipped), and a GitHub row that's done.
pub fn team_fixture() -> Value {
    use crate::agents::logins::{Ability, CardState, TeamCard, TeamLogins, TeamNeed};
    let card = |agent: &str, name: &str, request: &str, service: &str, state: CardState| TeamCard {
        agent_id: agent.into(),
        agent_name: name.into(),
        request_id: request.into(),
        service: service.into(),
        title: match service {
            "gmail" => "Gmail".into(),
            "google_calendar" => "Google Calendar".into(),
            _ => "GitHub".into(),
        },
        abilities: vec![Ability {
            id: "read".into(),
            label: "Read and search your email".into(),
        }],
        state,
        outcome: (state == CardState::Skipped).then(|| "Not needed".to_string()),
        asked_as: (request == "q20").then(|| "gmail work".to_string()),
        flow: None,
    };
    let login = login_card();
    let options = login.approval.unwrap().login.unwrap().options;
    serde_json::to_value(TeamLogins {
        needs: vec![
            TeamNeed {
                key: "google".into(),
                title: "Google · Gmail + Calendar".into(),
                services: vec!["gmail".into(), "google_calendar".into()],
                options: options
                    .into_iter()
                    .filter(|o| o.id != "existing:c1")
                    .collect(),
                no_connector: Some(
                    "Google only lets apps it has approved use Gmail's own connector.".into(),
                ),
                cards: vec![
                    card(AGENT, "Finance", "q20", "gmail", CardState::Waiting),
                    card("agent_b", "Mailroom", "q21", "gmail", CardState::Connected),
                    card(
                        "agent_c",
                        "Calendar",
                        "q22",
                        "google_calendar",
                        CardState::Skipped,
                    ),
                ],
                done: false,
            },
            TeamNeed {
                key: "github".into(),
                title: "GitHub".into(),
                services: vec!["github".into()],
                options: Vec::new(),
                no_connector: None,
                cards: vec![TeamCard {
                    state: CardState::Covered,
                    ..card("agent_d", "Release", "q23", "github", CardState::Covered)
                }],
                done: true,
            },
        ],
        done: 1,
        total: 2,
    })
    .unwrap()
}

/// A phone's dictation recording: `seconds` of a 440 Hz tone as a 16 kHz
/// 16-bit mono WAV, the shape `RECORDING` writes.
pub fn dictation_wav(seconds: f32) -> Vec<u8> {
    let n = (16_000.0 * seconds) as usize;
    let data: Vec<u8> = (0..n)
        .map(|i| ((i as f32 * 440.0 * std::f32::consts::TAU / 16_000.0).sin() * 8_000.0) as i16)
        .flat_map(|s| s.to_le_bytes())
        .collect();
    let mut out = Vec::new();
    out.extend_from_slice(b"RIFF");
    out.extend_from_slice(&(36 + data.len() as u32).to_le_bytes());
    out.extend_from_slice(b"WAVEfmt ");
    out.extend_from_slice(&16u32.to_le_bytes());
    out.extend_from_slice(&1u16.to_le_bytes());
    out.extend_from_slice(&1u16.to_le_bytes());
    out.extend_from_slice(&16_000u32.to_le_bytes());
    out.extend_from_slice(&32_000u32.to_le_bytes());
    out.extend_from_slice(&2u16.to_le_bytes());
    out.extend_from_slice(&16u16.to_le_bytes());
    out.extend_from_slice(b"data");
    out.extend_from_slice(&(data.len() as u32).to_le_bytes());
    out.extend_from_slice(&data);
    out
}

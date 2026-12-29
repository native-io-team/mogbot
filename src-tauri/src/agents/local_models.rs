//! Model servers the user runs themselves (Ollama, LM Studio) on this Mac or
//! another of their Macs, as OpenCode providers, so a turn can use them with
//! no hand-written config.
//!
//! - A server is saved by name and address. Only an IP address is accepted:
//!   this Mac (loopback), a private network, or Tailscale (100.64.0.0/10 and
//!   its fd7a:115c:a1e0::/48). A name is refused, since a name can resolve to
//!   anywhere and the check has to hold for the address a connection uses.
//! - Its models are listed once, when the server is saved or tested, and kept
//!   in the file. A turn starts with no network call: the list is only read.
//! - Each server becomes an OpenAI-compatible provider in the turn's inline
//!   OpenCode config. Permissions are not touched (see `opencode::config`).
//! - Requests use no proxy, no redirects and short timeouts. A sleeping Mac
//!   is "offline", never a turn that hangs.
//!
//! Not in this module: the agent tools to add, remove and test a server
//! (they go through a card, since text then leaves this Mac).

use crate::errors::CommandError;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::net::{Ipv4Addr, Ipv6Addr};
use std::path::PathBuf;
use std::time::Duration;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ServerKind {
    Ollama,
    LmStudio,
}

/// One saved model server. `models` is the last list it gave.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ModelServer {
    /// Lowercase letters, digits and dashes: the provider's key in OpenCode.
    pub id: String,
    /// As shown, e.g. "M1 · Qwen".
    pub name: String,
    /// `http://` or `https://` plus an IP address and port (saved as given).
    pub address: String,
    pub kind: ServerKind,
    #[serde(default)]
    pub models: Vec<String>,
}

/// Most models kept per server.
const MAX_MODELS: usize = 20;

fn private_v4(ip: Ipv4Addr) -> bool {
    let o = ip.octets();
    ip.is_loopback() || ip.is_private() || (o[0] == 100 && (64..=127).contains(&o[1]))
}

fn private_v6(ip: Ipv6Addr) -> bool {
    // Loopback, or unique-local fc00::/7, which holds Tailscale's fd7a:115c:a1e0::/48.
    ip.is_loopback() || (ip.segments()[0] & 0xfe00) == 0xfc00
}

/// The address as saved (scheme, IP and port; any path dropped), or why it
/// may not be saved. Pure.
pub fn check_address(address: &str) -> Result<String, String> {
    let url =
        url::Url::parse(address.trim()).map_err(|_| "That isn't a web address.".to_string())?;
    if url.scheme() != "http" && url.scheme() != "https" {
        return Err("Use http:// or https://.".into());
    }
    if !url.username().is_empty() || url.password().is_some() {
        return Err("Leave logins out of the address.".into());
    }
    let allowed = match url.host() {
        Some(url::Host::Ipv4(ip)) => private_v4(ip),
        Some(url::Host::Ipv6(ip)) => private_v6(ip),
        // A name could point anywhere; only this Mac's own name is taken.
        Some(url::Host::Domain(d)) => d.eq_ignore_ascii_case("localhost"),
        None => false,
    };
    if !allowed {
        return Err(
            "Only this Mac, your private network or Tailscale can be used: give the IP address of a Mac you own.".into(),
        );
    }
    let port = url.port_or_known_default().unwrap_or(80);
    let host = match url.host() {
        Some(url::Host::Ipv6(ip)) => format!("[{ip}]"),
        Some(url::Host::Ipv4(ip)) => ip.to_string(),
        _ => "localhost".to_string(),
    };
    Ok(format!("{}://{host}:{port}", url.scheme()))
}

/// The model names in a server's list answer. Pure.
pub fn parse_models(kind: ServerKind, body: &Value) -> Vec<String> {
    let (list, name) = match kind {
        ServerKind::Ollama => ("models", "name"),
        ServerKind::LmStudio => ("data", "id"),
    };
    body.get(list)
        .and_then(Value::as_array)
        .map(|items| {
            items
                .iter()
                .filter_map(|m| m.get(name).and_then(Value::as_str).map(str::to_string))
                .take(MAX_MODELS)
                .collect()
        })
        .unwrap_or_default()
}

/// Asks a server for its models. `Err` says why in words the user can read.
pub async fn fetch_models(server: &ModelServer) -> Result<Vec<String>, String> {
    let base = server.address.trim_end_matches('/');
    let path = match server.kind {
        ServerKind::Ollama => "/api/tags",
        ServerKind::LmStudio => "/v1/models",
    };
    let client = reqwest::Client::builder()
        .connect_timeout(Duration::from_secs(2))
        .timeout(Duration::from_secs(4))
        .no_proxy()
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .map_err(|_| "Couldn't start a request.".to_string())?;
    let response = client
        .get(format!("{base}{path}"))
        .send()
        .await
        .map_err(|_| {
            "Offline: it didn't answer. Is it running, and is the Mac awake?".to_string()
        })?;
    if !response.status().is_success() {
        return Err(format!(
            "It answered {}, not a model list.",
            response.status()
        ));
    }
    let body: Value = response
        .json()
        .await
        .map_err(|_| "It answered, but not with a model list.".to_string())?;
    Ok(parse_models(server.kind, &body))
}

/// The OpenCode providers for the saved servers that have models. Pure.
pub fn providers(servers: &[ModelServer]) -> Value {
    let mut map = serde_json::Map::new();
    for s in servers.iter().filter(|s| !s.models.is_empty()) {
        let models: serde_json::Map<String, Value> = s
            .models
            .iter()
            .map(|m| (m.clone(), json!({ "name": m })))
            .collect();
        map.insert(
            format!("local-{}", s.id),
            json!({
                "npm": "@ai-sdk/openai-compatible",
                "name": s.name,
                "options": { "baseURL": format!("{}/v1", s.address.trim_end_matches('/')) },
                "models": models,
            }),
        );
    }
    Value::Object(map)
}

/// A new server's id from its name: lowercase letters, digits and dashes.
pub fn id_for(name: &str) -> String {
    let mut id = String::new();
    for c in name.to_lowercase().chars() {
        if c.is_ascii_alphanumeric() {
            id.push(c);
        } else if !id.ends_with('-') {
            id.push('-');
        }
    }
    let id = id.trim_matches('-').to_string();
    if id.is_empty() {
        "server".into()
    } else {
        id
    }
}

fn path() -> Result<PathBuf, CommandError> {
    Ok(super::store::agents_root()?.join("local-models.json"))
}

/// The saved servers. A missing or unreadable file reads as none.
pub fn load() -> Vec<ModelServer> {
    let Ok(p) = path() else { return Vec::new() };
    std::fs::read(p)
        .ok()
        .and_then(|bytes| serde_json::from_slice(&bytes).ok())
        .unwrap_or_default()
}

/// Saves the list (atomic, private, like the other agent files).
pub fn save(servers: &[ModelServer]) -> Result<(), CommandError> {
    let bytes = serde_json::to_vec_pretty(servers).map_err(|e| super::err_io(e))?;
    super::store::write_atomic(&path()?, &bytes)
}

/// The providers for a turn, from the saved file. No network.
pub fn providers_for_turn() -> Value {
    providers(&load())
}

#[cfg(test)]
#[path = "local_models_tests.rs"]
mod tests;

/// This Mac's own servers that are running now (Ollama on 11434, LM Studio on
/// 1234), found without saving them. A server that doesn't answer is left out.
pub async fn this_mac_servers() -> Vec<ModelServer> {
    let candidates = [
        ModelServer {
            id: "this-mac-ollama".into(),
            name: "This Mac · Ollama".into(),
            address: "http://127.0.0.1:11434".into(),
            kind: ServerKind::Ollama,
            models: vec![],
        },
        ModelServer {
            id: "this-mac-lmstudio".into(),
            name: "This Mac · LM Studio".into(),
            address: "http://127.0.0.1:1234".into(),
            kind: ServerKind::LmStudio,
            models: vec![],
        },
    ];
    let mut found = Vec::new();
    for mut s in candidates {
        if let Ok(models) = fetch_models(&s).await {
            s.models = models;
            found.push(s);
        }
    }
    found
}

use super::*;
use serde_json::json;
use std::io::{Read, Write};
use std::net::TcpListener;

/// A fake model server on 127.0.0.1: answers each connection with `body`.
fn fake_server(body: &'static str) -> String {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let port = listener.local_addr().unwrap().port();
    std::thread::spawn(move || {
        for stream in listener.incoming().flatten() {
            let mut stream = stream;
            let mut buf = [0u8; 2048];
            let _ = stream.read(&mut buf);
            let reply = format!(
                "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                body.len()
            );
            let _ = stream.write_all(reply.as_bytes());
        }
    });
    format!("http://127.0.0.1:{port}")
}

#[test]
fn private_addresses_are_accepted_and_public_ones_refused() {
    for ok in [
        "http://127.0.0.1:11434",
        "http://192.168.1.20:1234/v1",
        "http://10.0.0.5:11434",
        "http://100.101.102.103:11434",
        "http://[fd7a:115c:a1e0::1]:11434",
        "http://localhost:11434",
    ] {
        assert!(check_address(ok).is_ok(), "{ok} should be allowed");
    }
    for bad in [
        "http://8.8.8.8:11434",
        "https://example.com",
        "http://m1.local:11434",
        "ftp://192.168.1.2",
        "http://user:pw@192.168.1.2:11434",
        "http://[2001:db8::1]:11434",
        "not a url",
    ] {
        assert!(check_address(bad).is_err(), "{bad} should be refused");
    }
}

#[test]
fn a_saved_address_keeps_scheme_ip_and_port_only() {
    assert_eq!(
        check_address("http://192.168.1.20:1234/v1/models").unwrap(),
        "http://192.168.1.20:1234"
    );
}

#[test]
fn model_lists_are_read_for_both_kinds() {
    let ollama = json!({ "models": [{ "name": "qwen3.5:9b" }, { "name": "llama3.2:3b" }] });
    assert_eq!(
        parse_models(ServerKind::Ollama, &ollama),
        vec!["qwen3.5:9b", "llama3.2:3b"]
    );
    let lm = json!({ "data": [{ "id": "qwen2.5-7b-instruct" }] });
    assert_eq!(
        parse_models(ServerKind::LmStudio, &lm),
        vec!["qwen2.5-7b-instruct"]
    );
    assert!(parse_models(ServerKind::Ollama, &json!({ "oops": 1 })).is_empty());
}

#[tokio::test]
async fn a_fake_server_lists_its_models_and_a_closed_port_is_offline() {
    let base = fake_server(r#"{"models":[{"name":"qwen3.5:9b"}]}"#);
    let server = ModelServer {
        id: "m1".into(),
        name: "M1".into(),
        address: base,
        kind: ServerKind::Ollama,
        models: vec![],
    };
    assert_eq!(fetch_models(&server).await.unwrap(), vec!["qwen3.5:9b"]);

    // A port nothing listens on: offline, in words, not a hang.
    let closed = TcpListener::bind("127.0.0.1:0").unwrap();
    let port = closed.local_addr().unwrap().port();
    drop(closed);
    let offline = ModelServer {
        address: format!("http://127.0.0.1:{port}"),
        ..server
    };
    let err = fetch_models(&offline).await.unwrap_err();
    assert!(err.starts_with("Offline"), "{err}");
}

#[test]
fn providers_are_openai_compatible_and_only_servers_with_models() {
    let servers = vec![
        ModelServer {
            id: "m1".into(),
            name: "M1 · Qwen".into(),
            address: "http://100.101.102.103:11434".into(),
            kind: ServerKind::Ollama,
            models: vec!["qwen3.5:9b".into()],
        },
        ModelServer {
            id: "empty".into(),
            name: "Empty".into(),
            address: "http://127.0.0.1:1234".into(),
            kind: ServerKind::LmStudio,
            models: vec![],
        },
    ];
    let p = providers(&servers);
    let m1 = &p["local-m1"];
    assert_eq!(m1["npm"], "@ai-sdk/openai-compatible");
    assert_eq!(m1["options"]["baseURL"], "http://100.101.102.103:11434/v1");
    assert_eq!(m1["models"]["qwen3.5:9b"]["name"], "qwen3.5:9b");
    assert!(p.get("local-empty").is_none());
}

#[test]
fn id_for_makes_a_safe_provider_key() {
    assert_eq!(id_for("M1 · Qwen!"), "m1-qwen");
    assert_eq!(id_for("   "), "server");
}

#[test]
fn the_permission_block_is_the_same_with_local_providers() {
    use crate::agents::opencode::{config, config_with_providers};
    let servers = vec!["mcp-x".to_string()];
    let without: Value =
        serde_json::from_str(&config(Some("local-m1/qwen3.5:9b"), &[], &servers)).unwrap();
    let providers = providers(&[ModelServer {
        id: "m1".into(),
        name: "M1".into(),
        address: "http://127.0.0.1:11434".into(),
        kind: ServerKind::Ollama,
        models: vec!["qwen3.5:9b".into()],
    }]);
    let with: Value = serde_json::from_str(&config_with_providers(
        Some("local-m1/qwen3.5:9b"),
        &[],
        &servers,
        &providers,
    ))
    .unwrap();
    assert_eq!(without["permission"], with["permission"]);
    assert_eq!(without["agent"], with["agent"]);
    assert_eq!(without["mode"], with["mode"]);
    assert!(without.get("provider").is_none());
    assert!(with["provider"]["local-m1"].is_object());
}

#[tokio::test]
async fn this_macs_running_servers_are_found_without_saving() {
    // Nothing is saved in the tests, and this finds only what answers on this
    // Mac's own ports; on a Mac with none running, the list is empty.
    let found = this_mac_servers().await;
    for s in &found {
        assert!(s.address.starts_with("http://127.0.0.1:"));
        assert!(!s.models.is_empty());
    }
}

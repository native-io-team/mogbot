use super::*;
use std::io::{Read, Write};
use std::net::TcpListener;

/// A fake Ollama on 127.0.0.1: /api/tags lists `qwen3.5:9b`, /api/chat echoes
/// a numbered answer per chat call, so each item gets its own answer.
fn fake_ollama() -> String {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let port = listener.local_addr().unwrap().port();
    let calls = std::sync::Arc::new(std::sync::atomic::AtomicUsize::new(0));
    let calls = std::sync::Arc::new(std::sync::atomic::AtomicUsize::new(0));
    std::thread::spawn(move || {
        for stream in listener.incoming().flatten() {
            let mut stream = stream;
            let mut buf = vec![0u8; 16384];
            let n = stream.read(&mut buf).unwrap_or(0);
            let req = String::from_utf8_lossy(&buf[..n]).to_string();
            let body = if req.starts_with("GET /api/tags") {
                r#"{"models":[{"name":"qwen3.5:9b"}]}"#.to_string()
            } else {
                let n = calls.fetch_add(1, std::sync::atomic::Ordering::SeqCst) + 1;
                json!({ "message": { "content": format!("  answer {n}  ") } }).to_string()
            };
            let reply = format!(
                "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                body.len()
            );
            let _ = stream.write_all(reply.as_bytes());
        }
    });
    format!("http://127.0.0.1:{port}")
}

fn server(address: String, kind: ServerKind) -> ModelServer {
    ModelServer {
        id: "m1".into(),
        name: "M1 · test".into(),
        address,
        kind,
        models: vec![],
    }
}

#[test]
fn the_caps_refuse_instead_of_cutting() {
    assert!(validate("", &["a".into()]).is_err());
    assert!(validate("sum", &[]).is_err());
    assert!(validate("sum", &vec!["a".to_string(); MAX_ITEMS + 1]).is_err());
    assert!(validate("sum", &["x".repeat(MAX_ITEM_CHARS + 1)]).is_err());
    assert!(validate(&"x".repeat(MAX_INSTRUCTION_CHARS + 1), &["a".into()]).is_err());
    assert!(validate("sum", &["a".into(), "b".into()]).is_ok());
}

#[test]
fn ollama_bodies_turn_thinking_off_and_take_a_schema() {
    let schema = json!({ "type": "object" });
    let body = chat_body(
        ServerKind::Ollama,
        "qwen3.5:9b",
        "sort",
        "a lead",
        Some(&schema),
    );
    assert_eq!(body["think"], false);
    assert_eq!(body["stream"], false);
    assert_eq!(body["options"]["temperature"], 0);
    assert_eq!(body["options"]["num_predict"], MAX_ANSWER_TOKENS);
    assert_eq!(body["format"], schema);
    assert!(body["messages"][1]["content"]
        .as_str()
        .unwrap()
        .ends_with("---\na lead"));
    assert!(chat_body(ServerKind::Ollama, "m", "x", "y", None)
        .get("format")
        .is_none());
}

#[test]
fn lm_studio_bodies_use_a_json_schema_response_format() {
    let schema = json!({ "type": "object" });
    let body = chat_body(
        ServerKind::LmStudio,
        "qwen",
        "sort",
        "a lead",
        Some(&schema),
    );
    assert_eq!(body["temperature"], 0);
    assert_eq!(body["response_format"]["type"], "json_schema");
    assert_eq!(body["response_format"]["json_schema"]["schema"], schema);
}

#[test]
fn answers_are_read_for_both_kinds() {
    assert_eq!(
        answer_text(
            ServerKind::Ollama,
            &json!({ "message": { "content": " yes " } })
        )
        .as_deref(),
        Some("yes")
    );
    assert_eq!(
        answer_text(
            ServerKind::LmStudio,
            &json!({ "choices": [{ "message": { "content": "no" } }] })
        )
        .as_deref(),
        Some("no")
    );
    assert!(answer_text(ServerKind::Ollama, &json!({})).is_none());
}

#[tokio::test]
async fn one_call_per_item_with_its_own_answer() {
    let s = server(fake_ollama(), ServerKind::Ollama);
    let items = vec!["first lead".to_string(), "second lead".to_string()];
    let out = run(&s, "qwen3.5:9b", "say it back", &items, None)
        .await
        .unwrap();
    assert!(out.outside_text);
    assert_eq!(out.model, "qwen3.5:9b");
    assert_eq!(out.items.len(), 2);
    assert_eq!(out.items[0].text.as_deref(), Some("answer 1"));
    assert_eq!(out.items[1].text.as_deref(), Some("answer 2"));
}

#[tokio::test]
async fn an_offline_server_says_so_before_any_item() {
    let closed = TcpListener::bind("127.0.0.1:0").unwrap();
    let port = closed.local_addr().unwrap().port();
    drop(closed);
    let s = server(format!("http://127.0.0.1:{port}"), ServerKind::Ollama);
    let err = run(&s, "qwen3.5:9b", "x", &["a".into()], None)
        .await
        .unwrap_err();
    assert!(err.starts_with("Offline"), "{err}");
}

/// The real run: needs the user's own Ollama on 127.0.0.1:11434 with
/// qwen3.5:9b. Skipped in normal runs:
/// `cargo test --lib bulk_text -- --ignored --nocapture`.
#[tokio::test]
#[ignore]
async fn a_real_run_on_this_macs_ollama() {
    let s = server("http://127.0.0.1:11434".into(), ServerKind::Ollama);
    let items = vec![
        "Lead: Ana, CFO at a 40-person logistics firm, asked for pricing.".to_string(),
        "Lead: Tom, student, wants a free course list.".to_string(),
    ];
    let schema = json!({
        "type": "object",
        "properties": { "fits": { "type": "boolean" } },
        "required": ["fits"]
    });
    let out = run(
        &s,
        "qwen3.5:9b",
        "Does this lead fit a B2B buyer? Answer as JSON.",
        &items,
        Some(&schema),
    )
    .await
    .expect("the server must be running");
    println!("{out:#?}");
    assert_eq!(out.items.len(), 2);
    for item in &out.items {
        assert!(
            item.error.is_none(),
            "item {} failed: {:?}",
            item.index,
            item.error
        );
        assert!(item.text.as_deref().unwrap_or("").contains("fits"));
    }
}

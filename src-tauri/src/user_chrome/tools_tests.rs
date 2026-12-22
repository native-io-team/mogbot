use super::*;
use crate::agents::browser_gate::{gate_user_chrome_with, Page};
use crate::agents::independence::Level;
use crate::agents::store::Agent;

fn agent() -> Agent {
    serde_json::from_value(json!({
        "id": "ops", "name": "Ops", "shape": 0, "color": "teal", "createdAt": 0
    }))
    .unwrap()
}

fn gate(level: Level, name: &str, input: Value, page: &Page) -> Gate {
    gate_user_chrome_with(true, level, &agent(), name, &input, false, page)
}

#[test]
fn the_agents_browser_tools_are_all_here_with_the_same_arguments() {
    for t in crate::agent_browser::tools::TOOLS {
        let ours = TOOLS
            .iter()
            .find(|o| o.name == t.name)
            .unwrap_or_else(|| panic!("{} is missing", t.name));
        // The same arguments; the user's Chrome may take more (`type`'s
        // `enter`), never fewer or different ones.
        let (o, a) = ((ours.schema)(), (t.schema)());
        assert_eq!(o["required"], a["required"], "{}'s required differ", t.name);
        for (k, v) in a["properties"].as_object().unwrap() {
            assert_eq!(&o["properties"][k], v, "{}'s {k} differs", t.name);
        }
    }
    let names: Vec<&str> = TOOLS.iter().map(|t| t.name).collect();
    for extra in ["hover", "browsers", "use_browser", "select", "upload"] {
        assert!(names.contains(&extra));
    }
    let mut sorted = names.clone();
    sorted.sort();
    sorted.dedup();
    assert_eq!(sorted.len(), names.len(), "a tool is listed twice");
}

#[test]
fn every_tool_is_one_the_gate_knows() {
    for t in TOOLS {
        let (n, _) = browser_gate::agents_equivalent(t.name, &json!({}));
        assert!(!n.starts_with("unknown_"), "{} would always ask", t.name);
    }
}

#[test]
fn off_outside_text_or_its_browser_off_is_refused() {
    let page = Page::default();
    let a = agent();
    let read = json!({});
    assert!(matches!(
        gate_user_chrome_with(false, Level::GoHard, &a, "read_page", &read, false, &page),
        Gate::Refuse(why) if why.contains("Your Chrome")
    ));
    assert!(matches!(
        gate_user_chrome_with(true, Level::FullSend, &a, "read_page", &read, true, &page),
        Gate::Refuse(why) if why.contains("outside")
    ));
    let mut off = agent();
    off.reach.browser_off = true;
    assert!(matches!(
        gate_user_chrome_with(true, Level::GoHard, &off, "tabs", &read, false, &page),
        Gate::Refuse(_)
    ));
}

#[test]
fn looking_is_free_and_sending_asks_as_in_claude_in_chrome() {
    let mut page = Page::default();
    page.url = Some("https://mail.google.com/mail/u/0/#inbox".into());
    page.refs.insert("ref_1".into(), "button \"Send\"".into());
    page.refs.insert("ref_2".into(), "link \"Inbox\"".into());
    for (name, input) in [
        ("tabs", json!({})),
        ("browsers", json!({})),
        ("use_browser", json!({ "browser": "1" })),
        ("open", json!({ "url": "https://example.com/" })),
        ("read_page", json!({})),
        ("find", json!({ "query": "search" })),
        ("get_text", json!({})),
        ("screenshot", json!({})),
        ("scroll", json!({ "direction": "down" })),
        ("hover", json!({ "ref": "ref_1" })),
    ] {
        assert_eq!(
            gate(Level::Judgement, name, input, &page),
            Gate::Allow,
            "{name}"
        );
    }
    assert_eq!(
        gate(Level::Judgement, "click", json!({ "ref": "ref_2" }), &page),
        Gate::Allow
    );
    assert_eq!(
        gate(Level::Judgement, "click", json!({ "ref": "ref_1" }), &page),
        Gate::Ask
    );
    assert_eq!(
        gate(Level::GoHard, "click", json!({ "ref": "ref_1" }), &page),
        Gate::Ask
    );
    // A page that isn't http(s) asks.
    assert_eq!(
        gate(
            Level::Judgement,
            "open",
            json!({ "url": "file:///etc/passwd" }),
            &page
        ),
        Gate::Ask
    );
    // At "Check with me often" every interaction asks.
    assert_eq!(
        gate(Level::Often, "click", json!({ "ref": "ref_2" }), &page),
        Gate::Ask
    );
}

#[test]
fn own_browser_helpers_cover_the_users_chrome() {
    let tool = format!("{USER_CHROME_SERVER}click");
    assert!(browser_gate::is_own_browser(&tool));
    assert_eq!(
        browser_gate::own_page_key("ops", &tool).as_deref(),
        Some("chrome:ops")
    );
    assert!(!browser_gate::is_own_browser(
        "mcp__claude-in-chrome__computer"
    ));
    let (title, said) = browser_gate::describe_agents(
        &format!("{USER_CHROME_SERVER}open"),
        &json!({ "url": "https://x.com/" }),
        &Page::default(),
    );
    assert!(!title.is_empty());
    assert!(!said.contains("agents' browser"), "{said}");
}

#[test]
fn a_call_that_names_no_tab_acts_in_the_one_used_last() {
    let tab = |id: i64| Owned {
        profile: "p".into(),
        tab_id: id,
        url: format!("https://example.com/{id}"),
        title: String::new(),
    };
    let mine = [tab(1), tab(2), tab(3)];
    let id = |active, named| pick_tab(&mine, active, named).map(|t| t.tab_id);
    assert_eq!(id(Some(1), None), Some(1));
    assert_eq!(id(Some(1), Some(2)), Some(2));
    // The one used last was closed, or none was used yet: the newest.
    assert_eq!(id(Some(9), None), Some(3));
    assert_eq!(id(None, None), Some(3));
    // Not one of its tabs: unknown, never a guess.
    assert_eq!(id(Some(1), Some(9)), None);
}

#[test]
fn a_sign_in_page_says_where_to_go() {
    let t = Owned {
        profile: "p".into(),
        tab_id: 5,
        url: "https://accounts.example.com/signin?continue=x".into(),
        title: "Sign in".into(),
    };
    let line = where_line(&t);
    assert!(line.starts_with("Tab 5 · Sign in · https://accounts.example.com/"));
    assert!(line.contains("request_login"));
    let t = Owned {
        title: String::new(),
        url: "https://example.com/".into(),
        ..t
    };
    assert_eq!(where_line(&t), "Tab 5 · (untitled) · https://example.com/");
}

#[test]
fn with_no_chrome_connected_it_says_so() {
    let e = run("nobody-here", "Nobody", "tabs", &json!({}), None).unwrap_err();
    assert!(e.contains("isn't connected"), "{e}");
    assert_eq!(
        run("nobody-here", "Nobody", "browsers", &json!({}), None).unwrap()[0]["text"],
        "No Chrome is connected right now."
    );
}

#[tokio::test]
async fn the_server_answers_mcp() {
    let a = agent();
    let init = dispatch(None, &a, Some(1), &json!({ "jsonrpc": "2.0", "id": 1, "method": "initialize", "params": { "protocolVersion": "2025-06-18" } })).await;
    assert_eq!(init["result"]["serverInfo"]["name"], SERVER_KEY);
    assert_eq!(init["result"]["protocolVersion"], "2025-06-18");
    let list = dispatch(
        None,
        &a,
        Some(1),
        &json!({ "jsonrpc": "2.0", "id": 2, "method": "tools/list" }),
    )
    .await;
    assert_eq!(
        list["result"]["tools"].as_array().unwrap().len(),
        TOOLS.len()
    );
    let unknown = dispatch(None, &a, Some(1), &json!({ "jsonrpc": "2.0", "id": 3, "method": "tools/call", "params": { "name": "javascript_tool" } })).await;
    assert_eq!(unknown["error"]["code"], -32602);
}

#[test]
fn the_extension_relays_exactly_the_page_logics_methods_and_expressions() {
    let js = std::fs::read_to_string(
        std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("../chrome-extension/extension/src/cdp.js"),
    )
    .unwrap();
    for m in crate::agent_browser::page::METHODS {
        assert!(js.contains(&format!("'{m}'")), "cdp.js doesn't relay {m}");
    }
    for e in crate::agent_browser::page::EXPRESSIONS {
        // A double-quoted literal (the expression has single quotes in it),
        // or a single-quoted one (Prettier's choice when it doesn't).
        let double = serde_json::to_string(e).unwrap();
        let single = format!("'{e}'");
        assert!(
            js.contains(&double) || (!e.contains('\'') && js.contains(&single)),
            "cdp.js doesn't allow {double}"
        );
    }
    for f in crate::agent_browser::page::FUNCTIONS {
        let double = serde_json::to_string(f).unwrap();
        assert!(js.contains(&double), "cdp.js doesn't allow {double}");
    }
    // Nothing else: every quoted CDP method in the file is one of ours, a
    // domain the extension switches on itself (and the focus it pretends
    // the agents' window has), or an event it keeps for read_console /
    // read_network.
    let own = [
        "Emulation.setFocusEmulationEnabled",
        "Page.enable",
        "DOM.enable",
        "Accessibility.enable",
        "Runtime.enable",
        "Network.enable",
        "Runtime.consoleAPICalled",
        "Runtime.exceptionThrown",
        "Network.requestWillBeSent",
        "Network.responseReceived",
        "Network.loadingFailed",
    ];
    let re = regex::Regex::new(r"'([A-Z][A-Za-z]+\.[a-z][A-Za-z]+)'").unwrap();
    for c in re.captures_iter(&js) {
        let m = &c[1];
        assert!(
            crate::agent_browser::page::METHODS.contains(&m) || own.contains(&m),
            "cdp.js allows {m}, which the app never sends"
        );
    }
    // Those are never the app's to send.
    for m in own {
        assert!(!crate::agent_browser::page::METHODS.contains(&m));
    }
}

#[test]
fn the_smallest_control_under_a_click_names_it() {
    let q = |x0: f64, y0: f64, x1: f64, y1: f64| vec![x0, y0, x1, y0, x1, y1, x0, y1];
    let boxes = vec![
        ("group \"Form\"".to_string(), q(0.0, 0.0, 500.0, 500.0)),
        ("radio \"Yes\"".to_string(), q(100.0, 670.0, 130.0, 700.0)),
        ("button \"Next\"".to_string(), q(400.0, 450.0, 480.0, 480.0)),
    ];
    let under = |x: f64, y: f64| {
        crate::agent_browser::page::smallest_under(&boxes, x, y).map(|i| boxes[i].0.clone())
    };
    assert_eq!(under(114.0, 683.0).as_deref(), Some("radio \"Yes\""));
    assert_eq!(under(420.0, 460.0).as_deref(), Some("button \"Next\""));
    assert_eq!(under(50.0, 50.0), None);
    assert_eq!(under(900.0, 900.0), None);
}

#[test]
fn a_project_tab_or_terminal_still_asks_before_it_sends_even_unleashed() {
    use crate::agents::browser_gate::session_level;
    assert_eq!(session_level(Level::FullSend), Level::GoHard);
    for l in [Level::Often, Level::Judgement, Level::GoHard] {
        assert_eq!(session_level(l), l, "below Unleashed: the team's own");
    }
    let mut page = Page::default();
    page.url = Some("https://mail.google.com/mail/u/0/#inbox".into());
    page.refs.insert("ref_1".into(), "button \"Send\"".into());
    page.refs.insert("ref_2".into(), "link \"Inbox\"".into());
    let s = super::super::sessions::Session {
        id: super::super::sessions::TERMINAL_ID.into(),
        label: "Terminal".into(),
        kind: super::super::sessions::Kind::Terminal,
    };
    let who = super::super::sessions::agent_of(&s);
    let at = session_level(Level::FullSend);
    let send = json!({ "ref": "ref_1" });
    assert_eq!(
        gate_user_chrome_with(true, at, &who, "click", &send, false, &page),
        Gate::Ask
    );
    let look = json!({ "ref": "ref_2" });
    assert_eq!(
        gate_user_chrome_with(true, at, &who, "click", &look, false, &page),
        Gate::Allow
    );
    assert_eq!(
        crate::agents::mcp::session_card_title("Terminal", "Send in Gmail"),
        "Terminal: Send in Gmail"
    );
}

#[test]
fn reading_the_console_and_requests_is_free_at_every_level() {
    let page = Page::default();
    for level in [
        Level::Often,
        Level::Judgement,
        Level::GoHard,
        Level::FullSend,
    ] {
        for name in ["read_console", "read_network"] {
            assert_eq!(
                gate(level, name, json!({ "tab": 3, "limit": 10 }), &page),
                Gate::Allow,
                "{name} at {level:?}"
            );
        }
    }
    let (n, _) = browser_gate::agents_equivalent("read_console", &json!({}));
    assert_eq!(n, "read_console_messages");
    let (n, _) = browser_gate::agents_equivalent("read_network", &json!({}));
    assert_eq!(n, "read_network_requests");
}

fn logged(started: bool, entries: Value) -> Logged {
    let mut l: Logged = serde_json::from_value(json!({ "entries": entries })).unwrap();
    l.started = started;
    l
}

#[test]
fn console_lines_say_level_text_and_where() {
    let got = logged(
        false,
        json!([
            { "seq": 1, "t": 0, "level": "log", "text": "booted", "source": "" },
            { "seq": 2, "t": 0, "level": "warn", "text": "slow\nrender", "source": "https://a.test/app.js:12" },
            { "seq": 3, "t": 0, "level": "error", "text": "TypeError: x is undefined", "source": "https://a.test/app.js:40" },
        ]),
    );
    assert_eq!(
        console_text(&got, None, 50, &[]),
        "[log] booted\n[warn] slow render (https://a.test/app.js:12)\n[error] TypeError: x is undefined (https://a.test/app.js:40)"
    );
    assert_eq!(
        console_text(&got, Some("error"), 50, &[]),
        "[error] TypeError: x is undefined (https://a.test/app.js:40)"
    );
    assert_eq!(
        console_text(&got, Some("warning"), 50, &[]),
        "[warn] slow render (https://a.test/app.js:12)"
    );
    // The newest, with a count of what's left out.
    assert_eq!(
        console_text(&got, None, 1, &[]),
        "(2 older not shown)\n[error] TypeError: x is undefined (https://a.test/app.js:40)"
    );
    assert_eq!(
        console_text(&got, Some("debug"), 50, &[]),
        "No debug messages in this tab's console."
    );
    assert_eq!(
        console_text(&logged(false, json!([])), None, 50, &[]),
        "This tab's console is empty."
    );
    // Just attached: says recording started, not "empty".
    assert!(
        console_text(&logged(true, json!([])), None, 50, &[]).starts_with("Nothing recorded yet")
    );
}

#[test]
fn request_lines_say_method_status_and_address() {
    let got = logged(
        false,
        json!([
            { "seq": 1, "method": "GET", "url": "https://a.test/", "status": 200 },
            { "seq": 2, "method": "POST", "url": "https://a.test/api", "status": 500 },
            { "seq": 3, "method": "GET", "url": "https://cdn.test/x.js", "failed": "net::ERR_BLOCKED_BY_CLIENT" },
            { "seq": 4, "method": "GET", "url": "https://a.test/slow" },
        ]),
    );
    assert_eq!(
        network_text(&got, false, 50, &[]),
        "GET 200 https://a.test/\nPOST 500 https://a.test/api\nGET failed (net::ERR_BLOCKED_BY_CLIENT) https://cdn.test/x.js\nGET pending https://a.test/slow"
    );
    assert_eq!(
        network_text(&got, true, 50, &[]),
        "POST 500 https://a.test/api\nGET failed (net::ERR_BLOCKED_BY_CLIENT) https://cdn.test/x.js"
    );
    assert_eq!(
        network_text(
            &logged(
                false,
                json!([{ "method": "GET", "url": "https://a.test/", "status": 200 }])
            ),
            true,
            50,
            &[]
        ),
        "No failed requests in this tab."
    );
}

#[test]
fn sessions_are_told_to_ask_the_user_to_sign_in_not_request_login() {
    let r = session_initialize_result(None);
    let i = r["instructions"].as_str().unwrap();
    assert!(i.contains("ask the user to sign in"));
    assert!(!i.contains("request_login"));
    assert_eq!(r["serverInfo"]["name"], SERVER_KEY);
}

#[test]
fn an_older_extension_is_told_apart_from_a_failure() {
    assert!(crate::user_chrome::older("0.1.2", LOGS_SINCE));
    assert!(!crate::user_chrome::older("0.1.3", LOGS_SINCE));
    let line = logs_need_update("0.1.1");
    assert!(line.contains("0.1.1") && line.contains(LOGS_SINCE));
    // The extension's own version is the one this build ships.
    let manifest: Value = serde_json::from_str(
        &std::fs::read_to_string(
            std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
                .join("../chrome-extension/extension/manifest.json"),
        )
        .unwrap(),
    )
    .unwrap();
    assert!(!crate::user_chrome::older(
        manifest["version"].as_str().unwrap(),
        LOGS_SINCE
    ));
}

#[test]
fn the_logs_op_has_the_shape_the_extension_reads() {
    let op = Op::TabLogs {
        agent: "ops".into(),
        tab_id: 3,
        log: "network".into(),
        since: None,
        limit: Some(200),
    };
    assert_eq!(
        serde_json::to_value(&op).unwrap(),
        json!({ "kind": "tab_logs", "agent": "ops", "tab_id": 3, "log": "network", "since": null, "limit": 200 })
    );
    assert_eq!(op.agent(), Some("ops"));
}

#[test]
fn a_click_on_a_native_dropdown_is_told_apart_from_a_list() {
    let d = |name: &str, attrs: Value| json!({ "node": { "nodeName": name, "attributes": attrs } });
    assert_eq!(
        dropdown_kind(&d("SELECT", json!(["id", "status"]))),
        Dropdown::Select
    );
    assert_eq!(dropdown_kind(&d("select", json!([]))), Dropdown::Select);
    assert_eq!(
        dropdown_kind(&d("OPTION", json!(["value", "pub"]))),
        Dropdown::Option
    );
    // Shown as a list: its options are on the page, clicked as usual.
    assert_eq!(
        dropdown_kind(&d("SELECT", json!(["multiple", ""]))),
        Dropdown::No
    );
    assert_eq!(
        dropdown_kind(&d("SELECT", json!(["size", "5"]))),
        Dropdown::No
    );
    assert_eq!(
        dropdown_kind(&d("SELECT", json!(["size", "1"]))),
        Dropdown::Select
    );
    assert_eq!(
        dropdown_kind(&d("DIV", json!(["role", "combobox"]))),
        Dropdown::No
    );
    assert_eq!(dropdown_kind(&json!({})), Dropdown::No);
    assert!(maybe_dropdown("combobox \"Status\""));
    assert!(maybe_dropdown("option \"Draft\""));
    assert!(!maybe_dropdown("button \"Publish\""));
}

#[test]
fn enter_with_type_needs_a_ref_and_says_why_it_was_not_pressed() {
    assert!(precheck("type", &json!({"text": "a", "enter": true})).is_err());
    assert!(precheck("type", &json!({"text": "a", "enter": true, "ref": "ref_1"})).is_ok());
    assert!(precheck("type", &json!({"text": "a"})).is_ok());
    assert!(precheck("click", &json!({"enter": true})).is_ok());
    assert!(enter_not_pressed("form", "0.1.4").contains("submit its form"));
    assert!(enter_not_pressed("rich", "0.1.4").contains("editor"));
    let old = enter_not_pressed("old", "0.1.3");
    assert!(old.contains("0.1.3") && old.contains(FORMS_SINCE), "{old}");
    assert!(enter_not_pressed("other", "0.1.4").contains("press Enter"));
}

#[test]
fn an_older_extension_is_named_for_the_form_tools() {
    assert!(crate::user_chrome::older("0.1.3", FORMS_SINCE));
    assert!(!crate::user_chrome::older("0.1.4", FORMS_SINCE));
    let line = forms_need_update("0.1.3", "upload a file");
    assert!(
        line.contains("0.1.3") && line.contains(FORMS_SINCE) && line.contains("Nothing was done")
    );
    // A refusal from the extension reads as that, other errors as they are.
    assert_eq!(
        refused_means_update(
            "The extension refused that (x).".into(),
            "0.1.3",
            "upload a file"
        ),
        line
    );
    assert_eq!(refused_means_update("Other".into(), "0.1.3", "x"), "Other");
    // This build ships an extension new enough.
    let manifest: Value = serde_json::from_str(
        &std::fs::read_to_string(
            std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
                .join("../chrome-extension/extension/manifest.json"),
        )
        .unwrap(),
    )
    .unwrap();
    assert!(!crate::user_chrome::older(
        manifest["version"].as_str().unwrap(),
        FORMS_SINCE
    ));
}

#[test]
fn select_answers_say_what_happened() {
    use crate::agent_browser::page::Selected;
    let ok = selected_answer(Selected::Chosen("Published".into()), "pub").unwrap();
    assert!(ok[0]["text"]
        .as_str()
        .unwrap()
        .contains("Selected “Published”"));
    let e = selected_answer(
        Selected::Options(vec!["Draft".into(), "Published".into()]),
        "Gone",
    )
    .unwrap_err();
    assert!(
        e.contains("“Gone”") && e.contains("“Draft”, “Published”"),
        "{e}"
    );
    let e = selected_answer(Selected::Options(vec!["A".into()]), "").unwrap_err();
    assert!(e.starts_with("Say which option"), "{e}");
    assert!(selected_answer(Selected::NotSelect, "x")
        .unwrap_err()
        .contains("Click it to open"));
}

#[test]
fn uploads_come_only_from_the_agents_folder_or_a_project_and_never_a_secret() {
    let base = std::env::temp_dir().join(format!("uc-upload-{}", std::process::id()));
    let home = base.join("home");
    let project = base.join("project");
    let elsewhere = base.join("elsewhere");
    for d in [&home, &project, &elsewhere] {
        std::fs::create_dir_all(d).unwrap();
    }
    std::fs::write(home.join("report.pdf"), b"%PDF").unwrap();
    std::fs::write(project.join("hero.png"), b"png").unwrap();
    std::fs::write(project.join(".env"), b"KEY=1").unwrap();
    std::fs::write(elsewhere.join("x.png"), b"png").unwrap();
    let roots = vec![home.clone(), project.clone()];
    assert!(
        uploadable("report.pdf", &home, &roots).is_ok(),
        "relative to its home"
    );
    assert!(uploadable(project.join("hero.png").to_str().unwrap(), &home, &roots).is_ok());
    let e = uploadable(elsewhere.join("x.png").to_str().unwrap(), &home, &roots).unwrap_err();
    assert!(e.contains("only upload files"), "{e}");
    let e = uploadable(project.join(".env").to_str().unwrap(), &home, &roots).unwrap_err();
    assert!(e.contains("Nothing was uploaded"), "{e}");
    // Through a link, judged where it lands.
    #[cfg(unix)]
    {
        std::os::unix::fs::symlink(elsewhere.join("x.png"), home.join("link.png")).unwrap();
        assert!(uploadable("link.png", &home, &roots).is_err());
    }
    let _ = std::fs::remove_dir_all(&base);
    assert_eq!(file_mime("a.PDF"), "application/pdf");
    assert_eq!(file_mime("clip.mov"), "video/quicktime");
    assert_eq!(
        file_mime("x.docx"),
        "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
    );
    assert_eq!(file_mime("noext"), "application/octet-stream");
}

#[test]
fn console_and_request_lines_never_carry_a_secret() {
    let known = vec!["fictional-kept-value-9876".to_string()];
    let net = logged(
        false,
        json!([
            { "method": "GET", "url": "https://app.test/callback?code=4%2F0AbCdEf123&state=xyz#access_token=ya29.fictionalAbCdEf0123456789", "status": 302 },
            { "method": "GET", "url": "https://app.test/magic?t=a1b2c3d4e5f6", "status": 200 },
            { "method": "POST", "url": "https://user:hunter2@api.test/v1/fictional-kept-value-9876/x", "status": 401 },
        ]),
    );
    assert_eq!(
        network_text(&net, false, 50, &known),
        "GET 302 https://app.test/callback?code=…&state=…#…\nGET 200 https://app.test/magic?t=…\nPOST 401 https://api.test/v1/[hidden]/x"
    );
    let con = logged(
        false,
        json!([
            { "level": "log", "text": "signed in, token=abcdef123456 next", "source": "https://app.test/a.js?v=fictionalcache:3" },
            { "level": "log", "text": "header Authorization: Bearer abcdefgh12345678" },
            { "level": "error", "text": "fetch https://app.test/cb?code=XYZ123abc failed." },
            { "level": "log", "text": "{\"access_token\":\"ghp_ABCDEFGHIJKLMNOPQRSTUVWXYZ0123\"}" },
            { "level": "log", "text": "kept fictional-kept-value-9876 here" },
        ]),
    );
    let out = console_text(&con, None, 50, &known);
    for leak in [
        "abcdef123456",
        "abcdefgh12345678",
        "XYZ123abc",
        "ghp_",
        "fictional-kept-value-9876",
        "fictionalcache",
    ] {
        assert!(!out.contains(leak), "{leak} in:\n{out}");
    }
    assert!(
        out.contains("[log] signed in, token=[hidden] next (https://app.test/a.js?v=…)"),
        "{out}"
    );
    assert!(
        out.contains("fetch https://app.test/cb?code=… failed."),
        "{out}"
    );
}

#[test]
fn console_lines_hide_schemes_cookies_bare_queries_escaped_json_and_link_tokens() {
    let tok = "c4x1a2b3c4d5e6f7a8b9c0d1e2f3a4b5c6d7e8";
    let con = logged(
        false,
        json!([
            { "level": "log", "text": "Authorization: Basic dXNlcjpwYXNzd29yZA==" },
            { "level": "log", "text": "authorization=Digest fictionaldigest99 ok" },
            { "level": "log", "text": "Authorization: Token token=\"abc123secret\"" },
            { "level": "log", "text": "value: Bearer abc123def456" },
            { "level": "log", "text": "Authorization: Digest username=\"ana\", response=\"fictionalresp77\"" },
            { "level": "log", "text": "Cookie: theme=dark; connect.sid=s%3Aabcfictional; _gh_sess=fictional42" },
            { "level": "log", "text": "document.cookie = \"_gh_sess=fictional43; path=/\"" },
            { "level": "error", "text": "fetch /auth/callback?code=4/0AbCfictional&t=a1b2c3d4e5 failed" },
            { "level": "log", "text": "{\\\"access_token\\\":\\\"xyz123456fictional\\\"}" },
            { "level": "log", "text": "{\"password\": \"correct horse battery\"}" },
            { "level": "log", "text": format!("open https://app.test/reset/MQ/{tok} now") },
        ]),
    );
    let out = console_text(&con, None, 50, &[]);
    for leak in [
        "dXNlcjpwYXNzd29yZA",
        "fictionaldigest99",
        "abc123secret",
        "abc123def456",
        "fictionalresp77",
        "abcfictional",
        "fictional42",
        "fictional43",
        "4/0AbCfictional",
        "a1b2c3d4e5",
        "xyz123456fictional",
        "horse",
        "battery",
        "/MQ/",
        tok,
    ] {
        assert!(!out.contains(leak), "{leak} in:\n{out}");
    }
    assert!(out.contains("Authorization: Basic [hidden]"), "{out}");
    assert!(
        out.contains("fetch /auth/callback?code=…&t=… failed"),
        "{out}"
    );
    assert!(
        out.contains("https://app.test/reset/[hidden]/[hidden] now"),
        "{out}"
    );
    assert!(out.contains("\"password\": \"[hidden]\""), "{out}");
}

#[test]
fn request_lines_hide_link_tokens_and_keep_ordinary_paths() {
    let magic = "a1B2c3D4e5F6g7H8i9J0k1L2m3N4o5P6q7R8s9T0";
    let net = logged(
        false,
        json!([
            { "method": "GET", "url": format!("https://app.test/magic/{magic}"), "status": 200 },
            { "method": "GET", "url": "https://app.test/users/123/settings", "status": 200 },
            { "method": "GET", "url": "https://app.test/posts/2b6e1c4a-9f3d-4e8b-a1c2-3d4e5f6a7b8c", "status": 200 },
            { "method": "GET", "url": "https://app.test/reset/MQ/c4x1a2b3c4d5e6f7a8b9c0d1e2f3a4b5c6d7e8", "status": 200 },
        ]),
    );
    assert_eq!(
        network_text(&net, false, 50, &[]),
        "GET 200 https://app.test/magic/[hidden]\nGET 200 https://app.test/users/123/settings\nGET 200 https://app.test/posts/2b6e1c4a-9f3d-4e8b-a1c2-3d4e5f6a7b8c\nGET 200 https://app.test/reset/[hidden]/[hidden]"
    );
}

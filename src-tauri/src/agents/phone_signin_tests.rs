use super::*;
use serde_json::json;

const SECRET: &str = "hunter2-correct-horse";

fn opening(device: &str) -> Opening {
    Opening {
        device_id: device.into(),
        device_name: "Sam’s iPhone".into(),
        agent_id: "agent-1".into(),
        request_id: "req-1".into(),
        scope: Scope::for_site("www.figma.com"),
    }
}

fn geom() -> Option<FrameGeom> {
    Some(FrameGeom {
        width: 1000,
        height: 640,
        scale: 2.0,
    })
}

/* ---------------------------------------------------------------- scope */

#[test]
fn the_tab_may_be_on_the_site_and_its_sign_in_providers_only() {
    let figma = Scope::for_site("www.figma.com");
    assert_eq!(figma.domain, "figma.com");
    for ok in [
        "https://www.figma.com/login",
        "https://figma.com/",
        "https://help.figma.com/x",
        "https://accounts.google.com/o/oauth2/v2/auth?client_id=x&redirect_uri=https://www.figma.com/finish",
        "https://login.microsoftonline.com/common/oauth2",
        "https://appleid.apple.com/auth/authorize",
        "https://acme.okta.com/login",
        "https://github.com/login/oauth/authorize",
    ] {
        assert!(figma.allows(ok), "{ok}");
    }
    for no in [
        // Lookalikes and tricks.
        "https://figma.com.evil.test/login",
        "https://evilfigma.com/",
        "https://www.figma.com@evil.test/",
        "https://okta.com.evil.test/",
        "https://accounts.google.com.evil.test/",
        // Not https, not the web.
        "http://www.figma.com/login",
        "chrome://settings",
        "file:///etc/passwd",
        "javascript:alert(1)",
        "about:blank",
        // Somewhere else entirely.
        "https://mail.google.com/mail/u/0/",
        "https://example.com/",
        "",
    ] {
        assert!(!figma.allows(no), "{no}");
    }
}

#[test]
fn a_google_site_is_its_own_domain_and_x_signs_in_on_twitter_too() {
    let gmail = Scope::for_site("mail.google.com");
    assert_eq!(gmail.domain, "google.com");
    assert!(gmail.allows("https://mail.google.com/mail/u/0/"));
    assert!(gmail.allows("https://accounts.google.com/signin"));
    let x = Scope::for_site("x.com");
    assert!(x.allows("https://twitter.com/i/flow/login"));
    assert!(!Scope::for_site("www.figma.com").allows("https://twitter.com/"));
}

#[test]
fn it_opens_on_the_account_page_or_the_front_page() {
    assert_eq!(
        start_url("figma", "www.figma.com"),
        "https://www.figma.com/files/recents-and-sharing"
    );
    assert_eq!(start_url("acme", "acme.example"), "https://acme.example/");
}

/* ---------------------------------------------------------------- input */

#[test]
fn what_is_typed_never_shows_in_debug_or_in_an_op() {
    for secure in [true, false] {
        let i = Input::Type {
            text: SECRET.into(),
            secure,
        };
        let d = format!("{i:?}");
        assert!(!d.contains(SECRET) && !d.contains("hunter"), "{d}");
        assert!(d.contains(&SECRET.chars().count().to_string()));
        let op = Op::Input {
            session_id: "s".into(),
            input: i,
        };
        assert!(!format!("{op:?}").contains(SECRET));
        assert!(!format!("{op:#?}").contains(SECRET));
    }
}

#[test]
fn refusals_never_quote_what_was_typed() {
    let long = Input::Type {
        text: format!("{SECRET}{}", "x".repeat(MAX_TEXT)),
        secure: true,
    };
    let why = long.check(geom()).unwrap_err();
    assert!(!why.contains(SECRET));
    let control = Input::Type {
        text: format!("{SECRET}\n"),
        secure: true,
    };
    assert!(!control.check(geom()).unwrap_err().contains(SECRET));
    assert!(Input::Type {
        text: String::new(),
        secure: false
    }
    .check(geom())
    .is_err());
    assert!(Input::Type {
        text: SECRET.into(),
        secure: true
    }
    .check(geom())
    .is_ok());
}

#[test]
fn taps_are_inside_the_frame_and_mapped_onto_the_tab() {
    assert!(Input::Tap { x: 10.0, y: 10.0 }.check(None).is_err());
    assert!(Input::Tap { x: -1.0, y: 10.0 }.check(geom()).is_err());
    assert!(Input::Tap { x: 1001.0, y: 10.0 }.check(geom()).is_err());
    assert!(Input::Tap {
        x: f64::NAN,
        y: 1.0
    }
    .check(geom())
    .is_err());
    let tap = Input::Tap { x: 100.4, y: 50.0 };
    assert!(tap.check(geom()).is_ok());
    let (tool, args) = tap.call(7, geom(), "https://www.figma.com/login");
    assert_eq!(tool, "computer");
    assert_eq!(
        args,
        json!({ "action": "left_click", "coordinate": [201, 100], "tabId": 7 })
    );
    let scroll = Input::Scroll {
        x: 10.0,
        y: 10.0,
        direction: Direction::Down,
        amount: 11,
    };
    assert!(scroll.check(geom()).is_err());
}

#[test]
fn keys_are_a_short_list_with_no_shortcuts() {
    for bad in [
        json!({ "kind": "key", "key": "cmd+l" }),
        json!({ "kind": "key", "key": "cmd+w" }),
        json!({ "kind": "key", "key": "F12" }),
        json!({ "kind": "navigate", "url": "https://evil.test" }),
        json!({ "kind": "javascript", "text": "1" }),
    ] {
        assert!(
            serde_json::from_value::<Input>(bad.clone()).is_err(),
            "{bad}"
        );
    }
    let enter: Input = serde_json::from_value(json!({ "kind": "key", "key": "enter" })).unwrap();
    assert_eq!(
        enter.call(3, None, "").1,
        json!({ "action": "key", "text": "Enter", "tabId": 3 })
    );
    let back: Input = serde_json::from_value(json!({ "kind": "back" })).unwrap();
    assert_eq!(back.call(3, None, "").0, "navigate");
    assert_eq!(back.call(3, None, "").1["url"], "back");
    // Reload goes where the tab already is: the phone names no URL.
    let reload: Input = serde_json::from_value(json!({ "kind": "reload" })).unwrap();
    assert_eq!(
        reload.call(3, None, "https://www.figma.com/login").1["url"],
        "https://www.figma.com/login"
    );
}

/* ---------------------------------------------------------------- table */

#[test]
fn only_the_device_that_began_it_can_use_it() {
    let now = Instant::now();
    let mut t: Table<()> = Table::default();
    let (id, _) = t.begin(opening("phone-a"), (), now, 0).ok().unwrap();
    assert!(t.check("phone-a", &id, now).is_ok());
    assert_eq!(t.check("phone-b", &id, now).err(), Some(Refusal::NotYours));
    assert_eq!(t.touch("phone-b", &id, now), Err(Refusal::NotYours));
    // Another device's refusal leaves it alone.
    assert!(t.check("phone-a", &id, now).is_ok());
    assert_eq!(
        t.check("phone-a", "signin_guess", now).err(),
        Some(Refusal::Gone)
    );
}

#[test]
fn one_at_a_time_and_another_phone_is_refused() {
    let now = Instant::now();
    let mut t: Table<u8> = Table::default();
    let (first, _) = t.begin(opening("phone-a"), 1, now, 0).ok().unwrap();
    let Err((why, back)) = t.begin(opening("phone-b"), 2, now, 0) else {
        panic!("a second phone got in");
    };
    assert_eq!((why, back), (Refusal::Busy, 2));
    // The same phone starting again replaces its own (and gets it back to close).
    let (second, replaced) = t.begin(opening("phone-a"), 3, now, 0).ok().unwrap();
    assert_ne!(first, second);
    assert_eq!(replaced.map(|l| l.extra), Some(1));
    assert_eq!(t.check("phone-a", &first, now).err(), Some(Refusal::Gone));
}

#[test]
fn five_idle_minutes_end_it_and_input_keeps_it_going() {
    let start = Instant::now();
    let mut t: Table<()> = Table::default();
    let (id, _) = t.begin(opening("phone-a"), (), start, 0).ok().unwrap();
    let four = start + Duration::from_secs(4 * 60);
    t.touch("phone-a", &id, four).unwrap();
    // Eight minutes in, four since the last input: still going.
    let eight = start + Duration::from_secs(8 * 60);
    assert!(t.check("phone-a", &id, eight).is_ok());
    assert!(t.expire(eight).is_none());
    // Five since the last input: gone, and it says why.
    let nine = four + IDLE;
    assert_eq!(t.check("phone-a", &id, nine).err(), Some(Refusal::TimedOut));
    assert!(t.current().is_none());
    // A frame poll isn't input: looking alone doesn't keep it open.
    let (id, _) = t.begin(opening("phone-a"), (), start, 0).ok().unwrap();
    for m in 1..5 {
        assert!(t
            .check("phone-a", &id, start + Duration::from_secs(m * 60))
            .is_ok());
    }
    assert!(t.expire(start + IDLE).is_some());
}

#[test]
fn twenty_minutes_ends_it_however_busy() {
    let start = Instant::now();
    let mut t: Table<()> = Table::default();
    let (id, _) = t.begin(opening("phone-a"), (), start, 0).ok().unwrap();
    for m in 1..20 {
        t.touch("phone-a", &id, start + Duration::from_secs(m * 60))
            .unwrap();
    }
    assert_eq!(
        t.touch("phone-a", &id, start + MAX_AGE),
        Err(Refusal::TimedOut)
    );
}

#[test]
fn an_expired_session_lets_another_phone_in() {
    let start = Instant::now();
    let mut t: Table<()> = Table::default();
    t.begin(opening("phone-a"), (), start, 0).ok().unwrap();
    assert!(t.begin(opening("phone-b"), (), start + IDLE, 0).is_ok());
}

#[test]
fn the_desk_can_stop_any_session() {
    let now = Instant::now();
    let mut t: Table<()> = Table::default();
    let (id, _) = t.begin(opening("phone-a"), (), now, 0).ok().unwrap();
    assert!(t.take("other").is_none());
    assert!(t.take_any().is_some());
    assert_eq!(t.check("phone-a", &id, now).err(), Some(Refusal::Gone));
}

/* --------------------------------------------------------------- frames */

#[test]
fn a_screenshot_becomes_a_jpeg_no_wider_than_the_phone_needs() {
    use base64::Engine as _;
    let mut png = Vec::new();
    image::RgbImage::from_pixel(2000, 1250, image::Rgb([200, 200, 200]))
        .write_to(&mut std::io::Cursor::new(&mut png), image::ImageFormat::Png)
        .unwrap();
    let result = json!({ "content": [
        { "type": "text", "text": "Took a screenshot" },
        { "type": "image", "mimeType": "image/png", "data": base64::engine::general_purpose::STANDARD.encode(&png) },
    ]});
    let (jpeg, g) = scale_frame(&result).unwrap();
    assert_eq!(&jpeg[..2], &[0xFF, 0xD8]);
    assert_eq!((g.width, g.height), (FRAME_WIDTH, 625));
    assert!((g.scale - 2.0).abs() < 1e-9);
    assert!(scale_frame(&json!({ "content": [{ "type": "text", "text": "no" }] })).is_err());
}

#[test]
fn chromes_own_permission_prompt_is_recognised() {
    assert!(waiting_on_mac("No response to the Claude in Chrome permission prompt before it timed out, so the action was not run."));
    assert!(!waiting_on_mac("Navigation failed"));
}

#[test]
fn the_wire_shapes() {
    let f = Frame::empty(FrameState::Outside, Some("example.com".into()));
    assert_eq!(
        serde_json::to_value(&f).unwrap(),
        json!({ "state": "outside", "host": "example.com", "width": 0, "height": 0 })
    );
    let f = Frame {
        state: FrameState::Blocked,
        host: Some("accounts.google.com".into()),
        image: Some("x".into()),
        width: 780,
        height: 540,
        seq: Some(4),
        secure: true,
        blocked: Some("Google won't.".into()),
    };
    assert_eq!(
        serde_json::to_value(&f).unwrap(),
        json!({ "state": "blocked", "host": "accounts.google.com", "image": "x", "width": 780,
                "height": 540, "seq": 4, "secure": true, "blocked": "Google won't." })
    );
    let b = Begun {
        session_id: "s".into(),
        domain: "figma.com".into(),
        title: "Figma".into(),
        idle_seconds: 300,
        via: Via::AgentsBrowser,
        frame_gap_ms: 30,
    };
    assert_eq!(serde_json::to_value(&b).unwrap()["via"], "agents_browser");
    assert_eq!(serde_json::to_value(Via::MacWindow).unwrap(), "mac_window");
    assert_eq!(
        serde_json::to_value(Outcome::SignedOut).unwrap(),
        json!("signed_out")
    );
}

/* ------------------------------------------------------ who can call it */

#[test]
fn no_agent_tool_reaches_it() {
    // The agents' MCP tools (every role's list) name nothing that drives a
    // phone sign-in: it's a companion method, for a paired phone only.
    let src = include_str!("mcp.rs");
    for word in ["signin", "phone_signin", "sign_in_from"] {
        assert!(
            !src.contains(&format!("name: \"{word}")),
            "an agent tool named {word}"
        );
    }
    assert!(!src.contains("phone_signin::"));
}

#[test]
fn agents_are_kept_out_of_the_browser_while_it_runs() {
    use super::super::browser_gate::{while_phone_signs_in, Gate, PHONE_SIGNIN_REFUSAL};
    assert_eq!(
        while_phone_signs_in(true),
        Some(Gate::Refuse(PHONE_SIGNIN_REFUSAL.into()))
    );
    assert_eq!(while_phone_signs_in(false), None);
    // `gate` asks it first, before any level or rule.
    let src = include_str!("browser_gate.rs");
    let gate = &src[src.find("pub fn gate(").unwrap()..];
    // (The agents' own browser is decided first, on its own prefix.)
    let gate = &gate[gate.find("if !tool.starts_with(SERVER)").unwrap()..];
    let check = gate
        .find("while_phone_signs_in(super::phone_signin::live())")
        .unwrap();
    assert!(check < gate.find("independence::for_turn").unwrap());
}

/* -------------------------------------------- the agents' browser way */

#[test]
fn an_older_phone_never_signs_in_through_the_agents_browser_while_turns_cant_use_it() {
    // #69: Chrome is on this Mac (the agents' browser could open), but no
    // turn gets the agents' browser, so a sign-in there is one no agent can
    // use. An older phone's "Sign in from here" on a card that offers the
    // user's Chrome goes to the user's Chrome instead.
    assert!(!crate::agents::connections::AGENTS_BROWSER_FOR_TURNS);
    assert_eq!(choose(None, true, true), Ok(Via::Chrome));
    assert_eq!(
        choose(Some(Via::AgentsBrowser), true, true),
        Err(USE_YOUR_CHROME)
    );
    assert_eq!(
        choose(Some(Via::MacWindow), true, true),
        Err(USE_YOUR_CHROME)
    );
    // A card with no Chrome way: the true reason, never "not one you can
    // sign in to from here" and never a window.
    assert_eq!(choose(None, true, false), Err(USE_YOUR_CHROME));
    assert_eq!(choose(Some(Via::Chrome), true, false), Err(USE_YOUR_CHROME));
}

#[test]
fn an_older_phone_that_asks_for_the_agents_browser_is_told_to_use_its_own_chrome() {
    // Seen on an older phone's sign-in screen when it asks for the agents'
    // browser: what helps (ask again, it offers their Chrome), never a
    // Settings switch that's gone or a missing Chrome that isn't missing.
    let said = choose(Some(Via::AgentsBrowser), true, true).unwrap_err();
    assert_eq!(said, USE_YOUR_CHROME);
    assert_eq!(
        said,
        "Your agents sign in only in your own Chrome now. Ask the agent again and it will offer your Chrome."
    );
    assert!(!said.contains("Settings"));
    assert!(!NO_AGENTS_BROWSER.contains("Settings"));
    assert_ne!(said, NOT_FROM_HERE);
}

#[test]
fn the_way_is_decided_when_the_phone_asks() {
    // No Chrome: the user's own Chrome, when the card has it.
    assert_eq!(choose(None, false, true), Ok(Via::Chrome));
    assert_eq!(choose(None, false, false), Err(USE_YOUR_CHROME));
    assert_eq!(
        choose(Some(Via::AgentsBrowser), false, true),
        Err(USE_YOUR_CHROME)
    );
    assert_eq!(choose(Some(Via::Chrome), true, true), Ok(Via::Chrome));
    assert!(choose(Some(Via::Chrome), true, false).is_err());
    // Pictures come as fast as the screencast draws them there.
    assert!(frame_gap(Via::AgentsBrowser) < frame_gap(Via::Chrome));
}

#[test]
fn opening_never_hangs_and_says_which_browser_was_slow() {
    // The phone's own limit is 25s and its socket's 30s: the Mac answers first.
    assert!(BEGIN_TIMEOUT <= Duration::from_secs(20));
    assert_eq!(slow(Via::Chrome), CHROME_SLOW);
    assert!(CHROME_SLOW.starts_with("Chrome on your Mac isn't answering"));
    assert_eq!(slow(Via::AgentsBrowser), AGENTS_SLOW);
    assert_eq!(slow(Via::MacWindow), AGENTS_SLOW);
}

#[test]
fn a_step_is_logged_by_name_never_by_contents() {
    let op = Op::Input {
        session_id: "signin_1".into(),
        input: Input::Type {
            text: SECRET.into(),
            secure: true,
        },
    };
    assert_eq!(op.name(), "input");
    let begin = Op::Begin {
        agent_id: "a".into(),
        request_id: "q".into(),
        way: Some(Via::AgentsBrowser),
        connect: None,
    };
    assert_eq!(begin.name(), "begin");
    // The way the phone names parses from its wire words.
    let v: Via = serde_json::from_value(json!("agents_browser")).unwrap();
    assert_eq!(v, Via::AgentsBrowser);
}

#[test]
fn the_phones_keys_are_the_agents_browsers_keys() {
    use crate::agent_browser::keys::Key as A;
    assert_eq!(agents_key(Key::Enter), A::Enter);
    assert_eq!(agents_key(Key::Space), A::Space);
    assert_eq!(agents_key(Key::ArrowLeft), A::ArrowLeft);
}

#[test]
fn a_frame_request_and_a_fallback_never_carry_typed_text() {
    let op = Op::Frame {
        session_id: "signin_1".into(),
        after: Some(3),
    };
    assert_eq!(
        format!("{op:?}"),
        "Frame { session_id: \"signin_1\", after: Some(3) }"
    );
    let op = Op::Input {
        session_id: "s".into(),
        input: Input::Type {
            text: "correct horse".into(),
            secure: true,
        },
    };
    let shown = format!("{op:?}");
    assert!(
        !shown.contains("correct") && !shown.contains("horse"),
        "{shown}"
    );
}

#[test]
fn the_desk_bar_only_keeps_claude_in_chrome_out_for_its_own_sessions() {
    // `live()` (which refuses every Claude in Chrome call) is for a phone
    // driving the user's own Chrome; the agents' browser keeps out only the
    // agent the card is for (`agent_browser::signin::refusal_for`).
    let src = include_str!("phone_signin.rs");
    let live = &src[src.find("pub fn live()").unwrap()..];
    let live = &live[..live.find('}').unwrap()];
    assert!(live.contains("Via::Chrome"), "{live}");
}

#[test]
fn connect_scope_takes_the_apps_sign_in_server() {
    // Vercel's MCP signs in on vercel.com; an app whose sign-in server is
    // elsewhere gets that domain too, and nothing else.
    let s = Scope::for_site("vercel.com").with_host_of("https://auth.example-app.io/authorize?x=1");
    assert!(s.allows("https://vercel.com/login"));
    assert!(s.allows("https://auth.example-app.io/authorize"));
    assert!(s.allows("https://login.example-app.io/"));
    assert!(!s.allows("https://example-app.io.evil.test/"));
    assert!(!s.allows("http://auth.example-app.io/"));
    // An http address adds nothing.
    let t = Scope::for_site("vercel.com").with_host_of("http://127.0.0.1:5555/callback");
    assert!(!t.allows("https://127.0.0.1/"));
}

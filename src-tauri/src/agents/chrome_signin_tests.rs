use super::super::{build, title as card_title, Ask, Method};
use super::*;
use crate::agents::engine::Engine;
use crate::agents::store;

fn with_root<F: FnOnce()>(f: F) {
    let _serial = store::tests_lock();
    let dir = tempfile::tempdir().unwrap();
    store::set_root_for_tests(Some(dir.path().to_path_buf()));
    f();
    store::set_root_for_tests(None);
}

fn agent(name: &str) -> store::Agent {
    let a = store::create(store::NewAgent {
        name: name.into(),
        role: String::new(),
        instructions: String::new(),
        shape: None,
        color: None,
        is_main: false,
    })
    .unwrap();
    store::update(&a.id, |x| x.engine = Engine::Claude).unwrap()
}

fn ask(service: &str, why: &str) -> Ask {
    Ask {
        service: service.into(),
        account_hint: Some("sam@acme.com".into()),
        scopes: vec!["read".into(), "write".into()],
        why: why.into(),
        quiet: false,
    }
}

fn in_chrome_on(agent_id: &str, url: &str) {
    let mut p = browser_gate::Page::default();
    p.tabs.insert(1, url.into());
    p.url = Some(url.into());
    browser_gate::note_user_chrome_page(agent_id, |page| *page = p);
}

/// The owner, 17 Dec 2026: publishing in a Sanity Studio in his Chrome, the
/// Chief hit the Studio's sign-in and the card's one button was "Enter an
/// API key". Working there, the card is one sign-in in that Chrome.
#[test]
fn a_sign_in_page_in_the_users_chrome_is_one_open_it_never_a_key() {
    with_root(|| {
        let chief = agent("Chief of Staff");
        in_chrome_on(&chief.id, "https://acme.com/studio");
        let r = build(
            &chief,
            &ask(
                "Sanity Studio (acme.com/studio)",
                "Add the 2 approved experts in Acme's Studio.",
            ),
        )
        .unwrap();
        assert!(r.chrome_sign_in);
        assert_eq!(r.site.as_deref(), Some("acme.com"));
        assert_eq!(
            r.options
                .iter()
                .map(|o| (o.method, o.label.as_str()))
                .collect::<Vec<_>>(),
            vec![(Method::Browser, OPEN_LABEL)]
        );
        assert!(r.key.is_none(), "no key for a site the user can sign in to");
        assert!(r.no_connector.is_none());
        assert_eq!(card_title(&chief, &r), "Sign in to acme.com in your Chrome");
        let told = super::super::asked_reply(&r);
        assert!(told.contains("never ask for an API key"), "{told}");
        // Even when the agent asks for "a token": it's a sign-in there.
        let keyed = build(
            &chief,
            &ask("acme.com", "Its API token, to publish two entries"),
        )
        .unwrap();
        assert!(keyed.chrome_sign_in && keyed.key.is_none());
    });
}

#[test]
fn the_route_is_what_the_agent_uses() {
    with_root(|| {
        let a = agent("Ops");
        // No browser at all and a service that only has keys: the key.
        let keyed = build(&a, &ask("Acme OS recruiting tools", "Pull candidates")).unwrap();
        assert!(!keyed.chrome_sign_in);
        assert_eq!(
            keyed.options.iter().map(|o| o.method).collect::<Vec<_>>(),
            vec![Method::Key]
        );
        // The user's Chrome on: a site with no connector of its own is a
        // sign-in there; one with its own connector leads with Connect.
        crate::user_chrome::settings::set_enabled(true).unwrap();
        if crate::user_chrome::settings::enabled() {
            let gmail = build(&a, &ask("gmail", "Read invoices")).unwrap();
            assert!(gmail.chrome_sign_in);
            assert_eq!(gmail.options[0].label, OPEN_LABEL);
            assert_eq!(card_title(&a, &gmail), "Sign in to Gmail in your Chrome");
            let linear = build(&a, &ask("linear", "Read issues")).unwrap();
            assert!(!linear.chrome_sign_in);
            assert_eq!(linear.options[0].method, Method::Oauth);
            assert_eq!(linear.options[0].label, "Connect Linear");
            assert!(linear.options.iter().any(|o| o.label == "Use my browser"));
        }
        // Working on linear.app in the user's Chrome: its sign-in is there.
        in_chrome_on(&a.id, "https://linear.app/login");
        let there = build(&a, &ask("linear", "Read issues")).unwrap();
        assert!(there.chrome_sign_in);
        assert_eq!(there.options[0].method, Method::Browser);
        assert_eq!(
            there.options[1].method,
            Method::Oauth,
            "Connect stays, behind it"
        );
        // The browser taken away from this agent: never a Chrome sign-in.
        let mut off = a.clone();
        off.reach.browser_off = true;
        assert!(
            !build(&off, &ask("linear", "Read issues"))
                .unwrap()
                .chrome_sign_in
        );
    });
}

/// "Instagram", signed out, its tab closed: no site to open, so a card could
/// only offer a key. The agent names the page's address and asks again.
#[test]
fn a_signed_out_page_with_no_address_is_asked_for_its_address() {
    with_root(|| {
        let a = agent("Ops");
        let bare = build(&a, &ask("Instagram", "Read the comments")).unwrap();
        assert!(bare.site.is_none() && !bare.chrome_sign_in);
        let told = name_the_site(&bare, true).unwrap();
        assert!(
            told.contains("Instagram") && told.contains("address"),
            "{told}"
        );
        // Not from a sign-in page: a service that only has keys keeps its card.
        assert!(name_the_site(&bare, false).is_none());
        // Named, or a service known here: the card.
        let named = build(&a, &ask("Instagram (instagram.com)", "Read the comments")).unwrap();
        assert_eq!(named.site.as_deref(), Some("instagram.com"));
        assert!(name_the_site(&named, true).is_none());
        let known = build(&a, &ask("gmail", "Read the thread")).unwrap();
        assert!(name_the_site(&known, true).is_none());
    });
}

#[test]
fn the_site_comes_from_the_name_or_the_tab_it_names() {
    assert_eq!(
        website_in("Sanity Studio (acme.com/studio)").as_deref(),
        Some("acme.com")
    );
    assert_eq!(website_in("Acme OS recruiting tools"), None);
    with_root(|| {
        let a = agent("Acme");
        in_chrome_on(&a.id, "https://www.acme.com/studio/desk");
        assert_eq!(
            site_for(&a.id, "Acme's Sanity Studio", None).as_deref(),
            Some("acme.com")
        );
        assert_eq!(
            site_for(&a.id, "Contoso Bank", None),
            None,
            "an unnamed tab isn't it"
        );
    });
}

#[test]
fn a_sign_in_page_is_known_by_its_address_title_or_words() {
    assert!(sign_in_page(
        "https://app.example.com/login",
        "Example",
        "Welcome"
    ));
    assert!(sign_in_page(
        "https://acme.com/studio",
        "Sanity Studio",
        "Choose login provider\nGoogle\nGitHub\nE-mail / password"
    ));
    assert!(sign_in_page(
        "https://accounts.google.com/v3/signin",
        "Sign in",
        ""
    ));
    assert!(!sign_in_page(
        "https://acme.com/studio/desk/expert",
        "Experts | Sanity Studio",
        &"Experts Fabugit Seattle New Media Publish ".repeat(30)
    ));
}

/// The card closes itself once the tab has left its sign-in and shows the
/// site, read twice; never for a page that was never a sign-in.
#[test]
fn the_card_closes_when_the_tab_leaves_its_sign_in() {
    let site = "acme.com";
    let studio = "https://acme.com/studio";
    let signed_in_text = "Content Experts Fabugit Publish ".repeat(40);
    let mut w = Watch::default();
    assert!(!w.step(
        site,
        studio,
        "Sanity Studio",
        "Choose login provider Google"
    ));
    assert!(!w.step(
        site,
        "https://accounts.google.com/o/oauth2/auth",
        "Sign in - Google Accounts",
        ""
    ));
    assert!(!w.step(site, studio, "Sanity Studio", ""), "still loading");
    assert!(!w.step(site, studio, "Sanity Studio", &signed_in_text));
    assert!(w.step(site, studio, "Sanity Studio", &signed_in_text));

    let mut never = Watch::default();
    for _ in 0..5 {
        assert!(!never.step(site, studio, "Sanity Studio", &signed_in_text));
    }
    let mut elsewhere = Watch::default();
    elsewhere.step(site, studio, "Sign in", "");
    for _ in 0..3 {
        assert!(!elsewhere.step(site, "https://example.com/", "Example", &signed_in_text));
    }
}

#[test]
fn the_agent_is_told_to_carry_on_there() {
    with_root(|| {
        let a = agent("Chief of Staff");
        in_chrome_on(&a.id, "https://acme.com/studio");
        let r = build(&a, &ask("acme.com", "Publish two entries")).unwrap();
        let line = super::super::connected_prompt(&r, "");
        assert_eq!(
            line,
            "[The user is signed in to acme.com in their Chrome now: carry on with what you needed it for. Reload your tab there first.]"
        );
    });
}

#[test]
fn the_route_rule() {
    // (has site, in the user's Chrome, Chrome on, browser off, own connector)
    assert!(route(true, true, false, false, true));
    assert!(route(true, false, true, false, false));
    assert!(!route(true, false, true, false, true));
    assert!(!route(true, false, false, false, false));
    assert!(!route(false, true, true, false, false));
    assert!(!route(true, true, true, true, false));
}

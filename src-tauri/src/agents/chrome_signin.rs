//! Signing in to a site in the user's own Chrome: the login card when all a
//! site needs is the user signed in where the agent works.
//!
//! The agent works in the user's Chrome (`user_chrome`), where they are
//! signed in to most things. When a site there shows its sign-in page, the
//! ask is one small card, "Sign in to acme.com in your Chrome": one
//! line of what it's for, **Open it** (that tab, its window in front), then
//! **I'm signed in**, and Not now. No key, no Keychain, no other ways unless
//! the site has a connector. The user signs in themselves, 2FA and all; the
//! agent never types a password.
//!
//! The app watches that tab ([`watch`]) and closes the card itself once the
//! page has left its sign-in and shows the site (read twice), and the agent
//! carries on ([`carry_on`]). "I'm signed in" says the same by hand.
//!
//! Observed (the owner, 17 Dec 2026): the Chief, publishing in a Sanity
//! Studio in his Chrome, hit the Studio's own sign-in and its card led with
//! "Enter an API key": the ask named no site the card knew, so a key was the
//! only way in it could offer. Of 21 login cards on his Mac, one was ever
//! completed. Full design: docs/agents.md, "Logins".

use std::collections::HashSet;
use std::sync::Mutex;
use std::time::{Duration, Instant};

use tauri::AppHandle;

use super::{pending_login, website, FlowState, LoginRequest, Run};
use crate::agents::browser::{self, Landed};
use crate::agents::browser_gate;
use crate::user_chrome::tools;

/// The card's button before the tab is in front.
pub const OPEN_LABEL: &str = "Open it";
/// The option id "I'm signed in" sends (`agents_login_start`); never on the
/// card's list, so an old phone never shows it.
pub const SIGNED_IN: &str = "signed_in";

/// How long the app watches a sign-in card's tab.
const WATCH_FOR: Duration = Duration::from_secs(30 * 60);
const EVERY: Duration = Duration::from_secs(3);

/// Whether the card is a sign-in in the user's Chrome: the site is known,
/// the agent may use the browser, and it is working on that site in the
/// user's Chrome, or the user's Chrome is on and the site has no way in of
/// its own (a connector of ours, or `gh`).
pub fn route(
    has_site: bool,
    in_users_chrome: bool,
    chrome_on: bool,
    browser_off: bool,
    own_way: bool,
) -> bool {
    has_site && !browser_off && (in_users_chrome || (chrome_on && !own_way))
}

/// The website an ask means: a known service's, a host the name holds
/// ("Sanity Studio (acme.com/studio)"), or the host of the agent's
/// own tab in the user's Chrome when the name says it ("Acme's
/// Studio" while it has acme.com open).
pub fn site_for(agent_id: &str, service: &str, known: Option<&str>) -> Option<String> {
    known
        .map(str::to_string)
        .or_else(|| website_in(service))
        .or_else(|| tab_named(agent_id, service))
}

/// A website anywhere in `text`.
pub fn website_in(text: &str) -> Option<String> {
    website(text).or_else(|| {
        text.split(|c: char| c.is_whitespace() || "()[]<>,;\"'".contains(c))
            .find_map(website)
    })
}

fn tab_named(agent_id: &str, service: &str) -> Option<String> {
    let words: Vec<String> = service
        .split(|c: char| !c.is_ascii_alphanumeric())
        .filter(|w| w.len() >= 4)
        .map(str::to_ascii_lowercase)
        .collect();
    let page = browser_gate::page_of(&browser_gate::user_chrome_key(agent_id));
    page.url
        .iter()
        .chain(page.tabs.values())
        .filter_map(|u| browser_gate::host_of(u))
        .find(|host| {
            let labels: Vec<&str> = host.split('.').collect();
            labels[..labels.len().saturating_sub(1)]
                .iter()
                .any(|l| words.iter().any(|w| w == l))
        })
        .map(|h| h.trim_start_matches("www.").to_string())
}

/// What the card is called: "Sign in to Gmail in your Chrome", or the site
/// for a service nothing here knows.
pub fn title(r: &LoginRequest) -> String {
    let what = if r.service == "other" {
        r.site.as_deref().unwrap_or(&r.title)
    } else {
        &r.title
    };
    format!("Sign in to {what} in your Chrome")
}

/// What the agent is told when the card is up.
pub fn asked_reply(r: &LoginRequest) -> String {
    let site = r.site.as_deref().unwrap_or(&r.title);
    format!("Asked the user to sign in to {site} in their own Chrome, on one card. Stop here and tell them in one short line what it's for. You're woken the moment they're signed in, and carry on in that same tab. Never type a password or a code, and never ask for an API key for it.")
}

/// A page that asked for a sign-in has an address. When the ask names a
/// service nothing here knows and no site ("Instagram", its tab closed
/// since), a card could only offer an API key, so the agent is told to ask
/// again with the address instead. Nothing here guesses it.
pub fn name_the_site(r: &LoginRequest, signed_out: bool) -> Option<String> {
    (signed_out && r.service == "other" && r.site.is_none()).then(|| {
        format!(
            "Not asked yet: which site is {}? Call request_login again with the same details and, in service, the address of the page that asked you to sign in, e.g. \"Acme (acme.com)\". The user then gets one sign-in card for it, never an API key.",
            r.title
        )
    })
}

/// The line a turn starts with once the user is signed in.
pub fn carry_on(r: &LoginRequest) -> String {
    let site = r.site.as_deref().unwrap_or(&r.title);
    format!("[The user is signed in to {site} in their Chrome now: carry on with what you needed it for. Reload your tab there first.]")
}

/// Whether a page asks the user to sign in: by its address and title
/// (`browser::signed_in`), or by words only a sign-in page carries.
pub fn sign_in_page(url: &str, title: &str, text: &str) -> bool {
    let landed = Landed {
        url: url.into(),
        title: title.into(),
    };
    if browser::signed_in("", &landed) == Some(false) {
        return true;
    }
    let t = text.to_lowercase();
    const ONLY_ON_A_SIGN_IN: &[&str] = &[
        "choose login provider",
        "choose a login provider",
        "continue with google",
        "sign in with google",
        "log in with google",
        "sign in to continue",
        "log in to continue",
        "sign in to your account",
        "log in to your account",
        "forgot password",
        "forgot your password",
        "enter your password",
    ];
    ONLY_ON_A_SIGN_IN.iter().any(|w| t.contains(w))
        || (t.trim().len() < 600 && ["sign in", "log in"].iter().any(|w| t.contains(w)))
}

/// The app's look at a sign-in card's tab, pass by pass. The card closes
/// only after a sign-in page was seen there and then the site itself twice
/// in a row: never on a page that was never a sign-in.
#[derive(Debug, Default)]
pub struct Watch {
    seen_sign_in: bool,
    in_a_row: u8,
}

impl Watch {
    /// One pass. `true`: signed in.
    pub fn step(&mut self, site: &str, url: &str, title: &str, text: &str) -> bool {
        if sign_in_page(url, title, text) {
            self.seen_sign_in = true;
            self.in_a_row = 0;
            return false;
        }
        let on_site =
            browser_gate::host_of(url).is_some_and(|h| browser_gate::host_matches(&h, site));
        if self.seen_sign_in && on_site && !text.trim().is_empty() {
            self.in_a_row += 1;
        } else {
            self.in_a_row = 0;
        }
        self.in_a_row >= 2
    }
}

/// Whose tabs a card is about: its agent's, then those waiting on it.
fn agents_of(agent_id: &str, request_id: &str) -> Vec<String> {
    let mut v = vec![agent_id.to_string()];
    if let Some((_, w)) = super::super::access_chain::load_waiters()
        .cards
        .get(request_id)
    {
        v.extend(w.iter().map(|w| w.agent_id.clone()));
    }
    v
}

/// The tab a sign-in is about: the newest on the site, else one mid sign-in
/// (a site's sign-in often goes through another host, Google's).
fn find_tab(agents: &[String], site: &str) -> Option<(String, i64)> {
    let all: Vec<(String, tools::Owned)> = agents
        .iter()
        .flat_map(|a| {
            tools::tabs_of(a)
                .into_iter()
                .rev()
                .map(move |t| (a.clone(), t))
        })
        .collect();
    let on = |t: &tools::Owned| {
        browser_gate::host_of(&t.url).is_some_and(|h| browser_gate::host_matches(&h, site))
    };
    all.iter()
        .find(|(_, t)| on(t))
        .or_else(|| all.iter().find(|(_, t)| sign_in_page(&t.url, &t.title, "")))
        .map(|(a, t)| (a.clone(), t.tab_id))
}

/// Chrome, in front (macOS).
fn activate_chrome(url: Option<&str>) -> Result<(), String> {
    let mut cmd = std::process::Command::new("open");
    cmd.args(["-a", "Google Chrome"]);
    if let Some(u) = url {
        cmd.arg(u);
    }
    match cmd.status() {
        Ok(s) if s.success() => Ok(()),
        _ => Err("Couldn't open Chrome on this Mac. Open it and sign in there.".into()),
    }
}

/// Bring the sign-in to the user: the agent's tab, its window in front;
/// a new tab of the agent's on the site when it has none; Chrome itself
/// opening the site when the extension isn't connected.
fn bring(agents: &[String], label: &str, site: &str) -> Result<(), String> {
    let url = format!("https://{site}/");
    if let Some((agent, tab)) = find_tab(agents, site) {
        tools::show_to_user(&agent, tab)?;
        return activate_chrome(None);
    }
    if crate::user_chrome::connected() {
        if let Some(agent) = agents.first() {
            let tab = tools::open_for_user(agent, label, &url)?;
            tools::show_to_user(agent, tab)?;
            return activate_chrome(None);
        }
    }
    activate_chrome(Some(&url))
}

/// "Open it": the tab in front, the card waiting with "I'm signed in", and
/// the app watching.
pub(super) async fn open(run: &Run, r: &LoginRequest) {
    let site = r.site.clone().unwrap_or_else(|| r.title.clone());
    let agents = agents_of(&run.agent_id, &run.request_id);
    let label = crate::agents::store::get(&run.agent_id)
        .map(|a| a.name)
        .unwrap_or_default();
    let s = site.clone();
    let out = tokio::task::spawn_blocking(move || bring(&agents, &label, &s)).await;
    match out {
        Ok(Ok(())) => run.set(
            FlowState::Waiting,
            Some(format!(
                "Sign in to {site} in Chrome on this Mac. This card closes by itself once you're in."
            )),
        ),
        Ok(Err(e)) => return run.fail(e),
        Err(_) => return run.fail("Chrome didn't answer. Try again.".into()),
    }
    watch(&run.app, &run.agent_id, &run.request_id, &site);
}

static WATCHING: Mutex<Option<HashSet<String>>> = Mutex::new(None);

/// Watch a sign-in card's tab until the user is in (the card closes and the
/// agent carries on), the card is answered, or [`WATCH_FOR`] passes. One
/// watch per card.
pub fn watch(app: &AppHandle, agent_id: &str, request_id: &str, site: &str) {
    {
        let mut w = WATCHING.lock().unwrap_or_else(|e| e.into_inner());
        if !w
            .get_or_insert_with(HashSet::new)
            .insert(request_id.to_string())
        {
            return;
        }
    }
    let (app, agent_id, request_id, site) = (
        app.clone(),
        agent_id.to_string(),
        request_id.to_string(),
        site.to_string(),
    );
    tauri::async_runtime::spawn(async move {
        watch_until_in(&app, &agent_id, &request_id, &site).await;
        if let Some(w) = WATCHING.lock().unwrap_or_else(|e| e.into_inner()).as_mut() {
            w.remove(&request_id);
        }
    });
}

async fn watch_until_in(app: &AppHandle, agent_id: &str, request_id: &str, site: &str) {
    let mut seen = Watch::default();
    let mut tab: Option<(String, i64)> = None;
    let until = Instant::now() + WATCH_FOR;
    while Instant::now() < until {
        tokio::time::sleep(EVERY).await;
        if pending_login(agent_id, request_id).is_err() {
            return;
        }
        let agents = agents_of(agent_id, request_id);
        let (s, known) = (site.to_string(), tab.clone());
        let look = tokio::task::spawn_blocking(move || {
            let (agent, id) = known.or_else(|| find_tab(&agents, &s))?;
            tools::look(&agent, id).map(|(t, text)| ((agent, id), t, text))
        })
        .await
        .ok()
        .flatten();
        let Some((which, t, text)) = look else {
            tab = None;
            continue;
        };
        tab = Some(which);
        if seen.step(site, &t.url, &t.title, &text) {
            if let Err(e) = super::signed_in(app, agent_id, request_id) {
                tracing::info!(error = %e, "[Agents] sign-in card closed before the app saw the sign-in");
            }
            return;
        }
    }
}

#[cfg(test)]
#[path = "chrome_signin_tests.rs"]
mod tests;

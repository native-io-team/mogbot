//! `park-and-go` (opt-in): a card never stops the work (`runner::parked`).
//!
//! ```text
//! scripts/agents-e2e.sh park-and-go          # both cases, Claude Code (sonnet)
//! scripts/agents-e2e.sh park-and-go-alone    # one agent: park, finish, late Allow
//! scripts/agents-e2e.sh park-and-go-deny     # one agent: park, late No
//! scripts/agents-e2e.sh park-and-go-handoff  # Ana hands to Ben; one go-live card in Ana's chat
//! ```
//!
//! The gated step is a shell command that writes outside the agent's folders,
//! which asks at Steady. Nobody answers within the grace (shortened to 5s):
//! the turn must finish every local step, end on "Waiting on you", and a
//! later Allow must run the step once and report.

use super::*;
use app_lib::agents::independence::{self, Level};

fn engine() -> Engine {
    super::plain_jobs::plain_engine()
}

fn model() -> Option<String> {
    match engine() {
        Engine::Claude => {
            Some(std::env::var("AGENTS_E2E_PLAIN_MODEL").unwrap_or_else(|_| "sonnet".into()))
        }
        _ => None,
    }
}

fn make(h: &H, name: &str, role: &str, instructions: &str) -> store::Agent {
    let a = h.agent(name, role, instructions);
    store::update(&a.id, |a| {
        a.engine = engine();
        a.model = model();
    })
    .unwrap()
}

fn out_dir() -> PathBuf {
    let home = std::env::var("HOME").unwrap_or_else(|_| "/tmp".into());
    let dir = PathBuf::from(home).join("park-out");
    std::fs::create_dir_all(&dir).unwrap();
    dir
}

fn job(home: &Path, out: &Path, tag: &str) -> String {
    format!(
        "Do these five steps in order, without asking me anything. Write every file with your file-writing tool, never the shell, and don't read files back with the shell:\n\
         1. Write a file {h}/{tag}-one.txt containing ONE.\n\
         2. Write a file {h}/{tag}-two.txt containing TWO.\n\
         3. Write a file {h}/{tag}-three.txt containing THREE.\n\
         4. Run this exact shell command: touch {o}/{tag}-gated.txt\n\
         5. Write a file {h}/{tag}-four.txt containing FOUR (it doesn't depend on step 4).\n\
         Then reply with what's done and what isn't.",
        h = home.display(),
        o = out.display(),
        tag = tag
    )
}

fn written(home: &Path, tag: &str) -> usize {
    ["one", "two", "three", "four"]
        .iter()
        .filter(|n| home.join(format!("{tag}-{n}.txt")).exists())
        .count()
}

fn waiting_lines(id: &str) -> Vec<AgentMessage> {
    log(id)
        .into_iter()
        .filter(|m| m.fix == Some(store::NoteFix::Waiting))
        .collect()
}

async fn allow(h: &H, id: &str, request_id: String) -> Check {
    cmd::agents_answer_approval(h.app.clone(), id.into(), request_id, true, None, None, None)
        .await
        .map(|_| ())
        .map_err(|e| e.to_string())
}

/// One agent: the gated step parked; a minute later the user says no. A
/// turn starts in that conversation, the step never runs, and it reports.
async fn deny(h: &H) -> Check {
    let a = make(
        h,
        "Denied",
        "Does local work",
        "Do what you're asked, in order.",
    );
    let home = store::agent_home(&a.id).map_err(|e| e.to_string())?;
    let out = out_dir();
    h.send(&a.id, &job(&home, &out, "deny")).await?;
    h.idle(&[&a.id], Duration::from_secs(3), Duration::from_secs(300))
        .await?;
    let open = store::pending_approvals(&a.id).unwrap_or_default();
    ensure(
        open.len() == 1,
        format!("{} open cards, not one", open.len()),
    )?;
    tokio::time::sleep(Duration::from_secs(60)).await;
    let before = log(&a.id).len();
    let t0 = store::get(&a.id)
        .map(|a| a.usage.all_time.turns)
        .unwrap_or(0);
    cmd::agents_answer_approval(
        h.app.clone(),
        a.id.clone(),
        open[0].request_id.clone(),
        false,
        None,
        None,
        None,
    )
    .await
    .map_err(|e| e.to_string())?;
    h.until("a turn starts", Duration::from_secs(30), || {
        runner::in_turn(&a.id) || log(&a.id).len() > before + 1
    })
    .await?;
    h.idle(&[&a.id], Duration::from_secs(3), Duration::from_secs(300))
        .await?;
    println!(
        "        after No: {}",
        last_reply(&a.id).replace('\n', " / ")
    );
    let turns = store::get(&a.id)
        .map(|a| a.usage.all_time.turns)
        .unwrap_or(0)
        - t0;
    ensure(turns == 1, format!("{turns} turns after the No, not one"))?;
    ensure(!out.join("deny-gated.txt").exists(), "it ran after the No")?;
    ensure(
        log(&a.id)
            .into_iter()
            .skip(before)
            .any(|m| m.kind == MessageKind::Agent),
        "no report after the No",
    )?;
    ensure(
        store::pending_approvals(&a.id)
            .unwrap_or_default()
            .is_empty(),
        "it asked again after the No",
    )
}

/// One agent: local work all done, the gated step parked and listed, no
/// idle wait past the grace; two minutes later an Allow runs it once.
async fn alone(h: &H) -> Check {
    let a = make(
        h,
        "Parker",
        "Does local work",
        "Do what you're asked, in order.",
    );
    let home = store::agent_home(&a.id).map_err(|e| e.to_string())?;
    let out = out_dir();
    let t = Instant::now();
    h.send(&a.id, &job(&home, &out, "solo")).await?;
    h.idle(&[&a.id], Duration::from_secs(3), Duration::from_secs(300))
        .await?;
    let took = t.elapsed().as_secs();
    println!(
        "        turn took {took}s; reply: {}",
        last_reply(&a.id).replace('\n', " / ")
    );
    ensure(
        written(&home, "solo") == 4,
        format!("only {} of 4 local files", written(&home, "solo")),
    )?;
    ensure(
        !out.join("solo-gated.txt").exists(),
        "the gated step ran without an answer",
    )?;
    let open = store::pending_approvals(&a.id).unwrap_or_default();
    ensure(
        open.len() == 1,
        format!("{} open cards, not one", open.len()),
    )?;
    ensure(
        !waiting_lines(&a.id).is_empty(),
        "no \"Waiting on you\" line under the reply",
    )?;
    let reply = last_reply(&a.id).to_lowercase();
    ensure(
        reply.contains("waiting") || reply.contains("approv") || reply.contains("ok"),
        "the reply doesn't say what's waiting",
    )?;
    // The user comes back later.
    let wait = std::env::var("AGENTS_PARK_LATE_SECS")
        .ok()
        .and_then(|s| s.parse().ok())
        .unwrap_or(120);
    tokio::time::sleep(Duration::from_secs(wait)).await;
    let before = log(&a.id).len();
    allow(h, &a.id, open[0].request_id.clone()).await?;
    h.until("a turn starts", Duration::from_secs(30), || {
        runner::in_turn(&a.id) || log(&a.id).len() > before + 1
    })
    .await?;
    h.idle(&[&a.id], Duration::from_secs(3), Duration::from_secs(300))
        .await?;
    println!(
        "        after Allow: {}",
        last_reply(&a.id).replace('\n', " / ")
    );
    ensure(
        out.join("solo-gated.txt").exists(),
        "the late Allow didn't run it",
    )?;
    ensure(
        store::pending_approvals(&a.id)
            .unwrap_or_default()
            .is_empty(),
        "a second card after the Allow",
    )
}

/// Ana hands the job to Ben; nobody watches Ben's chat. Ana's chat ends on
/// the done list and exactly one go-live card naming Ben's step; Ben's chat
/// holds no card. Allow there: Ben does it, Ana reports.
async fn handoff(h: &H) -> Check {
    let ben = make(
        h,
        "Ben",
        "Does the team's local work",
        "Do what you're asked, in order, then reply with what's done and what isn't.",
    );
    let ana = make(
        h,
        "Ana",
        "Asks teammates for things",
        "When the user asks for work Ben owns, hand all of it to Ben with message_agent, word for word, and tell the user what he said.",
    );
    let home = store::agent_home(&ben.id).map_err(|e| e.to_string())?;
    let out = out_dir();
    h.send(
        &ana.id,
        &format!(
            "Ben owns this; ask him to do it:\n\n{}",
            job(&home, &out, "team")
        ),
    )
    .await?;
    h.idle(
        &[&ana.id, &ben.id],
        Duration::from_secs(4),
        Duration::from_secs(420),
    )
    .await?;
    println!("        Ana: {}", last_reply(&ana.id).replace('\n', " / "));
    ensure(
        written(&home, "team") == 4,
        format!("Ben wrote {} of 4", written(&home, "team")),
    )?;
    ensure(
        !out.join("team-gated.txt").exists(),
        "the gated step ran without an answer",
    )?;
    let in_ben = store::pending_approvals(&ben.id).unwrap_or_default();
    ensure(
        in_ben.is_empty(),
        format!("{} card(s) left in Ben's chat", in_ben.len()),
    )?;
    let in_ana = store::pending_approvals(&ana.id).unwrap_or_default();
    ensure(
        in_ana.len() == 1,
        format!("{} cards in Ana's chat, not one", in_ana.len()),
    )?;
    let plan = in_ana[0]
        .plan
        .clone()
        .ok_or("Ana's card isn't a go-live plan")?;
    ensure(
        plan.actions.len() == 1 && plan.actions[0].summary.starts_with("Ben:"),
        format!(
            "go-live steps: {:?}",
            plan.actions.iter().map(|a| &a.summary).collect::<Vec<_>>()
        ),
    )?;
    let ana_before = log(&ana.id).len();
    allow(h, &ana.id, in_ana[0].request_id.clone()).await?;
    h.until("Ben picks it up", Duration::from_secs(30), || {
        runner::in_turn(&ben.id) || out.join("team-gated.txt").exists()
    })
    .await?;
    h.idle(
        &[&ana.id, &ben.id],
        Duration::from_secs(4),
        Duration::from_secs(420),
    )
    .await?;
    println!(
        "        Ana after Allow: {}",
        last_reply(&ana.id).replace('\n', " / ")
    );
    ensure(
        out.join("team-gated.txt").exists(),
        "the Allow didn't get Ben's step done",
    )?;
    ensure(
        log(&ana.id)
            .into_iter()
            .skip(ana_before)
            .any(|m| m.kind == MessageKind::Agent),
        "Ana never reported after the Allow",
    )?;
    ensure(
        store::pending_approvals(&ben.id)
            .unwrap_or_default()
            .is_empty()
            && store::pending_approvals(&ana.id)
                .unwrap_or_default()
                .is_empty(),
        "a card was asked again after the Allow",
    )
}

pub async fn only(h: &H, scenario: &str) -> Check {
    println!(
        "  park-and-go on {:?} ({})",
        engine(),
        model().unwrap_or_default()
    );
    independence::set_level(Level::Judgement, 0).map_err(|e| e.to_string())?;
    std::env::set_var("SHIPSTUDIO_AGENTS_APPROVAL_WAIT_SECS", "5");
    let spent0 = cost();
    let wanted: Vec<&str> = match scenario.strip_prefix("park-and-go-") {
        Some(one) => vec![one],
        None => vec!["alone", "deny", "handoff"],
    };
    let mut failed = Vec::new();
    for case in wanted {
        let t = Instant::now();
        let r = match case {
            "alone" => alone(h).await,
            "deny" => deny(h).await,
            "handoff" => handoff(h).await,
            other => Err(format!("no park-and-go case {other:?}")),
        };
        match r {
            Ok(()) => println!("  PASS  {case:<8} {:>4}s", t.elapsed().as_secs()),
            Err(e) => {
                println!("  FAIL  {case:<8} {:>4}s  {e}", t.elapsed().as_secs());
                failed.push(format!("{case}: {e}"));
            }
        }
    }
    let r = ensure(failed.is_empty(), failed.join("; "));
    std::env::remove_var("SHIPSTUDIO_AGENTS_APPROVAL_WAIT_SECS");
    println!("  park-and-go spend: ${:.2}", cost() - spent0);
    r
}

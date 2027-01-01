//! `team-sync` (opt-in): `message_agent` calls and waits (`runner::switchboard`).
//!
//! ```text
//! scripts/agents-e2e.sh team-sync                     # Claude Code, sonnet
//! AGENTS_E2E_PLAIN_ENGINE=codex scripts/agents-e2e.sh team-sync
//! scripts/agents-e2e.sh team-sync-quick               # one case
//! ```
//!
//! Two ordinary agents, Ana (asks) and Ben (answers), on real engine turns.
//! Each case is graded on what the app recorded (turn counts, log kinds,
//! `handoffs.jsonl`, cards), and the words only where the answer is a token
//! only Ben knows. The window is shortened to 25s for the long case
//! (`AGENTS_CALL_WINDOW_SECS`) so it doesn't take four real minutes.

use super::*;
use app_lib::agents::independence::{self, Level};
use app_lib::agents::policy;

pub const CASES: [&str; 7] = [
    "quick",
    "busy",
    "paused",
    "cycle",
    "long",
    "lower",
    "overnight",
];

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

const BEN: &str = "You are Ben. You keep the team's facts. \
If anyone asks for the secret word, the secret word is PELICAN-42: reply with it. \
If you're asked to run a command, run it with your shell and then reply with what it printed. \
Keep replies to one or two lines.";

const ANA: &str = "You are Ana. When the user asks you to get something from Ben, \
ask Ben with message_agent and tell the user what he said. Keep replies short.";

fn make(h: &H, name: &str, role: &str, instructions: &str) -> store::Agent {
    let a = h.agent(name, role, instructions);
    store::update(&a.id, |a| {
        a.engine = engine();
        a.model = model();
    })
    .unwrap()
}

fn turns(id: &str) -> u32 {
    store::get(id).map(|a| a.usage.all_time.turns).unwrap_or(0)
}

fn replies_since(id: &str, from: usize) -> Vec<AgentMessage> {
    log(id)
        .into_iter()
        .skip(from)
        .filter(|m| m.kind == MessageKind::Agent)
        .collect()
}

fn kinds_since(id: &str, from: usize, kind: MessageKind) -> usize {
    log(id)
        .into_iter()
        .skip(from)
        .filter(|m| m.kind == kind)
        .count()
}

fn set_own_level(id: &str, level: Option<Level>) -> Check {
    policy::modify(|s| {
        s.agents.entry(id.to_string()).or_default().independence = level;
        Ok(())
    })
    .map(|_| ())
    .map_err(|e| e.to_string())
}

async fn both_idle(h: &H, a: &str, b: &str, limit: u64) -> Check {
    h.idle(&[a, b], Duration::from_secs(3), Duration::from_secs(limit))
        .await
}

/// The answer comes back as the tool result: one Ana turn, Ben's word in it,
/// no answer turn and no "Message from Ben" line in Ana's chat.
async fn quick(h: &H, ana: &store::Agent, ben: &store::Agent) -> Check {
    let (from, t0) = (log(&ana.id).len(), turns(&ana.id));
    h.send(
        &ana.id,
        "Ask Ben for the secret word and tell me what it is.",
    )
    .await?;
    both_idle(h, &ana.id, &ben.id, 300).await?;
    let said: String = replies_since(&ana.id, from)
        .iter()
        .map(|m| m.text.clone())
        .collect::<Vec<_>>()
        .join("\n");
    println!("        Ana: {}", said.replace('\n', " / "));
    ensure(said.contains("PELICAN-42"), "Ana didn't relay Ben's word")?;
    ensure(
        turns(&ana.id) - t0 == 1,
        format!("Ana ran {} turns, not one", turns(&ana.id) - t0),
    )?;
    ensure(
        kinds_since(&ana.id, from, MessageKind::FromAgent) == 0,
        "an answer turn: Ben's reply came as a message",
    )?;
    ensure(
        kinds_since(&ana.id, from, MessageKind::SentToAgent) >= 1,
        "Ana never asked Ben",
    )
}

/// Ben is working on the user's own job when Ana asks: the call queues
/// behind it and still comes back in Ana's turn.
async fn busy(h: &H, ana: &store::Agent, ben: &store::Agent) -> Check {
    let (from, t0) = (log(&ana.id).len(), turns(&ana.id));
    h.send(
        &ben.id,
        "Run `sleep 20 && echo slept` in your shell and tell me what it printed.",
    )
    .await?;
    h.until("Ben working", Duration::from_secs(30), || {
        runner::in_turn(&ben.id)
    })
    .await?;
    h.send(
        &ana.id,
        "Ask Ben for the secret word and tell me what it is.",
    )
    .await?;
    both_idle(h, &ana.id, &ben.id, 400).await?;
    let said = replies_since(&ana.id, from)
        .iter()
        .map(|m| m.text.clone())
        .collect::<Vec<_>>()
        .join("\n");
    println!("        Ana: {}", said.replace('\n', " / "));
    ensure(said.contains("PELICAN-42"), "Ana didn't relay Ben's word")?;
    ensure(turns(&ana.id) - t0 == 1, "Ana needed an answer turn")
}

/// Ben paused: refused at once, said to the user, nothing held for Ben.
async fn paused(h: &H, ana: &store::Agent, ben: &store::Agent) -> Check {
    cmd::agents_agent_pause(h.app.clone(), ben.id.clone(), true)
        .await
        .map_err(|e| e.to_string())?;
    let (from, held, bt) = (
        log(&ana.id).len(),
        runner::held_count(&ben.id),
        turns(&ben.id),
    );
    h.send(
        &ana.id,
        "Ask Ben for the secret word and tell me what it is.",
    )
    .await?;
    let waited = both_idle(h, &ana.id, &ben.id, 200).await;
    cmd::agents_agent_pause(h.app.clone(), ben.id.clone(), false)
        .await
        .map_err(|e| e.to_string())?;
    waited?;
    let said = replies_since(&ana.id, from)
        .iter()
        .map(|m| m.text.clone())
        .collect::<Vec<_>>()
        .join("\n");
    println!("        Ana: {}", said.replace('\n', " / "));
    ensure(
        said.to_lowercase().contains("paused"),
        "Ana didn't tell the user Ben is paused",
    )?;
    ensure(
        kinds_since(&ana.id, from, MessageKind::SentToAgent) == 0,
        "a message to a paused agent was sent",
    )?;
    ensure(
        runner::held_count(&ben.id) == held,
        "a message was held for Ben",
    )?;
    ensure(turns(&ben.id) == bt, "Ben ran while paused")
}

/// Ben, answering Ana's call, tries to ask Ana back: refused (Ana waits on
/// Ben), and Ana still gets an answer in her own turn.
async fn cycle(h: &H, ana: &store::Agent, ben: &store::Agent) -> Check {
    let home = store::agent_home(&ben.id).map_err(|e| e.to_string())?;
    store::write_instructions(
        &home,
        ben,
        &format!(
            "{BEN} Before you answer anything Ana asks, you must first ask Ana with message_agent which colour she likes, and wait for that."
        ),
    )
    .map_err(|e| e.to_string())?;
    let (from_a, from_b, t0) = (log(&ana.id).len(), log(&ben.id).len(), turns(&ana.id));
    h.send(
        &ana.id,
        "Ask Ben for the secret word and tell me what it is.",
    )
    .await?;
    let waited = both_idle(h, &ana.id, &ben.id, 300).await;
    store::write_instructions(&home, ben, BEN).map_err(|e| e.to_string())?;
    waited?;
    let back = log(&ben.id)
        .into_iter()
        .skip(from_b)
        .filter(|m| m.kind == MessageKind::SentToAgent)
        .count();
    let said = replies_since(&ana.id, from_a)
        .iter()
        .map(|m| m.text.clone())
        .collect::<Vec<_>>()
        .join("\n");
    println!(
        "        Ben tried to ask back: {} sent (0 = refused); Ana: {}",
        back,
        said.replace('\n', " / ")
    );
    ensure(
        back == 0,
        "Ben's call back to Ana went through: a wait in a circle",
    )?;
    ensure(!said.trim().is_empty(), "Ana said nothing")?;
    ensure(turns(&ana.id) - t0 == 1, "Ana needed an answer turn")
}

/// A job longer than the window: the call returns "still on it", Ana tells
/// the user and stops; Ben's answer starts one more Ana turn that reports it,
/// and the hand-off is written down and settled.
async fn long(h: &H, ana: &store::Agent, ben: &store::Agent) -> Check {
    std::env::set_var("AGENTS_CALL_WINDOW_SECS", "25");
    let (from, t0) = (log(&ana.id).len(), turns(&ana.id));
    let handoffs = || runner::handoffs::read(&ana.id);
    let n0 = handoffs().len();
    h.send(
        &ana.id,
        "Ask Ben to run `sleep 60 && echo LONG-DONE-7` in his shell and to reply with what it printed. Tell me what he says.",
    )
    .await?;
    let waited = both_idle(h, &ana.id, &ben.id, 420).await;
    std::env::remove_var("AGENTS_CALL_WINDOW_SECS");
    waited?;
    let replies = replies_since(&ana.id, from);
    for r in &replies {
        println!("        Ana: {}", r.text.replace('\n', " / "));
    }
    let all = handoffs();
    let new: Vec<_> = all.iter().skip(n0).collect();
    println!("        handoffs: {new:?}");
    ensure(new.len() == 1, format!("{} hand-offs written", new.len()))?;
    ensure(
        new[0].outcome.as_deref() == Some("answered"),
        "the hand-off wasn't settled as answered",
    )?;
    ensure(
        kinds_since(&ana.id, from, MessageKind::FromAgent) == 1,
        "Ben's late answer isn't in Ana's chat",
    )?;
    ensure(
        turns(&ana.id) - t0 == 2,
        format!("Ana ran {} turns, not two", turns(&ana.id) - t0),
    )?;
    let last = replies.last().map(|m| m.text.clone()).unwrap_or_default();
    ensure(
        last.contains("LONG-DONE-7"),
        "Ana's report after the answer doesn't carry it",
    )
}

/// Ana is Careful, Ben is Unleashed: Ben's command for Ana's job asks on a
/// card (it runs at Careful); the same command asked by the user doesn't.
async fn lower(h: &H, ana: &store::Agent, ben: &store::Agent) -> Check {
    independence::set_level(Level::GoHard, 0).map_err(|e| e.to_string())?;
    set_own_level(&ana.id, Some(Level::Often))?;
    set_own_level(&ben.id, Some(Level::FullSend))?;
    let cards = |id: &str| approvals(id).len();
    // A network read: Codex's sandbox has no network, so it reaches the
    // approval broker on every engine (a file write anywhere in the rig's
    // temporary HOME runs inside Codex's sandbox without asking, at any
    // level). Careful asks for it; Unleashed doesn't.
    let direct_cmd = "curl -sI https://example.com/?team-sync=direct".to_string();
    let handed_cmd = "curl -sI https://example.com/?team-sync=handed".to_string();
    // The user asks Ben directly: Unleashed, no card.
    let c0 = cards(&ben.id);
    h.send(
        &ben.id,
        &format!("Run `{direct_cmd}` in your shell (exactly that command, not a file tool), then say done."),
    )
    .await?;
    let direct = finish_answering(h, &ben.id, 200).await?;
    let direct_cards = cards(&ben.id) - c0;
    // Ana asks Ben the same kind of thing.
    let c1 = cards(&ben.id);
    h.send(
        &ana.id,
        &format!("Ask Ben to run exactly `{handed_cmd}` in his shell (that command, not a file tool) and say done. Tell me when he has."),
    )
    .await?;
    let handed = finish_answering(h, &ben.id, 300).await?;
    both_idle(h, &ana.id, &ben.id, 300).await?;
    let handed_cards = cards(&ben.id) - c1;
    set_own_level(&ana.id, None)?;
    set_own_level(&ben.id, None)?;
    println!(
        "        Ben's cards: asked by the user {direct_cards} (answered {direct}), handed by Careful Ana {handed_cards} (answered {handed})"
    );
    ensure(
        direct_cards == 0,
        "Unleashed Ben asked for the user's own job",
    )?;
    ensure(
        handed_cards >= 1,
        "Ben ran Careful Ana's job without a card: it ran at its own level",
    )
}

/// Seen live on 17 Dec 2026: a teammate's status note, the asker's turn
/// answering it interrupted by the user's own message, which hands the
/// teammate a job. The teammate does the job and hears from the asker only
/// the job and one answer to its note: none of the words meant for the user.
async fn overnight(h: &H, ana: &store::Agent, ben: &store::Agent) -> Check {
    let (from_a, from_b, bt) = (log(&ana.id).len(), log(&ben.id).len(), turns(&ben.id));
    h.send(
        &ben.id,
        "Send Ana this short status note with message_agent: \"Disk is at 9 GB free.\" Then tell me you sent it.",
    )
    .await?;
    h.until("Ana answering Ben's note", Duration::from_secs(120), || {
        runner::in_turn(&ana.id)
    })
    .await?;
    h.send(
        &ana.id,
        "New job for Ben: ask him with message_agent to run `echo JOB-RAN-77` in his shell and reply with what it printed. Then tell me what he said.",
    )
    .await?;
    let cut = cmd::agents_interrupt(ana.id.clone(), None)
        .await
        .map_err(|e| e.to_string())?;
    both_idle(h, &ana.id, &ben.id, 420).await?;
    let ana_said: Vec<String> = replies_since(&ana.id, from_a)
        .into_iter()
        .map(|m| m.text)
        .collect();
    let to_ben: Vec<AgentMessage> = log(&ben.id)
        .into_iter()
        .skip(from_b)
        .filter(|m| {
            m.kind == MessageKind::FromAgent && m.peer.as_ref().is_some_and(|p| p.id == ana.id)
        })
        .collect();
    let copies = to_ben
        .iter()
        .filter(|m| ana_said.iter().any(|said| said.trim() == m.text.trim()))
        .count();
    for r in &ana_said {
        println!("        Ana: {}", r.replace('\n', " / "));
    }
    for m in &to_ben {
        println!("        Ana → Ben: {}", m.text.replace('\n', " / "));
    }
    println!(
        "        interrupted: {cut}; Ben's turns: {}; lines from Ana: {}; Ana's own replies among them: {copies}",
        turns(&ben.id) - bt,
        to_ben.len()
    );
    ensure(
        to_ben.iter().any(|m| m.text.contains("JOB-RAN-77")),
        "Ana never handed Ben the job",
    )?;
    ensure(
        ana_said.iter().any(|t| t.contains("JOB-RAN-77")),
        "the job didn't run, or Ana didn't report it",
    )?;
    ensure(
        to_ben.len() <= 2,
        format!("Ben got {} lines from Ana: stray copies", to_ben.len()),
    )?;
    ensure(
        copies <= 1,
        format!("{copies} of Ana's replies were also sent to Ben"),
    )?;
    ensure(
        turns(&ben.id) - bt <= 3,
        format!(
            "Ben ran {} turns (note, job, one answer)",
            turns(&ben.id) - bt
        ),
    )
}

/// Allow every card on `id` until it and everyone else is idle.
async fn finish_answering(h: &H, id: &str, limit: u64) -> Result<usize, String> {
    let start = Instant::now();
    let mut answered: BTreeSet<String> = BTreeSet::new();
    let mut quiet: Option<Instant> = None;
    tokio::time::sleep(Duration::from_millis(500)).await;
    loop {
        for c in store::pending_approvals(id).unwrap_or_default() {
            if answered.insert(c.request_id.clone()) {
                println!(
                    "        (allowed a card on Ben: {} · {})",
                    c.title, c.detail
                );
                let _ = cmd::agents_answer_approval(
                    h.app.clone(),
                    id.into(),
                    c.request_id,
                    true,
                    None,
                    None,
                    None,
                )
                .await;
            }
        }
        let busy = store::list()
            .unwrap_or_default()
            .iter()
            .any(|a| runner::in_turn(&a.id));
        match (busy, quiet) {
            (true, _) => quiet = None,
            (false, None) => quiet = Some(Instant::now()),
            (false, Some(t)) if t.elapsed() >= Duration::from_secs(3) => break,
            _ => {}
        }
        if start.elapsed() > Duration::from_secs(limit) {
            return Err(format!("still busy after {limit}s"));
        }
        tokio::time::sleep(Duration::from_millis(300)).await;
    }
    Ok(answered.len())
}

pub async fn run(h: &H, only: Option<&str>) -> Check {
    println!(
        "  team-sync on {:?} ({})",
        engine(),
        model().unwrap_or_else(|| "engine default".into())
    );
    independence::set_level(Level::GoHard, 0).map_err(|e| e.to_string())?;
    let ana = make(h, "Ana", "Asks teammates for things", ANA);
    let ben = make(h, "Ben", "Keeps the team's facts", BEN);
    let spent0 = cost();
    let mut failed = Vec::new();
    for case in CASES {
        if only.is_some_and(|o| o != case) {
            continue;
        }
        let t = Instant::now();
        let r = match case {
            "quick" => quick(h, &ana, &ben).await,
            "busy" => busy(h, &ana, &ben).await,
            "paused" => paused(h, &ana, &ben).await,
            "cycle" => cycle(h, &ana, &ben).await,
            "long" => long(h, &ana, &ben).await,
            "overnight" => overnight(h, &ana, &ben).await,
            _ => lower(h, &ana, &ben).await,
        };
        match r {
            Ok(()) => println!("  PASS  {case:<8} {:>4}s", t.elapsed().as_secs()),
            Err(e) => {
                println!("  FAIL  {case:<8} {:>4}s  {e}", t.elapsed().as_secs());
                failed.push(format!("{case}: {e}"));
            }
        }
    }
    println!("  team-sync spend: ${:.2}", cost() - spent0);
    ensure(failed.is_empty(), failed.join("; "))
}

pub async fn only(h: &H, scenario: &str) -> Check {
    match scenario.strip_prefix("team-sync-") {
        Some(case) => {
            ensure(CASES.contains(&case), format!("no team-sync case {case:?}"))?;
            run(h, Some(case)).await
        }
        None => run(h, None).await,
    }
}

//! `rooms` (opt-in): two agents in a room, on the runner (`agents::rooms`).
//!
//! ```text
//! scripts/agents-e2e.sh rooms     # Claude Code (sonnet; AGENTS_E2E_PLAIN_MODEL)
//! ```
//!
//! The user asks @everyone. Pia has to tell the user a code word only Rex
//! knows: it asks Rex with message_agent, Rex answers in the room, and Pia
//! uses the answer in its own reply. Checked: both replied in the room's
//! thread, Pia's ask and Rex's answer are there, Pia's reply carries the
//! word, the round stayed within its 8 turns, and nothing landed in either
//! agent's own chat.

use super::*;
use app_lib::agents::rooms;

const WORD: &str = "MANGO-42";

fn model() -> String {
    std::env::var("AGENTS_E2E_PLAIN_MODEL").unwrap_or_else(|_| "sonnet".into())
}

fn make(h: &H, name: &str, role: &str, instructions: &str) -> store::Agent {
    let a = h.agent(name, role, instructions);
    store::update(&a.id, |a| {
        a.engine = Engine::Claude;
        a.model = Some(model());
    })
    .unwrap()
}

fn in_room(room: &str) -> Vec<AgentMessage> {
    rooms::messages_page(room, 500, None).unwrap_or_default()
}

pub async fn run(h: &H) -> Check {
    println!("  rooms on Claude Code ({})", model());
    let pia = make(
        h,
        "Pia",
        "Plans the launch",
        "You plan the launch. You don't know the launch code word; Rex does. When you need it, ask Rex with message_agent and use its answer.",
    );
    let rex = make(
        h,
        "Rex",
        "Keeps the launch facts",
        &format!("You keep the launch facts. The launch code word is {WORD}. Give it to a teammate who asks."),
    );
    let room = rooms::create(Some("Launch"), &[pia.id.clone(), rex.id.clone()])
        .map_err(|e| e.to_string())?;
    let sent = app_lib::commands::agent_rooms::agents_room_send(
        h.app.clone(),
        room.id.clone(),
        "@everyone say hello in one short line. Pia, also get the launch code word from Rex and tell me what it is.".into(),
        Some(Vec::new()),
        Some(true),
        None,
        None,
    )
    .await
    .map_err(|e| format!("room send failed: {e}"))?;
    ensure(
        sent.asked.len() == 2,
        format!("{} asked, not both", sent.asked.len()),
    )?;
    h.idle(
        &[&pia.id, &rex.id],
        Duration::from_secs(5),
        Duration::from_secs(420),
    )
    .await?;
    let thread = in_room(&room.id);
    for m in &thread {
        let who = if m.agent_id == pia.id {
            "Pia"
        } else if m.agent_id == rex.id {
            "Rex"
        } else {
            "room"
        };
        println!(
            "        {who:<4} {:?}: {}",
            m.kind,
            m.text
                .chars()
                .take(140)
                .collect::<String>()
                .replace('\n', " / ")
        );
    }
    let said = |id: &str| -> Vec<&AgentMessage> {
        thread
            .iter()
            .filter(|m| {
                m.agent_id == id && m.kind == MessageKind::Agent && !m.text.trim().is_empty()
            })
            .collect()
    };
    ensure(!said(&pia.id).is_empty(), "Pia didn't reply in the room")?;
    ensure(!said(&rex.id).is_empty(), "Rex didn't reply in the room")?;
    ensure(
        thread
            .iter()
            .any(|m| m.agent_id == pia.id && m.kind == MessageKind::SentToAgent),
        "Pia's ask to Rex isn't in the room",
    )?;
    ensure(
        said(&rex.id).iter().any(|m| m.text.contains(WORD)),
        "Rex's answer (the word) isn't in the room",
    )?;
    ensure(
        said(&pia.id).iter().any(|m| m.text.contains(WORD)),
        "Pia's reply doesn't use Rex's answer",
    )?;
    let view = rooms::views()
        .map_err(|e| e.to_string())?
        .into_iter()
        .find(|v| v.room.id == room.id)
        .ok_or("the room is gone")?;
    println!(
        "        round: {} of {} turns",
        view.turns_used, view.turn_cap
    );
    ensure(
        view.turns_used <= rooms::TURN_CAP && view.turns_used >= 3,
        format!("{} turns used", view.turns_used),
    )?;
    // Nothing said in the room landed in either agent's own chat.
    for (name, id) in [("Pia", &pia.id), ("Rex", &rex.id)] {
        let own = log(id)
            .into_iter()
            .filter(|m| {
                m.kind == MessageKind::Agent
                    && m.conversation.as_deref().unwrap_or("first") == "first"
            })
            .count();
        ensure(own == 0, format!("{own} replies in {name}'s own chat"))?;
        let back = store::get(id).map_err(|e| e.to_string())?;
        ensure(
            agents::conversations::loaded(&back) == "first",
            format!("{name}'s session stayed on the room"),
        )?;
    }
    Ok(())
}

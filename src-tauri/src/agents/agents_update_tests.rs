//! The one-time agents update (child of agents_update.rs): a copy first,
//! follow-ups gone, the rest left alone, and never twice.
use super::*;
use crate::agents::schedule::CheckIn;

fn check_in(id: &str, follow_up: bool) -> CheckIn {
    CheckIn {
        id: id.into(),
        note: "Send the weekly report".into(),
        repeat: None,
        next_at: 0,
        created_at: 0,
        paused: false,
        paused_on_import: false,
        runs: Vec::new(),
        retry: None,
        watch: None,
        usage: Default::default(),
        follow_up,
        then: Vec::new(),
        waiting: None,
        model: None,
        extra: Default::default(),
    }
}

fn agent(name: &str, main: bool) -> store::Agent {
    store::create(store::NewAgent {
        name: name.into(),
        role: String::new(),
        instructions: format!("# {name}\n\n## Memory\n\n- Likes short replies."),
        shape: None,
        color: None,
        is_main: main,
    })
    .unwrap()
}

#[test]
fn it_copies_first_then_removes_follow_ups_once_and_leaves_the_rest() {
    let _serial = store::tests_lock();
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path().join("agents");
    std::fs::create_dir_all(&root).unwrap();
    store::set_root_for_tests(Some(root.clone()));
    let chief = agent("Chief of Staff", true);
    let fin = agent("Finance", false);
    store::update(&fin.id, |a| {
        a.check_ins = vec![check_in("r1", false), check_in("f1", true)];
        a.paused = true;
        a.extra.insert("plain".into(), serde_json::json!(true));
    })
    .unwrap();
    let home = store::agent_home(&fin.id).unwrap();
    std::fs::write(home.join("tasks.jsonl"), "{\"old\":true}\n").unwrap();
    let memory_before = std::fs::read_to_string(home.join("CLAUDE.md")).unwrap();
    let mut said = Vec::new();
    let done = run(|id, line| said.push((id.to_string(), line.to_string()))).unwrap();
    // The copy is there, with the registry and Finance's files as they were.
    let backup = done.backup.clone().unwrap();
    assert!(backup.starts_with(dir.path().join("backups")));
    assert!(backup.join("MANIFEST.txt").exists());
    let copied = std::fs::read_to_string(backup.join("agents/agents.json")).unwrap();
    assert!(copied.contains("\"followUp\":true") || copied.contains("\"followUp\": true"));
    assert!(backup
        .join("agents")
        .join(&fin.id)
        .join("tasks.jsonl")
        .exists());
    assert!(backup
        .join("agents")
        .join(&fin.id)
        .join("CLAUDE.md")
        .exists());
    // Follow-ups gone, routines, memory, the old list and the flag kept.
    assert_eq!(done.follow_ups_removed, 1);
    let after = store::get(&fin.id).unwrap();
    assert_eq!(after.check_ins.len(), 1);
    assert_eq!(after.check_ins[0].id, "r1");
    assert!(after.paused);
    assert_eq!(after.extra.get("plain"), Some(&serde_json::json!(true)));
    assert_eq!(
        std::fs::read_to_string(home.join("CLAUDE.md")).unwrap(),
        memory_before
    );
    assert!(home.join("tasks.jsonl").exists());
    // Nothing held, so no line in the Chief's chat.
    assert!(done.paused_holding.is_empty());
    assert!(said.is_empty());
    let _ = chief;
    // Never twice.
    assert!(run(|_, _| panic!("ran twice")).is_none());
    store::set_root_for_tests(None);
}

#[test]
fn a_fresh_install_has_nothing_to_carry() {
    let _serial = store::tests_lock();
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path().join("agents");
    std::fs::create_dir_all(&root).unwrap();
    store::set_root_for_tests(Some(root.clone()));
    assert!(run(|_, _| {}).is_none());
    assert!(root.join(MARKER).exists());
    assert!(!dir.path().join("backups").exists());
    store::set_root_for_tests(None);
}

#[test]
fn the_chiefs_line_names_who_is_paused_with_work() {
    let line = paused_line(&[holding_words("Finance", 2), holding_words("Ops", 1)]);
    assert_eq!(
        line,
        "Paused, with work waiting for them: Finance (2 messages from teammates), Ops (1 message from a teammate). It runs when you resume them (each one's ⋯ menu)."
    );
}

#[test]
fn a_failed_registry_update_retries_with_the_original_backup() {
    let _serial = store::tests_lock();
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path().join("agents");
    std::fs::create_dir_all(&root).unwrap();
    store::set_root_for_tests(Some(root.clone()));
    let fin = agent("Finance", false);
    let mut stale = store::update(&fin.id, |a| a.check_ins.push(check_in("f", true))).unwrap();
    // Simulate an update returning an error after the snapshot.
    stale.id = store::new_id();
    assert!(run_for(&root, &[stale], |_, _| panic!()).is_none());
    assert!(!root.join(MARKER).exists());
    let pending = root.join(format!("{MARKER}.pending"));
    let original = std::fs::read_to_string(&pending).unwrap();
    let done = run(|_, _| panic!()).unwrap();
    assert_eq!(done.follow_ups_removed, 1);
    assert_eq!(done.backup, Some(PathBuf::from(original)));
    assert!(!pending.exists());
    assert!(root.join(MARKER).is_file());
    store::set_root_for_tests(None);
}

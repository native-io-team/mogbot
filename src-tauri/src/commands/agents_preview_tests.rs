//! "Test it" from a reply's local link (#72). Every agent, folder and port
//! here is made up.
use super::*;
use crate::agents::local_links::LocalLink;
use crate::agents::store::MessageKind;

/// A reply with no card, one local link to a project folder, and a pane open
/// on that folder; `f` gets the agent, the message and the folder.
fn link_reply_in_scratch(f: impl FnOnce(&str, &str, &str)) {
    let _serial = store::tests_lock();
    let dir = tempfile::tempdir().unwrap();
    store::set_root_for_tests(Some(dir.path().join("agents")));
    let project = dir.path().join("ShipStudio").join("acme-site");
    std::fs::create_dir_all(&project).unwrap();
    let project = project.to_string_lossy().to_string();
    let agent = store::create(store::NewAgent {
        name: "Juniper".into(),
        role: String::new(),
        instructions: String::new(),
        shape: None,
        color: None,
        is_main: false,
    })
    .unwrap();
    let mut reply = runner::new_message(
        &agent.id,
        MessageKind::Agent,
        "It's running at http://localhost:4321",
    );
    reply.local_links = vec![LocalLink {
        url: "http://localhost:4321".into(),
        label: "localhost:4321".into(),
        port: 4321,
        path: Some(project.clone()),
        project: Some(project.clone()),
        copy: false,
    }];
    store::append_message(&reply).unwrap();
    preview_test::attach_pane(&project, "main", true);
    f(&agent.id, &reply.id, &project);
    preview_test::attach_pane(&project, "main", false);
    store::set_root_for_tests(None);
}

fn block_on<T>(f: impl std::future::Future<Output = T>) -> T {
    tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .unwrap()
        .block_on(f)
}

#[test]
fn test_it_from_a_link_runs_in_the_links_folder() {
    link_reply_in_scratch(|agent, message, project| {
        let projects = vec![project.to_string()];
        let target = block_on(test_target(agent, message, Some(0), &projects))
            .unwrap_or_else(|e| panic!("Test it from the link failed: {e}"));
        assert_eq!(target.path, project);
        assert_eq!(target.project, project);
        assert!(!target.copy);
    });
}

#[test]
fn test_it_from_the_card_itself_still_says_it_has_no_project() {
    // The reply has no card: without the link there's nothing to preview,
    // which is the error #72 showed for a link.
    link_reply_in_scratch(|agent, message, project| {
        let projects = vec![project.to_string()];
        let err = block_on(test_target(agent, message, None, &projects)).unwrap_err();
        assert_eq!(err.to_string(), "This card has no project to preview.");
    });
}

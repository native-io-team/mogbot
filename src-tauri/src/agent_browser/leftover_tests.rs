//! Every test builds its own profile in a temporary folder: never the app's.
use super::*;

fn list(v: &[&str]) -> Vec<String> {
    v.iter().map(|s| s.to_string()).collect()
}

#[test]
fn a_site_is_one_visited_there_that_left_a_cookie() {
    let cookies = list(&[
        ".google.com",
        "mail.google.com",
        "os.example.com",
        ".doubleclick.net",
        "www.shop.example",
        ".notgoogle.com",
    ]);
    let visited = list(&[
        "https://mail.google.com/mail/u/0/",
        "https://os.example.com/login?next=/x",
        "https://www.shop.example/",
        // No cookie; not a site; this computer.
        "https://quiet.example/",
        "about:blank",
        "http://localhost:3000/",
        "http://127.0.0.1:3000/",
    ]);
    // Never the ad network it only loaded from.
    assert_eq!(
        sites(&cookies, &visited),
        ["google.com", "os.example.com", "shop.example"]
    );
}

#[cfg(target_os = "macos")]
fn sql(db: &Path, text: &str) {
    let ok = std::process::Command::new("/usr/bin/sqlite3")
        .arg(db)
        .arg(text)
        .status()
        .unwrap();
    assert!(ok.success());
}

/// A root and a caches folder of its own under `dir`.
#[cfg(unix)]
fn places(dir: &Path) -> Places {
    let root = dir.join("agent-browser");
    Places {
        profile: root.join("Agents"),
        root,
        caches: Some(dir.join("Caches")),
    }
}

#[cfg(target_os = "macos")]
fn made(dir: &Path) -> Places {
    let at = places(dir);
    std::fs::create_dir_all(at.profile.join("Default")).unwrap();
    std::fs::create_dir_all(dir.join("Caches/Agents/Default/Cache")).unwrap();
    sql(
        &at.profile.join("Default/Cookies"),
        "CREATE TABLE cookies(host_key, name, value);
         INSERT INTO cookies VALUES('.example.com','sess','secret');",
    );
    sql(
        &at.profile.join("Default/History"),
        "CREATE TABLE urls(url); INSERT INTO urls VALUES('https://app.example.com/');",
    );
    at
}

#[cfg(unix)]
const NOTHING: Leftover = Leftover {
    exists: false,
    sites: None,
    unfinished: false,
};

#[cfg(target_os = "macos")]
#[test]
fn only_what_the_confirm_listed_is_deleted_and_only_that_folder() {
    let dir = tempfile::tempdir().unwrap();
    // A path a file: URI would trip on.
    let at = made(&dir.path().join("a 100% #1?"));
    let (beside, other) = (
        at.root.join("keep.txt"),
        at.caches.clone().unwrap().join("Other"),
    );
    std::fs::write(&beside, "x").unwrap();
    std::fs::create_dir(&other).unwrap();
    let seen = list(&["example.com"]);
    let found = look_at(&at);
    assert_eq!(found.sites.as_deref(), Some(&seen[..]));
    assert!(!found.unfinished);

    // The confirm listed something else, or couldn't list it: kept.
    let kept = || at.profile.join("Default/Cookies").exists() && at.cache().is_some();
    for stale in [Some(&list(&["other.com"])[..]), None] {
        assert_eq!(
            clear_at(&at, true, stale, Duration::ZERO).unwrap_err(),
            CHANGED
        );
        assert!(kept());
    }
    // Still open (this process stands in for Chrome), or a lock that doesn't say: kept.
    let lock = at.profile.join("SingletonLock");
    let open = format!("My-Mac.local-{}", std::process::id());
    for held in [open.as_str(), "nowhere", "My-Mac.local-0"] {
        std::os::unix::fs::symlink(held, &lock).unwrap();
        assert_eq!(
            clear_at(&at, true, Some(&seen), Duration::ZERO).unwrap_err(),
            IN_USE,
            "{held}"
        );
        assert!(kept());
        std::fs::remove_file(&lock).unwrap();
    }
    // Left behind by a Chrome that is gone (the computer restarted): no hold.
    let mut gone = std::process::Command::new("/usr/bin/true").spawn().unwrap();
    gone.wait().unwrap();
    std::os::unix::fs::symlink(format!("My-Mac.local-{}", gone.id()), &lock).unwrap();

    clear_at(&at, true, Some(&seen), Duration::ZERO).unwrap();
    assert_eq!(look_at(&at), NOTHING);
    let left: Vec<_> = std::fs::read_dir(&at.root).unwrap().flatten().collect();
    assert_eq!(left.len(), 1, "{left:?}");
    assert!(beside.exists() && other.exists());
    // Again, with nothing there: fine.
    clear_at(&at, true, Some(&seen), Duration::ZERO).unwrap();
}

#[cfg(target_os = "macos")]
#[test]
fn a_delete_that_stopped_partway_is_shown_and_finished() {
    use std::os::unix::fs::PermissionsExt;
    let dir = tempfile::tempdir().unwrap();
    let at = made(dir.path());
    let stuck = at.profile.join("Default/stuck");
    std::fs::create_dir(&stuck).unwrap();
    std::fs::write(stuck.join("file"), "x").unwrap();
    let mode = |p: &Path, m| std::fs::set_permissions(p, std::fs::Permissions::from_mode(m));
    mode(&stuck, 0o500).unwrap();

    let e = clear_at(&at, true, Some(&list(&["example.com"])), Duration::ZERO).unwrap_err();
    assert!(e.starts_with("Part of it"), "{e}");
    let half = Leftover {
        unfinished: true,
        ..NOTHING
    };
    assert_eq!(look_at(&at), half);

    let folder = at.half_deleted().pop().unwrap();
    mode(&folder.join("Default/stuck"), 0o700).unwrap();
    // The earlier yes covered it: no list to match again.
    clear_at(&at, false, None, Duration::ZERO).unwrap();
    assert_eq!(look_at(&at), NOTHING);
    assert!(!folder.exists());

    // Only its cache left counts too, even with the folder it was in gone.
    for root_gone in [false, true] {
        if root_gone {
            std::fs::remove_dir_all(&at.root).unwrap();
        }
        std::fs::create_dir_all(dir.path().join("Caches/Agents")).unwrap();
        assert_eq!(look_at(&at), half);
        clear_at(&at, false, None, Duration::ZERO).unwrap();
        assert_eq!(look_at(&at), NOTHING);
    }
    // A link where the root was is still refused.
    std::os::unix::fs::symlink(dir.path().join("nowhere"), &at.root).unwrap();
    assert_eq!(
        clear_at(&at, false, None, Duration::ZERO).unwrap_err(),
        NOT_OURS
    );
}

#[cfg(target_os = "macos")]
#[test]
fn a_new_profile_beside_an_unfinished_delete_shows_both_and_both_go() {
    let dir = tempfile::tempdir().unwrap();
    let at = made(dir.path());
    let old = at.root.join(format!("{DELETING}{}", "0a".repeat(16)));
    std::fs::create_dir(&old).unwrap();
    let seen = look_at(&at);
    assert!(seen.exists && seen.unfinished);
    clear_at(&at, true, seen.sites.as_deref(), Duration::ZERO).unwrap();
    assert_eq!(look_at(&at), NOTHING);
    assert!(!old.exists());
}

#[cfg(unix)]
#[test]
fn only_a_real_folder_with_our_name_is_a_half_finished_delete() {
    let dir = tempfile::tempdir().unwrap();
    let at = places(dir.path());
    let theirs = dir.path().join("Theirs");
    std::fs::create_dir_all(&theirs).unwrap();
    std::fs::create_dir_all(&at.root).unwrap();
    std::fs::create_dir_all(at.caches.clone().unwrap()).unwrap();
    std::fs::write(theirs.join("keep"), "x").unwrap();
    let id = "0123456789abcdef0123456789abcdef";
    let link = at.root.join(format!("{DELETING}{id}"));
    std::os::unix::fs::symlink(&theirs, &link).unwrap();
    std::os::unix::fs::symlink(&theirs, dir.path().join("Caches/Agents")).unwrap();
    let names = [
        DELETING.to_string(),
        format!("{DELETING}{}", &id[1..]),
        format!("{DELETING}{id}0"),
        // Its own letters: a Mac takes the link's name in capitals for the link.
        format!("{DELETING}{}", "ABCDEF01".repeat(4)),
        format!("x{DELETING}{id}"),
    ];
    for n in &names {
        std::fs::create_dir(at.root.join(n)).unwrap();
    }
    assert_eq!(look_at(&at), NOTHING);
    clear_at(&at, false, None, Duration::ZERO).unwrap();
    assert!(theirs.join("keep").exists() && link.symlink_metadata().is_ok());
    assert!(names.iter().all(|n| at.root.join(n).exists()));
}

#[cfg(target_os = "macos")]
#[test]
fn its_cache_is_at_the_same_path_under_caches() {
    let library = dirs::home_dir().unwrap().join("Library");
    let root = library.join("Application Support/App/agent-browser");
    assert_eq!(
        caches_for(&root),
        Some(library.join("Caches/App/agent-browser"))
    );
    assert_eq!(caches_for(Path::new("/tmp/agent-browser")), None);
}

#[cfg(unix)]
#[test]
fn a_folder_that_isnt_the_shared_profile_is_never_deleted() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path().join("agent-browser");
    let theirs = dir.path().join("Chrome");
    std::fs::create_dir_all(root.join("Agents/deeper")).unwrap();
    std::fs::create_dir_all(theirs.join("Default")).unwrap();
    // A link in its place, a folder elsewhere, one further in, and one out.
    let link = root.join("Link");
    std::os::unix::fs::symlink(&theirs, &link).unwrap();
    for p in [
        link.clone(),
        theirs.clone(),
        root.join("Agents/deeper"),
        root.join("../Chrome"),
        root.clone(),
    ] {
        let at = Places {
            root: root.clone(),
            profile: p.clone(),
            caches: None,
        };
        assert!(p != link || !look_at(&at).exists);
        let e = clear_at(&at, true, Some(&[]), Duration::ZERO).unwrap_err();
        assert_eq!(e, NOT_OURS, "{}", p.display());
        assert!(p.exists() && theirs.join("Default").exists());
    }
}

#[test]
fn the_hold_is_let_go_by_its_holder_alone_even_on_a_panic() {
    static FLAG: AtomicBool = AtomicBool::new(false);
    let mine = Hold::take(&FLAG).unwrap();
    assert!(Hold::take(&FLAG).is_none());
    assert!(FLAG.load(Ordering::SeqCst), "a refused take let go of it");
    drop(mine);
    let broke = std::panic::catch_unwind(|| {
        let _hold = Hold::take(&FLAG).unwrap();
        panic!("mid-delete");
    });
    assert!(broke.is_err() && !FLAG.load(Ordering::SeqCst));
}

/// What a yes to "finish deleting" covers: what's left, never a profile it
/// was told isn't there, even one whose sites can't be listed.
#[cfg(target_os = "macos")]
#[test]
fn finishing_a_delete_never_takes_a_profile_that_turned_up_since() {
    let only_made = |_: &Places| {};
    let unreadable = |at: &Places| {
        std::fs::write(at.profile.join("Default/Cookies"), "not a database").unwrap();
        std::fs::write(at.profile.join("Default/History"), "not a database").unwrap();
    };
    for new in [&only_made as &dyn Fn(&Places), &unreadable] {
        let dir = tempfile::tempdir().unwrap();
        let at = places(dir.path());
        let old = at.root.join(format!("{DELETING}{}", "0a".repeat(16)));
        std::fs::create_dir_all(&old).unwrap();
        std::fs::create_dir_all(dir.path().join("Caches/Agents")).unwrap();
        let shown = look_at(&at);
        assert!(!shown.exists && shown.unfinished);

        std::fs::create_dir_all(at.profile.join("Default")).unwrap();
        new(&at);
        assert_eq!(look_at(&at).sites, None);
        let e = clear_at(&at, shown.exists, shown.sites.as_deref(), Duration::ZERO).unwrap_err();
        assert_eq!(e, CHANGED);
        assert!(at.profile.join("Default").exists() && old.exists() && at.cache().is_some());

        // Told about it, and that its sites couldn't be listed: it goes.
        let told = look_at(&at);
        clear_at(&at, told.exists, told.sites.as_deref(), Duration::ZERO).unwrap();
        assert_eq!(look_at(&at), NOTHING);
    }
}

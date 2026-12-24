//! Every test builds its own profile in a temporary folder: never the app's.
use super::*;
use std::path::PathBuf;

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

#[cfg(target_os = "macos")]
fn made(dir: &Path) -> (PathBuf, PathBuf) {
    let root = dir.join("agent-browser");
    let profile = root.join("Agents");
    std::fs::create_dir_all(profile.join("Default")).unwrap();
    sql(
        &profile.join("Default/Cookies"),
        "CREATE TABLE cookies(host_key, name, value);
         INSERT INTO cookies VALUES('.example.com','sess','secret');",
    );
    sql(
        &profile.join("Default/History"),
        "CREATE TABLE urls(url); INSERT INTO urls VALUES('https://app.example.com/');",
    );
    (root, profile)
}

#[cfg(target_os = "macos")]
#[test]
fn only_what_the_confirm_listed_is_deleted_and_only_that_folder() {
    let dir = tempfile::tempdir().unwrap();
    // A path a file: URI would trip on.
    let (root, profile) = made(&dir.path().join("a 100% #1?"));
    let beside = root.join("keep.txt");
    std::fs::write(&beside, "x").unwrap();
    let seen = list(&["example.com"]);
    assert_eq!(look_at(&profile).sites.as_deref(), Some(&seen[..]));

    // The confirm listed something else, or couldn't list it: kept.
    for stale in [Some(&list(&["other.com"])[..]), None] {
        let e = clear_at(&root, &profile, stale, Duration::ZERO).unwrap_err();
        assert_eq!(e, CHANGED);
        assert!(profile.join("Default/Cookies").exists());
    }
    // Still open (this process stands in for Chrome), or a lock that doesn't say: kept.
    let lock = profile.join("SingletonLock");
    let open = format!("My-Mac.local-{}", std::process::id());
    for held in [open.as_str(), "nowhere", "My-Mac.local-0"] {
        std::os::unix::fs::symlink(held, &lock).unwrap();
        let e = clear_at(&root, &profile, Some(&seen), Duration::ZERO).unwrap_err();
        assert_eq!(e, IN_USE, "{held}");
        assert!(profile.join("Default/Cookies").exists());
        std::fs::remove_file(&lock).unwrap();
    }
    // Left behind by a Chrome that is gone (the computer restarted): no hold.
    let mut gone = std::process::Command::new("/usr/bin/true").spawn().unwrap();
    gone.wait().unwrap();
    std::os::unix::fs::symlink(format!("My-Mac.local-{}", gone.id()), &lock).unwrap();

    clear_at(&root, &profile, Some(&seen), Duration::ZERO).unwrap();
    assert!(!look_at(&profile).exists);
    let left: Vec<_> = std::fs::read_dir(&root).unwrap().flatten().collect();
    assert_eq!(left.len(), 1, "{left:?}");
    assert!(beside.exists());
    // Again, with nothing there: fine.
    clear_at(&root, &profile, Some(&seen), Duration::ZERO).unwrap();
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
    assert!(!look_at(&link).exists);
    for p in [
        link,
        theirs.clone(),
        root.join("Agents/deeper"),
        root.join("../Chrome"),
        root.clone(),
    ] {
        let e = clear_at(&root, &p, Some(&[]), Duration::ZERO).unwrap_err();
        assert_eq!(e, NOT_OURS, "{}", p.display());
        assert!(p.exists() && theirs.join("Default").exists());
    }
}

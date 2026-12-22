use super::*;
use std::path::Path;

fn extension_dir() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("../chrome-extension/extension")
}

#[test]
fn host_name_is_one_chrome_accepts() {
    for n in [host_name(), release_host_name()] {
        assert!(n.contains(".chrome_link"));
        assert!(n
            .chars()
            .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '.' || c == '_'));
        assert!(!n.starts_with('.') && !n.contains(".."));
    }
    assert!(release_host_name().ends_with(".chrome_link"));
}

#[test]
fn a_debug_build_never_rewrites_the_installed_apps_manifest() {
    // Release: the name the extension connects to. Debug: one of its own.
    assert_eq!(
        host_name_for_build("io.native.app", false),
        "io.native.app.chrome_link"
    );
    assert_eq!(
        host_name_for_build("io.native.app", true),
        "io.native.app.chrome_link_dev"
    );
    // This test binary is a debug build: it writes, reads and removes only
    // its own manifest, and the installed app's (naming /Applications) stays.
    assert_ne!(host_name(), release_host_name());
    let udd = tempfile::tempdir().unwrap();
    let installed = Path::new("/Applications/App.app/Contents/MacOS/app");
    let theirs = install_host_named(udd.path(), &release_host_name(), installed).unwrap();
    let before = std::fs::read(&theirs).unwrap();

    let dev = Path::new("/Users/ann/code/app/target/debug/app");
    let ours = install_host(udd.path(), dev).unwrap();
    assert_ne!(ours, theirs);
    assert_eq!(
        std::fs::read(&theirs).unwrap(),
        before,
        "the installed app's manifest is untouched"
    );
    assert_eq!(
        host_state_named(udd.path(), &release_host_name(), installed),
        HostState::Current
    );
    assert_eq!(host_state(udd.path(), dev), HostState::Current);
    remove_host(udd.path());
    assert!(!ours.exists());
    assert_eq!(std::fs::read(&theirs).unwrap(), before);

    // The folders a debug build keeps in the shared data folder are its own.
    assert_eq!(dev_suffixed("chrome-host", false), "chrome-host");
    assert_eq!(dev_suffixed("chrome-host", true), "chrome-host-dev");
    let support = crate::brand::app_support_dir();
    assert_ne!(host_copy_dir(), support.join("chrome-host"));
    assert_ne!(staged_extension_dir(), support.join("chrome-extension"));
}

#[test]
fn the_manifest_names_this_binary_and_only_our_extension() {
    let m = host_manifest(Path::new("/Applications/X.app/Contents/MacOS/x"));
    assert_eq!(m["name"], host_name());
    assert_eq!(m["type"], "stdio");
    assert_eq!(m["path"], "/Applications/X.app/Contents/MacOS/x");
    let origins: Vec<&str> = m["allowed_origins"]
        .as_array()
        .unwrap()
        .iter()
        .filter_map(|v| v.as_str())
        .collect();
    assert!(origins.contains(&format!("chrome-extension://{}/", auth::DEV_EXTENSION_ID).as_str()));
    assert!(origins
        .iter()
        .all(|o| o.starts_with("chrome-extension://") && o.ends_with('/')));
    assert!(!origins.iter().any(|o| o.contains('*')));
}

#[test]
fn install_reads_back_and_notices_a_moved_app() {
    let udd = tempfile::tempdir().unwrap();
    let exe = Path::new("/tmp/one");
    assert_eq!(host_state(udd.path(), exe), HostState::Missing);
    let p = install_host(udd.path(), exe).unwrap();
    assert!(p.starts_with(udd.path().join("NativeMessagingHosts")));
    assert_eq!(host_state(udd.path(), exe), HostState::Current);
    assert_eq!(
        host_state(udd.path(), Path::new("/tmp/two")),
        HostState::Stale
    );
    remove_host(udd.path());
    assert_eq!(host_state(udd.path(), exe), HostState::Missing);
}

#[test]
fn the_dev_id_is_the_one_the_manifest_key_gives() {
    let raw = std::fs::read(extension_dir().join("manifest.json")).unwrap();
    let m: Value = serde_json::from_slice(&raw).unwrap();
    let key = m["key"].as_str().expect("the dev manifest carries its key");
    assert_eq!(id_from_key(key).unwrap(), auth::DEV_EXTENSION_ID);
    assert_eq!(m["manifest_version"], 3);
    // Only what it needs: no <all_urls> host permission outside debugger,
    // no cookies, no webRequest, no history.
    let perms: Vec<&str> = m["permissions"]
        .as_array()
        .unwrap()
        .iter()
        .filter_map(|v| v.as_str())
        .collect();
    for p in [
        "nativeMessaging",
        "debugger",
        "tabs",
        "tabGroups",
        "storage",
        "alarms",
        // Keeps the profile (and the link) alive with no windows open.
        "background",
    ] {
        assert!(perms.contains(&p), "{p} missing");
    }
    for p in [
        "cookies",
        "webRequest",
        "history",
        "downloads",
        "management",
        "scripting",
    ] {
        assert!(!perms.contains(&p), "{p} isn't needed");
    }
    assert!(m.get("host_permissions").is_none());
    assert!(m.get("content_scripts").is_none());
}

#[test]
fn staging_copies_the_extension_and_nothing_else() {
    let src = tempfile::tempdir().unwrap();
    std::fs::write(src.path().join("manifest.json"), r#"{"version":"1.2.3"}"#).unwrap();
    std::fs::create_dir(src.path().join("src")).unwrap();
    std::fs::write(src.path().join("src/a.js"), "x").unwrap();
    std::fs::write(src.path().join(".DS_Store"), "x").unwrap();
    std::fs::write(src.path().join("notes.md"), "x").unwrap();
    let out = tempfile::tempdir().unwrap();
    let dest = out.path().join("ext");
    stage_extension(src.path(), &dest).unwrap();
    assert!(dest.join("src/a.js").is_file());
    assert!(!dest.join(".DS_Store").exists());
    assert!(!dest.join("notes.md").exists());
    assert_eq!(extension_version(&dest).as_deref(), Some("1.2.3"));
    // Again, over the top.
    stage_extension(src.path(), &dest).unwrap();
    assert!(dest.join("manifest.json").is_file());
}

#[test]
fn the_real_extension_stages_whole() {
    let out = tempfile::tempdir().unwrap();
    let dest = out.path().join("ext");
    stage_extension(&extension_dir(), &dest).unwrap();
    for f in [
        "manifest.json",
        "src/service_worker.js",
        "src/protocol.js",
        "src/cdp.js",
        "src/tabs.js",
        "src/link.js",
        "popup.html",
        "icons/icon-128.png",
    ] {
        assert!(dest.join(f).is_file(), "{f} wasn't staged");
    }
}

#[test]
fn external_extensions_point_at_the_web_store_only() {
    let udd = tempfile::tempdir().unwrap();
    let p = write_external_extension(udd.path(), auth::DEV_EXTENSION_ID).unwrap();
    assert!(p.ends_with(format!(
        "External Extensions/{}.json",
        auth::DEV_EXTENSION_ID
    )));
    let v: Value = serde_json::from_slice(&std::fs::read(p).unwrap()).unwrap();
    assert_eq!(v, json!({ "external_update_url": WEB_STORE_UPDATE_URL }));
}

#[test]
fn the_extensions_page_opens_as_a_new_chrome_tab() {
    // A tab Chrome makes itself, never a launch argument (ignored for
    // chrome:// pages), and only in Google Chrome.
    assert!(OPEN_EXTENSIONS_SCRIPT.starts_with("tell application \"Google Chrome\""));
    assert!(OPEN_EXTENSIONS_SCRIPT
        .contains("make new tab with properties {URL:\"chrome://extensions/\"}"));
    assert!(OPEN_EXTENSIONS_SCRIPT.contains("if (count of windows) is 0 then"));
    assert_eq!(OPEN_EXTENSIONS_SCRIPT.matches("chrome://").count(), 2);
}

/// The owner runs a development build from `~/Desktop/Projects/...`. Chrome
/// starting a host there waits on macOS's folder prompt nobody sees, so the
/// manifest names a copy in the app's own data folder instead; an app in
/// /Applications is named as it is.
#[test]
fn a_binary_in_a_guarded_folder_is_started_from_a_copy() {
    let home = Path::new("/Users/u");
    let copies = Path::new("/Users/u/Library/Application Support/App/chrome-host");
    for guarded_exe in [
        "/Users/u/Desktop/Projects/mogbot/.claude/cargo-live/debug/mogbot",
        "/Users/u/Documents/app/target/debug/mogbot",
        "/Users/u/Downloads/target/release/mogbot",
        "/Users/u/Library/Mobile Documents/com~apple~CloudDocs/x/mogbot",
    ] {
        let exe = Path::new(guarded_exe);
        assert!(guarded(exe, home), "{guarded_exe}");
        assert_eq!(
            host_exe_for(exe, Some(home), copies),
            copies.join("mogbot"),
            "{guarded_exe}"
        );
    }
    for fine in [
        "/Applications/Mogbot.app/Contents/MacOS/mogbot",
        "/Users/u/Applications/Mogbot.app/Contents/MacOS/mogbot",
        "/Users/u/src/mogbot/target/debug/mogbot",
        // Not the Desktop folder, only a name that starts like it.
        "/Users/u/DesktopApps/mogbot",
    ] {
        let exe = Path::new(fine);
        assert!(!guarded(exe, home), "{fine}");
        assert_eq!(host_exe_for(exe, Some(home), copies), exe, "{fine}");
    }
    // A signed app's own binary is never copied out of its bundle, even in a
    // guarded folder (its signature and quarantine go with the bundle).
    let bundled = Path::new("/Users/u/Downloads/Mogbot.app/Contents/MacOS/mogbot");
    assert!(guarded(bundled, home) && in_app_bundle(bundled));
    assert_eq!(host_exe_for(bundled, Some(home), copies), bundled);
    assert!(!in_app_bundle(Path::new(
        "/Users/u/Desktop/Projects/mogbot/.claude/cargo-live/debug/mogbot"
    )));
    // No home folder known: the binary itself.
    let exe = Path::new("/Users/u/Desktop/mogbot");
    assert_eq!(host_exe_for(exe, None, copies), exe);
}

#[test]
fn the_copy_follows_the_binary_and_the_manifest_names_the_copy() {
    let t = tempfile::tempdir().unwrap();
    let udd = t.path().join("Chrome");
    let exe = t.path().join("Desktop/checkout/debug/mogbot");
    std::fs::create_dir_all(exe.parent().unwrap()).unwrap();
    std::fs::write(&exe, b"build one").unwrap();
    let target = t.path().join("support/chrome-host/mogbot");

    assert_eq!(host_state_with(&udd, &exe, &target), HostState::Missing);
    let named = prepare_host_with(&udd, &exe, &target).unwrap();
    assert_eq!(named, target);
    assert_eq!(std::fs::read(&target).unwrap(), b"build one");
    let m: Value =
        serde_json::from_slice(&std::fs::read(host_manifest_path(&udd)).unwrap()).unwrap();
    assert_eq!(m["path"], target.to_string_lossy().as_ref());
    assert_eq!(host_state_with(&udd, &exe, &target), HostState::Current);
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let mode = std::fs::metadata(&target).unwrap().permissions().mode();
        assert_eq!(mode & 0o777, 0o755, "Chrome must be able to run it");
    }

    // A rebuild: the copy is out of date until the next start refreshes it.
    std::thread::sleep(std::time::Duration::from_millis(20));
    std::fs::write(&exe, b"build two, longer").unwrap();
    assert_eq!(host_state_with(&udd, &exe, &target), HostState::Stale);
    prepare_host_with(&udd, &exe, &target).unwrap();
    assert_eq!(std::fs::read(&target).unwrap(), b"build two, longer");
    assert_eq!(host_state_with(&udd, &exe, &target), HostState::Current);

    // The copy gone (someone cleaned the folder): not Current.
    std::fs::remove_file(&target).unwrap();
    assert_eq!(host_state_with(&udd, &exe, &target), HostState::Stale);

    // An app Chrome can start as it is: no copy, the manifest names it.
    let app = t
        .path()
        .join("Applications/Mogbot.app/Contents/MacOS/mogbot");
    std::fs::create_dir_all(app.parent().unwrap()).unwrap();
    std::fs::write(&app, b"x").unwrap();
    prepare_host_with(&udd, &app, &app).unwrap();
    assert_eq!(host_state_with(&udd, &app, &app), HostState::Current);
}

/// A development build changes the extension without bumping its version;
/// the old check (versions only) left Chrome loading the old files.
#[test]
fn staging_follows_the_files_not_only_the_version() {
    let src = tempfile::tempdir().unwrap();
    std::fs::write(src.path().join("manifest.json"), r#"{"version":"1.0.0"}"#).unwrap();
    std::fs::create_dir(src.path().join("src")).unwrap();
    std::fs::write(src.path().join("src/link.js"), "one").unwrap();
    let out = tempfile::tempdir().unwrap();
    let dest = out.path().join("ext");
    assert!(needs_staging(src.path(), &dest));
    stage_extension(src.path(), &dest).unwrap();
    assert!(!needs_staging(src.path(), &dest));
    // Same version, different file.
    std::fs::write(src.path().join("src/link.js"), "two").unwrap();
    assert!(needs_staging(src.path(), &dest));
    stage_extension(src.path(), &dest).unwrap();
    assert!(!needs_staging(src.path(), &dest));
    // What staging skips doesn't count.
    std::fs::write(src.path().join(".DS_Store"), "x").unwrap();
    std::fs::write(src.path().join("notes.md"), "x").unwrap();
    assert!(!needs_staging(src.path(), &dest));
    // Nothing to stage from: nothing to do.
    let empty = tempfile::tempdir().unwrap();
    assert!(!needs_staging(empty.path(), &dest));
}

#[test]
fn chrome_user_data_is_where_this_os_keeps_it() {
    let d = chrome_user_data_dir().unwrap();
    #[cfg(target_os = "macos")]
    assert!(d.ends_with("Library/Application Support/Google/Chrome"));
    #[cfg(target_os = "windows")]
    assert!(d.ends_with(r"Google\Chrome\User Data"));
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    assert!(d.ends_with("google-chrome"));
}

#[test]
fn chromes_own_folder_is_the_first_place_written() {
    let roots = manifest_roots();
    #[cfg(not(target_os = "windows"))]
    assert_eq!(roots.first(), chrome_user_data_dir().as_ref());
    // Windows: the app's own folder, which the registry names.
    #[cfg(target_os = "windows")]
    assert_eq!(roots, vec![host_copy_dir()]);
}

#[test]
fn windows_keys_are_the_users_own_and_name_only_our_host() {
    for base in WINDOWS_HOST_KEYS {
        assert!(base.starts_with(r"Software\") && base.ends_with(r"\NativeMessagingHosts"));
    }
    assert_eq!(
        windows_host_key(WINDOWS_HOST_KEYS[0], &host_name()),
        format!(
            r"Software\Google\Chrome\NativeMessagingHosts\{}",
            host_name()
        )
    );
    assert_eq!(
        windows_external_key("abc"),
        r"Software\Google\Chrome\Extensions\abc"
    );
}

#[test]
fn only_macos_copies_the_binary_out_of_a_guarded_folder() {
    let exe = dirs::home_dir()
        .unwrap()
        .join("Desktop/checkout/target/debug/x");
    assert_eq!(host_exe(&exe) != exe, cfg!(target_os = "macos"));
}

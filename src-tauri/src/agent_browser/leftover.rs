//! The Chrome all the agents shared, now that agents use the user's own: what
//! it may still be signed in to, and clearing it when the user says so.
//!
//! Its profile stays on disk with its sign-ins (`service::profile_dir`).
//! Deleting an agent never touched it, since it was never one agent's. Here
//! the user is shown the sites and can delete it, once, on a confirm that
//! lists them. Nothing clears it by itself, and only the app's own window can
//! ask: no agent tool and no phone method reaches [`clear`].
//!
//! Only site names are read, from the profile's own databases, read-only:
//! never a cookie's name or value, never logged.

use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant};

use super::service::{self, PLAIN_HOLD};

/// What Settings → Chrome shows.
#[derive(Debug, Clone, PartialEq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Leftover {
    /// The shared profile is on this computer.
    pub exists: bool,
    /// Sites visited in it that left cookies there: the ones it may be signed
    /// in to. `None`: they couldn't be read, which is said, not hidden.
    pub sites: Option<Vec<String>>,
    /// A delete the user confirmed left part of it on disk, sign-ins maybe
    /// among it: the same button finishes it.
    pub unfinished: bool,
}

/// Why a clear didn't happen; the profile is as it was.
const CHANGED: &str =
    "The list of sites changed since you opened this. Look at it again, then delete.";
const IN_USE: &str = "The agents' shared browser is still open. Close its windows, then try again.";
const NOT_OURS: &str = "That folder isn't the shared browser's, so nothing was deleted.";

/// Where the shared browser is kept.
struct Places {
    root: PathBuf,
    profile: PathBuf,
    /// The folder its cache is under, where that is apart (see [`caches_for`]).
    caches: Option<PathBuf>,
}

impl Places {
    fn ours() -> Self {
        let root = service::profile_root();
        Places {
            profile: service::profile_dir(),
            caches: caches_for(&root),
            root,
        }
    }

    /// The profile's cache folder, when it has one: a real one, never a link.
    fn cache(&self) -> Option<PathBuf> {
        let caches = self.caches.as_deref().filter(|c| is_real_dir(c))?;
        Some(caches.join(self.profile.file_name()?)).filter(|c| is_real_dir(c))
    }

    /// Folders of a delete that didn't finish: [`DELETING`] and an id, right
    /// under the root, and never a link.
    fn half_deleted(&self) -> Vec<PathBuf> {
        if !is_real_dir(&self.root) {
            return Vec::new();
        }
        let Ok(all) = std::fs::read_dir(&self.root) else {
            return Vec::new();
        };
        all.flatten()
            .filter(|e| e.file_name().to_str().is_some_and(is_half_deleted))
            .map(|e| e.path())
            .filter(|p| is_real_dir(p))
            .collect()
    }
}

/// What the profile is renamed to before it's removed, then an id (`new_id`).
const DELETING: &str = ".deleting-";

fn is_half_deleted(name: &str) -> bool {
    name.strip_prefix(DELETING).is_some_and(|id| {
        id.len() == 32
            && id
                .bytes()
                .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
    })
}

/// On a Mac, Chrome keeps the cache of a profile under Application Support at
/// the same path under Caches (seen with a scratch profile, 24 Dec).
#[cfg(target_os = "macos")]
fn caches_for(root: &Path) -> Option<PathBuf> {
    let library = dirs::home_dir()?.join("Library");
    let rest = root
        .strip_prefix(library.join("Application Support"))
        .ok()?;
    Some(library.join("Caches").join(rest))
}

/// Elsewhere it's inside the profile.
#[cfg(not(target_os = "macos"))]
fn caches_for(_: &Path) -> Option<PathBuf> {
    None
}

pub fn look() -> Leftover {
    look_at(&Places::ours())
}

fn look_at(at: &Places) -> Leftover {
    let exists = is_real_dir(&at.profile);
    Leftover {
        exists,
        sites: if exists { sites_in(&at.profile) } else { None },
        unfinished: !at.half_deleted().is_empty() || (!exists && at.cache().is_some()),
    }
}

/// A folder itself, never a link to one: a link could point anywhere.
fn is_real_dir(p: &Path) -> bool {
    p.symlink_metadata().is_ok_and(|m| m.is_dir())
}

/// Nothing there at all; not the same as something that can't be read.
fn is_missing(p: &Path) -> bool {
    p.symlink_metadata()
        .is_err_and(|e| e.kind() == std::io::ErrorKind::NotFound)
}

/// The profile held as a plain sign-in holds it, so nothing starts this Chrome
/// meanwhile; let go however the delete ends.
struct Hold(&'static AtomicBool);

impl Hold {
    /// None when someone else holds it. Never made and dropped on that path:
    /// dropping one lets go.
    fn take(flag: &'static AtomicBool) -> Option<Hold> {
        if flag.swap(true, Ordering::SeqCst) {
            return None;
        }
        Some(Hold(flag))
    }
}

impl Drop for Hold {
    fn drop(&mut self) {
        self.0.store(false, Ordering::SeqCst);
    }
}

/// Delete the shared profile, sign-ins and all, and whatever an earlier delete
/// left. `existed`: the confirm was about a profile, not only about what a
/// delete left; one that turned up since stops it. `seen`: the sites it
/// listed; a new one stops it too, so the yes covers what it said.
pub fn clear(existed: bool, seen: Option<Vec<String>>) -> Result<Leftover, String> {
    let _hold = Hold::take(&PLAIN_HOLD).ok_or(IN_USE)?;
    service::shutdown();
    let at = Places::ours();
    clear_at(&at, existed, seen.as_deref(), Duration::from_secs(8))?;
    tracing::info!("[AgentBrowser] the shared profile was deleted, as the user asked");
    Ok(look_at(&at))
}

fn clear_at(
    at: &Places,
    existed: bool,
    seen: Option<&[String]>,
    wait: Duration,
) -> Result<(), String> {
    let Places { root, profile, .. } = at;
    let ours = super::chrome::profile_is_ours(profile, root)
        && profile.parent() == Some(root.as_path())
        // Gone altogether is fine: its cache, kept elsewhere, may still be here.
        && (is_real_dir(root) || is_missing(root));
    if !ours || profile.symlink_metadata().is_ok_and(|m| !m.is_dir()) {
        return Err(NOT_OURS.into());
    }
    if profile.exists() {
        // Before anything goes, what an earlier delete left included.
        if !existed {
            return Err(CHANGED.into());
        }
        let end = Instant::now() + wait;
        while in_use(profile) {
            if Instant::now() >= end {
                return Err(IN_USE.into());
            }
            std::thread::sleep(Duration::from_millis(100));
        }
        let now = sites_in(profile);
        let covered = match (&now, seen) {
            (Some(now), Some(seen)) => now.iter().all(|s| seen.contains(s)),
            // Couldn't be listed then either, and the confirm said so.
            (None, None) => true,
            _ => false,
        };
        if !covered {
            return Err(CHANGED.into());
        }
        // Out of the way in one step first, so a delete cut short leaves nothing
        // a browser would open as half a profile.
        let gone = root.join(format!("{DELETING}{}", crate::agents::store::new_id()));
        std::fs::rename(profile, &gone).map_err(|e| format!("It couldn't be deleted: {e}"))?;
    }
    // This one, and any an earlier yes covered that didn't finish.
    let mut failed = None;
    for dir in at.half_deleted().into_iter().chain(at.cache()) {
        if let Err(e) = std::fs::remove_dir_all(&dir) {
            failed.get_or_insert(e);
        }
    }
    match failed {
        Some(e) => Err(format!(
            "Part of it couldn't be deleted yet: {e}. Try again."
        )),
        None => Ok(()),
    }
}

/// Whether a Chrome has this profile open. Its lock is a link to `host-pid`
/// that goes as it exits, but stays after a crash or a restart of the
/// computer: then nothing runs under that pid. One that names no pid counts as open.
fn in_use(profile: &Path) -> bool {
    let lock = profile.join("SingletonLock");
    if lock.symlink_metadata().is_err() {
        return false;
    }
    std::fs::read_link(&lock)
        .ok()
        .and_then(|to| to.to_str()?.rsplit_once('-')?.1.parse::<u32>().ok())
        .is_none_or(running)
}

/// A process with this id exists (another user's counts too).
#[cfg(unix)]
fn running(pid: u32) -> bool {
    let Some(pid) = libc::pid_t::try_from(pid).ok().filter(|p| *p > 0) else {
        return true;
    };
    // SAFETY: signal 0 sends nothing; it only asks whether the process exists.
    let found = unsafe { libc::kill(pid, 0) == 0 };
    found || std::io::Error::last_os_error().raw_os_error() != Some(libc::ESRCH)
}

/// Chrome keeps no such link elsewhere; if one is there, leave it be.
#[cfg(not(unix))]
fn running(_: u32) -> bool {
    true
}

/// The sites visited in this profile that a cookie there applies to.
fn sites_in(profile: &Path) -> Option<Vec<String>> {
    let main = profile.join("Default");
    let jar = [main.join("Network/Cookies"), main.join("Cookies")]
        .into_iter()
        .find(|p| p.is_file());
    let history = main.join("History");
    let (Some(jar), true) = (jar, history.is_file()) else {
        // Never used: nothing to be signed in to.
        return (!main.exists()).then(Vec::new);
    };
    let cookies = column(&jar, "SELECT DISTINCT host_key FROM cookies")?;
    let visited = column(&history, "SELECT DISTINCT url FROM urls")?;
    Some(sites(&cookies, &visited))
}

/// A page's cookies are its host's and its parents': the site is named by the
/// widest one that applies ("google.com" for mail.google.com). Pure.
fn sites(cookies: &[String], visited: &[String]) -> Vec<String> {
    let mut out: Vec<String> = visited
        .iter()
        .filter_map(|u| crate::agents::browser_gate::host_of(u))
        .filter(|h| h.contains('.') && h.parse::<std::net::IpAddr>().is_err())
        .filter_map(|host| {
            cookies
                .iter()
                .filter_map(|c| match c.strip_prefix('.') {
                    Some(wide) => (host == wide || host.ends_with(c.as_str())).then_some(wide),
                    None => (*c == host).then_some(c.as_str()),
                })
                .min_by_key(|site| site.len())
                .map(|site| site.trim_start_matches("www.").to_string())
        })
        .collect();
    out.sort();
    out.dedup();
    out
}

/// One text column, read-only and without waiting on Chrome's lock. `None`
/// when it can't be read (no `sqlite3` on Windows).
fn column(db: &Path, sql: &str) -> Option<Vec<String>> {
    // A file: URI: what would end the path or start its options is escaped.
    let path = db
        .to_str()?
        .replace('%', "%25")
        .replace('?', "%3f")
        .replace('#', "%23");
    let out = crate::utils::create_command("/usr/bin/sqlite3")
        .arg("-readonly")
        .arg(format!("file:{path}?immutable=1"))
        .arg(sql)
        .output()
        .ok()
        .filter(|o| o.status.success())?;
    Some(
        String::from_utf8_lossy(&out.stdout)
            .lines()
            .map(str::to_string)
            .collect(),
    )
}

#[cfg(test)]
#[path = "leftover_tests.rs"]
mod tests;

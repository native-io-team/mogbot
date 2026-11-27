//! A watchdog for the two local servers everything else rides on: the
//! phone's companion server and the agent bridge.
//!
//! The night the app hung, both were accepting sockets and answering
//! nothing, and nothing said so: the log was quiet because the threads that
//! would have written to it were the ones stuck. This runs on a plain
//! thread of its own (never the async runtime it is watching), asks each
//! server for a path that doesn't exist every [`PERIOD`] over loopback, and
//! counts any HTTP answer at all as alive (a 404 still means the runtime
//! accepted, routed and answered). When one has given no answer for
//! [`STALL`], the log gets one loud error naming it and how long, where the
//! agents list's lock is held from, and the path of a `sample` of every
//! thread in the process (macOS's own profiler), so the next hang can be
//! read rather than guessed at. Once it answers again, that is logged too.
//!
//! A server that isn't running (no port, or the port refuses) is not a hang
//! and says nothing.
//!
//! Silence isn't always the server's. When macOS holds the whole app up (a
//! hidden window put to App Nap, or a Mac with too little CPU to go round),
//! this thread is held up with it and its checks run late, and the time it
//! was late used to count as the server's silence (issue #21: 20 to 43 s,
//! every thread idle in the sample). Each check now measures how late it
//! ran. When at least half of a silence was the app itself held up, the
//! error says so, from a line of its own, so it is reported apart from a
//! server that hung.

use std::io::{Read, Write};
use std::net::{SocketAddr, TcpStream};
use std::time::{Duration, Instant};

/// How often each server is asked.
const PERIOD: Duration = Duration::from_secs(10);
/// How long one probe waits for an answer.
const PROBE_TIMEOUT: Duration = Duration::from_secs(5);
/// How long a server goes without answering before it's reported.
const STALL: Duration = Duration::from_secs(20);
/// At most one `sample` of the process in this long, whatever stalls.
const SAMPLE_EVERY: Duration = Duration::from_secs(600);

/// What a probe found.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Probe {
    /// Some HTTP answer came back.
    Answered,
    /// Connected (or tried to) and heard nothing in time.
    Silent,
    /// Nothing listening: off, not hung.
    NotRunning,
}

/// Ask the server on `port` for a path that doesn't exist, within `timeout`.
pub fn probe(port: u16, timeout: Duration) -> Probe {
    let addr = SocketAddr::from(([127, 0, 0, 1], port));
    let mut stream = match TcpStream::connect_timeout(&addr, timeout) {
        Ok(s) => s,
        Err(e) if e.kind() == std::io::ErrorKind::ConnectionRefused => return Probe::NotRunning,
        // A full backlog (an accept loop that stopped) times out here.
        Err(_) => return Probe::Silent,
    };
    let _ = stream.set_read_timeout(Some(timeout));
    let _ = stream.set_write_timeout(Some(timeout));
    // A loopback Host and no Origin: both servers refuse anything else.
    let ask = "GET /watchdog HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: close\r\n\r\n";
    if stream.write_all(ask.as_bytes()).is_err() {
        return Probe::Silent;
    }
    let mut first = [0u8; 5];
    match stream.read_exact(&mut first) {
        Ok(()) if &first == b"HTTP/" => Probe::Answered,
        _ => Probe::Silent,
    }
}

/// What one server's run of probes adds up to.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Verdict {
    /// Silent for `for_` now: report it.
    Stalled { for_: Duration },
    /// Silent for `for_`, but this thread's own checks ran `held` late in
    /// it (at least half): the app as a whole was held up, not only the
    /// server.
    HeldUp { for_: Duration, held: Duration },
    /// Answering again after a stall that was reported.
    Recovered { after: Duration },
}

/// One server's state between probes.
#[derive(Debug, Default)]
pub struct Tracker {
    silent_since: Option<Instant>,
    reported: bool,
    /// How late this thread's checks ran while the server was silent.
    held: Duration,
}

impl Tracker {
    /// Take one probe's result at `now`; a verdict when one is due. A stall
    /// is reported once, however long it lasts.
    pub fn observe(&mut self, probe: Probe, now: Instant, stall: Duration) -> Option<Verdict> {
        self.observe_late(probe, now, stall, Duration::ZERO)
    }

    /// [`Tracker::observe`] for a check that ran `late` after it was due.
    pub fn observe_late(
        &mut self,
        probe: Probe,
        now: Instant,
        stall: Duration,
        late: Duration,
    ) -> Option<Verdict> {
        match probe {
            Probe::Silent => {
                // How late the check that first finds it silent ran is from
                // before the silence it starts counting.
                if self.silent_since.is_some() {
                    self.held += late;
                }
                let since = *self.silent_since.get_or_insert(now);
                let for_ = now.saturating_duration_since(since);
                if !self.reported && for_ >= stall {
                    self.reported = true;
                    let held = self.held.min(for_);
                    if held * 2 >= for_ {
                        return Some(Verdict::HeldUp { for_, held });
                    }
                    return Some(Verdict::Stalled { for_ });
                }
                None
            }
            Probe::Answered | Probe::NotRunning => {
                self.held = Duration::ZERO;
                let since = self.silent_since.take();
                let was_reported = std::mem::take(&mut self.reported);
                match (since, was_reported, probe) {
                    (Some(since), true, Probe::Answered) => Some(Verdict::Recovered {
                        after: now.saturating_duration_since(since),
                    }),
                    _ => None,
                }
            }
        }
    }
}

struct Watched {
    name: &'static str,
    port: fn() -> Option<u16>,
    tracker: Tracker,
}

/// Start watching, on a thread of its own. Once per process.
pub fn spawn() {
    static STARTED: std::sync::Once = std::sync::Once::new();
    STARTED.call_once(|| {
        let started = std::thread::Builder::new()
            .name("watchdog".into())
            .spawn(run);
        if let Err(e) = started {
            tracing::warn!("[Watchdog] couldn't start: {e}");
        }
    });
}

fn run() {
    let mut watched = [
        Watched {
            name: "phone server",
            port: crate::companion::desktop::running_port,
            tracker: Tracker::default(),
        },
        Watched {
            name: "agent bridge",
            port: crate::agent_bridge::running_port,
            tracker: Tracker::default(),
        },
    ];
    let mut last_sample: Option<Instant> = None;
    let mut sample_now = || {
        if last_sample.is_none_or(|t| t.elapsed() >= SAMPLE_EVERY) {
            last_sample = Some(Instant::now());
            sample_threads()
        } else {
            None
        }
    };
    loop {
        // Measured from the sleep alone: a silent probe's own wait isn't late.
        let due = Instant::now() + PERIOD;
        std::thread::sleep(PERIOD);
        let late = Instant::now().saturating_duration_since(due);
        for w in watched.iter_mut() {
            let result = match (w.port)() {
                Some(port) => probe(port, PROBE_TIMEOUT),
                None => Probe::NotRunning,
            };
            match w.tracker.observe_late(result, Instant::now(), STALL, late) {
                // Its own line, so it is reported apart from a server that hung.
                Some(Verdict::HeldUp { for_, held }) => {
                    let sample = sample_now();
                    tracing::error!(
                        "[Watchdog] the {} hasn't answered on this Mac for {}s, but this whole app was held up for {}s of it (macOS slowing or pausing it: App Nap while its window is hidden, or too little CPU to go round{}), not only that server. {}",
                        w.name,
                        for_.as_secs(),
                        held.as_secs(),
                        load_note(),
                        summary(sample.as_deref())
                    );
                }
                Some(Verdict::Stalled { for_ }) => {
                    let sample = sample_now();
                    tracing::error!(
                        "[Watchdog] the {} hasn't answered on this Mac for {}s. {}",
                        w.name,
                        for_.as_secs(),
                        summary(sample.as_deref())
                    );
                }
                Some(Verdict::Recovered { after }) => tracing::warn!(
                    "[Watchdog] the {} is answering again, after {}s without",
                    w.name,
                    after.as_secs()
                ),
                None => {}
            }
        }
    }
}

/// ", load 12.3 on 10 cores", when it can be read.
fn load_note() -> String {
    let cores = std::thread::available_parallelism().map_or(0, |n| n.get());
    match crate::timing::load_1m() {
        Some(load) if cores > 0 => format!(", load {load:.1} on {cores} cores"),
        _ => String::new(),
    }
}

/// What the report says beyond the server's name: who holds the agents
/// list's lock, and where the threads' stacks were written.
fn summary(sample: Option<&std::path::Path>) -> String {
    let lock = match crate::agents::store::lock::holder() {
        Some((at, held)) => format!(
            "The agents list's lock is held from {at} for {}s.",
            held.as_secs()
        ),
        None => "The agents list's lock is free.".to_string(),
    };
    let threads = match sample {
        Some(path) => format!(" Every thread's stack: {}", path.display()),
        None => " (No thread sample this time.)".to_string(),
    };
    format!("{lock}{threads}")
}

/// `sample` every thread of this process for two seconds into the logs
/// folder: the stacks say what each one is waiting on. None when it can't.
fn sample_threads() -> Option<std::path::PathBuf> {
    let dir = crate::brand::logs_dir();
    let _ = std::fs::create_dir_all(&dir);
    let path = dir.join(format!(
        "hang-{}.txt",
        chrono::Local::now().format("%Y%m%d-%H%M%S")
    ));
    let mut child = crate::utils::create_command("/usr/bin/sample")
        .arg(std::process::id().to_string())
        .arg("2")
        .arg("-file")
        .arg(&path)
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .spawn()
        .ok()?;
    // `sample` takes its two seconds and a little to symbolicate.
    let deadline = Instant::now() + Duration::from_secs(30);
    loop {
        match child.try_wait() {
            Ok(Some(status)) if status.success() => return Some(path),
            Ok(Some(_)) | Err(_) => return None,
            Ok(None) if Instant::now() >= deadline => {
                let _ = child.kill();
                let _ = child.wait();
                return None;
            }
            Ok(None) => std::thread::sleep(Duration::from_millis(200)),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::net::TcpListener;

    /// A server that accepts and never says a word (the hang): the probe
    /// gives up within its timeout and calls it silent.
    #[test]
    fn a_silent_server_is_silent_within_the_timeout() {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        let held = std::thread::spawn(move || {
            let (socket, _) = listener.accept().unwrap();
            std::thread::sleep(Duration::from_secs(2));
            drop(socket);
        });
        let started = Instant::now();
        assert_eq!(probe(port, Duration::from_millis(300)), Probe::Silent);
        assert!(started.elapsed() < Duration::from_secs(2));
        held.join().unwrap();
    }

    /// Any HTTP answer is alive, a 404 included.
    #[test]
    fn any_http_answer_is_alive() {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        let server = std::thread::spawn(move || {
            let (mut socket, _) = listener.accept().unwrap();
            let mut buf = [0u8; 256];
            let _ = socket.read(&mut buf);
            let _ = socket.write_all(b"HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\n\r\n");
        });
        assert_eq!(probe(port, Duration::from_secs(2)), Probe::Answered);
        server.join().unwrap();
    }

    /// Nothing listening is off, not hung.
    #[test]
    fn nothing_listening_is_not_running() {
        let port = {
            let l = TcpListener::bind("127.0.0.1:0").unwrap();
            l.local_addr().unwrap().port()
        };
        // Windows retries a refused loopback connect for about two seconds
        // before saying so; the watchdog's own timeout is longer than that.
        assert_eq!(probe(port, PROBE_TIMEOUT), Probe::NotRunning);
    }

    /// Reported once when silent past the stall, and once when it's back.
    #[test]
    fn a_stall_is_reported_once_and_its_end_too() {
        let stall = Duration::from_secs(20);
        let t0 = Instant::now();
        let at = |s: u64| t0 + Duration::from_secs(s);
        let mut t = Tracker::default();
        assert_eq!(t.observe(Probe::Silent, at(0), stall), None);
        assert_eq!(t.observe(Probe::Silent, at(10), stall), None);
        assert_eq!(
            t.observe(Probe::Silent, at(20), stall),
            Some(Verdict::Stalled {
                for_: Duration::from_secs(20)
            })
        );
        assert_eq!(t.observe(Probe::Silent, at(30), stall), None);
        assert_eq!(
            t.observe(Probe::Answered, at(40), stall),
            Some(Verdict::Recovered {
                after: Duration::from_secs(40)
            })
        );
        // A blip shorter than the stall says nothing either way.
        assert_eq!(t.observe(Probe::Silent, at(50), stall), None);
        assert_eq!(t.observe(Probe::Answered, at(60), stall), None);
        // A server switched off mid-stall isn't "answering again".
        assert_eq!(t.observe(Probe::Silent, at(70), stall), None);
        assert!(t.observe(Probe::Silent, at(95), stall).is_some());
        assert_eq!(t.observe(Probe::NotRunning, at(100), stall), None);
    }

    /// Issue #21: one silent check, then the next ran 24 s late because the
    /// app itself was held up. 34 s of "silence", 24 of it the watchdog's
    /// own: said as the app held up, not as the server hung.
    #[test]
    fn a_silence_that_was_mostly_the_app_held_up_says_so() {
        let stall = Duration::from_secs(20);
        let t0 = Instant::now();
        let at = |s: u64| t0 + Duration::from_secs(s);
        let mut t = Tracker::default();
        // The first silent check ran late too: that was before the silence.
        assert_eq!(
            t.observe_late(Probe::Silent, at(0), stall, Duration::from_secs(9)),
            None
        );
        assert_eq!(
            t.observe_late(Probe::Silent, at(34), stall, Duration::from_secs(24)),
            Some(Verdict::HeldUp {
                for_: Duration::from_secs(34),
                held: Duration::from_secs(24)
            })
        );
        // Answering again ends it, and the next silence starts from nothing.
        assert_eq!(
            t.observe(Probe::Answered, at(44), stall),
            Some(Verdict::Recovered {
                after: Duration::from_secs(44)
            })
        );
        assert_eq!(t.observe(Probe::Silent, at(50), stall), None);
        assert_eq!(t.observe(Probe::Silent, at(60), stall), None);
        assert_eq!(
            t.observe(Probe::Silent, at(70), stall),
            Some(Verdict::Stalled {
                for_: Duration::from_secs(20)
            })
        );
    }

    /// Checks a little late (a busy Mac) through a real silence are still
    /// the server's: under half of it.
    #[test]
    fn a_silence_with_checks_a_little_late_is_still_the_servers() {
        let stall = Duration::from_secs(20);
        let t0 = Instant::now();
        let at = |s: u64| t0 + Duration::from_secs(s);
        let mut t = Tracker::default();
        let late = Duration::from_secs(2);
        assert_eq!(t.observe_late(Probe::Silent, at(0), stall, late), None);
        assert_eq!(t.observe_late(Probe::Silent, at(12), stall, late), None);
        assert_eq!(
            t.observe_late(Probe::Silent, at(24), stall, late),
            Some(Verdict::Stalled {
                for_: Duration::from_secs(24)
            })
        );
    }
}

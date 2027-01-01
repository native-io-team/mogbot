//! Hearing that this Mac is about to sleep, in time to tell the phones.
//!
//! From the phone a sleeping Mac, a closed app and a dropped network all look
//! the same: silence. macOS says "will sleep" and waits for each listener's
//! answer, so the phones are told first (`HubItem::GoingToSleep`), then the
//! Mac goes. A phone can then say the Mac went to sleep, not guess (#149).
//! macOS only: elsewhere the phone keeps its "may be asleep".

use std::ffi::c_void;
use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};
use std::time::Duration;

use core_foundation::base::TCFType;
use core_foundation::runloop::{
    kCFRunLoopDefaultMode, CFRunLoop, CFRunLoopSource, CFRunLoopSourceRef,
};

/// `IOMessage.h`: may it sleep (idle), it will, whatever we say.
const CAN_SYSTEM_SLEEP: u32 = 0xe000_0270;
const SYSTEM_WILL_SLEEP: u32 = 0xe000_0280;
/// Long enough for the words to leave; macOS would wait 30 s.
const TELL_FOR: Duration = Duration::from_millis(400);

type Callback = extern "C" fn(*mut c_void, u32, u32, *mut c_void);

#[link(name = "IOKit", kind = "framework")]
extern "C" {
    fn IORegisterForSystemPower(
        refcon: *mut c_void,
        port: *mut *mut c_void,
        callback: Callback,
        notifier: *mut u32,
    ) -> u32;
    fn IOAllowPowerChange(port: u32, id: isize) -> i32;
    fn IONotificationPortGetRunLoopSource(port: *mut c_void) -> CFRunLoopSourceRef;
}

static STARTED: AtomicBool = AtomicBool::new(false);
/// The power connection `IOAllowPowerChange` answers on.
static ROOT: AtomicU32 = AtomicU32::new(0);

/// Whether a power message is the one to tell phones about, and whether
/// macOS waits for an answer to it.
fn reads_as(message: u32) -> (bool, bool) {
    let will = message == SYSTEM_WILL_SLEEP;
    (will, will || message == CAN_SYSTEM_SLEEP)
}

extern "C" fn on_power(_: *mut c_void, _: u32, message: u32, id: *mut c_void) {
    let (tell, answer) = reads_as(message);
    if tell && super::desktop::say_going_to_sleep() {
        std::thread::sleep(TELL_FOR);
    }
    if answer {
        // SAFETY: the connection registered below, and the id macOS just gave.
        unsafe { IOAllowPowerChange(ROOT.load(Ordering::SeqCst), id as isize) };
    }
}

/// Listen for the rest of this run, on a thread of its own. Once.
pub fn start() {
    if STARTED.swap(true, Ordering::SeqCst) {
        return;
    }
    let spawned = std::thread::Builder::new()
        .name("sleep-watch".into())
        .spawn(|| {
            let mut port = std::ptr::null_mut();
            let mut notifier = 0;
            // SAFETY: both out-pointers outlive the call; the callback is static.
            let root = unsafe {
                IORegisterForSystemPower(std::ptr::null_mut(), &mut port, on_power, &mut notifier)
            };
            if root == 0 || port.is_null() {
                tracing::warn!("[Companion] macOS won't say when this Mac sleeps");
                return;
            }
            ROOT.store(root, Ordering::SeqCst);
            // SAFETY: the port is live, and owns the source it returns.
            unsafe {
                let source =
                    CFRunLoopSource::wrap_under_get_rule(IONotificationPortGetRunLoopSource(port));
                CFRunLoop::get_current().add_source(&source, kCFRunLoopDefaultMode);
            }
            CFRunLoop::run_current();
        });
    if let Err(e) = spawned {
        tracing::warn!("[Companion] no sleep watch: {e}");
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_a_sleep_that_is_happening_is_told_and_every_question_is_answered() {
        assert_eq!(reads_as(SYSTEM_WILL_SLEEP), (true, true));
        // "May I sleep?" can still be refused by another app: not told yet.
        assert_eq!(reads_as(CAN_SYSTEM_SLEEP), (false, true));
        // Waking (kIOMessageSystemHasPoweredOn) is neither.
        assert_eq!(reads_as(0xe000_0300), (false, false));
    }
}

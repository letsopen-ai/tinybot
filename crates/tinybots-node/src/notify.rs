//! "A bot is using this computer" system notices (design v7 §5.1).
//!
//! The node tells the person at this computer when a bot starts working after a
//! long quiet period: one notice per idle period, the first accepted action
//! after launch counts, and refused or paused calls never raise one. The notice
//! carries the bot's display name only — never arguments, paths, file contents
//! or commands.
//!
//! The decision is pure and driven by the injected [`Clock`], so tests use a
//! manual clock and a fake [`Notifier`]. Showing a notice is best effort: a
//! missing or denied notification permission, or a notifier that fails, must
//! never block or delay the call that triggered it.

use std::sync::{Arc, Mutex};

use crate::clock::Clock;

/// A bot action after at least this much quiet time starts a new idle period
/// and is worth one notification.
pub const IDLE_NOTICE_WINDOW_MS: u64 = 10 * 60 * 1000;

/// Title of every bot-activity notice.
pub const ACTIVITY_NOTICE_TITLE: &str = "tinybots";

/// One system notification. `body` is `<bot name> is using this computer`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ActivityNotice {
    pub title: String,
    pub body: String,
}

impl ActivityNotice {
    /// Build the notice for one bot. Only the already-sanitised display name is
    /// used, so no argument, path, file content or command can leak into it.
    pub fn for_bot(bot_name: &str) -> Self {
        let name = bot_name.trim();
        let name = if name.is_empty() { "A bot" } else { name };
        Self {
            title: ACTIVITY_NOTICE_TITLE.to_string(),
            body: format!("{name} is using this computer"),
        }
    }
}

/// Shows one system notification. Implementations must return promptly and
/// must never require permission: a missing or denied permission simply drops
/// the notice. They must not block or raise on the calling thread.
pub trait Notifier: Send + Sync {
    fn notify(&self, notice: &ActivityNotice);
}

/// The notifier used when nothing can be shown (tests, headless runs and
/// platforms without an implementation yet).
#[derive(Debug, Default, Clone, Copy)]
pub struct NoopNotifier;

impl Notifier for NoopNotifier {
    fn notify(&self, _notice: &ActivityNotice) {}
}

/// The notifier for this platform. A notice is dropped when no implementation
/// exists; nothing else changes.
pub fn system_notifier() -> Arc<dyn Notifier> {
    #[cfg(target_os = "macos")]
    {
        Arc::new(crate::notify_macos::MacosNotifier)
    }
    #[cfg(not(target_os = "macos"))]
    {
        Arc::new(NoopNotifier)
    }
}

/// Asks for notification permission once, in the background. On macOS this is
/// the one system prompt; it is not part of a settings row and does not add a
/// step to the first-run Full Disk Access guide. It never blocks a call.
pub fn request_permission_once() {
    #[cfg(target_os = "macos")]
    {
        crate::notify_macos::request_permission_once();
    }
}

/// Remembers the last accepted bot action on this computer and decides when the
/// first action of a new idle period earns a notification.
pub struct ActivityNotifier {
    clock: Arc<dyn Clock>,
    notifier: Arc<dyn Notifier>,
    window_ms: u64,
    last_action_ms: Mutex<Option<u64>>,
}

impl ActivityNotifier {
    pub fn new(clock: Arc<dyn Clock>, notifier: Arc<dyn Notifier>) -> Self {
        Self::with_window(clock, notifier, IDLE_NOTICE_WINDOW_MS)
    }

    /// Notifier with an overridden idle window, for tests.
    pub fn with_window(clock: Arc<dyn Clock>, notifier: Arc<dyn Notifier>, window_ms: u64) -> Self {
        Self {
            clock,
            notifier,
            window_ms,
            last_action_ms: Mutex::new(None),
        }
    }

    /// Records one accepted action and raises at most one notice per idle
    /// period. Returns the notice that was shown, if any.
    ///
    /// Concurrent first calls are serialised on the state lock, so exactly one
    /// of them notifies. Recording the action before notifying means a slow or
    /// failing notifier cannot cause a second notice for the same period.
    pub fn record_action(&self, bot_name: &str) -> Option<ActivityNotice> {
        let now = self.clock.now_ms();
        let due = {
            let mut last = self
                .last_action_ms
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            let due = match *last {
                None => true,
                Some(previous) => now.saturating_sub(previous) >= self.window_ms,
            };
            *last = Some(now);
            due
        };
        if !due {
            return None;
        }
        let notice = ActivityNotice::for_bot(bot_name);
        let notifier = Arc::clone(&self.notifier);
        let shown = notice.clone();
        // A notifier that panics still leaves the call untouched.
        let _ = std::panic::catch_unwind(std::panic::AssertUnwindSafe(move || {
            notifier.notify(&shown);
        }));
        Some(notice)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::clock::ManualClock;
    use std::sync::atomic::{AtomicUsize, Ordering};

    #[derive(Default)]
    struct FakeNotifier {
        notices: Mutex<Vec<ActivityNotice>>,
        calls: AtomicUsize,
    }

    impl FakeNotifier {
        fn notices(&self) -> Vec<ActivityNotice> {
            self.notices.lock().expect("notices").clone()
        }

        fn calls(&self) -> usize {
            self.calls.load(Ordering::SeqCst)
        }
    }

    impl Notifier for FakeNotifier {
        fn notify(&self, notice: &ActivityNotice) {
            self.calls.fetch_add(1, Ordering::SeqCst);
            self.notices.lock().expect("notices").push(notice.clone());
        }
    }

    struct PanickingNotifier;

    impl Notifier for PanickingNotifier {
        fn notify(&self, _notice: &ActivityNotice) {
            panic!("the notification could not be shown");
        }
    }

    fn setup(now_ms: u64) -> (Arc<ManualClock>, Arc<FakeNotifier>, ActivityNotifier) {
        let clock = Arc::new(ManualClock::new(now_ms));
        let notifier = Arc::new(FakeNotifier::default());
        let activity = ActivityNotifier::new(
            Arc::clone(&clock) as Arc<dyn Clock>,
            Arc::clone(&notifier) as Arc<dyn Notifier>,
        );
        (clock, notifier, activity)
    }

    #[test]
    fn first_action_after_launch_raises_one_notice_with_the_bot_name_only() {
        let (_clock, notifier, activity) = setup(1_800_000_000_000);
        let notice = activity.record_action("pip").expect("first notice");
        assert_eq!(notice.title, "tinybots");
        assert_eq!(notice.body, "pip is using this computer");
        assert_eq!(notifier.notices(), vec![notice]);
        assert_eq!(notifier.calls(), 1);
    }

    #[test]
    fn actions_inside_the_idle_window_stay_quiet() {
        let (clock, notifier, activity) = setup(1_000_000);
        assert!(activity.record_action("pip").is_some());
        clock.advance_ms(IDLE_NOTICE_WINDOW_MS - 1);
        assert!(activity.record_action("pip").is_none());
        assert_eq!(notifier.calls(), 1);
    }

    #[test]
    fn exactly_one_notice_per_idle_period() {
        let (clock, notifier, activity) = setup(1_000_000);
        assert!(activity.record_action("pip").is_some());
        for _ in 0..5 {
            clock.advance_ms(60_000);
            assert!(activity.record_action("pip").is_none());
        }
        // Ten quiet minutes after the last action start a new period.
        clock.advance_ms(IDLE_NOTICE_WINDOW_MS);
        let notice = activity.record_action("sunny").expect("new period");
        assert_eq!(notice.body, "sunny is using this computer");
        assert_eq!(notifier.calls(), 2);
    }

    #[test]
    fn the_window_is_measured_from_the_last_action_not_the_last_notice() {
        let (clock, notifier, activity) = setup(0);
        assert!(activity.record_action("pip").is_some());
        clock.advance_ms(IDLE_NOTICE_WINDOW_MS - 1);
        assert!(activity.record_action("pip").is_none());
        clock.advance_ms(IDLE_NOTICE_WINDOW_MS);
        assert!(activity.record_action("pip").is_some());
        assert_eq!(notifier.calls(), 2);
    }

    #[test]
    fn concurrent_first_calls_from_two_bots_raise_one_notice() {
        let (clock, notifier, activity) = setup(1_000_000);
        let activity = Arc::new(activity);
        let barrier = Arc::new(std::sync::Barrier::new(2));
        let mut handles = Vec::new();
        for bot in ["pip", "sunny"] {
            let activity = Arc::clone(&activity);
            let barrier = Arc::clone(&barrier);
            handles.push(std::thread::spawn(move || {
                barrier.wait();
                activity.record_action(bot)
            }));
        }
        let raised: Vec<ActivityNotice> = handles
            .into_iter()
            .filter_map(|handle| handle.join().expect("thread"))
            .collect();
        assert_eq!(raised.len(), 1, "one notice per idle period");
        assert_eq!(notifier.calls(), 1);
        clock.advance_ms(1);
        assert!(activity.record_action("pip").is_none());
    }

    #[test]
    fn a_failing_notifier_never_escapes_or_retries_inside_the_window() {
        let clock = Arc::new(ManualClock::new(5_000));
        let activity = ActivityNotifier::new(
            Arc::clone(&clock) as Arc<dyn Clock>,
            Arc::new(PanickingNotifier),
        );
        let notice = activity.record_action("pip").expect("notice is due");
        assert_eq!(notice.body, "pip is using this computer");
        // The action was recorded before the failure, so the window is not reset.
        clock.advance_ms(1_000);
        assert!(activity.record_action("pip").is_none());
    }

    #[test]
    fn blank_bot_names_fall_back_to_a_plain_subject() {
        assert_eq!(
            ActivityNotice::for_bot("   ").body,
            "A bot is using this computer"
        );
    }
}

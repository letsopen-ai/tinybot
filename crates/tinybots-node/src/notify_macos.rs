//! System notifications on macOS through `UNUserNotificationCenter`.
//!
//! Design v7 §5.1 asks for one notification when a bot starts working on this
//! computer after a long quiet period. The notice is best effort: permission is
//! asked for once when tinybots runs paired (one system prompt, no settings row),
//! and a missing or denied permission simply drops the notice. Nothing here
//! blocks or delays a tool call.
//!
//! `UNUserNotificationCenter` requires a real application bundle; asking for its
//! center from a bare executable (a `cargo run` binary) raises an Objective-C
//! exception. The bundle check and the exception guard keep development runs
//! quiet instead of crashing.

use std::panic::AssertUnwindSafe;
use std::sync::Once;

use block2::RcBlock;
use objc2::rc::Retained;
use objc2::runtime::Bool;
use objc2_foundation::{NSError, NSString};
use objc2_user_notifications::{
    UNAuthorizationOptions, UNMutableNotificationContent, UNNotificationRequest,
    UNUserNotificationCenter,
};

use crate::notify::{ActivityNotice, Notifier};

static PERMISSION_REQUESTED: Once = Once::new();

/// True when this process runs from a `.app` bundle, which
/// `UNUserNotificationCenter` requires.
fn running_in_app_bundle() -> bool {
    let Ok(exe) = std::env::current_exe() else {
        return false;
    };
    let mut components = exe.components().rev();
    // .../tinybots.app/Contents/MacOS/tinybots
    components.next().is_some()
        && components
            .next()
            .is_some_and(|part| part.as_os_str() == "MacOS")
        && components
            .next()
            .is_some_and(|part| part.as_os_str() == "Contents")
}

fn notification_center() -> Option<Retained<UNUserNotificationCenter>> {
    if !running_in_app_bundle() {
        return None;
    }
    objc2::exception::catch(UNUserNotificationCenter::currentNotificationCenter).ok()
}

/// Asks for notification permission once. macOS shows its system prompt only
/// while the decision is still open, so later launches are silent.
pub fn request_permission_once() {
    PERMISSION_REQUESTED.call_once(|| {
        let Some(center) = notification_center() else {
            return;
        };
        let completion: RcBlock<dyn Fn(Bool, *mut NSError)> =
            RcBlock::new(|_granted: Bool, _error: *mut NSError| {});
        let _ = objc2::exception::catch(AssertUnwindSafe(|| {
            center.requestAuthorizationWithOptions_completionHandler(
                UNAuthorizationOptions::Alert | UNAuthorizationOptions::Sound,
                &completion,
            );
        }));
    });
}

/// Posts one notification. Clicking it activates tinybots, which the app already
/// handles by showing its window.
pub fn post_notice(notice: &ActivityNotice) {
    let Some(center) = notification_center() else {
        return;
    };
    let content = UNMutableNotificationContent::new();
    content.setTitle(&NSString::from_str(&notice.title));
    content.setBody(&NSString::from_str(&notice.body));
    let identifier = NSString::from_str(&format!(
        "ai.letsopen.tinybots.bot-activity.{}",
        std::process::id()
    ));
    let request =
        UNNotificationRequest::requestWithIdentifier_content_trigger(&identifier, &content, None);
    let _ = objc2::exception::catch(AssertUnwindSafe(|| {
        center.addNotificationRequest_withCompletionHandler(&request, None);
    }));
}

/// The macOS system notifier. It never waits for permission and never blocks:
/// the delivery call returns at once and the system drops the notice when
/// permission is missing or denied.
#[derive(Debug, Default, Clone, Copy)]
pub struct MacosNotifier;

impl Notifier for MacosNotifier {
    fn notify(&self, notice: &ActivityNotice) {
        post_notice(notice);
    }
}

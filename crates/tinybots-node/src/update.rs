//! In-app updates on the stable channel. The pure state transitions and user
//! facing wording live here; `tauri_app` wires the Tauri commands, tray item
//! and clean restart into the running app.

use std::sync::Mutex as StdMutex;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;

use serde::Serialize;
use tauri::AppHandle;
use tauri_plugin_updater::{Error as UpdaterError, Update, UpdaterExt};
use tinybots_protocol::UpdatePhase;

use crate::remote_update::{
    DOWNLOAD_IDLE_LIMIT, InstallFailure, LocalUpdate, STALLED_MESSAGE, UpdateBackend,
    unless_stalled,
};

pub type OnBeforeExit = std::sync::Arc<dyn Fn() + Send + Sync>;

const CHECK_TIMEOUT: Duration = Duration::from_secs(30);

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Phase {
    Idle,
    Checking,
    Available,
    Downloading,
    Waiting,
    Installing,
    Restarting,
    UpToDate,
    Error,
    Unsupported,
}

impl Phase {
    fn key(self) -> &'static str {
        match self {
            Self::Idle => "idle",
            Self::Checking => "checking",
            Self::Available => "available",
            Self::Downloading => "downloading",
            Self::Waiting => "waiting",
            Self::Installing => "installing",
            Self::Restarting => "restarting",
            Self::UpToDate => "up_to_date",
            Self::Error => "error",
            Self::Unsupported => "unsupported",
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
struct UpdateState {
    phase: Phase,
    available_version: Option<String>,
    notes: Option<String>,
    message: Option<String>,
    error: Option<String>,
    progress: Option<u8>,
    manual: bool,
    /// This update was started from the web app, not at this computer.
    from_web: bool,
}

impl UpdateState {
    fn idle(manual: bool) -> Self {
        Self {
            phase: Phase::Idle,
            available_version: None,
            notes: None,
            message: None,
            error: None,
            progress: None,
            manual,
            from_web: false,
        }
    }

    /// A newer release was found. `from_web` must survive into the download
    /// so the window keeps saying where the update was started.
    fn available(version: String, notes: Option<String>, manual: bool, from_web: bool) -> Self {
        Self {
            phase: Phase::Available,
            available_version: Some(version),
            notes,
            from_web,
            ..Self::idle(manual)
        }
    }

    fn unsupported() -> Self {
        Self {
            phase: Phase::Unsupported,
            available_version: None,
            notes: None,
            message: Some(UNSUPPORTED_MESSAGE.to_string()),
            error: None,
            progress: None,
            manual: false,
            from_web: false,
        }
    }
}

pub const UNSUPPORTED_MESSAGE: &str = "In-app updates are available for the Linux AppImage only. Update a .deb install with your package manager or install the latest release from GitHub.";

/// What the caller of [`UpdateController::install`] must do next.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum AfterInstall {
    /// This call installed nothing.
    Stay,
    Restart,
    /// The install failed after the node was shut down.
    Relaunch(InstallFailure),
}

#[derive(Debug)]
pub struct InstallOutcome {
    pub view: UpdateView,
    pub next: AfterInstall,
}

/// What the window renders. `status` is a stable snake_case phase name.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct UpdateView {
    pub status: String,
    pub current_version: String,
    pub available_version: Option<String>,
    pub notes: Option<String>,
    pub message: Option<String>,
    pub error: Option<String>,
    pub progress: Option<u8>,
    pub supported: bool,
    pub manual: bool,
    pub from_web: bool,
}

/// Whether this install supports installing an update in place. macOS arm64,
/// Windows NSIS and the Linux AppImage do; a Linux .deb does not, so it must
/// never be offered an in-app install.
pub fn in_app_updates_supported_from(os: &str, appimage: Option<&str>) -> bool {
    match os {
        "macos" | "windows" => true,
        "linux" => appimage.is_some_and(|value| !value.trim().is_empty()),
        _ => false,
    }
}

pub fn in_app_updates_supported() -> bool {
    #[cfg(target_os = "macos")]
    {
        in_app_updates_supported_from("macos", None)
    }
    #[cfg(target_os = "windows")]
    {
        in_app_updates_supported_from("windows", None)
    }
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    {
        let appimage = std::env::var("APPIMAGE").ok();
        in_app_updates_supported_from("linux", appimage.as_deref())
    }
}

fn verification_wording() -> &'static str {
    "The update could not be verified. Nothing was changed."
}

pub fn friendly_check_error(err: &UpdaterError) -> String {
    match err {
        UpdaterError::Reqwest(error) if error.is_timeout() => {
            "The update check timed out. Check your internet connection and try again.".to_string()
        }
        UpdaterError::Reqwest(_) => {
            "Could not reach the update server. Check your internet connection and try again."
                .to_string()
        }
        UpdaterError::TargetNotFound(_) | UpdaterError::TargetsNotFound(_) => {
            "This release does not include an update for this computer.".to_string()
        }
        UpdaterError::ReleaseNotFound => {
            "The update server did not return a release. Try again later.".to_string()
        }
        UpdaterError::Minisign(_)
        | UpdaterError::Base64(_)
        | UpdaterError::SignatureUtf8(_)
        | UpdaterError::MissingSignedVersion => verification_wording().to_string(),
        UpdaterError::SignedVersionMismatch { .. } => verification_wording().to_string(),
        UpdaterError::InsecureTransportProtocol => {
            "The update server address is not secure. tinybots did not check for updates."
                .to_string()
        }
        _ => "Could not check for updates. Try again later.".to_string(),
    }
}

pub fn friendly_install_error(err: &UpdaterError) -> String {
    match err {
        UpdaterError::Reqwest(error) if error.is_timeout() => {
            "The update download timed out. Check your internet connection and try again."
                .to_string()
        }
        UpdaterError::Reqwest(_) => {
            "The update download failed. Check your internet connection and try again."
                .to_string()
        }
        UpdaterError::Network(_) => {
            "The update download failed. Check your internet connection and try again."
                .to_string()
        }
        UpdaterError::Minisign(_)
        | UpdaterError::Base64(_)
        | UpdaterError::SignatureUtf8(_)
        | UpdaterError::MissingSignedVersion
        | UpdaterError::SignedVersionMismatch { .. } => verification_wording().to_string(),
        UpdaterError::PreviousAppNotRestored(path) => format!(
            "The update could not be installed. The previous app was kept at {}. Quit tinybots and install the latest release from GitHub.",
            path.display()
        ),
        UpdaterError::InvalidUpdaterFormat | UpdaterError::BinaryNotFoundInArchive => {
            "The downloaded file is not a valid update for this computer. Nothing was changed."
                .to_string()
        }
        UpdaterError::AuthenticationFailed => {
            "Installing the update needs administrator approval, and it was cancelled."
                .to_string()
        }
        UpdaterError::DebInstallFailed | UpdaterError::PackageInstallFailed => {
            "The update package could not be installed. Nothing was changed.".to_string()
        }
        _ => {
            "The update could not be installed. Quit tinybots and try again, or install the latest release from GitHub."
                .to_string()
        }
    }
}

pub struct UpdateController {
    current_version: String,
    supported: bool,
    state: StdMutex<UpdateState>,
    pending: StdMutex<Option<Update>>,
    downloaded: StdMutex<Option<(Update, Vec<u8>)>>,
    deferred_version: StdMutex<Option<String>>,
    installing: AtomicBool,
    /// The updater ran the before-exit hook, so the node is gone.
    torn_down: std::sync::Arc<AtomicBool>,
    check_lock: tokio::sync::Mutex<()>,
}

impl UpdateController {
    pub fn new(current_version: impl Into<String>, supported: bool) -> Self {
        let state = if supported {
            UpdateState::idle(false)
        } else {
            UpdateState::unsupported()
        };
        Self {
            current_version: current_version.into(),
            supported,
            state: StdMutex::new(state),
            pending: StdMutex::new(None),
            downloaded: StdMutex::new(None),
            deferred_version: StdMutex::new(None),
            installing: AtomicBool::new(false),
            torn_down: Default::default(),
            check_lock: tokio::sync::Mutex::new(()),
        }
    }

    pub fn system(current_version: impl Into<String>) -> Self {
        Self::new(current_version, in_app_updates_supported())
    }

    fn lock_state(&self) -> std::sync::MutexGuard<'_, UpdateState> {
        self.state
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    fn lock_pending(&self) -> std::sync::MutexGuard<'_, Option<Update>> {
        self.pending
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    fn lock_deferred(&self) -> std::sync::MutexGuard<'_, Option<String>> {
        self.deferred_version
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    pub fn view(&self) -> UpdateView {
        let state = self.lock_state();
        UpdateView {
            status: state.phase.key().to_string(),
            current_version: self.current_version.clone(),
            available_version: state.available_version.clone(),
            notes: state.notes.clone(),
            message: state.message.clone(),
            error: state.error.clone(),
            progress: state.progress,
            supported: self.supported,
            manual: state.manual,
            from_web: state.from_web,
        }
    }

    pub fn status(&self) -> String {
        self.lock_state().phase.key().to_string()
    }

    pub fn should_run_background_check(&self) -> bool {
        if !self.supported || self.installing.load(Ordering::SeqCst) {
            return false;
        }
        matches!(self.lock_state().phase, Phase::Idle | Phase::UpToDate)
    }

    fn set_state(&self, next: UpdateState) {
        *self.lock_state() = next;
    }

    /// Check the stable endpoint. A background check is silent on failure and
    /// keeps a deferred version prompt closed; a manual check reports errors,
    /// up-to-date and unsupported states clearly.
    pub async fn check(
        &self,
        app: &AppHandle,
        manual: bool,
        on_before_exit: Option<OnBeforeExit>,
    ) -> UpdateView {
        if !self.supported {
            if manual {
                let mut state = self.lock_state();
                state.phase = Phase::Unsupported;
                state.message = Some(UNSUPPORTED_MESSAGE.to_string());
                state.error = None;
                state.available_version = None;
                state.progress = None;
                state.manual = true;
            }
            return self.view();
        }

        let _guard = self.check_lock.lock().await;
        if self.installing.load(Ordering::SeqCst) {
            return self.view();
        }
        self.check_feed(app, manual, false, on_before_exit).await
    }

    /// Ask the built-in feed. The caller holds `check_lock`.
    async fn check_feed(
        &self,
        app: &AppHandle,
        manual: bool,
        from_web: bool,
        on_before_exit: Option<OnBeforeExit>,
    ) -> UpdateView {
        if !manual {
            let phase = self.lock_state().phase;
            if !matches!(phase, Phase::Idle | Phase::UpToDate) {
                return self.view();
            }
        }

        if manual {
            if let Some(version) = self.lock_deferred().take() {
                drop(version);
            }
            self.lock_pending().take();
        }

        {
            let mut state = self.lock_state();
            state.phase = Phase::Checking;
            state.available_version = None;
            state.notes = None;
            state.message = None;
            state.error = None;
            state.progress = None;
            state.manual = manual;
            state.from_web = from_web;
        }

        let mut builder = app.updater_builder().timeout(CHECK_TIMEOUT);
        if let Some(hook) = on_before_exit {
            let torn_down = std::sync::Arc::clone(&self.torn_down);
            builder = builder.on_before_exit(move || {
                torn_down.store(true, Ordering::SeqCst);
                hook();
            });
        }
        let result = match builder.build() {
            Ok(updater) => updater.check().await,
            Err(err) => Err(err),
        };

        match result {
            Ok(Some(update)) => {
                let version = update.version.clone();
                let notes = update.body.clone();
                let deferred = self.lock_deferred().as_deref() == Some(version.as_str());
                if !manual && deferred {
                    self.lock_pending().take();
                    self.set_state(UpdateState::idle(false));
                } else {
                    *self.lock_pending() = Some(update);
                    self.set_state(UpdateState::available(version, notes, manual, from_web));
                }
            }
            Ok(None) => {
                self.lock_pending().take();
                if manual {
                    let mut state = UpdateState::idle(true);
                    state.phase = Phase::UpToDate;
                    state.message =
                        Some(format!("tinybots {} is up to date.", self.current_version));
                    self.set_state(state);
                } else {
                    self.set_state(UpdateState::idle(false));
                }
            }
            Err(err) => {
                self.lock_pending().take();
                if manual {
                    let mut state = UpdateState::idle(true);
                    state.phase = Phase::Error;
                    state.error = Some(friendly_check_error(&err));
                    self.set_state(state);
                } else {
                    eprintln!("tinybots update check failed: {err}");
                    self.set_state(UpdateState::idle(false));
                }
            }
        }
        self.view()
    }

    /// Download and install the pending update. Signature verification happens
    /// in the updater plugin before any files are replaced.
    pub async fn install(&self) -> Result<InstallOutcome, String> {
        if !self.supported {
            return Err(UNSUPPORTED_MESSAGE.to_string());
        }
        if self.installing.swap(true, Ordering::SeqCst) {
            // Join the update already running (the web app may have started
            // it); whoever holds the slot decides about restarting.
            return Ok(InstallOutcome {
                view: self.view(),
                next: AfterInstall::Stay,
            });
        }
        let activity = tokio::sync::Notify::new();
        let tick = |_| activity.notify_one();
        let download = self.download(&tick);
        let result = match unless_stalled(DOWNLOAD_IDLE_LIMIT, &activity, download).await {
            Some(Ok(())) => self.apply(),
            Some(Err(err)) => Err(err),
            None => {
                let version = self.lock_state().available_version.clone();
                self.set_install_error(version.unwrap_or_default(), STALLED_MESSAGE.to_string());
                Err(STALLED_MESSAGE.to_string())
            }
        };
        self.finish_install(result)
    }

    fn finish_install(&self, result: Result<(), String>) -> Result<InstallOutcome, String> {
        let next = match result {
            Ok(()) => AfterInstall::Restart,
            Err(error) if self.torn_down.load(Ordering::SeqCst) => {
                AfterInstall::Relaunch(InstallFailure {
                    id: None,
                    version: self.lock_state().available_version.clone(),
                    error,
                })
            }
            Err(err) => {
                self.installing.store(false, Ordering::SeqCst);
                return Err(err);
            }
        };
        Ok(InstallOutcome {
            view: self.view(),
            next,
        })
    }

    /// Show a failure recorded before the app relaunched.
    pub fn restore_failure(&self, failure: &InstallFailure) {
        self.set_install_error(
            failure.version.clone().unwrap_or_default(),
            failure.error.clone(),
        );
    }

    fn lock_downloaded(&self) -> std::sync::MutexGuard<'_, Option<(Update, Vec<u8>)>> {
        self.downloaded
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    /// Download and verify the pending update. The caller holds `installing`.
    async fn download(&self, report: &(dyn Fn(u8) + Send + Sync)) -> Result<(), String> {
        let Some(update) = self.lock_pending().take() else {
            return Err("No update is ready to install. Check for updates again.".to_string());
        };
        let version = update.version.clone();
        {
            let mut state = self.lock_state();
            state.phase = Phase::Downloading;
            state.available_version = Some(version.clone());
            state.error = None;
            state.message = None;
            state.progress = Some(0);
            state.manual = true;
        }

        let mut downloaded: u64 = 0;
        let download_result = update
            .download(
                |chunk, total| {
                    downloaded = downloaded.saturating_add(chunk as u64);
                    let progress = total
                        .filter(|total| *total > 0)
                        .map(|total| ((downloaded.min(total) * 100) / total).min(100) as u8);
                    {
                        let mut state = self.lock_state();
                        if state.phase == Phase::Downloading {
                            state.progress = Some(progress.unwrap_or(0));
                        }
                    }
                    report(progress.unwrap_or(0));
                },
                || {},
            )
            .await;

        match download_result {
            Ok(bytes) => {
                *self.lock_downloaded() = Some((update, bytes));
                Ok(())
            }
            Err(err) => {
                let message = friendly_install_error(&err);
                self.set_install_error(version, message.clone());
                Err(message)
            }
        }
    }

    /// Replace the app with the downloaded update.
    fn apply(&self) -> Result<(), String> {
        let Some((update, bytes)) = self.lock_downloaded().take() else {
            return Err("No update is ready to install. Check for updates again.".to_string());
        };
        let version = update.version.clone();
        {
            let mut state = self.lock_state();
            state.phase = Phase::Installing;
            state.progress = Some(100);
        }
        if let Err(err) = update.install(&bytes) {
            let message = friendly_install_error(&err);
            self.set_install_error(version, message.clone());
            return Err(message);
        }

        {
            let mut state = self.lock_state();
            state.phase = Phase::Restarting;
            state.available_version = Some(version);
            state.progress = None;
            state.error = None;
            state.message = Some("The update is installed. Restarting tinybots…".to_string());
            state.manual = true;
        }
        Ok(())
    }

    fn set_install_error(&self, version: String, message: String) {
        let mut state = self.lock_state();
        state.phase = Phase::Error;
        state.available_version = Some(version);
        state.progress = None;
        state.error = Some(message);
        state.message = None;
        state.progress = None;
        state.manual = true;
    }

    pub fn dismiss(&self) -> UpdateView {
        // A stale "Later" button must not drop the release another update is
        // about to download.
        if self.installing.load(Ordering::SeqCst) {
            return self.view();
        }
        if !self.supported {
            let mut state = self.lock_state();
            state.phase = Phase::Unsupported;
            state.message = Some(UNSUPPORTED_MESSAGE.to_string());
            state.error = None;
            state.manual = false;
            return self.view();
        }
        {
            let mut state = self.lock_state();
            match state.phase {
                Phase::Available => {
                    *self.lock_deferred() = state.available_version.clone();
                    self.lock_pending().take();
                    *state = UpdateState::idle(false);
                }
                Phase::Error => {
                    *state = UpdateState::idle(false);
                }
                Phase::UpToDate => {
                    state.manual = false;
                }
                _ => {}
            }
        }
        self.view()
    }
}

/// The controller as the web-started update sees it.
pub struct RemoteBackend {
    pub controller: std::sync::Arc<UpdateController>,
    pub app: AppHandle,
    pub on_before_exit: OnBeforeExit,
}

impl UpdateBackend for RemoteBackend {
    fn claim(&self) -> bool {
        self.controller.claim_for_web()
    }

    fn local_update(&self) -> LocalUpdate {
        self.controller.local_update()
    }

    async fn check(&self) -> Result<Option<String>, String> {
        let controller = &self.controller;
        let _guard = controller.check_lock.lock().await;
        let view = controller
            .check_feed(&self.app, true, true, Some(self.on_before_exit.clone()))
            .await;
        match view.status.as_str() {
            "available" => Ok(view.available_version),
            "up_to_date" => Ok(None),
            _ => Err(view
                .error
                .unwrap_or_else(|| "Could not check for updates. Try again later.".to_string())),
        }
    }

    async fn download(&self, progress: &(dyn Fn(u8) + Send + Sync)) -> Result<(), String> {
        self.controller.download(progress).await
    }

    fn waiting(&self) {
        self.controller.set_waiting();
    }

    async fn install(&self) -> Result<(), String> {
        self.controller.apply()
    }

    fn torn_down(&self) -> bool {
        self.controller.torn_down.load(Ordering::SeqCst)
    }

    fn give_up(&self, error: Option<String>) {
        self.controller.give_up(error);
    }
}

impl UpdateController {
    /// Take the single install slot for a web-started update.
    fn claim_for_web(&self) -> bool {
        self.supported && !self.installing.swap(true, Ordering::SeqCst)
    }

    fn local_update(&self) -> LocalUpdate {
        let state = self.lock_state();
        match state.phase {
            Phase::Downloading => LocalUpdate::Running(UpdatePhase::Downloading, state.progress),
            Phase::Waiting => LocalUpdate::Running(UpdatePhase::Waiting, None),
            Phase::Installing => LocalUpdate::Running(UpdatePhase::Installing, None),
            Phase::Restarting => LocalUpdate::Running(UpdatePhase::Restarting, None),
            Phase::Error => LocalUpdate::Failed(
                state
                    .error
                    .clone()
                    .unwrap_or_else(|| "The update failed.".to_string()),
            ),
            _ => LocalUpdate::Stopped,
        }
    }

    fn set_waiting(&self) {
        let mut state = self.lock_state();
        state.phase = Phase::Waiting;
        state.progress = None;
    }

    /// End a web-started update without restarting, keeping the reason visible.
    fn give_up(&self, error: Option<String>) {
        self.lock_downloaded().take();
        self.lock_pending().take();
        {
            let mut state = self.lock_state();
            match error {
                Some(error) => {
                    state.phase = Phase::Error;
                    state.error = Some(error);
                    state.message = None;
                    state.progress = None;
                    state.manual = true;
                }
                None => {
                    state.manual = false;
                }
            }
        }
        self.installing.store(false, Ordering::SeqCst);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn in_app_updates_support_matches_the_shipping_platforms() {
        assert!(in_app_updates_supported_from("macos", None));
        assert!(in_app_updates_supported_from("windows", None));
        assert!(in_app_updates_supported_from(
            "linux",
            Some("/home/me/tinybots.AppImage")
        ));
        assert!(!in_app_updates_supported_from("linux", None));
        assert!(!in_app_updates_supported_from("linux", Some("  ")));
        assert!(!in_app_updates_supported_from("freebsd", None));
    }

    #[test]
    fn a_deb_install_is_unsupported_and_never_offers_install() {
        let controller = UpdateController::new("0.2.0", false);
        let view = controller.view();
        assert_eq!(view.status, "unsupported");
        assert!(!view.supported);
        assert!(!view.manual);
        assert!(
            view.message
                .as_deref()
                .unwrap_or("")
                .contains("package manager")
        );
        assert!(view.available_version.is_none());
        assert!(!controller.should_run_background_check());
    }

    #[test]
    fn fresh_controller_is_idle_and_current_version_is_reported() {
        let controller = UpdateController::new("0.2.0", true);
        let view = controller.view();
        assert_eq!(view.status, "idle");
        assert_eq!(view.current_version, "0.2.0");
        assert!(view.supported);
        assert!(controller.should_run_background_check());
    }

    #[test]
    fn dismissing_an_available_update_defers_only_that_version() {
        let controller = UpdateController::new("0.2.0", true);
        {
            let mut state = controller.lock_state();
            state.phase = Phase::Available;
            state.available_version = Some("0.3.0".to_string());
            state.manual = true;
        }
        let dismissed = controller.dismiss();
        assert_eq!(dismissed.status, "idle");
        assert_eq!(controller.lock_deferred().as_deref(), Some("0.3.0"));
        assert!(controller.should_run_background_check());
    }

    #[test]
    fn a_web_update_holds_the_single_slot_and_a_failure_frees_it() {
        let controller = UpdateController::new("0.2.0", true);
        assert!(controller.claim_for_web());
        assert!(!controller.claim_for_web(), "one install at a time");
        assert!(!controller.should_run_background_check());
        controller.set_waiting();
        assert_eq!(controller.view().status, "waiting");
        assert_eq!(
            controller.local_update(),
            LocalUpdate::Running(UpdatePhase::Waiting, None)
        );
        controller.give_up(Some("Busy.".to_string()));
        let view = controller.view();
        assert_eq!(view.status, "error");
        assert_eq!(view.error.as_deref(), Some("Busy."));
        assert!(controller.claim_for_web());

        assert!(!UpdateController::new("0.2.0", false).claim_for_web());
    }

    #[tokio::test]
    async fn a_local_install_during_a_web_update_joins_it_without_restarting() {
        let controller = UpdateController::new("0.2.0", true);
        assert!(controller.claim_for_web());
        controller.set_waiting();
        let outcome = controller.install().await.expect("joins");
        assert_eq!(outcome.next, AfterInstall::Stay);
        assert_eq!(outcome.view.status, "waiting");
        assert!(!controller.claim_for_web(), "the web update keeps the slot");
    }

    #[test]
    fn a_stale_later_button_cannot_drop_a_running_update() {
        let controller = UpdateController::new("0.2.0", true);
        controller.set_state(UpdateState::available(
            "0.2.1".to_string(),
            None,
            true,
            true,
        ));
        assert!(controller.claim_for_web());
        assert_eq!(controller.dismiss().status, "available");
    }

    #[test]
    fn a_failure_after_shutting_down_asks_for_a_relaunch() {
        let controller = UpdateController::new("0.2.0", true);
        assert!(controller.claim_for_web());
        controller.torn_down.store(true, Ordering::SeqCst);
        let outcome = controller
            .finish_install(Err("The installer was blocked.".to_string()))
            .expect("relaunch");
        let AfterInstall::Relaunch(failure) = outcome.next else {
            panic!("expected a relaunch");
        };

        let relaunched = UpdateController::new("0.2.0", true);
        relaunched.restore_failure(&failure);
        assert_eq!(relaunched.view().status, "error");
        assert_eq!(
            relaunched.view().error.as_deref(),
            Some("The installer was blocked.")
        );
    }

    #[test]
    fn a_found_release_remembers_that_the_web_app_asked() {
        let controller = UpdateController::new("0.2.0", true);
        controller.set_state(UpdateState::available(
            "0.2.1".to_string(),
            None,
            true,
            true,
        ));
        controller.set_waiting();
        assert!(controller.view().from_web);
    }

    #[test]
    fn friendly_errors_are_clear_and_never_expose_raw_urls() {
        let missing = UpdaterError::TargetsNotFound(vec!["darwin-aarch64".to_string()]);
        assert_eq!(
            friendly_check_error(&missing),
            "This release does not include an update for this computer."
        );
        assert_eq!(
            friendly_check_error(&UpdaterError::ReleaseNotFound),
            "The update server did not return a release. Try again later."
        );
        assert_eq!(
            friendly_check_error(&UpdaterError::MissingSignedVersion),
            "The update could not be verified. Nothing was changed."
        );
        assert_eq!(
            friendly_install_error(&UpdaterError::SignedVersionMismatch {
                signed: "0.1.0".to_string(),
                announced: "0.2.0".to_string(),
            }),
            "The update could not be verified. Nothing was changed."
        );
        assert!(
            friendly_install_error(&UpdaterError::InvalidUpdaterFormat)
                .contains("not a valid update")
        );
    }
}

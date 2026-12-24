//! Updates started by the owner in the web app.
//!
//! The Hub only says "update now". This module decides what that means on this
//! computer: check the built-in signed feed, download, wait for bot work to
//! finish, refuse new work, install and restart. It holds no address or key, so
//! nothing the Hub sends can change where an update comes from.
//!
//! [`UpdateLink`] joins the node connection (which receives requests and reports
//! progress) to the updater (which the desktop app supplies). The link lives as
//! long as the app, across node reconnects and restarts.

use std::future::Future;
use std::path::Path;
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use tinybots_protocol::{UpdateJob, UpdatePhase, UpdateUnsupportedReason};
use tokio::sync::{Notify, mpsc, watch};

pub const BUSY_MESSAGE: &str =
    "This computer stayed busy with bot work. Try again when the work is done.";
pub const STALLED_MESSAGE: &str =
    "The update download stopped making progress. Check the internet connection and try again.";
/// Longest a download may go without receiving anything. The updater sets no
/// limit of its own, so a connection that stays open but silent would hang.
pub const DOWNLOAD_IDLE_LIMIT: Duration = Duration::from_secs(2 * 60);
pub const INSTALLING_REFUSAL: &str = "tinybots is installing an update on this computer; the call was not run. Try again in a few minutes.";

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

#[derive(Debug, Default)]
struct Work {
    active: usize,
    closed: bool,
    last_finished: Option<Instant>,
}

/// Counts bot calls in flight and lets an install shut the door on new ones.
/// Both sides use one lock, so a call can never start during an install.
#[derive(Debug, Default)]
pub struct WorkGate(Mutex<Work>);

impl WorkGate {
    /// Start one bot call. `None` while an update is installing.
    pub fn enter(self: &Arc<Self>) -> Option<WorkGuard> {
        let mut work = lock(&self.0);
        if work.closed {
            return None;
        }
        work.active += 1;
        Some(WorkGuard(Arc::clone(self)))
    }

    /// Refuse new calls, but only if nothing is running and the last call ended
    /// at least `quiet` ago (a bot thinks between two calls of one task).
    pub fn close_if_idle(self: &Arc<Self>, quiet: Duration) -> Option<ClosedGate> {
        let mut work = lock(&self.0);
        let settled = work.last_finished.is_none_or(|at| at.elapsed() >= quiet);
        if work.closed || work.active > 0 || !settled {
            return None;
        }
        work.closed = true;
        Some(ClosedGate {
            gate: Arc::clone(self),
            keep: false,
        })
    }

    pub fn is_closed(&self) -> bool {
        lock(&self.0).closed
    }
}

#[derive(Debug)]
pub struct WorkGuard(Arc<WorkGate>);

impl Drop for WorkGuard {
    fn drop(&mut self) {
        let mut work = lock(&self.0.0);
        work.active = work.active.saturating_sub(1);
        work.last_finished = Some(Instant::now());
    }
}

/// Reopens the gate when dropped, unless the app is about to restart.
#[derive(Debug)]
pub struct ClosedGate {
    gate: Arc<WorkGate>,
    keep: bool,
}

impl ClosedGate {
    pub fn keep_closed(mut self) {
        self.keep = true;
    }
}

impl Drop for ClosedGate {
    fn drop(&mut self) {
        if !self.keep {
            lock(&self.gate.0).closed = false;
        }
    }
}

/// What this install tells the Hub it can do.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Capability {
    pub remote: bool,
    pub reason: Option<UpdateUnsupportedReason>,
    /// Update feed platform key, for example `darwin-aarch64`.
    pub target: Option<String>,
}

impl Capability {
    pub fn for_platform(os: &str, arch: &str, in_app_supported: bool) -> Self {
        let os_key = match os {
            "macos" => Some("darwin"),
            "windows" => Some("windows"),
            "linux" => Some("linux"),
            _ => None,
        };
        let reason = match (os_key, in_app_supported) {
            (None, _) => Some(UpdateUnsupportedReason::UnsupportedPlatform),
            (Some("linux"), false) => Some(UpdateUnsupportedReason::Deb),
            (Some(_), false) => Some(UpdateUnsupportedReason::UnsupportedPlatform),
            (Some(_), true) => None,
        };
        Self {
            remote: reason.is_none(),
            reason,
            target: os_key.map(|os| format!("{os}-{arch}")),
        }
    }

    pub fn system(in_app_supported: bool) -> Self {
        Self::for_platform(
            std::env::consts::OS,
            std::env::consts::ARCH,
            in_app_supported,
        )
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct UpdateRequest {
    pub version: Option<String>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Report {
    /// `None` until the app has an updater; the node then says nothing.
    pub capability: Option<Capability>,
    pub job: Option<UpdateJob>,
}

#[derive(Debug)]
pub struct UpdateLink {
    report: watch::Sender<Report>,
    requests: mpsc::UnboundedSender<UpdateRequest>,
    receiver: Mutex<Option<mpsc::UnboundedReceiver<UpdateRequest>>>,
    pub gate: Arc<WorkGate>,
}

impl Default for UpdateLink {
    fn default() -> Self {
        let (requests, receiver) = mpsc::unbounded_channel();
        Self {
            report: watch::channel(Report::default()).0,
            requests,
            receiver: Mutex::new(Some(receiver)),
            gate: Arc::new(WorkGate::default()),
        }
    }
}

impl UpdateLink {
    pub fn subscribe(&self) -> watch::Receiver<Report> {
        self.report.subscribe()
    }

    pub fn report(&self) -> Report {
        self.report.borrow().clone()
    }

    pub fn set_capability(&self, capability: Capability) {
        self.report
            .send_modify(|report| report.capability = Some(capability));
    }

    /// The updater side takes the requests once.
    pub fn take_requests(&self) -> Option<mpsc::UnboundedReceiver<UpdateRequest>> {
        lock(&self.receiver).take()
    }

    /// The Hub asked for an update. While one is running, the new request joins
    /// it (two browsers, or a retry after the Hub gave up waiting).
    pub fn request(&self, id: String, version: Option<String>) {
        let mut start = false;
        self.report.send_modify(|report| {
            if !report
                .capability
                .as_ref()
                .is_some_and(|capability| capability.remote)
            {
                return;
            }
            match &mut report.job {
                Some(job) if job.phase.is_active() => job.id = id,
                _ => {
                    start = true;
                    report.job = Some(UpdateJob {
                        id,
                        phase: UpdatePhase::Downloading,
                        version: version.clone(),
                        progress: Some(0),
                        error: None,
                    });
                }
            }
        });
        if start {
            let _ = self.requests.send(UpdateRequest { version });
        }
    }

    /// The failure of a web-started install, as the Hub should hear it.
    pub fn failure(&self) -> Option<InstallFailure> {
        let job = self.report().job?;
        Some(InstallFailure {
            id: Some(job.id),
            version: job.version,
            error: job.error?,
        })
    }

    /// Report a failure recorded before the app relaunched.
    pub fn restore(&self, failure: &InstallFailure) {
        let Some(id) = failure.id.clone() else {
            return;
        };
        self.report.send_modify(|report| {
            report.job = Some(UpdateJob {
                id,
                phase: UpdatePhase::Failed,
                version: failure.version.clone(),
                progress: None,
                error: Some(failure.error.clone()),
            });
        });
    }

    fn update_job(&self, change: impl FnOnce(&mut UpdateJob)) {
        self.report.send_if_modified(|report| {
            let Some(job) = &mut report.job else {
                return false;
            };
            let before = job.clone();
            change(job);
            *job != before
        });
    }

    pub fn set_phase(&self, phase: UpdatePhase, progress: Option<u8>) {
        self.update_job(|job| {
            job.phase = phase;
            job.progress = progress;
            job.error = None;
        });
    }

    /// Report download progress in steps of five percent.
    pub fn set_progress(&self, percent: u8) {
        self.update_job(|job| {
            let step = percent.min(100) / 5 * 5;
            if job.phase == UpdatePhase::Downloading && job.progress != Some(step) {
                job.progress = Some(step);
            }
        });
    }

    pub fn fail(&self, error: &str) {
        self.update_job(|job| {
            job.phase = UpdatePhase::Failed;
            job.progress = None;
            job.error = Some(error.chars().take(400).collect());
        });
    }

    fn set_version(&self, version: &str) {
        self.update_job(|job| job.version = Some(version.to_string()));
    }
}

/// Run `work`, dropping it (which cancels its request) once `activity` has
/// been quiet for `idle`. `None` means it stalled.
pub async fn unless_stalled<T>(
    idle: Duration,
    activity: &Notify,
    work: impl Future<Output = T>,
) -> Option<T> {
    tokio::pin!(work);
    loop {
        tokio::select! {
            done = &mut work => return Some(done),
            () = activity.notified() => {}
            () = tokio::time::sleep(idle) => return None,
        }
    }
}

/// An install that failed after the app had already shut its node down. It is
/// written to disk so the relaunched app can say what happened.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct InstallFailure {
    /// The web request, when the web app started this update.
    pub id: Option<String>,
    pub version: Option<String>,
    pub error: String,
}

impl InstallFailure {
    pub fn save(&self, path: &Path) {
        let written = serde_json::to_vec(self)
            .map_err(std::io::Error::other)
            .and_then(|bytes| std::fs::write(path, bytes));
        if let Err(err) = written {
            eprintln!("tinybots could not record the failed update: {err}");
        }
    }

    /// Read and remove the record, so it is reported once.
    pub fn take(path: &Path) -> Option<Self> {
        let bytes = std::fs::read(path).ok()?;
        let _ = std::fs::remove_file(path);
        serde_json::from_slice(&bytes).ok()
    }
}

/// An update the person at the computer started, seen while a web request waits.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum LocalUpdate {
    Running(UpdatePhase, Option<u8>),
    Failed(String),
    Stopped,
}

/// The app's updater. Errors are plain sentences for the owner.
pub trait UpdateBackend: Send + Sync {
    /// Take the one-install-at-a-time slot; false when a local update has it.
    fn claim(&self) -> bool;
    fn local_update(&self) -> LocalUpdate;
    /// The newer version the built-in feed offers, if any.
    fn check(&self) -> impl Future<Output = Result<Option<String>, String>> + Send;
    /// Download and verify the version `check` found.
    fn download(
        &self,
        progress: &(dyn Fn(u8) + Send + Sync),
    ) -> impl Future<Output = Result<(), String>> + Send;
    fn waiting(&self);
    fn install(&self) -> impl Future<Output = Result<(), String>> + Send;
    /// A failed install had already shut the node down, so only a relaunch
    /// brings this computer back (the Windows installer launch).
    fn torn_down(&self) -> bool;
    /// Release the slot without restarting. `error` is shown on this computer.
    fn give_up(&self, error: Option<String>);
}

#[derive(Debug, Clone, Copy)]
pub struct Timing {
    /// Longest wait for bot work to finish.
    pub max_wait: Duration,
    /// Quiet time after the last call before the computer counts as idle.
    pub quiet: Duration,
    pub poll: Duration,
    /// Time for a status frame to leave before the app may exit.
    pub flush: Duration,
    /// Longest a download may receive nothing.
    pub download_idle: Duration,
}

impl Default for Timing {
    fn default() -> Self {
        Self {
            max_wait: Duration::from_secs(10 * 60),
            quiet: Duration::from_secs(20),
            poll: Duration::from_millis(500),
            flush: Duration::from_millis(1000),
            download_idle: DOWNLOAD_IDLE_LIMIT,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Outcome {
    /// The new version is installed; the caller restarts the app.
    Restart,
    /// The install failed and took the node down; the caller records the
    /// failure and relaunches the running version.
    Relaunch,
    /// Nothing changed; the running version stays.
    Stayed,
}

fn older_than_expected(found: &str, expected: &str) -> bool {
    match (
        semver::Version::parse(found),
        semver::Version::parse(expected),
    ) {
        (Ok(found), Ok(expected)) => found < expected,
        _ => found != expected,
    }
}

async fn follow_local(link: &UpdateLink, backend: &impl UpdateBackend, timing: Timing) -> Outcome {
    loop {
        match backend.local_update() {
            LocalUpdate::Running(phase, progress) => link.set_phase(phase, progress),
            LocalUpdate::Failed(error) => {
                link.fail(&error);
                return Outcome::Stayed;
            }
            LocalUpdate::Stopped => {
                link.fail("The update on this computer stopped. Try again.");
                return Outcome::Stayed;
            }
        }
        tokio::time::sleep(timing.poll).await;
    }
}

/// Run one web-started update to the point of restarting.
pub async fn run_update(
    link: &UpdateLink,
    backend: &impl UpdateBackend,
    request: UpdateRequest,
    timing: Timing,
) -> Outcome {
    if !backend.claim() {
        return follow_local(link, backend, timing).await;
    }
    let fail = |error: String| {
        link.fail(&error);
        backend.give_up(Some(error));
        Outcome::Stayed
    };

    let version = match backend.check().await {
        Ok(Some(version)) => version,
        Ok(None) => {
            link.set_phase(UpdatePhase::UpToDate, None);
            backend.give_up(None);
            return Outcome::Stayed;
        }
        Err(error) => return fail(error),
    };
    if let Some(expected) = &request.version
        && older_than_expected(&version, expected)
    {
        return fail(format!(
            "The update server does not offer version {expected} yet. Try again later."
        ));
    }
    link.set_version(&version);

    link.set_phase(UpdatePhase::Downloading, Some(0));
    let activity = Notify::new();
    let progress = |percent| {
        activity.notify_one();
        link.set_progress(percent);
    };
    let download = backend.download(&progress);
    match unless_stalled(timing.download_idle, &activity, download).await {
        Some(Ok(())) => {}
        Some(Err(error)) => return fail(error),
        None => return fail(STALLED_MESSAGE.to_string()),
    }

    let started = Instant::now();
    let closed = loop {
        if let Some(closed) = link.gate.close_if_idle(timing.quiet) {
            break closed;
        }
        if started.elapsed() >= timing.max_wait {
            return fail(BUSY_MESSAGE.to_string());
        }
        link.set_phase(UpdatePhase::Waiting, None);
        backend.waiting();
        tokio::time::sleep(timing.poll).await;
    };

    link.set_phase(UpdatePhase::Installing, None);
    tokio::time::sleep(timing.flush).await;
    if let Err(error) = backend.install().await {
        if backend.torn_down() {
            closed.keep_closed();
            link.fail(&error);
            return Outcome::Relaunch;
        }
        drop(closed);
        return fail(error);
    }
    closed.keep_closed();
    link.set_phase(UpdatePhase::Restarting, None);
    tokio::time::sleep(timing.flush).await;
    Outcome::Restart
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicBool, Ordering};

    #[derive(Default)]
    struct Fake {
        local: Mutex<Vec<LocalUpdate>>,
        busy_locally: AtomicBool,
        found: Option<&'static str>,
        check_error: Option<&'static str>,
        download_error: Option<&'static str>,
        install_error: Option<&'static str>,
        torn_down: bool,
        /// Downloads that start and then receive nothing.
        stall_once: AtomicBool,
        events: Mutex<Vec<String>>,
    }

    impl Fake {
        fn found(version: &'static str) -> Self {
            Self {
                found: Some(version),
                ..Self::default()
            }
        }
        fn log(&self, event: &str) {
            lock(&self.events).push(event.to_string());
        }
        fn events(&self) -> Vec<String> {
            lock(&self.events).clone()
        }
    }

    fn result(error: Option<&'static str>) -> Result<(), String> {
        error.map_or(Ok(()), |error| Err(error.to_string()))
    }

    impl UpdateBackend for Fake {
        fn claim(&self) -> bool {
            !self.busy_locally.load(Ordering::SeqCst)
        }
        fn local_update(&self) -> LocalUpdate {
            let mut local = lock(&self.local);
            if local.is_empty() {
                LocalUpdate::Stopped
            } else {
                local.remove(0)
            }
        }
        async fn check(&self) -> Result<Option<String>, String> {
            self.log("check");
            result(self.check_error)?;
            Ok(self.found.map(str::to_string))
        }
        async fn download(&self, progress: &(dyn Fn(u8) + Send + Sync)) -> Result<(), String> {
            self.log("download");
            progress(42);
            if self.stall_once.swap(false, Ordering::SeqCst) {
                std::future::pending::<()>().await;
            }
            result(self.download_error)
        }
        fn waiting(&self) {
            self.log("waiting");
        }
        async fn install(&self) -> Result<(), String> {
            self.log("install");
            result(self.install_error)
        }
        fn torn_down(&self) -> bool {
            self.torn_down
        }
        fn give_up(&self, _error: Option<String>) {
            self.log("give_up");
        }
    }

    const FAST: Timing = Timing {
        max_wait: Duration::from_millis(80),
        quiet: Duration::ZERO,
        poll: Duration::from_millis(5),
        flush: Duration::ZERO,
        download_idle: Duration::from_millis(40),
    };

    fn link() -> Arc<UpdateLink> {
        let link = Arc::new(UpdateLink::default());
        link.set_capability(Capability::for_platform("macos", "aarch64", true));
        link
    }

    async fn run(link: &UpdateLink, fake: &Fake, version: &str) -> Outcome {
        link.request("upd_1".into(), Some(version.into()));
        let request = UpdateRequest {
            version: Some(version.into()),
        };
        run_update(link, fake, request, FAST).await
    }

    fn job(link: &UpdateLink) -> UpdateJob {
        link.report().job.expect("a job")
    }

    #[tokio::test]
    async fn an_idle_computer_downloads_installs_and_stays_closed_for_the_restart() {
        let link = link();
        let fake = Fake::found("0.3.0");
        assert_eq!(run(&link, &fake, "0.3.0").await, Outcome::Restart);
        assert_eq!(fake.events(), ["check", "download", "install"]);
        assert_eq!(job(&link).phase, UpdatePhase::Restarting);
        assert!(link.gate.enter().is_none(), "no new work before restarting");
    }

    #[tokio::test]
    async fn every_failure_keeps_the_running_version_and_reopens_for_work() {
        for fake in [
            Fake {
                check_error: Some("no network"),
                ..Fake::found("0.3.0")
            },
            Fake {
                download_error: Some("disconnected"),
                ..Fake::found("0.3.0")
            },
            Fake {
                install_error: Some("bad archive"),
                ..Fake::found("0.3.0")
            },
        ] {
            let link = link();
            assert_eq!(run(&link, &fake, "0.3.0").await, Outcome::Stayed);
            assert_eq!(job(&link).phase, UpdatePhase::Failed);
            assert!(job(&link).error.is_some());
            assert!(fake.events().contains(&"give_up".to_string()));
            assert!(link.gate.enter().is_some());
        }
    }

    #[tokio::test]
    async fn a_stalled_download_fails_and_a_retry_starts_again() {
        let link = link();
        let mut requests = link.take_requests().unwrap();
        let fake = Fake {
            stall_once: true.into(),
            ..Fake::found("0.3.0")
        };
        let outcome = tokio::time::timeout(Duration::from_secs(5), run(&link, &fake, "0.3.0"))
            .await
            .expect("the download must not hang");
        assert_eq!(outcome, Outcome::Stayed);
        assert_eq!(job(&link).error.as_deref(), Some(STALLED_MESSAGE));
        assert!(link.gate.enter().is_some(), "bot work is accepted");
        requests.try_recv().expect("the first attempt");
        link.request("upd_2".into(), Some("0.3.0".into()));
        assert!(requests.try_recv().is_ok(), "a retry is a fresh attempt");
    }

    #[tokio::test]
    async fn a_download_that_keeps_arriving_is_not_cut_off() {
        let activity = Notify::new();
        let slow = async {
            for _ in 0..5 {
                tokio::time::sleep(Duration::from_millis(20)).await;
                activity.notify_one();
            }
        };
        assert_eq!(
            unless_stalled(Duration::from_millis(60), &activity, slow).await,
            Some(())
        );
    }

    #[tokio::test]
    async fn an_install_that_took_the_node_down_relaunches_and_reports_why() {
        let link = link();
        let fake = Fake {
            install_error: Some("The installer was blocked."),
            torn_down: true,
            ..Fake::found("0.3.0")
        };
        assert_eq!(run(&link, &fake, "0.3.0").await, Outcome::Relaunch);

        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("failure.json");
        link.failure().expect("a failure to record").save(&path);
        let relaunched = UpdateLink::default();
        relaunched.restore(&InstallFailure::take(&path).expect("recorded"));
        let restored = job(&relaunched);
        assert_eq!(restored.id, "upd_1");
        assert_eq!(restored.phase, UpdatePhase::Failed);
        assert_eq!(
            restored.error.as_deref(),
            Some("The installer was blocked.")
        );
        assert_eq!(InstallFailure::take(&path), None, "reported once");
    }

    #[tokio::test]
    async fn bot_work_is_waited_for_and_never_killed() {
        let link = link();
        let fake = Fake::found("0.3.0");
        let work = link.gate.enter().expect("start a call");
        assert_eq!(run(&link, &fake, "0.3.0").await, Outcome::Stayed);
        assert_eq!(job(&link).phase, UpdatePhase::Failed);
        assert_eq!(job(&link).error.as_deref(), Some(BUSY_MESSAGE));
        assert!(!fake.events().contains(&"install".to_string()));
        drop(work);

        let work = link.gate.enter().expect("start another call");
        let finishing = tokio::spawn(async move {
            tokio::time::sleep(Duration::from_millis(20)).await;
            drop(work);
        });
        assert_eq!(run(&link, &fake, "0.3.0").await, Outcome::Restart);
        assert!(fake.events().contains(&"waiting".to_string()));
        finishing.await.unwrap();
    }

    #[test]
    fn a_recent_call_holds_the_gate_open_for_the_quiet_period() {
        let gate = Arc::new(WorkGate::default());
        drop(gate.enter());
        assert!(gate.close_if_idle(Duration::from_secs(60)).is_none());
        let closed = gate.close_if_idle(Duration::ZERO).expect("idle");
        assert!(gate.enter().is_none());
        drop(closed);
        assert!(gate.enter().is_some());
    }

    #[tokio::test]
    async fn an_older_or_missing_release_is_not_installed() {
        let link = link();
        let fake = Fake::found("0.2.5");
        assert_eq!(run(&link, &fake, "0.3.0").await, Outcome::Stayed);
        assert!(!fake.events().contains(&"download".to_string()));

        let link = self::link();
        let fake = Fake::default();
        assert_eq!(run(&link, &fake, "0.3.0").await, Outcome::Stayed);
        assert_eq!(job(&link).phase, UpdatePhase::UpToDate);
    }

    #[tokio::test]
    async fn a_local_update_in_progress_is_reported_not_repeated() {
        let link = link();
        let fake = Fake {
            busy_locally: AtomicBool::new(true),
            local: Mutex::new(vec![
                LocalUpdate::Running(UpdatePhase::Downloading, Some(50)),
                LocalUpdate::Failed("download failed".into()),
            ]),
            ..Fake::found("0.3.0")
        };
        assert_eq!(run(&link, &fake, "0.3.0").await, Outcome::Stayed);
        assert!(fake.events().is_empty());
        assert_eq!(job(&link).error.as_deref(), Some("download failed"));
    }

    #[test]
    fn a_second_request_joins_the_running_update() {
        let link = link();
        let mut requests = link.take_requests().unwrap();
        link.request("upd_1".into(), Some("0.3.0".into()));
        link.request("upd_2".into(), Some("0.3.0".into()));
        assert!(requests.try_recv().is_ok());
        assert!(requests.try_recv().is_err(), "only one update starts");
        assert_eq!(job(&link).id, "upd_2");

        link.fail("no");
        link.request("upd_3".into(), None);
        assert!(requests.try_recv().is_ok(), "a retry starts again");
    }

    #[test]
    fn an_install_that_cannot_update_itself_ignores_requests() {
        let link = UpdateLink::default();
        let mut requests = link.take_requests().unwrap();
        link.request("upd_0".into(), None);
        link.set_capability(Capability::for_platform("linux", "x86_64", false));
        link.request("upd_1".into(), None);
        assert!(requests.try_recv().is_err());
        assert_eq!(link.report().job, None);
    }

    #[test]
    fn capability_names_the_feed_target_or_the_reason() {
        let mac = Capability::for_platform("macos", "aarch64", true);
        assert_eq!(
            (mac.remote, mac.target.as_deref()),
            (true, Some("darwin-aarch64"))
        );
        let deb = Capability::for_platform("linux", "x86_64", false);
        assert_eq!(deb.reason, Some(UpdateUnsupportedReason::Deb));
        let other = Capability::for_platform("freebsd", "x86_64", false);
        assert_eq!(
            other.reason,
            Some(UpdateUnsupportedReason::UnsupportedPlatform)
        );
        assert!(!other.remote);
    }
}

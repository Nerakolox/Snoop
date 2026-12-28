//! The IPC query and the event stream share a single version sequence.
use std::sync::{
    atomic::{AtomicBool, Ordering},
    Condvar, LazyLock, Mutex,
};

#[derive(Clone, Debug, PartialEq, serde::Serialize)]
pub struct ElevatedWindow {
    pub app_name: String,
    pub timestamp_ms: i64,
}

#[derive(Clone, Debug, PartialEq, serde::Serialize)]
pub struct AccessibilityStatus {
    pub revision: u64,
    pub granted: bool,
    pub permission_granted: Option<bool>,
    pub listener: &'static str,
    pub reason: &'static str,
    pub elevated_window: Option<ElevatedWindow>,
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Phase {
    Starting,
    Waiting,
    Running,
    Recovering(&'static str),
    Stopped,
    #[cfg(target_os = "linux")]
    Linux(bool, &'static str),
}

struct State {
    snapshot: AccessibilityStatus,
    // A failure and recovery may both occur between two settlements.
    gap: bool,
}

impl Default for State {
    fn default() -> Self {
        Self {
            snapshot: AccessibilityStatus {
                revision: 0,
                granted: false,
                permission_granted: None,
                listener: "starting",
                reason: "starting",
                elevated_window: None,
            },
            gap: true,
        }
    }
}

impl State {
    fn update(
        &mut self,
        change: impl FnOnce(&mut AccessibilityStatus),
    ) -> Option<AccessibilityStatus> {
        let mut next = self.snapshot.clone();
        change(&mut next);
        if next == self.snapshot {
            return None;
        }
        next.revision += 1;
        self.gap |= !next.granted;
        self.snapshot = next.clone();
        Some(next)
    }

    fn transition(&mut self, phase: Phase) -> Option<AccessibilityStatus> {
        self.update(|s| {
            use Phase::*;
            (s.listener, s.reason, s.permission_granted) = match phase {
                Starting => ("starting", "starting", Some(true)),
                Waiting => ("stopped", "untrusted", Some(false)),
                Running => ("running", "granted", Some(true)),
                Recovering(reason) => ("recovering", reason, Some(true)),
                Stopped => ("stopped", "listener_stopped", s.permission_granted),
                #[cfg(target_os = "linux")]
                Linux(ok, reason) => (if ok { "running" } else { "stopped" }, reason, None),
            };
            s.granted = s.listener == "running";
        })
    }
}

// Disabled taps cannot wait for preflight, the IPC publisher or the settler.
// The single listener thread sets this bit at callback entry. Only its next
// confirmed Running transition clears it, serialized with settlement.
#[derive(Default)]
pub(crate) struct Tracking {
    state: Mutex<State>,
    initialized: Condvar,
    interrupted: AtomicBool,
    started: AtomicBool,
}

impl Tracking {
    fn state(&self) -> std::sync::MutexGuard<'_, State> {
        self.state.lock().unwrap_or_else(|e| e.into_inner())
    }

    pub fn transition(&self, phase: Phase) -> Option<AccessibilityStatus> {
        let mut current = self.state();
        if phase == Phase::Running && self.interrupted.swap(false, Ordering::AcqRel) {
            current.gap = true;
        }
        let change = current.transition(phase);
        if phase != Phase::Starting {
            self.initialized.notify_all();
        }
        change
    }

    #[cfg(any(target_os = "macos", test))]
    pub fn interrupt(&self) {
        self.interrupted.store(true, Ordering::Release);
    }

    pub fn accepts_input(&self) -> bool {
        self.started.load(Ordering::Acquire)
    }

    pub fn begin<T>(
        &self,
        limit: std::time::Duration,
        sample: impl FnOnce() -> T,
        clock: impl FnOnce() -> i64,
    ) -> (T, i64) {
        let (guard, _) = self
            .initialized
            .wait_timeout_while(self.state(), limit, |s| s.snapshot.listener == "starting")
            .unwrap_or_else(|e| e.into_inner());
        drop(guard);
        // Sampling may probe processes and emit a notice. Never hold the status lock here.
        let foreground = sample();
        let mut current = self.state();
        current.gap = !current.snapshot.granted || self.interrupted.load(Ordering::Acquire);
        let start = clock();
        self.started.store(true, Ordering::Release);
        (foreground, start)
    }

    pub fn close_bucket(&self) -> bool {
        let mut current = self.state();
        let interrupted = !current.snapshot.granted || self.interrupted.load(Ordering::Acquire);
        let covered = !interrupted && !current.gap;
        current.gap = interrupted;
        covered
    }
}

pub(crate) static TRACKING: LazyLock<Tracking> = LazyLock::new(Default::default);

pub fn snapshot() -> AccessibilityStatus {
    #[cfg(target_os = "linux")]
    let mut current = TRACKING.state();
    #[cfg(not(target_os = "linux"))]
    let current = TRACKING.state();
    #[cfg(target_os = "linux")]
    {
        let (ok, reason) = crate::platform::linux::status();
        current.transition(Phase::Linux(ok, reason));
    }
    current.snapshot.clone()
}

#[cfg(any(windows, target_os = "macos", test))]
pub fn publish(app: &tauri::AppHandle, phase: Phase) {
    emit(app, TRACKING.transition(phase));
}

#[cfg(windows)]
pub fn elevated(app: &tauri::AppHandle, name: String) {
    let change = TRACKING.state().update(|s| {
        s.elevated_window = Some(ElevatedWindow {
            app_name: name,
            timestamp_ms: crate::time::now_ms(),
        });
    });
    emit(app, change);
}

#[cfg(any(windows, target_os = "macos", test))]
fn emit(app: &tauri::AppHandle, change: Option<AccessibilityStatus>) {
    use tauri::Emitter;
    if let Some(status) = change {
        let _ = app.emit("accessibility-permission", status);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn callback_interrupt_before_publication_covers_both_sides_of_boundary() {
        use std::sync::Barrier;
        let state = Tracking::default();
        state.transition(Phase::Running);
        state.begin(std::time::Duration::ZERO, || (), || 0);
        let barrier = Barrier::new(2);
        std::thread::scope(|scope| {
            scope.spawn(|| {
                state.interrupt();
                barrier.wait();
                barrier.wait();
                state.transition(Phase::Recovering("listener_disabled"));
                state.transition(Phase::Running);
            });
            barrier.wait();
            assert!(!state.close_bucket());
            barrier.wait();
        });
        assert!(!state.close_bucket());
        assert!(state.close_bucket());
    }

    #[test]
    fn initial_bucket_starts_at_registration_or_records_real_unavailability() {
        for phase in [
            Phase::Starting,
            Phase::Running,
            Phase::Waiting,
            Phase::Recovering("listener_error"),
        ] {
            let state = Tracking::default();
            state.transition(phase);
            state.begin(std::time::Duration::ZERO, || (), || 0);
            state.transition(Phase::Running);
            assert_eq!(state.close_bucket(), phase == Phase::Running);
            assert!(state.close_bucket());
        }
    }

    #[test]
    fn status_and_gaps_survive_queries_and_unrelated_changes() {
        let state = Tracking::default();
        assert!(!state.state().snapshot.granted);
        state.transition(Phase::Running);
        assert!(!state.close_bucket()); // initial start
        assert!(state.close_bucket());
        let failure = state
            .transition(Phase::Recovering("listener_error"))
            .unwrap();
        assert!(!failure.granted);
        assert_eq!(failure.permission_granted, Some(true));
        assert_eq!(state.state().snapshot, failure);
        let notice = state
            .state()
            .update(|s| {
                s.elevated_window = Some(ElevatedWindow {
                    app_name: "Editor".into(),
                    timestamp_ms: 10,
                })
            })
            .unwrap();
        assert!(notice.revision > failure.revision);
        assert!(!notice.granted);
        assert_eq!(notice.reason, "listener_error");
        let running = state.transition(Phase::Running).unwrap();
        assert!(running.revision > notice.revision);
        assert_eq!(running.elevated_window, notice.elevated_window);
        assert!(state.transition(Phase::Running).is_none());
        assert!(!state.close_bucket());
        assert!(state.close_bucket());
        state.transition(Phase::Waiting);
        assert_eq!(state.state().snapshot.permission_granted, Some(false));
        assert!(!state.close_bucket());
        assert!(!state.close_bucket());
    }
}

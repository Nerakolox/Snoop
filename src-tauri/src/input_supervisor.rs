//! One long-lived worker owns every native listener in sequence. Only its
//! wake function crosses threads, and is detached before the native handle dies.
use crate::input_status::Phase;
use std::panic::{catch_unwind, AssertUnwindSafe};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Condvar, LazyLock, Mutex};
use std::thread::{self, JoinHandle};
use std::time::{Duration, Instant};

#[derive(Default)]
pub struct Control {
    cancelled: AtomicBool,
    recheck: AtomicBool,
    waiting: Mutex<()>,
    changed: Condvar,
    wake: Mutex<Option<Box<dyn Fn() + Send>>>,
}

pub struct Registration<'a>(&'a Control);

impl Drop for Registration<'_> {
    fn drop(&mut self) {
        self.0.wake.lock().unwrap().take();
    }
}

impl Control {
    pub fn register(&self, wake: impl Fn() + Send + 'static) -> Registration<'_> {
        *self.wake.lock().unwrap() = Some(Box::new(wake));
        Registration(self)
    }

    #[cfg(all(windows, test))]
    pub fn has_wake(&self) -> bool {
        self.wake.lock().unwrap().is_some()
    }

    pub fn stopped(&self) -> bool {
        self.cancelled.load(Ordering::Acquire)
    }

    pub fn cancel(&self) {
        self.cancelled.store(true, Ordering::Release);
        self.notify_waiter();
        // Only shutdown may stop a native loop. A recheck can be consumed
        // before its sender resumes, so it must never wake by stopping the loop.
        if let Some(wake) = self.wake.lock().unwrap().as_ref() {
            wake();
        }
    }

    fn notify_waiter(&self) {
        let _guard = self.waiting.lock().unwrap();
        self.changed.notify_all();
    }

    #[cfg(any(target_os = "macos", test))]
    fn request_recheck(&self) {
        self.recheck.store(true, Ordering::Release);
        self.notify_waiter();
    }

    #[cfg(any(target_os = "macos", test))]
    pub fn take_recheck(&self) -> bool {
        self.recheck.swap(false, Ordering::AcqRel)
    }

    fn wait(&self, delay: Duration, permission: bool) {
        self.wait_with(delay, permission, || {});
    }

    fn wait_with(&self, delay: Duration, permission: bool, mut before_sleep: impl FnMut()) {
        let _result = self
            .changed
            .wait_timeout_while(self.waiting.lock().unwrap(), delay, |_| {
                if self.stopped() || (permission && self.recheck.swap(false, Ordering::AcqRel)) {
                    return false;
                }
                before_sleep();
                true
            })
            .unwrap();
    }
}

#[derive(Default)]
struct Supervisor {
    control: Arc<Control>,
    worker: Mutex<Option<JoinHandle<()>>>,
}

impl Supervisor {
    fn start(&self, run: impl FnOnce(Arc<Control>) + Send + 'static) -> bool {
        let mut worker = self.worker.lock().unwrap();
        if worker.is_none() && !self.control.stopped() {
            let control = self.control.clone();
            *worker = Some(thread::spawn(move || run(control)));
            return true;
        }
        false
    }

    fn stop(&self) {
        self.control.cancel();
        let worker = self.worker.lock().unwrap().take();
        if let Some(worker) = worker {
            let _ = worker.join();
        }
    }
}

static INPUT: LazyLock<Supervisor> = LazyLock::new(Default::default);

pub fn stop() {
    INPUT.stop();
}

#[cfg(target_os = "macos")]
pub fn recheck() {
    INPUT.control.request_recheck();
}

fn permitted() -> bool {
    #[cfg(target_os = "macos")]
    return crate::input_permission::InputPermission::InputMonitoring.granted();
    #[cfg(not(target_os = "macos"))]
    true
}

type Notify<'a> = dyn FnMut(Phase) + 'a;

pub fn start(
    app: tauri::AppHandle,
    mut listen: impl FnMut(&Control, &mut Notify<'_>) -> Result<(), String> + Send + 'static,
) {
    INPUT.start(move |control| {
        supervise(
            &control,
            permitted,
            Instant::now,
            |delay, permission| control.wait(delay, permission),
            |phase| crate::input_status::publish(&app, phase),
            &mut listen,
        );
    });
}

#[derive(Default)]
struct Backoff(u32);

impl Backoff {
    fn finish_run(&mut self, running: &mut Option<Instant>, now: Instant) {
        if running
            .take()
            .is_some_and(|start| now.duration_since(start) >= Duration::from_secs(60))
        {
            self.0 = 0;
        }
    }

    fn next(&mut self, jitter_ms: u8) -> Duration {
        let delay = Duration::from_secs(1 << self.0) + Duration::from_millis(jitter_ms.into());
        self.0 = (self.0 + 1).min(5);
        delay.min(Duration::from_secs(30))
    }
}

fn supervise(
    control: &Control,
    permitted: impl Fn() -> bool,
    now: impl Fn() -> Instant,
    mut wait: impl FnMut(Duration, bool),
    mut publish: impl FnMut(Phase),
    mut listen: impl FnMut(&Control, &mut Notify<'_>) -> Result<(), String>,
) {
    let mut backoff = Backoff::default();
    let mut starting = true;
    while !control.stopped() {
        if !permitted() {
            publish(Phase::Waiting);
            wait(Duration::from_secs(30), true);
            starting = true;
            continue;
        }
        if starting {
            publish(Phase::Starting);
            starting = false;
        }
        let mut running = None;
        let result = catch_unwind(AssertUnwindSafe(|| {
            listen(control, &mut |phase| {
                if phase == Phase::Running {
                    running.get_or_insert_with(&now);
                } else {
                    backoff.finish_run(&mut running, now());
                }
                publish(phase);
            })
        }));
        backoff.finish_run(&mut running, now());
        if control.stopped() {
            break;
        }
        if !permitted() {
            publish(Phase::Waiting);
            wait(Duration::from_secs(30), true);
            starting = true;
            continue;
        }
        let reason = match result {
            Ok(Ok(())) => "listener_stopped",
            Ok(Err(error)) => {
                eprintln!("Input listener failed: {error}");
                "listener_error"
            }
            Err(_) => "listener_error",
        };
        publish(Phase::Recovering(reason));
        if control.stopped() {
            break;
        }
        let delay = backoff.next(getrandom::u32().unwrap_or_default() as u8);
        wait(delay, false);
    }
    publish(Phase::Stopped);
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::Cell;
    use std::sync::mpsc;

    #[test]
    fn capped_backoff() {
        let mut b = Backoff::default();
        for seconds in [1, 2, 4, 8, 16, 30, 30, 30] {
            assert_eq!(b.next(0), Duration::from_secs(seconds));
        }
    }

    #[test]
    fn stable_time_is_settled_on_every_exit_before_retry_or_reauthorization() {
        for seconds in [59, 60, 61] {
            for exit in ["return", "recover", "resume", "revoke", "waiting"] {
                let control = Control::default();
                let clock = Cell::new(Instant::now());
                let allowed = Cell::new(true);
                let mut attempts = 0;
                let mut delays = Vec::new();
                supervise(
                    &control,
                    || allowed.get(),
                    || clock.get(),
                    |delay, permission| {
                        if permission {
                            allowed.set(true);
                        } else {
                            delays.push(delay);
                            if delays.len() == 7 {
                                control.cancel();
                            }
                        }
                    },
                    |_| {},
                    |_, notify| {
                        attempts += 1;
                        if attempts == 7 {
                            notify(Phase::Running);
                            clock.set(clock.get() + Duration::from_secs(seconds));
                            match exit {
                                "recover" => notify(Phase::Recovering("listener_disabled")),
                                "resume" => {
                                    notify(Phase::Recovering("listener_disabled"));
                                    notify(Phase::Running);
                                }
                                "revoke" | "waiting" => {
                                    if exit == "waiting" {
                                        notify(Phase::Waiting);
                                    }
                                    allowed.set(false);
                                }
                                _ => {}
                            }
                        }
                        Err("injected".into())
                    },
                );
                assert_eq!(
                    attempts,
                    if matches!(exit, "revoke" | "waiting") {
                        8
                    } else {
                        7
                    }
                );
                assert_eq!(delays[5], Duration::from_secs(30));
                if seconds == 59 {
                    assert_eq!(delays[6], Duration::from_secs(30));
                } else {
                    assert!(
                        (1000..=1255).contains(&delays[6].as_millis()),
                        "{exit} {seconds}"
                    );
                }
            }
        }
    }

    #[test]
    fn consuming_recheck_before_sender_finishes_does_not_stop_listener() {
        use std::sync::Barrier;
        let control = Control::default();
        let tracking = crate::input_status::Tracking::default();
        let stops = Arc::new(std::sync::atomic::AtomicUsize::new(0));
        let barrier = Barrier::new(2);
        let mut attempts = 0;
        let mut states = Vec::new();
        thread::scope(|scope| {
            scope.spawn(|| {
                barrier.wait();
                control.request_recheck();
                barrier.wait();
            });
            supervise(
                &control,
                || true,
                Instant::now,
                |_, _| unreachable!(),
                |phase| {
                    tracking.transition(phase);
                    states.push(phase);
                },
                |control, notify| {
                    attempts += 1;
                    let calls = stops.clone();
                    let _wake = control.register(move || {
                        calls.fetch_add(1, Ordering::Relaxed);
                    });
                    notify(Phase::Running);
                    tracking.begin(Duration::ZERO, || (), || 0);
                    // Hold the condvar gate to suspend the caller just after its atomic store.
                    let guard = control.waiting.lock().unwrap();
                    barrier.wait();
                    while !control.take_recheck() {
                        thread::yield_now();
                    }
                    drop(guard);
                    barrier.wait();
                    assert_eq!(stops.load(Ordering::Relaxed), 0);
                    assert!(tracking.close_bucket());
                    assert!(tracking.close_bucket());
                    control.cancel();
                    Ok(())
                },
            );
        });
        assert_eq!(attempts, 1);
        assert_eq!(stops.load(Ordering::Relaxed), 1); // cancellation only
        assert_eq!(states, [Phase::Starting, Phase::Running, Phase::Stopped]);
    }

    #[test]
    fn serial_retries_include_return_error_panic_and_reauthorization() {
        let control = Control::default();
        let allowed = Cell::new(false);
        let mut attempts = 0;
        let mut states = vec![];
        let mut delays = vec![];
        supervise(
            &control,
            || allowed.get(),
            Instant::now,
            |delay, permission| {
                delays.push((delay.as_secs(), permission));
                if permission {
                    allowed.set(true);
                }
            },
            |phase| states.push(phase),
            |control, notify| {
                assert!(allowed.get());
                attempts += 1;
                notify(Phase::Running);
                match attempts {
                    1 => Ok(()),
                    2 => Err("failure".into()),
                    3 => panic!("fake panic"),
                    4 => {
                        allowed.set(false);
                        Err("revoked".into())
                    }
                    _ => {
                        control.cancel();
                        Ok(())
                    }
                }
            },
        );
        assert_eq!(attempts, 5);
        assert_eq!(
            delays,
            [(30, true), (1, false), (2, false), (4, false), (30, true)]
        );
        use Phase::*;
        assert_eq!(
            states,
            [
                Waiting,
                Starting,
                Running,
                Recovering("listener_stopped"),
                Running,
                Recovering("listener_error"),
                Running,
                Recovering("listener_error"),
                Running,
                Waiting,
                Starting,
                Running,
                Stopped
            ]
        );
    }

    #[test]
    fn cancellation_and_panics_detach_every_registration_before_retry() {
        for stage in ["before", "registered", "callback"] {
            for panic in [false, true] {
                let control = Control::default();
                let mut attempts = 0;
                let mut retries = 0;
                let mut phases = Vec::new();
                supervise(
                    &control,
                    || true,
                    Instant::now,
                    |_, _| {
                        assert!(control.wake.lock().unwrap().is_none());
                        retries += 1;
                    },
                    |phase| phases.push(phase),
                    |control, notify| {
                        attempts += 1;
                        if attempts == 2 {
                            control.cancel();
                            return Ok(());
                        }
                        let inject = || {
                            if panic {
                                panic!("injected failure");
                            }
                            control.cancel();
                        };
                        if stage == "before" {
                            inject();
                        }
                        let _wake = control.register(|| {});
                        if stage == "registered" {
                            inject();
                        }
                        if !control.stopped() {
                            notify(Phase::Running);
                            inject();
                        }
                        Ok(())
                    },
                );
                assert_eq!(attempts, if panic { 2 } else { 1 });
                assert_eq!(retries, usize::from(panic));
                assert_eq!(phases.contains(&Phase::Running), stage == "callback");
                assert_eq!(phases.last(), Some(&Phase::Stopped));
                assert!(control.wake.lock().unwrap().is_none());
            }
        }
    }

    #[test]
    fn one_worker_and_cancellation_wakes_both_waits() {
        for permission in [false, true] {
            let owner = Supervisor::default();
            let (tx, rx) = mpsc::channel();
            assert!(owner.start(move |control| {
                control.wait_with(Duration::from_secs(30), permission, || {
                    tx.send(false).unwrap()
                });
                tx.send(true).unwrap();
            }));
            assert!(!rx.recv_timeout(Duration::from_secs(2)).unwrap());
            assert!(!owner.start(|_| panic!("duplicate worker")));
            owner.control.cancel();
            while !rx.recv_timeout(Duration::from_secs(2)).unwrap() {}
            owner.stop();
            assert!(!owner.start(|_| panic!("restarted after shutdown")));
            assert!(owner.worker.lock().unwrap().is_none());
        }
    }
}

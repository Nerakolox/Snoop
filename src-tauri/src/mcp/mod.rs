mod activity;
mod catalog;
mod config;
mod output_schema;
mod protocol;
mod query;
mod reports;
mod server;
#[cfg(test)]
mod tests;

use config::{Action, Config};
use serde::Serialize;
use serde_json::{json, Value};
use std::{
    collections::{HashMap, VecDeque},
    future::IntoFuture,
    path::PathBuf,
    sync::{Arc, Mutex, MutexGuard},
    time::Instant,
};
use tokio::sync::Semaphore;
use tokio_util::sync::CancellationToken;

const READERS: u32 = 4;
#[derive(Clone, Serialize)]
struct Audit {
    at_ms: i64,
    client: String,
    method: String,
    range: Option<String>,
    status: u16,
}
struct Inner {
    config: Config,
    ready: bool,
    paused: usize,
    running: bool,
    error: Option<&'static str>,
    generation: u64,
    cancel: CancellationToken,
    listener: Option<tauri::async_runtime::JoinHandle<()>>,
    rates: HashMap<String, VecDeque<Instant>>,
    audit: VecDeque<Audit>,
    dirty: bool,
}
pub struct Mcp {
    dir: PathBuf,
    cursor_salt: [u8; 32],
    ignored: Arc<Mutex<Vec<String>>>,
    readers: Arc<Semaphore>,
    inner: Mutex<Inner>,
}
impl Mcp {
    pub fn load(dir: PathBuf, ignored: Arc<Mutex<Vec<String>>>) -> Arc<Self> {
        let config = Config::load(&dir.join("mcp.json"));
        let mut cursor_salt = [0; 32];
        let error =
            (config.is_err() || getrandom::fill(&mut cursor_salt).is_err()).then_some("config");
        Arc::new(Self {
            dir,
            cursor_salt,
            ignored,
            readers: Arc::new(Semaphore::new(READERS as usize)),
            inner: Mutex::new(Inner {
                config: config.unwrap_or_default(),
                ready: false,
                paused: 0,
                running: false,
                error,
                generation: 0,
                cancel: CancellationToken::new(),
                listener: None,
                rates: HashMap::new(),
                audit: VecDeque::new(),
                dirty: false,
            }),
        })
    }
    fn lock(&self) -> MutexGuard<'_, Inner> {
        self.inner.lock().unwrap_or_else(|e| e.into_inner())
    }
    fn rules(&self) -> Vec<String> {
        self.ignored
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .clone()
    }
    pub fn ready(self: &Arc<Self>) {
        let mut state = self.lock();
        state.ready = true;
        self.restart(&mut state);
    }
    pub fn shutdown(&self) {
        let mut state = self.lock();
        state.ready = false;
        state.cancel.cancel();
        state.running = false;
        self.flush(&mut state);
    }
    fn flush(&self, state: &mut Inner) {
        if state.dirty && state.config.save(&self.dir.join("mcp.json")).is_ok() {
            state.dirty = false
        }
    }
    fn restart(self: &Arc<Self>, state: &mut Inner) {
        state.cancel.cancel();
        state.running = false;
        state.generation += 1;
        if matches!(state.error, Some("config" | "save")) {
            return;
        }
        state.error = None;
        if !state.ready || state.paused != 0 || !state.config.policy.enabled {
            return;
        }
        let previous = state.listener.take();
        state.cancel = CancellationToken::new();
        let stop = state.cancel.clone();
        let this = self.clone();
        let port = state.config.policy.port;
        state.listener = Some(tauri::async_runtime::spawn(async move {
            // Always drop the old socket before rebinding, even across rapid toggles.
            if let Some(old) = previous {
                let _ = old.await;
            }
            if stop.is_cancelled() {
                return;
            }
            let listener =
                tokio::net::TcpListener::bind((std::net::Ipv4Addr::LOCALHOST, port)).await;
            let listener = {
                let mut state = this.lock();
                if stop.is_cancelled() {
                    return;
                }
                match listener {
                    Ok(l) => {
                        state.running = true;
                        l
                    }
                    Err(e) => {
                        state.error = Some(if e.kind() == std::io::ErrorKind::AddrInUse {
                            "conflict"
                        } else {
                            "bind"
                        });
                        return;
                    }
                }
            };
            let app = server::router(this.clone(), stop.clone());
            let mut tick = tokio::time::interval(std::time::Duration::from_secs(15));
            let serve = axum::serve(listener, app)
                .with_graceful_shutdown(stop.clone().cancelled_owned())
                .into_future();
            tokio::pin!(serve);
            loop {
                tokio::select! {
                    biased;
                    _ = &mut serve => {
                        let mut state = this.lock();
                        if !stop.is_cancelled() {
                            state.running = false;
                            state.error = Some("bind");
                        }
                        break
                    },
                    _ = stop.cancelled() => {
                        // Bound graceful shutdown even if a peer never completes its headers.
                        let _ = tokio::time::timeout(std::time::Duration::from_millis(300), &mut serve).await;
                        break
                    },
                    _ = tick.tick() => {
                        let save = this.clone();
                        tokio::task::spawn_blocking(move || save.flush(&mut save.lock()));
                    }
                }
            }
        }));
    }
    fn apply(self: &Arc<Self>, action: Action) -> Result<Option<String>, String> {
        let mut state = self.lock();
        if state.error == Some("config") {
            return Err("config".into());
        }
        let mut next = state.config.clone();
        let global = matches!(action, Action::Configure { .. });
        let token = next.change(action, crate::time::now_ms())?;
        if next.save(&self.dir.join("mcp.json")).is_err() {
            state.cancel.cancel();
            state.running = false;
            state.error = Some("save");
            return Err("save".into());
        }
        let rebind = state.config.policy.enabled != next.policy.enabled
            || state.config.policy.port != next.policy.port
            || state.error.is_some();
        state.config = next;
        state.dirty = false;
        if global {
            state.generation += 1;
        }
        if rebind {
            state.error = None;
            self.restart(&mut state)
        }
        Ok(token)
    }
    pub async fn pause(self: &Arc<Self>) -> Pause {
        let pause = Pause(self.clone());
        {
            let mut state = self.lock();
            state.paused += 1;
            self.restart(&mut state);
        }
        // Wait for interrupted SQL statements and their read transactions to drop.
        let _permits = self.readers.clone().acquire_many_owned(READERS).await;
        pause
    }
}

pub struct Pause(Arc<Mcp>);
impl Drop for Pause {
    fn drop(&mut self) {
        let mut state = self.0.lock();
        state.paused -= 1;
        if state.paused == 0 {
            self.0.restart(&mut state)
        }
    }
}
#[tauri::command]
pub fn mcp_status(state: tauri::State<'_, Arc<Mcp>>) -> Value {
    let bridge = std::env::current_exe().ok().map(|p| {
        p.with_file_name(if cfg!(windows) {
            "snoop-mcp.exe"
        } else {
            "snoop-mcp"
        })
    });
    #[cfg(debug_assertions)]
    let bridge = bridge.map(|path| {
        if path.exists() {
            return path;
        }
        let root = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("mcp-bridge/target/debug");
        root.join(format!("snoop-mcp{}", std::env::consts::EXE_SUFFIX))
    });
    let s = state.lock();
    json!({"policy":s.config.policy,"clients":s.config.clients.iter().map(|x|&x.client).collect::<Vec<_>>(),
        "running":s.running,"error":s.error,"audit":s.audit,"bridge":bridge})
}
#[tauri::command]
pub async fn mcp_change(
    state: tauri::State<'_, Arc<Mcp>>,
    change: Action,
) -> Result<Option<String>, String> {
    let service = state.inner().clone();
    crate::db::run_blocking(move || service.apply(change)).await
}
#[tauri::command]
pub fn mcp_clear_audit(state: tauri::State<'_, Arc<Mcp>>) {
    state.lock().audit.clear()
}

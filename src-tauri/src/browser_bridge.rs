use crate::browser_sync::BrowserSync;
use snoop_browser_native_bridge::{read_frame, read_handshake, write_frame, Environment, Listener};
use std::{
    io::{Read, Write},
    path::Path,
    sync::{
        atomic::{AtomicUsize, Ordering},
        Arc,
    },
};
use tauri::{AppHandle, Emitter};

const MAX_CONNECTIONS: usize = 16;

pub(crate) fn notify_sources_changed(app: &AppHandle) {
    let _ = app.emit("browser-sources-changed", ());
}

struct ClientGuard {
    app: AppHandle,
    receiver: Arc<BrowserSync>,
    client_id: String,
    connections: Arc<AtomicUsize>,
}

impl Drop for ClientGuard {
    fn drop(&mut self) {
        self.receiver.disconnected(&self.client_id);
        self.connections.fetch_sub(1, Ordering::AcqRel);
    }
}

fn serve(mut stream: impl Read + Write, environment: Environment, guard: ClientGuard) {
    let Ok((origin, browser)) = read_handshake(&mut stream, environment) else {
        return;
    };
    while let Ok(Some(request)) = read_frame(&mut stream) {
        let pairing = request["type"] == "pairStatus";
        let reply = guard.receiver.handle_with_browser(
            &guard.client_id,
            &origin,
            browser.as_ref(),
            request,
        );
        // 桌面端同意配对后，插件查询配对结果时才会真正写入来源。
        if pairing && reply["type"] == "ready" {
            notify_sources_changed(&guard.app);
        }
        // An oversized response is rejected before writing a frame. A failed
        // pipe write closes this connection instead of retrying the response.
        if write_frame(&mut stream, &reply).is_err() {
            break;
        }
    }
}

pub(crate) fn start(
    receiver: Arc<BrowserSync>,
    app: AppHandle,
    app_dir: &Path,
) -> Result<(), String> {
    let environment = Environment::from_identifier(&app.config().identifier)
        .ok_or_else(|| "unsupported browser bridge environment".to_owned())?;
    if environment.origins().is_empty() {
        // The production bridge stays closed until exact store origins exist.
        return Ok(());
    }
    let exe = std::env::current_exe()
        .and_then(|path| path.canonicalize())
        .map_err(|_| "failed to determine desktop executable".to_owned())?;
    let expected_host = environment
        .host_executable(&exe)
        .map_err(|_| "failed to determine native host executable".to_owned())?;
    crate::browser_host_reg::ensure_registered(environment, &expected_host, app_dir);
    let mut listener = Listener::bind(environment, app_dir, expected_host)
        .map_err(|_| "failed to start private browser IPC".to_owned())?;
    let connections = Arc::new(AtomicUsize::new(0));
    std::thread::Builder::new()
        .name("snoop-browser-ipc".to_owned())
        .spawn(move || {
            receiver.listening.store(true, Ordering::Release);
            while let Ok(accepted) = listener.accept() {
                let Some(stream) = accepted else {
                    continue;
                };
                if connections.load(Ordering::Acquire) >= MAX_CONNECTIONS {
                    continue;
                }
                let mut random = [0u8; 24];
                if getrandom::fill(&mut random).is_err() {
                    continue;
                }
                connections.fetch_add(1, Ordering::AcqRel);
                let guard = ClientGuard {
                    app: app.clone(),
                    receiver: Arc::clone(&receiver),
                    client_id: hex::encode(random),
                    connections: Arc::clone(&connections),
                };
                let _ = std::thread::Builder::new()
                    .name("snoop-browser-client".to_owned())
                    .spawn(move || serve(stream, environment, guard));
            }
            receiver.listening.store(false, Ordering::Release);
        })
        .map_err(|_| "failed to spawn browser IPC listener".to_owned())?;
    Ok(())
}

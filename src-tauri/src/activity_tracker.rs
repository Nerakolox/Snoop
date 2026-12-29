#[cfg(not(any(target_os = "windows", target_os = "macos")))]
use rdev::listen;
use rdev::{Button, EventType, Key};
use rusqlite::{Connection, ErrorCode, Transaction, TransactionBehavior};
use std::borrow::Cow;
use std::collections::hash_map::Entry;
use std::collections::{BTreeMap, HashMap};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::mpsc::{channel, sync_channel, RecvTimeoutError, TrySendError};
use std::sync::{Arc, Mutex, OnceLock};
use std::thread;
use std::time::{Duration, Instant};
use tauri::Emitter;

use crate::db::open_connection;
use crate::platform::{self, ForegroundSample, FrontmostApp};
use crate::time::now_ms;

#[derive(Clone, serde::Serialize)]
struct InputEventPayload {
    event_type: &'static str,
    code: Cow<'static, str>,
    mapped: bool,
}

static INPUT_EVENT_STREAM_ENABLED: AtomicBool = AtomicBool::new(false);

pub(crate) fn set_input_event_stream(enabled: bool) {
    INPUT_EVENT_STREAM_ENABLED.store(cfg!(debug_assertions) && enabled, Ordering::Relaxed);
}

const MAX_BUCKET_MS: i64 = 5000;
const MIN_KEEP_MS: i64 = 1000;
const MIN_KEEP_EXPLORER_MS: i64 = 2000;
const APP_SWITCH_STABILITY_MS: i64 = 1000;
#[cfg(target_os = "windows")]
const POLL_INTERVAL_MS: u64 = 1000;
#[cfg(not(target_os = "windows"))]
const POLL_INTERVAL_MS: u64 = 300;
// writer 线程批量提交参数：攒够 N 条或超过 M 毫秒未提交，就 flush 一次。
const WRITER_BATCH_SIZE: usize = 20;
const WRITER_FLUSH_INTERVAL_MS: u64 = 2000;
const WRITER_QUEUE_CAPACITY: usize = 256;
const WRITER_RETRY_DELAYS_MS: [u64; 3] = [100, 200, 400];
// 心跳间隔：60 秒
const HEARTBEAT_INTERVAL_MS: u64 = 60_000;
// 长按判定阈值：一次「按下→抬起」按住超过该时长才算一次长按，计入独立长按统计。
const LONG_PRESS_THRESHOLD: Duration = Duration::from_millis(500);
// 按下状态兜底阈值：某键超过该时长没有任何事件（疑似窗口失焦 / 系统休眠丢了抬起
// 事件），强制清出按下集合，避免卡死导致该键后续完全不计数。
const PRESS_STALE: Duration = Duration::from_secs(30);

/// 一份待落库的桶，由采样循环 send 给 writer 线程，采样循环本身不阻塞在 IO 上。
struct PendingBucket {
    bucket_start: i64,
    duration_ms: i64,
    app: FrontmostApp,
    data: Counters,
    input_available: bool,
    source: &'static str,
}

fn input_available() -> bool {
    #[cfg(target_os = "linux")]
    return platform::linux::input_available();
    #[cfg(not(target_os = "linux"))]
    crate::input_status::TRACKING.close_bucket()
}

#[derive(Default)]
struct CursorTravel {
    position: Option<(f64, f64)>,
    pixels: f64,
}

fn reset_input(pressed: &mut Pressed, cursor: &mut CursorTravel) {
    pressed.clear();
    cursor.position = None;
}

impl CursorTravel {
    fn resume(published: &AtomicU64) -> Self {
        Self {
            position: None,
            pixels: f64::from_bits(published.load(Ordering::Relaxed)),
        }
    }

    fn update(&mut self, x: f64, y: f64, published: &AtomicU64) {
        if let Some((last_x, last_y)) = self.position.replace((x, y)) {
            let delta = (x - last_x).abs() + (y - last_y).abs();
            if delta > 0.0 {
                self.pixels += delta;
                published.store(self.pixels.to_bits(), Ordering::Relaxed);
            }
        }
    }
}

#[derive(Debug, Default)]
struct Counters {
    key_presses: HashMap<&'static str, u32>,
    left_clicks: u32,
    right_clicks: u32,
    middle_clicks: u32,
    mouse_back: u32,
    mouse_forward: u32,
    extra_buttons: BTreeMap<u16, u32>,
    mouse_distance: f64,
    scroll_amount: f64,
    // 长按独立统计：与 key_presses / 鼠标点击次数分开存储，不混入总按键数。
    long_press_count: u32,
    long_press_duration_ms: i64,
    unmapped: HashMap<Key, u32>,
    unmapped_generation: u64,
}

impl Counters {
    fn record_unmapped(&mut self, key: Key) {
        let generation = UNMAPPED_GENERATION.load(Ordering::Relaxed);
        if generation != self.unmapped_generation {
            self.unmapped_generation = generation;
            self.unmapped.clear();
        }
        *self.unmapped.entry(key).or_default() += 1;
    }

    fn merge_unmapped(&mut self) {
        if self.unmapped.is_empty() {
            return;
        }
        let mut counts = unmapped_map()
            .lock()
            .unwrap_or_else(|error| error.into_inner());
        if self.unmapped_generation != UNMAPPED_GENERATION.load(Ordering::Relaxed) {
            return;
        }
        for (key, count) in self.unmapped.drain() {
            *counts.entry(format!("{key:?}")).or_default() += u64::from(count);
        }
    }

    fn key_total(&self) -> u32 {
        self.key_presses.values().sum()
    }

    fn has_any_activity(&self) -> bool {
        !self.key_presses.is_empty()
            || self.left_clicks > 0
            || self.right_clicks > 0
            || self.middle_clicks > 0
            || self.mouse_back > 0
            || self.mouse_forward > 0
            || !self.extra_buttons.is_empty()
            || self.mouse_distance > 0.0
            || self.scroll_amount > 0.0
    }
}

static UNMAPPED_GENERATION: AtomicU64 = AtomicU64::new(0);
static UNMAPPED: OnceLock<Mutex<HashMap<String, u64>>> = OnceLock::new();

fn unmapped_map() -> &'static Mutex<HashMap<String, u64>> {
    UNMAPPED.get_or_init(|| Mutex::new(HashMap::new()))
}

/// 清空未映射按键的内存累计（供清空命令调用，与 DB 清空保持一致）。
pub fn clear_unmapped_memory() {
    let mut counts = unmapped_map()
        .lock()
        .unwrap_or_else(|error| error.into_inner());
    UNMAPPED_GENERATION.fetch_add(1, Ordering::Relaxed);
    counts.clear();
}

/// 把内存里的未映射累计 drain 出来、累加进 `unmapped_keys` 表。
/// 只在 writer 线程调用，避免与采样循环竞争同一个连接。
fn flush_unmapped(conn: &Connection) {
    let drained = {
        let mut guard = unmapped_map().lock().unwrap_or_else(|e| e.into_inner());
        std::mem::take(&mut *guard)
    };
    if drained.is_empty() {
        return;
    }
    let flush_start = now_ms();
    let mut stmt = match conn.prepare(
        "INSERT INTO unmapped_keys (raw_value, count) VALUES (?1, ?2)
         ON CONFLICT(raw_value) DO UPDATE SET count = count + excluded.count",
    ) {
        Ok(s) => s,
        Err(e) => {
            eprintln!("❌ [Writer] 准备 unmapped 写入失败: {:?}", e);
            return;
        }
    };
    for (raw, count) in drained {
        if let Err(e) = stmt.execute(rusqlite::params![raw, count as i64]) {
            eprintln!("❌ [Writer] unmapped 写入失败 {}: {:?}", raw, e);
        }
    }
    println!(
        "[Writer] 未映射按键已落库 | 耗时 {}ms",
        now_ms() - flush_start
    );
}

// Both the main wait and the stability window must discard delayed samples.
// Keep one deadline so draining historical switches never extends either window.
fn next_switch(
    rx: &std::sync::mpsc::Receiver<ForegroundSample>,
    sequence: &mut u64,
    timeout: Duration,
) -> Result<FrontmostApp, RecvTimeoutError> {
    let deadline = Instant::now() + timeout;
    loop {
        let sample = rx.recv_timeout(deadline.saturating_duration_since(Instant::now()))?;
        if sample.sequence > *sequence {
            *sequence = sample.sequence;
            return Ok(sample.app);
        }
    }
}

fn should_ignore_app(rules: &[String], app: &FrontmostApp) -> bool {
    if app.is_locked() || app.is_unknown_placeholder() {
        return true;
    }
    if cfg!(target_os = "linux") && app.bundle_id == "unknown.bundle.id" {
        return true;
    }
    crate::settings::is_builtin_system_ignored(&app.bundle_id)
        || crate::settings::is_ignored(rules, &app.bundle_id, &app.name)
}

pub fn start_activity_tracking(
    db_path: std::path::PathBuf,
    app_handle: tauri::AppHandle,
    paused: Arc<AtomicBool>,
    ignore_list: Arc<Mutex<Vec<String>>>,
) {
    let counters = Arc::new(Mutex::new(Counters::default()));
    let travel = Arc::new(AtomicU64::new(0));
    let travel_input = Arc::clone(&travel);
    #[cfg(windows)]
    platform::windows_integrity::initialize(
        app_handle.clone(),
        paused.clone(),
        ignore_list.clone(),
    );
    let (tx, rx) = channel::<ForegroundSample>();

    // 全局 sender：供平台切换回调 & 轮询线程使用
    platform::set_switch_sender(tx);

    #[cfg(target_os = "linux")]
    platform::linux::observe(paused.clone(), ignore_list.clone());

    // ============ Writer：独立线程做批量落库，采样/结算循环不阻塞在 IO 上 ============
    let (write_tx, write_rx) = sync_channel::<PendingBucket>(WRITER_QUEUE_CAPACITY);
    let db_path_writer = db_path.clone();
    thread::spawn(move || {
        run_writer_thread(db_path_writer, write_rx);
    });

    // ============ Heartbeat：独立线程每 60 秒写心跳 ============
    let db_path_heartbeat = db_path.clone();
    let paused_heartbeat = paused.clone();
    thread::spawn(move || {
        run_heartbeat_thread(db_path_heartbeat, paused_heartbeat);
    });

    // ============ Settler：定时 5s 或 App 切换任一触发结算 ============
    let counters_settler = Arc::clone(&counters);
    let paused_settler = paused.clone();
    let ignore_settler = ignore_list.clone();
    thread::spawn(move || {
        #[cfg(any(windows, target_os = "macos"))]
        let (first, mut bucket_start) = crate::input_status::TRACKING.begin(
            Duration::from_millis(MIN_KEEP_MS as u64),
            || ForegroundSample::capture(platform::get_frontmost_app),
            now_ms,
        );
        #[cfg(not(any(windows, target_os = "macos")))]
        let (first, mut bucket_start) = (
            ForegroundSample::capture(platform::get_frontmost_app),
            now_ms(),
        );
        let mut sequence = first.sequence;
        let mut previous_pixels = 0.0;
        let mut bucket_app = first.app;
        #[cfg(target_os = "linux")]
        platform::linux::select_bucket(&bucket_app);
        println!(
            "✅ 起始桶: {} ({}) @ {}",
            bucket_app.name, bucket_app.bundle_id, bucket_start
        );

        loop {
            let elapsed = now_ms() - bucket_start;
            let remaining = (MAX_BUCKET_MS - elapsed).max(0) as u64;

            let candidate_app =
                match next_switch(&rx, &mut sequence, Duration::from_millis(remaining)) {
                    Ok(app) => {
                        if app.bundle_id == bucket_app.bundle_id {
                            // 同一个 App 的重复通知，忽略并继续等
                            continue;
                        }
                        app
                    }
                    Err(RecvTimeoutError::Timeout) => {
                        let sample = ForegroundSample::capture(platform::get_frontmost_app);
                        sequence = sample.sequence;
                        sample.app
                    }
                    Err(RecvTimeoutError::Disconnected) => return,
                };

            // 记下候选 App 的 bundle_id，供后面判断"这次结算是超时还是切换"用；
            // 稳定性窗口内的 match 会把 candidate_app 移动掉，之后就取不到了。
            let candidate_bundle_id = candidate_app.bundle_id.clone();
            let candidate_is_same_app = candidate_bundle_id == bucket_app.bundle_id;

            // 根因修复：稳定性窗口只在"候选 App 确实不同于当前桶 App"时才有意义。
            // 纯超时场景下 get_frontmost_app() 常常返回的还是同一个 App（用户没切换），
            // 这时不存在"切换是否稳定"的问题，跳过 1 秒稳定性等待直接结算——
            // 这就是此前 92% 的桶时长系统性落在 6000ms 而非 5000ms 的根因：
            // 旧逻辑无条件对"候选=当前"这种情况也做了一次多余的 1000ms 等待。
            let ignored = |app: &FrontmostApp| {
                let rules = ignore_settler
                    .lock()
                    .unwrap_or_else(|error| error.into_inner());
                should_ignore_app(&rules, app)
            };
            let next_app = if cfg!(target_os = "linux")
                || candidate_is_same_app
                || ignored(&candidate_app)
                || ignored(&bucket_app)
            {
                candidate_app
            } else {
                // 稳定性窗口：等待 APP_SWITCH_STABILITY_MS，看新 App 是否稳定
                let stability_check = next_switch(
                    &rx,
                    &mut sequence,
                    Duration::from_millis(APP_SWITCH_STABILITY_MS as u64),
                );
                match stability_check {
                    Ok(newer_app) => {
                        // 稳定期内又切换了，说明 candidate_app 是瞬时中间态（如 Alt+Tab）
                        if newer_app.bundle_id == bucket_app.bundle_id {
                            // 切回原 App，candidate_app 是瞬时抖动，忽略并继续当前桶
                            println!(
                                "⚡ 忽略瞬时切换: {} (未稳定 {}ms 即切回)",
                                candidate_app.name, APP_SWITCH_STABILITY_MS
                            );
                            continue;
                        } else if newer_app.bundle_id != candidate_bundle_id {
                            // 又切到第三个 App，candidate_app 是瞬态中转站（如 Alt+Tab explorer）
                            println!(
                                "⚡ 跳过瞬态中转: {} ({}ms 内又切到 {})",
                                candidate_app.name, APP_SWITCH_STABILITY_MS, newer_app.name
                            );
                            // 丢弃 candidate_app，用 newer_app 关桶（newer_app 也要走稳定性检查，下一轮自然处理）
                            newer_app
                        } else {
                            // 同一个 App 的重复通知（异常路径）
                            candidate_app
                        }
                    }
                    Err(RecvTimeoutError::Timeout) => {
                        // 稳定期过了，candidate_app 确认稳定，接受切换
                        candidate_app
                    }
                    Err(RecvTimeoutError::Disconnected) => return,
                }
            };

            let close_ms = now_ms();
            // 即使是暂停、忽略或丢弃的桶，也必须结清本桶中的监听缺口。
            let input_available = input_available();
            let raw_duration_ms = (close_ms - bucket_start).max(0);
            let mut snapshot = {
                let mut counters = counters_settler
                    .lock()
                    .unwrap_or_else(|error| error.into_inner());
                std::mem::take(&mut *counters)
            };
            let pixels = f64::from_bits(travel.load(Ordering::Relaxed));
            snapshot.mouse_distance = pixels - previous_pixels;
            previous_pixels = pixels;
            #[cfg(target_os = "linux")]
            platform::linux::select_bucket(&next_app);

            // 休眠保护：如果时长超过 30 秒，说明系统休眠或进程挂起，丢弃该桶
            if raw_duration_ms > 30_000 {
                eprintln!(
                    "⚠️ 检测到异常时长 {}ms（>30s），疑似系统休眠或进程挂起，丢弃该桶 | app={}",
                    raw_duration_ms, bucket_app.name
                );
                bucket_start = close_ms;
                bucket_app = next_app;
                continue;
            }

            // Clamp 到 MAX_BUCKET_MS，防御性兜底
            let duration_ms = raw_duration_ms.min(MAX_BUCKET_MS);

            // explorer.exe 需要更长停留时间才记录（区分 Alt+Tab 浮层和真正使用文件管理器）
            let min_threshold = if bucket_app.bundle_id.to_lowercase().contains("explorer.exe") {
                MIN_KEEP_EXPLORER_MS
            } else {
                MIN_KEEP_MS
            };

            let is_paused = paused_settler.load(Ordering::Relaxed);
            let is_ignored = ignored(&bucket_app);
            if !is_paused && !is_ignored {
                snapshot.merge_unmapped();
            }
            let should_write = !is_paused
                && !is_ignored
                && (duration_ms >= min_threshold || snapshot.has_any_activity());

            if should_write {
                let source = if candidate_is_same_app {
                    "timeout"
                } else {
                    "switch"
                };

                // 采样循环不落库，只把数据丢给 writer 线程，保持零阻塞。
                let send_result = write_tx.try_send(PendingBucket {
                    bucket_start,
                    duration_ms,
                    app: bucket_app,
                    data: snapshot,
                    input_available,
                    source,
                });
                match send_result {
                    Ok(()) => {}
                    Err(TrySendError::Full(dropped)) => eprintln!(
                        "❌ [Writer] 待写队列已满（上限 {} 条），丢弃桶 {} | {}",
                        WRITER_QUEUE_CAPACITY, bucket_start, dropped.app.name
                    ),
                    Err(TrySendError::Disconnected(dropped)) => eprintln!(
                        "❌ [Writer] 落库线程已退出，丢弃桶 {} | {}",
                        bucket_start, dropped.app.name
                    ),
                }
            } else {
                println!(
                    "- 丢弃碎桶 {}ms | {} ({})",
                    duration_ms,
                    bucket_app.name,
                    if duration_ms < min_threshold {
                        "停留过短"
                    } else {
                        "无输入"
                    }
                );
            }

            bucket_start = close_ms;
            bucket_app = next_app;
        }
    });

    // ============ 键鼠监听 ============
    // 每次重新注册都创建全新按下态。累计位移与尚未落库的计数跨实例保留。
    let app_handle_input = app_handle.clone();
    let make_callback = move || {
        let counters_input = counters.clone();
        let app_handle_input = app_handle_input.clone();
        let paused = paused.clone();
        let travel_input = travel_input.clone();
        let mut pressed = Pressed::new();
        let mut cursor = CursorTravel::resume(&travel_input);
        move |input: InputEvent| {
            let (device, event) = match input {
                InputEvent::Input(device, event) => (device, event),
                #[cfg(target_os = "macos")]
                InputEvent::Gap => {
                    reset_input(&mut pressed, &mut cursor);
                    return;
                }
                #[cfg(target_os = "macos")]
                InputEvent::Repeat(device, key) => {
                    if let Some(state) = pressed.get_mut(&(device, PressIdentity::Keyboard(key))) {
                        state.last_seen = Instant::now();
                    }
                    return;
                }
                #[cfg(target_os = "windows")]
                InputEvent::DeviceRemoved(device) => {
                    forget_device(&mut pressed, device);
                    return;
                }
            };
            #[cfg(target_os = "linux")]
            let blocked = !platform::linux::accepts_input();
            #[cfg(any(windows, target_os = "macos"))]
            let blocked = !crate::input_status::TRACKING.accepts_input();
            #[cfg(not(any(windows, target_os = "macos", target_os = "linux")))]
            let blocked = false;
            if blocked || paused.load(Ordering::Relaxed) {
                reset_input(&mut pressed, &mut cursor);
                return;
            }
            if let EventType::MouseMove { x, y } = event {
                cursor.update(x, y, &travel_input);
                return;
            }
            let key_code = match &event {
                EventType::KeyPress(key) | EventType::KeyRelease(key) => {
                    crate::key_code::translate(key)
                }
                _ => None,
            };
            if INPUT_EVENT_STREAM_ENABLED.load(Ordering::Relaxed) {
                if let Some(payload) = input_event_payload(event, key_code) {
                    let _ = app_handle_input.emit("input-event", payload);
                }
            }
            handle_input_event(device, event, key_code, &counters_input, &mut pressed);
        }
    };

    #[cfg(any(windows, target_os = "macos"))]
    crate::input_supervisor::start(app_handle, move |control, notify| {
        #[cfg(windows)]
        return crate::raw_input_windows::listen(control, notify, make_callback())
            .map_err(|error| error.to_string());
        #[cfg(target_os = "macos")]
        crate::input_macos::listen(control, notify, make_callback())
    });

    #[cfg(not(any(windows, target_os = "macos")))]
    thread::spawn(move || {
        #[cfg(target_os = "linux")]
        if !platform::linux::native_x11() {
            return;
        }
        let result = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
            let mut callback = make_callback();
            listen(move |event| callback(InputEvent::Input(0, event.event_type)))
        }));
        #[cfg(target_os = "linux")]
        platform::linux::input_failed();
        let _ = app_handle.emit(
            "accessibility-permission",
            crate::commands::get_accessibility_status(),
        );
        eprintln!("Input listener stopped: {result:?}");
    });

    // ============ 前台 App 切换检测：平台原生事件 ============
    #[cfg(not(target_os = "linux"))]
    platform::spawn_switch_observer();

    // ============ 前台 App 切换检测：低频轮询兜底 ============
    #[cfg(not(target_os = "linux"))]
    thread::spawn(|| {
        let mut last_seen = platform::get_frontmost_app();
        loop {
            thread::sleep(Duration::from_millis(POLL_INTERVAL_MS));
            let cur = ForegroundSample::capture(platform::get_frontmost_app);
            if cur.app.bundle_id != last_seen.bundle_id {
                last_seen = cur.app.clone();
                platform::send_sample(cur);
            }
        }
    });

    println!("✅ 活动追踪已启动（事件驱动结算 + 平台原生通知 + {POLL_INTERVAL_MS}ms 轮询兜底）");
}

pub(crate) enum InputEvent {
    Input(usize, EventType),
    #[cfg(target_os = "macos")]
    Gap,
    #[cfg(target_os = "macos")]
    Repeat(usize, Key),
    #[cfg(target_os = "windows")]
    DeviceRemoved(usize),
}

type Pressed = HashMap<(usize, PressIdentity), PressState>;

#[cfg(any(target_os = "windows", test))]
fn forget_device(pressed: &mut Pressed, removed: usize) {
    pressed.retain(|(device, _), _| *device != removed);
}

fn mouse_number(button: Button, apple: bool, x11: bool) -> u16 {
    match button {
        Button::Left => 1,
        Button::Right => 2,
        Button::Middle => 3,
        Button::Unknown(number) if apple => u16::from(number) + 1,
        Button::Unknown(number @ 8..) if x11 => u16::from(number) - 4,
        Button::Unknown(number) => u16::from(number),
    }
}

fn button_number(button: Button) -> u16 {
    mouse_number(button, cfg!(target_os = "macos"), cfg!(target_os = "linux"))
}

fn input_event_payload(
    event: EventType,
    key_code: Option<&'static str>,
) -> Option<InputEventPayload> {
    let key_name = |key| {
        key_code
            .map(Cow::Borrowed)
            .unwrap_or_else(|| Cow::Owned(format!("{key:?}")))
    };
    let (event_type, code) = match event {
        EventType::KeyPress(key) => ("KeyPress", key_name(key)),
        EventType::KeyRelease(key) => ("KeyRelease", key_name(key)),
        EventType::ButtonPress(button) => (
            "ButtonPress",
            Cow::Owned(format!("Mouse{}", button_number(button))),
        ),
        EventType::ButtonRelease(button) => (
            "ButtonRelease",
            Cow::Owned(format!("Mouse{}", button_number(button))),
        ),
        _ => return None,
    };
    Some(InputEventPayload {
        event_type,
        code,
        mapped: key_code.is_some(),
    })
}

#[derive(Clone, Copy, PartialEq, Eq, Hash)]
enum PressIdentity {
    Keyboard(Key),
    Mouse(u16),
}

/// 一次「按下」的跟踪状态。`pressed_at` 是物理按下时刻（用于算长按时长），`last_seen`
/// 是该键最近一次事件时刻（press / auto-repeat 都刷新），用于兜底清掉卡死键。
struct PressState {
    pressed_at: Instant,
    last_seen: Instant,
}

/// 按下沿判定：返回 true 表示这是一次新的物理按下（应计数），false 表示自动重复
/// （同一次按下的后续补发，忽略）。无论返回什么，都会维护按下状态集合。
fn is_press_edge(pressed: &mut Pressed, id: (usize, PressIdentity), now: Instant) -> bool {
    if pressed.len() >= 64 {
        pressed.retain(|_, state| now.duration_since(state.last_seen) <= PRESS_STALE);
    }
    match pressed.entry(id) {
        Entry::Occupied(mut entry) => {
            let state = entry.get_mut();
            let stale = now.duration_since(state.last_seen) > PRESS_STALE;
            if stale {
                state.pressed_at = now;
            }
            state.last_seen = now;
            stale
        }
        Entry::Vacant(entry) => {
            entry.insert(PressState {
                pressed_at: now,
                last_seen: now,
            });
            true
        }
    }
}

/// 抬起处理：若该键仍在按下集合里，结算一次按住时长；按住超过阈值才计入长按统计。
fn on_release(
    pressed: &mut Pressed,
    id: (usize, PressIdentity),
    now: Instant,
    counters: &mut Counters,
) {
    if let Some(st) = pressed.remove(&id) {
        let hold_time = now.duration_since(st.pressed_at);
        if now.duration_since(st.last_seen) <= PRESS_STALE && hold_time >= LONG_PRESS_THRESHOLD {
            counters.long_press_count += 1;
            counters.long_press_duration_ms += hold_time.as_millis() as i64;
        }
    }
}

fn handle_input_event(
    device: usize,
    event: EventType,
    key_code: Option<&'static str>,
    counters: &Mutex<Counters>,
    pressed: &mut Pressed,
) {
    let mut data = counters.lock().unwrap_or_else(|e| e.into_inner());

    match event {
        EventType::KeyPress(key) => {
            if is_press_edge(
                pressed,
                (device, PressIdentity::Keyboard(key)),
                Instant::now(),
            ) {
                if let Some(code) = key_code {
                    *data.key_presses.entry(code).or_default() += 1;
                } else {
                    data.record_unmapped(key);
                }
            }
        }
        EventType::KeyRelease(key) => {
            on_release(
                pressed,
                (device, PressIdentity::Keyboard(key)),
                Instant::now(),
                &mut data,
            );
        }
        EventType::ButtonPress(button) => {
            let number = button_number(button);
            if is_press_edge(
                pressed,
                (device, PressIdentity::Mouse(number)),
                Instant::now(),
            ) {
                match number {
                    1 => data.left_clicks += 1,
                    2 => data.right_clicks += 1,
                    3 => data.middle_clicks += 1,
                    4 => data.mouse_back += 1,
                    5 => data.mouse_forward += 1,
                    _ => *data.extra_buttons.entry(number).or_default() += 1,
                }
            }
        }
        EventType::ButtonRelease(button) => {
            on_release(
                pressed,
                (device, PressIdentity::Mouse(button_number(button))),
                Instant::now(),
                &mut data,
            );
        }
        EventType::MouseMove { .. } => {}
        EventType::Wheel { delta_x, delta_y } => {
            data.scroll_amount += delta_x.unsigned_abs() as f64 + delta_y.unsigned_abs() as f64;
        }
    }
}

/// Writer 线程主循环：从 channel 攒批（够 WRITER_BATCH_SIZE 条或超过
/// WRITER_FLUSH_INTERVAL_MS 未提交）后单事务批量落库。
/// 这是落库耗时与采样循环彻底解耦的关键：settler 线程只做 `try_send`，
/// 真正的磁盘 IO 全部发生在这里，慢也不会拖累桶的墙钟时长。
fn run_writer_thread(db_path: std::path::PathBuf, rx: std::sync::mpsc::Receiver<PendingBucket>) {
    let conn = match open_connection(&db_path) {
        Ok(c) => c,
        Err(e) => {
            eprintln!("❌ [Writer] 无法打开数据库连接: {:?}", e);
            return;
        }
    };
    let mut batch: Vec<PendingBucket> = Vec::with_capacity(WRITER_BATCH_SIZE);

    loop {
        let flush_deadline = Duration::from_millis(WRITER_FLUSH_INTERVAL_MS);
        match rx.recv_timeout(flush_deadline) {
            Ok(pending) => {
                batch.push(pending);
                if batch.len() >= WRITER_BATCH_SIZE {
                    flush_batch(&conn, &mut batch, thread::sleep);
                }
            }
            Err(RecvTimeoutError::Timeout) => {
                if !batch.is_empty() {
                    flush_batch(&conn, &mut batch, thread::sleep);
                }
                flush_unmapped(&conn);
            }
            Err(RecvTimeoutError::Disconnected) => {
                if !batch.is_empty() {
                    flush_batch(&conn, &mut batch, thread::sleep);
                }
                flush_unmapped(&conn);
                println!("[Writer] 采样端已关闭，writer 线程退出");
                return;
            }
        }
    }
}

fn flush_batch(conn: &Connection, batch: &mut Vec<PendingBucket>, mut wait: impl FnMut(Duration)) {
    let flush_start = now_ms();
    let batch_len = batch.len();

    let mut result = persist_batch(conn, batch);
    for delay_ms in WRITER_RETRY_DELAYS_MS {
        let Err(error) = &result else {
            break;
        };
        if !matches!(
            error.sqlite_error_code(),
            Some(ErrorCode::DatabaseBusy | ErrorCode::DatabaseLocked)
        ) {
            break;
        }
        eprintln!(
            "⚠️ [Writer] 保留 {} 条待写桶，{}ms 后重试: {}",
            batch_len, delay_ms, error
        );
        wait(Duration::from_millis(delay_ms));
        result = persist_batch(conn, batch);
    }

    if let Err(e) = result {
        eprintln!("❌ [Writer] 批量落库失败（{} 条丢失）: {:?}", batch_len, e);
    } else {
        let elapsed = now_ms() - flush_start;
        println!(
            "[Writer] 批量落库完成 | {} 条 | 耗时 {}ms",
            batch_len, elapsed
        );

        // 通知分类引擎增量检查新应用和可能变化的应用名。
        crate::app_classify::engine::note_apps_seen(
            batch
                .iter()
                .map(|bucket| (bucket.app.bundle_id.as_str(), bucket.app.name.as_str())),
        );
    }
    batch.clear();
}

fn persist_batch(conn: &Connection, batch: &[PendingBucket]) -> rusqlite::Result<()> {
    let tx = Transaction::new_unchecked(conn, TransactionBehavior::Immediate)?;

    for pending in batch {
        let thread_id = std::thread::current().id();
        let extra = &pending.data.extra_buttons;
        let extra_json = if extra.is_empty() {
            None
        } else {
            Some(
                serde_json::to_string(extra)
                    .map_err(|error| rusqlite::Error::ToSqlConversionFailure(Box::new(error)))?,
            )
        };
        let rows_affected = tx.execute(
            "INSERT OR IGNORE INTO activity_buckets
            (bucket_start, duration_ms, app_name, app_bundle_id,
             key_total, mouse_left, mouse_right, mouse_middle,
             mouse_back, mouse_forward,
             mouse_move_dist, scroll_dist,
             long_press_count, long_press_duration_ms, mouse_extra, mouse_extra_buttons, input_available)
            VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17)",
            rusqlite::params![
                pending.bucket_start,
                pending.duration_ms,
                pending.app.name,
                pending.app.bundle_id,
                pending.data.key_total(),
                pending.data.left_clicks,
                pending.data.right_clicks,
                pending.data.middle_clicks,
                pending.data.mouse_back,
                pending.data.mouse_forward,
                pending.data.mouse_distance as i64,
                pending.data.scroll_amount as i64,
                pending.data.long_press_count,
                pending.data.long_press_duration_ms,
                extra.values().sum::<u32>(),
                extra_json,
                pending.input_available,
            ],
        )?;

        if rows_affected == 0 {
            // 唯一索引拦下了重复桶——这是取证的唯一线索来源，不能静默吞掉。
            eprintln!(
                "⚠️ [DB] 重复桶被忽略 | bucket_start={} duration_ms={} app={} key_total={} source={} thread={:?}",
                pending.bucket_start, pending.duration_ms, pending.app.name,
                pending.data.key_total(), pending.source, thread_id
            );
            continue;
        }

        let bucket_id = tx.last_insert_rowid();

        if !pending.data.key_presses.is_empty() {
            let mut stmt = tx.prepare(
                "INSERT INTO key_details (bucket_id, key_code, count) VALUES (?1, ?2, ?3)",
            )?;
            for (key_code, count) in &pending.data.key_presses {
                stmt.execute(rusqlite::params![bucket_id, key_code, count])?;
            }
        }
    }

    tx.commit()
}

/// Heartbeat 线程：每 60 秒写入一条心跳记录，证明 Snoop 在运行。
/// 暂停状态不写心跳（暂停期间视为"未采集"）。
fn run_heartbeat_thread(db_path: std::path::PathBuf, paused: Arc<AtomicBool>) {
    let conn = match open_connection(&db_path) {
        Ok(c) => c,
        Err(e) => {
            eprintln!("❌ [Heartbeat] 无法打开数据库连接: {:?}", e);
            return;
        }
    };
    println!(
        "✅ [Heartbeat] 心跳线程启动，间隔 {}ms",
        HEARTBEAT_INTERVAL_MS
    );

    loop {
        thread::sleep(Duration::from_millis(HEARTBEAT_INTERVAL_MS));

        #[cfg(target_os = "linux")]
        if !platform::linux::has_focus() {
            continue;
        }

        if paused.load(Ordering::Relaxed) {
            // 暂停期间不写心跳
            continue;
        }

        let ts = now_ms();
        if let Err(e) = conn.execute("INSERT INTO heartbeats (timestamp) VALUES (?1)", [ts]) {
            eprintln!("❌ [Heartbeat] 写入失败 @ {}: {:?}", ts, e);
        }
    }
}

/// 清理心跳记录：仅保留最近 N 天（与活动桶清理策略一致）。
/// 该函数由 commands.rs 中的清理命令统一调用。
#[allow(dead_code)]
pub fn cleanup_old_heartbeats(conn: &Connection, keep_days: i64) -> rusqlite::Result<()> {
    let cutoff_ms = now_ms() - keep_days * 24 * 60 * 60 * 1000;
    let deleted = conn.execute("DELETE FROM heartbeats WHERE timestamp < ?1", [cutoff_ms])?;
    if deleted > 0 {
        println!("✓ 清理心跳记录：删除 {} 条", deleted);
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::Path;

    #[test]
    fn first_bucket_gates_counts_and_filters_queued_or_delayed_switches() {
        use crate::input_status::{Phase, Tracking};
        use std::sync::Barrier;
        let sample = |id: &str| {
            ForegroundSample::capture(|| FrontmostApp {
                name: id.into(),
                bundle_id: id.into(),
            })
        };
        for registered in [true, false] {
            let tracking = Tracking::default();
            let (tx, rx) = channel();
            let before_snapshot = Barrier::new(2);
            let counters = Mutex::new(Counters::default());
            let mut pressed = Pressed::new();
            let mut press = || {
                if tracking.accepts_input() {
                    handle_input_event(
                        1,
                        EventType::KeyPress(Key::KeyA),
                        Some("KeyA"),
                        &counters,
                        &mut pressed,
                    );
                }
            };
            let (first, start) = thread::scope(|scope| {
                let startup = scope.spawn(|| {
                    tracking.begin(
                        if registered {
                            Duration::from_secs(2)
                        } else {
                            Duration::ZERO
                        },
                        || {
                            before_snapshot.wait();
                            sample("startup")
                        },
                        || {
                            assert!(!tracking.accepts_input());
                            100
                        },
                    )
                });
                tx.send(sample("old")).unwrap();
                tx.send(sample("older")).unwrap();
                let delayed = sample("delayed");
                if registered {
                    tracking.transition(Phase::Running);
                }
                press();
                assert_eq!(counters.lock().unwrap().key_total(), 0);
                before_snapshot.wait();
                let result = startup.join().unwrap();
                if !registered {
                    tracking.transition(Phase::Running);
                }
                press();
                tx.send(sample("first")).unwrap();
                tx.send(delayed).unwrap();
                tx.send(sample("stable")).unwrap();
                result
            });
            assert_eq!(start, 100);
            assert_eq!(first.app.name, "startup");
            assert_eq!(counters.lock().unwrap().key_total(), 1);
            assert_eq!(tracking.close_bucket(), registered);
            let mut sequence = first.sequence;
            for expected in ["first", "stable"] {
                assert_eq!(
                    next_switch(&rx, &mut sequence, Duration::ZERO)
                        .unwrap()
                        .name,
                    expected
                );
            }
        }
    }

    #[test]
    fn press_edges_count_long_holds_and_discard_stale_presses() {
        let mut pressed = HashMap::new();
        let mut counters = Counters::default();
        let now = Instant::now();
        let key = (1, PressIdentity::Keyboard(Key::KeyA));
        let button = (2, PressIdentity::Mouse(4));

        assert!(is_press_edge(&mut pressed, key, now));
        assert!(is_press_edge(&mut pressed, button, now));
        assert!(!is_press_edge(
            &mut pressed,
            key,
            now + Duration::from_millis(200)
        ));
        on_release(
            &mut pressed,
            key,
            now + Duration::from_millis(800),
            &mut counters,
        );
        on_release(
            &mut pressed,
            button,
            now + PRESS_STALE + Duration::from_millis(1),
            &mut counters,
        );
        assert_eq!(counters.long_press_count, 1);
        assert_eq!(counters.long_press_duration_ms, 800);
        assert!(is_press_edge(
            &mut pressed,
            key,
            now + Duration::from_secs(31)
        ));
    }

    #[test]
    fn clearing_unmapped_keys_discards_the_unsettled_counts() {
        let mut counts = Counters::default();
        counts.record_unmapped(Key::Unknown(901));
        clear_unmapped_memory();
        counts.merge_unmapped();
        assert!(unmapped_map().lock().unwrap().is_empty());
        counts.record_unmapped(Key::Unknown(902));
        counts.merge_unmapped();
        assert_eq!(unmapped_map().lock().unwrap().get("Unknown(902)"), Some(&1));
        clear_unmapped_memory();
    }

    #[test]
    fn simultaneous_devices_repeat_release_and_disconnect_independently() {
        let counters = Mutex::new(Counters::default());
        let mut pressed = Pressed::new();
        for device in [1, 1, 2, 2] {
            handle_input_event(
                device,
                EventType::KeyPress(Key::KeyQ),
                Some("KeyQ"),
                &counters,
                &mut pressed,
            );
            handle_input_event(
                device,
                EventType::ButtonPress(Button::Left),
                None,
                &counters,
                &mut pressed,
            );
        }
        assert_eq!(pressed.len(), 4);
        forget_device(&mut pressed, 1);
        assert_eq!(pressed.len(), 2);
        for device in [1, 2] {
            handle_input_event(
                device,
                EventType::KeyPress(Key::KeyQ),
                Some("KeyQ"),
                &counters,
                &mut pressed,
            );
            handle_input_event(
                device,
                EventType::ButtonPress(Button::Left),
                None,
                &counters,
                &mut pressed,
            );
            handle_input_event(
                device,
                EventType::KeyRelease(Key::KeyQ),
                Some("KeyQ"),
                &counters,
                &mut pressed,
            );
            handle_input_event(
                device,
                EventType::ButtonRelease(Button::Left),
                None,
                &counters,
                &mut pressed,
            );
        }
        assert!(pressed.is_empty());
        let counts = counters.into_inner().unwrap();
        assert_eq!((counts.key_total(), counts.left_clicks), (3, 3));
    }

    #[test]
    fn recovery_preserves_totals_without_false_holds_or_cursor_jumps() {
        let travel = AtomicU64::new(0);
        let mut cursor = CursorTravel::default();
        let mut pressed = Pressed::new();
        let mut counts = Counters {
            left_clicks: 1,
            ..Default::default()
        };
        let key = (1, PressIdentity::Keyboard(Key::KeyA));
        let now = Instant::now();
        assert!(is_press_edge(&mut pressed, key, now));
        cursor.update(0., 0., &travel);
        cursor.update(3., 4., &travel);
        reset_input(&mut pressed, &mut cursor);
        on_release(&mut pressed, key, now + Duration::from_secs(1), &mut counts);
        assert_eq!(counts.long_press_count, 0);
        assert_eq!(counts.left_clicks, 1);
        assert!(is_press_edge(&mut pressed, key, now));
        cursor.update(500., 600., &travel);
        assert_eq!(cursor.pixels, 7.);
        let mut restarted = CursorTravel::resume(&travel);
        restarted.update(0., 0., &travel);
        restarted.update(2., 0., &travel);
        assert_eq!(restarted.pixels, 9.);
    }

    #[test]
    fn cursor_counts_from_origin_and_skips_duplicate_coordinates() {
        let distance = AtomicU64::new(0);
        let mut cursor = CursorTravel::default();
        for (x, y) in [(2.0, 3.0), (0.0, 0.0), (0.0, 0.0), (-3.0, 5.0)] {
            cursor.update(x, y, &distance);
        }
        assert_eq!(f64::from_bits(distance.load(Ordering::Relaxed)), 13.0);
    }

    #[test]
    fn button_numbers_preserve_distinct_side_and_extended_buttons() {
        for number in 4..=20 {
            assert_eq!(
                mouse_number(Button::Unknown(number), false, false),
                u16::from(number)
            );
            assert_eq!(
                mouse_number(Button::Unknown(number - 1), true, false),
                u16::from(number)
            );
            assert_eq!(
                mouse_number(Button::Unknown(number + 4), false, true),
                u16::from(number)
            );
        }
    }

    #[test]
    fn extended_mouse_only_bucket_is_active_and_round_trips() {
        let path = Path::new("file:snoop-extra-buttons?mode=memory&cache=shared");
        let connection = open_connection(path).unwrap();
        connection
            .execute_batch(
                "CREATE TABLE app_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
             INSERT INTO app_meta VALUES ('key_codes_migrated', '1');",
            )
            .unwrap();
        crate::db::Database::new(path.to_path_buf())
            .unwrap()
            .init_schema()
            .unwrap();
        let counters = Mutex::new(Counters::default());
        let mut pressed = Pressed::new();
        for number in [6, 11, 6] {
            let button = Button::Unknown(if cfg!(target_os = "macos") {
                number - 1
            } else if cfg!(target_os = "linux") {
                number + 4
            } else {
                number
            });
            for event in [
                EventType::ButtonPress(button),
                EventType::ButtonPress(button),
                EventType::ButtonRelease(button),
            ] {
                handle_input_event(3, event, None, &counters, &mut pressed);
            }
        }
        let data = counters.into_inner().unwrap();
        assert!(data.has_any_activity());
        let buckets = [PendingBucket {
            bucket_start: 1000,
            duration_ms: 300,
            app: FrontmostApp::unknown(),
            data,
            input_available: true,
            source: "test",
        }];
        persist_batch(&connection, &buckets).unwrap();
        let sql = format!(
            "SELECT mouse_extra, mouse_extra_buttons, key_total FROM activity_buckets WHERE {}",
            crate::db::ACTIVE_PREDICATE,
        );
        let result: (i64, String, i64) = connection
            .query_row(&sql, [], |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)))
            .unwrap();
        assert_eq!(result, (3, r#"{"6":2,"11":1}"#.to_owned(), 0));
    }

    #[test]
    fn flush_batch_retries_lock_conflicts_without_losing_buckets() {
        let path = Path::new("file:snoop-flush-batch-retry?mode=memory&cache=shared");
        let mut blocker = open_connection(path).unwrap();
        // 使用共享内存库，跳过迁移备份，避免测试写出本地文件。
        blocker
            .execute_batch(
                "CREATE TABLE app_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
             INSERT INTO app_meta VALUES ('key_codes_migrated', '1');",
            )
            .unwrap();
        crate::db::Database::new(path.to_path_buf())
            .unwrap()
            .init_schema()
            .unwrap();
        let writer = open_connection(path).unwrap();
        writer.busy_timeout(Duration::ZERO).unwrap();
        let mut lock = Some(
            blocker
                .transaction_with_behavior(TransactionBehavior::Immediate)
                .unwrap(),
        );

        let mut batch: Vec<_> = [1000, 2000]
            .into_iter()
            .map(|bucket_start| PendingBucket {
                bucket_start,
                duration_ms: 1000,
                app: FrontmostApp::unknown(),
                data: Counters {
                    key_presses: HashMap::from([("KeyA", 3)]),
                    ..Default::default()
                },
                input_available: true,
                source: "test",
            })
            .collect();
        let mut waits = Vec::new();
        flush_batch(&writer, &mut batch, |delay| {
            waits.push(delay);
            if waits.len() == 2 {
                lock.take().unwrap().rollback().unwrap();
            }
        });

        assert_eq!(
            waits,
            [Duration::from_millis(100), Duration::from_millis(200)]
        );
        assert!(batch.is_empty());
        let saved: (i64, i64) = writer
            .query_row(
                "SELECT COUNT(*), SUM(k.count) FROM activity_buckets b
             JOIN key_details k ON k.bucket_id = b.id WHERE k.key_code = 'KeyA'",
                [],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .unwrap();
        assert_eq!(saved, (2, 6));
    }

    #[test]
    fn should_ignore_app_filters_locked_and_unknown_placeholders_only() {
        let rules: Vec<String> = Vec::new();
        assert!(should_ignore_app(&rules, &FrontmostApp::locked()));
        assert!(should_ignore_app(&rules, &FrontmostApp::unknown()));

        let unbundled_named = FrontmostApp {
            name: "CustomTool".to_string(),
            bundle_id: "unknown.bundle.id".to_string(),
        };
        assert_eq!(should_ignore_app(&rules, &unbundled_named), cfg!(target_os = "linux"));

        let normal = FrontmostApp {
            name: "Code".to_string(),
            bundle_id: r"C:\Program Files\Microsoft VS Code\Code.exe".to_string(),
        };
        assert!(!should_ignore_app(&rules, &normal));
    }
}

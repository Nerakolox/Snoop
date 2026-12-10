#[cfg(not(target_os = "windows"))]
use rdev::listen;
use rdev::{Button, Event, EventType, Key};
use rusqlite::{Connection, ErrorCode, Transaction, TransactionBehavior};
use std::borrow::Cow;
use std::collections::hash_map::Entry;
use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{channel, sync_channel, RecvTimeoutError, TrySendError};
use std::sync::{Arc, Mutex, OnceLock};
use std::thread;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use tauri::Emitter;

use crate::db::open_connection;
use crate::platform::{self, FrontmostApp};

#[derive(Clone, serde::Serialize)]
struct InputEventPayload {
    event_type: &'static str,
    code: Cow<'static, str>,
}

static INPUT_EVENT_STREAM_ENABLED: AtomicBool = AtomicBool::new(false);

pub(crate) fn set_input_event_stream(enabled: bool) {
    INPUT_EVENT_STREAM_ENABLED.store(enabled, Ordering::Relaxed);
}

/// 键鼠采集的可用性状态，通过 `accessibility-permission` 事件推给前端。
/// `reason`：`untrusted`=未授权 / `granted`=已授权 / `listener_stopped`=监听意外返回 / `listener_error`=监听报错。
#[derive(Clone, serde::Serialize)]
struct AccessibilityPayload {
    granted: bool,
    reason: &'static str,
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
    source: &'static str,
}

#[derive(Debug, Clone, Default)]
struct Counters {
    key_presses: HashMap<&'static str, u32>,
    left_clicks: u32,
    right_clicks: u32,
    middle_clicks: u32,
    mouse_back: u32,
    mouse_forward: u32,
    mouse_distance: f64,
    scroll_amount: f64,
    // 长按独立统计：与 key_presses / 鼠标点击次数分开存储，不混入总按键数。
    long_press_count: u32,
    long_press_duration_ms: i64,
    last_mouse_x: f64,
    last_mouse_y: f64,
}

impl Counters {
    fn reset_activity(&mut self) {
        self.key_presses.clear();
        self.left_clicks = 0;
        self.right_clicks = 0;
        self.middle_clicks = 0;
        self.mouse_back = 0;
        self.mouse_forward = 0;
        self.mouse_distance = 0.0;
        self.scroll_amount = 0.0;
        self.long_press_count = 0;
        self.long_press_duration_ms = 0;
        // 保留 last_mouse_x/y 用于下一个桶的距离计算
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
            || self.mouse_distance > 0.0
            || self.scroll_amount > 0.0
    }
}

fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as i64
}

/// 未映射按键的全局累计（raw 值 → 次数）。输入线程累加，writer 线程定期
/// drain 落库到 `unmapped_keys` 表。raw 值是 `format!("{:?}", key)` 的
/// 平台原始键名（如 "VolumeUp"、"Unknown(179)"）。
static UNMAPPED: OnceLock<Mutex<HashMap<String, u64>>> = OnceLock::new();

fn unmapped_map() -> &'static Mutex<HashMap<String, u64>> {
    UNMAPPED.get_or_init(|| Mutex::new(HashMap::new()))
}

/// 清空未映射按键的内存累计（供清空命令调用，与 DB 清空保持一致）。
pub fn clear_unmapped_memory() {
    unmapped_map().lock().unwrap().clear();
}

/// 把内存里的未映射累计 drain 出来、累加进 `unmapped_keys` 表。
/// 只在 writer 线程调用，避免与采样循环竞争同一个连接。
fn flush_unmapped(conn: &Connection) {
    let drained = {
        let mut guard = unmapped_map().lock().unwrap();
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
    println!("[Writer] 未映射按键已落库 | 耗时 {}ms", now_ms() - flush_start);
}

pub fn start_activity_tracking(
    db_path: std::path::PathBuf,
    app_handle: tauri::AppHandle,
    paused: Arc<AtomicBool>,
    ignore_list: Arc<Mutex<Vec<String>>>,
) {
    let counters = Arc::new(Mutex::new(Counters::default()));
    let (tx, rx) = channel::<FrontmostApp>();

    // 全局 sender：供平台切换回调 & 轮询线程使用
    platform::set_switch_sender(tx);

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
        let mut bucket_start = now_ms();
        let mut bucket_app = platform::get_frontmost_app();
        println!(
            "✅ 起始桶: {} ({}) @ {}",
            bucket_app.name, bucket_app.bundle_id, bucket_start
        );

        loop {
            let elapsed = now_ms() - bucket_start;
            let remaining = (MAX_BUCKET_MS - elapsed).max(0) as u64;

            let candidate_app = match rx.recv_timeout(Duration::from_millis(remaining)) {
                Ok(app) => {
                    if app.bundle_id == bucket_app.bundle_id {
                        // 同一个 App 的重复通知，忽略并继续等
                        continue;
                    }
                    app
                }
                Err(RecvTimeoutError::Timeout) => platform::get_frontmost_app(),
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
            let next_app = if candidate_is_same_app {
                candidate_app
            } else {
                // 稳定性窗口：等待 APP_SWITCH_STABILITY_MS，看新 App 是否稳定
                let stability_check =
                    rx.recv_timeout(Duration::from_millis(APP_SWITCH_STABILITY_MS as u64));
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
            let raw_duration_ms = (close_ms - bucket_start).max(0);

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

            // 快照并重置
            let snapshot = {
                let mut c = counters_settler.lock().unwrap();
                let snap = c.clone();
                c.reset_activity();
                snap
            };

            // explorer.exe 需要更长停留时间才记录（区分 Alt+Tab 浮层和真正使用文件管理器）
            let min_threshold = if bucket_app.bundle_id.to_lowercase().contains("explorer.exe") {
                MIN_KEEP_EXPLORER_MS
            } else {
                MIN_KEEP_MS
            };

            let is_paused = paused_settler.load(Ordering::Relaxed);
            let is_ignored = ignore_settler.lock().unwrap().iter().any(|id| {
                id == &bucket_app.bundle_id || id == &bucket_app.name
            });
            let should_write = !is_paused
                && !is_ignored
                && (duration_ms >= min_threshold || snapshot.has_any_activity());

            if should_write {
                // 根据 next_app 判断来源：如果与 candidate_app 相同，说明是超时；否则是切换
                let source: &'static str = if next_app.bundle_id == candidate_bundle_id {
                    "switch"
                } else {
                    "timeout"
                };

                // 采样循环不落库，只把数据丢给 writer 线程，保持零阻塞。
                let send_result = write_tx.try_send(PendingBucket {
                    bucket_start,
                    duration_ms,
                    app: bucket_app.clone(),
                    data: snapshot.clone(),
                    source,
                });
                match send_result {
                    Ok(()) => println!(
                        "✓ 桶 {}ms | {} | 键:{} 鼠:L{}/R{}/M{}/B{}/F{} 移:{:.0}px 滚:{:.0} | 已排队待落库",
                        duration_ms,
                        bucket_app.name,
                        snapshot.key_total(),
                        snapshot.left_clicks,
                        snapshot.right_clicks,
                        snapshot.middle_clicks,
                        snapshot.mouse_back,
                        snapshot.mouse_forward,
                        snapshot.mouse_distance,
                        snapshot.scroll_amount
                    ),
                    Err(TrySendError::Full(_)) => eprintln!(
                        "❌ [Writer] 待写队列已满（上限 {} 条），丢弃桶 {} | {}",
                        WRITER_QUEUE_CAPACITY, bucket_start, bucket_app.name
                    ),
                    Err(TrySendError::Disconnected(_)) => eprintln!(
                        "❌ [Writer] 落库线程已退出，丢弃桶 {} | {}",
                        bucket_start, bucket_app.name
                    ),
                }
            } else {
                println!(
                    "- 丢弃碎桶 {}ms | {} ({})",
                    duration_ms, bucket_app.name,
                    if duration_ms < min_threshold { "停留过短" } else { "无输入" }
                );
            }

            bucket_start = close_ms;
            bucket_app = next_app;
        }
    });

    // ============ 键鼠监听 ============
    // Windows 走 Raw Input(WM_INPUT):不受 low-level hook 拦截影响,
    // EAC / 小蓝熊 / 反宏工具都挡不住。其它平台继续用 rdev。
    let counters_input = Arc::clone(&counters);
    let app_handle_input = app_handle.clone();
    let app_handle_notify = app_handle_input.clone();
    thread::spawn(move || {
        println!("🎹 输入监听线程启动");

        // macOS：启动监听前先查辅助功能权限。未授权则通知前端显示常驻横幅，
        // 之后每 30s 重检，授权后自动继续启动监听（无需重启应用）。
        #[cfg(target_os = "macos")]
        {
            let mut reported_denied = false;
            loop {
                if crate::platform::is_accessibility_trusted() {
                    if reported_denied {
                        let _ = app_handle_notify.emit(
                            "accessibility-permission",
                            AccessibilityPayload {
                                granted: true,
                                reason: "granted",
                            },
                        );
                    }
                    break;
                }
                if !reported_denied {
                    let _ = app_handle_notify.emit(
                        "accessibility-permission",
                        AccessibilityPayload {
                            granted: false,
                            reason: "untrusted",
                        },
                    );
                    reported_denied = true;
                }
                thread::sleep(Duration::from_secs(30));
            }
        }

        // 按下状态集合：以物理键码为身份，跨事件维护「按下沿 / 自动重复」判定。
        // 只在输入线程内被回调访问，无需加锁；30s 无事件兜底清卡死键（见 handle_input_event）。
        let mut pressed = HashMap::new();

        let callback = move |event: Event| {
            let key_code = match &event.event_type {
                EventType::KeyPress(key) | EventType::KeyRelease(key) => {
                    crate::key_code::translate(key)
                }
                _ => None,
            };
            if INPUT_EVENT_STREAM_ENABLED.load(Ordering::Relaxed) {
                if let Some(payload) = input_event_payload(event.event_type, key_code) {
                    let _ = app_handle_input.emit("input-event", payload);
                }
            }
            handle_input_event(event.event_type, key_code, &counters_input, &mut pressed);
        };

        #[cfg(target_os = "windows")]
        let result = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
            crate::raw_input_windows::listen(callback).map_err(|e| format!("{e:?}"))
        }));

        #[cfg(not(target_os = "windows"))]
        let result = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
            listen(callback).map_err(|e| format!("{:?}", e))
        }));

        // listen 意外返回：上报 UI 但不自动重试（正常情况它应永不返回）。
        match result {
            Ok(Ok(())) => {
                eprintln!("⚠️ 输入监听意外返回（正常应永不返回）");
                let _ = app_handle_notify.emit(
                    "accessibility-permission",
                    AccessibilityPayload {
                        granted: false,
                        reason: "listener_stopped",
                    },
                );
            }
            Ok(Err(e)) => {
                eprintln!("❌ 输入监听错误: {}", e);
                let _ = app_handle_notify.emit(
                    "accessibility-permission",
                    AccessibilityPayload {
                        granted: false,
                        reason: "listener_error",
                    },
                );
            }
            Err(p) => eprintln!("❌ 输入监听线程 panic: {:?}", p),
        }
    });

    // ============ 前台 App 切换检测：平台原生事件 ============
    platform::spawn_switch_observer();

    // ============ 前台 App 切换检测：低频轮询兜底 ============
    thread::spawn(|| {
        let mut last_seen = platform::get_frontmost_app();
        loop {
            thread::sleep(Duration::from_millis(POLL_INTERVAL_MS));
            let cur = platform::get_frontmost_app();
            if cur.bundle_id != last_seen.bundle_id {
                last_seen = cur.clone();
                platform::send_switch(cur);
            }
        }
    });

    println!("✅ 活动追踪已启动（事件驱动结算 + 平台原生通知 + {POLL_INTERVAL_MS}ms 轮询兜底）");
}

/// 调试页收到 W3C code 或未映射键的原始值。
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
        EventType::ButtonPress(button) => ("ButtonPress", Cow::Owned(format!("{button:?}"))),
        EventType::ButtonRelease(button) => ("ButtonRelease", Cow::Owned(format!("{button:?}"))),
        _ => return None,
    };
    Some(InputEventPayload { event_type, code })
}

#[derive(Clone, Copy, PartialEq, Eq, Hash)]
enum PressIdentity {
    MappedKey(&'static str),
    UnmappedKey(Key),
    LeftButton,
    RightButton,
    MiddleButton,
    OtherButton(u8),
}

impl PressIdentity {
    fn keyboard(key: Key, code: Option<&'static str>) -> Self {
        code.map_or(Self::UnmappedKey(key), Self::MappedKey)
    }

    fn mouse(button: Button) -> Self {
        match button {
            Button::Left => Self::LeftButton,
            Button::Right => Self::RightButton,
            Button::Middle => Self::MiddleButton,
            Button::Unknown(code) => Self::OtherButton(code),
        }
    }
}

/// 一次「按下」的跟踪状态。`pressed_at` 是物理按下时刻（用于算长按时长），`last_seen`
/// 是该键最近一次事件时刻（press / auto-repeat 都刷新），用于兜底清掉卡死键。
struct PressState {
    pressed_at: Instant,
    last_seen: Instant,
}

/// 按下沿判定：返回 true 表示这是一次新的物理按下（应计数），false 表示自动重复
/// （同一次按下的后续补发，忽略）。无论返回什么，都会维护按下状态集合。
fn is_press_edge(
    pressed: &mut HashMap<PressIdentity, PressState>,
    id: PressIdentity,
    now: Instant,
) -> bool {
    // 只在按下事件清扫。抬起时单独验证对应键，鼠标移动与滚轮无需访问集合。
    pressed.retain(|_, state| now.duration_since(state.last_seen) <= PRESS_STALE);
    match pressed.entry(id) {
        Entry::Occupied(mut entry) => {
            entry.get_mut().last_seen = now;
            false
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
    pressed: &mut HashMap<PressIdentity, PressState>,
    id: PressIdentity,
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
    event: EventType,
    key_code: Option<&'static str>,
    counters: &Mutex<Counters>,
    pressed: &mut HashMap<PressIdentity, PressState>,
) {
    let mut data = counters.lock().unwrap();

    match event {
        EventType::KeyPress(key) => {
            if is_press_edge(
                pressed,
                PressIdentity::keyboard(key, key_code),
                Instant::now(),
            ) {
                if let Some(code) = key_code {
                    // 调试日志：打印每个新 code（首次出现时）
                    let count = data.key_presses.entry(code).or_default();
                    if *count == 0 {
                        println!("🔑 新键码: {}", code);
                    }
                    *count += 1;
                } else {
                    // 未映射键只在按下沿转成原始名称，同样过滤系统自动重复。
                    let raw = format!("{key:?}");
                    let mut m = unmapped_map().lock().unwrap();
                    if !m.contains_key(&raw) {
                        println!("⚠️ 未映射键（不计入配列）: {}", raw);
                    }
                    *m.entry(raw).or_insert(0) += 1;
                }
            }
        }
        EventType::KeyRelease(key) => {
            on_release(
                pressed,
                PressIdentity::keyboard(key, key_code),
                Instant::now(),
                &mut data,
            );
        }
        EventType::ButtonPress(button) => {
            if is_press_edge(pressed, PressIdentity::mouse(button), Instant::now()) {
                match button {
                    Button::Left => data.left_clicks += 1,
                    Button::Right => data.right_clicks += 1,
                    Button::Middle => data.middle_clicks += 1,
                    Button::Unknown(code) => {
                        // Windows: 侧键通常是 Unknown(1) = 后退, Unknown(2) = 前进
                        // macOS/Linux 可能有不同编号，这里统一处理 1/2
                        match code {
                            1 => {
                                data.mouse_back += 1;
                                println!("🖱️ 鼠标后退键 (Unknown(1))");
                            }
                            2 => {
                                data.mouse_forward += 1;
                                println!("🖱️ 鼠标前进键 (Unknown(2))");
                            }
                            _ => {
                                // 其他未知按键也记录一下，方便调试
                                println!("🖱️ 未知鼠标按键: Unknown({})", code);
                            }
                        }
                    }
                }
            }
        }
        EventType::ButtonRelease(button) => {
            on_release(
                pressed,
                PressIdentity::mouse(button),
                Instant::now(),
                &mut data,
            );
        }
        EventType::MouseMove { x, y } => {
            if data.last_mouse_x != 0.0 || data.last_mouse_y != 0.0 {
                let dx = (x - data.last_mouse_x).abs();
                let dy = (y - data.last_mouse_y).abs();
                data.mouse_distance += dx + dy;
            }
            data.last_mouse_x = x;
            data.last_mouse_y = y;
        }
        EventType::Wheel { delta_x, delta_y } => {
            data.scroll_amount += delta_x.abs() as f64 + delta_y.abs() as f64;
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
        println!("[Writer] 批量落库完成 | {} 条 | 耗时 {}ms", batch_len, elapsed);

        // 通知分类引擎：这批 app 已出现。若其中有新 app，引擎会把待分类队列
        // 标脏，供后台轮询在下一个周期重算计数（这里只做内存 set 判重，不查库）。
        let ids: Vec<String> = batch.iter().map(|b| b.app.bundle_id.clone()).collect();
        crate::app_classify::engine::note_apps_seen(&ids);
    }
    batch.clear();
}

fn persist_batch(conn: &Connection, batch: &[PendingBucket]) -> rusqlite::Result<()> {
    let tx = Transaction::new_unchecked(conn, TransactionBehavior::Immediate)?;

    for pending in batch {
        let thread_id = std::thread::current().id();
        eprintln!(
            "[DB] flush | source={} thread={:?} bucket_start={} duration_ms={} app={} key_total={}",
            pending.source, thread_id, pending.bucket_start, pending.duration_ms,
            pending.app.name, pending.data.key_total()
        );

        let rows_affected = tx.execute(
            "INSERT OR IGNORE INTO activity_buckets
            (bucket_start, duration_ms, app_name, app_bundle_id,
             key_total, mouse_left, mouse_right, mouse_middle,
             mouse_back, mouse_forward,
             mouse_move_dist, scroll_dist,
             long_press_count, long_press_duration_ms)
            VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14)",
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
    println!("✅ [Heartbeat] 心跳线程启动，间隔 {}ms", HEARTBEAT_INTERVAL_MS);

    loop {
        thread::sleep(Duration::from_millis(HEARTBEAT_INTERVAL_MS));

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
    fn press_edges_count_long_holds_and_discard_stale_presses() {
        let mut pressed = HashMap::new();
        let mut counters = Counters::default();
        let now = Instant::now();
        let key = PressIdentity::keyboard(Key::KeyA, Some("KeyA"));
        let button = PressIdentity::mouse(Button::Unknown(1));

        assert!(is_press_edge(&mut pressed, key, now));
        assert!(is_press_edge(&mut pressed, button, now));
        assert!(!is_press_edge(&mut pressed, key, now + Duration::from_millis(200)));
        on_release(&mut pressed, key, now + Duration::from_millis(800), &mut counters);
        on_release(&mut pressed, button, now + PRESS_STALE + Duration::from_millis(1), &mut counters);
        assert_eq!(counters.long_press_count, 1);
        assert_eq!(counters.long_press_duration_ms, 800);
        assert!(is_press_edge(&mut pressed, key, now + Duration::from_secs(31)));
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
}

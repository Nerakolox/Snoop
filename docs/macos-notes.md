# macOS 平台笔记

[文档索引](README.md) · [采集与存储](../src-tauri/README_IMPLEMENTATION.md) · [打包与发布](打包与发布.md)

正式构建目前只出 Apple Silicon DMG。[Tauri 配置](../src-tauri/tauri.conf.json)中的 `minimumSystemVersion` 为 `10.15`，这是打包配置值。实际发布架构由 [Build](../.github/workflows/build.yml) 指定。

## 原生窗口红绿灯

正式版和内测版都用 `xcode-27` 构建，签名前[检查可执行文件链接的 SDK](../scripts/check-macos-sdk.sh)。在 macOS 27 上，链接 SDK 15.5 的旧包仍使用旧版按钮间距（20pt），链接 SDK 27.x 后与 dev 一致（23pt）。这和最低系统版本是两回事，不要用 CSS 或按钮偏移补偿。

对照已安装版本与本地构建时，在仓库根目录运行 `bash scripts/check-macos-sdk.sh /Applications/Snoop.app/Contents/MacOS/snoop` 和 `bash scripts/check-macos-sdk.sh src-tauri/target/debug/snoop`。

## 辅助功能与输入监听

[权限检查](../src-tauri/src/input_permission.rs)使用 `CGPreflightListenEventAccess` 判断当前进程能否启动只读监听。已有权限足够时无需再开「辅助功能」。未授权时，[采集线程](../src-tauri/src/activity_tracker.rs)会通知前端显示[授权横幅](../src/components/AccessibilityBanner.tsx)，每 30 秒复查一次。[原生悬浮窗](../src-tauri/src/platform/permission_panel.rs)检测到新授权时会立即唤醒采集线程复查。若系统提示退出并重新打开，按提示操作。

「前往授权」默认打开「输入监控」。「设置 → 采集与数据」还可以单独打开「输入监控」和「辅助功能」。拖放提供的是当前应用包的文件 URL，由用户在系统设置中确认。开发时直接运行的裸二进制没有可拖放的应用包，测试悬浮窗请使用已打包的 Snoop.app。

遇到「前台时间正常、按键和点击全为零」时，按以下顺序排查。

1. 在设置里检查采集开关、忽略名单和数据库路径。确认测试的应用没有被忽略。
2. 点击「前往授权」，在「隐私与安全性 → 输入监控」中核对当前运行的应用。仅在更新后旧条目失效时，选中旧的 Snoop，点「−」移除，再从悬浮窗拖入新版并打开开关。不支持拖放时，用「+」或从系统提供的列表选择 Snoop。macOS 27 的设置页落点和拖放支持仍需真机验证。
3. 授权后等待一轮复查，实际按键、点击、滚动并切换前台应用。等待写入后对照「输入」页与[只读查询](../src-tauri/README_IMPLEMENTATION.md#只读核对开发库)。只移动鼠标无法验证按键和点击计数。
4. 区分等待授权 `untrusted` 与监听退出 `listener_stopped` 或 `listener_error`。有权限但监听中断时，[监督器](../src-tauri/src/input_supervisor.rs)会串行重建监听，重试间隔从 1 秒起逐次翻倍，带少量随机延迟，最多 30 秒。连续稳定运行 60 秒后重置退避。只有端口有效且 tap 已启用时才报告可用。撤权后会释放 tap 并等待重新授权。记录系统版本、应用版本和横幅内容，便于检查事件分发与线程生命周期。

超时禁用时，[输入线程](../src-tauri/src/input_macos.rs)会尝试立即复启一次。系统因用户输入禁用时会等待 2 秒再复核。安全输入可能使部分按键无法采集，不能单凭没有输入认定监听故障。唤醒、窗口重新聚焦和重新可见会触发复核。中断涉及的桶保留已记录的计数，并以 `input_available = false` 标识缺口。

真机回归时，分别测试冷启动未授权、运行中撤权与重新授权、锁屏和睡眠唤醒、超时与用户输入禁用。复核恢复后的首次按键和点击只记一次，跨中断的按键没有假长按，鼠标没有跨屏跳变。隐藏至托盘后应继续采集，重载窗口应保留故障提示，真正退出应在运行、重试和等待权限时都能结束。

## 启动和钥匙串

[lib.rs](../src-tauri/src/lib.rs) 在 `RunEvent::Ready` 后通过 `start_deferred_tracking` 启动活动采集。早期在 `setup` 期间并发启动监听和 NSWorkspace 观察者，曾引发 Objective-C 初始化竞态。调整启动顺序时需要回归冷启动和授权两条路径。

[AI 配置](../src-tauri/src/ai/config.rs)延迟读取 API Key。macOS 的[密钥存储](../src-tauri/src/ai/secure.rs)使用 `security-framework` 的通用密码接口，服务名为 `org.feedra.snoop.ai`，账户名为 `api_key`。**开发版和正式版虽然使用不同数据库，但代码使用同一组钥匙串标识。** 在开发版保存或删除密钥时留意对正式版的影响。

### 已修复的 Keychain 崩溃

旧版 `base_query()` 用 `CFDictionaryCreateMutable(..., NULL, NULL)` 创建字典。由于没有设置 value callbacks，字典没有持有写入的两个 CFString。函数返回前又提前释放了它们，`SecItemCopyMatching` 复制查询字典时对已释放对象执行 `objc_retain`，导致 `EXC_BAD_ACCESS`。

崩溃先后出现在启动和首次查询 AI 配置时。延迟加载只改变了触发时机。最终改为 `set_generic_password`、`get_generic_password` 和 `delete_generic_password`，由库管理 Core Foundation 对象生命周期。

## 修改原生代码前的检查点

| 位置 | 需要核对的行为 |
| --- | --- |
| [platform/macos.rs](../src-tauri/src/platform/macos.rs) | `configure_titlebar`、`reposition_traffic_lights` 和 NSWorkspace 观察者依赖主线程、回调注册、静态引用和对象生命周期。窗口布局约束见 [CLAUDE.md](../CLAUDE.md) |
| [icon_cache.rs](../src-tauri/src/icon_cache.rs) | macOS 的 `extract_icon_png` 通过 NSWorkspace 读取应用图标。检查自动释放池、空对象处理和 PNG 缩放 |
| [lib.rs](../src-tauri/src/lib.rs) | 标题栏透明设置、窗口重新打开和延迟启动采集 |
| [ai/secure.rs](../src-tauri/src/ai/secure.rs) | Windows 分支仍有手写 DPAPI 接口，涉及 `CryptProtectData`、`CryptUnprotectData` 和 `LocalFree` 的内存归属 |
| [raw_input_windows.rs](../src-tauri/src/raw_input_windows.rs) · [platform/windows.rs](../src-tauri/src/platform/windows.rs) · [updater.rs](../src-tauri/src/updater.rs) | Windows 的 `wnd_proc`、`win_event_proc` 和 `ShellExecuteW` 调用。修改共用接口时也要检查这些平台分支 |

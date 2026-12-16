# macOS 平台笔记

[文档索引](README.md) · [采集与存储](../src-tauri/README_IMPLEMENTATION.md) · [打包与发布](打包与发布.md)

正式构建目前只出 Apple Silicon DMG。[Tauri 配置](../src-tauri/tauri.conf.json)中的 `minimumSystemVersion` 为 `10.15`，这是打包配置值。实际发布架构由 [Build](../.github/workflows/build.yml) 指定。

## 辅助功能与输入监听

[平台实现](../src-tauri/src/platform/macos.rs)使用 `AXIsProcessTrustedWithOptions` 查询当前进程权限。启动时未授权，[采集线程](../src-tauri/src/activity_tracker.rs)会通知前端显示[授权横幅](../src/components/AccessibilityBanner.tsx)，每 30 秒复查一次。授权后自动继续启动监听。

遇到「前台时间正常、按键和点击全为零」时，按以下顺序排查。

1. 在设置里检查采集开关、忽略名单和数据库路径。确认测试的应用没有被忽略。
2. 点击「前往授权」，在系统的辅助功能权限列表里核对当前运行的应用。`accessibility_settings_url` 按系统版本选择跳转目标。代码中的 macOS 27 分支暂时复用现代设置页地址，仍需真机确认落点。
3. 授权后等待一轮复查，实际按键、点击、滚动并切换前台应用。等待写入后对照「输入」页与[只读查询](../src-tauri/README_IMPLEMENTATION.md#只读核对开发库)。只移动鼠标无法验证按键和点击计数。
4. 区分等待授权 `untrusted` 与监听退出 `listener_stopped` 或 `listener_error`。后两种状态不会进入授权轮询。记录系统版本、应用版本和横幅内容，便于检查事件分发与线程生命周期。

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

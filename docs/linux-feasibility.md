# Snoop 的 Linux 桌面兼容性调研

> 以下为 `6433c32` 的历史对照测试，不代表当前实现。实验性适配和安装方法见 [Linux 测试说明](../integrations/linux/README.md)。

2026-12-17 · Snoop 0.4.0 · 提交 `6433c32` · Linux x86_64

**建议先做原生 X11 小范围测试版，暂缓全平台发布。** 现有代码可以在 Debian 编译、打包并显示主界面。但在两个应用之间切换，数据库只出现一个 `Unknown`。Wayland 和 XWayland 混用时，输入监听甚至能正常启动，却漏掉原生应用的所有测试按键。直接发布会让使用者误读时间线、键盘热力图和年度报告。

如果目标用户主要使用 Ubuntu 默认 GNOME 桌面，优先验证 GNOME 前台时长方案。[Ubuntu 从 25.10 开始只为默认 GNOME 会话提供 Wayland](https://documentation.ubuntu.com/release-notes/25.10/#wayland)，仅支持 X11 无法覆盖这批用户。若需求是普通用户安装后即可在 GNOME 和 KDE 全局统计每个键，当前没有验证通过的通用方案。本文不改变[现有路线图](../ROADMAP.md)。

## 实测结果

在 Docker 内运行 Debian 12 amd64。使用提交快照、独立用户数据目录、会话 D-Bus 和合成事件，未读取工作区的活动数据库。前端、Rust 和依赖锁文件均未修改。测试运行的是从调试版 Debian 包解出的程序。

| 会话 | 对照方法 | Snoop 写入 SQLite 的结果 |
| --- | --- | --- |
| 原生 X11，Xvfb + Openbox | 用 `xprop` 确认活动窗口从 xmessage 切到 xterm。先后输入 3 键和 2 键，另做一次左击、两次滚动 | 5 键、1 次左击、滚动量 2。两段记录均为 `Unknown / unknown.bundle.id` |
| 纯 Wayland，Weston，取消 `DISPLAY` | 原生 `weston-eventdemo` 确认收到 A、B、C | 监听返回 `KeyboardError`。仍写入约 5 秒的 Unknown 记录，按键数为 0 |
| Wayland + XWayland，Weston | 从外层虚拟显示器投递按键。原生窗口确认收到 A、B、C，XWayland 下的 `xev` 确认收到 D、E | 监听没有报错。仅有 KeyD、KeyE，应用仍为 Unknown |

混合会话中的 2/5 只描述本次受控样本，不能换算成一般用户的采集率。另一次 X11 测试中，按住 A 约 1.6 秒只计一次按下和一次长按。X11 与嵌套 Weston 均能看到界面。最小容器缺少中文字体，更新日志出现缺字，Wayland 下另有 GTK 缩放告警。

- **构建通过。** Node 22.23.2、Rust 1.93.0、Tauri 2.11.5、CLI 2.11.4、WebKitGTK 2.50.6。Rust 库测试 106 项通过、0 项失败，另 1 项需要真实年度数据库，按原配置忽略。构建有未使用的更新器代码等警告。
- **打包通过，但有依赖缺口。** 显式指定 `deb` 后生成 `Snoop_0.4.0_amd64.deb`。程序直接链接 `libXtst.so.6`，包只声明 AppIndicator、WebKitGTK 和 GTK。以空安装状态模拟 Debian 无推荐包安装，依赖树没有拉入 `libxtst6`。保留当前输入后端时应明确声明它，再做干净安装验证。
- **测试边界。** 未验证正式版优化构建、实体键鼠、多屏缩放、GNOME/KDE 真机、真实锁屏与休眠、托盘自启、3D 键盘、图片导出、其他发行版或 ARM。单测通过不能替代这些验证。

## 代码影响与处理顺序

| 优先级 | 证据 | 建议 |
| --- | --- | --- |
| 发布前 | [平台分派](../src-tauri/src/platform/mod.rs#L48)走[占位实现](../src-tauri/src/platform/fallback.rs)。[统计结算](../src-tauri/src/activity_tracker.rs#L263)按应用 ID 或名称判断忽略名单 | 无法识别前台时暂停归属和输入写入，清空待结算计数，避免被忽略应用的活动混入 Unknown 或下一个应用。无前台来源时仅允许回看 |
| 发布前 | [设置](../src-tauri/src/settings.rs#L27)在 Linux 没有锁屏默认排除项。休眠超时保护无法处理系统仍正常运行的锁屏 | 接入桌面会话锁定和休眠通知，切换边界立即结算，恢复后重新确认前台。验证锁屏期间没有新增活动和键位明细 |
| 发布前 | [输入分支](../src-tauri/src/activity_tracker.rs#L477)使用锁定版本的 rdev，所有设备共用 ID 0。[权限查询](../src-tauri/src/commands.rs#L16)在非 macOS 固定返回已授权 | 分开报告前台识别、输入覆盖和锁屏状态，启动与重连均可查询。不能单凭 `DISPLAY`、监听线程存活或无报错认定有效 |
| 发布前 | [活跃时长](../src/analytics/aggregate.ts#L18)依赖按键、点击或滚动。[年度报告](../src-tauri/src/report/annual.rs#L372)将 Unknown 视为占位应用 | 仅记录前台时长时保留输入可用性和覆盖时段。概览、报告和导出显示“未采集”，跨时段汇总不能把缺测当成零 |
| 测试版 | [托盘与关闭行为](../src-tauri/src/lib.rs#L449)依赖点击和菜单，默认关闭隐藏。项目锁定的 Tauri 2.11.5 使用[默认托盘后端](https://docs.rs/tauri/latest/tauri/tray/enum.TrayIconEvent.html)，Linux 下没有图标点击事件 | 保留菜单和再次启动恢复窗口。无法确认托盘可见时默认不隐藏窗口，验证无托盘环境下仍能退出 |
| 测试版 | [图标](../src-tauri/src/icon_cache.rs#L379)返回空，[AI 密钥](../src-tauri/src/ai/secure.rs#L205)无法保存，[更新器](../src-tauri/src/updater.rs#L72)启动实测报缺少 `unsupported` 条目 | 通过桌面条目解析图标。未接入 Secret Service 前关闭需要保存密钥的入口，不回退到明文。停用 Linux 内置更新检查，首版手动升级 |
| 测试版 | [打包配置](../src-tauri/tauri.conf.json)、[Rust CI](../.github/workflows/ci.yml)、[发布清单](../scripts/make-release-manifest.mjs)未覆盖 Linux 桌面产物 | 单独增加 Linux 配置与 Debian 构建、单测、安装和启动检查，先发 amd64 测试包并校验摘要，后续再考虑其他格式 |

## 两条实现路径

**原生 X11。** 新增 Linux 平台分支，复用现有 `FrontmostApp`、切换通知及 300 毫秒轮询。通过 [EWMH](https://specifications.freedesktop.org/wm/latest/ar01s03.html) 订阅根窗口的 `_NET_ACTIVE_WINDOW`，优先匹配桌面文件 ID，再用 `WM_CLASS` 作为稳定候选。避免存储窗口标题和命令行。分别测试多窗口、浏览器、Electron 及沙盒应用，检查重启后 ID、分类和忽略规则是否一致。可先保留 [rdev 的 XRecord 监听](https://github.com/rustdesk-org/rdev/blob/871bf1c856d6a30af2f56ab8848396a025140855/src/linux/listen.rs)，缺少 RECORD 时显式降级。

**Wayland。** 先验证用户主动启用的 GNOME Shell 扩展或 KWin 脚本。前者可评估 [Mutter 的 focus-window](https://mutter.gnome.org/meta/property.Display.focus-window.html)，后者可评估 [KWin 的 activeWindow 和 windowActivated](https://develop.kde.org/docs/plasma/kwin/api/)。只传递应用标识、显示名与必要状态，扩展断开立即暂停归属。两者都需要单独验证版本兼容与安装体验。无适配器时默认仅回看。

[XDG InputCapture](https://flatpak.github.io/xdg-desktop-portal/docs/doc-org.freedesktop.portal.InputCapture.html) 的启用与激活是两个状态，合成器决定何时将输入转给应用。它不适合让其他应用照常操作时持续被动计数。首版不要求 root、加入 input 组或授予全设备读取权限。若完整键鼠统计是发布硬条件，应先独立验证经授权、可撤销且不干扰正常输入的方案，再确定 Wayland 排期。

## 估算与验收

按一名熟悉 Rust、Tauri 和 Linux 桌面的工程师估算，范围为单一 Debian 系 amd64 目标。以下是工程判断，未计入发行渠道审核和长期版本维护。

| 交付范围 | 增量人日 | 验收条件 |
| --- | ---: | --- |
| X11 前台识别原型 | 2–4 | 双应用切换能分开入库，重启后 ID 保持一致。忽略窗口及失焦期间无误记 |
| X11 可测试版本 | 追加 6–11 | 合计 8–15 人日。锁屏、暂停、长按、监听失败、无托盘恢复及干净安装通过。Wayland 默认安全停用采集 |
| 首个 Wayland 桌面仅记录前台时长 | 追加 5–10 | 在指定 GNOME 或 KDE 版本真机验证原生与 XWayland 应用切换、授权撤销及扩展失联。无输入时所有统计口径正确区分缺测 |
| Wayland 全局键鼠与多桌面一致性 | 暂不估交付日期 | 先证明不同类型窗口都能正确计数、正常接收输入，并且权限可随时撤销 |

## 复核方法

在带 Node 22、Rust 和 [Tauri Linux 构建依赖](https://v2.tauri.app/start/prerequisites/)的 Debian 12 环境中补齐 `libxtst-dev` 和 `libxi-dev`。在仓库根目录执行下列命令。调试包仍使用正式标识 `org.feedra.snoop`，运行验证请使用独立测试用户和空数据目录。

```sh
npm ci --no-audit --no-fund
npm run build
cargo test --manifest-path src-tauri/Cargo.toml --locked --lib
cargo build --manifest-path src-tauri/Cargo.toml --locked
npm run tauri -- build --debug --bundles deb --ci -- --locked
deb=src-tauri/target/debug/bundle/deb/Snoop_0.4.0_amd64.deb
dpkg-deb -f "$deb" Depends
readelf -d src-tauri/target/debug/snoop | grep libXtst
apt-get -s -o Dir::State::status=/dev/null --no-install-recommends install "./$deb"
```

每组会话单独启动程序，按实测表切换窗口并投递指定事件。等待至少 8 秒，让 5 秒统计周期和最长 2 秒的正常批量写入间隔结束。在启动日志显示的测试库中运行下列查询。核对事件总数、应用 ID 和实际接收输入的窗口，不能只看进程是否存活。

```sql
SELECT app_name, app_bundle_id, duration_ms, key_total, mouse_left, scroll_dist
FROM activity_buckets ORDER BY bucket_start;

SELECT key_code, SUM(count) FROM key_details GROUP BY key_code;
```

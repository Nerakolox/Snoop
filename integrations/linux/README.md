# Snoop Linux 实验版

Linux 仍在适配中，仅供本地构建和测试，未接入 CI 或正式发布。使用 `echo "$XDG_SESSION_TYPE"` 查看会话类型，不要仅凭 `DISPLAY` 推断 X11。

| 会话 | 前台时长 | 键鼠统计 |
| --- | --- | --- |
| 原生 X11，设置了 `XDG_SESSION_TYPE=x11` 和 `DISPLAY` | 每 300 毫秒查询活动窗口，以 GTK 应用 ID 或 WM_CLASS 类名识别 | 复用现有输入后端，依赖 X RECORD；监听失败时仅保留前台时长 |
| Wayland，包括 XWayland 混合会话 | 需手动启用 [GNOME Shell 扩展](gnome/README.md) 或 [KDE Plasma 6 脚本](kde/README.md) | 不启动全局输入监听 |
| 其他会话、无可用来源 | 仅回看 | 不记录 |

前台识别不读取窗口标题或命令行。需要可查询的 logind 活动和锁定状态，或桌面会话提供的屏保状态。无法确认会话状态、无法识别应用、锁屏、暂停或命中忽略名单时不写活动桶。检测依赖桌面正确报告状态，切换可能存在采样延迟。Wayland 扩展通过会话 D-Bus 发送应用 ID 与显示名，约每 2 秒刷新，5 秒未刷新即过期。不要在没有会话锁定服务的裸 Xvfb 中期待正常记录。

导出数据的 `input_available=false` 表示未完整采集输入，不是使用量为零。概览不显示这些周期的输入合计和活跃率。为避免把缺测数据封存为零，含缺测时段的日、周、月及年度报告暂不生成，已存报告仍可回看。输入页和规律页尚未全面区分缺测，不能据此判断用户空闲。

## 已验证范围

Debian 12 ARM64 容器中，调试构建与 Rust 库测试通过。Xvfb + Openbox 下，向 Xmessage 和 XTerm 分别投递 3、2 次合成按键，SQLite 分别记录 3、2 次，未写入 Unknown。另在虚拟显示器上模拟 Wayland 会话和 GNOME D-Bus 发送端，两次应用身份均正确入库，`input_available=0`。两组模拟屏保锁定期间，待写数据提交后均未新增活动桶。

上述模拟不能替代 GNOME Shell、KWin、实体设备、真实锁屏及安装包的真机验证。

## 构建与检查

在 Debian 12 上准备 Node.js 22.12+ 和 Rust stable，安装以下开发依赖，再在仓库根目录构建：

```sh
sudo apt-get update
sudo apt-get install -y --no-install-recommends \
  build-essential pkg-config libssl-dev libdbus-1-dev dbus-daemon \
  libwebkit2gtk-4.1-dev libgtk-3-dev libayatana-appindicator3-dev librsvg2-dev \
  libx11-dev libxdo-dev libxtst-dev libxi-dev

npm ci --no-audit --no-fund
npm run build
cargo test --lib --locked --manifest-path src-tauri/Cargo.toml
npm run tauri -- build --debug --bundles deb --ci -- --locked
```

Linux 专用配置还声明了 `rpm` 和 `appimage` 目标，需在对应环境单独验证依赖、安装和启动。测试包仍使用正式版标识，请用独立测试用户和空数据库。默认关闭窗口退出，不自动检查更新。

1. 在两个有不同应用标识的窗口各停留至少 8 秒，确认时间线分开显示。再忽略其中一个应用，验证该应用不再新增记录。
2. 验证锁屏、解锁、暂停和恢复。Wayland 额外测试禁用扩展并等待超过 5 秒，确认不再沿用最后一个应用。
3. 在测试库检查 `SELECT app_bundle_id, input_available, sum(duration_ms), sum(key_total) FROM activity_buckets GROUP BY app_bundle_id, input_available;`。Wayland 新记录应为 `input_available=0`，且没有新增键位明细。

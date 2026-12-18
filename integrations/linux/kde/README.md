# Snoop Focus（可选，Plasma 6 / KWin Wayland）

**安装**：在仓库根目录以当前用户运行 `kpackagetool6 --type KWin/Script --install ./integrations/linux/kde/snoop-focus`。在「系统设置 → 窗口管理 → KWin 脚本」勾选 **Snoop Focus** 并应用。需要支持下述接口的 Snoop；脚本不会启动它。

**撤销**：先取消勾选并应用，再运行 `kpackagetool6 --type KWin/Script --remove snoop-focus`。

**验证**：手动启动 Snoop，在同一会话运行：

```sh
busctl --user call org.freedesktop.DBus /org/freedesktop/DBus org.freedesktop.DBus GetNameOwner s org.kde.KWin
dbus-monitor --session "type='method_call',path='/org/feedra/Snoop/Focus',interface='org.feedra.Snoop.Focus',member='Update'"
```

- 切换应用应立即看到 `Update(ss) → ()` 的两个字符串，停留时约每 2 秒重发。`sender` 应与第一条命令返回的 `org.kde.KWin` 唯一名一致。为避免自动激活，`destination` 是 `org.feedra.Snoop.Focus` 当前持有者的唯一名（`:1.…`）。完全退出 Snoop 后应停止 `Update`，重启后自动恢复。
- 只取普通窗口或对话框的 `desktopFileName`（去掉 `.desktop`），无效时尝试 `resourceClass`。拒绝路径、空格等非标识符内容，不读取标题、命令行或输入。显示名从 ID 末段推导（如 `org.kde.dolphin` → `Dolphin`），不保证等同于本地化应用名。
- 无应用窗口、无法识别、已锁屏或锁屏查询失败时应为 `"", ""`。`ScreenSaver.GetActive` 在锁定完成后才为真，无焦点事件时要等下次心跳。停用时尽力清空；崩溃或注销可能无法送达，接收端仍需让心跳超时失效。

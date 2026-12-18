# Snoop Focus（可选）

面向 GNOME Shell 45–51（ESM）的 Wayland 用户会话，需同一会话内支持此接口的 Snoop。仅从桌面条目读取 ID（去掉 `.desktop`）和本地化应用名，不读取窗口标题、路径、命令或键鼠输入。

## 安装与撤销

在仓库根目录以普通用户执行：

```sh
uuid=snoop-focus@feedra.org
dest="${XDG_DATA_HOME:-$HOME/.local/share}/gnome-shell/extensions/$uuid"
mkdir -p "$dest" && install -m 644 integrations/linux/gnome/"$uuid"/extension.js integrations/linux/gnome/"$uuid"/metadata.json "$dest/"
```

注销并重新登录 Wayland，执行 `gnome-extensions enable snoop-focus@feedra.org`。
随时用 `gnome-extensions disable snoop-focus@feedra.org` 停用；彻底移除再执行 `gnome-extensions uninstall snoop-focus@feedra.org`。

## 验证

在同一桌面会话运行（终端会显示应用信息，验证后按 Ctrl+C 结束）：

```sh
gdbus call --session --dest org.freedesktop.DBus --object-path /org/freedesktop/DBus --method org.freedesktop.DBus.GetNameOwner org.gnome.Shell
dbus-monitor --session "type='method_call',path='/org/feedra/Snoop/Focus',interface='org.feedra.Snoop.Focus',member='Update'"
```

1. 完全退出 Snoop，切换应用：应没有 `Update`，也不会拉起 Snoop。启动 Snoop 后应立即上报，切换应用立即变化，保持焦点时约每 2 秒重发。
2. `destination` 应为 `org.feedra.Snoop.Focus`，`sender` 应与上面查询到的 `org.gnome.Shell` 当前唯一名（如 `:1.42`）一致。`Update(ss) → ()` 只有两个字符串；在同一应用切换文档不应出现文档名。
3. 无焦点窗口、无法识别、锁屏或停用时应看到两个空串。锁屏时 Shell 可暂停扩展，解锁后应恢复；停用后应停止心跳。

没有桌面条目、字段不符合保守格式或锁屏状态不明时会清空，部分 XWayland 应用可能无法匹配或匹配错误。总线名不能证明接收方身份；退出与通知存在竞态，Shell 崩溃也无法保证最后一次清空送达，接收端应让过期心跳失效。

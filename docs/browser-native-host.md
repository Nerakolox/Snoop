# 浏览器插件 Native Host

| | 开发版 | 正式版 |
| --- | --- | --- |
| 桌面应用标识 | `org.feedra.snoop.dev` | `org.feedra.snoop` |
| Native Messaging Host 名称 | `org.feedra.snoop.dev.browser` | `org.feedra.snoop.browser` |
| Host 可执行文件 | `snoop-browser-native-host-dev` | `snoop-browser-native-host` |
| 扩展来源 | `chrome-extension://nofjpdpgmhlckijdgcpdclcncmngdial/` | Chrome 商店 `chrome-extension://kokhogibcaoohhblncojjaadhjgenohm/` · Edge 商店 `chrome-extension://dajkcmfmjhlnjpnipidnabfhdhppkbab/` · 官方离线版 `chrome-extension://igaieaoenbhagdmbffjnhemifofchbgi/` |

Windows 可执行文件名称带 `.exe`。Host 与配套的桌面可执行文件放在同一目录，运行时双方核验进程身份。不同安装目录的桌面与 Host 无法相互通信。

## 正式版安装与注册

推荐从 Chrome 或 Edge 应用商店安装扩展，以便自动更新。无法访问商店时，从 [GitHub Releases](https://github.com/Nerakolox/Snoop/releases) 下载 `snoop-browser-extension-offline-<版本>.zip` 并解压。在 `chrome://extensions/` 或 `edge://extensions/` 开启开发者模式，点击「加载已解压的扩展程序」，选择包含 `manifest.json` 的目录。更新时在同一目录覆盖解压并重新加载，保留浏览器配置文件中的本地记录和配对。

离线包在 `manifest.json` 中嵌入 `browser-extension/scripts/offline-extension-key.txt` 的 SPKI DER Base64 公钥，固定扩展 ID 为 `igaieaoenbhagdmbffjnhemifofchbgi`，使用正式 Host。商店上传包省略 `key`，安装后的 ID 由对应商店决定。开发版使用 `browser-extension/scripts/dev-extension-key.txt` 和单独的开发 Host。构建只需公开密钥。

升级并启动支持离线版的 Snoop 桌面端后，Windows 安装器会写入含三个来源的机器级清单。若启动时仅发现旧的机器级清单，桌面端会自动写入当前用户的注册和新清单。macOS 在启动已安装的应用时会更新 Chrome 和 Edge 的用户级清单。

## 本地开发链路

先在仓库根目录运行 `npm run dev`，等待桌面应用构建并启动，再在另一个终端注册开发 Host。注册脚本由开发者显式执行，与普通构建和启动分开。

在仓库根目录执行开发版扩展构建：

```bash
cd browser-extension
npm run build:dev
```

从 `chrome://extensions/` 或 `edge://extensions/` 打开开发者模式，加载 `browser-extension/dist-dev` 目录。`browser-extension` 的 `npm run dev` 自动启动临时 Chromium 配置，它使用独立的浏览器数据目录，Native Messaging 清单查找位置可能与已安装的 Chrome/Edge 不同。联调注册脚本时使用已安装浏览器，并明确加载上述开发构建。

### Windows

PowerShell（普通用户权限即可）：

```powershell
.\scripts\browser-native-host-dev.ps1 -Action Install
```

脚本以锁定的依赖和本机 Rust 目标编译 `src-tauri/native-host`，复制开发 Host 到 `src-tauri/target/debug`，在同目录创建 JSON 清单，并向当前用户的 Chrome 与 Edge Native Messaging 注册表路径写入开发 Host。Windows 64 位系统会检查两个注册表视图。

如果开发桌面位于其他构建目录，可传入 `-DesktopExe C:\path\to\snoop.exe`。请传入实际可执行文件路径。切换开发目录时重新运行安装脚本。重新编译 Host 前，应在扩展中断开旧连接。

先断开扩展连接，再撤销注册和移除该目录下的开发 Host：

```powershell
.\scripts\browser-native-host-dev.ps1 -Action Remove
```

若指定过 `-DesktopExe`，撤销时也使用相同路径。只有指向该清单路径的开发注册会被删除。脚本不触及正式 Host 名称和目录。

### macOS

需要 Rust、Python 3、Xcode Command Line Tools。使用 `npm run dev` 生成的原始开发程序：

```bash
bash scripts/browser-native-host-dev-macos.sh install
```

脚本构建 Host、将其复制到开发桌面可执行文件旁、为开发 Host 进行 ad hoc 签名，并在当前用户的两个浏览器目录分别写入开发清单：

- `~/Library/Application Support/Google/Chrome/NativeMessagingHosts`
- `~/Library/Application Support/Microsoft Edge/NativeMessagingHosts`

自定义开发桌面二进制路径可作为第二个参数传入。请传入实际可执行文件路径。该脚本不会修改已签名的 `.app` 包。

先断开扩展连接，再撤销注册：

```bash
bash scripts/browser-native-host-dev-macos.sh remove
```

撤销时同样可传入自定义路径。仅移除指向该开发目录且来源匹配的清单。

在 Chrome / Edge 加载开发版扩展，检查扩展管理页的 ID。进入扩展设置，在「连接 Snoop」中授予 Native Messaging 可选权限、确认配对短码和记录范围。关闭桌面应用后扩展仍可独立运行；重新启动桌面应用时，扩展可恢复已授权的连接。

## IPC 边界

- Native Host 通过启动参数校验浏览器给出的完整扩展来源。浏览器与 Host 之间、Host 与桌面之间均采用本机字节序的 4 字节长度和 UTF-8 JSON 帧，单帧最大 256 KiB。只允许 JSON 对象。
- Windows 使用含桌面应用标识与当前用户 SID 的本机命名管道。受保护的 DACL 限制到当前 SID，拒绝远程客户端。双方使用管道对端 PID 核验进程 SID 和可执行文件绝对路径。
- macOS 在应用数据目录的 `browser-ipc` 内使用私有 Unix socket 和互斥文件，要求目录归当前用户且无组/其他用户权限。若应用数据路径超过 Darwin socket 路径长度上限，以系统提供的当前用户临时目录中的应用标识专属目录代替。双方核验对端的有效用户 ID、进程 PID 与可执行文件路径。互斥文件用于防止重复监听及清理崩溃后留下的 socket。
- Host 不读取页面历史、数据库或应用配置，不执行桌面命令，不监听 HTTP、不启动桌面。每个请求转发到桌面专用浏览器同步接收器，返回对应结果。桌面不可达会返回 `{"type":"error","code":"desktop_offline"}` 并结束本次通信。
- 桌面为每个连接生成随机标识，断开时通知同步接收器。只有经过桌面协议认证的绑定才能读写该来源的状态和事实。日志不记录浏览器消息或用户记录。

同一用户下的任意程序可能执行开发 Host 本身。传输层的身份检查不能代替来源配对、恢复凭据及流授权。发布时还需正式 Host 的签名、安装位置与确切来源审查。

## 测试

```bash
cargo test --manifest-path src-tauri/native-host/Cargo.toml --locked
```

测试覆盖来源和环境匹配、帧限制、离线响应、使用测试专属名称的实际 IPC 转发及对端校验，并使用独立临时文件中的真实 Host 进程测试启动参数与帧校验。不会修改浏览器注册表、清单、扩展权限或 Snoop 数据。

发布前在 Windows 和 macOS 上用 Chrome、Edge 复验正式 Host 注册与真实授权，并验证从旧版清单升级后离线版可以配对。

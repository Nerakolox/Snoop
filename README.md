<h1 align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/images/snoop-dark.webp">
    <img src="docs/images/snoop.webp" width="100%" alt="Snoop · 本地优先的桌面活动记录工具。猫咪旁是今日概览和 3D 键盘热力图。">
  </picture>
</h1>

<p align="center">
  <a href="https://github.com/Nerakolox/Snoop/releases/latest"><img src="https://img.shields.io/github/v/release/Nerakolox/Snoop?color=6c63d6" alt="最新版本"></a>
  <a href="https://github.com/Nerakolox/Snoop/releases"><img src="https://img.shields.io/github/downloads/Nerakolox/Snoop/total?color=13866f" alt="发行附件总下载量"></a>
  <a href="https://github.com/Nerakolox/Snoop/actions/workflows/build.yml"><img src="https://github.com/Nerakolox/Snoop/actions/workflows/build.yml/badge.svg?branch=main" alt="安装包构建状态"></a>
  <a href="#安装"><img src="https://img.shields.io/badge/platform-Windows%20%7C%20macOS-56637c" alt="Windows &amp; macOS"></a>
  <a href="LICENSE"><img src="https://img.shields.io/github/license/Nerakolox/Snoop?color=51637d" alt="开源许可"></a>
</p>

<p align="center">
  <a href="https://github.com/Nerakolox/Snoop/releases/latest"><strong>下载 Snoop</strong></a> ·
  <a href="#安装">安装说明</a> ·
  <a href="#隐私与数据">隐私与数据</a> ·
  <a href="README.en.md">English</a>
</p>

**Snoop 是一款本地优先的桌面活动记录工具。** 它在后台自动统计每个应用用了多久、键盘敲了多少次、鼠标移了多远。你可以沿时间线回看一个下午，比较这周和上周的作息，或在年末把这些记录装订成一本手账。

**活动记录在本机加密保存。** Snoop 统计每个键按了多少次，不保存你输入的文字或按键顺序。AI 默认关闭，应用分类、报告和年度手账都能在本机完成。你可以随时暂停采集，或把不想记录的应用加入忽略名单。

> 本文介绍 Snoop 1.0，截图使用示例数据。

## 从一天到一年

### 下午两点，我在忙什么？

打开「概览」，猫咪日记会告诉你哪个应用陪你最久、哪一小时输入最活跃。图中的这一天，Visual Studio Code 在前台待了 **2 小时 34 分钟**。点一下日记里的「活跃高峰」，或点分时图上 14 点的柱子，就能回到下午两点的时间线。

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/timeline-detail-dark.webp">
  <img src="docs/images/timeline-detail.webp" width="100%" alt="时间线局部。14 点后，Visual Studio Code、Chrome 和 PowerShell 先后出现在前台，色块深浅表示键鼠活动强度。">
</picture>

每个应用占一行。沿着横轴看，能分清哪段时间在编辑器里，什么时候又切到了浏览器或终端。想看清几分钟内的切换顺序，可以在顶部标尺上滚动缩放，拖动时间轴平移。点一个色块，该应用就会高亮。

**为什么前台有 9 小时 54 分，活跃输入却只有 4 小时 45 分？** 读长文时，浏览器一直在前台，即使你没动键鼠。Snoop 只把有按键、点击或滚动的时段计入活跃输入。单纯移动鼠标会增加里程，但不增加活跃时长。

### 今天按了多少次退格？

示例里，全天共按键 **24,482 次**。看左下角的「按键排行」，空格键（Space）以 1,996 次排在第一，退格键（Bksp）以 1,338 次排在第二。

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/heatmap-dark.webp">
  <img src="docs/images/heatmap.webp" width="100%" alt="键鼠输入页。3D 键盘用不同颜色表示各键的使用频率，下方分别列出按键排行和鼠标各键的点击次数。">
</picture>

在「输入」页敲几个键，看看 3D 键盘和猫爪的反应。想知道这 1,338 次退格中，有多少次是在 VS Code 里按的？

1. 在时间线上选中 Visual Studio Code，切到「输入」。Snoop 会保留选中的日期和应用。
2. 在键盘热力图上点退格键，或在「按键排行」里选它。详情显示当天在这个应用里的退格总次数，分时图能看出哪些小时用得最多。
3. 把应用切回「全部应用」，就能对照全天的分布。再点一次键帽或按 `Esc` 取消选择，查看鼠标各键的点击次数。

键盘支持 2D 和 3D 视图。你可以旋转、缩放 3D 键盘，打开热度柱，或在 87 键、104 键之间切换。用的是分体键盘或特殊配列？在「设置 → 键盘配列」导入自定义 KLE 配列即可。[页面跳转与筛选规则](docs/页面功能与交互关系.md)

### 这一周和上周有什么不同？

「规律」可以对比相邻两周或两个月的使用时长。图里本周的前台时长是 **52 小时 57 分**，只比上周少了 35 分钟。再看右下角的应用排行，Visual Studio Code 的使用时长减少了 17.9%，Word 却增加了 13.2%。

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/patterns-dark.webp">
  <img src="docs/images/patterns.webp" width="100%" alt="使用规律周视图。左上角的作息热图标出周一 15 点到 16 点的活跃高峰，下方对比这周和上周的每日前台时长与应用排行。">
</picture>

想看哪一天变化最大，先对照左下角的两组柱子。再看上方的作息热图，点一个有记录的格子，就能回到那天对应的小时。月视图里的一个格子可能对应好几个星期一，点击时会打开最近一次有记录的那天。

### 这个月，时间花在哪儿了？

在「报告 → 月」打开一期月刊，点「对比」看看日均活跃时长比上月多了还是少了。下半月用开发工具的时间占比更高吗？点「全部数据」，对照「上半月 → 下半月」表里「开发」这一行的两个百分比。

日报、周刊和月刊都能按日期或标题搜索，也能全屏翻阅。想分享某一期，可以在页尾点「写一句话」加上留言，再复制长图或保存为 PNG。配置好 AI 后，还可以给往期报告单独生成解读，不会改动原有统计。

Snoop 启动时会自动补齐昨天、上周和上月符合条件的报告。更早的空缺可以选中日期后手动生成。

### 年底，翻开自己的手账

在「报告 → 年」可以先看[手账封面](docs/images/annual.webp)。**每年只能封存一次。** 打开封面不会生成手账，确认封存后只收录截至当时的记录，最晚到该年结束。活跃不足 14 天时只会得到一枚短笺。想收齐全年记录，可以等跨年后再确认。完整手账支持分享明信片和年度全览。[查看生成条件和分享选项](docs/报告与年度手账.md)

## 安装

> **升级到 1.0 前，请先备份。** 在设置里找到数据库路径，从托盘退出 Snoop，再备份 `snoop.db` 所在的整个文件夹。新版首次启动时会自动加密数据库，旧版无法直接打开加密后的文件。

从 [GitHub Releases](https://github.com/Nerakolox/Snoop/releases/latest) 的 **Assets** 下载对应安装包。Windows 安装包尚未签名；macOS 签名和公证情况以对应版本的发行说明为准。请核对来源，并用同一版的 `checksums.txt` 校验 SHA-256。

| 系统 | 文件名后缀 | 安装与首次启动 |
| --- | --- | --- |
| Windows 10/11 x64 | `_x64-setup.exe` | 运行安装程序，按提示确认管理员权限。如果在使用 ACE 等反作弊系统的游戏中发现键鼠活动漏记，可尝试从托盘退出 Snoop，再以管理员身份启动。 |
| macOS（Apple Silicon） | `_aarch64.dmg` | 将 Snoop 拖入「应用程序」。打开后点击「前往授权」，将悬浮窗里的 Snoop 拖到「输入监控」列表并打开开关。 |

**Windows 管理员自启**默认关闭。如果手动以管理员身份运行有效，可在「设置 → 通用」打开「开机自启」和「以管理员身份自启」。使用当前管理员账户确认授权后，可按提示立即以管理员身份重启生效；之后每次登录（经 Windows 任务计划程序，仍只显示托盘图标，通常无需每次确认）或再次启动 Snoop 都会保持管理员权限。关闭「以管理员身份自启」或关闭「开机自启」时，也可按提示立即重启恢复普通权限，并移除对应的计划任务。

**Linux 仍在适配中**，暂不提供正式安装包。X11 与 Wayland 的采集能力不同，详见 [Linux 测试说明](integrations/linux/README.md)。

从 1.0 起，Snoop 的 macOS 正式版在发布前须经 Developer ID 签名和 Apple 公证。**首次打开 Snoop 通常无需执行终端命令，也无需关闭系统安全保护。**

**在 macOS 上更新 Snoop，通常无需重新授权「输入监控」。** 如果你用的是 0.4.0 或更早的版本，这次升级可能还需要授权一次。

仅当旧授权失效时，才需要用「−」移除旧条目，再添加新版。系统不接受拖放时，用「+」添加或从列表选择 Snoop。若系统提示退出并重新打开，请按提示操作。[排查 macOS 授权](docs/macos-notes.md#辅助功能与输入监听)

**关闭窗口后，Snoop 默认在托盘继续记录。** 从托盘菜单选择「退出」可以停止运行。也可以在「设置 → 通用」把关闭行为改为「直接退出」。

**暂停或排除应用。** 在「设置 → 采集与数据」关闭「活动采集」或编辑「忽略名单」。旧版入口叫「采集」。未识别按键也会按暂停状态和忽略名单过滤。多设备与可编程侧键的计数规则见[采集与存储](src-tauri/README_IMPLEMENTATION.md#多设备和国际配列)。

**界面语言默认跟随系统。** 支持简体中文、英语、日语和韩语。中文系统使用简体中文，未支持的系统语言使用英语。可在「设置 → 通用 → 外观 → 界面语言」切换，选择会自动保存。

## 隐私与数据

**会记下我打了什么字吗？** 常规采集按最长 5 秒的时间段，把前台应用名、标识、各键位次数和鼠标统计写入本机 SQLite。活动库不保存输入正文或逐键顺序。Snoop 不会在采集时截屏、读取剪贴板或使用麦克风、摄像头。开发模式下的「键盘映射测试」会实时显示最近的按键事件。

**什么时候联网？** Snoop 会检查更新、获取更新日志。这些请求不附带活动记录。Windows 会下载并校验更新包，macOS 会提示手动下载并替换应用。Snoop 没有云同步。

<details>
<summary><strong>开启 AI 后，哪些数据可以发给服务商？</strong></summary>

在「设置 → 通用」开启「AI 功能」，再到「AI → 服务与功能」配置服务商和单项功能。「隐私边界」设置允许发送的数据上限。「调用记录」能查看请求原文和发送状态。

- **T0** 使用本地模板。手动测试连接仍会联系服务商。
- **T1** 允许发送统计数字，应用名换成代号。
- **T2** 允许发送真实应用名。AI 分类还会发送分类名称和描述。窗口标题需要单独授权，默认关闭。

权限不足时跳过对应请求。例如年度手账的 AI 润色需要 T2，未授权时沿用本地文案。

</details>

<details>
<summary><strong>数据库存在哪里？导出和清除会影响哪些内容？</strong></summary>

在「设置 → 采集与数据 → 本地数据」查看数据库路径。正式版默认位置如下。

- Windows 为 `%APPDATA%\org.feedra.snoop\snoop.db`
- macOS 为 `~/Library/Application Support/org.feedra.snoop/snoop.db`

活动数据库使用 SQLCipher 加密。首次运行新版时，Snoop 会自动把旧版明文库迁移到同目录的临时加密库，校验并完成表结构升级后再替换原文件。请预留磁盘空间并关闭其他正在访问数据库的工具。旧版应用无法直接打开升级后的数据库。旧版本留下的 `.bak` 和手动导出的文件不会自动加密。

数据库密钥由本机随机生成，macOS 存入钥匙串，Windows 使用当前账户的 DPAPI 保护并保存在同目录的 `db_key.dat`。**只复制数据库不够恢复数据**。重装系统或换机前，请先导出 SQLite 并妥善保管。密钥丢失时，Snoop 无法代为恢复。

「设置 → 采集与数据 → 本地数据」支持导出和导入数据：

- **导出 JSON**：只含应用标识和部分活动统计，无法恢复完整数据库。Windows 上的标识可能包含完整文件路径，分享前请检查。
- **导出 SQLite**：将已写入数据库的全部数据保存为可独立打开的 `.db` 文件，包括按键明细、报告、分类和 AI 调用记录，不含单独保存的 API 密钥和应用设置。**文件未加密**，可能包含 AI 请求原文，请妥善保管。导出时请选择新文件名。
- **导入数据**：选择来源应用，再点击选择文件或将文件拖入虚线框。目前仅支持 Snoop 导出的未加密 SQLite 快照。预览会显示版本信息，没有版本信息的旧快照按兼容模式检查。
  - **增量合并（默认）**：预览列出各类记录的文件总数、预计新增和跳过数量。只补充缺少的记录，冲突时保留本地数据。重复导入不会重复累计时长或按键次数，合并后无需重启。
  - **完整替换**：选择「导入并重启」后，Snoop 会在启动时将当前数据库备份为 `snoop.db.pre-import-*.bak`，再用导入的快照替换本地数据并重新加密。

「清除数据」删除活动记录、按键明细和心跳，**保留报告、分类和 AI 调用记录**。未识别按键计数可在「设置 → 键盘配列」单独清除，AI 日志可在「AI → 调用记录」清空。详见[采集与存储](src-tauri/README_IMPLEMENTATION.md)。

</details>

## 从源码运行

[![主分支持续集成](https://github.com/Nerakolox/Snoop/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/Nerakolox/Snoop/actions/workflows/ci.yml)

准备 Node.js 22.12+ 和 Rust stable。Windows 需要 Visual Studio Build Tools 的「使用 C++ 的桌面开发」工作负载和 Perl（用于构建内置 OpenSSL），macOS 需要 Xcode Command Line Tools。在仓库根目录运行以下命令。

```bash
npm ci
npm run dev
```

`npm run dev` 加载 Tauri 开发配置，数据库位于独立的 `org.feedra.snoop.dev` 目录。前端使用 React、TypeScript 和 Vite，桌面端使用 Tauri 2、Rust 和 SQLite。

```bash
npm run build
cargo test --manifest-path src-tauri/Cargo.toml --lib --locked
```

先构建前端，再运行 Rust 测试。打包桌面应用可用 `npm run tauri build`。更多入口见[开发文档](docs/README.md)和[打包与发布](docs/打包与发布.md)。

## 反馈与许可

欢迎[提交 Issue](https://github.com/Nerakolox/Snoop/issues) 或加入 [Snoop 的猫（Bug）窝](https://qm.qq.com/q/PmKmgf3aQC)。请附上系统、Snoop 版本和复现步骤，遮盖应用路径、活动记录和请求原文。

代码采用 [MIT 许可](LICENSE)，© 2026 [Duskbit](https://duskbit.dev)。Snoop 的品牌、猫的形象与文案人格由本项目所有，请勿用于同类产品。

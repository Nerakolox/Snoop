<h1 align="center">
  <img src="src/assets/snoop-icon.png" width="72" height="72" alt=""><br>
  Snoop
</h1>

<p align="center">
  <strong>本地优先的桌面活动记录工具</strong><br>
  自动统计应用时长和键鼠活动。沿时间线回看一天，或把一年的记录装订成手账。
</p>

<p align="center">
  <a href="https://github.com/Nerakolox/Snoop/releases/latest"><img src="https://img.shields.io/github/v/release/Nerakolox/Snoop?color=6c63d6" alt="最新版本"></a>
  <a href="https://github.com/Nerakolox/Snoop/releases"><img src="https://img.shields.io/github/downloads/Nerakolox/Snoop/total?color=13866f" alt="发行附件总下载量"></a>
  <a href="https://github.com/Nerakolox/Snoop/actions/workflows/build.yml"><img src="https://github.com/Nerakolox/Snoop/actions/workflows/build.yml/badge.svg?branch=main" alt="安装包构建状态"></a>
  <a href="#安装"><img src="https://img.shields.io/badge/platform-Windows%20%7C%20macOS-56637c" alt="Windows &amp; macOS"></a>
  <a href="LICENSE"><img src="https://img.shields.io/github/license/Nerakolox/Snoop?color=51637d" alt="开源许可"></a>
</p>

<p align="center">
  <a href="https://github.com/Nerakolox/Snoop/releases/latest"><strong>下载 Snoop</strong></a> ·
  <a href="README.en.md">English</a> ·
  <a href="#隐私与数据">隐私与数据</a> ·
  <a href="docs/README.md">项目文档</a> ·
  <a href="https://github.com/Nerakolox/Snoop/issues">反馈问题</a>
</p>

> [!IMPORTANT]
> **UI 视觉重构中**
>
> 以下截图来自开发版，使用示例数据。已发布版本的界面和菜单名称可能有所不同。

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/images/overview-dark.webp">
    <img src="docs/images/overview.webp" width="100%" alt="Snoop 今日概览。分时图对比前台时长和活跃输入，下方显示键鼠统计、应用排行和分类占比。">
  </picture>
</p>

**为什么前台有 9 小时 54 分，活跃输入却只有 4 小时 45 分？** 读长文时，即使你没动键鼠，浏览器也一直在前台。只有按键、点击或滚动的时段才计入活跃时长。单纯移动鼠标会增加里程，但不增加活跃时长。

**AI 默认关闭。** 统计、分类、报告和年度手账都可以在本机完成。侧栏的猫也有自己的台词，点一下就换一句。

## 安装

从 [GitHub Releases](https://github.com/Nerakolox/Snoop/releases/latest) 的 **Assets** 下载对应安装包。安装包未做发行签名，请先核对来源，并用同一版的 `checksums.txt` 校验 SHA-256。

- **Windows 10/11 x64** 下载以 `_x64-setup.exe` 结尾的安装包，运行后按提示确认管理员权限。
- **macOS（Apple Silicon）** 下载以 `_aarch64.dmg` 结尾的文件，将 Snoop 拖入「应用程序」。打开 Snoop，点击「前往授权」，将悬浮窗里的 Snoop 拖到「输入监控」列表并打开开关。如果更新后旧授权失效，先用「−」移除旧条目。系统不接受拖放时，用「+」添加或从列表选择 Snoop。

**界面语言默认跟随系统。** 支持简体中文、英语、日语和韩语。中文系统使用简体中文，未支持的系统语言使用英语。可在「设置 → 通用 → 外观 → 界面语言」手动切换，选择会自动保存。

**关闭窗口后，Snoop 默认在托盘继续记录。** 要停止运行，请从托盘菜单选择「退出」，或在「设置 → 通用」把关闭行为改为「直接退出」。

**只想暂停或排除某个应用？** 在「设置 → 采集与数据」关闭「活动采集」或编辑「忽略名单」。旧版入口叫「采集」。未识别按键也按暂停状态和忽略名单过滤。多设备与可编程侧键的计数规则见[采集与存储](src-tauri/README_IMPLEMENTATION.md#多设备和国际配列)。

## 从一天到一年

<table>
  <tr>
    <td width="50%" valign="top">
      <picture>
        <source media="(prefers-color-scheme: dark)" srcset="docs/images/timeline-dark.webp">
        <img src="docs/images/timeline.webp" alt="每个应用占一行，色块显示使用时段和键鼠活动强度">
      </picture>
      <br><strong>时间线</strong><br>
      点击概览分时图上的柱子，直接跳到那一小时。放大时间轴，查看各应用的使用顺序和活动强度。
    </td>
    <td width="50%" valign="top">
      <picture>
        <source media="(prefers-color-scheme: dark)" srcset="docs/images/heatmap-dark.webp">
        <img src="docs/images/heatmap.webp" alt="87 键 3D 键盘热力图、按键排行和鼠标各键点击次数">
      </picture>
      <br><strong>键鼠输入</strong><br>
      按应用筛选，点键帽查看次数和时段分布。支持 2D 和 3D 视图、87 键和 104 键，以及自定义 KLE 配列。
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <picture>
        <source media="(prefers-color-scheme: dark)" srcset="docs/images/patterns-dark.webp">
        <img src="docs/images/patterns.webp" alt="按星期和小时排列的作息热图、本周和上周的逐日时长对比">
      </picture>
      <br><strong>使用规律</strong><br>
      对比两周或两个月的使用时长。点作息热图中有记录的格子，可以回到对应时段的时间线。
    </td>
    <td width="50%" valign="top">
      <img src="docs/images/annual.webp" alt="年度手账封面，封存前提示统计范围和生成限制">
      <br><strong>报告与年度手账</strong><br>
      按日期或标题搜索日报、周刊和月刊，全屏翻阅或导出 PNG。在「报告 → 年」打开年度手账，分享明信片或年度全览。
    </td>
  </tr>
</table>

**年度手账每年只能封存一次。** 只看封面不会生成手账。确认后，手账只收录截至当时的记录，最晚到该年结束。活跃不足 14 天时只会得到一枚短笺。想收齐全年记录，可以等跨年后再确认。[查看生成条件和分享选项](docs/报告与年度手账.md)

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

导出的 JSON 含应用标识和部分活动统计，无法恢复完整数据库。Windows 上的标识可能包含完整文件路径，分享前请检查。

「清除数据」删除活动记录、按键明细和心跳，**保留报告、分类和 AI 调用记录**。未识别按键计数可在「设置 → 键盘配列」单独清除，AI 日志可在「AI → 调用记录」清空。详见[采集与存储](src-tauri/README_IMPLEMENTATION.md)。

</details>

## 从源码运行

[![主分支持续集成](https://github.com/Nerakolox/Snoop/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/Nerakolox/Snoop/actions/workflows/ci.yml)

准备 Node.js 22.12+ 和 Rust stable。Windows 需要 Visual Studio Build Tools 的「使用 C++ 的桌面开发」工作负载，macOS 需要 Xcode Command Line Tools。在仓库根目录运行以下命令。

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

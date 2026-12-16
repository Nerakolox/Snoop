# Snoop

> [!IMPORTANT]
> **UI 视觉重构中**

中文 | [English](README.en.md) · [下载](https://github.com/Nerakolox/Snoop/releases) · [项目文档](docs/README.md)

[![Release](https://img.shields.io/github/v/release/Nerakolox/Snoop)](https://github.com/Nerakolox/Snoop/releases)
![Platform](https://img.shields.io/badge/platform-Windows%20%7C%20macOS-lightgrey)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

**Snoop 是一款本地优先的桌面活动记录工具。** 它在后台统计前台应用、按键次数和鼠标活动。你可以沿时间线回看一天，按应用查看键盘热力图，也可以把一年的记录做成手账。侧栏还有一只爱吐槽的猫。

记录和报告默认保存在本机。**AI 默认关闭**，不配置也能查看统计、生成报告和年度手账。

| 概览 | 时间线 | 输入 |
| --- | --- | --- |
| ![概览与应用排行](docs/images/overview.png) | ![按应用排列的时间线](docs/images/timeline.png) | ![输入页的二维键盘热力图](docs/images/heatmap.png) |

以上是早期版本的实机截图，当前界面已有调整。

## 安装与首次使用

在 [GitHub Releases](https://github.com/Nerakolox/Snoop/releases) 下载对应的安装包。当前发布流程提供两种构建。

| 平台 | 安装包 | 首次使用 |
| --- | --- | --- |
| Windows 10/11 x64 | `Snoop_<版本>_x64-setup.exe` | 运行安装程序，按系统提示确认管理员权限 |
| macOS · Apple Silicon | `Snoop_<版本>_aarch64.dmg` | 将 Snoop 拖入「应用程序」，在「系统设置 → 隐私与安全性 → 辅助功能」中授权键鼠监听 |

安装包未做发行签名。遇到系统提示时，请先核对下载来源和同一版 Release 附带的 `checksums.txt`。当前没有 Intel Mac 或 Linux 的发布包。

- **关闭窗口**默认缩到托盘，后台继续记录。要结束程序，选托盘菜单里的「退出」，也可以在「设置 → 通用」更改关闭按钮行为。
- **暂停记录**时，在「设置 → 采集」关闭采集开关。只想排除某个应用时，把它加入忽略名单。未识别按键的全局计数独立累计，在这两种情况下仍可能增加。
- **更新**时，Windows 会在后台下载并校验安装包，可选择「重启安装」。macOS 会提示手动下载并替换应用。

## 怎么看记录

| 页面 | 可以做什么 |
| --- | --- |
| 概览 | 按日、周、月查看前台时长、应用排行、分类占比和活动节奏 |
| 时间线 | 每个应用占一行。缩放、拖动时间轴，展开或压缩没有记录的时段 |
| 输入 | 查看按键热力图、常用键和鼠标统计。在设置里切换 2D / 3D、87 键 / 104 键，或导入自定义 KLE JSON 配列 |
| 规律 | 对比本周与上周、本月与上月，查看键鼠比、应用排行和星期 × 小时作息热力图 |
| 报告 | 翻阅日、周、月报，重新生成或导出图片。在「年」里打开年度手账 |
| 设置 | 管理应用分类、外观、开机自启、数据和可选 AI 功能 |

**前台时长和活跃时长为什么不同？** 阅读文档时，应用一直在前台。只有发生按键、点击或滚轮输入的时间段才计入报告的活跃时长。单纯移动鼠标会增加移动距离，不增加活跃时长。概览里的分类占比也按活跃时长计算。

### 年度手账

在「报告 → 年」打开封面，**确认封存后才会生成**。统计截至确认时，最晚到该年结束。活跃不足 14 天只生成一枚短笺。每年只能封存一次，之后的记录不会补入。想看到完整的一年，可以等到年末过后再确认。

完整手账可以导出明信片和年度全览。全览默认展示活跃日历，切换到「常用应用」会显示应用名和图标，分享前请检查预览。

## 隐私与数据

**本机记录了什么？** Snoop 把前台应用名称、标识和键鼠统计按短时间段写入 SQLite。每段最长 5 秒，切换应用时可以更短。键盘热力图使用各键位的次数，活动库不保存逐次按键顺序或输入正文。常规采集不读取剪贴板、不截屏，也不使用麦克风或摄像头。开发模式的「键盘映射测试」会在界面上实时显示最近的按键事件。

**什么时候会联网？** 应用会检查更新、获取更新日志，Windows 还会下载更新包。这些请求不携带活动记录。Snoop 没有云同步或手机端。

**开启 AI 后会发什么？** 在「设置 → AI 功能」开启后，可在侧栏「AI → 服务」配置服务商。使用 AI 时，部分数据会发给你选择的服务商。「AI → 隐私」可限制数据层级、逐项关闭功能。「AI → 记录」可查看请求内容和发送状态。

- T0 使用本地模板。T1 允许发送统计数字，应用以代号表示。T2 允许包含真实应用名，AI 分类还会发送分类名称和描述。窗口标题有独立的授权开关，默认关闭。
- 需要更高层级的功能会跳过 AI 请求。例如年度手账的 AI 润色需要 T2，未授权时使用本地文案。手动「测试连接」会单独联系服务商。

**数据放在哪里？** 正式版的 `snoop.db`、配置和图标缓存位于以下目录。

- Windows — `%APPDATA%\org.feedra.snoop\`
- macOS — `~/Library/Application Support/org.feedra.snoop/`

「设置 → 导出数据」生成的 JSON 包含应用标识和部分活动统计，无法用来恢复完整数据库。「清除数据」会删除活动记录、按键明细和心跳，**会保留已生成的报告、分类和 AI 审计日志**。未识别按键和 AI 日志有各自的清除入口。详见[采集与存储](src-tauri/README_IMPLEMENTATION.md)。

## 从源码运行

使用 Node.js 22.12+（CI 使用 22 系列）和 Rust stable。Windows 需要 Visual Studio Build Tools 的 C++ 桌面开发工作负载，macOS 需要 Xcode Command Line Tools。

在仓库根目录运行以下命令。

```bash
npm ci
npm run dev
```

`npm run dev` 加载开发配置，使用独立的 `org.feedra.snoop.dev` 数据目录。前端使用 React 19、TypeScript 和 Vite，桌面端使用 Tauri 2、Rust 和 SQLite。

| 命令 | 用途 |
| --- | --- |
| `npm run build` | TypeScript 检查和前端构建，生成 `dist/` |
| `cargo test --manifest-path src-tauri/Cargo.toml --lib --locked` | 运行 Rust 库测试，先构建前端 |
| `npm run tauri build` | 在本机打包桌面应用 |

开发入口见[文档索引](docs/README.md)。发布新版请按[打包与发布](docs/打包与发布.md)操作。

## 反馈与许可

欢迎提交 [Issue](https://github.com/Nerakolox/Snoop/issues) 或加入 [Snoop 的猫（Bug）窝](https://qm.qq.com/q/PmKmgf3aQC)。反馈时请遮盖应用路径、请求内容和个人记录。

代码采用 [MIT 许可](LICENSE)，© 2026 [Duskbit](https://duskbit.dev)。Snoop 的品牌、猫的形象与文案人格由本项目所有，请勿用于同类产品。

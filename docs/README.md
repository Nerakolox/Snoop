# Snoop 开发文档

安装和使用见[中文首页](../README.md)或 [English guide](../README.en.md)。开发前请按 [AGENTS.md](../AGENTS.md) 的约定阅读 [CLAUDE.md](../CLAUDE.md)，尤其是 PageShell 和窗口样式的限制。

| 任务 | 指南 |
| --- | --- |
| 核对页面跳转、时间范围和应用筛选 | [页面功能与交互关系](页面功能与交互关系.md) |
| 排查键鼠采集、统计差异或数据清理 | [采集与存储](../src-tauri/README_IMPLEMENTATION.md) · [macOS 权限与钥匙串](macos-notes.md) |
| 核对缺期、重新生成、年度封存或导出 | [报告与年度手账](报告与年度手账.md) |
| 设置只读 MCP 服务、分配客户端权限与连接 AI 助手 | [MCP 设计与接入](mcp-design.md) |
| 构建安装包、发布版本或排查更新 | [打包与发布](打包与发布.md) |
| 查找待验证问题和历史版本变更 | [验证清单](tech-debt.md) · [更新日志](../src/changelog/changelog.json) |
| 构建独立浏览器插件或了解与 Snoop 的融合设计 | [加载与使用](../browser-extension/README.md) · [可行性调研](browser-extension-feasibility.md) · [融合方案](browser-extension-plan.md) · [阶段二连接与同步](browser-extension-phase-2.md) · [阶段三数据融合与规则治理](browser-extension-phase-3.md) · [配置开发版 Native Host](browser-native-host.md) |

## 本地开发

先按[源码运行说明](../README.md#从源码运行)安装依赖。以下命令在仓库根目录执行。

| 命令 | 用途 |
| --- | --- |
| `npm run dev` | 启动桌面应用，加载[开发配置](../src-tauri/tauri.dev.conf.json)，使用独立的开发数据库 |
| `npm run vite` | 仅启动前端。访问端口 1420 的 `/kb3d-preview.html` 或 `/annual-preview.html` 预览键盘或手账。主应用的数据查询依赖 Tauri |
| `npm run build` | 检查类型并构建前端，默认不包含独立预览页 |
| `cargo test --manifest-path src-tauri/Cargo.toml --lib --locked` | 前端构建完成后运行 Rust 库测试，见 [CI](../.github/workflows/ci.yml) |

直接执行 `npm run tauri dev` 会跳过开发配置，可能读写正式版数据。macOS 上两个版本共用 AI 密钥的钥匙串条目，在开发版修改或清除密钥也会影响正式版。

## 代码入口

- [页面路由](../src/App.tsx)、[侧栏](../src/components/Sidebar.tsx)和[导航状态](../src/store/context.tsx)控制页面与筛选。[PageShell](../src/components/PageShell.tsx)负责布局，外观见[主题变量](../src/styles/tokens.css)。
- [前端数据请求](../src/data/client.ts)经 Tauri 调用[后端命令](../src-tauri/src/commands.rs)。命令注册、采集启动、托盘和更新检查集中在 [lib.rs](../src-tauri/src/lib.rs)。
- [应用分类](../src-tauri/src/app_classify/engine.rs)处理归类。[AI 数据分级](../src-tauri/src/ai/envelope.rs)控制外发范围。更改外发字段时一并核对[审计记录](../src-tauri/src/ai/audit.rs)和[隐私预览](../src/components/ai/AIPrivacy.tsx)。

## 更新首页截图

两份 README 共用 [images](images/) 中的 WebP。首图 `snoop.webp` 组合了[猫咪插画](../src/components/overview/CatNote.tsx)、概览和 3D 键盘。正文的 `timeline-detail.webp` 截取时间刻度和前三个应用，`heatmap.webp` 和 `patterns.webp` 分别展示键鼠输入和使用规律的完整界面。四张图都要同步更新 `-dark` 深色版。原始截图的窗口为 1280 × 860，按两倍像素密度截取。

概览、时间线和键鼠输入使用同一天的公开示例数据，使用规律选取对应的一周。避免拍到真实应用路径、活动记录和请求内容。更新后核对正文里的时长、活跃高峰、按键次数和周对比数据，检查中英文替代文本和深浅主题。若同步修改了产品行为，也请更新 [llms.txt](../llms.txt)。

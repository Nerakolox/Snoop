# Snoop 项目文档

第一次使用请看[中文说明](../README.md)或 [English guide](../README.en.md)。按 [AGENTS.md](../AGENTS.md) 的约定，开发前先读 [CLAUDE.md](../CLAUDE.md)，其中列出了 PageShell 布局约定和不能改动的窗口样式。

## 按任务查找

| 想做什么 | 从这里开始 |
| --- | --- |
| 了解计划与已交付功能 | [路线图](../ROADMAP.md) · [逐版更新日志](../src/changelog/changelog.json) |
| 排查统计、采集权限、导出与清理 | [采集与存储](../src-tauri/README_IMPLEMENTATION.md) · [macOS 平台笔记](macos-notes.md) |
| 理解报告的自动生成、年度封存与分享 | [报告与年度手账](报告与年度手账.md) |
| 检查构建、发布安装包或排查更新 | [打包与发布](打包与发布.md) |
| 查看待核实的问题和设计取舍 | [技术债与验证清单](tech-debt.md) |
| 维护产品截图、主题或键盘模型 | [截图说明](images/README.md) · [当前主题变量](../src/styles/tokens.css) · [3D 键帽实现](../src/three/keycap.ts) |
| 回溯某次改版 | [历史工单、交接与审计](archive/README.md) |

[早期主题样例](snoop-tokens-demo.html)内嵌了旧色值，[Cherry 键帽建模说明](DESIGN/CHERRY_PROFILE_CAD_SPEC.md)保留了原型尺寸和验收设想。查当前配色和几何参数时，请以上表中的实现为准。

## 本地开发

环境要求和构建命令见[项目首页](../README.md#从源码运行)。在仓库根目录执行 `npm ci`，再按用途选择入口。

| 入口 | 用途 |
| --- | --- |
| `npm run dev` | 启动完整桌面应用，使用[开发配置](../src-tauri/tauri.dev.conf.json)和独立的开发数据库 |
| `npm run vite` | 仅启动前端开发服务器，默认端口 1420。可打开 `/kb3d-preview.html` 或 `/annual-preview.html` |
| `npm run build` | 类型检查并构建正式前端，默认不包含两个独立预览页 |
| `cargo test --manifest-path src-tauri/Cargo.toml --lib --locked` | 构建前端后执行 Rust 库测试。参见 [CI](../.github/workflows/ci.yml) |

直接执行 `npm run tauri dev` 会跳过 `tauri.dev.conf.json`，可能读写正式版的数据目录。开发时优先使用 `npm run dev`。macOS 的 AI 密钥使用固定的钥匙串条目，详见[平台笔记](macos-notes.md)。

## 代码入口

- [页面路由](../src/App.tsx)和[侧栏](../src/components/Sidebar.tsx)决定可见页面。[PageShell](../src/components/PageShell.tsx)和[配套样式](../src/styles/page-shell.css)负责主视图布局。
- [前端数据请求](../src/data/client.ts)经 Tauri 调用[后端命令](../src-tauri/src/commands.rs)。命令注册、采集启动、托盘和更新检查集中在 [lib.rs](../src-tauri/src/lib.rs)。
- [应用分类](../src-tauri/src/app_classify/engine.rs)与 [AI 数据分级](../src-tauri/src/ai/envelope.rs)分别处理归类和外发限制。更改外发字段时还要核对[审计记录](../src-tauri/src/ai/audit.rs)及 [AI 设置页](../src/components/ai/AISettings.tsx)。

## 维护时一起检查

1. 页面名称、安装平台或隐私行为变动时，同步[中文首页](../README.md)、[英文首页](../README.en.md)和 [llms.txt](../llms.txt)。图片变动时核对两种语言的表格和替代文本。
2. 统计或报告规则变动时，在对应说明中更新条件、例外和代码入口。版本细节写进更新日志，路线图只列主要进展。
3. 发布方式变动时，按工作流实际执行顺序更新发布手册。历史执行单留在 [archive](archive/README.md)，仍需跟进的问题单独列入验证清单。

# 技术债与验证清单

[文档索引](README.md) · [产品路线图](../ROADMAP.md) · [原生平台检查点](macos-notes.md)

优先级表示排查顺序。以下检查项需要在目标系统上验证。

## 需要验证

| 优先级 | 场景 | 验证方法 |
| --- | --- | --- |
| 高 | macOS 全局输入 | 按[平台笔记](macos-notes.md)检查首次授权、授权后自动开始采集、切换前台应用和唤醒后的按键与点击计数。检查只读 CGEventTap 对拖动、重复、左右修饰键和不同配列的处理 |
| 中 | 日常报告和侧栏猫 | 用连续多周的测试数据核对周报作息、月报上下半月变化和切月高亮。分别在 AI 关闭、已配置和调用失败时检查[侧栏文案](../src/ai/quip.ts)及[今日留意](../src/ai/notice.ts)的日期归属 |
| 中 | 报告和手账导出 | 在 Windows 与 macOS 对照预览和保存的 PNG，检查长报告底部、字体、图标、明信片和全览图。测试「常用应用」开关及复制失败后保存图片的路径 |
| 低 | AI 服务配置对齐 | 在最小窗口宽度和不同缩放比例下检查[模型服务](../src/components/ai/AISettings.tsx)的长地址、模型名和密钥按钮是否被截断。切换标签后检查草稿和保存状态 |

## 浏览器插件阶段三待办

2026-12-23 记录，代码在提交 `82ff776`，设计见[阶段三文档](browser-extension-phase-3.md)。问题来自代码审查，除注明外都没有实机复现。

### 先验证再发布

- [ ] **编译并测试 Rust**。最后一轮修改后没有编译过。在 `src-tauri` 和 `src-tauri/native-host` 分别运行 `cargo test`。重点看重连顶替、配对等待、清除后补传、报告快照失效和 v1 / v2 升级到 v4 的用例。
- [ ] **重新构建插件**。在 `browser-extension` 运行 `npm run build:dev` 并重新加载。旧的 `dist`、`dist-dev` 会发送同步范围之外的网站图标。
- [ ] **跑插件联调**。`npm run test:desktop`（需要 cargo）和 `npm run test:browser` 都没有运行。单测 123 个已通过。
- [ ] **看一遍实际界面**。网站页、时间线子泳道、概览卡片、报告章节和设置页都没有截图验收。覆盖日 / 周 / 月、深浅主题、窄窗口、框选日期、空状态和英日韩文案。
- [ ] **先备份 `browser.db`**。首次运行会升级到 v4，旧版桌面端之后无法打开。

### 功能缺口

- [ ] **Windows 识别浏览器**。[`detect_parent_browser`](../src-tauri/native-host/src/windows.rs) 直接返回空，同时使用 Chrome 和 Edge 时可能归错，目前靠手动绑定。需要在 `native-host/Cargo.toml` 启用 `Win32_System_Diagnostics_ToolHelp`。
- [ ] **正式版接入**。`PRODUCTION_ORIGINS` 为空，商店扩展 ID、宿主注册和安装包接入都未完成，见[融合方案](browser-extension-plan.md)。

### 后端问题

| 优先级 | 问题 | 位置与改法 |
| --- | --- | --- |
| 中 | 清除一天或一个来源会删掉全部报告网站快照。若对应的应用记录早已清除，旧报告的网站章节无法重算 | [store.rs](../src-tauri/src/browser_sync/store.rs) 的 `clear`、`clear_range`、`update_source`。前两处可复用 `delete_overlapping_snapshots`，只删有重叠的周期 |
| 中 | macOS 上 Chrome / Edge 安装的网页应用算作浏览器前台，时长全进「无网站记录」 | [browser_fusion.rs](../src-tauri/src/browser_fusion.rs) 的 `classify_browser_family`。排除 `com.google.chrome.app.` 和 `com.microsoft.edgemac.app.` 前缀，先在实机核对 bundle ID，并同步改阶段三文档的匹配规则 |
| 中 | 桌面端清除某网站后，插件重连会再次发来它的图标，域名重新留在 `site_icons`。旧版插件多发的图标也会留到下次清除 | [browser_sync.rs](../src-tauri/src/browser_sync.rs) 的 `icons`。只接收在 `site_facts` 中有记录或正在浏览的域名，启动时清理一次孤立图标 |
| 低 | 忽略名单接受无效的 punycode（如 `xn--test.com`），插件会拒收整份规则，所有浏览器停止同步。规则过多时也可能超过 256 KiB 帧上限 | `browser_sync.rs` 的 `valid_rule_host`、`set_ignored_domains`。校验域名并限制序列化后的大小 |
| 低 | 连接空闲超过 120 秒被清理后，插件收到不可重试的 `invalid_connection`，要手动重连。怀疑 Windows 睡眠唤醒会触发 | `browser_sync.rs` 的 `Receiver::handle`。未知客户端改为可重试，已解绑的来源仍由 `resume` 拒绝 |
| 低 | 在午夜切换夏令时的地区，当天起点可能差一小时。前端的日和周也按固定 24 小时计算 | `browser_fusion.rs` 的 `local_datetime_ms`，[ranges.ts](../src/data/ranges.ts) 的 `toMs` |

### 前端问题

| 优先级 | 问题 | 位置与改法 |
| --- | --- | --- |
| 中 | 启动时浏览器服务还没就绪，侧栏「网站」入口和概览卡片可能不出现，切回窗口才恢复 | [Sidebar.tsx](../src/components/Sidebar.tsx)、[WebsiteBreakdown.tsx](../src/components/overview/WebsiteBreakdown.tsx)。未就绪时重试几次，或由后端发就绪事件 |
| 中 | 没装插件的人也会看到「网站」入口并多跑查询。开发版已如此，正式版填入扩展 ID 后也会出现 | 同上。只判断 `hasSources` 和 `hasRecords`，首次出现来源时刷新。阶段三文档写的是「可用或有记录」，需一起改 |
| 低 | 两批图标请求重叠时，后一批结果被丢弃，继续显示首字母 | [browserFusion.ts](../src/data/browserFusion.ts) 的 `flushSiteIconBatch`。改用只在 `resetSiteIconCache` 时变化的计数 |
| 低 | 网站数据刷新失败一次，时间线的展开箭头和子泳道会暂时消失 | [Timeline.tsx](../src/pages/Timeline.tsx) 的 `fetchWebsiteTimeline` 失败分支。保留同一天的上次结果 |
| 低 | 展开子泳道后，底部「还有几个应用」的提示可能不准 | `Timeline.tsx` 的 `updateCount`。依赖加上 `websiteLanes`，并检查剩余滚动高度 |
| 低 | 设置页选好起止日期后，读屏软件分不清哪个是开始、哪个是结束 | [DatePicker.tsx](../src/components/shared/DatePicker.tsx) 增加无障碍标签参数 |

### 待决定

- 概览没有选中浏览器时也显示网站卡片，阶段三文档写的是仅在选中浏览器时显示。改代码还是改文档。
- 时间线左侧留白至少 25px，给展开箭头用。没有网站数据的窄窗口也会受影响，确认是否接受。

## 已知限制与取舍

### 采集暂停和忽略名单的范围

[采集线程](../src-tauri/src/activity_tracker.rs)在输入回调跳过暂停期间的事件。结算时，未映射键和常规键鼠统计都受暂停及忽略名单过滤。前台切换通知仍有延迟，实机应验证快速切换和暂停边界。

### 侧栏零强度状态

[SidebarLive](../src/components/sidebar/SidebarLive.tsx)把近两分钟没有桶和有桶但强度为零的情况都交给零档文案。[强度标签](../src/analytics/constants.ts)仍显示「挂机中」。数据可以区分「没有记录」与「有前台记录、没有输入」，但无法直接证明人是否离开。调整措辞时同时核对本地模板和 AI 文案。

### 报告快照的依赖

[CategorySnap](../src-tauri/src/report/snapshot.rs)保存生成时的分类名称、配色、时长和占比。[ReportSheet](../src/report/sheet/ReportSheet.tsx)仍从 `data_json` 读取周报的 `share_delta_pp` 和月报的 `half_shift[].delta_pp`。这些数据与快照一同生成，后续分类编辑不会改写已生成报告。若将来单独迁移或分享报告数据，需一并保留统计、快照和文案。

### 图片导出的跨平台差异

[导出模块](../src/report/export.ts)等待字体和图标就绪，把实际 DOM 序列化到 SVG `foreignObject`，再用 canvas 生成 PNG。日、周、月报的高度由内容决定，年度分享也复用同一渲染函数。保真度依赖系统 WebView。如有稳定复现的问题，先对照字体、图片解码和内嵌样式，再评估 Windows `CapturePreview` 或 macOS `WKWebView` 快照方案。

### 历史按键计数

`e52f4c0` 改为按下沿计数，并单列长按次数和时长。修复前的历史数据无法还原真实按压次数，跨修复日期的对比仍需谨慎。

### 本地发布校验脚本与平台空条目

[清单生成脚本](../scripts/make-release-manifest.mjs)为没有包的 Intel Mac 写入空平台条目，[本地校验脚本](../scripts/verify-release.mjs)却会将空 URL 判为错误。正式发布使用 [Publish](../.github/workflows/publish.yml) 的附件校验。若继续维护本地脚本，需区分「本次未构建的架构」和「应有包却缺少 URL」。

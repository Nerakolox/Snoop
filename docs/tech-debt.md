# 技术债与验证清单

[文档索引](README.md) · [产品路线图](../ROADMAP.md) · [原生平台检查点](macos-notes.md)

优先级表示排查顺序。以下检查项需要在目标系统上验证。

## 需要验证

| 优先级 | 场景 | 验证方法 |
| --- | --- | --- |
| 高 | macOS 全局输入 | 按[平台笔记](macos-notes.md)检查首次授权、授权后自动开始采集、切换前台应用和唤醒后的按键与点击计数。此前提出的 `rdev` 事件循环线程问题仍是假设，需要在权限正常却持续无输入时再定位 |
| 中 | 日常报告和侧栏猫 | 用连续多周的测试数据核对周报作息、月报上下半月变化和切月高亮。分别在 AI 关闭、已配置和调用失败时检查[侧栏文案](../src/ai/quip.ts)及[今日留意](../src/ai/notice.ts)的日期归属 |
| 中 | 报告和手账导出 | 在 Windows 与 macOS 对照预览和保存的 PNG，检查长报告底部、字体、图标、明信片和全览图。测试「常用应用」开关及复制失败后保存图片的路径 |
| 低 | AI 服务配置对齐 | 在最小窗口宽度和不同缩放比例下检查[模型服务](../src/components/ai/AISettings.tsx)的长地址、模型名和密钥按钮是否被截断。切换标签后检查草稿和保存状态 |

## 已知限制与取舍

### 采集暂停和忽略名单的范围

[采集线程](../src-tauri/src/activity_tracker.rs)在结算活动桶时才检查暂停和忽略名单。未映射键由输入回调另行累加，`flush_unmapped` 独立写入。暂停或忽略应用时，未识别按键总数仍可能增长。后续调整时应分别覆盖活动桶、心跳、未映射键以及暂停前后的边界，避免只验证输入热力图。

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

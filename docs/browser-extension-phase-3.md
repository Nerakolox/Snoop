# 浏览器插件阶段三 · 数据融合与规则治理

> 2026-12-23 · [融合方案](browser-extension-plan.md)阶段三设计与实现契约。延续[阶段二](browser-extension-phase-2.md)的双事实库边界，在桌面端实现来源归属、区间求交、时间线展开、网站统计视图、桌面规则编辑器、独立清理导出与周期报告独立章节。

尚未验证和修复的事项见[阶段三待办](tech-debt.md#浏览器插件阶段三待办)。

## 核心不变式

1. **双事实库分离**：`snoop.db`（应用活动桶）和 `browser.db`（网站事实与规则）各自为真源。融合结果永远是可重算的派生数据，不回写 `activity_buckets`，不改变应用总时长、键鼠统计和分类占比。
2. **交集口径**：`网站统计时间 = 网站片段 ∩ 对应浏览器前台应用区间`。仅与 `source = 'snoop'` 的精确应用桶求交（跳过 Tai 粗粒度聚合记录）。同一浏览器下多个来源或配置文件在时间上重叠时，先消重再求交，保证「网站明细总和 ≤ 对应浏览器前台总时长」。无法匹配的时间归入「未归属」，不猜测、不补算。
3. **隐私边界**：网站记录和网站报告快照都只存放在加密的 `browser.db` 内，绝不写入 `snoop.db`，不进入主库 SQLite 导出/导入/清除，不默认发送给 AI，不进入年度手账封存，也不渲染在报告分享长图（`.rsheet`）中。

## 1. 浏览器来源归属与 `browser.db` v4

阶段二中 `browser_sources` 仅保存扩展 `origin`、安装 ID 与配置实例 ID。阶段三将 `browser.db` 无损升级到 `user_version = 4`（v1、v2、v3 均可直接升级）：

- `browser_sources` 新增列：
  - `detected_bundle_id TEXT`：Native Host 启动时通过父进程识别到的浏览器标识（macOS 为 `.app` bundle ID，如 `com.google.Chrome`、`com.microsoft.edgemac`；Windows 为可执行文件路径，如 `...\chrome.exe`、`...\msedge.exe`）。
  - `detected_family TEXT`：规范化浏览器家族（`"chrome"` / `"edge"` / `NULL`）。
  - `manual_bundle_id TEXT`：用户在桌面端手动指定的浏览器 `app_bundle_id`（优先于自动识别）。
  - `label TEXT`：可选自定义来源名称（如「工作配置」）。
- 新增表 `desktop_ignored_domains`：
  - `rule TEXT PRIMARY KEY`（经主机/通配规范化：`docs.example.com` 或 `*.example.com`，校验注册域）
  - `created_at INTEGER NOT NULL`
  - 每次增删规则均在事务内递增 `browser_meta.rules_version`，并在下次 `getRules` / `state` / `ack` 中下发到所有已连接插件。
  - 保存前校验主机名能否通过 URL 解析并保持原值，拒绝无效的 Punycode。去重后最多 4096 条，序列化后的规则列表最多 255 KiB，给 256 KiB 消息帧中的其他字段预留 1 KiB。
- 新增表 `browser_report_snapshots`：
  - `report_date TEXT NOT NULL`
  - `report_type TEXT NOT NULL CHECK (report_type IN ('day', 'week', 'month'))`
  - `generated_at_ms INTEGER NOT NULL`
  - `snapshot_json TEXT NOT NULL`
  - `PRIMARY KEY (report_date, report_type)`
  - 存放周期报告的网站章节快照。清除全部来源时删除全部快照。按来源或时间清除、变更浏览器归属、补传历史时，只在同一事务中删除与受影响记录重叠的日、周、月快照。下次打开报告时重新计算。
  - 后台报告写入前核对内存中的网站数据修订号。计算期间网站记录或归属发生变化时，丢弃这次计算结果，防止已清除的域名被写回。

- 新增表 `site_icons`（v3）：`domain TEXT PRIMARY KEY`、`png BLOB NOT NULL`、`updated_at INTEGER NOT NULL`。插件通过 `icons` 消息发送本地缓存的 PNG，每个不超过 32 KiB，每次最多 4 个，全程不联网。插件只发送桌面端已确认收到记录的网站和当前网站的图标。清除记录时同步删除不再有记录的图标。
- 新增表 `cleared_ranges`（v4）：`source_id`、`started_at`、`ended_at`、`cleared_at`。按日期范围清除时写入，终点不超过清除当时，不影响之后的采集。后到的记录会裁掉已清除的时段，只有 `importedAt` 不早于 `cleared_at` 的主动补传才能恢复。
  - 插件按每次确认的实际选区拆分仍在浏览的记录，只有选区内的片段携带对应的 `importedAt`。自动同步只填补已授权的其余时段。旧队列中无法确定补传边界的自动同步片段保留原序号和范围，需要再次明确补传才能恢复已清除的时段。

### Native Host 内部握手扩展

Host 与桌面端之间原有的内部首帧 `{"origin": "..."}` 扩展为兼容可选字段 `browser`：

```json
{
  "origin": "chrome-extension://nofjpdpgmhlckijdgcpdclcncmngdial/",
  "browser": { "bundleId": "com.google.Chrome", "family": "chrome" }
}
```

- `browser` 为可选字段；旧 Host 只发 `{"origin": "..."}` 仍兼容。
- 仅在受信任的本机 IPC 通道内由 Host 从父进程探测，不信任浏览器扩展载荷自报。Windows 支持浏览器直接启动宿主或经一层 `cmd.exe` 启动，按 `chrome.exe` 或 `msedge.exe` 的完整路径匹配前台应用。路径无法放入握手消息时仅发送浏览器家族。

## 2. 派生融合算法（`browser_fusion.rs`）

### 浏览器应用匹配优先级

对每个 `browser_source`：
1. 若存在 `manual_bundle_id`，仅匹配该精确 `app_bundle_id`（Windows 忽略大小写）。
2. 否则若存在 `detected_bundle_id`，先匹配精确 `app_bundle_id`；若当期无精确桶且存在 `detected_family`，回退匹配同家族浏览器桶。
3. 否则若存在 `detected_family`，匹配同家族浏览器桶（Chrome: `com.google.chrome` / `com.google.chrome.*` / `*chrome.exe`；Edge: `com.microsoft.edgemac` / `com.microsoft.edgemac.*` / `*msedge.exe`）。
4. 否则（历史 v1 未重连且未手动绑定来源），回退匹配已知 Chromium 浏览器桶（Chrome + Edge）。

### 区间求交与多来源消重

给定查询窗口 `[start_ms, end_ms)`：
1. 从 `snoop.db` 读取目标浏览器应用与 `[start_ms, end_ms)` 相交的 `activity_buckets`（`duration_ms > 0 AND source = 'snoop'`），裁剪至 `[start_ms, end_ms)`，按 `app_bundle_id` 合并间隙 `<= 1000ms` 的相邻桶为前台区间集合 `B(app)`。
2. 从 `browser.db` 读取落在该浏览器下的 `site_facts`（`ended_at > start_ms AND started_at < end_ms`），保留原始起止时间。若先裁剪，跨午夜的多个来源会被误判为同时开始。
3. 将同一浏览器下可能来自多个来源的片段按 `(started_at ASC, source_id ASC, seq ASC, part ASC)` 排序并执行单遍扫描消重，使同一时刻最多归属一个域名（先开始者优先）。
4. 将消重后的网站片段与 `B(app)` 做双指针区间求交，得到精确的派生 `FusedSegment { app_bundle_id, domain, started_at, ended_at, duration_ms, source_id }`。
5. 未归属时长 `unattributed_ms = max(0, browser_foreground_ms - attributed_ms)`。界面上显示为「无网站记录」。
6. 趋势图每个时段保留本时段前 8 名及全周期前 5 名中在该时段出现的域名。框选时按选区裁剪明细起止时间并重算时长，明细超过 500 条时按选区另行查询。

## 3. Tauri 命令契约

以下所有融合查询在浏览器同步未启用且无 `browser.db` 时均安全返回空结果或 `null`，不影响未安装插件的用户。

| 命令 | 参数 | 返回值 |
| --- | --- | --- |
| `browser_fusion_availability` | 无 | `{ enabled: boolean, has_sources: boolean, has_records: boolean }` |
| `browser_fusion_summary` | `start_ms, end_ms, kind: "day"\|"week"\|"month", browser_bundle_id?: string, source_id?: string` | `WebsiteRangeSummary`（总览指标、各浏览器归属汇总、来源选项、域名排行、按小时/按日分布） |
| `browser_fusion_timeline` | `start_ms, end_ms` | `WebsiteTimelineData`（按 `app_bundle_id` 分组的融合后网站片段、域名汇总与未归属区间） |
| `browser_sync_update_source` | `source_id, label?: string \| null, manual_bundle_id?: string \| null` | `()` |
| `browser_sync_set_ignored_domains` | `domains: string[]` | `string[]`（规范化后的有效规则列表，并递增 `rules_version`） |
| `browser_sync_clear_range` | `start_ms, end_ms, source_id?: string \| null` | `{ deleted_records: number, trimmed_records: number }`（区间裁剪、记录已清除时段并清理报告快照） |
| `browser_sync_export` | `format: "json" \| "csv", start_ms?, end_ms?, source_id?: string \| null` | `Option<String>`（弹出系统保存框并写入独立网站数据，不含主库数据） |
| `get_report_websites` | `report_date, report_type: "day"\|"week"\|"month"` | `Option<WebsiteReportSnapshot>`（优先读 `browser.db` 快照，无快照时对日/周/月只读计算；`year` 永返回 `null`） |

`browser_sync_status` 保持向后兼容，并在原有字段上补充 `ignoredDomains: string[]`、每个 source 的 `detectedBundleId` / `detectedFamily` / `manualBundleId` / `label`，以及桌面已知浏览器应用列表 `browserApps: { bundleId: string, appName: string }[]`。

## 4. 桌面界面布局与约束

1. **设置页（`BrowserSettings.tsx`）**：
   - 来源行展示识别到的浏览器与自定义名称，支持编辑备注与手动绑定浏览器应用。
   - 新增「桌面网站忽略名单」编辑器（支持 `docs.example.com` 与 `*.example.com`），增删后实时推送到已连接插件。
   - 新增「按日期范围清除」与「导出网站记录（JSON / CSV）」，全部带范围确认提示。
2. **时间线（`Timeline.tsx`）**：
   - 当天有已匹配网站片段的浏览器泳道左侧显示折叠/展开按钮，默认折叠。
   - 展开后在浏览器行下方展示求交后的网站子泳道（按时长取前 8 个域名，其余合并为「其他网站」，并可选显示「无网站记录」），复用 `--lane-label-w` 与 `.swimlane-track` 对齐标尺和游标。
   - 开启「切换路径（SwitchPath）」模式时自动收起网站子泳道，确保连线几何精确。
3. **概览下钻与独立网站页（`Overview.tsx`、`Websites.tsx`）**：
   - 侧栏「网站」默认隐藏。在「设置 → 采集与数据」允许连接并完成首次配对后自动显示。只要有浏览器来源或网站记录就保留入口，清除全部来源和记录后隐藏。仅启动浏览器服务不会显示入口。
   - `Websites.tsx` 使用 `<PageShell className="websites-page" header={...}>`，跟随顶栏日/周/月与日期导航，提供总览指标、浏览器/来源筛选、域名搜索、分时/分日趋势图与域名排行（点击域名可展开明细或跳转时间线）。
   - `Overview.tsx` 在选中浏览器应用且存在网站数据时，额外展示「网站明细」卡片与跳转至「网站」页的入口。
4. **周期报告（`ReportReader.tsx`、`ReportFacts.tsx`）**：
   - 网站章节 `<ReportWebsites />` 渲染在 `ReportReader.tsx` 内、**`.reader-paper` / `.rsheet` 之外**，确保复制图片、`ExportDialog` PNG 导出和 `Lightbox` 均不包含网站域名。
   - 同步在 `ReportFacts.tsx`（「全部数据」）中只读展示当期网站汇总。

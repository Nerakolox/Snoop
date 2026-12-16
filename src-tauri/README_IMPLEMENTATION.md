# Snoop 采集与存储

[文档索引](../docs/README.md) · [报告与年度手账](../docs/报告与年度手账.md) · [macOS 平台笔记](../docs/macos-notes.md)

从仓库根目录运行 `npm run dev` 启动桌面开发版。第一次运行前先按[项目首页](../README.md#从源码运行)安装依赖。实际数据库路径可在「设置 → 采集与数据 → 本地数据」查看。

## 数据目录

[应用入口](src/lib.rs)根据 Tauri 的 `app_data_dir()` 确定目录。正式版使用 [org.feedra.snoop](tauri.conf.json)，`npm run dev` 通过[开发配置](tauri.dev.conf.json)使用 `org.feedra.snoop.dev`。

| 系统 | 正式版数据库 | 开发版数据库 |
| --- | --- | --- |
| Windows | `%APPDATA%\org.feedra.snoop\snoop.db` | `%APPDATA%\org.feedra.snoop.dev\snoop.db` |
| macOS | `~/Library/Application Support/org.feedra.snoop/snoop.db` | `~/Library/Application Support/org.feedra.snoop.dev/snoop.db` |

同一目录还可能有 `settings.json`、`ai_config.json`、`ai_code_map.json`、`icon_cache/`、更新缓存和按键迁移前的 `*.bak`。数据库使用 WAL 模式，运行时可能有 `snoop.db-wal` 和 `snoop.db-shm`。只复制运行中的主文件可能遗漏未合并的数据。

## 从键鼠事件到活动记录

[lib.rs](src/lib.rs) 在初始化时建表和迁移，等 `RunEvent::Ready` 后再启动采集。核心逻辑在 [activity_tracker.rs](src/activity_tracker.rs)。

1. **识别前台应用**。[Windows](src/platform/windows.rs) 和 [macOS](src/platform/macos.rs) 使用系统切换通知，并定期查询前台应用兜底。`app_bundle_id` 在 Windows 通常是可执行文件完整路径，在 macOS 通常是 Bundle ID。
2. **内存计数**。Windows 用 [Raw Input](src/raw_input_windows.rs)，macOS 用 `rdev` 并等待辅助功能授权。键位通过 [key_code.rs](src/key_code.rs) 映射为 W3C `code`。键和鼠标按钮只在新按下时计数，系统自动重复不会重复累加。松开时，若按下状态仍有效且已持续至少 500 毫秒，则另计长按次数和时长。
3. **结算时间段**。每段称为一个桶。达到 5 秒或前台应用切换时结算，切换带有 1 秒的稳定性检查。写入的 `duration_ms` 上限为 5000，原始跨度超过 30 秒时丢弃该桶。无输入且无移动时，通常至少停留 1 秒才保留，`explorer.exe` 对应阈值是 2 秒。
4. **过滤和写入**。结算时跳过暂停状态和忽略名单内的桶。其余桶进入容量为 256 的队列。写入线程攒满 20 条、连续 2 秒未收到新桶或通道关闭时提交。每批主表和键位明细共享事务。遇到 SQLite 忙或锁冲突时依次等待 100、200、400 毫秒重试。队列满或最终写入失败可能丢失记录。
5. **独立记录**。未暂停时每 60 秒写一次心跳。未映射键按原始键名全局累计，独立于活动桶，不参与热力图和 `key_total`。暂停和忽略判断位于活动桶结算处，未映射键的累计不经过这个判断。

活动表和按键明细只存分段统计。开发模式的[键盘映射测试](../src/pages/KeymapTest.tsx)另行订阅实时事件，在页面内存中展示最近 30 条按下记录。调试控制台也可能出现键码、应用名和路径，分享日志前请检查内容。

## 表与统计口径

表结构和迁移以 [Database::init_schema](src/db.rs) 为准。排查旧库时先确认迁移状态。

| 表 | 用途 |
| --- | --- |
| `activity_buckets` | 起始时间 `bucket_start` 为 Unix 毫秒，实际时长字段为 `duration_ms`。记录应用、按键总数、五种鼠标按钮、移动、滚轮和长按统计。`(bucket_start, app_bundle_id)` 唯一 |
| `key_details` | `bucket_id` 关联活动桶，每个键位记录 `key_code` 和 `count` |
| `unmapped_keys`、`heartbeats` | 未映射键的全局计数和采集心跳 |
| `categories`、`builtin_rules`、`app_categories`、`classify_batches` | 分类、内置规则、应用归属和分类批次 |
| `daily_reports` | 日、周、月、年四种归档，详见[报告规则](../docs/报告与年度手账.md) |
| `ai_audit_log`、`app_meta` | AI 请求审计和应用元数据，后者包含一次性迁移标记 |

**前台时长**包含没有操作的前台记录。**活跃时长**只统计键盘计数、鼠标五键任意计数或滚轮量大于零的桶。纯鼠标移动可保留活动记录，但不满足活跃条件。修改判定时同步检查 [SQL 的 ACTIVE_PREDICATE](src/db.rs) 和 [Rust 的 RawBucket::has_input](src/report/common.rs)。

## 导出、清理与 AI

- [采集与数据](../src/pages/settings/ActivitySettings.tsx)调用 [export_data](src/commands.rs)，导出所有桶的开始时间、时长、应用名称与标识、按键总数、左右键次数、移动距离和滚轮量。文件不含按键明细、其他鼠标按钮、长按、报告和设置，不能用来完整恢复应用。
- `clear_data` 在同一事务内删除按键明细、活动桶和心跳，返回删除的桶数。后端可按桶起点指定左闭右开范围，也支持单边界。「采集与数据」传入两个空边界，清除全部采集桶。分类、报告、AI 审计、未映射按键和磁盘上的备份仍保留。
- 「设置 → 键盘配列 → 未识别按键」可清除 `unmapped_keys` 和内存累计。「AI → 调用记录」可单独导出或清空审计。清理本机记录不会撤回已发送给服务商的数据。
- [AI 配置](src/ai/config.rs)默认关闭总开关，初始数据上限为 T1。[功能声明与外发检查](src/ai/envelope.rs)控制是否请求服务商和可用的应用字段。手动[测试连接](src/ai/commands.rs)独立发送 `ping`，不带活动记录。
- [审计](src/ai/audit.rs)可包含完整请求正文、发送状态、响应长度、用量和耗时。写入新记录时清理超过 30 天的旧记录。[API Key](src/ai/secure.rs) 在 Windows 由 DPAPI 保护后写入 `ai_key.dat`，macOS 使用系统钥匙串。

## 只读核对开发库

先在开发版使用几个应用并等待写入。安装了 SQLite 命令行工具后，按平台选择一个命令打开开发库。`-readonly` 可避免路径写错时创建空库。

**Windows PowerShell**

```powershell
sqlite3 -readonly "$env:APPDATA\org.feedra.snoop.dev\snoop.db"
```

**macOS**

```bash
sqlite3 -readonly "$HOME/Library/Application Support/org.feedra.snoop.dev/snoop.db"
```

先看最新 10 个桶。切换应用后出现短桶、前台阅读时出现零输入桶都属于正常情况。

```sql
SELECT id, datetime(bucket_start / 1000, 'unixepoch', 'localtime') AS started,
       duration_ms, app_name, key_total,
       mouse_left + mouse_right + mouse_middle + mouse_back + mouse_forward AS clicks
FROM activity_buckets
ORDER BY bucket_start DESC, id DESC
LIMIT 10;
```

再检查最近 100 个桶。下面只返回总数和明细合计不同的行。新采集的桶通常返回空结果。历史库迁移时，无法映射的键可能已从明细转入全局累计，需结合迁移记录判断。

```sql
WITH recent AS (
  SELECT id, key_total
  FROM activity_buckets
  ORDER BY bucket_start DESC, id DESC
  LIMIT 100
)
SELECT b.id, b.key_total, COALESCE(SUM(k.count), 0) AS detail_total
FROM recent AS b
LEFT JOIN key_details AS k ON k.bucket_id = b.id
GROUP BY b.id, b.key_total
HAVING b.key_total <> COALESCE(SUM(k.count), 0);
```

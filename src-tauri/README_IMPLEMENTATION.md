# Snoop 采集与存储

[文档索引](../docs/README.md) · [报告与年度手账](../docs/报告与年度手账.md) · [macOS 平台笔记](../docs/macos-notes.md)

从仓库根目录运行 `npm run dev` 启动桌面开发版。第一次运行前先按[项目首页](../README.md#从源码运行)安装依赖。实际数据库路径可在「设置 → 采集与数据 → 本地数据」查看。

## 数据目录

[应用入口](src/lib.rs)根据 Tauri 的 `app_data_dir()` 确定目录。正式版使用 [org.feedra.snoop](tauri.conf.json)，`npm run dev` 通过[开发配置](tauri.dev.conf.json)使用 `org.feedra.snoop.dev`。

| 系统 | 正式版数据库 | 开发版数据库 |
| --- | --- | --- |
| Windows | `%APPDATA%\org.feedra.snoop\snoop.db` | `%APPDATA%\org.feedra.snoop.dev\snoop.db` |
| macOS | `~/Library/Application Support/org.feedra.snoop/snoop.db` | `~/Library/Application Support/org.feedra.snoop.dev/snoop.db` |

同一目录还可能有 `settings.json`、`ai_config.json`、`ai_code_map.json`、`icon_cache/`、更新缓存、按键迁移前的 `*.bak` 和导入前保留的 `snoop.db.pre-import-*.bak`。数据库使用 WAL 模式，运行时可能有 `snoop.db-wal` 和 `snoop.db-shm`。只复制运行中的主文件可能遗漏未合并的数据。

## 加密与旧版本升级

[密钥管理](src/db/key.rs)为本地数据库生成独立的 256 位随机密钥，存储成功并读回校验后才开始迁移。Windows 使用用户级 DPAPI 和 `db_key.dat`，macOS 使用应用标识下的钥匙串条目 `snoop.db`，实验性 Linux 需要可用且已解锁的 Secret Service。数据库密钥与 AI 密钥分离。已加密的库缺少密钥时拒绝启动，不重置密钥或回退到明文。

[启动迁移](src/db/cipher.rs)在采集和后台任务开始前执行。先独占 `snoop.db.init.lock`，防止多个启动进程同时创建密钥或替换数据库。该锁随进程退出释放，文件本身可以保留。由 SQLite 在普通锁模式下恢复回滚日志、合并 WAL，并从 PERSIST 切回 DELETE 清理失效日志，再独占访问旧库。不要手动删除日志文件。

迁移先检查原库完整性，使用 `sqlcipher_export` 复制到同目录临时加密库，核对各业务表记录数，再在副本执行表结构迁移。重新解锁副本并检查完整性、同步到磁盘、从系统存储再次读回并核对密钥后才替换原库。遇到锁冲突、空间不足或校验失败，保留数据库、密钥及日志文件，排除故障后重新启动。替换完成后不能用旧版应用直接回滚。

新版按键迁移生成的 `.bak` 使用同一密钥加密。历史备份、设置和手动导出的明文文件不在加密范围内。旧版程序不能打开加密库；降级测试前应在旧版本退出后单独备份原库及其日志。重装或换机前请导出可独立读取的 SQLite 文件。

macOS 钥匙串授权被拒绝或取消时，可点击「重新授权」重试当前钥匙串操作，或选择「退出」后下次启动再试。重试不会重新创建密钥。已加密库的密钥缺失、损坏或不匹配时，仍停止启动。

### SQLite 导入

设置中的[「导入数据」](../src/pages/settings/ImportDialog.tsx)支持点选或拖入单个文件。目前只接受 Snoop 导出的独立明文 SQLite 快照，不接受 JSON、加密的本地库或仍带 WAL / 回滚日志的文件。新导出的快照包含 `snoop_export_metadata`（格式名、导出格式版本、结构版本、Snoop 版本和导出时间）。[预览](src/db_import.rs)会校验文件完整性和核心表结构，兼容没有该表的旧快照，拒绝更新的未知导出格式。确认时会核对文件指纹，防止导入预览后被替换的文件。

- **[增量合并](src/db_import/merge.rs)（默认）**：通过只读 `ATTACH` 查询快照，预览和确认使用同一套去重规则。确认时在加密本地库的单个写事务里重新检查冲突，失败整体回滚，成功后刷新数据，无需重启。活动按开始时间和应用标识去重，按键明细只随新增活动写入并重新关联本地 ID；心跳按时间戳、报告按日期和类型、分类按 ID、应用归类按应用标识、未识别按键按原始键值去重。已有数据保留本地值。AI 调用记录比较自增 ID 以外的全部字段。不导入迁移标记、内置规则或分类撤销批次。
- **完整替换**：确认后暂存明文快照并请求重启。下次启动时，在启动锁内读取原库密钥后，将当前库及其 SQLite 日志备份至 `snoop.db.pre-import-*.bak` 和同名附属文件，再初始化并加密导入库。初始化失败时恢复原库；成功后保留备份。

### 升级回归测试

在 macOS 或 Windows 从仓库根目录运行：

```sh
cargo test --manifest-path src-tauri/Cargo.toml --locked --lib db::upgrade_tests::native_storage_round_trip -- --ignored --exact
```

该测试单独启动多个进程，使用随机临时目录和独立测试标识，实际调用钥匙串或 DPAPI。覆盖旧库 WAL 恢复、迁移中断、加密后异常退出、密钥缺失或错误时拒绝打开、导出后换密钥恢复。常规单测默认跳过，CI 单独执行。它不替代正式签名安装包的覆盖升级验收。

## 从键鼠事件到活动记录

[lib.rs](src/lib.rs) 在初始化时建表和迁移，等 `RunEvent::Ready` 后再启动采集。核心逻辑在 [activity_tracker.rs](src/activity_tracker.rs)。

1. **识别前台应用**。[Windows](src/platform/windows.rs) 和 [macOS](src/platform/macos.rs) 使用系统切换通知，并定期查询前台应用兜底。`app_bundle_id` 在 Windows 通常是可执行文件完整路径，在 macOS 通常是 Bundle ID。
2. **内存计数**。Windows 用 [Raw Input](src/raw_input_windows.rs)，macOS [检查输入监听权限](src/input_permission.rs)后使用[只读 CGEventTap](src/input_macos.rs)。键位通过 [key_code.rs](src/key_code.rs) 映射为 W3C `code`。键和鼠标按钮只在新按下时计数，系统自动重复不会重复累加。松开时，若按下状态仍有效且已持续至少 500 毫秒，则另计长按次数和时长。
3. **结算时间段**。每段称为一个桶。达到 5 秒或前台应用切换时结算，切换带有 1 秒的稳定性检查。写入的 `duration_ms` 上限为 5000，原始跨度超过 30 秒时丢弃该桶。无输入且无移动时，通常至少停留 1 秒才保留，`explorer.exe` 对应阈值是 2 秒。
4. **过滤和写入**。结算时跳过暂停状态和忽略名单内的桶。其余桶进入容量为 256 的队列。写入线程攒满 20 条、连续 2 秒未收到新桶或通道关闭时提交。每批主表和键位明细共享事务。遇到 SQLite 忙或锁冲突时依次等待 100、200、400 毫秒重试。队列满或最终写入失败可能丢失记录。
5. **独立记录**。未暂停时每 60 秒写一次心跳。未映射键按原始键名全局累计，独立于活动桶，不参与热力图和 `key_total`。输入回调在暂停时跳过计数，未映射键先在桶内累计，通过暂停与忽略检查后才并入全局计数。

活动表和按键明细只存分段统计。开发模式的[键盘映射测试](../src/pages/KeymapTest.tsx)另行订阅实时事件，在页面内存中展示最近 30 条按下记录。调试控制台可能出现应用名和路径，分享日志前请检查内容。

## 多设备和国际配列

每个前台时间段只有一份合计。设备信息只用于内存中的按下状态，不保存设备名、序列号、设备路径或历史设备标识。鼠标里程按系统共享指针的屏幕坐标累计，拖动也计入。

| 场景 | 计数方法与限制 |
| --- | --- |
| Windows 多键盘和多鼠标 | 用 Raw Input 的设备句柄区分同键，拔出时只清除对应设备的状态。零句柄或驱动合并的设备仍可能共享身份。 |
| macOS 多键盘和多鼠标 | 用键盘类型、物理键码和系统自动重复标志区分新按下。同类型设备同时按同键时按后进先出配对，无法保证每次长按的单独时长。系统合并的事件无法拆分。 |
| QWERTY、QWERTZ、AZERTY | Windows 优先使用扫描码和扩展前缀。热力图按物理位置统计，切换输入法或字符布局不会重写历史键位。 |
| 英式 ISO、日式 JIS、Mac | 识别 `IntlBackslash`、`IntlYen`、`IntlRo`、`KanaMode`、`Convert`、`NonConvert`、`Lang1`、`Lang2` 等。内置图仍为 ANSI 87/104，图外键可在排行查看。自定义 KLE 印字只作推断。 |
| 鼠标和触控板 | 标准按键使用 1–5 编号，4/5 对应常见后退和前进键。Windows 对声明额外按钮且提供原始状态位的设备尝试识别 6–32。macOS 对其他鼠标按键使用系统编号加一。扩展键有计数时可悬停查看各编号。 |
| G502 等可编程设备 | 若驱动仅发送快捷键，就按对应键盘输入统计。DPI、配置切换等只在设备内部执行的操作无系统事件，不能还原物理按钮。水平滚轮按滚动统计。 |

Windows 对每台鼠标分别累计横向、纵向滚轮的绝对增量，每满 120 单位计一格。macOS 保留系统报告的滚动点数。跨平台滚动量的单位不同。

开发版可用「键盘映射测试」核对系统事件。按下同一侧键时，若显示 `Mouse4`、`Mouse5` 或更高编号，检查鼠标明细。若显示键码，检查驱动配置和按键排行。若没有事件，先确认授权和暂停状态，再核对设备是否向系统报告了该操作。

回归检查使用 `npm run check:input` 和 `cargo test --locked --manifest-path src-tauri/Cargo.toml --lib`。实机验收覆盖同时在两台键盘上按住同一键、按住时拔出、切换 Num Lock、左右修饰键交叠、侧键与滚轮同用、暂停与恢复、忽略应用以及跨桶长按。

## 表与统计口径

表结构和迁移以 [Database::init_schema](src/db.rs) 为准。排查旧库时先确认迁移状态。

| 表 | 用途 |
| --- | --- |
| `activity_buckets` | 起始时间 `bucket_start` 为 Unix 毫秒，实际时长字段为 `duration_ms`。记录应用、按键总数、五个标准鼠标按钮、扩展键合计 `mouse_extra`、编号明细 `mouse_extra_buttons`、移动、滚轮和长按统计。编号明细为可空 JSON，求总数只加合计一次。`(bucket_start, app_bundle_id)` 唯一 |
| `key_details` | `bucket_id` 关联活动桶，每个键位记录 `key_code` 和 `count` |
| `unmapped_keys`、`heartbeats` | 未映射键的全局计数和采集心跳 |
| `categories`、`builtin_rules`、`app_categories`、`classify_batches` | 分类、内置规则、应用归属和分类批次 |
| `daily_reports` | 日、周、月、年四种归档，详见[报告规则](../docs/报告与年度手账.md) |
| `ai_audit_log`、`app_meta` | AI 请求审计和应用元数据，后者包含一次性迁移标记 |

**前台时长**包含没有操作的前台记录。**活跃时长**只统计键盘计数、任一鼠标按钮计数或滚轮量大于零的桶。纯鼠标移动可保留活动记录，但不满足活跃条件。修改判定时同步检查 [SQL 的 ACTIVE_PREDICATE](src/db.rs) 和 [Rust 的 RawBucket::has_input](src/report/common.rs)。

## 导出、清理与 AI

- [采集与数据](../src/pages/settings/ActivitySettings.tsx)的「导出 JSON」调用 [export_data](src/commands.rs)，导出所有桶的开始时间、时长、应用名称与标识、按键总数、各鼠标按钮次数、移动距离和滚轮量。文件不含键盘逐键明细、长按、报告和设置，不能用来完整恢复应用。
- 「导出 SQLite」调用 [export_database](src/db_export.rs)，用 `sqlcipher_export` 生成包含 WAL 中已提交记录的完整快照，不包含仍在采集线程中等待写入的数据。导出到同目录临时文件，成功后以新文件名保存，不覆盖已有文件。快照未加密，含 AI 审计表中保留的请求原文，不含库外的 API 密钥和设置文件。
- `clear_data` 在同一事务内删除按键明细、活动桶和心跳，返回删除的桶数。后端可按桶起点指定左闭右开范围，也支持单边界。「采集与数据」传入两个空边界，清除全部采集桶。分类、报告、AI 审计、未映射按键和磁盘上的备份仍保留。
- 「设置 → 键盘配列 → 未识别按键」可清除 `unmapped_keys` 和内存累计。「AI → 调用记录」可单独导出或清空审计。清理本机记录不会撤回已发送给服务商的数据。
- [AI 配置](src/ai/config.rs)默认关闭总开关，初始数据上限为 T1。[功能声明与外发检查](src/ai/envelope.rs)控制是否请求服务商和可用的应用字段。手动[测试连接](src/ai/commands.rs)独立发送 `ping`，不带活动记录。
- [审计](src/ai/audit.rs)可包含完整请求正文、发送状态、响应长度、用量和耗时。写入新记录时清理超过 30 天的旧记录。[API Key](src/ai/secure.rs) 在 Windows 由 DPAPI 保护后写入 `ai_key.dat`，macOS 使用系统钥匙串。

## 只读核对开发库

先在开发版使用几个应用并等待写入。在「设置 → 采集与数据」中导出 SQLite，将下方路径换成导出文件的实际路径。普通 SQLite 工具不能直接打开加密的活动库。检查完毕后妥善处理明文副本。

```bash
sqlite3 -readonly "snoop-export.db"
```

先看最新 10 个桶。切换应用后出现短桶、前台阅读时出现零输入桶都属于正常情况。

```sql
SELECT id, datetime(bucket_start / 1000, 'unixepoch', 'localtime') AS started,
       duration_ms, app_name, key_total,
       mouse_left + mouse_right + mouse_middle + mouse_back + mouse_forward + mouse_extra AS clicks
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

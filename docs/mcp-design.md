# Snoop MCP 设计方案

本文档定义 Snoop 通过 **MCP（Model Context Protocol）** 对外暴露本机活动数据的完整产品与技术设计，对应 GitHub Issue #10。

在「设置 → 采集与数据 → MCP 服务」开启服务，为每个客户端单独签发密钥。先在客户端进程设置 `SNOOP_MCP_TOKEN`，再按下方示例连接。服务端默认只开放应用与时间线两项权限。关闭服务不删除客户端，再次开启后未过期、未暂停且未吊销的密钥仍可使用。

---

## 一、设计目标与核心原则

让兼容 MCP 的 AI 助手或其他客户端在不手动导出报表的前提下，安全、按需、可解释地查询 Snoop 已采集的真实记录，用于回答时间分配、应用习惯、输入活跃度与阶段复盘等问题。

1. **严格只读，与采集隔离**
   - MCP 仅读取已提交到 SQLite 的快照数据，不提供任何写/删接口，不主动 flush 采集内存缓冲，也不触发旧报告回写（如 `report/commands.rs` 中的 `set_snapshot`）。
   - MCP 启停、端口冲突或并发查询不得阻塞键鼠采集、前台观察与批量落库。
2. **聚合优先，严控上下文体积**
   - Snoop 原生记录为 5 秒级高频桶，绝不直接暴露原始桶流或开放原始 SQL。
   - 所有查询工具强制带时间跨度上限、条数上限、游标分页与单次响应体预算（默认 32 KiB），优先返回聚合视图，再按需下钻明细。
3. **口径自解释，不编造未采集字段**
   - Snoop 本身**不采集窗口标题、不采集按时间顺序的按键内容、不采集鼠标轨迹坐标、不采集网页完整 URL、不采集系统进程启动事件**。
   - 所有接口命名、字段和元数据必须与实际存储口径严格一致（例如使用 `foreground_visits` 表示连续前台进入次数，而不是 `launch_count`）。
4. **默认关闭、按域最小授权**
   - 新安装或升级后默认关闭 MCP 服务，必须由用户显式开启。
   - 客户端仅能发现（`tools/list`）并调用用户授权给它的数据域；被忽略的应用和域名对历史查询同样隐藏。

---

## 二、传输与架构设计

### 1. 主传输：内嵌 Streamable HTTP

- 在 Tauri 主进程内嵌标准 **MCP Streamable HTTP** 服务端（单路径 `POST /mcp`，纯查询场景默认返回 JSON 响应，支持 `2026-07-28` 的 `server/discover` 及 `2025-11-25` 的 `initialize` 握手流程），采用官方 `rmcp` + `axum` / `tower`，复用 Tauri 现有 Tokio 运行时。
- **生命周期绑定**：
  - 仅在 `startup.rs` 进入 `Stage::Ready`（数据库初始化与迁移完成、SQLCipher 密钥已在进程内 `OnceLock` 解锁）且用户配置开启时启动。
  - 关闭窗口隐藏到托盘时保持服务运行；用户在设置页关闭开关、应用真正退出或执行数据库替换/导入时，立即停止接收新请求、取消在途查询并释放监听端口。
- **固定端口策略**：
  - 默认监听 `127.0.0.1:47821`（允许用户在设置页修改端口）。
  - 端口冲突时向前端上报明确错误并引导修改端口，**绝不静默随机换端口**，避免外部客户端配置失效。

### 2. 配套桥接：轻量 `snoop-mcp` stdio 代理

- 面向仅支持本地 `stdio` 的客户端（特别是 **Claude Desktop**：其 URL 远程连接器由云端发起，无法直连 `127.0.0.1`），提供独立的轻量可执行桥接程序 `snoop-mcp`（沿用现有 sidecar 打包与签名体系）。
- `snoop-mcp` 不直接读写加密数据库，仅从环境变量读取客户端 Bearer Token，将标准输入/输出上的 MCP JSON-RPC 帧转发至本机受鉴权的 `http://127.0.0.1:<port>/mcp`：
  - 标准输出严格仅承载协议帧，日志输出到 stderr。
  - Snoop 未运行或未开启 MCP 服务时返回清晰可操作错误，不自行拉起或修改数据库。

### 3. 只读数据访问与并发隔离

- **主库（`snoop.db`）**：通过 `db/cipher.rs` 的 `open_read_only` 复用进程内已解锁的 SQLCipher 密钥并以 `SQLITE_OPEN_READ_ONLY` 打开连接，额外施加 `PRAGMA query_only = ON`，在 `spawn_blocking` 中执行固定只读 `SELECT` 并限制最多 4 个并发读取，SQLite 进度回调在 11 秒或取消时中断，查询等待上限为 12 秒；不使用 `immutable=1` 读取活动 WAL；读取完成后立即释放连接，避免阻塞 WAL checkpoint。
- **浏览器库（`browser.db`）**：同样以只读短事务方式读取，复用 `browser_fusion` 的原生浏览器前台交集口径，避免长时间占用浏览器同步锁。
- **写入滞后透明化**：因原生采集经内存队列异步批量提交，每次响应在元数据中返回 `data_as_of_ms`（按查询范围和过滤条件取可见记录末端，网站为交集末端，报告为生成时刻，空结果为 null）与查询时刻，由模型据此理解数秒级实时延迟。

---

## 三、对外暴露的能力定义

所有能力按 **6 个数据域 Scope** 分组控制，客户端只能看到并调用已授权域对应的工具与资源。

### 1. 数据域 Scope 定义

| Scope | 覆盖内容 | 全局默认 | 隐私等级 |
| :--- | :--- | :--- | :--- |
| `apps:read` | 总览统计、应用时长/活跃时长/前台进入次数、应用分类汇总 | 开启 | 低 |
| `timeline:read` | 前台应用切换时间线与会话片段 | 开启 | 中 |
| `input:read` | 键盘总敲击数、鼠标点击/滚动/位移距离、长按与小时活跃热力图（不含具体键位） | 关闭 | 中 |
| `keys:read` | 键位频次分布与按键热力图（仅计数聚合，无输入顺序） | 关闭 | 高 |
| `reports:read` | 已生成的日/周/月/年报结构化指标与趋势（含独立子开关 `reports:narrative` 控制是否返回 AI 复盘正文） | 关闭 | 中–高 |
| `websites:read` | 浏览器注册域名使用时长与占比（不含完整 URL、页面标题与隐身浏览） | 关闭 | 高 |

### 2. 统一响应信封与口径约定

所有 Tool 返回统一结构，确保模型能准确理解时间范围、时区、数据完整度与分页边界：

```json
{
  "data": {},
  "meta": {
    "schema_version": "1",
    "timezone": "Asia/Shanghai",
    "utc_offset_minutes": 480,
    "range_start_ms": 1766851200000,
    "range_end_ms": 1766937600000,
    "day_assignment": "bucket_start",
    "data_as_of_ms": 1766904120000,
    "queried_at_ms": 1766904130000,
    "input_coverage": 0.98,
    "applied_filters": {
      "ignored_apps_excluded": true,
      "ignored_domains_excluded": true,
      "imported_tai_included": false
    },
    "next_cursor": null,
    "truncated": false
  }
}
```

- **时间与时区**：入参支持 `from_date` / `to_date_exclusive`（ISO 日期 `YYYY-MM-DD`）与 `start_ms` / `end_ms` 二选一；`timezone` 默认本机时区，指定 IANA 时区时通过 `chrono-tz` 逐日精确切分自然日边界（兼容 DST）。跨度限制按覆盖的自然日数计算。小时标签包含 UTC 偏移以区分秋季重复小时。网站时段会先与前台相交，再按当地日界切开。报告日期表示存档的原始周期起点，选择时区不会重新生成报告。
- **调用格式**：下表的 `date_range` 表示顶层两个字段，例如 `{"from_date":"2026-12-01","to_date_exclusive":"2026-12-02","timezone":"Asia/Taipei"}`，也可用一对毫秒时间戳。报告详情用 `period_type` 和 `period_key` 代替范围。周、月、年可传周期起点日期或 `2026-W01`、`2026-12`、`2026`。
- **结果读取**：读取 `result.structuredContent` 下的 `data` 和 `meta`。列表数据在 `data.items`，总览和单篇报告是对象。预算允许时 `content` 同步提供同内容的 JSON 文本。比例均为 0 到 1，输入覆盖率为有监听的前台区间并集时长除以前台总并集时长，无法计算时为 null。
- **游标分页**：`cursor` 绑定服务实例、客户端、策略版本、筛选条件、时间范围与截至末条排序键的有序记录摘要；若期间发生权限变更、数据导入或清理导致上下文失效，返回明确错误提示客户端重新发起查询。
- **响应预算**：单次响应控制在约 32 KiB 内；超出预算时截断后续记录并置 `truncated: true` 与 `next_cursor`。分页时保持原参数不变，增补 `cursor`。报告长正文按 UTF-8 边界分段，拼接各页的 `data.narrative` 即可。总览最多各 20 个应用和分类。

### 3. Tools 清单（全部只读）

| Scope | Tool 名称 | 核心能力 | 关键入参 | 限制与口径说明 |
| :--- | :--- | :--- | :--- | :--- |
| `apps:read` | `snoop_get_overview` | 指定时段的高层概览：总前台时长、总活跃时长、活跃占比、Top 分类、Top 应用、输入覆盖率与缺口提示 | `date_range`、`timezone`、`top_n`（默认 5，上限 20）、`include_imported`（默认 `false`） | 最大跨度 93 天；回答「今天/这周干了什么」首选入口 |
| `apps:read` | `snoop_get_app_usage` | 按 `app` / `day` / `day_app` 聚合应用前台时长、活跃时长、前台进入次数与分类 | `date_range`、`timezone`、`group_by`、`app_ids`（最多 20）、`categories`、`include_imported`、`limit`（默认 20，上限 100）、`cursor` | 最大跨度 31 天；采用 `IntervalUnion` 去重计算时长；活跃时长遵循 `ACTIVE_PREDICATE`（按键/点击/滚动，纯移动鼠标不算）；前台进入次数命名 `foreground_visits`，不伪称进程启动次数 |
| `timeline:read` | `snoop_get_timeline` | 前台应用切换时间线与连续会话片段（含起止时间、前台时长、`linked` 连续标志与切换关系） | `date_range`、`timezone`、`app_ids`、`min_duration_sec`（默认 10）、`limit`（默认 30，上限 100）、`cursor` | 最大跨度 7 天；按 `(bucket_start, id)` 全序先在完整原生序列计算 ≤1s 同应用合并与权限/隐藏断点，再做过滤与分页，避免把 `A → [隐藏] → A` 误合并或泄漏中间应用；不包含 Tai 导入粗粒度桶 |
| `input:read` | `snoop_get_input_summary` | 键鼠总敲击数、鼠标左/右/中键点击、滚动量、光标位移距离、长按统计及按小时/按天热力分布 | `date_range`、`timezone`、`granularity`（`summary` / `hour` / `day`）、`app_ids` | 最大跨度 31 天；支持 `limit`（默认 20，上限 100）和 `cursor`，不包含具体键码分布；附带 `input_coverage` 标识键鼠监听缺口，避免将失效时段误判为零活跃 |
| `keys:read` | `snoop_get_key_heatmap` | 键盘按键频次排行，或按指定键码查看按小时/按应用的聚合分布 | `date_range`、`timezone`、`app_ids`、`key_codes`（最多 20）、`group_by`（`key` / `hour` / `app`）、`limit`（默认 30，上限 100） | 最大跨度 31 天；支持 `cursor`，仅返回键码聚合计数，不提供按时间顺序的键序流 |
| `reports:read` | `snoop_list_reports` | 列出指定时间范围内已生成的日/周/月/年报元信息（日期、类型、状态、生成时刻、总时长摘要） | `period_type`（`daily` / `weekly` / `monthly` / `annual`）、`date_range`、`limit`（默认 20，上限 50）、`cursor` | 最多 366 个自然日，仅读取 `daily_reports` 已有记录，无行表示缺失，已有记录区分 `too_little` 与 `ok` |
| `reports:read` | `snoop_get_report` | 读取单篇已生成报表的结构化统计与趋势对照，按权限决定是否包含 AI 复盘叙事 | `period_type`、`period_key`（日期/周/月/年标识）、`include_narrative`（默认 `false`，需授权 `reports:narrative`） | 缺失时返回 `status: "missing"`。仅做列白名单只读查询，严禁调用会回写快照的命令；若历史快照包含当前未授权或已忽略的数据且无法安全裁剪则拒绝返回 |
| `websites:read` | `snoop_get_website_usage` | 查询浏览器注册域名的前台使用时长、占比与按天分布 | `date_range`、`timezone`、`domains`（最多 20）、`group_by`（`domain` / `day` / `day_domain`）、`limit`（默认 20，上限 100）、`cursor` | 最大跨度 31 天；沿用 `browser_fusion` 与原生浏览器前台交集口径，自动剔除忽略域名与隐身记录 |

### 4. Resources 清单（低频元数据）

| URI | 用途 | 权限要求 |
| :--- | :--- | :--- |
| `snoop://capabilities` | 当前客户端实际获授的 Scope、可用工具摘要、获授权时返回原生活动最早/最晚日期、是否有浏览器来源 | 任意已鉴权客户端 |
| `snoop://metrics` | Snoop 统计口径说明书（前台时长 vs 活跃时长、纯位移不计活跃、`foreground_visits` 含义、时间线 1 秒合并规则、异步落盘延迟与输入缺口说明） | 任意已鉴权客户端 |
| `snoop://categories` | 应用分类字典及当前授权范围内可见的应用 ID 与显示名映射（自动剔除忽略应用，且不含磁盘路径） | `apps:read` |

### 5. Prompts 模板

- `daily-review`（今日/指定日复盘）：引导模型先调用 `snoop_get_overview`，再按需拉取 `snoop_get_app_usage` 与 `snoop_get_timeline` 梳理一天节奏。
- `focus-diagnosis`（专注度与切换碎片分析）：结合 `snoop_get_timeline` 与 `snoop_get_overview` 分析长会话占比与高频切换窗口。
- `weekly-comparison`（周期趋势对比）：对比连续两周的应用与分类时长变化，结合 `snoop_list_reports` / `snoop_get_report`（若已授权）输出变化原因。

### 6. 禁区与隐私脱敏规则

- **严禁暴露的表与字段**：`ai_audit_log`（AI 请求原文与响应）、忽略应用/忽略域名配置本身、浏览器同步 Token、`settings.json` / `ai_config.json` / `mcp.json` 原始配置、数据库密钥。
- **忽略名单历史生效**：用户配置在设置中的忽略应用与忽略域名对全部历史数据查询均实时生效，既不出现在聚合结果中，也不在时间线中以「被隐藏项」形态泄露。
- **应用路径脱敏**：Windows 下 `app_bundle_id` 可能包含完整 EXE 路径（存在泄露本机用户名目录的风险）。MCP 对外统一返回稳定脱敏 `app_id`、友好显示名与所属分类，绝不输出本地文件系统路径。

---

报告输出只投影时长、数值趋势与对比数据；应用排行另需 `apps:read`。已忽略应用参与的存档从列表剔除，单篇读取会拒绝。正文只在显式请求且拥有 `reports:narrative` 时读取，涉及应用排行还需应用权限，年报正文另需输入和键位权限。遇到无法安全裁剪的路径、忽略项或不安全快照会拒绝。网站数据由扩展在源头排除隐身访问，`browser.db` 没有可恢复的隐身记录。MCP 仅接受规范化的注册域名。

## 四、认证、权限与安全体系

### 1. 网络边界与协议防护

- **默认关闭**：服务开关默认 `false`，关闭状态下不绑定任何 socket。
- **回环绑定**：本机模式严格绑定 `127.0.0.1:<port>`。
- **防 DNS Rebinding 与跨站探测**：
  - 严格校验请求 `Host` 头必须精确匹配当前监听地址与端口（远程反代模式需命中用户显式配置的允许 `Host` 白名单），否则返回 `403`。
  - 若请求携带 `Origin` 头，本服务不配置浏览器来源，因此拒绝所有携带 Origin 的请求（返回 `403`），不开放宽松 CORS，阻止浏览器内网页脚本探测或窃取本地数据。
- **全局总开关（Kill Switch）**：关闭总开关后立刻停收新连接、取消在途查询并关闭端口。

### 2. 按客户端独立管理的 Bearer Token（PAT 体系）

即使在纯本机模式下也**强制要求 Bearer Token**，避免本机其他未授权进程或脚本直接读取全部活动记录。采用按客户端独立发行令牌的模型，而非单一全局静态密码：

#### 客户端凭据模型

非密配置与元数据原子落盘至独立的 `mcp.json`（与 `settings.json`、`ai_config.json` 隔离，**绝不复用** macOS 钥匙串中 AI 功能的固定条目）：

```json
{
  "enabled": false,
  "port": 47821,
  "global_scopes": ["apps:read", "timeline:read"],
  "remote": {
    "enabled": false,
    "allowed_hosts": [],
    "rate_limit_rpm": 60
  },
  "clients": [
    {
      "id": "cli_01j...",
      "name": "Codex CLI",
      "enabled": true,
      "token_prefix": "snoop_mc_7f3a",
      "token_hash": "sha256:...",
      "scopes": ["apps:read", "timeline:read"],
      "created_at_ms": 1766900000000,
      "expires_at_ms": 1774676000000,
      "revoked_at_ms": null,
      "last_used_at_ms": 1766903600000,
      "last_tool": "snoop_get_overview",
      "request_count": 12
    }
  ]
}
```

- **令牌生成与校验**：每个客户端使用密码学安全随机数生成 256-bit 令牌（带可读前缀 `snoop_mc_`），**明文仅在创建或轮换时展示一次**；服务端仅持久化保存 SHA-256 哈希，鉴权时使用恒时比较（constant-time comparison），禁止将 Token 写入 URL 查询参数或日志文件。
- **权限实时交集**：某客户端的有效权限 = `全局允许 Scopes ∩ 客户端 Scopes`。每次 `tools/list`、`resources/list`、`tools/call` 及结果返回前均实时校验；缩减全局权限、调整单客户端权限、暂停、轮换或吊销均立即生效，且互不影响其他客户端。
- **有效期管理**：创建客户端时支持设置有效期（30 天 / 90 天 / 永不过期）；启用远程访问的客户端强制要求有限有效期。

### 3. 远程访问安全模型

- **推荐模式：回环 + 外部安全通道（反代 / 隧道）**
  - Snoop 始终只监听 `127.0.0.1`，需要跨设备访问时由用户通过 Tailscale、SSH 端口转发或带 TLS 的反向代理暴露。
  - 开启「远程安全模式」后：本机地址继续可用，外部 `Host` 必须逐项精确列出（包含实际发送的端口），禁止通配符。每个客户端使用 60 秒滑动窗口限流（默认 60 RPM），启用期间所有无期限令牌均无法通过验证，轮换为 30 或 90 天即可恢复。
- **原生公网直连门禁**
  - **严禁**在非回环地址上提供无加密明文 HTTP 监听。
  - 若提供原生远程直连，必须强制 HTTPS 并按官方 MCP Authorization 规范实现 **OAuth 2.1（PKCE + `/.well-known/oauth-protected-resource` RFC 9728 + 受众/Scope 校验 + 短期令牌过期）**，不得在公网暴露静态长效明文凭据。

### 4. 本地调用审计与风险告知

- 服务端仅在内存中保留最近 100 条调用记录：`时间`、`客户端名称`、`方法/工具名`、`查询时间范围`、`结果状态（成功 / 401 / 403 / 超限）`。
- 设置页显式提示用户：**接入云端 AI 模型后，MCP 返回的活动统计数据会由客户端发送至对应模型服务商**。

---

调用摘要不包含密钥、原始参数或返回值。客户端使用次数与最后使用信息每 15 秒合并持久化，正常退出时再保存一次。Tauri 命令 `mcp_status` 返回状态、客户端公开字段和最近 100 条记录，`mcp_change` 处理设置与凭据变更，`mcp_clear_audit` 清空内存记录。

## 五、设置页交互与客户端接入

### 1. 设置页位置与布局约束

- 在 `src/pages/Settings.tsx` 的「采集与数据」分组中、`BrowserSettings` 之后新增 `McpSettings` 组件（遵循 `CLAUDE.md` 中 `PageShell` 与 `.topbar` 46px 定高、`flex-wrap: nowrap`、`z-index: 10` 的约束）。
- 面板包含 5 个区块：
  1. **服务开关与监听状态**：总开关、监听地址 `http://127.0.0.1:47821/mcp`、端口输入框、运行状态与端口冲突告警。
  2. **全局隐私边界**：6 个数据域 Scope 及 `reports:narrative` 复选框（高敏感项带醒目提醒，默认关闭）。
  3. **客户端与密钥管理**：「添加客户端」弹窗（填写名称、勾选权限、选择有效期 → 展示一次性明文 Token + **一键复制各客户端配置片段**）、已有客户端列表（展示前缀/权限/过期时间/最近活跃，支持编辑权限、轮换密钥、暂停与吊销）。
  4. **远程安全设置**：折叠高级区，配置允许的外部 `Host` 白名单与限流参数，附安全通道说明。
  5. **最近调用审计**：展示最近调用记录与一键清空审计日志。

### 2. 常见 MCP 客户端配置示例

推荐通过环境变量 `SNOOP_MCP_TOKEN` 传入令牌。Claude Desktop 的配置片段包含明文令牌，只能保存在受保护的本机配置中，避免同步或提交。修改端口后需同步更新客户端。

#### Codex CLI（`~/.codex/config.toml`）

```toml
[mcp_servers.snoop]
url = "http://127.0.0.1:47821/mcp"
bearer_token_env_var = "SNOOP_MCP_TOKEN"
```

#### Cursor（`~/.cursor/mcp.json`）

```json
{
  "mcpServers": {
    "snoop": {
      "url": "http://127.0.0.1:47821/mcp",
      "headers": {
        "Authorization": "Bearer ${env:SNOOP_MCP_TOKEN}"
      }
    }
  }
}
```

#### Claude Code（`.mcp.json`）

```json
{
  "mcpServers": {
    "snoop": {
      "type": "http",
      "url": "http://127.0.0.1:47821/mcp",
      "headers": {
        "Authorization": "Bearer ${SNOOP_MCP_TOKEN}"
      }
    }
  }
}
```

#### Claude Desktop（本机经 `snoop-mcp` stdio 桥接）

```json
{
  "mcpServers": {
    "snoop": {
      "command": "/path/to/snoop-mcp",
      "args": ["--url", "http://127.0.0.1:47821/mcp"],
      "env": {
        "SNOOP_MCP_TOKEN": "snoop_mc_..."
      }
    }
  }
}
```

---

#### 通用 HTTP

发起 `POST /mcp`，使用 `Authorization: Bearer ${SNOOP_MCP_TOKEN}`、`Content-Type: application/json` 与 `Accept: application/json, text/event-stream`。请先将示例中的环境变量替换为进程内的实际令牌。旧协议先调用 `initialize`，发送 `notifications/initialized` 后携带协商的 `MCP-Protocol-Version`。新协议请求携带 `Mcp-Method`、适用时的 `Mcp-Name`、`MCP-Protocol-Version` 与参数 `_meta` 中的客户端信息、能力及协议版本。

#### 本地构建

`node scripts/build-browser-host.mjs` 为两个独立 crate 构建目标平台二进制并放入 `src-tauri/binaries`。正式包通过 `tauri.bundle.conf.json` 将桥接程序安装到主程序旁。开发时可运行 `cargo build --manifest-path src-tauri/mcp-bridge/Cargo.toml --locked`，并把 Claude Desktop 的 command 改为开发产物的绝对路径。仅支持 `--url http://127.0.0.1:<port>/mcp`，不读取系统 HTTP 代理，不跟随重定向。

## 六、验证与验收标准

### 1. 数据口径与隐私单测
- 校验 `snoop_get_overview`、`snoop_get_app_usage` 与 `range_summary.rs` / `report/daily.rs` 口径一致：覆盖重叠区间并集、DST 切换、跨自然日切分、输入缺口覆盖率、`include_imported` 对 Tai 数据的隔离。
- 校验 `snoop_get_timeline` 与 `src/analytics/timeline.ts` 的 1 秒连续合并阈值一致：覆盖隐藏中间应用不误合并、不泄漏前驱/后继信息、游标在权限变更或导入后失效。
- 校验脱敏与禁区：Windows EXE 路径不外泄、忽略应用/域名对历史查询生效、`ai_audit_log` 与配置表不可访问。

### 2. 并发只读与无写副作用集成测试
- 使用临时加密 SQLCipher + WAL 数据库，在持续模拟写入活动桶、心跳和报告的同时并发发起 MCP 查询：
  - 断言数据库无任何由 MCP 引起的写入或旧报告快照回写；
  - 断言采集写入无丢批、无长期 WAL 锁死，记录 p95 延迟与内存增量。

### 3. 协议与安全测试
- 完整验证 `initialize` / `server/discover` → `tools/list` → `tools/call` → `resources/read` 流程。
- 验证无 Token / 错误 Token / 过期 Token / 已吊销 Token 返回 `401`；越权 Scope、非法 `Host`、未知 `Origin` 返回 `403`。
- 验证单客户端轮换后旧 Token 立刻失效、其他客户端不受影响；响应超 32 KiB 时正确截断并返回 `next_cursor`；端口冲突报错且不静默漂移；关闭开关与应用退出时干净释放端口与在途请求。

### 4. 真客户端端到端回归
- 在 Windows 与 macOS 安装包上实际验证 Codex CLI、Cursor、Claude Code（Streamable HTTP）及 Claude Desktop（`snoop-mcp` stdio 桥接）的工具发现、鉴权、查询问答与隐私开关实时生效。

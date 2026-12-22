# 浏览器插件阶段二 · 连接与同步

> 2026-12-22 · [融合方案](browser-extension-plan.md)阶段二的开发版实现。**两端独立删除**。目前正式来源白名单为空，正式桌面端不会启动浏览器 IPC。参见[插件说明](../browser-extension/README.md)与[开发版 Native Host 配置](browser-native-host.md)。

## 用户会看到什么

插件默认独立运行。用户在插件设置中点「连接 Snoop」，授权后确认要连接的桌面端，再决定分享哪些记录。连接成功后，桌面端能显示当前网站，已结束的停留可离线排队、重连补发。**同步不切碎连续阅读。同一来源的同一段时间即使重发多次，桌面端也只计一次。** 关闭 Snoop 不打断阅读。

| 操作 | 插件 | 桌面端 |
| --- | --- | --- |
| 桌面端退出、宿主断开 | 按有效采集规则继续，保留已授权的待发记录 | 清除实时状态，保留已入库记录 |
| 插件保留期到期、按网站或日期删除 | 裁剪本地记录，撤掉受影响的待发内容 | 已接收记录保持原样 |
| 插件清空全部记录 | 清空历史和待发内容，保留连接和规则，之后继续采集 | 不变 |
| 插件重置 | 停采，清历史、连接、队列、规则与实例标识。重连需重新授权 | 不变 |
| 主动断开连接 | 停止传输与排队，清理绑定和待发内容，保留本地历史和本地设置 | 已接收记录保留 |
| 桌面端清除某来源的网站数据 | 本地历史不变，旧连接不能再补发 | 删除该来源的事实与接收状态，撤销绑定。重新连接默认只传未来 |

插件删除确认框和保留期设置都写明 **「仅清除本插件中的记录。已同步到 Snoop 桌面端的副本仍会保留，请在桌面端单独清除。」** 如果有在途数据，补充「刚刚发出的记录可能已被桌面端接收。」桌面端反向提示「浏览器插件中的记录仍会保留。」协议 v1 没有远程删除命令。

阶段二交付连接、按来源查看状态与清除桌面副本、历史导入和增量同步。只存网站原始记录，不写 `activity_buckets`，不参与应用总时长、键鼠统计、报告、AI 或分享。与应用前台区间求交、跨配置文件归属、网站排行及完整规则编辑器留给阶段三。

## 1. 首次连接与历史范围

1. **授权通信。** 在插件设置页的点击事件中直接请求 `nativeMessaging`。拒绝、撤销或浏览器不支持时保留独立模式。安装、启动、弹窗轮询都不主动探测未授权的宿主。
2. **确认来源。** 经 Native Host 与正在运行的 Snoop 握手。首次只交换版本、环境和一次性配对信息，不传网站、历史条数或规则。桌面端显示配对请求，两端核对同一短码，确认后绑定桌面实例与插件来源。超时或取消即失效。连接权限不代表历史导入许可。
3. **选择范围。** 默认「仅从现在开始」，可附加「全部保留历史」或「指定日期」。先在本地预览可发送条数与日期，取消则不启用同步。按插件当前时区把日期固定为毫秒区间，之后切时区不改变授权。所有区间左闭右开。
4. **记录授权边界。** 在插件的串行队列中以确认时刻 `T` 固定增量起点。历史选择只覆盖 `T` 以前、确认时已有的记录。插件从 JSON 恢复的数据只进本地，之后需显式发起历史导入。后台不能因重新连接、恢复备份或游标丢失自动全量扫描并发送。

例如用户 10:00 开始阅读，10:15 选择「仅从现在开始」，10:45 离开。实时消息的起点最早是 10:15，最终发送 `[10:15, 10:45)`。本地仍保留一条 45 分钟记录。如果选择了全部历史，等原会话结束后一次发送完整 45 分钟。实时状态不提前泄露授权前的起点。

**执行方式**　已结算历史复用 [History](../browser-extension/src/core/history.ts) 的去重顺序，先消除旧记录重叠，再与授权范围、保留期取交集。以一次一致的本地快照生成历史待发引用，和授权边界一起提交。用游标处理，遇到旧数据重叠时按原始开始时间排序，传输再分批，避免全量 JSON 副本。快照进行中不穿插导入或删除，失败可重新确认。未结算会话只登记其适用范围，最终结算时合并相邻授权区间。不要调用会触发 `checkpoint()` 的 `History.export()` 来生成历史。

## 2. 实时状态和最终记录分开

| | 当前网站 `activity` | 最终记录 `batch` |
| --- | --- | --- |
| 来源 | tracker 已确认且允许采集的活动会话 | 已在 IndexedDB 提交的片段与授权区间的交集 |
| 时机 | 切换、失焦、暂停、忽略、重连及已有的 30 秒观察 | tracker 正常结算或用户明确选择历史 |
| 载荷 | 连接内递增的 `revision`、`observedAt` 和 `{domain, startedAt}` 或 `null` | 按 `seq` 顺序逐条发送注册域名与起止时间，支持无内容的 `skip` |
| 生命周期 | 每个来源内存中只留最新一份。断开立刻清，静默 90 秒清，过期不补写 | 本地保留到桌面事务提交并确认，或本地删除使其失效 |

只读 [tracker](../browser-extension/src/core/tracker.ts) 已提交的 `getActiveSession()`，按白名单构造消息。不能展开整个会话，也不能发 `getCurrentActivity().context`，后者可能含精确主机名和已忽略的网站。无痕、锁屏、窗口失焦或命中规则只发空状态，不附原因。重连先重新观测焦点，再发最新状态。旧连接的迟到消息一律丢弃。

实时记录仅用于「正在浏览」，不计时、不进 Outbox、不生成 `#current` 事实。超时按桌面端接收后的单调时间判断。崩溃、休眠、时钟回拨仍由 tracker 的 `lastObservedAt`、90 秒观察间隙与已提交时间边界处理。连接和重试逻辑不得主动切段。保留原有导入、导出、删除、必要的保留期处理等维护结算。

## 3. 存储和标识

### 插件

[IndexedDB](../browser-extension/src/core/database.ts) 从 v2 升到 v3，保留 `segments`、`settings`、`runtime` 和 `endedAt` 索引。只增建以下 ObjectStore，不回填、不改写旧片段，也不因升级自动授权。

| 新增 store | 键和内容 |
| --- | --- |
| `syncMeta` | 本地随机生成的 `installationId`、`profileInstanceId`，目标桌面实例、授权范围、`streamId`、`nextSeq`、`sentThrough`、`ackedThrough`、有效规则修订号与维护状态 |
| `outbox` | 主键 `[streamId, seq]`，索引 `localSegmentId`。保存本地片段引用、允许发送的区间、规则版本或无内容的跳号标记。无第二份域名历史 |
| `desktopRules` | 按绑定保存最后接受的完整规则快照及 `rulesVersion`。本地设置仍归 `settings` |

[SiteSegment](../browser-extension/src/shared/types.ts) 始终只有 `id / domain / startedAt / endedAt / incognito / schemaVersion / createdAt`。保留 [七字段校验](../browser-extension/src/data-management/normalization.ts) 和 `DATA_SCHEMA_VERSION = 1`。备份不携带来源、授权、序号、队列或规则。插件版本、IndexedDB 版本、备份版本和通信版本分别演进。

| 标识 | 作用 |
| --- | --- |
| `sourceId` | 桌面端为已核准的环境、扩展来源、安装及配置实例分配的稳定键。实例 ID 在当前配置文件内生成，不取真实配置路径或账号。重启和升级保持，重置、重装后视为新来源 |
| `streamId` | 每次正式绑定由桌面端新建，仅允许该来源当前授权的流。短暂掉线沿用原流，主动解绑后旧流不能复用 |
| `(sourceId, streamId, seq)` | 不可变的投递身份。流内从 1 单调递增，使用安全整数，与时间、片段 ID 和实时状态序号无关 |
| `SiteSegment.id` | 仅用于本地定位，裁剪时可以变更或复用，不直接用作桌面事实键 |

同一扩展 ID 可出现在多个配置文件里。若复制整个配置文件导致两个客户端争用同一身份，拒绝并发写入并提示重新配对，不合并两条序列。

### 桌面端

[桌面接收器](../src-tauri/src/browser_sync.rs)使用应用数据目录内独立的 [SQLCipher 网站库](../src-tauri/src/browser_sync/store.rs) `browser.db`。现有 [SQLite 导出](../src-tauri/src/db_export.rs) 经 [sqlcipher_export](../src-tauri/src/db/cipher.rs) 生成明文整库快照，直接在主库建表会把域名和授权状态带入用户的旧导出流程。独立库让主库导入、替换和导出保持原有范围。

- 主库解锁后复用已加载的加密能力，为网站库单独建表和迁移。不能再次调用主库初始化或套用主库待导入文件处理。网站库不可用时拒绝确认，不阻塞原应用采集。
- `browser_sources` 存来源与授权状态，`sync_streams` 存流和连续确认位置，`site_facts` 存已接受的域名和有效区间，以投递键加区间序号唯一约束，按来源和时间建索引。没有指向应用桶的外键。
- 桌面端提供「清除此来源的网站记录」和「清除全部网站记录」。在接收器互斥锁内撤销相应流，清理事实和进度，再清实时状态。旧流即使重放也不能重建授权。原有[活动数据清理](../src-tauri/src/commands.rs)只操作主库。[桌面设置](../src/pages/settings/BrowserSettings.tsx)分别说明两类操作的范围。

## 4. 可靠投递与本地裁剪

### 正常路径

1. **结算。** 扩展 [service worker](../browser-extension/src/background/index.ts) 继续串行处理观察、设置、历史修改和 ACK。已授权时，扩展 `putRuntime(session, segment)` 的同一 IndexedDB 事务，同时写入运行状态、片段、`nextSeq` 和待发引用。只更新观察时间时不分配序号。事务完成后再更新内存和触发发送。
2. **发送。** 每流只允许一个未确认批次。队列中取出连续记录，按当前保留期、授权、有效规则再核对本地内容。先持久化本次允许发出的最高序号 `sentThrough`，提交后在同一串行任务内调用 `postMessage`。不在事务里等待 IPC，也不让等待 ACK 堵住下一次标签事件。超时后断开旧连接并重新握手。
3. **接收。** 桌面端校验绑定、流、连接、消息结构、域名、时间和序号。只接受从 `ackedThrough + 1` 开始的连续新后缀。事实入库与推进游标在同一事务中完成，提交后才回 ACK。重复前缀不重写，缺号返回 `expectedSeq`，非法批次整批回滚并指出问题序号。Host 写入管道成功不算确认。
4. **回收。** 插件只接受当前连接、当前流且未越过已发送上限的连续 ACK。同一事务更新 `ackedThrough` 并清掉已确认队列项，保留本地历史。重连核对同一绑定的桌面提交位置 `D`。只有 `ackedThrough ≤ D ≤ sentThrough < nextSeq` 才能回收至 `D`，否则停止发送并要求重新确认。

**已提交的事实在该桌面端主动清除前不可变。** 网络重发按投递身份去重。用户再次导入同一日期、恢复 JSON 后再次授权或裁剪后生成新序号时，桌面端还要按同一 `sourceId` 的已接收时间区间去重。相同域名只补未覆盖部分，跨多个空隙可生成多个有序区间。不同域名重叠的部分保留先提交事实，报告冲突时长，不覆盖旧记录。完整覆盖也正常确认。各来源独立，阶段二不把不同来源的时长相加。

### 删除时如何处理序号

[prepareDeletion](../browser-extension/src/data-management/data-manager.ts) 会让左段沿用原 ID，右段使用 `split:<cut>:N`。保留期滚动截断也会产生右尾段。因此不能用本地 ID 查到哪一行就把哪一行当原消息重发。

- **原记录已确认**　只改本地历史。裁剪产生的左右段均不自动入队。
- **原记录仍在队列或已发未确认**　在 `applyChanges` 或 `clearSegments` 的同一事务中，把旧序号改为只含序号的 `skip`，清掉引用和时间。仅将「原待发区间 ∩ 剩余片段 ∩ 当前授权」分配新序号。完整删除没有新序号。导入产生的新增行不走此路径。
- **发送前才发现过期**　即使每小时的清理任务还没跑，也要裁掉已过期部分。单次发送固定一个截止时间，对从未发出的尾段可在原序号内缩短待发范围。可能已发出的尾段按上一条处理。跳号只让接收方推进确认位置，对已经提交的事实没有删除或更新作用。
- **在途批次**　停止旧批次重试，重连时桌面端先让旧连接失效，再读取已提交游标。已到达桌面端的原件可能仍然存在。重连只发送剩余内容，按来源去重。不能从旧内存批次复原已删除的数据。

例如 `seq=41` 原为 `example.com [10:00, 10:45)`，本地删除 `[10:10, 10:25)`，假设后面没有其他待发项。

| 删除发生时 | 插件下一步 | 桌面最终保留 |
| --- | --- | --- |
| 41 从未送达 | 41 跳过，42 传左 10 分钟，43 传右 20 分钟 | 30 分钟，连续确认到 43 |
| 41 已提交，ACK 在路上丢失 | 重连获知 41 已确认，42、43 都被原区间覆盖 | 原始 45 分钟，连续确认到 43 |
| 41 的 ACK 已在插件提交 | 不再排队 | 原始 45 分钟，确认到 41 |

删除发起时，先阻止相关发送，再执行原有的维护结算和删除。当前 `History.delete()` 会先单独调用 `checkpoint()` 或 `stop()`。需在这之前持久化待完成的删除意图，启动时优先恢复，完成后同事务解除发送限制，避免 worker 在两次写入之间退出导致原件补发。重置还要防止重启后恢复旧的采集许可。

### 故障和可见状态

插件设置显示「未连接 / 等待确认 / 同步中 / 已同步 / 桌面端离线 / 需处理」、待发记录数、最近确认时间和重试入口。跳号不算网站记录。弹窗仅展示简短状态。区分找不到宿主、宿主可用但桌面未运行、权限被撤销、版本不兼容和存储失败。

- 授权仍有效时通过 `alarms` 退避重试，建议 30 秒、1 分钟、2 分钟，最多 5 分钟并加入抖动。允许手动立即重试。worker 重启从持久状态恢复。未授权、主动断开或协议不兼容不循环拉起进程。
- 临时错误原序号重试。永久错误显示原因和序号，允许用户放弃该条并发送 `skip`，不能伪造 ACK。队列压力不能导致自动删除本地历史。
- 同步存储失败时先回滚整个事务。若仅同步部分失败，尝试在新事务中保存本地计时与「同步中断」标记，修复后由用户确认补传范围。若本地也写不进，明确报错，不推进内存状态或游标。

## 5. 规则只能收紧本地采集

阶段二先定义合并逻辑和快照协议，接入桌面全局暂停。网站规则编辑器可以后交付。桌面应用的进程忽略列表不能直接当作网站规则。

```text
effectivePaused  = !local.onboarded || local.paused || desktop.paused
effectiveIgnored = normalize(local.ignoredDomains ∪ desktop.ignoredDomains)
```

- 只有用户能改变插件本地设置。桌面下发完整快照，包含绑定、`rulesVersion`、暂停位和规则列表。只接收当前绑定的更新版本，相同版本且内容一致可重复确认，旧版本或同版本不同内容拒绝。校验失败保留上一版。任一侧改变有效规则时递增插件自己的修订号，供待发引用核对。UI 分开标注「本地」和「来自 Snoop」，解除桌面暂停不会取消本地暂停。
- 采集前按[现有主机匹配](../browser-extension/src/core/domain.ts)判定。精确的 `docs.example.com` 只匹配该主机，`*.example.com` 覆盖根域和子域。有效设置同时用于初始化、事件快照提交、活动会话恢复与实时发送。收紧时按事件时间结算允许的前段、清空实时状态，持久化规则后再确认。恢复时重新观察，不补算暂停期。
- 暂时离线继续执行上次已确认的规则。重连先取规则，再传实时和积压数据。离线时桌面上的新操作无法立即影响插件，界面应显示规则是否已送达。主动解绑时明确告知桌面限制将解除，保留本地规则。权限被外部撤销时停止通信，保留最后的限制到用户明确解除或重新连接。
- 暂停期间冻结网站内容发送，不删除历史。新增忽略规则不追删两端已保存的记录。历史记录只有注册域名，不能从 `example.com` 还原当时是否访问过 `docs.example.com`。对历史导入、跨规则变更的会话及旧规则下的积压记录，如有精确主机或子域通配规则且无法排除命中，保守跳过该注册域，预览显示跳过数。已排队的跳过项转成 `skip`。新采集按真实主机匹配。规则放宽不自动补发已跳过内容。

## 6. 协议、宿主和发布

[插件连接器](../browser-extension/src/sync/connector.ts)和桌面接收器协商协议版本，当前只支持 `protocolVersion = 1`。Rust Native Host 校验来源和帧格式，透明转发协议消息。没有交集时显示兼容性提示，不传域名、不清队列，后台重启后仍等待手动重试。插件继续独立发布，仅在插件内部检查 [package.json](../browser-extension/package.json) 和 [manifest.json](../browser-extension/manifest.json) 的版本一致性。

| 消息 | 约束 |
| --- | --- |
| `hello → welcome` | 交换 `supportedProtocolVersions`，返回选定版本、桌面实例和新连接 ID。配对或恢复授权后才可访问来源进度 |
| `pair → pending`、`pairStatus / resume → ready` | 首次配对每秒查询短码审批状态，5 分钟过期。审批后返回 `sourceId`、`streamId`、`ackedThrough`、规则快照和一次性交付的恢复凭据。桌面只保存凭据摘要。恢复连接须验证凭据和来源 |
| `getRules / rulesAck → state` | 空闲时每 5 秒检查一次，`ready`、`state` 和 `ack` 都附带完整快照。插件确认已生效版本。未经支持的必需规则不得按空规则执行 |
| `activity` | 最新状态覆盖旧状态，可丢弃，无持久 ACK |
| `batch → ack / state / error` | 桌面返回连续已提交位置。规则有变化或处于暂停时只返回最新规则。错误可附可重试性和预期序号。拒绝未知消息、越权来源、额外字段和超限输入 |
| `disconnect → disconnected` | 插件主动解绑时尽力通知桌面撤销该流。离线时只清本地授权，下次确认配对会替换旧流 |

绑定后的请求携带协商版本、连接 ID 和流 ID，由连接确定来源。每批最多 128 条，每帧 UTF-8 编码后最多 256 KiB。以下示例的序号 41 只推进确认位置。

```json
{
  "type": "batch", "protocolVersion": 1, "rulesVersion": 1,
  "connectionId": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", "streamId": "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
  "items": [
    { "seq": 41, "kind": "skip" },
    { "seq": 42, "kind": "fact", "domain": "example.com", "startedAt": 1700000000000, "endedAt": 1700000600000 }
  ]
}
```

**权限与传输**　在清单中仅新增 `"optional_permissions": ["nativeMessaging"]`，保留原四项必需权限及无痕禁用。设置页负责请求权限，后台检查 `permissions.contains`、监听撤销并管理 `runtime.connectNative()`。Native Host 只做来源校验、JSON 帧校验和受限 IPC 转发。标准输入输出为本机字节序的四字节长度和 UTF-8 JSON，标准输出不得混入日志。禁止通用 Tauri 命令、本地 HTTP、访问数据库或拉起桌面主窗口。日志不含域名、规则、配对凭据及原始载荷。

| 隔离项 | 开发版 | 正式版 |
| --- | --- | --- |
| 扩展来源 | 仅开发构建注入固定开发公钥，临时目录也能稳定得到开发 ID | 精确列出 Chrome Web Store 和 Edge Add-ons 实际 ID，拒绝开发 ID |
| Host 名称 | `org.feedra.snoop.dev.browser` | `org.feedra.snoop.browser` |
| 桌面目标 | `org.feedra.snoop.dev` 的 IPC、数据目录和授权 | `org.feedra.snoop` 的 IPC、数据目录和授权 |

Host 复核浏览器传入的精确来源，不信任载荷自报的环境。Edge 可以安装 Chrome 商店扩展，不能仅凭扩展 ID 认定浏览器品牌。应用与宿主校验同一用户、对端程序和绑定会话。Windows 使用仅当前用户可访问的本机命名管道，macOS 使用私有目录中的 Unix socket。当前[注册脚本](browser-native-host.md)只处理开发环境。正式发布还需接入 [NSIS 安装钩子](../src-tauri/windows/installer-hooks.nsh)、macOS 应用签名和两种浏览器的清单，并验证升级、移动与卸载。

协议依据见 [Chrome 可选权限](https://developer.chrome.com/docs/extensions/reference/api/permissions)、[Chrome Native Messaging](https://developer.chrome.com/docs/extensions/develop/concepts/native-messaging)、[MV3 生命周期](https://developer.chrome.com/docs/extensions/develop/concepts/service-workers/lifecycle)、[开发扩展 ID](https://developer.chrome.com/docs/extensions/reference/manifest/key) 和 [Edge Native Messaging](https://learn.microsoft.com/en-us/microsoft-edge/extensions/developer-guide/native-messaging)。

## 7. 验收清单

| 步骤 | 交付和通过条件 |
| --- | --- |
| 1. 打通开发环境 | 先用虚构域名和空状态跑通授权、握手、配对、退出及重连。Windows / macOS × Chrome / Edge 分别验收。拒绝授权、缺宿主、接错环境、无共同协议都能继续独立计时 |
| 2. 插件持久化 | v1、v2 老库升级到 v3，原 JSON 明细双向兼容。故意中止结算、裁剪、重置和 ACK 事务，重启 worker 后均无错位的引用和游标。更新[打包检查](../browser-extension/tests/integration/smoke.test.ts)对可选权限的断言 |
| 3. 桌面接收与补发 | 共用一套 TS / Rust 协议样例。验证先装任一端、离线积压、提交后丢 ACK、缺号、重复批次、旧连接、双配置文件、重复授权历史、清除后旧流回放。检查明文 SQLite 和 JSON 导出均无网站数据 |
| 4. 实时与规则 | 连续阅读 45 分钟，中途断开重连仍只有 1 条长留。切站后立即换状态，超时不生成事实。测试精确主机与通配、离线暂停、旧版规则、权限撤销、时钟回拨、跨午夜裁剪和 JSON 恢复 |
| 5. 发布前 | 商店来源确认后复验正式包，检查开发与正式包交叉连接均失败。验证升级、卸载、移动应用、真实用户授权提示、两端清除提示与隐私披露 |

### 自动化验证与边界

- 在 `browser-extension/` 运行 `npm test` 检查旧库迁移、长会话、授权、裁剪、重启恢复、权限撤销和协议错误。运行 `npm run test:desktop` 通过测试端口把实际插件连接器对接到 Rust 接收器的临时加密库，覆盖配对、授权、丢 ACK 恢复、暂停与独立删除。
- `npm run test:browser` 和 `npm run test:browser:dev` 在临时 Chromium 配置中加载各自构建，验证扩展 ID、初始权限、连接界面、主机选择、历史预览及补传。授权选择和 Native Messaging 端口由测试替身提供。
- Rust 单元测试检查网站库的加密和主库隔离，Native Host 测试在 Windows 上覆盖实际命名管道和进程校验。尚未注册真实 Host 或通过系统权限弹窗配对。Edge 和 macOS 真机验收仍待完成。

### 设计阶段的补充实验

- 使用现有 tracker 和内存 IndexedDB 回放 45 分钟，每 30 秒正常观测得到 1 条长留，改用 `checkpoint()` 得到 90 条一瞥。给备份明细分别加上 `installationId`、`profileInstanceId`、`seq`、`syncedAt` 均被拒绝。
- 在独立的 Chrome for Testing 158.0.8127.18 配置中，仅修改临时构建副本的可选权限，确认扩展能加载且初始未获授 `nativeMessaging`。未请求实际授权或注册宿主。
- 单片段模型用现有裁剪函数，枚举 1,950 个删除区间和 63 个过期切点，组合 3 个授权起点与 3 种 ACK 状态，共 18,117 组。模拟结果符合第 4 节，未覆盖真实 IPC、磁盘故障和并发进程。

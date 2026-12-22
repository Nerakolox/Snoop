# 浏览器网站停留时长调研

2026-12-20 · [Issue #5](https://github.com/Nerakolox/Snoop/issues/5) · Snoop v1.0.0（`873110c`）

> 早期调研保留了「断开即停计、只存应用桶明细」的备选设计。当前采用[独立插件与可选融合](browser-extension-plan.md)，断线仍本地记录，桌面单独保存网站事实。连接和补发以[阶段二设计](browser-extension-phase-2.md)为准。

**技术上可行。建议先在 Windows 和 macOS 上验证 Chrome、Edge 的域名统计。** 扩展识别获得焦点的标签页，Snoop 桌面端决定哪些时间可以计入。网站时长是浏览器前台时间的明细。比如 Chrome 在前台 30 分钟，其中 GitHub 18 分钟、另一站 7 分钟、未归属 5 分钟，概览和报告的应用总时长仍是 30 分钟。

首版建议默认关闭，用户开启后只保存网站域名。Issue 还希望按具体页面回看，后文单列可选的页面模式。**只交付域名统计尚未覆盖全部期望。** 本次做了源码核对、官方文档调研和模拟验证，尚未安装扩展或实测跨进程通信。

## 从浏览器接入 Snoop

建议采用一套 Manifest V3 扩展，通过 `runtime.connectNative()` 连接随 Snoop 分发的小型 Rust 宿主，再由宿主通过受限的本机进程间通信连接正在运行的桌面端。宿主只转发经过校验的消息，数据库和计时逻辑留在桌面端。

| 选择 | 对 Snoop 的影响 |
| --- | --- |
| [Chrome](https://developer.chrome.com/docs/extensions/develop/concepts/native-messaging) 和 [Edge](https://learn.microsoft.com/en-us/microsoft-edge/extensions/developer-guide/native-messaging) 的 Native Messaging | 浏览器按宿主清单校验扩展来源，通过标准输入输出通信，网页没有可调用的本地端口。代价是分发宿主、注册清单和处理升级 |
| 扩展直连回环 HTTP 或 WebSocket | 省去宿主，但需要维护本机端口、显式配对、来源与逐次请求鉴权。仅监听回环地址不足以限制调用方，首版不建议 |
| 只读桌面窗口或浏览历史 | [现有前台识别](../src-tauri/src/platform/mod.rs#L5)只有应用名与标识。同一应用内切页没有可靠边界，访问记录也无法判断窗口持续获焦多久 |

[ActivityWatch 的浏览器扩展](https://github.com/ActivityWatch/aw-watcher-web)提供了由扩展识别活动标签页的先例。Snoop 可以沿用这项分工，缩小保存范围。

### 权限和交互

- 用 [`tabs`](https://developer.chrome.com/docs/extensions/reference/api/tabs) 获取活动页的 URL 和可选标题，用 `nativeMessaging` 与本机宿主通信。[`activeTab`](https://developer.chrome.com/docs/extensions/develop/concepts/activeTab) 只在用户主动触发后临时授权，无法覆盖跨站连续统计。`tabs` 的可见范围比当前标签页更广，授权前要说明扩展能看到什么、实际保存什么。无需 `<all_urls>`、`history`、`scripting`、内容脚本或读取网页正文、表单、剪贴板。若引入定时重连，再按需声明 `alarms`。
- 扩展首次使用时展示采集范围与用途，用户明确同意且桌面端启用后才开始统计。扩展弹窗展示「本站今日前台时长」、连接状态和「忽略本站」。宿主只允许返回已确认的当前站点汇总，不提供任意域名的历史查询。暂停或未连接时解释原因，避免把缺失数据展示成零。
- [Chrome 商店政策](https://developer.chrome.com/docs/webstore/program-policies/limited-use)和[隐私问答第 13、14 项](https://developer.chrome.com/docs/webstore/program-policies/user-data-faq)要求浏览数据直接服务于显著说明的用户功能。本地处理也要披露并提供隐私政策。单独的收集声明不能代替扩展交互。[Edge 政策](https://learn.microsoft.com/en-us/legal/microsoft-edge/extensions/developer-policies)第 1.2.3、1.3 和 1.5 节还涉及外部依赖、审核测试步骤和个人信息。两家商店都要明确桌面端依赖、权限、保留与删除方式，分别准备审核材料。

### 宿主和安装

`connectNative()` 会启动新进程。直接指向 [Tauri 单实例入口](../src-tauri/src/lib.rs#L61) 会进入桌面应用启动流程。独立宿主可以避免唤起窗口、重复打开数据库和普通日志污染协议输出。

- **浏览器到宿主**　清单 `allowed_origins` 精确列出两家商店的扩展 ID，宿主复核调用来源。Edge 可安装 Chrome 商店版本，不能据扩展 ID 推断浏览器品牌。开发版独立注册，正式清单不放开发 ID。只允许固定消息类型，校验版本、长度、字段和频率，禁止网页外部消息入口。
- **宿主到桌面端**　Windows 用仅当前登录用户可访问、拒绝远程客户端的命名管道，macOS 用用户私有目录下的 Unix socket。校验对端用户、宿主程序身份与会话授权，双方验证后才下发规则或发送域名。来源参数只用于浏览器这一段，不能单独证明本地调用方身份。不要透传通用 Tauri 命令。
- **Windows**　当前 [NSIS 为 perMachine](../src-tauri/tauri.conf.json#L76)。建议在[安装钩子](../src-tauri/windows/installer-hooks.nsh)按实际安装目录生成清单，分别注册到 HKLM 下 Chrome、Edge 的 `NativeMessagingHosts`，按用户启用。验证旧路径迁移、静默升级、宿主占用文件及卸载清理。
- **macOS**　宿主随应用签名、公证。用户开启时，在 Chrome 和 Edge 各自的用户级 `NativeMessagingHosts` 目录写入指向应用包内宿主的绝对路径。移动应用后重启修复，关闭集成时移除自己的清单。拖走应用包不会触发清理，需要提供手动移除说明。
- **后续浏览器**　Brave、Vivaldi、Arc 逐个验证清单查找路径、前台标识、分屏及焦点事件。[Firefox](https://developer.mozilla.org/en-US/docs/Mozilla/Add-ons/WebExtensions/Native_messaging)可复用消息协议，需要适配 `allowed_extensions`、清单位置、启动参数和后台运行方式。

## 时间怎么算

「停留」指网站所在的活动标签页占据前台的时间。阅读时没有输入也计时，后台播放、最小化和切到别的应用期间不计。这个指标不能证明用户一直在看屏幕，也不改变现有[键鼠活跃时长](../src-tauri/src/db.rs#L10)定义。

[采集器](../src-tauri/src/activity_tracker.rs#L236)按应用切换或超时结算，忽略同应用重复通知。普通应用切换有 1 秒稳定性判断，最终[单桶最多保留 5 秒](../src-tauri/src/activity_tracker.rs#L343)。仅在结算时取最后一个标签页，会把前几秒都算给最后一个网站。每次切页强制关闭应用桶，又会改变键鼠活跃时间和短桶过滤结果。

1. **扩展报告状态变化。** 启动、重连和恢复时确认窗口 `focused` 且未最小化，再查该窗口唯一的活动标签页。监听 [`windows.onFocusChanged`](https://developer.chrome.com/docs/extensions/reference/api/windows#event-onFocusChanged)、窗口关闭以及 [`tabs.onActivated`、`onUpdated`](https://developer.chrome.com/docs/extensions/reference/api/tabs#event-onActivated)、移除、替换和跨窗移动。仅给当前候选页切段。失焦、切页或地址不明立即结束旧段。新页 URL 可能尚未就绪，等确认后再开始。后台页更新、仅标题变化不得重启计时。
2. **桌面端统一排序。** 消息带连接会话、递增序号、规则版本和当前网站或空状态。扩展丢弃过期异步查询，桌面端拒绝旧连接、乱序和重复消息。以桌面收到状态的时间划界，用单调时钟算间隔，再映射到活动桶时间。遇到时钟跳变或休眠就断段。这个选择会有事件投递误差，需真机测量。
3. **同一时刻最多一个网站。** 用实际前台应用核对浏览器来源，Windows 取[可执行文件路径](../src-tauri/src/platform/windows.rs#L154)，macOS 取 [bundle ID](../src-tauri/src/platform/macos.rs#L236)。每条连接在握手时报告浏览器类型，仅用于匹配前台应用，不用作身份凭据。同浏览器多配置文件各有连接，旧连接的失焦不能结束新连接。分屏或来源冲突无法确定唯一焦点时留空。Windows 后台 worker 启动宿主时 `--parent-window` 可为 0，不能靠该值匹配窗口。
4. **只分配已记录的时间。** 保留短期内存事件序列，在[生成待写入的应用桶](../src-tauri/src/activity_tracker.rs#L369)时，将网站获焦区间与允许采集区间、匹配的浏览器桶 `[bucket_start, bucket_start + duration_ms)` 求交集。按时间顺序裁掉重叠，丢弃零长片段。失焦立刻截断网站，不等待应用防抖结束。应用桶被过滤、截短、丢弃时，网站片段同步处理。剩余时长统一显示「未归属」，不标注无痕或忽略原因。
5. **中断后不补算。** 断开时立即结束，连接半开时用短期心跳超时限制误计。可先试每 2 秒确认一次，连续 3 次未收到则停计，测量误差和功耗后再定。Snoop 未运行时不缓存浏览历史、不自动拉起桌面端。重连只请求当前快照。按 [MV3 生命周期](https://developer.chrome.com/docs/extensions/develop/concepts/service-workers/lifecycle)处理端口断开和 worker 重启，重试采用退避，不能只靠常驻内存或定时器恢复。

## 数据和隐私

**每个浏览器桶可以有零到多个网站片段。** 建议增加 `site_segments(bucket_id, offset_ms, duration_ms, site)`，以 `(bucket_id, offset_ms)` 为主键，外键指向 `activity_buckets.id` 并设置 `ON DELETE CASCADE`。在[现有写入事务](../src-tauri/src/activity_tracker.rs#L844)确认父行插入成功后写片段。遇到重复桶直接跳过。应用总量、键鼠和分类沿用原查询，网站只汇总片段，若同一时间被多个桶覆盖，先去重再分配。不要在一对多联表结果中累加应用时长或键鼠次数。

| 环节 | 建议行为 |
| --- | --- |
| 默认域名模式 | 仅处理 HTTP(S)。扩展侧用 URL 解析器和随版本更新的本地 [Public Suffix List](https://publicsuffix.org/learn/)（含私有后缀）提取可注册域，避免把不同的 `*.github.io` 用户合并。默认跳过 IP、localhost、无可注册域的主机与浏览器内部页。原始 URL、标题、标签 ID 不进消息、日志或数据库 |
| 可选页面模式 | 另行授权，可按站点开启。只对已允许的站点保留经过规则筛选的路径及可选标题。始终去掉凭据、查询串、片段。路径和标题仍可能包含私密信息，需独立的保留期限和清空入口。仅查询参数或 hash 不同的页面可能合并 |
| 暂停、忽略和隐私窗口 | 清单设 [`incognito: "not_allowed"`](https://developer.chrome.com/docs/extensions/reference/manifest/incognito)，并检查窗口和标签隐私标记。桌面端下发规则，扩展先过滤，命中时仅发空状态，桌面再次校验。首版忽略范围与可注册域一致，包含其子域，明确显示影响范围。忽略网站或进入无痕窗口时，停止记录站点，原有浏览器应用时长和键鼠计数仍会保留。需要同时停止两类记录时，忽略整个浏览器或全局暂停 |
| 规则变更 | [现有设置](../src-tauri/src/settings.rs#L95)通过共享状态更新，采集器在结算时检查暂停。网站规则需即时截断、撤销旧版本，在新规则确认前停采，覆盖同桶内暂停再恢复。忽略名单本身也是敏感数据，建议保存在加密库内，避免写进普通设置 JSON |
| 时间线与统计 | 按[原始桶](../src-tauri/src/commands.rs#L185)查询，沿用日期和应用筛选。浏览器行可展开网站明细，站点排行可按浏览器筛选。不可用[合并后的时间线色块](../src/analytics/timeline.ts#L93)反推停留区间，合并可能跨过短空隙。应用总时长沿用[区间并集](../src/analytics/aggregate.ts#L23) |
| 日、周、月报 | 沿用[父桶开始时间归日](../src-tauri/src/report/common.rs#L154)，本地报告增加常用网站和时长。建议把网站榜单单独关联报告，清理覆盖时段时删除受影响榜单，保留原有应用报告。旧报告显示「未采集」，不把网站写入[永久快照](../src-tauri/src/report/store.rs#L35)、年度手账、分享图片、[AI 请求](../src-tauri/src/report/narrative.rs#L192)或审计原文 |
| 清除和导出 | [区间清除](../src-tauri/src/commands.rs#L485)沿用左闭右开范围，测试外键级联和待写队列，防止清除后旧数据回流。现有 JSON 只导出选定字段，[SQLite 导出](../src-tauri/src/db/cipher.rs#L227)会复制整库到明文文件。建议默认生成不含网站片段、榜单和规则的副本，完整导出需单独确认。排除数据应在生成副本时完成 |

## 已验证和待验证

**内存 SQLite 模拟。** 用一个 5 秒、4 次按键的浏览器桶，模拟同站两个标签各 1 秒、另一站 2 秒、未归属 1 秒。三个网站片段直接联表后对应用字段求和得到错误的 15 秒和 12 次按键。分别汇总得到两个网站各 2 秒，应用保留 5 秒和 4 次。模拟还覆盖过期序号、重复插入、跨桶裁剪、范围删除和全量级联删除。另用 1,000 组随机事件将区间求交结果与逐毫秒参考值比对，26,137 个片段均未重叠或超出允许的浏览器时间。以上使用简化模型，未执行正式采集器。

**首个原型应先打通两个系统各自的 Chrome 和 Edge。** 用测试域名按下表回放，记录切换延迟、丢失时长和重连时间。先测准前台边界和安装生命周期，再接入统计页面。

| 真机场景 | 通过条件 |
| --- | --- |
| 5 秒内 A → B → A、同站多标签、前进后退、后台刷新 | 保留段内顺序，后台不增加时长，同一时刻最多一个站点，键鼠总数保持不变 |
| 双窗口、双配置文件、分屏、Chrome ↔ Edge、切编辑器、最小化 | 只计唯一获焦页。每个浏览器的网站合计不超过其前台时间，切走后旧页不续计 |
| 普通转无痕、忽略站点、同桶暂停和恢复、锁屏唤醒 | 禁止时段无网站记录，旧页不延续。检查消息、日志、报告、AI 审计和导出均无禁止内容 |
| 浏览器或宿主退出、重启扩展、Snoop 先关后开 | 不崩溃、不唤起多余窗口、不补算缺口。重连后即使用户不再切页也能恢复 |
| 跨午夜、升级旧库、报告重算、区间清除、导出 | 应用总量和分类保持一致，旧数据不伪造站点，删除后没有残留榜单或孤立明细 |
| 双商店来源、安装移动、静默更新、卸载重装 | 授权来源正常连接，未授权来源被拒绝。清单路径正确，开发版与正式版互不串用 |

# Diagnostic Evidence：统一观测与诊断机制

Diagnostic Evidence 让产品和 CLI 向原 owner 查询已经取得的观察。本页定义证据的含义、接入边界和错误码设计，覆盖 AgentMux 自身及其中运行的 Agent、Browser 等对象。[公共协议](../specs/diagnostic-evidence-protocol.md#agentmux-公共入口)列出源码已接入的领域、查询目标及近期记录的发现方式。通用诊断查询没有启动采样或读取大型原件的接口。性能采集和原件读取已有各自的 [metrics 入口](../architecture/performance-diagnostics.md)，安装版本的实际能力以该版本为准。

[文档导航](../README.md) · [交互专题索引](agentmux-desktop-interaction.md) · [系统职责地图](../architecture/system-ownership.md) · [公共能力来源](../specs/public-capabilities.md)

## 目标与交付边界

各模块应能以相对统一、可插拔的方式产生和集成诊断证据，便于当次排查、未来回查及 Agent 辅助诊断。诊断对象包括 Core、Host、client 等 AgentMux 模块，也包括实际执行中的 Agent、Browser 等。Message 投递、截图和性能观察是检验接入边界的不同领域，不限定长期范围。

通用机制提供准确目标与引用、显式关联、来源和时间语义、有界查询、部分结果，以及隐私、留证和诊断自身失败的公共边界。具体事实采集、领域 payload、原始材料、业务错误解释、恢复动作及领域 API/CLI 由对应模块 owner 实现。新增领域不应要求通用层增加该领域的业务判断。

机制交付包含完善且 SSOT 的协议与接入文档，使模块 owner 可以快速理解并完成接入。内部使用 TypeScript 强类型；实际外部数据在原读取边界解析。接口、命名和层数保持简洁，不以通用性为由要求每层 schema、全局注册框架或统一业务状态数据库。

使用者先看到失败步骤或观察范围、已知与未知、准确引用和可执行动作；技术详情和实际保留的原材料仍可达。诊断自身的读取、保存、上传、裁切、过期、未确认及采样中断同样可见。机制失效、资源压力或慢读者只能影响该次诊断，不能拿走健康 Agent、Browser 的能力、原身份、草稿和工作面；保护边界沿[共享规则](behavior/shared-rules.md#低资源下的正确性与可恢复性)与[Session 恢复](behavior/session-recovery.md)。

## 原事实 owner

| 原 owner | 持有的事实 | 机制的消费边界 |
| --- | --- | --- |
| ctxmux | Run、PTY、进程、ordered bytes、Replay、Gap、Runtime 状态及原生存储事实 | 读取实际公开来源；缺原 producer 时明确不可取得 |
| Core / Provider | AgentSession、语义、准备失败、Input admission、Permission、Provider 原生协议及恢复 | 保留原记录；原生解释留在 Provider |
| Desktop / client | 点击、IPC 回执、capture/select/save、App 身份、权限观察、Renderer 和宿主观察 | 记录自己实际取得的事实，不创作 Core 输入或 Native 处理事实 |
| 领域采集 owner | 本领域采样、限制决策、覆盖范围、artifact 与采集生命周期 | 可接入普通 reader 或显式采样操作，不成为新的 Runtime owner |
| 公共业务服务 | 原调用者权限、路由、原 owner 的查询结果 | 有界分派、核验关联与组合安全投影，不复制业务状态 |

分层和执行身份沿[系统职责地图](../architecture/system-ownership.md)。Settings、Session 服务窗、Toolkit、产品详情和 CLI 是消费者，不因展示同一结果而拥有第二份业务事实。

## 包与逻辑模块

核心包位于 `packages/diagnostic-evidence`，包名为 `@agentmux/diagnostic-evidence`。名称明确诊断证据用途，公开类型使用 `DiagnosticEvidence` 前缀，避免与泛用 Source、Context、Record 或项目已有 evidence 概念重名。包若对外发布，须先核对名称冲突、平台与 exports；本文不证明名称可用。

Core、Host、Desktop 和业务模块依赖该包，包不反向依赖 Core、Electron、React、Browser 或 Provider。默认入口可在浏览器和 Node 使用，不载入 fs、Worker 或常驻采集器；确有共享宿主实现时才提供明确的 Node 子入口。

保持一个 portable 包、两块实现及原宿主的组装接缝：

| 模块 | 通用职责 | 原 owner 的贡献 |
| --- | --- | --- |
| protocol | 引用、读取、关联、问题及扩展接口的强类型和语义 | 本领域的准确目标、结果、阶段和错误 |
| 原宿主 integration | 显式注入 typed reader，复用原领域服务，不另建机制 registry | 实际事实生产、安全投影、原材料、存储和释放 |
| query | 有界分派、去重、关联核验与 partial | 原权限、业务核验及领域解释 |

RPC/CLI、UI、具体采样器和领域 IO 在原服务与 owner 组装。接入不需要独立 daemon、全局可变 registry、自动扫描工作区或任意执行插件；也不要求没有现成 journal 的模块放弃留证。该模块可以在自己的边界注入有界文件或记录适配，保存诊断观察，继续由该模块持有原材料。

### 强类型与实际数据边界

可信模块在进程内直接传递 TS 类型，不重复序列化或校验。CLI/RPC/IPC、文件、跨 Host wire 和外部 Provider 数据在实际接收端从 unknown 解析成原类型，随后按同一类型传递；类型断言不能代签校验。

优先复用原 codec。需要结构化 schema 的实际边界可以复用已有 Zod；运行时 schema 不成为每个模块的接入条件。机器可读 JSON Schema 仅在跨语言或工具确有消费需要时提供，不预建 schema registry、代码生成或全局校验层。结构校验也不证明权限、来源身份、关联真实性或业务完成。

### 现有与成熟能力的复用

| 能力 | 取舍 | 限制 |
| --- | --- | --- |
| ID | 使用现有 [identity](../../packages/identity/src/index.ts) 的 mintObjectId | 不另造 ID 分配器；仍须核 namespace 容量与不可覆盖冲突 |
| 边界解析 | 原 codec；必要时复用 [Desktop 的 Zod 依赖](../../apps/desktop/package.json)及[实际用法](../../apps/desktop/src/shared/client-observation.ts) | 不默认给机制增加 schema 依赖 |
| 来源与时间 | 借鉴 [OpenTelemetry Logs 数据模型](https://opentelemetry.io/docs/specs/otel/logs/data-model/) | 不默认引入全套 SDK/Collector；trace context 不代签因果 |
| Node 日志输出 | 实际需要时评估 Pino 适配 | [异步 transport](https://github.com/pinojs/pino/blob/main/docs/transports.md)不代签崩溃前持久确认；[字段 redaction](https://github.com/pinojs/pino/blob/main/docs/redaction.md)不证明任意错误文本安全 |
| 存储与消费 | 原 journal、公共服务和命令注册 | 不复制成另一套业务状态库或本地文件 CLI |

新增概念须能指出真实问题或模块间已有重复；依赖取舍同时核平台、打包、热路径成本与不能证明的范围。代码短、下载量高或抽象多不能代替实际成本与消费证明。

## 身份、logId 与准确引用

logId 标识原 owner 的一份诊断记录，在原记录的尝试边界分配一次。跨传输、保存和后续读取不重新生成；Client 与 Core 分别记录自己观察到的事实时各有 logId，以显式关联连接。业务 operationId、RPC requestId、Run 和输入字节 ACK 保持各自含义。

直接复用 mintObjectId：当前实现为 12 位 Base58，使用安全随机源，约 70.3 bit；[DeliveryAttempt](../../packages/core/src/delivery-attempt.ts) 已消费它。随机 ID 不是数学上的绝对全局唯一，也不是授权凭据。写入端保留不可覆盖的冲突核验；冲突只影响该次诊断，不能覆盖原件或重发业务。按 namespace、生成量与留存规模核容量，不从 ID 解码时间、顺序或因果，也不从正文 hash 推导身份。

准确原记录引用包含 domain、logId 和可核的记录 authority；访问路线 routeHostId 独立表达。Core authority 复用原 durable runtimeId。Client journal 的 journalId 是其接收存储 namespace 的 server-created 身份，不能借用相邻 Core runtimeId、路径 hash 或报送者自称身份。Headless 与 Desktop 的 client journal 也不因都叫 local 而合并。

authority 不是当时 producer。producer/build/ownerInstanceId、ctxmux instance、Run、PID 及出生证据按领域原来源保留；当前读取 namespace 不能回填成旧记录的当时身份。只有 ephemeral identity 的独立 Core 明确其范围，不能宣称跨重启连续性。

身份元数据可取得性与记录可读取性独立。未限定 authority 的准确读取，只要原授权成立且文件可读，就保留 found 原安全投影，单独报告身份缺证和关联 unverifiable。显式要求某 authority 而无法核验时，拒绝该限定读取；核为不同 authority 时报告 mismatch，不自动放宽请求。其余已合法取得的事实与原错误继续可用。

route 经现有可信连接核实际 owner；改绑路由不能将新 owner 的相似记录当作旧证据。不能跨 Host 搜索猜测 owner，或凭名称、路径、PID、文本合并记录。

## 三个读取与关联原语

必要原语是原记录引用、显式关联和按来源读取结果。准确字段由 [portable protocol](../../packages/diagnostic-evidence/src/protocol.ts) 和 [Core 领域类型](../../packages/core/src/diagnostic-evidence.ts)持有；语义沿[公共协议](../specs/diagnostic-evidence-protocol.md)。读取目标不是额外持久实体。authority 使用 kind/id/lifetime，领域和 authority 不成为 portable 包的封闭业务列表；进程内直接绑定 typed reader，wire 扩展沿原宿主的准确类型分支。

domain 由已接入模块的明确公开合同识别，目标和数据由 typed reader 成对绑定；没有任意 payload 的通用执行入口。进程内不要求 reader schema；wire 仍解析实际模块分支，不能让 metrics 填进投递分支。

recordRef 只指实际取得的原诊断记录。实时观察、未取得记录、未公开的 Native 来源不复用 root logId、不 mint 占位 ID，也不生成伪造文件。artifact 若只有原领域 artifactRef，则放在该领域的准确目标与结果中，recordRef=null；不能为适配本模型改称 logId。引用实际保留的 artifact manifest 时才使用其原诊断记录引用。

scope 描述材料形态，不要求正常性能区间或限制聚合伪装失败。失败时快照、对原发生的观察和后来观察的关系由领域目标与原 payload 明确表达，不能由读取时间推断。observedAt 仅为来源实际给出的 wall 观察时间，缺失为 null；readAt 是本次读取时间。区间和 monotonic 时间保留在原领域数据中。

示例：Native 内部的首次 I/O 失败没有公开的 producer。读取原 Session/Run 的 `native-recorder-failure` 目标时，结果是 not-exposed，`recordRef`、`data` 与 `observedAt` 均为 null，并带 `DIAGNOSTIC_EVIDENCE_SOURCE_NOT_EXPOSED` 诊断问题；原投递记录仍保留。之后另一个领域（示意的存储观察）读取返回 found、`recordRef=null`、`scope=point-observation` 以及它自己的 observedAt 与 readAt；这是之后的观察，不成为失败时的快照，也不产生持久确认。

journal 的身份元数据读不到（如 EACCES）时，读取范围决定能否返回旧文件。

| 请求和已有证据 | 允许的结论 |
| --- | --- |
| 未限定 authority，按 logId 仍可读，原件也无已核身份 | 返回 found 和安全投影。读取与记录的 authority 都未核实，关联只能是 unverifiable。 |
| 请求限定 journalId=A，缺少核实依据 | 仅该次限定读取不可用。不能把未核实的文件当成 A 的原件。 |
| 原文件自带已核身份 | 保留记录原身份。它不能证明当前 namespace 已核实。 |

`readAuthority`、`authorityStatus`、`recordRef.authority` 分别见[目标、原记录与身份](../specs/diagnostic-evidence-protocol.md#目标原记录与身份)。

### 关联可信度

basis 的 kind 使用有限 literal union，refs 仅引用原 owner 的实际记录；依据种类与引用数量、字节计入查询预算。默认关联结果不接受自由说明、错误正文、Prompt 或凭据；技术原文沿原件权限显式读取。缺原记录或依据时保留 declared/unverifiable，不 mint 占位引用，也不以某个依据标签升级成因果或 owner-confirmed。模块需要新依据时在 owning 类型与字段合同中明确扩展，不放宽为任意字符串或 raw payload。

关联的核验结论（代码名 `verification`）只有下表前四行的取值；最后一行的 context 是关联种类（`DIAGNOSTIC_EVIDENCE_RELATION_KINDS` 之一），表示背景相关，不是一种核验等级。准确取值以 [portable protocol](../../packages/diagnostic-evidence/src/protocol.ts) 为准。

| 结论 | 必要原依据 | 能证明的范围 |
| --- | --- | --- |
| declared | Client 原记录声明 coreLogId，目标尚未取得 | 客户端提出关联线索 |
| target-matched | 原 owner 的准确目标已读到，身份和实际有值约束相容 | 找到被声明的原记录；不等于同次 RPC、因果或原生处理成功 |
| owner-confirmed | 原 owner 在发生时保留明确对应回执或 occurrence 关联且身份可核 | 仅证明原 owner 声明的关系 |
| conflict / unverifiable | 已核冲突或缺 owner、身份、关联依据 | 保留双方原事实与问题 |
| context（关联种类） | 同 Session/Run 或附近时间，无原对应凭据 | 背景相关，不形成因果边 |

authenticated report 证明原上报者与接收时间，不能创作 Core 输入事实。同 operationId、同正文、同 hash 或同文案不证明同一尝试。expectedRunId 与实际 failure Run 的角色不同，不机械等同；真实条件改变须显式呈现。当前 Core 记录若没有反向认证 Client 对应关系，组合层不能自行给 owner-confirmed。

## 时间、覆盖与跨重启留证

失败路径只保存已经取得的有限事实及各自原观察时间，不额外触发 metrics、storage、FD、原生 recorder 或签名探测。Core admission/字节阶段与 Client 点击回执沿原 owner；primary failure 不被后来诊断或清理失败替换。保存反馈超时不取消可能仍在发布的原写入，不重发未知业务或新增 Input；迟到确认保留实际确认时刻。

同机的不同进程也不默认共享 monotonic 起点；时长只在相同 clock domain 与实例内计算。跨进程/Host 关联沿原 send/receive、occurrence、operation 与 receipt 事实，wall 时间可供大致查找，不能相减、相加冒充跨层耗时或 CPU。确有已核时钟映射时才使用并保留误差。嵌套 wall 阶段不能相加；字节 ACK、原生语义处理与诊断持久确认继续独立。

区间来源按其领域强类型表达请求范围、实际覆盖范围、原 producer/build/instance、采集方式及缺段。须能分清无事件、未启用、不支持、不可达、丢弃、合并、短环覆盖、裁切、到期、producer 重启、observer 中断和未知；不能只给一个 partial 或用未知计数填 0。样本间隔、计数器重置与实例切段沿原 owner，不拼成未经证明的连续趋势。

最新短环、时窗 peak、首次异常和长时 archive 是不同承诺。只有当前/上一窗口就不能称全天峰值；原短环已覆盖的历史不能由后来更好的 recorder 回填。需跨重启的触发证据，由原 owner 在实际预算内保存 first/peak、范围和必要索引，保存状态与内存可见状态分开。文件可读不证明原写入曾 fsync；crash、磁盘满或未发布队列都可能使尾部和 drop 数量未知。

采集成本有界：热路径只复制已有必要事实，持久化异步队列、条数、字节、维度和在途工作均有预算。诊断写盘失败、drop 和 collector 成本采用原 owner 的有限计数及少量代表，不能递归写“日志失败日志”造成雪崩。没有可取得成本就报告未知。

投递尝试在其原诊断 owner 保存有限的近期记录，同时限制实际条数、字节和并行工作。每条可读记录保留独立的 logId 和原始事实，同一标识的上报重试不延长留存或替代仍可读原件。既有独立原件保留直接读取能力；新近留存窗口外的缺失只说明查询覆盖不足。原查询能区分记录已保留、当前未取得与诊断服务不可用，任何一种都不代签消息准入、字节应用或重新派发资格。客户端缓存限制条数、序列化大小与上报并发，局部超限仅影响诊断并保全原输入工作面。

### Terminal 呈现异常的自动留证

终端间歇空白、输出观察中断或刷新后才恢复时，用户应能事后回查。日常使用无需预开性能面板、记下 Session 链接、守候复现或补截图。[公共诊断入口](../specs/diagnostic-evidence-protocol.md#agentmux-公共入口)的 `client.incident` 可在已授权的 Host／档案范围内按 recent 找到留存记录，再按原引用读取详情，无需先知道易失的 Region 或 Renderer 身份。查询只覆盖原档案已收录的范围；缺少索引时说明缺口，不扫描全机。以下是留证的交付约束。

**保留一次故障及其后续。** attach／replay 失败、reveal 逾期、context loss，以及刷新或重接发生时，原 owner 应从自己的短环保留有限前窗，再记录实际后续。每次尝试用原 occurrence 关联故障、恢复操作与真实完成，保留同源的机器错误分类、Host／Session／Run／Region、App／Renderer 实例和来源时间。先保全刷新前的失败和未知，再记刷新已开始、已完成或结果未确认。标题栏刷新和对话页重读分别记在原操作上。

**各阶段只说自己观察到的事实。** Runtime／Attachment 给出实际字节边界和续接范围。终端 parser 给出已应用边界和队列进度。客户端记录 attach、reconnect、replay、reveal 与 live 交接阶段，也记录当时的连接、可见性、网格、尺寸交接、buffer 类型、视口、renderer 选择与实际渲染回调。缺项保持未知。buffer 行数不能证明其中有文字；rAF、parser 回调或非空 buffer 不能证明 compositor 已呈现或用户已看到。画面空白不能说明 Agent 已死、历史已丢或输入失效。展示文字、像素和缺帧均不授予或撤销业务能力。

**保全故障也限制成本。** 原报送队列和 Main 档案均须为终端与连接的故障、保护及恢复事件保留容量，避免无关高频读取挤掉这些记录。每类仍受原生产者的条数、字节和实际在途预算限制。报告实际覆盖，并区分准入拒绝、传输未确认、合并、覆盖淘汰、仅在内存、保存失败和 producer 中断。不得用累计缺口推断某条记录为何缺失，或用无触发、无覆盖证明画面正常。沿原查询认证读取，不重放未确认报送。

热路径只留必要元数据与少量代表，不复制 ordered bytes、终端正文、Prompt 或截图，不另设输出或 Session 存储。留证不逐字节或逐帧写盘，不逐帧读像素、扫 buffer 或轮询所有 Session。普通读取不启动 profile、trace 或 heap 采集。观察与写盘异步、有界，各自报告失败；显示、刷新和输入无需等候，原工作面及健康 Run 保留。冻结时见[独立 observer](#冻结与独立-observer)，确需原画面时沿原显式采集及权限合同。

### Agent 启动异常的自动留证

启动未确认或失败不能依赖用户记住 Session ID 后才能排查。Core 在取得准确启动观察时，须沿原诊断机制自动保留可检索的发生记录，绑定当时的 Session、Run、初始化操作、来源与观察时间，并区分失败步骤和代码、后台状态、原生会话是否已确认及原恢复操作。未取得的事实明确缺证，不从提示文字、进程存活或后来状态补造。正常完成与后来继续须能沿原身份关联；新的尝试不覆盖旧异常。

该记录是当时的诊断观察，不是第二份 Session／Runtime 健康真值。默认安全投影不得包含 Prompt、终端正文、凭据或任意原始错误文本；原材料若实际留存，沿既有权限与显式读取合同取得。留证异步、有界、去重，慢盘、写失败、截断与保留范围可见；诊断自身失败不阻断原启动、恢复或输入，也不重试业务副作用。公共查询应能从有限最近记录定位原异常，再按原引用读取详情，覆盖独立 Core 与第一方 client，不以仅存在于 Renderer 内存的告示代签历史可查。

### 手机网页的有限观察

手机网页的诊断沿原认证 Relay／forwarding 进入独立 Host 的 `client.incident` producer，复用原档案实现与公共读取合同。原 Main 档案和记录继续属于原 authority；Host 的 Mobile producer 使用独立持久 authority，不复制旧记录或维护竞争的错误事实。原 device principal 由认证 owner 提供，documentId、编译 buildId、原文档内容 namespaceDigest、occurrence 与来源时间保真；缺证为未知，不能从当前 HTTP 版本、设备名称或错误文案回填。原 Desktop producer、档案 authority 和记录仍按原合同读取。

手机网页的有限观察覆盖原 `space.ls` 成功但 Space 存在 `issue` 字段的 partial，以及原 typed connection-state 的 boundary／state。原调用失败若报送，只接受有限 typed 失败码，不读取任意错误正文。partial 只保存字段存在、数量和有限完整 opaque Space 引用，不保存或分析 issue 文本；完整原因仍沿原 Space CLI 读取。连接观察不升级为 Session 终局或手机输入资格，Native 与手机消费连接分别保其原边界。

**用户选择分享的截图**与自动观察分开。手机仅在[主动确认分享](behavior/mobile-client.md#网页诊断与更新)后经原认证 RPC 发起 `app.mobile.snapshot.share`，按原设备主体和原操作标识调用 `app.mobile.snapshot.revoke`。Host 用独立随机读取码标识每次准入。持码的原 Mac 本地受管 Agent 以独立请求 `app mobile snapshot read --input -` 提供准确的 `{hostId,readId}`，按 `found` 读取未受信任的 JPEG，`not-retained` 表示当前未保留。没有列举入口。图片和读取码不进 incident，公共读取入口不向手机、批量读取或其他 Host 开放。读取输出须私下处理，用后移除临时副本。

单图上限 512 KiB，每设备最多同时 4 张，每 Host 最多 16 张。Host 仅在当前进程内存中暂存，接收后至多十分钟，撤回、到期或进程退出释放。重复提交原内容不延长授权。撤回或到期后有界保留无图片的原操作记录十分钟，用于拒绝迟到的重放。另一次准入使用新的读取码。设备与进程的记录上限分别为 32 和 128，超限拒绝新分享，原分享仍可撤回。

Agent 沿 `system diagnostics inspect` 的 `client.incident` recent 索引发现原 producer。可用准确 device principal、document 和可选 build、namespace 过滤，再按原 logId 和 authority 精查。查询不授予设备管理权限。

- **未指定档案**　Host 的 Mobile 入口固定读取自己已知的 Mobile 来源。找到的范围仍是 partial，明确未观察 Main 历史。不能随 Desktop 上下线换源或拼接 cursor。
- **指定原 authority**　结果和 cursor 只属于该档案。指定旧 Main 时沿原档案读取，离线或 namespace 无法确认则如实 unavailable，不改读其他档案。

报送已接纳与档案已持久分别表达。未报过、暂不可达、保留范围外和确实为空须保持可区分。

页面只保有限待报和去重元数据，不复制草稿、图片、消息、堆栈或任意错误正文。实际在途报送和原档案写入分别守各自预算；超界只影响本次诊断，并保可见的覆盖缺口与原 occurrence 重试入口。Main 档案缺失或诊断失败不改变健康手机连接、原业务或 Agent；重试诊断不重发上传、输入或恢复。独立无 Desktop 的 Host 不据此宣称已观察原 Main 历史档案。

### 对话读取的连续留证

对话延迟须在自然运行中留下有界的元数据阶段，便于用户报告症状后直接回查，不要求用户重开页面、滚动、刷新、重发输入或事前打开采样。正式对话、Focus 预览、输入摘要、移动对话与问题上下文各保自己的消费目的和生命周期；同 Session 的一个 reader 成功不能代签另一个 reader 已更新。

Core 只记录自己实际取得的读取、来源观察与回执；客户端分别记录通知接收、请求与组装、完整帧准入或保护、隐藏／卸载及实际 React 提交。已组装、已接纳、已提交 DOM 和最终像素可见是不同事实。阶段保准确来源、原尝试、生产者实例与 clock domain；来源发生时间未记录时保持未知，不能用客户端收到通知的时间回填。被取消或取代的读取也须保原终态，迟到回调不借新 Session 或新生命周期身份。

Core 的 `reading.lifecycle` 来源仅覆盖原 Core 实例，记录原 read／watch 的开始、结果和实际通知；查询不另建 Reader、Runtime 连接或探测。`startedAt` 是生命周期起点，`observedAt` 是该快照最后一个实际事件的来源时间，长期 watch 的新故障不能因开始得早而从近期查询中消失。原 Host／Session 与外部访问路线分别保存，Core 退出后不能凭相同 Host 名称宣称旧实例证据仍在。

短环、发布队列和持久材料分别有界，只存有限协议元数据，不存正文、Prompt、原始错误、历史 opaque cursor 或终端 bytes；诊断失败不得改变原准入、读取或输入。隐藏、卸载与自行恢复前后实际保留的材料沿同一公共诊断入口发现和准确读取，区分内存可见、持久确认、覆盖淘汰、未覆盖和保存未知。复用原通用档案与索引 owner，不为对话建立第二个诊断数据库或业务状态 Store；未接入来源明确披露范围。

Renderer 阶段沿既有 `client.incident` 报送、认证、档案和 recent／准确读取合同保存，原 reading `logId` 贯穿保存与回查；Main 另记自己认证的 producer、接收时间和档案 authority，不能改写原来源时间或用报送 ID 证明身份。借用或弹出的 Document 是实际消费位置，同一 JS 生产者不因 Document 数量增加传输队列和认证握手。

正常进度有独立预算；同一准确 producer 和读取生命周期只保首个待发布快照与最新尾部，被合并的原记录计入覆盖缺口。

Renderer 复用唯一 JS Realm 的报送队列，以固定发布窗口排出当时已排队的有限正常进度；窗口中新增进度留到下一窗口，故障、保护、恢复和消费者结束优先报送，不等待正常进度窗口。该窗口只安排异步报送，不延迟原 owner 生成事件，不承诺真实在途未结束时的硬时延或持久确认；producer 中断前尚未报送的尾部仍属缺证。

故障、保护和恢复记录分别保留，正常进度不能挤掉已保留的故障。所有阶段的实际在途 IPC 和写盘保持原占用直到操作真正结束，超时或新快照不能释放、替换它；替换预算不成立时保留旧尾部。档案写入确认与重启后观察到原字节分别表达，尚未提交、未覆盖与丢弃均不能解释成业务阶段没有发生。

### 冻结与独立 observer

Renderer 冻结时自身 JS 埋点不能继续执行；恢复后出现的 callback 不回填完整冻结原因。Main 或其他原宿主独立观察可保留自己取得的进程、队列和最后已接收 readout，必须标 observer、源实例、来源时间与接收时间；RSS 和 owner count 不升级为模块堆占用或 CPU 栈。

producer 与 observer 一起挂死时明确未知，不能承诺所有故障都有盘上材料。公共服务不响应则保留原失败/引用与查询不可达，幸存原 owner 的证据仍可读取；不默认新增 daemon，不通过重启、kill 或输入探针制造采集条件。

## 普通 reader、历史查找与可选采样

普通 typed reader 是基础；即时读取、历史查找、capture、progress/stop 和 artifact 读取仅按模块实际支持的能力发现。查询不偷偷启采样；模块不必实现全部能力，声明不支持时给准确结果，不能只有 help。

下面是在性能 owner 模块中的最小接入示意；MetricsWindow 与 MetricsObservation 复用[原 metrics 类型](../../packages/core/src/metrics.ts)，不是诊断包对 Core 的依赖。保留 Main 已持有的 MetricsObservation.renderer 原 MetricsSource 封套；新历史范围/coverage 是领域候选，不表示既有 metrics 已有持久历史：

```ts
type RendererPerformanceQuery =
  | { kind: 'current'; window: MetricsWindow }
  | { kind: 'instance-history'; instanceId: string; window: MetricsWindow;
      fromWallMs: number; toWallMs: number; cursor: string | null }
  | { kind: 'archive-history';
      fromWallMs: number; toWallMs: number; cursor: string | null }
type RendererPerformanceObservation =
  Pick<MetricsObservation, 'scope' | 'window' | 'observedAt' | 'renderer'>
type RendererPerformancePage = {
  observations: RendererPerformanceObservation[]
  coverage: {
    intervals: Array<{ instanceId: string | null; fromWallMs: number; toWallMs: number }>
    gaps: Array<{ fromWallMs: number; toWallMs: number;
      reason: 'not-collected' | 'overwritten' | 'interrupted' | 'unknown' }>
  }
  nextCursor: string | null
}
type RendererPerformanceReader =
  DiagnosticEvidenceReader<RendererPerformanceQuery, RendererPerformancePage>
```

found 只表示取得原来源封套，不证明 Renderer 当前仍能响应。renderer 的 pending 是尚待观察，不是业务失败；stale 保留原旧 data、observedAt/lastSuccessAt 与 reason，不以 readAt 刷新来源时间；unavailable 不冒充无事件。Main 的 observedAt、scope 与实际来源的 window 也照原语义保留，不将 Renderer IPC 的 MetricsRendererResult 当成公开 source 状态。

只有大致卡顿时刻、没有 logId 或旧 MetricsWindow 时，可用 archive-history 在公共服务已授权且实际选定的原 Host/app archive 范围内查找；不必知道易失的旧 generation/webContentsId。该分支仅在原 owner 真有有界索引时支持，不跨 Host 扫描。instance-history 则读取已知原 instance/window。结果按真实 producer/instance/window 切段，原实例身份缺证为 null，不 mint 历史 producer 身份。wall 范围是查找条件，不是因果证明；cursor 绑定原 archive 与查询范围。

coverage intervals 必须有原采集生命窗、有效样本及间隔/缺段依据，不能只凭第一和最后两帧宣称连续覆盖。保留和采样缺口继续由原领域表达。没有历史来源/索引时返回 unsupported；已有区间不足时返回真实 coverage/gap，不能宣称“无异常”。准确失败引用查询不依赖性能历史的实现。

注册 reader 不创建 timer、后台扫描、采样或每 Session 状态。读取复用原已取得 snapshot，确需消费原 metrics 订阅时使用原 lease，结束/取消在 finally 释放本 lease，并沿原 window generation 防止迟到结果进入新实例。不停止其他 reader 或业务 Run；有限返回和有限在途同时成立。

可选 capture 由领域显式贡献 typed 操作，示意如下；请求和回执类型由原性能 owner 定义，不要求所有模块实现通用采样器：

```ts
type RendererCaptureLookup =
  | { kind: 'request'; captureRequestId: string }
  | { kind: 'capture'; capture: RendererCaptureRef }
interface RendererPerformanceCapturePort {
  start(request: RendererCaptureRequest, signal: AbortSignal): Promise<RendererCaptureReceipt>
  inspect(target: RendererCaptureLookup, signal: AbortSignal): Promise<RendererCaptureProgress>
  stop(capture: RendererCaptureRef, signal: AbortSignal): Promise<RendererCaptureProgress>
  readArtifact(request: RendererArtifactReadRequest, signal: AbortSignal): Promise<RendererArtifactChunk>
}
```

这些领域类型必须表达准确实例、实际授权/确认、采样方式与副作用、期限和资源预算。captureRef 是原采集操作身份，不替换为诊断 logId；stop 只释放本采样，不能停止别的 reader 或被观察 Run。多采样是否合并由原 owner 在相容目标和预算内决定，不能由机制全局合并。

start 已受理后，AbortSignal 取消等待不等于停止采集；回执丢失也不能自动重新 start 或写成已停止。领域在副作用边界保留请求前已知的 captureRequestId 或原采集身份及实际查询支持，沿原 owner inspect 对账；这不是 RPC id、输入权限或重放授权。无可定位身份/查询来源时报告 unknown，原已受理采集仍受自身有限 deadline/预算约束。普通 reader 不因此拥有 operation 协议，机制不新建通用任务库。

stop 请求已发送或返回不等于采集已经结束；只有原 owner 确认的终态与发生时刻可写作结束原因，artifact 的发布/持久确认仍单独报告。请求未受理、取消等待、采集停止与采集结果取得保留各自事实，不由传输状态代签。

前窗仅能来自已经启用的原 recorder；未采过的 profile 或 heap 材料明确不存在，事后采样不能回填。后窗按原 owner 的有限期限、频率、字节、队列与在途成本采集。profile/heap 等成本和敏感性由原 owner 告知并授权，不由普通读取自动触发。

采集进度保留实际已收到的范围、最后源进度与 observer 心跳，源进度不以接收时间代替。到时限、调用者 stop、上游正常结束、断线、预算停止、实例结束和未知中断分别表达；有 close code/signal 就保留，缺证不能猜。配置期限、进程已启动和没有错误日志均不证明覆盖完整。deadline 尚未到而上游先结束时，不能默认写 duration-limit。重启后的新采集切成新 lifetime segment，空窗仍可见，不偷偷恢复重型采样或拼接成连续覆盖。

artifact 只指原 owner 实际保留的材料及其格式、范围、字节、coverage、裁切和持久状态。大 profile/heap 沿原 owner 分块或流读，cursor 绑定原 artifact/版本，不塞进小通用 JSON，不重新采样冒充续读。读取授权与留存独立；尚在内存、正在发布、未留存、已删除和真实可读分别表达。

## 动态限制与诊断自身限制

限制证据在实际决策点由原 owner 留下当时 effective limit、单位、scope、policy revision、实际已知 demand/observed value、动作、原因及受影响数量；未知值保留未知。事后新配置不能覆盖当时阈值，逻辑字节不能冒充 backing allocation，排队 wall 不能冒充 CPU。

业务限流、拒绝、淘汰、合并与诊断查询/留证限制分开。高频命中按有限维度聚合并保留少量原例，不逐条放大记录或无限保护每个首次命中。字段含义和聚合窗口由领域 owner 持有，不另建通用策略状态库。

公共层限制总字节、耗时、记录数、深度及实际在途工作；不能对已经 typed 的 metrics 重施通用 JSON 深度限制。子来源损坏、旧 Host 或不可取消 I/O 只使该子结果不可用；不可取消工作占用有限槽位，不能每次查询新建永久挂起任务。达到预算停止新读取、释放本 reader，不取消业务。

## 错误码设计规范

错误码标识原 owner 确认的条件，是稳定的机器可消费合同。可变文案用于解释；stage、logId、operation、Run、配置值及厂商/OS 原码使用各自字段，不能拼进错误码，也不能靠匹配 stderr 文案创造通用根因。

| 层 | 持有码的 owner | 公开表达 |
| --- | --- | --- |
| 领域原失败 | 发生失败的 Core、Provider、Capture、采集或业务 owner | 保留原 code、primary cause 与确认范围；诊断 issue 不能替换它 |
| 诊断自身问题 | 诊断读取、核验、查询或留证 owner | 子读取中的 typed issue，阶段与已取得证据独立 |
| 外层请求/传输失败 | 原 RPC/IPC/授权/transport owner | 复用原请求与传输错误合同，不另造同义码 |

机制自身使用明确 `DIAGNOSTIC_EVIDENCE_` 前缀及有限 TS literal union。领域沿已有命名和强类型合同，不为接入重命名历史错误；新增领域码用明确领域前缀和准确条件，避免泛用 ERROR、FAILED、UNKNOWN。Provider 原生码、errno、syscall、exit code/signal 是原 cause 的事实，不强制并入机制 union。错误码与原错误文本的隐私/留存也分开。

机制必要码已在 [finite issue union](../../packages/diagnostic-evidence/src/protocol.ts)按真实分支收敛，精确码名以源码为 SSOT；[公共协议](../specs/diagnostic-evidence-protocol.md#错误码)解释分层，不再维护另一份候选码全集。not-found 不需造错误；来源读失败、身份缺证/不匹配、真实在途忙、取消/期限/预算和投影失败分别表达。实际领域默认投影仅接受来源有限安全码，未知原 code 留在显式原件；大写 regex 不是安全码合同。

原 primary failure 不被晚到 cleanup、诊断保存或读取错误替换。二级问题各保原阶段；CLI/API/产品共同消费相同结构，JSON 输出保留码、阶段、准确引用、availability、确认/未知及 partial，人类文案不成为 parser。新增码须核当前客户端对未知领域/native 码和协议版本的行为：不能猜已知根因或因一个子来源新码抹掉其他合法证据；严格外层合同和子来源隔离同时成立。

例：准备失败原码 AGENT_PROMPT_PREPARATION_FAILED、not_applied/confirmedInputBytes=0 仍是原 Core 事实。Native 读取的 SOURCE_NOT_EXPOSED 是另一项诊断问题，不提升为 ENOSPC；journal 保存 PERSIST_FAILED 也不能把原失败替换成“投递日志错误”。采集上游提前结束且没有原 close 原因时保留 unknown 中断，不创作 duration-limit 或 App restart 根因。

## 公共查询、隐私与有限留存

公共组合入口是只读的 `system.diagnostics.inspect` RPC 与 `amux system diagnostics inspect` CLI，经既有公共业务服务分派原 owner，保留原领域 inspect 的原件语义；不新增 CLI 直接扫盘。已组装领域、准确目标、`--list` 发现与 recent 范围只见[公共协议《AgentMux 公共入口》](../specs/diagnostic-evidence-protocol.md#agentmux-公共入口)；新增字段、命令与真实消费沿[公共能力贡献约定](../guides/public-capability-contributions.md)。源码中存在该入口不代表当前安装已加载。

投递失败的公开摘要只返回协议已定义的阶段和错误码。旧版转发端和读取端会校验整个响应，未协商的枚举值会使查询失败。摘要中的空值只表示该字段没有公开投影。排查恢复冲突时，按原 Host 和 logId 显式读原件，对照 operationId、原 Run 和恢复操作的 launchInput 回执。日志上传成功仅代表日志已保存，不能据此判断输入已接纳。未收到普通输入回执时，恢复操作仍可能已明确拒绝输入。诊断复制只附已有的阶段、时间与原回执标识，不为查询另写一套追踪记录。

准确记录、领域有界 target/time-range 和分页按实际能力发现。历史发现由领域自己的有界索引提供，例如公共协议中的 recent 范围。各领域独立表达覆盖不足或暂不支持，查询范围随原索引确定。

组合结果保留各来源读取、关系、completeness 和已用预算。root 缺失仍返回其准确状态，related 失败不抹 root；被拒来源不泄露受限记录是否存在。原 owner 级解析失败变成子结果，不把坏 payload 直接塞进外层。外层断线时消费者保留原错误/引用和本次查询失败。取消只释放本 reader，慢 Host 和不可取消 IO 都有实际在途上限。

默认展示结构化步骤、code、确认事实、身份、时间和缺证；任意 message/detail/stack/stderr 不因短就变安全。Prompt、环境变量、argv、cookie、凭据、截图内容和原生 tool input 不默认进入新记录。raw 由具备原来源权限的消费者显式读取，按原字节范围和裁切返回，不能把清洗文本称为原件。

判断能否取得原件时，分别核对来源是否仍可用、实际保留范围、本次是否返回、是否裁切。字段取值见[读取结果与原始材料](../specs/diagnostic-evidence-protocol.md#读取结果与原始材料)。

- `availability` 的 evicted／expired 描述来源记录的淘汰或过期。
- `raw.returned=withheld` 只表示本次未交出，仍须报告 `raw.retention`。`included` 也要核对 `raw.truncated`，未知不能当作完整。
- 显式读取只返回实际保留的范围，不能重建完整原 Error、更深 cause、未记录的 stderr 或已裁切的尾部。瞬时材料不留存时，当次消费面和后续查询都要明确以后无法还原。

默认安全摘要不削弱[现有 DeliveryAttempt](../../packages/core/src/delivery-attempt.ts)的原件字段与读取能力，不改写旧文件或为了投影缩短原 cause 留存。已有文件可能含敏感错误文本，不能由本设计宣称安全；整体淘汰及其依据单独表达。

每个 owner 的总条数、字节、内存、artifact、索引和淘汰凭据均有预算，实际常量按原保留需求和成本确定。在被保留的一次尝试内 first failure 不可变；有限总体留存不承诺所有首次失败永存。确知删除可报告 evicted/expired；无凭据时为 not-found + coverage unknown。诊断删除绝不删除 Session/Run、恢复材料或修改 ACK，清理失败只影响诊断，维护不在 Input 热路径全目录扫描。

## 协议与使用文档的 SSOT

本文持有目标与设计语义。准确公开类型、协议版本、模块扩展、权限、错误、partial、生命周期和字段合同由机制公开类型及唯一协议规范共同维护；见[唯一公共协议](../specs/diagnostic-evidence-protocol.md)。类型持有字段和签名，规范解释其语义，不手写另一套全集；wire codec 留在实际数据边界。

owner 接入见[模块指南](../guides/diagnostic-evidence-integration.md)。指南引用原协议与类型，说明责任分工、最小 typed reader、外部读取边界、可选留证/capture、CLI 发现及实际查询、缺证和失败处理、释放与成本验证；包 README 只作导航和起步。示例必须在实际包/API/CLI 成立，不能用本文类型示意冒充已发布接口。

Settings 只持有[设置与观测入口的产品消费](behavior/settings-and-observation.md#统一观测与诊断机制)，具体业务文档沿自身 owner；它们引用本机制，不重复定义通用协议。当前实现导航仍归[公共能力来源](../specs/public-capabilities.md)，不会因设计文件创建而宣布交付。

## 接入验证与不能证明的部分

投递领域是带 logId 的参考接入：Message Tool 的原失败 → Client 原记录 → Core 原记录 → 有界关联／缺证 → 产品详情、typed API 和 CLI。它复用[Client 捕获](../../packages/client-ui/src/lib/delivery-diagnostics.ts)、[Core 原存储](../../packages/core/src/delivery-attempt-store.ts)和[公共服务](../../packages/core/src/public-rpc-service.ts)，不修造 Native 内部 producer。原草稿和健康输入保留，查询不增加 Input 次数或触发重试。

性能领域有两种不带 logId 的原引用。`toolkit.performance-failure` 按 executionId 查询工具留存的最近失败、阶段及保存状态。`performance.scene` 按 captureId 读取原 Scene 仍留存的安全摘要，原件由 metrics owner 提供。查询只读取已留存材料。[性能技术剖面](../architecture/performance-diagnostics.md)说明各层材料能回答的问题。

截图领域尚未接入公共查询。接入时由原[截图 owner](../../apps/desktop/src/main/screen-capture.ts)记录 select/capture/save 的原阶段、primary/cleanup failure、有限原 cause 和准确 App/权限观察时刻，经 trusted IPC、产品、typed API/CLI 消费。截图不塞进投递 payload；不同 OS/协议触发检验通用边界，denied 不直接归因为用户未授权。

截图的 create-directory、spawn、close、stat/save 和 cleanup 也沿实际来源保留阶段；child PID/出生、exit code/signal、errno/syscall、stderr 范围和裁切仅在确已取得时报告。运行 App 身份沿启动时已核材料及核验时刻，失败处理时读到的权限不是 selector 开始时快照。code=0 且没有输出不证明取消，cleanup 错误不替换 primary；截图失败保留草稿和健康 Agent，公开查询不能绕过原 trusted capture 或权限确认。

本页的普通性能 reader 与可选 capture 示意用于验证接口设计：正常区间、无 logId 查找、unsupported、原件读取与采集生命周期。实现仍由性能 owner 接入原 recorder、metrics 或 Toolkit。短环覆盖、窗口外查找、producer 冻结、阈值修改、旧 Host 子结果失败、collector 提前结束和重启空窗分别检验覆盖边界。已接入的 reader 可独立验证。

纯设计变更核来源、链接与语义保全；实现时按原计划和[测试策略](../testing/strategy.md#任务验收与假绿防护)验证变异与真实产品/API/CLI。仅有 logger、接口导出、模拟组合结果、help 或某个业务的专用查询不足以证明可插拔机制和文档完成，模块 owner 还应能依据 SSOT 文档完成接入。

关联成功不证明 Native 根因或语义接受；缺 writer 不证明 ENOSPC、pending actor 或原 Session 恢复。此尝试 not_applied/0 不证明同一逻辑消息历史从未输入。后来 metrics/PID/权限不能回填失败时状态，新进程或当前健康不代签原身份恢复。有限留存和查询无结果不证明业务从未发生，配置采样时长不证明实际覆盖，RSS/owner count 不证明模块占用或原卡顿根因。

# Agent Session Recovery

`@agentmux/core/agent-session-recovery` 是 Core 内部会话恢复模块的[公开子路径](../../packages/core/src/agent-session-recovery.ts)，随 `@agentmux/core` 发布，不是独立 npm 包，无 Electron、React 或宿主界面依赖。公共 Core 方法与 JSON-RPC／CLI 仍使用原对象和操作入口。行为及状态分支由[Session 启动与恢复阶段](../design/behavior/session-recovery.md#agent-session-启动与恢复的统一阶段)定义，本页只说明机制和依赖。

## 唯一 owner

模块组合原 Session、Run、Provider 身份、原创建／恢复意图与输入回执，决定本次动作，保存副作用前的操作边界并核对结果。[AgentMuxClient](../../packages/core/src/client.ts) 装配现有宿主能力，将恢复公共方法委托给内部 `AgentSessionRecoveryService`。公开子路径导出合同、parser 与纯策略，执行 service 不作为可独立构造的公共 API。

Provider 解释原生初始化、会话创建／恢复及前台连接协议，贡献结构化事实，不决定跨 Session 政策、不重放未知输入。ctxmux 独占进程、Run、PTY 和有序字节；恢复模块只调用其公共能力。持久事实继续在原 Session Store／生命周期记录，输入继续由原输入交付 owner 管理，没有第二套恢复 Store 或 Runtime。

模块通过[原 owner 端口](../../packages/core/src/agent-session-recovery/ports.ts)消费 Session registry／CAS、Runtime、Provider registry、Host executor、Hook、原输入提交／回执及无 UI 的投影发布。Run 转换记账、Hook binding 管理与 Provider 观察登记通过具名能力访问，原可变 Map／Set 留在资源 owner。端口不接收完整 client、动态 Proxy 或把恢复决策回调给 client。普通启动与恢复共享 Provider 初始化能力。

## 模块分工与依赖

| 源码 owner | 职责 |
| --- | --- |
| [continuity-contract.ts](../../packages/core/src/agent-session-recovery/continuity-contract.ts)、[control-contract.ts](../../packages/core/src/agent-session-recovery/control-contract.ts)、[restart-contract.ts](../../packages/core/src/agent-session-recovery/restart-contract.ts)、[resume-contract.ts](../../packages/core/src/agent-session-recovery/resume-contract.ts) | 按领域持有公开类型及相应 parser，供 Store、公共接口与执行层共同消费。 |
| [continuity-policy.ts](../../packages/core/src/agent-session-recovery/continuity-policy.ts) | 消费合同和已给出的事实，计算 admission、continuity decision、提醒与退避；不读取 Store 或执行 Runtime 操作。 |
| [service.ts](../../packages/core/src/agent-session-recovery/service.ts) | 接入公共请求、核对控制回执，装配 supervisor、输入观察、生命周期与对账 owner，并管理恢复模块的释放。 |
| [continuity-attempt.ts](../../packages/core/src/agent-session-recovery/continuity-attempt.ts) | `performAgentContinuity` 执行一次原 operation 的事务：读取原事实、冻结请求和 receipt、应用策略、调用执行或对账能力并记录结果。它将原 Start 的明确未应用写入恢复回执；supervisor 消费这个事实决定后续尝试。函数本身不另持跨请求状态。 |
| [lifecycle.ts](../../packages/core/src/agent-session-recovery/lifecycle.ts) | `AgentSessionRunLifecycle` 执行原 Store reservation 对应的启动计划、Run Start／显式 Stop、提交及未收口生命周期的 settlement。 |
| [reconciliation.ts](../../packages/core/src/agent-session-recovery/reconciliation.ts) | `AgentSessionRecoveryReconciler` 核对原初始化、native identity、frontend 与输入交付，守准确 actor／Run／操作栅栏；Runtime 端口仅允许状态读取与身份核对，没有 Run Start、Stop 或 retire 能力。 |
| [interruption.ts](../../packages/core/src/agent-session-recovery/interruption.ts)、[resumed-interruption.ts](../../packages/core/src/agent-session-recovery/resumed-interruption.ts) | 在启动下一个 writer 前检查原生目标的中断状态；只有原生 resume 能细化其冻结的旧 turn。两者都不读取终端文字，不调度、不写输入。 |
| [resume-resolution.ts](../../packages/core/src/agent-session-recovery/resume-resolution.ts)、[executor.ts](../../packages/core/src/agent-session-recovery/executor.ts)、[continuity-activity.ts](../../packages/core/src/agent-session-recovery/continuity-activity.ts) | 分别持有 resume 的安全关联记录（原生退休不声称历史 Start 没有副作用）、恢复所用的 Executor 逻辑选项（不含 RunSpec、生成的凭据或输入载体），以及读取最近活动事实（观察已保留的结束不刷新其年龄）。 |

执行依赖从 `client` 进入 `service`，由单次 attempt 调用 `lifecycle` 和 `reconciliation`；`lifecycle` 也复用同一 reconciler。下层不反向依赖 service 或 client，合同与纯策略不依赖执行 owner。[supervisor.ts](../../packages/core/src/agent-session-recovery/supervisor.ts) 继续持有每个 Session 的串行边界与调度，生命周期共用该串行边界；Run 创建的互斥仍由原 Store reservation 保证。[input.ts](../../packages/core/src/agent-session-recovery/input.ts) 组合和观察恢复输入，通过原 submission owner 投递。

## 原操作与观察

每次动作绑定 Session、expected Run、原 operation、原生目标和准确前台代次。副作用前保留目标与意图；未知回复、观察取消、Core owner 退出不改变原业务身份。Provider 的初始化状态区分权威未创建、准确已确认对象和未知；原生创建尚在途时加入原请求和晚回执，不把请求 ID 当作原生未提供的幂等承诺。

后台维护加入已有恢复操作时，Core 仍向 Runtime 查询原 Run。若生命周期已核清、原生目标和原尝试相符，且这次观察与已暂停的未决退出相同，沿用原回执。只改变观察时刻不必先写成观察中再改回暂停。该判断只适用于本次观察涉及的原操作。已排队的刷新、其他操作、故障和真实变化仍由 Supervisor 处理。确认同一退出不增加启动授权或重置重试预算。

### 后台候选怎样取得启动名额

Supervisor 从已持久化的启动回执取得候选键和受阻依赖，交给独立的 [Resurge](../../packages/resurge/README.md)（`@agentmux/resurge`）。每个队列共用一个定时器，在依赖组间轮转，完成反馈只改变同组节奏。首次 Start 准入前，初始观察若因 Runtime 状态未知而暂停，Supervisor 会在 Session 串行区外通过 ctxmux SDK 的可取消连接重新读取原 Run。进入恢复事务后，Core 仍在原 Store 核对回执与原生绑定。公共观察消费同一回执。Resurge 与 Cadence 无依赖。

1. **观察。** 退避到期后，确认退出走原 Runtime 观察组，已明确未应用的 Start 只从原 Store 核对生命周期。登记子尝试后再核对 Start 资格。两步受同一观察预算约束，各自按依赖的状态推进。
2. **等待。** Session 串行区或准备名额暂忙时，只有受阻候选按本组当前间隔等待，其他候选继续核对。原 Host 变化时发布指向当次尝试 Run 的观察诊断。原 Run 或原生目标变化时，Core 在原 Store 提交处重查该绑定，再暂停对应的旧重试；事实再次变化时，原候选等待重查。
3. **准入。** 通过核对后，候选才进入独立的 Start 准入队列。少量已就绪候选在内存中等待，其余仍由原 continuity 回执重建。等待名额期间释放 Session 串行区。选中后重新进入串行区，由原 Store 原子核对原操作、目标和当前资格。监督重试领取名额后才增加原 attempt 计数。
4. **对账。** Start 进展只反映本机执行路径，原生上下文和输入由各自的回执确认。Start 回执未知且已有原准备回执时，即使旧 Run 状态暂时不可读，Core 仍沿原操作对账。

### 近期活动能证明什么

[Recovery activity](../../packages/core/src/agent-session-recovery/activity.ts) 由原 Core 消费 Resurge 的计数和排队事件，以及同一恢复 owner 已发布的状态回执。它按进程保留有界的近期观测，返回覆盖起点和截断状态。进程重启后的持久事实仍由原 Session Store 提供。观察器失败不占用或改变恢复名额。

原尝试及其监督各自保留结果和原因，监督通过提交的原 operation ID 报告进展，取消后仍能看到先前尚未确认的动作。迟到的续行回执保留在准确尝试和 Run 上，由原操作时间线展示。Desktop、`agent.recovery.activity` 和 `amux agent recovery activity` 读取同一限定 Host 的快照，响应只带观测元数据，包括操作标识、时间、阶段、计数和诊断码。

原 Run 已确认结束或丢失后，Core 可将当前主 turn 的原生中断计入最近活动。它核对原 Run、Provider、完整原生来源和 turn，并使用 Provider 记录的原时间；后续语义输入在原领取回执记录前序 turn 和领取时间，防止迟到或重复读取的旧中断重新获得资格。准确的 Provider 输入准入回执也能将新 turn 归到原输入。是否发送续行仍由独立的中断核对和原输入回执决定。

### 核对原输入、原生身份与 Hook

恢复输入观察器复用 Core Registry 已提交的状态与回执引用，内容变化仍由原输入 owner 核对。原输入 owner 选择载体，原生载体受闲置队列限制，终端载体沿原 Run 的输入与字节核对。两者写入前都重查准确的当前 turn，避免把旧中断续行写入新轮。显式 post-launch 输入的首次投递核对原 Store 中仍待领取的冻结包，结果未知后只读取原 key 的回执。最后一项原操作离开观察队列时释放比较状态，持久记录仍由原 Store 读取。

初始化协议可以先确认准确原生 ID，原 Provider 随后再确认同一会话的记录来源。恢复模块在绑定原 ID 后唤醒既有 native discovery；对本次声明初始化能力的 actor，发现流程只补充同一 Provider／ID 尚缺失、且由原进程证明的 locator，已有 ID 和已知 locator 均不能被替换。补充观察仍核原 Run／PID、Provider witness 与 Store CAS；失败保留已确认身份和健康输入，不把缺少记录来源说成原生对象尚未创建。

GUI 与 CLI 仅消费 Core 的原阶段和结果。原 Run 存活只证明物理运行，不能代签前台恢复、原生上下文或输入接受。故障诊断正文可供阅读，但不参与权限、身份、恢复资格或成功判定。

Core 通过[持久 Hook 运行时](../../packages/core/src/managed-hook-runtime.ts)发布受托解释器与 worker。解释器的磁盘动态库须在受托闭包或系统目录内。Linux 内核注入的虚拟动态库由内核映射，直接复用宿主提供的映射。同一来源只在发布路径、设备和 inode 都匹配时复用已确认的位置。缓存淘汰后重新核对。发布目录同步失败时，Core 只尝试撤销本次尚未派发的新引用，保留共享目录和原 Run 的回调。Hook 准备失败只影响对应身份和状态观察，运行中的 Agent 保持可用。

实时退出沿原 Run 的启动环境定位对应解释器。完整重连时，[Session 注册表](../../packages/core/src/agent-session-registry.ts)从已经加载的当前和退休记录借出本机启动键。Core 用原 Runtime 与启动键计算引用摘要，只为命中未解决引用的键查询 `inspectRetainedStart`。核对原请求、退出事实与回调排空后，沿原引用目录释放对应代次。补查不扩大常规 Run 观察范围，也不建立另一份持久索引。释放条件见 [Hook 运行依赖](../design/behavior/agent-hooks.md)。

启动规格只携带原执行器确实需要的参数和环境。已保存的规格留在原记录中，查旧 Run 时仍可准确识别其原启动定义。新启动按 Provider 的原生配置语义处理受管声明与用户回调的次序。共用的事件派发留在 Hook worker，声明只把原事件参数和输入交给它。缺少原运行时的回调仍沿原 Provider 的被动回复合同结束，实际投递结果由原回执确认。

## 持久 Session 与保存确认

Core Session Store 在原 Session 路径使用 SQLite 保存身份与生命周期事实，物理事务和一次格式切换归 [Session database](../../packages/core/src/agent-session-database.ts)。原稳定 inode 的跨进程锁持续保护写入；旧完整文档先校验全部事实、按内容摘要保全原字节，再以已同步事务原子切换，完成身份标记防止后来替换文件被误当作旧事实重新导入。切换中断从原文件或已发布事务重开，不另建空 Session。损坏旧文档的局部救援保持只读，不把部分救回的事实发布为完整转换结果。

重连时，Core 按 Run 补读状态，并让已确认的 Session 继续恢复。单项读取失败会发布原 Run 的诊断；手动刷新和后台观察沿原 Session 与连接代次重试该项。

Session Store 按 Run ID 保存当前 Session 绑定和退役事实。Hosted 只连接 Runtime 时，裸终端的挂接、写入、调整尺寸、发信号、停止和删除仍须核对该 Run 的持久归属。通用 Run 刷新与回放按原 Run ID 读取。当前 Agent Run 带回原 Session 身份，普通终端保留终端身份，退役 Run 返回绑定已过期。索引观察失败时，已知 Session 可以按原 SID 与 Run 再核对一次。若两次观察均失败，本次读取报告未知，原订阅和健康 Run 继续工作，调用者可用同一身份重试。[Hosted 接入分类](../../packages/core/src/hosted-client-contract.ts) · [Core 终端入口](../../packages/core/src/client.ts)

Session 元数据与每条未来消息正文分行持久化。Registry 只保留元数据，目录读取不带累计未来正文；准确 Session 读取、元数据 CAS 与单条未来消息读写只访问目标事实。未来消息正文、原 Session／Run 与 occurrence 领取在同一事务内核对，元数据更新不会因未携带正文而删除它。显式 `Store.load()`／完整 CAS 保持完整业务事实合同；普通控制使用名称明确的 metadata／单条／有界分页接口。

[Session Store](../../packages/core/src/agent-session-store.ts) 在同一写事务里核对元数据、未来消息存在标记和创建操作列的实际值。三者相同则跳过本次元数据更新，仍执行绑定修补、回执保存和队列变更。仅元数据变化时不重写未变的创建操作列，按 JSON 内容建立的索引仍由 SQLite 正常维护。旧键缺失或不一致时随本次保存修正。

SQLite 提交及文件、目录同步分别确认；提交结果未知或同步未确认不冒充未发生，也不停止健康 Run，原绑定可重新读取并在同一 owner 确认保存。

Session 元数据与历史贡献可以在一次提交中合并：

- 普通 Tool Hook 由 [`AgentMuxClient`](../../packages/core/src/client.ts) 在 Registry 更新队列中先计算 current→next，再判断这一条历史贡献能否与回执合并。只有不带 outcome、活动边界、待 flush、交互或 continuity 变更的稳态贡献，才调用 Store 接口 `AgentMuxAgentSessionStore`（[agent-session-store.ts](../../packages/core/src/agent-session-store.ts)）的 `compareAndSwapMetadataWithTimeline`；首次 handover 与复杂贡献仍走各自的路径。Registry 复用同一 CAS、身份与 durability owner，Session 与历史的提交结果分别返回。
- File Store（代码名 `AgentMuxFileAgentSessionStore`）在 timeline 顺序、writer 与 SQLite 事务中保存 metadata，用内部 SAVEPOINT 隔离可选的历史。只有 writer 确认 COMMIT 从未尝试、整个事务已回滚、handle 与 lease 已释放时，才允许按同一 expected／next 只做 metadata CAS；COMMIT 结果未知或提交后 sync 失败时不重写。
- Memory Store（代码名 `AgentMuxMemoryAgentSessionStore`）先同步 stage 受影响的 metadata、输入记录与一条历史版本，再修改内存中的 map。
- 必需 metadata 的错误保留真实类型与原因，历史错误只作为辅助明细；仅在准备阶段出现的错误不会把本次回执标为保存未确认。保存承诺见[本地持久化合同](../design/behavior/persistence.md#保存合同)。

[核对原始 Session 位置](../design/behavior/persistence.md#会话主干过程与原件)由原 Host 的 [`sessionHistorySources`](../../packages/core/src/client.ts) 按请求执行。普通目录读取不探测文件。显式核对只接受准确 Session 或有上限的一页，Provider 按已保存的绑定检查原路径。Core 随后重读同一查询，只有记录未变才采用检查结果，避免把旧位置的缺失标记带到新绑定。检查结果只供查看和筛选，不改变删除权限或恢复判定。

### 自动备份的观察和发布

[Headless Runtime](../../packages/core/src/headless-runtime.ts) 把各原持久来源交给同一[恢复服务](../../packages/core/src/storage-recovery.ts)。运行状态、持久写入和恢复覆盖分别由原 Runtime、写入者和恢复服务确认。用户可见承诺见[备份与正式还原](../design/behavior/persistence.md#备份与正式还原)。

默认位置的会话库缺失时，接管预检与实际启动按同一规则核对原恢复点、旧版初始化记录和本机签名身份。没有匹配的旧版初始化记录时，留存的签名材料只能证明该位置不能按首次启动处理，不能用来给另一个库认领原 Runtime。首次初始化可能在生成受管别名后中断。只有别名而无其他原件证据时仍可重试。还原预检和执行都只解析原会话来源登记的受管别名。原库已存在时保留当前库（`retained-current`），不另开文件计算在线 SQLite 的摘要或声称字节相同。原件缺失时仍由 Store 持锁发布。其他符号链接不作为可写的还原目标。

正常保存只使用原持久存储和[快照读写原语](../../packages/core/src/storage-snapshot.ts)。普通存储模块不得引入自动调度、保留策略或还原操作。Headless 保留显式备份、检查和还原入口。仅[自动调度器](../../packages/core/src/storage-backup-scheduler.ts)持有变更订阅、待办和定时器。只有进程内启动方显式传入 `automaticBackups: true` 才开启调度。省略或设为 `false` 时，启动仍读取已有清单摘要并检查原件缺失。手动请求成功或失败均不会开启调度，也不会启动依赖自动采集的冷历史压缩。此选项只影响本次进程，不改写保留策略，也不增加远端授权。

1. [Capsule](../../packages/core/src/capsule-run-manager.ts) 在同一轮校正中复用原 Run 的观察。已结算的命令无需重复握手或写回执。[Terminal 创建记录](../../packages/core/src/terminal-recovery-owner.ts) 只复用自己确认过的原文件和同一发布内容，比较时排除观察时刻。当前 Run 仍取自 Native。执行操作、写新回执、外部替换与未确认写入重新经过原确认路径。
2. [空间来源](../../packages/core/src/spatial-state.ts) 分别记录主件和上一版的文件版本。先合并采集期间的通知，再对照实际快照检查外部变化。之前确认过的快照不能替代这一次复核。同一版本连续读不到复核结果时，自动补查一次，后续文件变化仍可触发。一个可读的上一版可以同时覆盖两个还原目标。每份暂存内容只发布一次，缺失的主件仍有独立缺口。
3. [Session 来源](../../packages/core/src/storage-recovery-sources.ts) 把库文件、原别名与两份身份材料的物理版本绑定到一致快照。自动复用前后都要核对版本和原对象。存在 WAL、回滚日志或无法确认时，仍由原 Store 在线复制。用户显式请求保留完整采集语义。在线复制每步最多 1 MiB，按剩余页、已分配块和同卷其他净消耗复核余量。末步无进度通知时仍要核对余量，再确认文件和父目录。
   在 APFS 上，单文件会话库与新克隆最初共享区段映射。任一方的首次写入都可能承担整张映射的分离成本。原库若在 SQLite 同步提交时承担这项工作，Host 就无法及时处理其他 Run 的按键。为此，[克隆实现](../../packages/core/src/native-file-clone.ts)在私有副本的同一描述符上异步读回并原样写入首个文件系统块，保持全部数据与文件长度。克隆调用一返回就复核原库代次。克隆期间原库发生变化，本次取样无效。随后分离区段或校验副本时原库有新提交，仍按[取样时的状态](../design/behavior/persistence.md#采集与原件复用)核验副本完整性和库身份，并补采新提交。
   [会话存储](../../packages/core/src/agent-session-store.ts)只在进程内按原库的逻辑路径协调这次分离。遇到分离中的副本，新写入在取得写锁前异步等它结束，可以取消。分离失败只影响备份，原写入照常竞争写锁。已开始的事务和其他进程仍遵循原锁与代次协议。该协调不覆盖后续校验和发布，也不参与 PTY 输入授权、排序或重发。
4. 尚未创建的日志目录通过父目录观察自己的创建，忽略其他文件的通知。
   调度器按来源合并 30 秒内的变更。可重试的失败按耗时和连续失败次数退避，通常最长 5 分钟。SQLite 反复停滞或超时可能重做整库复制，退避上限为 30 分钟，仍可显式重试。耗时超过合并窗口的成功来源也在下次自动采集前让出时间，最长 5 分钟。没有待处理变更时，冷却结束不会唤醒采集。采集期间收到的变更保留到下一轮，其他来源能独立发布。
   日志目录中的 SQLite 只在自动采集时复用。原库在复制和复用前后均须有相同物理版本，且没有 WAL 或回滚日志。版本未知时在线复制。目录版本不包含采集时间，发布前仍逐成员核对原目标、内容哈希、字节数和缺口。
5. [校验线程](../../packages/core/src/storage-recovery-check-worker.ts) 检查 SQLite 私有副本，并通过父线程持有的描述符分块计算大文件摘要。新硬链接只有在同一文件、同一原生数据代次下才能复用摘要。既有目标及证据不足的情况仍独立验证。摘要不能替代文件和目录同步。
6. 只有恢复事实、来源依赖、成员和缺口都相同，自动复核才能沿用原恢复点及其时间。冷启动仅列出的清单须补做确认。历史维护报错独立可查，不能据此重复发布相同内容。保留计划在同一所有者锁内对每份清单只解码一次，核对所有引用、大小和已受理的还原操作，同一计划按内容摘要合并校验。手动或定时发布后的自动清理都先检查冷历史的文件属性和长度，只读取本次替代所需的完整来源、绑定证据与补充材料。退休完整点时须验证替代整点。无关对象的同长度损坏可能留到下次内容校验才被发现。显式预览和执行保留计划仍核验全部对象。规划结束复核每份文件的物理版本。执行前重新规划并比对确认摘要。显式检查与还原按选中的引用逐条核对大小和文件版本。同一清单中多个目标共用同一版本的内容时，首次读取核验摘要，文件变化或下次请求时重新读取。正式还原在预检和执行时仍重新核对准确目标。

   [保留计划](../../packages/core/src/storage-recovery-coverage.ts)只接受原来源的独立还原声明。工作台经直接来源和 Host 桥接传入同一声明。单独投影沿用 v1 原来源、时间和真实缺口，用父清单哈希派生身份，避免回切时产生虚假来源。未声明、仍有其他依赖或时间并列时保留原点。只有显式预览和执行能携带用户点名的旧代集合，集合与原计划一同计算摘要。详见[保留份数与回收条件](../design/behavior/persistence.md#保留份数与回收条件)。

### 原生历史的物理占用

[恢复服务](../../packages/core/src/storage-recovery.ts)复用保留计划核对过的对象，按摘要去重。只有当轮实际采集的原件，或来源确认复用且最后提交为本轮成员的原件，才提供克隆所需的路径和版本。历史清单只标识原备份对象。已有还原操作仍持有同一清单哈希。

在 macOS 上，[物理存储维护](../../packages/core/src/storage-recovery-compression.ts)先跳过已共享或已压缩的文件。独占对象有同版原件时，沿[原生文件克隆](../../packages/core/src/native-file-clone.ts)取得独立副本并核对块共享。其余合格对象可用系统透明压缩，只有实际分配减少才采用。两条路径都在私有目录准备候选，核对权限、长度、完整摘要和文件身份，沿原恢复锁替换并确认目录持久性。读取者继续按原清单打开普通文件，不需要重放差分链。

独立整理只使用保留的对象。同一原生成员、同一目标有更长版本时，先验证短版本能否共享长版本的前缀。无法共享时可在下一次请求中尝试独立压缩。游标绑定保留清单和当前对象，重启后可从原清单重建计划。每次续接核对清单目录和各清单的版本，复用同一恢复服务已生成的计划。前台操作可以中断整理。整理与自动采集共用物理替换、持久性确认和失败处理。

调度器只为已有积压安排后续工作。每轮探测最多 16 个对象，最多处理一个大文件。优先处理至少 1 MiB 的原生历史，以限制小文件的进程、元数据和目录同步成本。自动采集停止时取消未提交的维护，已进入替换的操作完成确认后再退出。核算成本和判断可释放范围见[存储增长与前后台竞争](../design/behavior/persistence.md#存储增长与前后台竞争)。

## Provider 差异（恢复判定内）

缺少 handle 时，先区分 Core 有无原生对话证据。部分 Provider 在首轮前不保存可续接的原生会话。Core 不能据此推断、改写或补造 Provider 的记录。

- [`agentSessionHoldsNativeEvidence`](../../packages/core/src/agent-session-recovery/continuity-policy.ts) 检查 Session。首条 Prompt 状态未知、曾有其他 Run 或初始化可能已创建原生对象，都足以阻止判空。
- [`agentSessionHasNoNativeConversation`](../../packages/core/src/agent-session-recovery/continuity-policy.ts) 还要求持久保存已确认、身份通道受管且 ctxmux 输入计数明确。可扣除的握手必须已确认，属于同一 Run 且从字节 0 开始。计数未知时保留 `native-handle-unavailable` 分支。
- [`performAgentContinuity`](../../packages/core/src/agent-session-recovery/continuity-attempt.ts) 核对 Run、原生恢复策略及提交时的最新证据。`native-conversation-absent` 只替代自动准入，supervised／resident 仍须核对授权。完整判据与用户可见边界见[何时可以说明没有可续接的原生对话](../design/behavior/session-recovery.md#何时可以说明没有可续接的原生对话)。

恢复授权与原 Run 绑定。原生交互选项的声明、展示和执行资格见 [Provider、身份与输入能力](../design/behavior/agent-capabilities-and-messaging.md)。

## 初始输入与公共消费

原始初始输入在 Runtime Start 之前写入原创建准备记录，绑定实际 Run 后沿原 submission owner 提交；作者、上下文与正文保持原意图。公共调用方用 `creation.initialInputKey` 核对原输入回执，原文与 actor 凭据应留在私有恢复记录。Session 的公共读取与事件保留原输入键、传输及确认状态。若当前准入记录属于创建时的初始输入，Core 只投影意图摘要。冻结正文、原始消息和投递内容由原 submission 的精确读取提供。[输入冻结](../../packages/core/src/prompt-submission.ts) · [Session 投影](../../packages/core/src/agent-session-identity.ts) · [公共读取](../../packages/core/src/public-rpc-service.ts)

Native admitted、终端 confirmed、Runtime launch carried 和 unknown 分开保留；Core owner 重启不把 unknown 还原成待发送。

Desktop 收到原 Core 结果才改变恢复呈现。Main 到 preload 传递可序列化的回复封套，Renderer 在本 realm 恢复本地传输来源；业务错误码不能伪造传输丢回复。丢回复后只以相同 Session／Run／operation／输入核对一次，最终决策仍归 Core。

已接受创建的显示观测以回执给出的 Host、Session 和 Run 为目标。启动事件缓冲溢出和手动重查使用同一读法。运行投影核对原 Run，历史读取归原 Session，两项各自报告失败。原创建回执与已知显示内容继续保留，其他 Host 和 Session 的历史不参与。

Desktop 启动和历史事件处理共用输入对账入口。只有待核对捕获证据的原输入才访问 Session 和已读的历史记录，并按准确 Session 与操作键匹配。受控输入继续由各自的原回执结算。

Desktop 按原 Host 分别请求和发布成员快照。某个 Host 返回后，Renderer 就能接回该 Host 的健康 Run。在途结果绑定原连接，慢 Host 保留自己的工作面。

目录行从原 Core 读取持久身份和短标题。Core 在首条用户输入的原记录上保存可展示的短标题，目录只消费已提交的版本；较早的记录按索引定位同一条输入。目录读取失败时保留已知名称。配置队列在写入时重新核对当前连接的 Runtime，保存失败在对应 Host 的服务窗显示。[成员与目录读取](../../apps/desktop/src/main/runtime-controller.ts) · [Core 目录投影](../../packages/core/src/session-directory-store.ts) · [绑定保存入口](../../apps/desktop/src/main/ipc.ts)

展示历史按 Host 和持久 Session 寻址。阅读面打开时登记读取需求，关闭时释放。成员恢复只为已登记的阅读面或确有待核对输入的会话补读。后台丢失历史增量时只记录受影响的来源，下一次打开对应阅读面时补齐。历史版本只在来源相符或没有换源证据时比较，读取错误归发起观察时的 Run。[阅读面订阅](../../apps/desktop/src/renderer/src/lib/use-session-timeline-observation.ts) · [按需读取](../../apps/desktop/src/renderer/src/lib/session-membership-history.ts) · [历史缺口](../../apps/desktop/src/renderer/src/lib/session-timeline-gaps.ts) · [用户可见的加载顺序](../design/behavior/session-recovery.md#冷启动按需恢复p0-末位)

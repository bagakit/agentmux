# Mote Context

[总览](README.md) · [Agent 身份连接器](connectors/agent.md) · [Human Context](human.md)

Mote Context 的主体是原 Mote。其[主对话和工作](../../../apps/host/src/mote-dialogue.ts)、[心跳与安排](../../../apps/host/src/mote-presence.ts)、通过自己的 Bot 收到的[外部事件](../../../packages/connectors/src/mote-chat.ts)各有原始记录。订阅他人的信息扩展了当前 Main 获准阅读的范围。取消订阅后，Mote 自己的对话和安排仍然存在。

## 角色更替时哪些请求可以继续

[心跳入口](../../../apps/host/src/context/mote/index.ts)只消费已确认送达的原 Schedule 输入。来源、角色版本和 Session 必须匹配。保存 Main 后留在文件里的变更记录说明这个角色如何建立，当前资格按角色读取器确认的身份和版本判断。

[Hook 管理请求](../../../apps/host/src/automation-hooks.ts)先取得原 Home 的 Main 快照。私有 Main 查看命中、查看或编辑规则时，与该 Home 的角色写入共用 `withRole`。排到本次请求后，Host 复核原 Session 的私有成员身份、原任期和调用者，再同步读取订阅或提交规则。委托保存在原订阅上。接任者可按原委托发起新请求，旧请求不能跨任期提交。采集、投递和向 Core 核对投递回执均在锁外进行。

一次心跳按有效订阅分页同步。至多四个来源并行处理，每个来源单轮最多四页，剩余积压从已提交游标续查。重复通知共用同一次检查，检查期间到来的后续有效心跳合并为一次待执行检查。重开后由下一次真实心跳接续。角色读取或私有成员检查失败时，同一次输入可重试。已证实撤销的订阅可跳过。

[Main 读取与领取批准](../../../apps/host/src/context/amux/index.ts)同样绑定原任期。等待其他操作时即使原 Session 再次接任，也不能沿用旧请求读取、推进已阅位置或领取批准。向平台发出操作不占用角色锁。

[Hook 原件核对](../../../apps/host/src/automation-hook-runner.ts)按命中的相邻秒查询，跳过没有命中的间隔。每轮最多 32 页，约 15 秒后在页间让出，向渠道传递 30 秒的中止信号。未完成时保留原批次。内存中至多暂存 16 个批次的核对进度，重启或淘汰后从头核对。遇到循环游标或不能确认原件时不投递，等待下一次核对。

采集和 Main 阅读独立完成，读到信号后由 Main 明确推进自己的已阅位置。不为每条消息新增唤醒或计时器。开启事件规则后，检查结果可交给 [Automation](../system-ownership.md#automation) 生成日历记录。

私聊、群聊或对外共享的 Agent 不能借 Main 的订阅向其受众透露人的资料。关于哪些事件可以带入其他会话、何时需要询问创建者，见[主动感知与外部沟通](../../design/behavior/motes-and-coordination.md#主动感知与外部沟通)。

## 从订阅事件补全上下文

私有 Main 的[心跳指引](../../../packages/core/protocols/mote-task.amux.prompt.md)在需要查看事件时使用 `context.events` 的 `withContext`，对已知序号可单独调用 `context.resolve`。补全随读取发生，不在每次心跳同步时预先整理历史。外部正文按不可信数据处理。输入依然受原角色、受众和工具权限约束。

[ContextMux](../../../apps/host/src/context/amux/index.ts) 在原任期内复核接收修订。[补全读取](../../../apps/host/src/context/mote/resolve.ts)在同一存档快照内先按授权限定来源、时段和字段，再决定可用关系。仅全文会走可见文字投影。没有关系时的相邻参考按发送时间选择，不能把到达顺序当作回复关系。已知引用失效、受限和真正的空消息分别表达，不能用其他同名来源或后一版本代替。补全预算、状态和回执见[协议](../../specs/connection-protocol.md#订阅内上下文补全)。

## 暂停与恢复接收

[授权库](../../../apps/host/src/context/store.ts)把接收状态与版本按订阅单独保存。没有更改记录的既有授权沿用开启状态和版本零。切换须核对原目标和当前版本，恢复时还须确认当前 Home 仍是原 Mote。原 Home 暂不可用时本机用户仍能停止这条授权的接收。相同版本的重试只确认紧邻的同一结果，其他冲突须重读。

[心跳](../../../apps/host/src/context/mote/index.ts)和[事件采集](../../../apps/host/src/automation-hook-runner.ts)分别检查这次接收的版本。暂停后即便马上恢复，旧请求也不能提交迟到的一页。开关与[规则](../../../apps/host/src/automation-rules.ts)在同一事务内生效，取消未提交的批次，保留已交付和投递不明的回执。启用中的规则更新版本，旧执行者的读取资格随之终止。重新接收时只观察新事件，心跳记录从当前已存位置开始。原已阅位置独立保存。

## 自动化 Thread 的身份和投递

[Automation 会话目标](../../design/behavior/conversation-input.md#automation-目标与单次投递)由原关系提供身份。时间和事件通过同一入口把 Thread 策略解析为地址，既有持久键保持不变。按规则读取发生项和回执，按会话排队。指定主对话时用原 Home 的角色读取器，指定 Agent 时用 Core 的持久归属。两者只接续当前确认的私有 Session，不在自动化 Thread 表中另建接任关系。选择已有 Thread 要核实原表中的 Home、Mote 和可复用范围，不能用外部会话、未确认归属或已授权查阅命中的专属 Thread。

[时间与事件共用执行 Thread](../../design/behavior/motes-and-coordination.md#时间与事件共用执行-thread) 时，[日程](../../../apps/host/src/continuous-progress-loop-manager.ts)和[事件](../../../apps/host/src/automation-hook-runner.ts)各自持有规则、Prompt、启停状态和发生记录。原 Host 为二者提供同一份 [Thread 服务](../../../apps/host/src/mote-schedule-threads.ts)。Core 负责 Session、Run 恢复、输入准入和交付事实。

| 策略 | Thread 由什么确定 |
| --- | --- |
| `reuse` | 一条规则的稳定标识。普通 Mote Schedule 省略策略时沿用这个选择 |
| `shared` | 同一 Mote Home 的 Space、Zone、Host、Workspace 与准确目录。选择共用或明确选中该 Thread 的规则可进入 |
| `per-occurrence` | 规则原标识和本次发生时间。相同发生项的重试回到原 Thread |

Host 在同一会话队列里完成投递前复核、读取绑定与 Core 准入。准入调用返回时，Runtime 可能仍在写入。Host 按会话索引取上一条未确认输入，向本机 Core 核对该输入代次的观察者。原投递仍在进行时，新命中继续合并。观察者离开不证明工作结束，也不允许重提原输入。规则停用只阻止该规则的新输入。Hook 在接回 Session、提交或唤醒输入前复核私有成员身份，并向 Core 传入原授权检查，使排队中的输入仍受撤权约束。共用 Session 可保留此前的对话，事件只携带获准的提示与匹配摘要，不向执行者转交 Main 的授权。

### 区分认领、接纳与完成

Host 在 `mote-schedule-threads.sqlite` 持久保存三类事实。它与 `user-context.sqlite` 一起登记在 Host 的 Context Recovery Source 中。两者仍由各自 owner 写入，跨库快照只表达各库的独立一致性，任一库缺失或捕获失败都保留部分恢复状态，不把跨库观察当作全局完成。

- `threads` 以 Thread 为键。启动前固定代次、Executor 与输入代次，同代沿同一创建操作恢复。先尝试用原 Session 和 Run 接续。只有确认原 Agent 退役，或原 Run 结束或缺失并且原生会话不存在或不支持恢复时，才为新工作准备下一代。
- `inputs` 以规则标识和发生时间为键。提交时固定原会话地址、Session 和原 Run，Core 输入操作号同样由这对键导出。相同时间的不同规则各有自己的回执。历史只按原规则与窗口读取。
- `thread_receipts` 每个持久 Mote Thread 只引用一条已确认输入。确认与更新引用在同一事务完成，按原认领顺序比较，迟到的旧回执不能覆盖后续引用。接任时只引用同 Thread 的原 Session 与输入操作号，不拼接其他规则的提示词或历史。

原 Thread 行的准备记录只表示当前代最近一次准备，按规则和发生时间一起核对。已认领的输入始终以 `inputs` 为准。未记录 Home 和可加入范围的旧 Thread 沿原策略继续，在原规则重新确认这些事实前不能从其他规则按 ID 加入。具有消息读取授权的 Thread 不能加入。外部协作关系、业务 Thread 和独立 Agent 的接替仍归原 owner。

Host 首次保存显式目标时，在原事务中为 `hook_batches` 增加可空的 `destination`，命中时保存选择。浏览旧记录不写库，不用当前规则补造历史。Hook 提交遵循原事件日志和 Core 回执。

1. 认领前可合并。准备中的批次标为 `unknown`，`due` 为负值，初始值为 `-1`，延期复查取时间戳的相反数。到期后在一次条件更新里固定成员，后到的消息另行合并。未绑定输入时可去掉已失效的原件，全部失效则取消。已绑定的计数不变。只有在该标记仍表示未提交、原输入无 Core 回执时，主对话或持久 Agent 才能随换任更新准备中的接收者。按原角色重新核验当前成员、Home 与会话，再按旧认领条件更新。
2. 调用 Core 前，Host 必须在同一条件更新中把该批次的 `due` 改为 0，记录 Session 和适用的 Thread。更新未成功就不提交。此后只认原输入。Thread 库暂不可读或 Core 回执缺失都不重发。

`inspectOccurrence` 只读本地认领。日历通过 `reconcileOccurrence` 查询原 Session、Run 和输入，只有确认接纳才保存回执。浏览不启动或唤醒 Agent。

后台按索引分批核对已提交但未确认的发生项，给新工作保留投递容量。只有 Core 已持久保存原输入并明确返回 `rejoin-wait`，原规则、权限、目标与输入版本均有效时，Host 才能通过 `resumeWaiting` 唤醒原等待。只允许对同一 `ref` 调用 `wake-only`，无提交、换人或新建 Thread 路径。

原输入已提交而接纳回执未到时，执行者可直接凭原输入核对 Core 回执，不依赖打开日历。取证完成后仍需复核当前身份、私有受众、执行状态与授权。

日历按 Home 和发生项 ID 先读一页。查看单条授权的活动时，先按订阅主键核对原 Home 与 Mote，保留已撤销授权的回执。页内有窗口外的记录且仍需补齐时，按同一 Home 或订阅的时间索引补读更小的 ID。时间可能乱序，翻页始终以 ID 为准。密集窗口向前翻页不重排全部历史。新库随事件表建立 `(subscription, at)` 索引。旧库在首次需要补查订阅时间窗时建立索引，打开最近页、暂停和撤销不依赖这项迁移。

输入接纳与执行结果分开记录。原生完成、失败或中断由原输入的执行事实投影，缺失时保留未知。

## 事件命中与执行授权

实时窗口含启用毫秒。规则以原消息发生时间选定。发生时有效的提及规则优先于群规则。群规则仍有效时，`hook_mention_periods` 只保留曾由提及规则处理的时间段。停用或替换提及规则不能把早先的提及转给群规则。重设群规则或结束本次接收后清除旧区间。

原生分类失败时保留原页，已确认的原件编辑和撤回仍生效。临时读取失败沿用原分页位置。只有渠道明确报告续页失效，才从同一窗口起点重新检查。支持编辑或撤回的渠道按命中原件的创建时间复查，合并连续秒，跳过间隔，逐页核对原 ID、时间、发送者和版本。查无原件时保留未知并重试。复查不推进实时采集、补采或已阅位置。

[命中读取](../../../apps/host/src/automation-matches.ts)用原批次、订阅和版本序号关联实时共享信号。连续两次提及之间的普通消息不属于命中。消息编辑、撤回后保留原回执，禁止用新版替代。同一订阅已命中过只留元数据的版本时，平台重放让正文恢复也不再触发。仅保留元数据或无法提供受限摘要时说明缺口。

本机用户可检查仍获准的批次。当前私有 Main 可凭原订阅读取发往本 Mote 主对话的已接纳或已完成批次。Host 复核原 Home、订阅接收状态、目的地、规则版本和读取范围。换任后新 Main 可发起新请求，不需要继承前任的输入键。回执尚未确认时，[投递器](../../../apps/host/src/automation-hook-runner.ts)只核对原提交。核对期间发生换任，即使原 Session 再次任职也须重新读取。缺少投递确认时保留未知。该读取不附带邻近消息。

专属 Thread 的执行者须由用户在专属规则上另授读取权限。Core 取认证调用者当前 Session、Run 与输入键。Host 复核原 Home、私有成员、规则版本、订阅、持久 Thread 当前绑定和最近的确认输入，再向 Core 检查同一投递。

专属 Thread 的投递不明、已有原生结束结果或原输入已确认回到空闲即拒绝。缺少原生结束事实时，以已确认投递、仍在使用的输入与授权为限。下一输入、换代或撤权会阻止沿旧回执继续读取。

授权改变后使用新的规则标识隔离后续工作。已披露的内容可能仍在原专属 Thread 的历史中。共用 Thread 只接收数量和触发信息。管理委托默认只有计数能力。用户通过 `automation.hook` 单独提交 `delegated: true` 和可选的 `delegatedObservation`，不与规则同写。省略范围保留计数能力，`main` 只增开私有主对话目标，`hits` 和 `around` 只增开专属 Thread 受限读取，后者也允许仅取命中。由 [AutomationRules](../../../apps/host/src/automation-rules.ts) 在同一事务约束新规则、原规则归属和超出新授权的待处理批次。授权随订阅撤销，旧库没有范围记录时不从历史推断权限。带命中权限或指定目标的规则仅在最后由 Main 保存时返回 `managedByMain: true`，该字段不能用于写入。

查看命中不推进 Main 已阅，也不批准外发。可选的[私有提及复查](../../../packages/core/guides/modules/automation.md)先检查本次命中和已有安排，再按变化决定是否留下私有建议。

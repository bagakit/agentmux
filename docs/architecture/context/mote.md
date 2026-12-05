# Mote Context

[总览](README.md) · [Agent 身份连接器](connectors/agent.md) · [Human Context](human.md)

Mote Context 的主体是原 Mote。其[主对话和工作](../../../apps/host/src/mote-dialogue.ts)、[心跳与安排](../../../apps/host/src/mote-presence.ts)、通过自己的 Bot 收到的[外部事件](../../../packages/connectors/src/mote-chat.ts)各有原始记录。订阅他人的信息扩展了当前 Main 获准阅读的范围。取消订阅后，Mote 自己的对话和安排仍然存在。

[心跳入口](../../../apps/host/src/context/mote/index.ts)只消费已确认送达的原 Schedule 输入。来源、角色版本和 Session 必须匹配。保存 Main 后留在文件里的变更记录说明这个角色如何建立，当前资格按角色读取器确认的身份和版本判断。

[Hook 管理请求](../../../apps/host/src/automation-hooks.ts)先取得原 Home 的 Main 快照。私有 Main 查看或编辑规则时，与该 Home 的角色写入共用 `withRole`。排到本次请求后，Host 复核原 Session 的私有成员身份、原任期和调用者，再同步读取订阅或提交规则。委托保存在原订阅上。接任者可按原委托发起新请求，旧请求不能跨任期提交。采集、Thread 投递和按回执读取均不持有这把锁。

一次心跳按有效订阅分页同步。有限并发的不同来源分别推进，每个来源单轮最多四页，剩余积压从已提交游标续查。重复通知共用同一次检查，检查期间到来的后续有效心跳合并为一次待执行检查。重开后由下一次真实心跳接续。角色读取或私有成员检查失败时，同一次输入可重试。已证实撤销的订阅可跳过。采集和 Main 阅读独立完成，读到信号后由 Main 明确推进自己的已阅位置。不为每条消息新增唤醒或计时器。开启事件规则后，检查结果可交给 [Automation](../system-ownership.md#automation) 生成日历记录。

私聊、群聊或对外共享的 Agent 不能借 Main 的订阅向其受众透露人的资料。关于哪些事件可以带入其他会话、何时需要询问创建者，见[主动感知与外部沟通](../../design/behavior/motes-and-coordination.md#主动感知与外部沟通)。

## 自动化 Thread 的身份和投递

[时间与事件共用执行 Thread](../../design/behavior/motes-and-coordination.md#时间与事件共用执行-thread) 时，[日程](../../../apps/host/src/continuous-progress-loop-manager.ts)和[事件](../../../apps/host/src/automation-hook-runner.ts)各自持有规则、Prompt、启停状态和发生记录。原 Host 为二者提供同一份 [Thread 服务](../../../apps/host/src/mote-schedule-threads.ts)。Core 负责 Session、Run 恢复、输入准入和交付事实。

| 策略 | Thread 由什么确定 |
| --- | --- |
| `reuse` | 一条规则的稳定标识。普通 Mote Schedule 省略策略时沿用这个选择 |
| `shared` | 同一 Mote Home 的 Space、Zone、Host、Workspace 与准确目录。只有选择共用的规则才进入这个 Thread |
| `per-occurrence` | 日程原标识和本次发生时间。相同发生项的重试回到原 Thread |

Host 按 Thread 排队，从读取绑定串行到本次 Core 准入调用返回。忙碌查询只描述本进程中的投递，不能推断 Agent 工作已完成。规则停用只阻止该规则的新输入。Hook 在接回 Session、提交或唤醒输入前复核私有成员身份，并向 Core 传入原授权检查，使排队中的输入仍受撤权约束。共用 Session 可保留此前的对话，事件只携带获准的提示与匹配摘要，不向执行者转交 Main 的授权。

Host 在 `mote-schedule-threads.sqlite` 持久保存三类事实。

- `threads` 以 Thread 为键。启动前固定代次、Executor 与输入代次，同代沿同一创建操作恢复。先尝试用原 Session 和 Run 接续。只有确认原 Agent 退役，或原 Run 结束或缺失并且原生会话不存在或不支持恢复时，才为新工作准备下一代。
- `inputs` 以规则标识和发生时间为键。认领后固定 Thread、Session 和原 Run，Core 输入操作号同样由这对键导出。相同时间的不同规则各有自己的回执。历史只按原规则与窗口读取。
- `thread_receipts` 每个持久 Mote Thread 只引用一条已确认输入。确认与更新引用在同一事务完成，按原认领顺序比较，迟到的旧回执不能覆盖后续引用。接任时只引用同 Thread 的原 Session 与输入操作号，不拼接其他规则的提示词或历史。

Hook 在 Host 即将调用 Core 提交入口时，同步将 Thread 与 Session 引用写入原事件记录。写入失败时本次不会进入提交入口。记录已经写入而接纳状态未知时，即使 Thread 库暂不可读，也不能把该次事件当成尚未发起的工作。

`inspectOccurrence` 只读本地认领。遇到未确认输入，`reconcileOccurrence` 向 Core 核对原 Session、Run 和输入操作，只有确认接纳才保存回执，不启动或唤醒 Agent。输入接纳与执行结果分开记录。原生完成、失败或中断由原输入的执行事实投影，缺失时保留未知。

## 事件命中与执行授权

[命中读取](../../../apps/host/src/automation-matches.ts)用原批次、订阅和版本序号关联实时共享信号。连续两次提及之间的普通消息不属于命中。消息编辑、撤回后保留原回执，禁止用新版替代。仅保留元数据或无法提供受限摘要时说明缺口。

本机用户可检查仍获准的批次。执行者须由用户在专属规则上另授读取权限。Core 取认证调用者当前 Session、Run 与输入键。Host 复核原 Home、私有成员、规则版本、订阅、持久 Thread 当前绑定和最近的确认输入，再向 Core 检查同一投递。投递不明、已有原生结束结果或原输入已确认回到空闲即拒绝。缺少原生结束事实时，以已确认投递、仍在使用的输入与授权为限。下一输入、换代或撤权会阻止沿旧回执继续读取。

授权改变后使用新的规则标识隔离后续工作。已披露的内容可能仍在原专属 Thread 的历史中。共用 Thread 只接收数量和触发信息。管理规则的委托不能授予读取命中的权限。查看命中不推进 Main 已阅，也不批准外发。可选的[私有提及复查](../../../packages/core/guides/modules/automation.md)先检查本次命中和已有安排，再按变化决定是否留下私有建议。

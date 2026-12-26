# Agent 身份连接器

[总览](../README.md) · [Mote Context](../mote.md) · [用户身份连接器](human.md)

[Agent 身份适配器](../../../../packages/connectors/src/agent/index.ts)以应用或 Bot 的身份收发。**Mote 连接器**指 Mote 使用这类连接器的场景，普通 Agent 也可以用它。

[应用连接服务](../../../../packages/connectors/src/connection-services.ts)持有应用接入、绑定、成员和发布服务。[Host](../../../../apps/host/src/connections.ts)把这些能力接回原 Agent 会话。收到外部消息时按原受众验证和记录，发布时按原会话与目标追踪回执，见[对话发布链路](../../conversation.md#connector-publication)。

[Host 的原受众检查](../../../../apps/host/src/context/connectors/agent.ts)通过 `assertOwnAgent` 核实发起请求的 Agent 是否为私有成员。检查服务不可用时，当前访问返回 `CONTROL_UNAVAILABLE`，保留订阅，待原身份可核实后重试。检查通过仍须核对[当前角色和订阅](../mote.md)。绑定 Bot、成为群成员或拥有应用令牌，都不授予用户账号的读取或代发权限。

## 设置如何找回原应用和原申请

[设置读取入口](../../../../apps/desktop/src/renderer/src/lib/connection-settings-port.ts)把调用绑定到选定的 Host、Runtime 和本次 API 来源。[Main](../../../../apps/desktop/src/main/connector-ipc.ts)校验路由并转交原 Host。应用状态和操作回执由 Host 上的连接服务提供，凭据由 [Host 的凭据服务](../../../../apps/host/src/credential-administration.ts)处理。切换读取来源时，即使 Host 与 Runtime 标识相同，也要重新查询。旧回执不能确认新来源的状态。

- 目录先用 `connection.ls` 取得保存的连接，由列表和详情共用的 [useSavedBots](../../../../apps/desktop/src/renderer/src/components/settings/useSavedBots.ts) 按可见连接和修订读取公开资料。线上名称、头像仅用于展示，本地别名、应用身份和授权各自保留。
- [工作台](../../../../apps/desktop/src/renderer/src/lib/bot-task-selection.ts)保存原申请定位，另存[手工编辑意图](../../../../apps/desktop/src/renderer/src/lib/manual-connection-intent.ts)。创建与管理申请派发前，先等待工作台用户文档写入定位。未写入时保留输入供原请求重试。单独的刷新回执缺失时保留告警，磁盘持久性仍待确认。[设置恢复](../../../../apps/desktop/src/renderer/src/lib/connection-settings-recovery.ts)为托管选择和首屏共用同一套原任务与编辑优先级。恢复管理任务时先用 `connection.inspect` 核对连接、适配器和应用身份，再按原操作查询进度。私密资料和可执行动作每次由原服务按当前身份提供，见[原申请的恢复与进度检查](../../../design/behavior/conversation-channels.md#原申请的恢复与进度检查)。

# Agent 身份连接器

[总览](../README.md) · [Mote Context](../mote.md) · [用户身份连接器](human.md)

[Agent 身份适配器](../../../../packages/connectors/src/agent/index.ts)以应用或 Bot 的身份收发。**Mote 连接器**指 Mote 使用这类连接器的场景，普通 Agent 也可以用它。

[应用连接服务](../../../../packages/connectors/src/connection-services.ts)持有应用接入、绑定、成员和发布服务。[Host](../../../../apps/host/src/connections.ts)把这些能力接回原 Agent 会话。收到外部消息时按原受众验证和记录，发布时按原会话与目标追踪回执，见[对话发布链路](../../conversation.md#connector-publication)。

跨入 Human Context 的唯一相关检查是核实调用 Agent 的成员和外部受众。AMUX 用这项事实限制谁能读取订阅。绑定 Bot、成为群成员或拥有应用令牌，都不会给任何人授予用户账号的读取或代发权限。

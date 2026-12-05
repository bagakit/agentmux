# 身份连接器、上下文与 AMUX

跨渠道协作先回答三个问题。**谁在平台上说话？谁保有资料和记录？谁批准这一次访问？** 连接器确定外部身份，Context 管理各主体的资料与进度，AMUX 核对双方和授权。

```text
用户身份连接器   ⇄   Human Context   ⇄   AMUX   ⇄   Mote Context   ⇄   Agent 身份连接器
   人的账号         资料与渠道信号      订阅与代办     对话、工作与进度       Mote 使用的 Bot
```

箭头表示可以经过的接口。**没有从一端到另一端的自动转发**。例如，人把项目群订给自己的 Mote 后，Main 可以在心跳中查看消息，群里的成员看不到这份订阅。Mote 要联系创建者时可以用自己的 Bot。人要求它以本人名义回复项目群时，执行路径才折回左侧，核对那条批准和人的账号。

| 层 | 原始事实 | Host 接线 |
| --- | --- | --- |
| [用户身份连接器](connectors/human.md) | 用户账号、可读取的会话、以该用户发出的平台回执 | [选择用户适配器](../../../apps/host/src/context/connectors/human.ts) |
| [Human Context](human.md) | 本人资料、按来源保存的消息和采集进度 | [资料与采集](../../../apps/host/src/context/human/index.ts) |
| [AMUX](#amux-如何连接两侧) | 订阅关系、该关系的已阅位置、精确批准和操作回执 | [ContextMux](../../../apps/host/src/context/amux/index.ts) |
| [Mote Context](mote.md) | 本 Mote 的身份、当前 Main、对话、事件和安排 | [角色与心跳](../../../apps/host/src/context/mote/index.ts) |
| [Agent 身份连接器](connectors/agent.md) | 应用身份、受众、原会话的入站与发布回执 | [原受众检查](../../../apps/host/src/context/connectors/agent.ts) |

## 本机用户独立使用

从[命令行](../../../packages/core/guides/modules/context.md)查看身份能力并核验用户账号后，人可以[管理来源、采集与查阅](human.md#从个人来源开始)。这条路径在 Human Context 内完成。只有人决定向某个 Mote 共享时，才需要其 Home 和授权。专属事件执行者还需[本次输入的授权](mote.md#事件命中与执行授权)。

## 从设置找到对应主体

[设置目录](../../settings-catalog.md#connectors)的 Connectors 先区分外部身份，再选连接器和账号。同一品牌可以有多种接入。用户侧的 Lark CLI、Lark OpenAPI 各自核验身份和管理来源，Agent 侧的 Lark 继续以应用身份接入。应用内对话的偏好归 Messages 下的 Conversation。[Automation](../system-ownership.md#automation) 管理时间和事件触发，使用授权后的上下文。用户侧的品牌图标附接入方式角标。机器人直达链接只使用[目录中声明为 Agent 的平台](../../../apps/desktop/src/renderer/src/components/settings/settings-catalog.ts)。个人账号由原 Host 按用户操作验证。

Desktop 在 [Human Connectors](../../../apps/desktop/src/renderer/src/components/settings/context/HumanConnectors.tsx) 管理用户账号、查看适配器能力和核验结果。[Sources](../../../apps/desktop/src/renderer/src/components/settings/context/HumanSourcesPane.tsx) 复用同一套账号配置与核验界面，能在原处添加个人连接器、选择会话并管理本机来源，全程无需 Mote Home。[Access & Permissions 和 Subscriptions](../../../apps/desktop/src/renderer/src/components/settings/context/ContextSettings.tsx) 才按原 Home 查询授权和进度。三者沿用本机用户的 Core RPC。单次批准沿用原回执，桌面设置不接入发送方法。打开各页不产生发送批准，也不推进已阅位置。

[Sharing overview](../../../apps/desktop/src/renderer/src/components/settings/context/ContextSharingPane.tsx) 从人的授权出发，按原会话查看所有接收方。[Mote 日历的 Context](../../../apps/desktop/src/renderer/src/components/MoteCalendarContext.tsx) 从一个接收方出发。两侧都通过同一个 `context.delivery` 修改一条订阅。授权决定接收方、来源和上限，接收开关决定当前能否使用这份授权，自动化规则决定哪些新事件能发起工作。

## AMUX 如何连接两侧

[Host 装配入口](../../../apps/host/src/context/index.ts)把两侧接入同一份 [Core 协议](../../../packages/core/src/context/amux.ts)。命令行和内部调用经同一份订阅与操作记录。协议名 `UserContext`、CLI `amux context` 和原库名保留，指向 AMUX 提供的人侧访问能力。这里的 AMUX 指 AgentMux 在两类上下文之间做的授权和路由。

- **订阅**由本机用户指定来源和 Mote Home。调用时用原身份、原资源与当前角色检查访问资格。用户未配置 Bot 时仍可管理订阅。无法核实内部成员和外部受众时，只拒绝这次 Agent 访问。
- **阅读**按来源保存一份消息。实时订阅共用来源采集进度。区间订阅只能查阅获准时间内的存档，可包含本人明确共享的个人补查内容。不能由此扩大其他授权。每个 Mote 明确确认后，只推进自己的订阅已阅位置。Bot 事件走原入站记录。
- **跨会话披露**绑定原订阅、当前记录的序号、同一 Mote 下另一个已授权的会话、正文与操作号。用户允许披露后，还须另行批准以本人身份发送。原件更新、撤回，或任一授权撤销后，未执行的披露不能再发，Agent 也不能借目标会话重读这份原文。这条约束保护携带来源的操作。普通消息保留用户逐条确认的入口，系统无法通过文案判断任意手写消息的出处。
- **代办**由用户确认原订阅、来源、操作号和正文。撤订使未用批准失效。按 [ContextMux](../../../apps/host/src/context/amux/index.ts) 的写入边界区分两种失败。账号核验失败且原批准仍可用时，尚未提交。复核权限并占用批准后未取得平台回执时，结果未知，按原操作号查证，不能重发。本机用户撤订后仍可查原操作。

[存储](../../../apps/host/src/context/store.ts)在同一份本地库内区分来源、订阅和操作，使撤订与未用批准失效可以原子完成。两侧已有的 Profile、对话、Schedule 和 Bot 入站记录仍由各自的原系统持有。

[用户行为约定](../../design/behavior/motes-and-coordination.md#用户上下文与渠道订阅) · [公共方法、权限与回执](../../specs/connection-protocol.md) · [命令与配置](../../../packages/core/guides/modules/context.md)

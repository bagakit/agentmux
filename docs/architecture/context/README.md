# 身份连接器、上下文与 AMUX

跨渠道协作先回答三个问题。**谁在平台上说话？谁保有资料和记录？谁批准这一次访问？** 连接器确定外部身份，Context 管理各主体的资料与进度，AMUX 核对双方和授权。

```text
用户身份连接器   ⇄   Human Context   ⇄   AMUX   ⇄   Mote Context   ⇄   Agent 身份连接器
   人的账号         资料与渠道信号      订阅与代办     对话、工作与进度       Mote 使用的 Bot
```

箭头表示可以经过的接口。**没有从一端到另一端的自动转发**。例如，人把项目群订给自己的 Mote 并开启接收后，当前私有 Main 才能在心跳中按授权查看消息，群里的成员看不到这份订阅。Mote 要联系创建者时可以用自己的 Bot。人要求它以本人名义回复项目群时，执行路径才折回左侧，核对那条批准和人的账号。

| 层 | 原始事实 | Host 接线 |
| --- | --- | --- |
| [用户身份连接器](connectors/human.md) | 用户账号、可读取的会话、以该用户发出的平台回执 | [选择用户适配器](../../../apps/host/src/context/connectors/human.ts) |
| [Human Context](human.md) | 本人资料、按来源保存的消息和采集进度 | [资料与采集](../../../apps/host/src/context/human/index.ts) |
| [AMUX](#amux-如何连接两侧) | 订阅关系、该关系的已阅位置、精确批准和操作回执 | [ContextMux](../../../apps/host/src/context/amux/index.ts) |
| [Mote Context](mote.md) | 本 Mote 的身份、当前 Main、对话、事件和安排 | [角色与心跳](../../../apps/host/src/context/mote/index.ts) |
| [Agent 身份连接器](connectors/agent.md) | 应用身份、受众、原会话的入站与发布回执 | [原受众检查](../../../apps/host/src/context/connectors/agent.ts) |

## 本机用户独立使用

底栏 [Human Context](../../design/behavior/settings-and-observation.md#human-context-阅读与查找) 和设置里的 [Sources](../../design/behavior/settings-and-observation.md#个人账号与来源) 共用同一份本机存档，无需 Mote。命令见原 Host 的 [amux context](../../../packages/core/guides/modules/context.md)。

| 要查什么 | 实际读取路径 |
| --- | --- |
| 哪些会话可以添加 | [账号与会话发现](connectors/human.md#账号与会话发现)查平台目录。[左栏](../../../apps/desktop/src/renderer/src/components/human-context/HumanInbox.tsx)只查本机来源。当前实现等关键词或连接器条件稳定 250 ms，未匹配时用 [useEarlierPages](../../../apps/desktop/src/renderer/src/components/human-context/earlierPages.ts) 按[本机搜索上限](../../design/behavior/settings-and-observation.md#在哪里查找)续查，停止后不自动重启。 |
| 聊天和发言人 | [即时搜索](../../../apps/desktop/src/renderer/src/components/human-context/MessageSearch.tsx)沿当前聊天翻页。[History](../../../apps/desktop/src/renderer/src/components/human-context/ArchiveBrowser.tsx) 独立查本机记录并点读截断项。两者都用[单来源历史](../../specs/connection-protocol.md#查阅单一来源)。 |
| 多来源的变化与前后文 | [跨来源查询](../../specs/connection-protocol.md#跨来源查入库变化)按入库顺序接续。查发送时间相邻的消息，使用单一来源的定位。 |
| 话题和附件 | [话题栏](../../../apps/desktop/src/renderer/src/components/human-context/ThreadHistory.tsx) 区分翻阅本机记录和导入平台回复。[图片预览](../conversation.md#human-context-的消息正文和附件)可按可见性取图。 |
| 哪个 Mote 能读，哪些事件能启动工作 | [订阅与接收](../../specs/connection-protocol.md#按授权管理接收)决定访问资格。[事件执行者](mote.md#事件命中与执行授权)另验本次输入。 |

## 从设置找到对应主体

[设置目录](../../settings-catalog.md#connectors)的 Connectors 先区分外部身份，再选连接器和账号。同一品牌可以有多种接入。用户侧的 Lark CLI、Lark OpenAPI 各自核验身份和管理来源，Agent 侧的 Lark 继续以应用身份接入。应用内对话的偏好归 Messages 下的 Conversation。[Automation](../system-ownership.md#automation) 管理时间和事件触发，使用授权后的上下文。机器人直达链接只使用[目录中声明为 Agent 的平台](../../../apps/desktop/src/renderer/src/components/settings/settings-catalog.ts)。个人账号由原 Host 按用户操作验证。

Desktop 在 [Human Connectors](../../../apps/desktop/src/renderer/src/components/settings/context/HumanConnectors.tsx) 管理用户账号、查看适配器能力和核验结果。[Sources](../../../apps/desktop/src/renderer/src/components/settings/context/HumanSourcesPane.tsx) 复用同一套账号配置与核验界面，能在原处添加个人连接器、选择会话并管理本机来源，全程无需 Mote Home。[Access & Permissions 和 Subscriptions](../../../apps/desktop/src/renderer/src/components/settings/context/ContextSettings.tsx) 才按原 Home 查询授权和进度。这些入口沿用本机用户的 Core RPC。单次批准沿用原回执，桌面设置不接入发送方法。打开各页不产生发送批准，也不推进已阅位置。

[Sharing overview](../../../apps/desktop/src/renderer/src/components/settings/context/ContextSharingPane.tsx) 从人的授权出发，按原会话查看所有接收方。[Mote 日历的 Context](../../../apps/desktop/src/renderer/src/components/MoteCalendarContext.tsx) 从一个接收方出发。两侧都通过同一个 `context.delivery` 修改一条订阅。授权决定接收方、来源和上限，接收开关决定当前能否使用这份授权，自动化规则决定哪些新事件能发起工作。

## AMUX 如何连接两侧

[Host 装配入口](../../../apps/host/src/context/index.ts)把两侧接入同一份 [Core 协议](../../../packages/core/src/context/amux.ts)。命令行和内部调用经同一份订阅与操作记录。协议名 `UserContext`、CLI `amux context` 和原库名保留，指向 AMUX 提供的人侧访问能力。这里的 AMUX 指 AgentMux 在两类上下文之间做的授权和路由。

- **订阅**由本机用户指定来源和 Mote Home。调用时用原身份、原资源与当前角色检查访问资格。用户未配置 Bot 时仍可管理订阅。无法核实内部成员和外部受众时，只拒绝这次 Agent 访问。
- **阅读**沿[原存档与采集进度](human.md#存档身份与留存)查询。每份订阅的已阅位置只随明确确认推进。Bot 事件走原入站记录。
- **代办**沿[披露、批准与代发](../../specs/connection-protocol.md#披露批准与代发)区分原件授权和外部写入。携带来源的披露绑定同一 Mote 的两个授权和原件序号。普通消息仍需逐条批准，系统无法根据手写正文判断出处。[ContextMux](../../../apps/host/src/context/amux/index.ts) 以持久占用为界区分未提交与投递未知，未知时查原操作，不重发。

[存储](../../../apps/host/src/context/store.ts)在同一份本地库内区分来源、订阅和操作，使撤订与未用批准失效可以原子完成。两侧已有的 Profile、对话、Schedule 和 Bot 入站记录仍由各自的原系统持有。

[用户行为约定](../../design/behavior/motes-and-coordination.md#用户上下文与渠道订阅) · [公共方法、权限与回执](../../specs/connection-protocol.md#用户上下文渠道) · [命令与配置](../../../packages/core/guides/modules/context.md)

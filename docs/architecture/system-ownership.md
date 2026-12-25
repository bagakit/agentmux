# 系统分层、身份与事实归属

先按要接入的[模块](#从哪一层接入)找事实来源，再按[对象身份](#身份与位置分开)核对操作目标。涉及多端时，沿[执行与展示链路](#当前执行与展示链路)区分哪个进程执行、哪个客户端显示、断线后谁能回答原请求。

本文说明源码分工。产品行为见[交互设计](../design/agentmux-desktop-interaction.md)，对话来源、阅读与投递见[对话机制与接线](conversation.md)。运行中的能力还需核对实际安装版本和服务回执。

## 从哪一层接入

AgentMux 的优先目标是可独立消费的本地 Agent Core；Desktop 是它的第一方 client。包消费者从 [Core 接入说明](../../packages/core/README.md) 开始，了解导出边界见 [公共能力来源导航](../specs/public-capabilities.md)。

| 层或模块 | 持有的事实与职责 | 当前来源 |
| --- | --- | --- |
| ctxmux | 通用 Run、PTY、进程生命周期、ordered bytes、Replay、Gap 与 Attachment | [各平台产物身份](../../packages/core/src/ctxmux-artifact-contract.json)、[Core 的唯一适配器](../../packages/core/src/ctxmux-run-adapter.ts) |
| AgentMux Core | 持有 AgentSession、语义恢复、输入准入与回执，以及与前端无关的持久空间身份、拓扑与绑定。定义 Provider 契约并装配内置适配器 | [Client](../../packages/core/src/client.ts)、[Session Store](../../packages/core/src/agent-session-store.ts)、[Provider 契约](../../packages/core/src/agent-provider.ts)、[空间 owner](../../packages/core/src/spatial-state.ts) |
| Provider | 解释各 Agent CLI 的原生协议，贡献启动与恢复计划、输入协议、Hook 归一化与原生历史能力 | [`@agentmux/providers` 实现](../../packages/providers/src/)、[Core 内置 Provider 装配](../../packages/core/src/providers/index.ts) |
| `@agentmux/conversation` | 将已接受的来源记录投影为统一对话事件、关系与缺口。Core 负责来源读取和窗口管理，并调用同一投影 | [对话模块边界](conversation.md#语义流的模块边界) |
| `@agentmux/identity` | 分配对象 ID、派生稳定身份与生成 capability token。ID 本身不授予权限 | [分配与派生](../../packages/identity/src/index.ts)、[Core 公共入口](../../packages/core/src/object-id.ts) |
| `@agentmux/git` | Git 仓库操作、项目身份和共享类型。宿主负责选定资源和授权 | [公开入口](../../packages/git/src/index.ts)、[文件与 Git](files-and-git.md#git-仓库操作) |
| `@agentmux/automation` | 规则目录、批量协议、共享唤醒和派发 | [公共入口与运行时](../../packages/automation/README.md) · [Host 装配](#automation) |
| `@agentmux/cadence` | Automation 的通用调度依赖 | [Cadence 包说明](../../packages/cadence/README.md) · [AgentMux 接入](#automation) |
| 独立 Host | 在执行机器上准备和刷新 shell 环境，运行 Core 服务，并组合 Relay／设备、原文件／Note／Topic、Goal、后台安排及资源配置读取与观察 | [执行环境入口](../../apps/host/src/index.ts)、[Host 服务](../../apps/host/src/host.ts)、[人工输入与定时安排](conversation.md#人工输入与定时安排的交接)、[内容 owner](../../apps/host/src/content-owner.ts)、[平台服务](../../apps/host/src/macos-service.ts) |
| Desktop Main | 宿主配置写入、原生文件适配／Git、Browser 与 Toolkit；连接原 Host 并通过 Core 公共 API 管理 Agent | [RuntimeController](../../apps/desktop/src/main/runtime-controller.ts)、[IPC 接线](../../apps/desktop/src/main/ipc.ts)、[ConfigOwner](../../apps/desktop/src/main/config-owner.ts) |
| Desktop Renderer | 消费 Core 的拓扑与绑定；持有屏幕投影、焦点、草稿与客户端资源元数据 | [Store](../../apps/desktop/src/renderer/src/store.ts)、[空间状态机制](spatial-state.md) |
| `@agentmux/client-ui` | 消息、原生历史、Trace、结构化请求卡片与 Composer 的共享呈现和编辑，以及共享 Note 格式工具；宿主能力经平台适配器与 typed props 注入 | [具名子路径](../../packages/client-ui/README.md#workspace-modules)、[Node 入口职责](../../packages/client-ui/README.md#node-consumers)、[`ClientUiPlatform`](../../packages/client-ui/src/platform.tsx) |
| Core `spatial-layout` / `@agentmux/layout` | Core 持有分屏树结构、比例、几何寻址与布局 reducer 的纯代数；`@agentmux/layout` 仅重导出该公共能力，不另持有空间状态或 Session 生命周期 | [Core 代数](../../packages/core/src/spatial-layout.ts)、[重导出入口](../../packages/layout/src/index.ts) |
| `@agentmux/demand` | Demand／Goal 的 durable 文件事实、关联、决策、目标确认和结果接受的状态 | [包说明](../../packages/demand/README.md)、[Store](../../packages/demand/src/demand-store.ts)、[Goal 类型与规则](../../packages/demand/src/goals.ts) |

Core 通过 Provider 契约取得原生协议事实，通过 `CtxmuxRunAdapter` 取得通用 Run 事实。公共 API 使用 Core 定义的 Run 类型。包版本、平台、依赖与 artifact 身份见 [Core manifest](../../packages/core/package.json)、[Providers manifest](../../packages/providers/package.json) 和上表的 ctxmux 产物清单。具体分工见 [Provider 移植](../design/behavior/agent-capabilities-and-messaging.md#provider-能力对齐与移植边界)、[Session 恢复架构](agent-session-recovery.md)和[对话输入接线](conversation.md#输入与-mailbox)。

共享 UI 由 `ClientUiProvider` 接收显式平台适配器，注入剪贴板错误报告、overlay 目标、编辑器焦点登记及身份／图标呈现；文件打开、导航、图片 IO、发送／排队／中断与结构化回答沿组件 props 回到宿主。Desktop 的实际入口是 [`DesktopClientUiProvider`](../../apps/desktop/src/renderer/src/components/DesktopClientUiProvider.tsx) 和 [Renderer main](../../apps/desktop/src/renderer/src/main.tsx)。`client-ui` 不持有 Runtime client、Provider adapter、Session Store 或会话日志；Core 不依赖它、React 或 Electron，原事实 owner 与工作面焦点仍各归其层。

客户端的专题机制见[文件工作面](files-and-git.md#文件工作面的宿主组装)与[格式扩展](files-and-git.md#文件格式的扩展位置)、[UI 弹层](ui-layering.md)、[工作面模式](spatial-state.md#工作面模式与局部控件)和[品牌资源链](../../packages/client-ui/brand/README.md#app-icon-and-hero-projection)。

## 身份与位置分开

| 要定位的对象 | 身份表示及来源 | 不能代替什么 |
| --- | --- | --- |
| Agent 语义会话 | `agentSessionId`；[Session Registry](../../packages/core/src/agent-session-registry.ts) 解释 Core／Provider-native lookup | Run、原生会话 handle、Tab 或 Region |
| 一次执行 | `AgentMuxRunRef` 的 `runId`；[Runtime 类型](../../packages/core/src/types.ts) 与 ctxmux 事实 | AgentSession 或业务操作 ID |
| 展示位置 | Space／Zone／Tab／Region 与 display Workspace／Group；[空间 Control 类型](../../packages/core/src/space-control.ts) | Project／Workspace 资源身份或执行 cwd |
| 执行事实投影 | `AgentMuxRuntimeSubject`；[Runtime Projection](../../packages/core/src/runtime.ts) | Desktop View 或另一份 Session registry |
| 一次请求或业务操作 | JSON-RPC 的 `id` 关联一次输送；业务 `operationId` 标识可查询的操作；[公共 RPC 类型](../../packages/core/src/public-rpc.ts)、[wire 定义](../../packages/core/src/public-rpc-wire.ts) | Session／Run，也不自动证明副作用未发生或完成 |

完整空间定义和行为约束只在 [统一概念与空间寻址](../design/behavior/spaces-and-layout.md#统一概念与空间寻址)。Provider-native resume 可以保留 AgentSession 并创建新 Run；移动一个展示不改变原执行目录。恢复判定从 Core 的 [continuity](../../packages/core/src/agent-session-recovery/continuity-policy.ts) 与 Provider provenance 取得，不从 Tab 标题或终端文字猜身份。

## 当前执行与展示链路

```mermaid
flowchart LR
  Package["包消费者"] --> Core["AgentMuxClient"]
  CLI["amux CLI"] --> Service["共享 JSON-RPC 业务服务"]
  Service --> Host["独立 Host 领域 owners"]
  Service --> Main["Desktop 原生 handlers"]
  Host --> Core
  Renderer["Desktop Renderer"] --> Main
  Renderer --> SharedUI["client-ui 呈现 / 编辑"]
  Main --> Service
  Core --> Provider["Provider 原生协议适配"]
  Core --> Adapter["CtxmuxRunAdapter"]
  Adapter --> Runtime["ctxmux Run Runtime"]
```

[`agentmux.ts`](../../packages/core/src/agentmux.ts) 解析 CLI 后通过 `connectAgentMuxRpc` 调用共享 [`AgentMuxRpcService`](../../packages/core/src/public-rpc-service.ts)。图中的「共享 JSON-RPC 业务服务」由两个 [`AgentMuxControlServer`](../../packages/core/src/public-rpc-server.ts) 实例承载：

- 独立 [Host](../../apps/host/src/host.ts) 的实例监听 `control.sock`（`defaultAgentMuxControlSocketPath`，[runtime-paths.ts](../../packages/core/src/runtime-paths.ts)），接入 Core clients、可移植领域 owner 和事实观察入口。CLI 默认连接这个 socket，Core 也把它作为 `AGENTMUX_RPC_ENDPOINT` 注入托管 Agent。
- Desktop Main 在 [IPC 入口](../../apps/desktop/src/main/ipc.ts) 另起一个实例，监听 `control.sock.desktop`（`desktopBusinessSocketPath`，[desktop-host.ts](../../apps/desktop/src/main/desktop-host.ts)），提供原生宿主能力。

一次跨端调用中要区分两条路径。

1. **转发业务**　Host 未注入的 Desktop 原生方法（如工作面控制）经 Host 的 `forwardControl`／`forwardSubscription` 发往 Desktop socket，携带原调用者凭据。设备主体还需要只能认领一次的 forwarding 授权。
2. **认领授权**　[`receiveForwardedCall`](../../packages/core/src/rpc-forwarding.ts) 从接收方回到预设的 `forwardingPeer` 核对授权。Host 指向 `control.sock.desktop`，Main 指向 `control.sock`。这个回查地址不决定业务请求去向。

业务服务向各 owner 委托操作，不复制其事实。工作面操作经 [DesktopControlIpcBridge](../../apps/desktop/src/main/control-ipc-bridge.ts) 和 Renderer 的 [Control 接收入口](../../apps/desktop/src/renderer/src/lib/control-api.ts) 进入 [Store 的 `executeControl`](../../apps/desktop/src/renderer/src/store.ts)，空间判定复用 [Control helpers](../../apps/desktop/src/renderer/src/lib/control.ts)。

Agent 生命周期由 Host 的 Core owner 持有；Main 的 `RuntimeController` 沿原 Hosted client 调用公共 API。Browser 操作事实和订阅由准确 Browser 宿主消费共享的 [operation journal](../../packages/browser/src/browser-operation-journal.ts) 提供，Toolkit 能力由 [ToolkitOwner](../../apps/desktop/src/main/toolkit-owner.ts) 提供。Session lookup、角色绑定和消息编排归共享业务服务；CLI 不直接读写这些本地业务事实。独立 Host 不依赖 Main 提供内容与配置读取；真实焦点、窗口、Browser 等原生 owner 离线时明确局部不可用，服务存在不证明这些宿主能力已经就绪。

Browser 包按能力提供 package exports。Desktop 和无窗口宿主依赖公开的领域入口。Renderer／preload 通过 `@agentmux/browser/model` 读取 Browser 契约和结果描述，宿主通过 `page` 与 `operations` 组合原页面能力。无窗口宿主从包根入口启动。包内文件随拥有该职责的模块调整。

## Mote 的 Handson Thread

Host 的 [Mote Dialogue](../../apps/host/src/mote-dialogue.ts) 装配 [Handson](../../apps/host/src/mote-handson.ts)。同一操作 ID 保留原选择。产品范围见 [Handson 的项目关系与接续](../design/behavior/motes-and-coordination.md#handson-的项目关系与接续)。

- Mote 的 [DialogueStore](../../packages/core/src/mote/dialogue-store.ts) 先保存明确的 Project、显示 Group、操作及归属。Mote 列表与项目 Agent 的逆向入口读取同一索引。确认未受理的终态可按原 ID 查，项目 Thread 目录只列已受理关系。
- `agent.open` 负责原创建身份、首条输入及空间绑定。两侧导航指向回执中的同一个 AgentSession。观察或 Thread 关联失败时，原项目工作面仍能使用已确认的 Session。
- 只读检查只观察原创建身份已留存的事实。明确继续才保存尚未确认的关系。

## Automation

每个 Host 装配一个 [AutomationRuntime](../../packages/automation/src/runtime.ts)，为时间与事件来源安排唤醒，按实际争用的接收关系共用 Cadence 队列。来源各自维护到期索引、游标、授权、认领和回执，Core 仍决定一次输入的资格。关闭界面不停止后台调度。只读客户端可独立导入[协议](../../packages/automation/src/index.ts)，不会启动任务。

### 从输入到投递

| 边界 | 在哪里确定 | 下一步可以使用什么 |
| --- | --- | --- |
| 当前可编辑内容 | [Composer](../../packages/client-ui/src/components/AgentComposer.tsx) 处理已选引用和附件准备。[历史读取](../../packages/client-ui/src/lib/use-agent-input-history.ts)按需从同一来源取得筛选页与回溯页 | 发送与定时副本各自取得一次完整内容。查找和回溯不产生提交 |
| 创建或更新 | [Desktop 草稿存储](../../apps/desktop/src/renderer/src/lib/launcher-state.ts)按目标保管编辑内容和提交归属 | 表单只提交一次明确操作，返回后按[原归属](../design/behavior/persistence.md#已接纳的意图与原存储身份)结算。组件的挂载周期不能证明草稿未变 |
| 选定本次接收者 | [安排服务](../../apps/host/src/continuous-progress-loop-manager.ts)和[事件服务](../../apps/host/src/automation-hook-runner.ts)把各自的发生项交给[原 Thread](../../apps/host/src/mote-schedule-threads.ts) | 原业务关系决定当前接收者。实际 Session 和 Run 决定与人工输入的争用。让行只结束本次准备，原业务服务决定后续检查 |
| 提交与核对 | Host 先保留发生项的准确输入键，Core 核对输入条件并记录回执 | 交接后按原键查回执。目录、客户端和后来出现的执行者都不能补发。原键和投递 Run 的区别见[日程协议](../../packages/core/guides/modules/schedule.md) |

### 目录与工作面

[公共方法](../../packages/core/guides/modules/automation.md)包括 `automation.list` 和 `automation.batch.preview/apply/inspect`。CLI、SDK 和 Desktop 经 Core 核对原连接主体，调用 [Host 业务端口](../../apps/host/src/automation-workspace.ts)。一个请求只在一个 Host 上处理。按持久 Agent 列举时间规则时从对应索引读取。事件仍逐页读取订阅并筛选规则。日历记录和事件执行各自查最近回执，先按查询范围筛选，再沿订阅和原规则的索引跳过无关历史。预览保留原规则、动作和版本，不能授予权限。提交逐项核对原授权和当前持久 Agent，沿用源业务写入。原批次查询只读已持久化的进度。同一 Agent 的事件与持续推进使用同一争用队列，历史仍按原会话及规则寻址。创建、单项管理和历史继续走原日程、持续推进、事件和 Goal 协议。

[Desktop](../../apps/desktop/src/renderer/src/components/automation/AutomationOverview.tsx) 负责连接选择、原目标绑定和返回位置。会话标题和全局工具通过 [AutomationEntry](../../apps/desktop/src/renderer/src/components/automation/AutomationEntry.tsx) 按需打开管理窗。挂载成员由原会话通道提供控制能力。会话宿主给输入框传入可选的草稿操作，只有用户点击才读取文本副本。邮箱、编辑器和草稿存储均无需观察自动化状态。

[Host 目录](../../apps/host/src/automation-workspace.ts)只查订阅和规则所需的元数据，消息未读计算留给完整的 Context 查询。本页缺少会话标识的 Agent 事件按持久 Agent 去重读取原绑定，读不到仍返回原规则。[Desktop 身份投影](../../apps/desktop/src/renderer/src/components/automation/automation-agents.tsx)按原 Host 和会话标识匹配已加载的名称、首条输入标题或历史元数据。已知变更范围时只更新相关身份，工作区沿用 Focus 索引。名称和头像不参与投递、路由、授权和草稿键的计算。

团队日历在原 `automation.list` 请求中传可选的半开日期区间。Host 先按原权限、条件和游标选出一页，再用 [Core 时间投影](../../packages/core/src/schedule-calendar.ts) 计算本页发生项。结果只增加公开时间、修订及预测资格，不随目录返回私有指令。旧请求保持原形。Desktop 按连接和原规则引用区分同名项，保留日期区间与游标的对应关系。[团队日历](../../apps/desktop/src/renderer/src/components/automation/TeamCalendar.tsx)与 Mote 共用[日期网格](../../apps/desktop/src/renderer/src/components/CalendarGrid.tsx)，按可见民用时间区间切分紧凑重复项。目录、计数和日期筛选不新增持久化状态或调度计时器。

[共享展示组件](../../packages/client-ui/src/automation/index.ts)消费已授权的摘要、回调和批次控制器。全局目录与 Mote 的近期日程共用[日程行](../../packages/client-ui/src/components/ScheduleListItem.tsx)。调用方提供各自有权读取的标题、时间与操作。列表沿用目录分页，不按行请求正文，也不为各目标挂载日历。远端请求由 Main 核对原连接和 Runtime 身份，沿该 Runtime 的原实例调用。从列表查看单条远端日程时，和批次预览、提交、核对一样，均沿用原连接及 Runtime 身份。客户端不解释原触发策略。详见[全局和会话入口](../design/behavior/conversation-input.md#全局-automation-与会话安排)。

**Automation 持有时间规则和事件规则，各自只存自己的执行事实。** [设置目录](../settings-catalog.md#automation)和 [Mote 日历](../design/behavior/motes-and-coordination.md#mote-安排日历)是控制与阅读入口。Messages 管理收发与对话偏好。需要提交输入的时间安排从 Host 进入 Core 的输入事务，界面是否打开不参与准入。

| 事实 | 唯一写入方 | 读取路径 |
| --- | --- | --- |
| 时间安排、预计发生项和原输入回执 | [Host Automation](../../apps/host/src/automation-owner.ts) 编排定时工作，Core 确认输入 | `schedule` 的列表、规则与历史，日历按可见窗口读取 |
| 事件开关、观察位置和实际发生批次 | [AutomationHooks](../../apps/host/src/automation-hooks.ts) 与[事件记录](../../apps/host/src/automation-hook-journal.ts) | [Core 公共协议](../../packages/core/src/automation-hooks.ts) 的 `automation.hooks`、`automation.hook`、`automation.history`，设置、日历与 CLI 共用 |
| 人的来源、授权与各订阅的已阅位置 | [Human Context、AMUX 和 Mote Context](context/README.md) | 原 `context` 服务。Hook 只引用授权和已提交的位置 |

[Host 装配](../../apps/host/src/context/index.ts)保留两条独立路径。仅记录开关观察已确认的原心跳，按原 Home、订阅、日程与输入键记录未查阅的新内容。原记录不会创建执行规则。[可执行事件](../../apps/host/src/automation-hook-runner.ts)从本机已启用订阅的到期索引发起检查，无需主会话、心跳或打开日历。没有活动规则就停止轮询。每轮最多并行检查四个订阅，每个适配器页至多 50 项。下一页让出本轮，完整检查后通常间隔 15 秒，遇限流服从平台重试时间。来源无法确认时保留位置，向该规则报告问题。

[规则和批次](../../apps/host/src/automation-rules.ts)与授权共用原本机 Context 数据库。每份订阅只维护一个独立实时游标，首窗从启用时刻冻结。读取历史、补采、心跳同步和已阅均不推进它。实时页复用 Human Context 的版本归并。来源位置、去重、规则命中和日历发生项一起提交。只有当次原生检查可以产生候选。事件表只引用版本序号，投递前再核对当前版本，合并期间发生的修订或撤回不再计入输入。规则按订阅和事件类型唯一，修改沿修订号比较，重新启用从新边界观察。

[事件批次](../../apps/host/src/automation-rules.ts)在等待接收者时仍可能收到新事件。只有阶段和原到期时间都匹配，迟到的等待或重试结果才能改写期限。同一输入代次延长的合并窗口保持有效，换代前冻结的批次仍按原输入资格核对。重开旧库时，[ContextStore](../../apps/host/src/context/store.ts) 只修正能核对原订阅、未记录交接且准备期限符号异常的批次。恢复准备不授予投递资格。

[同一 Thread 服务](context/mote.md#自动化-thread-的身份和投递)按目标串行准备和准入。忙碌时同一规则保留一个可合并批次。准备阶段遇到重开，只恢复尚未进入提交的批次。在调用 Core 之前先将准确 Thread 和 Session 写入事件回执。此后即使进程或确认丢失，也只沿原操作读取回执。日历按[可见窗口](../../apps/desktop/src/renderer/src/lib/mote-calendar-hooks.ts)读汇总，详情页仅查询该页的原输入，原生结果缺失时保留已知投递事实。Provider 原生 Hook 仍归[Agent Hooks](../design/behavior/agent-hooks.md)。

Automation 的时间规则依赖 [`@agentmux/cadence`](../../packages/cadence/README.md)。包的[需求](../../packages/cadence/docs/requirements.md)和[技术设计](../../packages/cadence/docs/technical-design.md)定义通用合同。本节记录 AgentMux 的接入。

- **Core** 的 `ContinuousProgressScheduler` 调用 Cadence 评估安排时序。`schedule-calendar` 使用 Cadence 的固定间隔计算，并持有 AgentMux 的日历和时区规则。单次输入的准确 Run、续接证据和回执归 Core。 [调度适配](../../packages/core/src/continuous-progress-scheduler.ts) · [日历适配](../../packages/core/src/schedule-calendar.ts) · [输入事务](../../packages/core/src/prompt-submission.ts)
- **Host** 的 `createHostAutomation` 装配原持久安排与 Core 输入端口。`ContinuousProgressLoopManager` 从 AgentMux 目标映射 Cadence 的争用范围。Goal 核对原 Supervisor 和授权，Mote 分别接入 Thread 调度与驻留心跳。 [Host 装配](../../apps/host/src/automation-owner.ts) · [安排管理](../../apps/host/src/continuous-progress-loop-manager.ts) · [Goal 接入](../../apps/host/src/goal-loop-execution.ts) · [Mote Thread](../../apps/host/src/mote-schedule-threads.ts) · [Mote 驻留](../../apps/host/src/mote-presence.ts)
- **Automation 名称**由 [Host 目录](../../apps/host/src/automation-catalog.ts)根据公开信息提供，在筛选与分页前应用[已保存的名称](../../apps/host/src/automation-titles.ts)。Core 提供本机原会话的公开名称快照，并在调度索引中维护目标与类型内的序号。交接只标记受影响的分组，下次读取该组时统一重排。[默认标题](../../apps/host/src/automation-default-name.ts)由 Host 按同一页的名称快照生成。Core 校验原用户和请求回执，Host 在写队列内重新读取名称，在安排库事务内核对原规则、版本与旧名。仅在旧名依赖会话时校验名称快照是否仍有效。持续推进使用不变的循环 ID 找回保存值，创建标题仍由原安排保管。Desktop 在已加载的本机会话公开名称变化时重读本机目录，沿用 Host 的标题与搜索结果。
- [批量命名](../../apps/host/src/automation-naming.ts)复用原安排写者、公开名称快照和单项改名回执。按原规则键查询候选，写入时核实持久化版本与原对象。当前批量覆盖的操作关联与公开名称同事务变更。Desktop 按原连接拆分已确认项，[公共协议](../../packages/automation/README.md)核对各项引用、次序和操作身份。
- **安排修订**由 [Core 的修订选择](../../packages/core/src/continuous-progress-definition.ts)统一解释单次优先级、发布时刻和迁移前后的顺序。日历预览、派发与暂停恢复共用这些规则。CLI 与 RPC 客户端在发出正文更新前补齐默认单次范围。Host 在操作入队前绑定原发生项，持久化时复核时间和认领，重试按原请求摘要核对。查询历史只消费原回执。见[正文修订合同](../design/behavior/conversation-input.md#定时安排的诊断与正文修订)。
- **日程资源**由官方独立包和经 Host 配置的外部发布者提供。Core 负责声明校验、来源登记和定义摘要，Host 确认外部配置、限制并行读取并保管离线副本。执行使用已冻结的定义和原回执。 [官方资源包](../../packages/official-schedules/README.md) · [Core 注册](../../packages/core/src/agent-plugin.ts) · [Host 装载](../../apps/host/src/schedule-plugins.ts)
- **Desktop 日历讨论标签**复用 Renderer 的 Session 展示索引。索引记录呈现身份与位置，标签与原 Host、Provider、执行目录均读当前快照。发布者确认身份和位置未变的活动更新复用索引。多条安排引用同一准确执行目标时共享该次标签读取。成员变更后，索引由新快照按需建立。 [Renderer Session 展示索引](../../apps/desktop/src/renderer/src/lib/session-presentation.ts)
- **安排保存**由原 Host 的 SQLite Store 提交当前变更的安排或相关一批安排。单次特例与原操作回执在同一事务保存，按原操作身份独立读取。替换格式时沿原逻辑路径持有唯一写资格，成果库继续单独保存。Core 负责复用重复计算，Renderer 只投影可见范围。准备、原输入确认和产品结果有各自的持久 owner。 [Host Store](../../apps/host/src/continuous-progress-loop-store.ts)
- **安排读取**由 Host 复核原读取范围，通过 Core 调度器的范围索引沿保存顺序续页，只物化本页记录。Desktop 持有当前可见窗口的历史摘要，并按已变更的安排更新时间格。 [Host 安排读取](../../apps/host/src/continuous-progress-loop-manager.ts) · [日历历史摘要](../../apps/desktop/src/renderer/src/lib/mote-calendar-receipts.ts)

产品目标身份与执行凭据分属两条关系。Core 负责确认一个持久 Agent 与其当前接收 Session 的归属；Host 的安排保存 Agent 目标和授权，并在准备本轮时读取这段关系。Core 的派发与历史回执继续使用准确的 Session、Run 和输入键。具体约束见[Automation 目标与单次投递](../design/behavior/conversation-input.md#automation-目标与单次投递)。

本地普通 Progress 和普通 Schedule 的 Thread 路径保存 `targetAgentId`。换接收者时分三处核对。

| 对象 | 判定 |
| --- | --- |
| [Agent 归属](../../packages/core/src/agent-session-store.ts) | Core 在同一事务中核对原执行范围与后继创建回执，再更新当前 Session，保留历史绑定。 |
| [Thread 发生项](../../apps/host/src/mote-schedule-threads.ts) | Host 只为未派发轮次解析新接收者。已持久投递仍按原操作键检查。 |
| [Host 安排管理](../../apps/host/src/continuous-progress-loop-manager.ts) | 原子转移在同一 SQLite 事务改写安排归属并保存交接回执，保留安排 ID 和历史。按原回执区分已提交、确认未提交与未知。确认未提交即释放相应写入限制。 |

使用旧直接 Session 输入且支持迁移的 Schedule 须先沿现有入口转到 Thread。直接 Check-in 保留原会话衔接。跨 Host 或执行目录的 Automation 转移暂不支持。

Agent 范围读取使用 Core 的 Session 反查来确认当前 Agent。Host 在既有安排索引中按 Agent 归属选取相符记录，结果用 `agentScope` 给出原 owner 确认的 Agent 和精确查询地址。普通 Progress 的原操作回查只在这个范围内点读持久记录。已有旧直接安排可按原 Session 查询。旧版普通本地 Progress 和 Thread 在准备下一次尚未认领的检查时，沿原安排确认并保存 Agent 归属。Progress 的执行地址未变化时保留原输入代次。管理普通安排时沿当前 Agent 重新核对准确接收者，Mote 角色与 Goal 权限继续沿各自的原 owner。实际派发的 Session／Run 与单轮回执独立保留。 [公共回执](../../packages/core/src/public-rpc-schedules.ts) · [Host Agent 接线](../../apps/host/src/automation-owner.ts)

[正式接手](spatial-state.md#derive-的交接步骤)通过同一 Host 安排管理入口核对接收者。新建或已有 Agent 的接手操作读到原 Host 的已提交转移回执时，Host 用本次待确认的记录更新调度索引并释放写保护。该核对不写安排或空间图，也不补发关闭请求。转移结果未知期间，旧创建重试从原 Host 点读持久记录，接收 Agent 的待转入范围防止创建第二条普通持续推进。 [Derive 与 Host 调用链](../../apps/desktop/test/takeover-flow-main.test.tsx)

实际消费验证从 [Host 调度与恢复](../../apps/host/test/vitest.automation-targets.config.mts) 进入。

## Goal 工作流

独立 Host 在 `createHostGoals` 装配规划、派工和评审输入，`@agentmux/demand` 持有目标、计划与 Ticket 的事实。工作流沿 [Goal 计划与 Ticket](../design/behavior/goal-plans-and-tickets.md#工作流模板与计划修订指引) 的原身份、授权和回执推进。见 [Host 组装](../../apps/host/src/goals.ts)与 [DemandStore](../../packages/demand/src/demand-store.ts)。

- **配置与规划**。Desktop 的 Workflows 子菜单和公开设置命令经 `ConfigOwner` 写入同一 `goals.workflow`。Host 从保存的配置读模板，在创建规划请求时保存对应指引。Supervisor 通过 `goal.plan.revise` 保存实际计划。见 [设置页贡献](../../apps/desktop/src/renderer/src/components/settings/modules/goals.tsx)、[公开设置注册](../../apps/desktop/src/main/settings/modules/goals.ts)、[Host 配置读取](../../apps/host/src/goal-workflow-settings.ts)与[规划请求](../../apps/host/src/goal-patrol-owner.ts)。
- **持续推进与派工**。启用派工预算时，持续推进的输入给出该轮 `workflowLoopId`。派工请求在 `intent.workflowLoopId` 引用此轮时，Host 核对原 Goal、Host、Session、Run 和 alignment revision。DemandStore 在准备新尝试的同一写事务中根据原 Ticket 记录计入额度，并允许回读已准备的原操作。见 [Host 组装](../../apps/host/src/goals.ts)与 [派工准备](../../packages/demand/src/demand-store.ts)。
- **独立复核与接续**。`goal.collect` 存下交付时，DemandStore 为符合条件的交付保存带交付哈希和准确评审者的 `workflowReview`。Host 以同一操作准备 Core FutureIntent，核对评审者的准确 Run 和输入条件后认领投递。`goal.delegations` 返回此操作的投递状态，`goal.plan.review` 记录评审结论。后继就绪读取节点签名完成回执，人的结果接受走 `goal.accept`。见 [评审投递](../../apps/host/src/goal-workflow-review.ts)、[委派入口](../../apps/host/src/goal-delegation-owner.ts)与[交付及接续合同](../design/behavior/goal-plans-and-tickets.md#交付核验与自动接续)。

## 持久事实与观察投影

| 事实 | 持有与恢复入口 |
| --- | --- |
| 通用 Run 及其字节、生命周期 | ctxmux；Core 经 `CtxmuxRunAdapter` 核对身份并消费 |
| AgentSession、原生 handle、当前 Run 关联与 Timeline | [Core Session Store](../../packages/core/src/agent-session-store.ts)；默认目录由 [runtime-paths.ts](../../packages/core/src/runtime-paths.ts) 决定，Desktop 注入 [userData Store 路径](../../apps/desktop/src/main/agent-session-store-path.ts) |
| Desktop 宿主配置、全局 Executor 模板与 Workspace 配置 | [ConfigOwner](../../apps/desktop/src/main/config-owner.ts) 串行提交，[ConfigStore](../../apps/desktop/src/main/config-store.ts) 保存；未确认保存先在同队列读原文件，经[原 Runtime 配置接缝](../../apps/desktop/src/main/runtime-config-transaction.ts)准备／验证、确认准确文件及父目录后提交并发布实际值，随后合入新 edit；读回不再 save 或重放 Toolkit 准备 |
| 执行 Host 的 Executor 注册与命令可用性 | [Core Executor owner](../../packages/core/src/executor-owner.ts) 持有 Host 注册。[Host 启动入口](../../apps/host/src/index.ts)为 Core 提供环境准备，[`listHostExecutors`](../../packages/core/src/client.ts) 在需要探测时调用它。命令可用性是本次执行环境的观察结果，模板、注册、当前探测与 Run 所用命令分别表达。见[配置生效与可用性刷新](../design/behavior/settings-and-observation.md#分区资源与配置生效) |
| Tab／Region／布局及展示偏好 | [Core Spatial owner](../../packages/core/src/spatial-state.ts) 持有身份与布局；Renderer Store 的 `initialize` / `projectPersistedWorkbench` / `restorePersistedWorkbench` 读取并投影，偏好和草稿归 client |
| Goal／Demand 内容与确认记录 | [Demand Store](../../packages/demand/src/demand-store.ts)；宿主提供明确 root，读取失败不替换成空 Store |
| Note 正文与稳定块／引用 | 原 Files owner 的 `.recall.md`；共享 [Markdown codec](../../packages/client-ui/src/note/note-markdown.ts) 供 Desktop／Mobile 编辑和读取、Host 处理同一格式，写入与 CAS 仍归原 Files owner；Core [轻量格式入口](../../packages/core/src/note-format.ts) 只解释身份头 |
| Notebook 目录、关注、操作轨迹、块归因与历史 | 原 [NotebookStore](../../packages/core/src/notebook-store.ts)／[本地文件后端](../../packages/core/src/notebook-files.ts)；[NotesStorage](../../packages/core/src/notes-storage.ts) 持有目录搬迁与显式转换 journal；[Desktop Main 的 NotesStorageOwner](../../apps/desktop/src/main/notes-storage-owner.ts) 组织原资源确认。文件组织见 [Note Markdown](../specs/note-markdown.md#元数据与公共消费) |

Note 的内存编辑树不另行存为正文。共享的原 NoteFileWriter 在 Files CAS 成功后将可信 actor 的块归因绑定到同一正文 revision；
元数据失败保留已写结果，正文读取失败和归因未确认分别表达。Graph 与搜索从正文派生，普通图观察不加载块作者历史。
具体格式、转换与草稿保全见 [Note Markdown 与元数据](../specs/note-markdown.md)。

通用 Core 的默认目录策略和 Desktop 的宿主目录策略是不同接入上下文，不能把一种路径套给所有消费者。布局记录先恢复，再核对其引用的执行事实；Core snapshot、展示位置和保存回执不互相代签。要求归 [工作面恢复与终端阅读](../../AGENTS.md#工作面恢复与终端阅读)，终端机制另见 [Terminal Runtime](terminal-runtime.md)。

Session Store 的事务、持久边界与确认见[持久 Session 与保存确认](agent-session-recovery.md#持久-session-与保存确认)。Desktop 单个 Session 的历史观察失败沿原 Host／Session／Run 投影，已确认的成员和 Run 继续可用，见 [Timeline 快照与观察失败](conversation.md#session-timeline-的快照与观察失败)。

## 当前接入边界

对象优先 CLI 与共享 JSON-RPC 服务共用业务入口。默认 Unix socket、HTTP／SSE、SSH、Tailcat 和 Relay 的接入条件见[公共能力的服务传输](../specs/public-capabilities.md#服务传输与接入层)。

Runtime 语义服务由 Core 的 [Headless owner](../../packages/core/src/headless-runtime.ts) 组合唯一 `AgentMuxClient`、durable Session Store 与 [Hosted Runtime service](../../packages/core/src/hosted-runtime-service.ts)。宿主服务组合该 owner 及自己的私网、设备和 Desktop ports；不会再建立另一套 Agent 语义 Runtime。

[`connectHostedAgentMux`](../../packages/core/src/hosted-client.ts) 是公共 RPC 的唯一通用类型化 Runtime client。[`connectSshAgentMux`](../../packages/core/src/runtime-client.ts) 只负责组合系统 SSH 传输与同一 Hosted client。Desktop 的 [Host connector](../../apps/desktop/src/main/desktop-host.ts) 连接语义 owner；原生工作面、文件格式工具与 Git 继续归 Desktop，可移植内容消费同一 Host owner。客户端的最后观察、durable Runtime 身份、当前 owner 进程代次与 ctxmux 身份分别保留；缓存不成为授权或当前运行事实。

Hosted consumer 可按[接口合同](../specs/public-capabilities.md#hosted-session-摘要投影)选择完整 Session 或摘要投影。准确 Session 读取仍由原 owner 提供。

[原生历史和时间线](../../packages/core/src/hosted-history-reader.ts)可借用设备已授权的同一连接和 Runtime 实例，沿现有 `runtime.invoke` 与 `runtime.history-watch` 读取。来源目录、时间线和原生页保留原 Store 命名空间。结束借用只释放该调用方的观察。

SSH 公共服务连接与远端 shell／文件能力是不同能力。[`SshExecutionHost`](../../packages/core/src/execution-host.ts) 不持有 Agent 生命周期；Core 远程管理连接的是远端 AgentMux owner，由它消费当地 ctxmux。此实现不声称 ctxmux 具有独立 Remote Runtime 协议。源码、编译、安装包和当前连接能力仍分别核对；来源不可用保持未知，恢复行为唯一见[联邦 Runtime 与远端恢复边界](../design/behavior/session-recovery.md#联邦-runtime-与远端恢复边界)。

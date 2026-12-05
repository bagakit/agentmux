# AgentMux Desktop 交互设计合同

要判断一项操作能否执行、影响哪个对象、失败后怎样恢复，请查下列行为专题。控件、版式与密度见[呈现合同](agentmux-surface-density.md)。专题定义产品要求，当前实现与验收证据须分别核对。

[文档导航](../README.md) · [共同原则与职责边界](behavior/shared-rules.md) · [多层注意力的设计依据](multi-layer-attention.md)

## 按主题阅读

[工作面与恢复](#工作面与恢复) · [协作与目标](#协作与目标) · [对话与消息](#对话与消息) · [工具与知识](#工具与知识) · [设备与连接](#设备与连接)

### 工作面与恢复

| 要做什么 | 行为专题 |
| --- | --- |
| 在 Mote、Work、Know 之间导航，定位对象或调整分屏 | [空间模型](behavior/spaces-and-layout.md#空间模型) · [概念与寻址](behavior/spaces-and-layout.md#统一概念与空间寻址) · [Tab Group 与分屏](behavior/spaces-and-layout.md#tab-group-与分屏布局) |
| 在同一项目按话题或工作树找回工作，复用已有资料 | [项目工作面设计方案](behavior/project-workspaces.md) · [直接使用项目目录与 Markdown](behavior/knowledge-workflows.md#直接使用项目目录与-markdown) |
| 选择启动环境与工具，保留草稿、委托创建 Mote 或继续会话 | [Launcher 工作起点](behavior/workface-launcher.md) |
| 关闭一个 Region 或 Tab，判断会否丢弃编辑、停止进程 | [准备关闭与核对原操作](behavior/session-recovery.md#准备关闭与核对原操作) · [最后一个 View](behavior/session-recovery.md#关闭最后一个-view) · [停止结果未确认](behavior/session-recovery.md#stop-未确认与重试) |
| 只把已有 Agent 展示移到其他工作区 | [移动投影](behavior/session-recovery.md#移动投影)。执行目录仍归原会话 |
| 重开工作面，判断该接回进程、继续原生会话还是等待核实 | [Session、Run 与 View](behavior/session-recovery.md#sessionrun-与-view) · [Durable Runtime 健康](behavior/session-recovery.md#durable-runtime-健康) · [冷启动按需恢复](behavior/session-recovery.md#冷启动按需恢复p0-末位) |
| 更新时判断能否中断任务、如何核实保全 | [停机确认](behavior/session-recovery.md#何时可以停机) · [原工作面验收](behavior/session-recovery.md#原工作面验收) |
| 确认数据由谁保存、何时写入、如何跨进程恢复 | [用户数据与本地持久化](behavior/persistence.md) |
| 配置资源、通知与 Toolkit，查看运行状态 | [设置与观测](behavior/settings-and-observation.md) · [资源归属与按需采样](behavior/settings-and-observation.md#资源归属与按需采样) |
| 追踪不同模块间的证据、采样范围与错误码 | [诊断证据](diagnostic-evidence.md) |

### 协作与目标

| 要做什么 | 行为专题 |
| --- | --- |
| 找到需要处理的工作，回看项目泳道与时间音轨 | [Focus 执行上下文](behavior/focus-context.md) |
| 在空间地图中查看通信关系，保持阅读位置 | [Focus Map](behavior/collaboration-map.md) |
| 持久 Mote、PMO、快捷面、日历与协调 | [Mote 与 PMO 协调](behavior/motes-and-coordination.md) · [Mote 安排日历](behavior/motes-and-coordination.md#mote-安排日历) |
| 伙伴的创建、Topic 晋升和普通 Agent Promotion | [伙伴从哪里来](behavior/companions-from-work.md) · [Mote 归档与恢复](behavior/motes-and-coordination.md#mote-归档与恢复) · [Takeover 的流转性质](behavior/session-recovery.md#takeover-的流转性质与派生关系) |
| 定义和确认目标，接受结果 | [Goals](behavior/goals.md) |
| 拆解计划，认领节点，交付与评审 | [Goal 计划与 Ticket](behavior/goal-plans-and-tickets.md) |
| 委派、持续推进与巡查 | [Goal 执行与监督](behavior/goal-execution-and-supervision.md) |

### 对话与消息

| 要做什么 | 行为专题 |
| --- | --- |
| 阅读当前消息、历史、过程与资源，回复或验收对话 | [对话视图](behavior/conversation-mode.md) |
| 编辑草稿，管理待发队列、邮箱与持续推进 | [Composer 与 Message Tools](behavior/conversation-input.md) · [审批与问题由谁回答](behavior/terminal-reading.md#审批与问题由谁回答) |
| 核对 Provider 能力、语义身份、注入上下文与命名，判断能否输入 | [Agent 能力](behavior/agent-capabilities-and-messaging.md) · [输入环境](behavior/agent-capabilities-and-messaging.md#输入环境判定与复用边界) |
| 用一个或多个 Agent 的上下文派生任务，选择新建或已有的接手者 | [Derive](behavior/agent-capabilities-and-messaging.md#agent-派生动作) · [Agent 目录](behavior/agent-capabilities-and-messaging.md#agent-目录与操作资格) · [Take over](behavior/session-recovery.md#接手原会话的工作) |
| 隔离 Hook 配置，管理运行器生命周期 | [Agent Hook 与各 Provider 的取舍](behavior/agent-hooks.md) |
| 发现 Agent、启动协作 Agent、广播消息、核对双向事件与投递 | [A2A 协作与可观测性](behavior/a2a-collaboration.md) |
| 核对内置 Prompt 的来源、发送端与设置中的协议参考 | [AMUX 协议与内置 Prompt](behavior/amux-protocols.md) |
| 查阅信封、业务标记、内容分享与对象链接的格式 | [amux 格式协议](../specs/amux-protocol.md) |
| 接入外部聊天，管理身份、群成员、托管 Host、凭据与双向交付 | [共同对话语义](behavior/conversation-mode.md#共同对话协议与外部交流入口) · [外部渠道与群聊](behavior/conversation-channels.md) · [群状态与恢复](behavior/conversation-channels.md#群状态诊断与恢复) |

### 工具与知识

| 要做什么 | 行为专题 |
| --- | --- |
| 连续回读终端历史，核对有序字节、尺寸与成本 | [Terminal 阅读](behavior/terminal-reading.md) |
| 浏览页面、执行自动化、交接控制权与批准操作 | [Browser 工作面](behavior/browser-workface.md) · [人工接管与回放](behavior/browser-workface.md#操作记录人工接管与回放) |
| 持久托管交互页面，选择路径、隔离或注入模式，等待人工响应 | [Capsule 与 HITL](behavior/local-page-hosting.md) |
| 编辑与保存文件，管理格式、worktree 和 Git 操作 | [文件与 Git](behavior/files-and-git.md) |
| 标注系统或 Browser 截图，保存原稿、导出 PNG、贴图或录制系统选区 GIF | [截图、长截图与录制](behavior/capture-and-recording.md) |
| 从浏览研究中收集成果，送入 Recall 或 Topic | [Survey 工作流](behavior/knowledge-workflows.md#survey临时-zone-工作面与知识入口) |
| 管理 Notebook、页面与知识块，设置或迁移笔记目录 | [Recall](behavior/knowledge-workflows.md#recallnotebook-与块知识) · [笔记目录](behavior/knowledge-workflows.md#笔记目录设置与搬迁) |
| 与 Agent 同时编辑 Note，处理并发与历史回滚 | [Note 协同编辑](behavior/knowledge-workflows.md#note-中-agent-与人的协同编辑) |
| 按主题组织讨论、积累知识，通过公共接口修订、转分类或承接 | [Topics 知识库](behavior/spaces-and-layout.md#topics-知识库的层级与沉淀) · [Topics 公共接入与回执](behavior/public-control.md#topics-知识库的公共接入) |
| 提炼 Agent 工作经验，经用户确认后交给 Mote 或 Topic | [工作经验的转正](behavior/knowledge-workflows.md#agent-工作经验的转正) |

### 设备与连接

| 要做什么 | 行为专题 |
| --- | --- |
| 通过 CLI 和公共服务操作原对象，跨客户端核对结果 | [公共控制与跨客户端接入](behavior/public-control.md) |
| 操作系统应用、窗口、剪贴板、辅助功能与键鼠 | [AgentMux 原生层](behavior/native-desktop.md) |
| 发布节点，经网关或多跳路径连接 Host | [Mesh 网络与接入](behavior/mesh.md) |
| 远程工作，核验来源、观察运行状态、维护 Agent 或同步应用授权 | [Remote 管理](behavior/remote-management.md) · [应用授权同步](behavior/remote-application-access.md) |
| 连接手机、授权设备，在手机上导航、阅读终端、收发附件或更新网页 | [Relay 连接](behavior/public-control.md#手机版-relay-连接) · [手机客户端](behavior/mobile-client.md) · [手机呈现](presentation/mobile-client.md) · [与桌面端的差异](agentmux-mobile-alignment.md) |

## 更新与保全

查实现请从[架构与调用链](../README.md#架构与调用链)进入。修改行为要求时，在对应专题[核对来源、合并约束并检查引用](../guides/document-truth-and-maintenance.md#完成一次文档修改)。

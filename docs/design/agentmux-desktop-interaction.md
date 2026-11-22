# AgentMux Desktop 交互设计合同

本页是交互与行为约束的 canonical 入口，正文按稳定对象与读者问题组织。视觉、密度与控件语言归视觉合同；这里不复制专题正文。

已确认约束、当前实现、历史证据与待确认方案分别表达；专题正文定义要求，不自动证明实现或产品运行已经验收。

[文档导航](../README.md) · [文档事实与维护规范](../guides/document-truth-and-maintenance.md) · [视觉与密度合同](agentmux-surface-density.md)

手机的导航、对象、对话、附件、终端阅读与网页更新行为见[手机客户端](behavior/mobile-client.md)；设备接入、Relay 连接与授权见[手机版 Relay 连接](behavior/public-control.md#手机版-relay-连接)；手机界面呈现见[手机客户端的呈现](presentation/mobile-client.md)。手机复用哪些专题及其差异见 [Mobile 对齐索引](agentmux-mobile-alignment.md)。

## 按主题阅读

| 读者问题 | 唯一正文 |
| --- | --- |
| 多层注意力的分层依据、边界与验证（不定义新约束） | [多层注意力](multi-layer-attention.md) |
| 全局原则、保护边界及文档归属 | [共同原则、设计事实与 Owner](behavior/shared-rules.md) |
| Mote／Work／Know 产品分组、空间模型及 Space 入口、实体寻址与导航布局 | [空间、导航与工作面](behavior/spaces-and-layout.md#空间模型) |
| Launcher 的环境、工具开合、草稿、Mote 创建委托与 Resume | [Launcher 工作起点](behavior/workface-launcher.md) |
| Recall 的 Notebook、页面、块知识与可设置笔记目录 | [Recall 与笔记目录](behavior/knowledge-workflows.md#recallnotebook-与块知识) |
| Note 中 Agent 与人的协同编辑、并发与历史回滚 | [Note 协同编辑](behavior/knowledge-workflows.md#note-中-agent-与人的协同编辑) |
| Survey 的浏览探索与向 Recall／Topic 输送成果 | [Survey 工作流](behavior/knowledge-workflows.md#survey临时-zone-工作面与知识入口) |
| Agent 工作经验提炼、用户确认与向 Mote／Topic 交付学习 | [Agent 工作经验的转正](behavior/knowledge-workflows.md#agent-工作经验的转正) |
| Topics 的分类、主题、讨论、知识沉淀与本地承接 | [Topics 知识库的层级与沉淀](behavior/spaces-and-layout.md#topics-知识库的层级与沉淀) |
| 持久 Mote、PMO、快捷面、日历与协调 | [Mote 与 PMO 协调](behavior/motes-and-coordination.md) · [Mote 安排日历](behavior/motes-and-coordination.md#mote-安排日历) |
| 伙伴的创建、Topic 晋升和普通 Agent Promotion | [伙伴从哪里来](behavior/companions-from-work.md) · [Mote 归档与恢复](behavior/motes-and-coordination.md#mote-归档与恢复) · [Takeover 的流转性质](behavior/session-recovery.md#takeover-的流转性质与派生关系) |
| 目标定义、目标确认与结果接受 | [Goals](behavior/goals.md) |
| 目标计划、节点认领、交付与评审 | [Goal 计划与 Ticket](behavior/goal-plans-and-tickets.md) |
| Goal 执行、委派、持续推进与巡查 | [Goal 执行与监督](behavior/goal-execution-and-supervision.md) |
| 执行焦点、项目泳道、历史与时间音轨 | [Focus 执行上下文](behavior/focus-context.md) |
| Map 的用途、空间地形、通信邻域与稳定阅读 | [Focus Map](behavior/collaboration-map.md) |
| Session/Run/View、健康能力、重启和启动事实 | [Session、恢复与启动交付](behavior/session-recovery.md) |
| 用户数据分类、唯一持久来源、保存确认与跨进程恢复 | [用户数据与本地持久化](behavior/persistence.md) |
| 对话视图目标、当前与历史阅读、消息／过程／资源、答复及产品验收 | [对话视图 PRD](behavior/conversation-mode.md) |
| Composer、Message Tools、草稿、队列、邮箱与持续推进 | [输入与邮箱](behavior/conversation-input.md) |
| 交互模式与外部群聊的共同语义、状态与投递边界 | [共同对话协议与外部交流入口](behavior/conversation-mode.md#共同对话协议与外部交流入口) |
| 外部聊天平台的绑定身份、群入口与成员访问、双向交付、托管 Host 与凭据 | [外部对话渠道与群聊连接](behavior/conversation-channels.md) |
| Provider 能力、语义身份、注入上下文、命名与输入环境 | [Provider、身份与输入能力](behavior/agent-capabilities-and-messaging.md) |
| Agent Hook 的用途、配置隔离、运行器生命周期与各 Provider 取舍 | [Agent Hook](behavior/agent-hooks.md) |
| A2A 发现、广播、双向事件、spawn、消息投递与协作责任 | [A2A 协作与可观测性](behavior/a2a-collaboration.md) |
| amux 可读信封、业务标记、内容分享与对象链接的格式 | [amux 格式协议](../specs/amux-protocol.md) |
| ordered bytes、连续历史阅读、几何和相关成本 | [Terminal、历史与成本](behavior/terminal-reading.md) |
| 协议、导航、自动化、控制交接与批准 | [Browser 工作面](behavior/browser-workface.md) |
| 持久交互页面、全托管／路径、隔离／注入模式及 HITL | [持久交互页面 PRD](behavior/local-page-hosting.md) |
| 真实文件、格式、保存、worktree 与 Git 操作 | [文件、编辑与 Git](behavior/files-and-git.md) |
| 配置入口、状态、通知、资源与 Toolkit | [设置、状态与观测](behavior/settings-and-observation.md) |
| 系统／Browser 截图、共享标注、原稿、PNG／贴图、GIF 与滚动截图 | [截图与录制](behavior/capture-and-recording.md) |
| 系统应用／窗口、剪贴板、辅助功能与键鼠操作 | [AgentMux 原生层](behavior/native-desktop.md) |
| 网络域、节点发布、主动接入、网关、拓扑、多跳路径和 Host 连接 | [Mesh 网络与接入](behavior/mesh.md) |
| 远程工作、远程 Agent 能力方向、运行观察、来源核验与维护；应用账户授权同步 | [Remote 管理 PRD](behavior/remote-management.md) · [Remote 应用授权同步](behavior/remote-application-access.md) |
| 跨模块诊断接入、证据关联、历史/采样边界与错误码 | [Diagnostic Evidence 设计](diagnostic-evidence.md) |
| 对象优先 CLI、公共服务、自操作和跨客户端合同 | [公共控制与跨客户端接入](behavior/public-control.md) |
| Topics CUI 的准确目标、内容修订、转分类与承接回执 | [Topics 知识库的公共接入](behavior/public-control.md#topics-知识库的公共接入) |
| 约束背后的当前源码机制（不是设计合同） | [终端交互分层](../architecture/terminal-interaction-layers.md) · [Terminal 外观](../architecture/terminal-appearance.md) · [对话阅读链](../architecture/conversation.md#desktop-阅读链) · [Note 编辑](../architecture/note-editing.md) · [文件与 Git](../architecture/files-and-git.md) · [原生层机制](../architecture/native-desktop.md)；其余见[文档导航](../README.md#按改动定位规则) |

## 更新与保全

新约束原位合入所属专题，同一事实只定义一次，其他正文链接到 owner。入口只维护主题导航，不按日期、Task 或聊天轮次追加完整需求。修改步骤与检查见[完成一次文档修改](../guides/document-truth-and-maintenance.md#完成一次文档修改)，过程资料的留存边界见[过程目录](../process-directories.md)。

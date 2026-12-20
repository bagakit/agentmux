# 空间、导航与工作面

本文定义产品分组、空间实体、展示绑定、导航选择与布局操作。先读产品分组与空间模型，再按导航、对象和工作面操作定位规则；已确认约束定义必须成立的结果，不代表当前实现通过验收。当前机制与源码来源见[空间状态与导航机制](../../architecture/spatial-state.md)，视觉只见[同主题呈现](../presentation/spaces-and-layout.md)。

[返回交互合同](../agentmux-desktop-interaction.md)

| 产品分组 | 面向用户的入口 | 职责与正文 |
| --- | --- | --- |
| **Mote** | 独立协调快捷面与持久 Mote 对象 | 人格与协调沿[Mote 合同](motes-and-coordination.md)；Mote 本体可基于 Space，快捷面有自己的选择。 |
| **Work** | **Space、Focus、Goals** | 工作现场、执行关注与目标闭环；Goal 的持久实体仍为 Demand，见[Goals 合同](goals.md)。 |
| **Know** | **Survey、Recall** | 浏览探索与知识积累；两工作面分别保留导航选择，具体流程见[知识工作流](knowledge-workflows.md)。 |

分组用于表达产品职责，不重新分配实体或内容归属；Mote、Category、Topic 的原工作面仍可在 Space 视图中加载，具体范围沿[实体与展示绑定](#zonetabsregions-的实体与展示绑定)。Settings 是配置动作，沿[设置合同](settings-and-observation.md)，不新增导航上下文。分组与共享空间底座、导航同步范围是不同问题，后者只由[导航上下文](#worksurveyrecall-与-mote-的导航上下文)定义。

**阅读顺序**

- [空间模型与实体绑定](#空间模型与实体绑定)：模型、词典、准确位置、共同框架与资源边界。　[概念词典](#统一概念与空间寻址) · [资源目录](#project-与-workspace)
- [导航上下文与入口](#导航上下文与入口)：Work 的共享选择，以及 Survey、Recall、Mote 面板的独立选择。
- [Space 对象与知识组织](#space-对象与知识组织)：Folder、Mote、Category／Topic 的映射、创建、成员、拓扑与注意力。　[项目树](#folder-与项目树) · [Topic 导航](#topic-导航与成员范围) · [知识沉淀](#topics-知识库的层级与沉淀) · [跨设备](#跨设备关联项目组)
- [Tab Group 与分屏布局](#tab-group-与分屏布局)：完整工作面、展示组织、分屏、保活与关闭。　[分屏](#tabtab-group-与-region) · [打开位置](#开启工作面的意图与落点) · [独立窗口](#工作面的独立窗口) · [关闭](#agent-region-关闭与身份入口)
- [导航操作与可读性](#导航操作与可读性)：名称、路径、公共空间操作与控件交互。
- [具体工作流](#具体工作流)：Survey／Recall 的浏览与知识流程，以及 Launcher 的工作起点。

## 空间模型与实体绑定

### 空间模型

**空间模型（Spatial Model）** 是 AgentMux 用于组织、寻址、组合和复用工作面的持久实体与关系模型。其核心实体为 **Space、Zone、Tab、Region**；模型同时描述实体组成、空间绑定、展示位置及持久布局，具体实体身份与操作边界由下文[概念词典](#统一概念与空间寻址)和[实体与展示绑定](#zonetabsregions-的实体与展示绑定)定义。

对外寻址按 Space／Zone／Tab／Region 表达；这些层级之间的绑定和组成关系按原合同成立，不能把全部关系简化为单父目录树。Tab Group 负责组织 Tabs 的展示及其分割树，属于模型的展示组织关系，不改变四级公开对象层级；准确展示位置仍保留 display Workspace／Group 引用，见[Tab Group 与 Region](#tabtab-group-与-region)。

这套模型由 Core 持有稳定身份、拓扑、布局与全部绑定，独立于图形客户端。Work、Survey、Recall 与 Mote 面板复用同一模型；各自导航选择的共享或隔离沿[导航上下文](#worksurveyrecall-与-mote-的导航上下文)，不因共用模型而合并当前选择。AgentSession／Run、资源 Host／Workspace 与执行 cwd 仍沿原 owner，空间展示不改变执行身份或目录。

整体体系称**空间模型**；**Space** 是其中的具体实体；**Space 入口**是 Work 下查看和操作这些对象的主视图，其完整定义见[Space 入口与实体的关系](#space-入口与实体的关系)。**空间图**是模型中实体、关系和布局的持久数据表示，当前实现与来源见[空间状态与导航机制](../../architecture/spatial-state.md)；增加整体定义不创建新的实体、注册表或存储 owner。

```mermaid
flowchart LR
  S["Space 实体<br/>Folder · Mote · Category"] -->|"空间绑定，可多处"| Z["Zone 实体<br/>目录工作区 · Topic · Home"]
  Z -->|"组成"| T["Tab：完整工作面"]
  T -->|"布局叶位置"| R["Region：Agent · Terminal · 文件 · Browser · Launcher"]
  G["Tab Group<br/>展示分组与分割树"] -->|"Tab 展示绑定"| T
  N["导航上下文<br/>Work · Survey · Recall · Mote 面板"] -.->|"选择准确对象与位置"| S
  N -.->|"加载 Zone／Tab／Region"| R
  R -.->|"可选 Session 引用，多位置展示"| A["AgentSession：语义执行身份"]
  A -->|"当前 Run 绑定"| U["Run：进程 · PTY · 字节"]
```

图中的关系须沿[实体与展示绑定](#zonetabsregions-的实体与展示绑定)和[Tab Group 布局](#tabtab-group-与-region)解释；它不是严格单父目录树。Project／Workspace 提供原 Host 的资源来源，见[Project 与 Workspace](#project-与-workspace)，不替代 Space 身份或按展示位置改写 cwd。

### 跨节点 Space 的业务状态

同一个 Space 被多台机器的 App／CLI 加载时，成员关系、工作面业务拓扑、原 Session 引用和各自 owner 的运行状态来自同一明确的 Core authority。挂载保留原 Space 身份及其准确来源 Runtime／route，不在每个客户端复制一份可独立改写的空间图；同名路径、Git 关联和局部 Host ID 不证明是同一 Space。Space authority 负责自己的业务图，Session／Run 继续归原执行 Core／Native，查看者不是新的业务 owner。目标实现和现有能力边界见[Remote 的级联与工作模式](remote-management.md#级联路径与工作模式)。

各端的挂载选择、窗口布局、DOM 焦点和私有未发送草稿沿各自原 owner 保留，共享业务状态不覆盖它们。Core 持有的稳定空间实体、业务拓扑与绑定继续受原合同约束，不因跨端查看转成 Renderer 私有事实；窗口的展示分组、分割比例和选择由各端自己的持久呈现 owner 保存，不随源 Space 的业务更新覆盖另一窗口。新工作由明确 Space authority 协调其业务放置及准确 Agent 端；已存在的分端绑定仍沿原 Coordinator 的 route／Runtime／冻结意图，不因项目位于另一设备就搬库、重算绑定或更换原恢复入口。

本地与跨 Runtime Agent 使用同一个 Message Tool／AgentSessionComposer 和同一 Core Session／Input 公共能力。执行位置只改变准确原身份的路由，不改变消息编辑、工具、附件、草稿、队列、历史、权限、回执与恢复交互；不得设置专用远程 Composer、关闭远程消息工具，或另建第二套输入队列、Session Map 和事实 Store。原 Session／Run 仍归原执行 owner，复用共同组件不得靠把远端会话复制成观察端的另一份本地身份或伪造 Session 快照实现。

跨端访问主要服务工作接续与协作。同一用户同时在多个入口使用同一项目属于低频场景，不作为优先优化目标，也不要求界面持续镜像；打开或接续沿用准确原对象，向原 owner 按需读取必要事实。活跃使用期间优先保证同一原 Run 的 PTY 实时输入输出、尺寸与断线接回，继续复用 ctxmux 的有序字节、Replay 和 Gap，不为另一入口新建替代 Run。

Desktop 的普通 Region、Focus 和 Mote 共用原 Space 成员与位置关系的查询。单 Region 只读取该位置的事实与来源状态。无关成员更新不要求重新构造整份关系或刷新该 Region。准确位置、原创建与关联身份、当前来源与旧快照的边界沿同一原 Core 回执核对。

准确原 PTY 的附着与输入以原 owner 的回执为准；附着已确认后，额外名称、Provider 目录或独立状态观察失败只影响相应展示和服务窗，不撤销附件、原字节或已确认输入。后续连接或读者代次变化不得把已取得的原端效果回执改报为未执行；新操作仍核对其当前准确目标和权限。

跨入口共用交互不要求所有能力实时同步。名称、recap、邮件列表、协作详情、日历等外围能力按用户价值、实现复杂度与资源成本，分别选择事件更新、打开时读取、显式刷新或分期接入，不把全量实时齐平作为核心 PTY 工作流交付的前提。更新频率与接入顺序可以不同，准确身份、权限、写入回执以及布局与草稿各自原 owner 的保存恢复责任保持不变；不因接续而自动复制另一客户端的私有草稿或覆盖其焦点，已有可用能力不因外围同步缺口被撤回，未刷新的展示也不冒充新的确认。

业务 Space 与执行 Coordinator 可以分属原设备。只有 A→B 连接时，A Agent 使用 B 项目仍由 A 原 Coordinator 持有创建与执行绑定；B 的原空间 writer 只保存准确外部 Coordinator／Agent 引用和本机业务位置，不伪造 B→A 路线、复制 Session 或新增执行 journal。B 关联操作与 A 原创建操作分别保留；关联成员以独立定位保留，不把 A 的裸 Session／Run 填成本机执行事实，旧创建定位不改义。业务关联回执不证明 A 的 Run、输入或权限。需要固定原创建或关联的控制请求携带原 C／L 定位，由原 Source 在本地或外部执行分支前核对；同 Region、Session 与 Run 不能替代该定位。原输入的明确续办保留同一输入 key 与 waiting reference，关联本身仍不授予反向控制。没有 A 观察载体的客户端保留成员引用并明确不可达；有独立原 A 资格的客户端才沿 A SDK 核对原 Runtime、Session、创建与资源绑定后继续。未知关联只查或明确补同一原关联，不重新创建 Agent。

客户端只订阅已加载、相关的 Space 与 Session，读取同一来源的版本化快照及后续变化；历史、PTY Replay 和资源详情向原 owner 按需获取。隐藏／卸载只释放本客户端相应 UI reader，不断开执行 helper 或其他消费者。网络延迟与缺测保留最后确认事实、原成员和重读入口，不以不可达清空 Space。源 owner 上的写入沿原权限和原子 CAS，冲突保留两边修改；过滤的 Space 快照不是整图写入，不能覆盖无关 Space。工作量随相关状态和实际消费者增长，不因全网所有 Session 放大。

打开、挂载、卸载和导航不迁移项目、Space authority 或 Agent，不复制文件或重启 Run。真正跨机器迁移是另一个显式事务，须保原身份、数据与恢复引用；本节不授权自动迁移或把已有客户端私有状态静默提升为远端权威。

Outpost／分端只改变执行位置，不改变项目归属、Space 导航、工作面结构或基本交互。任何 Source 工作面都只能进入原 Space／原项目的普通工作框架；不另设 Mounted Space 分类、平行 workbench、专用回退或第二空间 Store。locator、私有视图和草稿只作为原工作面的内部状态保留；无法确认的来源在原归属入口明确未知或不可用，不另造一个挂载空间承载。

### 统一概念与空间寻址

空间寻址回答“要操作哪个对象、它在哪里显示”。依次查[实体与执行身份](#统一概念与空间寻址)、[如何选择已有位置](#移动与进入已有展示)或[如何打开新内容](#开启工作面的意图与落点)。下表统一产品、公开控制协议与 CLI 的术语。入口、树、旧字段名、当前 Session 与 cwd 都不能重定义对象。

| 概念 | 必须成立的含义与身份 | 权威事实归属 |
| --- | --- | --- |
| **Space** | 用户选择的持久工作上下文。Folder、Mote 与知识库的 Topic Category 在此层表达；普通 Topic 对应 Zone，见[知识库层级](#topics-知识库的层级与沉淀)。Folder 使用 Host 与对象的持久目录身份；Mote 沿 Host 和原逻辑目录身份寻址，完整内容 ID、当前物理短路径与合法别名见 [Mote 原目录](motes-and-coordination.md#topic-与-mote-的物理目录)；Category 使用耐久分类身份，名称和归属不是身份。当前 Session、是否打开 Tab 均不构成身份，Space 不等同于 Project。 | Core 保存原空间身份与绑定；Folder 的目录/项目记录、Topic/Mote 的真实持久目录由原 Host 提供。分类描述沿原 Host 的独立持久目录与 `category.md` 内容 owner，分类归属只由 Core 空间绑定持有；发现复用原来源，不建第二份 Space 注册表。 |
| **Zone** | Space 内的一条工作分区/上下文，承载 Tab；知识库中的具体 Topic 对应此层。worktree、普通目录和 Topic/Mote 的 home 上下文均可绑定 Zone，不能把 Zone 限定为 Git 或全量改名 Workspace。 | Core 保存稳定 Zone 身份、组成与全部空间绑定。Folder 的 Workspace、Topic/Mote 的 home 来源沿原 Host 的资源事实；展示地址与查询索引从 Core 空间图派生，不重新铸造 Zone，不复制目录、Git 或 Session 真相。 |
| **Project** | 围绕项目目录组织的来源项目事实，可关联多个实际 checkout/Workspace；Git 能力按真实仓库事实提供。它是 Space 的可选项目上下文，不能冒充所有 Space，也不能用单个 worktree Workspace ID 冒充项目 ID。 | 已有 Host、项目根目录和 Workspace 分组来源；不另建项目注册表。 |
| **Workspace**（资源 Workspace） | 宿主在特定 Host 上登记的实际工作目录记录。folder/worktree、路径、仓库根与分支是该记录的事实；Scratch Workspace 是既有 Topic 收纳和布局容器，不是每个 Topic 的身份。同一 Workspace ID 也用作下一行显示 Workspace 的布局键，两种用途必须分别表达。 | 原宿主配置/目录 owner；Git checkout 事实由现有 Git owner 提供，Core 的空间绑定不改写资源事实。 |
| **显示 Workspace** | 承载一棵 Tab Group 分割树的展示容器，是准确展示位置 display Workspace／Group／Tab／Region 的第一段（字段名 `displayWorkspaceId`）。它只回答“在哪里显示”，不回答“在哪个目录工作或执行”；Tab 所在的显示 Workspace 可以不同于其内容的资源 Workspace 和 Agent 的执行 cwd，二者不能互相代替。 | Core 同一持久空间图中按显示 Workspace ID 保存的布局；资源事实仍归上一行的 Workspace owner。 |
| **Tab Group** | 显示 Workspace 中的一组 Tab，持有 Tab 顺序、当前 Tab 与最近选择；各 Group 在显示 Workspace 内按分割树排列。它只组织 Tab 的展示，不是空间层级，不决定 Tab 的 Zone 归属；同一 Tab 可以在多个 Group 中各有一个展示绑定（occurrence）。 | Core 同一持久空间图中所属显示 Workspace 的布局。 |
| **Tab** | Zone 中的一张完整工作面，拥有持久身份、分割布局与多个 Region。首张 Tab 不以另一张 Tab 为存在前提。 | Core 的同一持久空间图保存身份、布局、选择与全部展示绑定；Topic 来源身份仍由原目录 owner 提供。 |
| **Region** | Tab 布局的一块精确 leaf 位置，承载 Agent/Terminal、文件、Browser 或启动面。它是空间位置，不是 Session 身份。 | Core 的同一持久空间图；移动、分割和关闭绑定明确 Region，Client 呈现与内容 owner 消费原位置。 |
| **Agent** | 可承接工作和 Automation 的持久身份。同一 Agent 可以先后使用多个 AgentSession，Session 或 Run 换代时沿权威归属确认同一身份。[Derive](agent-capabilities-and-messaging.md#agent-派生动作) 可交给已有 Agent。只有选择新建时才产生独立的 Agent。名称、头像、Executor、Thread 和展示位置只描述或关联 Agent。 | AgentMux Core 负责持久 Agent 身份及其 Session 归属。Automation 的归属见[目标与单次投递](conversation-input.md#automation-目标与单次投递)。 |
| **AgentSession** | Core 持有的 Agent 语义会话，包含 Provider/Executor、原生会话身份、执行目录与恢复事实。它可以在多个 Region 展示；空间归属不能改写其执行事实。 | AgentMux Core 的公开 API。 |
| **Run** | ctxmux 持有的一次真实执行及其进程、PTY、ordered bytes、Replay 与 Attachment 事实。Session 与当前 Run 的绑定不把两个身份合并。 | ctxmux；client 只消费公开事实。 |

在 Desktop 源码中，`WorkbenchViewLayout` 的 View 指 Tab，Pane 指一组 Tab 及其 Tabbar 的界面框，Workbench 指一个显示 Workspace 的工作面。文档按上表称呼对象，引用旧代码名时说明对应关系。

对外空间层级统一为 **Space / Zone / Tab / Region**。公开 discovery、inspect 与动作回执分别给出空间位置、可选 Project/Workspace 绑定及 Session/Run 执行事实，所有可寻址 ID 均可原样用作下一次输入。精确 Region 或 Tab 可反推其上层；额外给出的父层必须一致。目标不依赖调用者工作目录、当前 Workspace、焦点、标题或最近 Session；存在多个候选时返回真实候选，不猜唯一目标。

#### 移动与进入已有展示

`space mv` 只移动所选展示，不复制投影，也不取同 Session 的第一处替代它。跨 Zone 后分别显示新归属和原执行目录。AgentSession、Run、cwd 与原生句柄保持不变，不停止健康 Agent。另增展示须有独立意图。

Open Session 和 Continue in Session 按持久位置导航。仅在确无投影时，cwd 才能为新展示提供来源。不能把原 Tab、Topic 或其他 Region 搬回执行目录所在 Workspace，或重复加入另一布局。

| 当前可确认的事实 | 进入动作 |
| --- | --- |
| 持有准确位置，或明确的 Group 能唯一定位 | 沿原显示 Workspace／Group／Tab／Region 进入。启动时暂缺 Session 快照也可查看保留投影的恢复状态 |
| 多处位置，无法消歧 | 列出可辨名称和按需完整地址，让用户选择。未选或取消时保留当前布局、草稿与焦点，不能按展示顺序代选 |
| 候选被移除或替换 | 激活前由原导航方重核 Session 与完整地址。失效时保留选择面并原位说明，不改投、不补建 |
| 位置未知 | 保留原工作面与健康能力。不能解释为零处或 Session 已终局 |

导航不创建、恢复、停止或重启 Session／Run。

Agent 列表与 Focus 对同一 Host／Session 按显示 Workspace／Group／Tab／Region 去重计数。同一物理位置的多个 Space 上下文各自可选，只计一次。区分零处、一处、多处和未知，不按名称、cwd 或 Run 状态推算。

Desktop 把数量与选择入口放在已有 Agent 详情，行和卡片不常驻。已持有位置仍可重选，保留主动作和当前 Work／Focus 意图。Mobile 只沿手机会话与空间上下文打开目标，不改变 Desktop 焦点。

普通 Topic 对应原 Zone，Category 对应 Space；该知识层级及本地承接只见[《Topics 知识库的层级与沉淀》](#topics-知识库的层级与沉淀)。公共发现、目标语法及实施边界见[《公共控制与跨客户端接入》](public-control.md)，本节不代签 CUI、实际工作面或迁移验收。既有 Renderer 文案与视觉不作全仓机械改名，原实体、目录和合法绑定继续保全。

#### Agent 的自身位置与邻居发现

Agent 的自身位置由准确 Host／Session 与原空间绑定关联，执行 Workspace／cwd 不代替展示 Space／Zone／Tab／Region。同一 Session 可以有多处投影，同一 Tab 也可以有多个展示绑定；公共发现保留真实候选及 display Workspace／Group 等准确位置，不从当前焦点、标题、最近活动或第一项推断唯一的“我所在的 Tab”。确切来源位置已给出时沿该位置查询，来源不足或存在歧义时明确未知／候选，并保留已有工作面与能力。

同 Tab 邻居指同一准确 Tab 中其他 Region 及其真实内容绑定；方向相邻由原布局几何决定，不按列表顺序、树深度或相同执行目录猜测。Agent 可沿原空间模块按需读取自己的地址、所在 Tab 的完整组成、邻居身份和相关呈现事实；只读发现不切焦点、不读取无关正文、不创建或关闭工作面，也不授予对邻居内容的额外操作权限。邻居可见、内容可读、页面可操作与本次授权分别成立；Browser 指代解析和复用优先级归[Browser 放置与焦点](browser-workface.md#复用原页面与就近放置)。

#### 与前端无关的持久位置

稳定空间图属于 amux，由 Core 维护；远端 Host 即使没有运行 App 也照常持有。身份、拓扑、顺序、分割比例、选择和全部绑定都是持久事实，只有查找缓存、屏幕几何和界面挂载是派生的。所有客户端与公开 CLI 消费同一 owner。展示坐标未知不移除原内容、引用或健康 Run；Zone 的加载规则见[实体加载与准确位置](#实体加载与准确位置)，持久化机制见[空间状态与导航机制](../../architecture/spatial-state.md)。

首次读取失败时保留当前工作面和之后的编辑。保存重试重新读取同一 owner，以保留的基线合并互不相交的编辑；同一项的本地值与持久值冲突时两者都保留，直到用户处理。重试不要求重启 App，也不替换健康 Run。

#### Space 入口与实体的关系

「Space」在阅读时有三个视角，身份定义仍只有上表的一份：

| 出现位置 | 指什么 | 与实体的关系 |
| --- | --- | --- |
| Work 下的 **Space 入口** | 查看和操作工作现场的主视图，和 Focus、Goals 并列。 | 视图选择已有 Space／Zone／Tab／Region，不因进入该视图创建一个 Space。 |
| **Space 实体** | Folder、Mote、Topic Category 等持久工作上下文。 | 由 Core 空间图持有身份与绑定；对象树是它的导航投影，分区或目录外观不另造身份。 |
| Agent 的 **Space／Zone／Tab／Region 地址** | Agent 工作面在空间图中的位置。 | 使用同一批实体和准确展示绑定，不另建「Agent 组织 Space」；它定位展示，不定义 Agent 的职责或执行归属。 |

因此，组织工作面的 Space 和实体 Space 使用同一身份，是模型约束，不是名称碰巧相同；Space 视图本身则是入口。树中的父子关系帮助查找，实体的全部合法绑定和多个展示位置仍可查询。一个 Session 可以在多个 Region 展示；它的 cwd、Host、Provider／Executor、Run 和协调角色继续由原 owner 持有。Mote 是可作为 Space 的持久产品对象，左下 Mote 面板是该对象的快捷呈现；两个入口不产生两个 Mote，也不合并面板与 Work 的选择。

### 产品实体 ID 分配

先辨认谁分配身份。相同编码不合并用途或 owner。对象类型由类型字段或 URI 路径表达，不从外观猜测。

| 对象 | 发号或读取方式 |
| --- | --- |
| AgentMux 新建的 AgentSession、Tab、Tab Group、Region 及自主创建的目录、知识、目标、消息和资源记录 | 可寻址产品实体由同一组件分配固定 12 位 Base58 新 ID |
| 自主创建的 operation、request、lease、观察代次、阅读视图、临时关联 | 复用同一分配组件，不各自生成 UUID 或复制算法 |
| 目录 `[host,path]` 对应的 Space／Project、Zone 资源坐标、文档键、Git 对象 | 仍按原资源合同寻址 |
| 外部 Provider 身份、ctxmux Run、协议规定的 UUID、内容哈希、确定性协议映射 | 原 owner 透传。外部写入格式未知就保留原 wire 并说明未知。不能以相邻 API 或本地接受代签，不新建映射 |

编码与安全随机分配由同一无 UI、无宿主依赖的工具持有，Core 提供公开出口，依赖 Core 的领域包也消费同一底层工具，不复制实现或增加发号服务；隔离脚本、Hook 与 Browser extension 消费从该实现构建的产物。普通随机 ID 分配取9字节密码学安全样本；确定性分配按无歧义的业务域及原业务键派生。两者共用整样本溢出拒绝与左补 `1` 至12位规则，空间为 `58^12`（约70.3bit），不截断或取模。按这一空间，已有一千万个 ID 时单个新 ID 与其中任一个相撞的概率约 7×10⁻¹⁵；一千万个 ID 之间出现任意一次碰撞的概率约 3×10⁻⁸，因此持久 owner 在落盘前拒绝已存在的 ID（AgentSession 为 `DUPLICATE_AGENT_SESSION`），不以概率代替唯一性检查。ID 不能充当权限凭证；确实以不可猜测值授予一次性准入或持有者能力的 nonce 使用同一组件的安全随机出口，保留至少128bit熵及原授权边界，不能因统一外观而降为普通短 ID。既有密钥、认证令牌、HMAC 和协议 nonce 继续由安全 owner 持有。

已存在的 ID、链接、目录与持久引用不重写；显式合法原 ID 不按新格式收紧。文件Tab、Session Tab、首个Region等确定性展示身份保留同一资源查重、恢复、重试和关系语义，先沿原已存事实取回身份，再为新对象按独立业务域派生；不能机械随机化、从短 ID 反推资源、凭格式猜类型或另建别名注册表。原资源坐标的解释仍由原资源 owner 持有。所有生产消费者与公开发现／inspect／动作回执准确传递原身份，未知或冲突如实保留原对象，不猜首目标。Session 持久创建／首句操作的身份保全继续见[Session 与 View 身份](session-recovery.md#sessionrun-与-view)。

### Zone→Tabs→Regions 的实体与展示绑定

同一个 Zone→Tabs→Regions 组件须能在 Space、Focus、Survey、Recall、Mote 等位置加载任一级。每次加载明确来源实体与本次展示绑定，复用原组成、内容和动作 owner，不复制布局或生命周期。共用组件不要求共用当前目标，各导航上下文的选择范围只见[Work、Survey、Recall 与 Mote 的导航上下文](#worksurveyrecall-与-mote-的导航上下文)。

实体、资源与展示分别可辨：同一实体与它的资源 Workspace／Host／目录、Session／Run 以及展示绑定各是一类事实。一个实体可以有多个准确可枚举的位置，不能从某个 surface、Topic 或 Group 重新铸造身份或指定唯一归属；位置查询、导航及关系增删消费同一份全位置事实，不取第一个地址代替明确目标。

某一处收起、遮挡或取消绑定，不搬走其他位置、不关闭实体、不改资源或后来的焦点；显式关闭实体仍沿原确认与清理合同。原持久关联必须保留：重启保原实体、所有持久绑定与选择，属于其他上下文的展示位置或暂缺的恢复事实都不构成删除理由。Focus 内明确选择文件、Browser、Launcher 或其他原内容时，只改变当前 Work 的空间展示引用，原语义 Agent 与执行历史保持；展示位置独立于初始 Agent 定位，同一上下文内不另建平行选择字段。

同一实体在多处“实时同时显示”，必须由真实呈现能力证明；引用、单宿主搬移、截图、重复新开页面或另起 Run 都不能冒充实时并显。输入、尺寸与遮挡沿原权威 owner；隐藏的绑定或目录中未显示的绑定不新增页读、bytes 订阅或 fit。

**展示位置与动作归属分别成立。** 主宿主保留原工作面。原生画面、原生输入等需要唯一宿主的能力，沿各自 owner 交给当前准确位置。其他合法展示可以阅读，也可以按各自已接通的能力发起明确操作，每次操作携带准确来源。等待后继续的动作沿原发起流程、原目标和原操作身份交接与核对。增加展示、切换焦点和组件就绪均不产生新的操作，也不转移原请求的归属。

#### 实体加载与准确位置

| 这次需要什么 | 依赖与失败边界 |
| --- | --- |
| 打开完整 Zone | 只需稳定 Zone ID。由原成员和布局来源解析 Tabs、Regions、Group 和分割。Tab／Region 选择是导航偏好，偏好失效仍打开完整 Zone，保留全部位置。不取首个位置代替组成 |
| 继续某一展示位置 | 逐项确认当下的显示 Workspace／Group／Tab／Region。不能跨 Group 借地址。未知时保留原引用、实体、分屏、内容节点、输入与可选位置，不跳页或更换组成 |
| 改变位置、比例或创建内容 | 必须确认当前有效位置。目标改变后拒绝迟到动作，保留后来选择，旧回调不能写回旧布局。能读写原内容不能证明地址已确认 |

重启保留对象、成员、布局、关系与稳定成员选择，按空间图重新解析展示地址。位置索引随当前事实派生，不另存一份，Survey 也不复制布局、内容或生命周期。空 Zone 允许起步，内容故障限于对应 Region，整个 Zone 不可用时才用整页说明。

聚焦或继续输入不清除待核引用，只有明确选择有效原位置才更新。Tab 按钮沿自身 Group 选择，不因同一原生事件再发一次无位置选择。选择不裁掉其他成员与合法展示，也不能证明已支持多处同时实时呈现。

#### Tab／Region 加载层级

Focus 的标题行可自定义，并可明确加载 Tab。明确加载 Tab 时只呈现该 Tab 的原 Regions 工作面，不把其上层 Zone／Group 的整行页签、Split 与新增 Tab 入口再次带入。标题及操作带由本次展示位置提供，原 Region Provider、菜单、单格 Header 呈现与内容实例保持；Zone 级仍保原 Tab／Group 工具带，级别或精确位置未确认时保原地址与服务说明，不伪称完成下钻。

Focus 默认仍加载完整 Tab；用户明确选择“只看此 Region”时，只展示当前准确引用的原 Region，返回整个 Tab 则恢复原 Tab 工作面。该选择只决定本次临时呈现层级，不增设另一份地址或持久化选择；原完整位置引用、Tab 分割与其他 Regions、草稿、选区、Provider、菜单、脏文件关闭确认和 Session／Run 保持。收起这份展示使原内容返回原叶，不关闭实体；未知或迟到目标保原引用与可达说明。再次展开沿明确的打开或导航意图；相同位置的明确选择仍可展开，后台快照、拓扑观察和选择对象的重建不自动展开。隐藏的兄弟内容不因单 Region 下钻被重新判为可见或增加读取、bytes 订阅及 fit。原内容改变展示位置后，正文阅读选区仍指向原节点与端点；用户后来主动选择或输入始终优先，不因恢复旧选区夺走新焦点。

#### 回执与内容打开位置

明确导航的公开回执按本次实际显示位置核对请求；请求中的显示 Workspace 与回执已确认显示 Workspace 即使字段名不同，也保同一含义。资源 Workspace 不代替显示位置，正确已应用导航不因字段对照失败被误判，真正不符的父位置仍拒绝；原工作面与健康输入保留。

在任一展示位置打开正文里的网页或项目文件，内容解析沿原资源，打开位置沿当前准确的展示 Workspace／Group／Tab／Region；跨工作区或同一 Tab 的非首位置不转到别处，也不从当前焦点猜落点。位置已改变或无法确认时保留原工作面并说明，系统打开不被工作面位置校验挡住；未实际挂入目标位置不能冒充打开成功。

### Space 的统一工作面框架

各类 Space 都在既有工作面框架内设计。本节定义共用框架中的职责与区域；实体身份和资源事实仍见[《统一概念与空间寻址》](#统一概念与空间寻址)，实体与展示位置的关系仍见[《Zone→Tabs→Regions 的实体与展示绑定》](#zonetabsregions-的实体与展示绑定)，树上层级不成为实体的唯一父归属。

| 层级 | 框架中的职责 |
| --- | --- |
| **Space** | 承载所选对象的导航上下文、功能组与资源入口；Folder、Mote 与知识库 Category 的差异在共同框架内表达。 |
| **Zone** | 原公共工作面容器，承载其 Tab、Group 与分割布局；不是因打开某个功能组而重新生成的一份页面。 |
| **Tab** | 一张完整工作面，承载原 Region 组合、布局和动作；Tab 不与 Session 同义。 |
| **Region** | 最小内容与交互承载位置，显示原 Agent、Terminal、文件、Browser 或启动面。Agent 在界面中通过原 Region 工作；其 Session/Run 仍由 Core/ctxmux 持有，展示不另造执行生命周期。 |

#### 一级对象与二级功能

一级树选择 Space，二级菜单顶部切换所选对象的功能组。分类、Topic 与总览沿[分类目录与内容目录](#分类目录与内容目录)，Topics／Knowledge 范围沿[成员合同](#topic-导航与成员范围)。选 Topic 不另造 Chat 目录。Mote 只展示自身内容，共享 Scratch 不让全局 Topic 列表变成每个对象的成员。

不同 Space 可有不同的二级内容和操作。导航层级、文件树与内容动作仍共用原实现。Mote 和 Topic 只切换同一文件树的资源根和目标范围。

功能组与成员导航各有范围：知识分类下选择具体 Topic 是 Zone 选择，中间的 Category 成员目录与右侧当前 Topic 的 Tabs/Regions 各有明确作用域。右侧只消费当前 Topic 的原组成；知识检索、Topic 知识与资料保真实来源和范围，跨分类总览和发现保留在明确的 Topics 知识库入口。对象范围、当前展示位置和资源 Workspace 分别保留，共享 Scratch 资源容器不授予所有内容当前成员身份。

#### Folder 的目录、资源与工作树

Folder 的内容入口为 **Files + Zones**，其中的工作目录导航展示保存在当前 Space 的 Zone 及其原工作面，不是仓库的全部 Git worktree 或通用分支清单。Zone 目录从同一空间图的实体与该 Space 的全部绑定派生，包含普通目录、worktree 及保留的未知资源上下文；不能从 Git 引用列表、分支名、当前 HEAD 或 Agent cwd 重新铸造 Zone。选择已有工作分区进入该 Zone 的原 Tabs/Regions，恢复其原工作面和成员偏好，不 checkout、不新建 Session。未绑定 worktree 的分支是创建工作目录的资源候选，不伪装成已经存在的 Zone；显式创建 worktree 仍沿原资源与空间 owner，创建和导航回执各自成立。

Folder 的 Zone 导航须让人辨认其已确认的主工作树、关联 worktree、普通目录或子目录、分支和准确位置，不能只显示内部标识或从路径长相猜类型；Home 与未知资源保留各自含义。目录可用性与 Git 关系是分别观察的事实：只有原 Host 对准确目录明确报告找不到或目标不是目录时才给出对应说明，权限、I/O、别名对应歧义或探测失败仍为未知；不在成功 Git 清单中本身不证明目录不存在。已保存目录暂缺也保留原行、Zone 与工作面，不能自动删除、隐藏或 prune；未知观察不拿走已有 Files、导航与健康 Agent 能力。方向键及 Home／End 在目录内移动键盘焦点，Enter／Space 明确进入原工作分区；仅移动焦点不 checkout 或改变所选 Zone。改动摘要与当前 Zone 的准确资源相邻并标明该范围，不以醒目的孤立数量充当导航主体；未知仍沿原说明和恢复路径。

全部 worktree 的入口明确查看同一 Host、同一仓库由原 Git owner 观察的完整目录清单，包含主工作树、linked、detached 与 bare 各自真实形态，不能用有分支名的记录数代替全部目录数。该入口与已保存 Zone 的数量使用不同单位；说明尚未关联到当前 Space 的 worktree 时，以准确 Host、原目录及原 Host 唯一确认的路径别名匹配，每个原生 worktree 只计一次，多个 Zone 不能重复计数，普通子目录不充当该 worktree 根已关联。观察或对应关系不完整时明确数量未知或仅列已确认项，不用零或精确差额冒充完整结果。在 Git 管理面可核对 worktree 与当前 Space 的已有工作面对应关系；查看、刷新和定位不导入或注册目录、不创建 Zone、不重写身份，打开已有工作面与显式打开／创建 worktree 的动作及回执分别成立。创建和移除仍沿原 Git 与空间 owner，不以未标明含义的加号暗示已经创建。

同一 Zone 的资源投影在保存回执、跨进程观察与普通重启后保留原已确认 Host、准确目录和资源未知状态；显式目录不能因还原丢字段而退回登记 Workspace 的根目录。默认沿 Workspace 根目录的上下文仍随该原记录的明确路径重设更新，不能为保留显式目录而冻结旧默认根。目录名称可沿原命名 owner 表达人类别名，但不能冒充另一目录的名称或当前 Git 分支；类型、分支与仓库关系沿准确 Host／目录的原 Git 观测 owner，不从登记时的名称、旧分支或路径形状推定当前事实。观测暂不可用保留原 Zone、工作面与可用能力，并如实表达未知或上次观察；不把全部 Git worktree 自动变成 Zone，也不因修正资源呈现重发 Zone／Tab／Region 或 Session 身份。

Folder 的二级功能组为 Files + Zones、Agents 与 Git。Files + Zones 回答“在哪条工作线上工作”，Agents 回答“哪些 Agent 可继续协作”，Git 回答“准确资源改了什么、版本怎样演进”。切换功能组不切换 Zone 或工作目录，不创建或关闭原 Tab/Region/Session，不抢原输入。分支与 worktree 是 Git 项目下关联的资源事实，不取代 Zone 身份，也不把 Zone 限定为 Git；普通目录无需 Git 探测成功即可选择其 Zone。Git 引用筛选与 Zone 导航是不同意图，不能以历史或比较选择暗中切换工作分区；Git 资源范围、Changes 与完整操作只见[文件与 Git](files-and-git.md#git-源码控制与-pr)。Topic／Mote 继续使用各自原内容入口，不因新增 Folder Git 工具改变对象、布局或共享资源身份。

#### 切换对象与共享侧栏

共同框架统一对象上下文、成员 Zone、功能工具与准确资源的分工，不把 Folder 的 worktree 目录套给所有类型。知识分类以具体 Topic 作为成员 Zone，保原 Topics／Knowledge 与右侧 Tabstrip；Mote 内容入口说明当前持久对象，保原 Profile／Ideas 和资料，不因共用 Scratch 就称为全局 Topics。只有一个 Zone 不强加另一层选择，多个合法绑定不因简化而失去原入口。文件位置来自原内容 scope 的准确 Host／目录，不拿展示位置或共享 Scratch 根冒充对象目录；元数据未知时保原身份、工作面及已有可用内容，并持续说明原未知和恢复动作。

主区域显示原 Zone 工作面，其内容可在其他位置按 Zone、Tab 或 Region 任一级加载。每次加载使用原实体与完整准确的展示位置引用（displayWorkspaceId/groupId/tabId/regionId），继续同一内容、输入与动作 owner；加载较低层级不带上层多余 chrome，具体边界见[《Zone→Tabs→Regions 的实体与展示绑定》](#zonetabsregions-的实体与展示绑定)。切换功能组本身不新建 Zone、Tab 或 Session，不清草稿；明确创建与文件动作仍由原能力消费用户意图，不把 Space 写成 Zone 的唯一父或为每处加载启动新 Agent。

新增一种 Space 不能重新实现整套 Zone、Tab/Group/Region、分割、焦点、文件动作或恢复；只在底层调用共享组件，却另造一套 Zone 导航、文件树或 Tab 管理，也不满足共同框架约束。对象选择和专属二级内容在上述框架内表达，工作面操作仍沿公共实现。框架确有能力缺口时在公共 owner 补全，不在单类对象造旁路，也不抹去其必要的二级内容。设计与能力补全保原身份、全部合法展示绑定、健康 Session/Run、草稿、焦点和恢复；位置、握手或恢复未确认不拿走已有可用内容，保原工作面与持续服务窗。共同机制仍遵守 Core、ctxmux 与 client 的原分层及相关消费者成本。

Browser 的页面状态变化只更新相关内容，不因地址、加载或导航快照重建无关 Tab 的 Agent 内容与输入区。结构导航复用原空间身份、成员关系、布局及必要元信息，不把 Browser 瞬时页面状态当作结构变化；页面内容仍读取完整当前事实，原 Agent 消息、真实布局和展示选择变化继续到达各自消费者，保原节点、草稿、阅读位置与输入资格。

- Workspace Tools 位于主工作区左侧，承载上述按对象提供的功能组及原 Browser Favorites；功能选择与 Zone 成员选择分别表达。

- Project Rail 与 Workspace Tools 分别开关，不能共享状态或互相改变布局身份。

- 共用侧栏调宽手势覆盖 Projects、Workspace Tools、Survey、Recall 与 Focus 时间线的名称列，不改变 Region 分割或 Session 生命周期。拖动时 Escape 可取消并恢复原持久宽度的受限呈现，临时宽度不写回；正常结束才提交，取消后松手不落旧草稿。IME 的 Escape 归原输入 owner，非拖动时不截取。句柄双击经原领域 setter 恢复各自已有默认宽度，原箭头／Home／End 保留；隐藏或卸载清临时帧、遮罩及指针样式，不变其他工作面或宽窗偏好。宽度持久化继续沿原 client owner，重启保原工作面及已确认宽度。

### Space 的 Agent 列表

Space 的 Agents 工具用于在当前准确成员范围内找到、继续和管理 Agent；成员仍沿原 Host、Workspace 与对象归属，不复制 Focus 的执行筛选，也不把列表位置当作 Agent 的执行身份。列表、状态筛选与批量选择各有明确作用域。选中话题所属项目时，Agents 列表汇总其原绑定下的普通 Topic 成员，按原 Host 与 Session 去重。该项目已确认没有 Topic 时显示空列表。选中某个 Topic 时，范围随原 Zone 收窄。Scratch 全量成员沿明确的 Scratch 入口继续可达，项目和 Mote 各自沿原对象范围查询。

- **顺序保持空间记忆。** 默认以 AgentSession 首次启动顺序为稳定基线，将已确认的父子派生关系放在同一连续组，子代按层级缩进。拖拽及等价键盘排序只能移动完整派生组，不能拆散父子。已关闭或被筛掉的中间成员沿 [Core 创建路径](a2a-collaboration.md#agent-的直接关系与路径)计算到最近可见祖先的实际跳数。可见层级随筛选变化，原组、直接父节点和排序不变。原 Session 恢复或更换 Run 不视作新 Agent。未手动排序的组可依据已确认的 A2A 通信关系自动靠近；无关活动、状态、回复、名称和观察时刻不参与排序，未知关系不猜测。手动顺序在相同列表范围内持久保留，重新进入和进程重启后仍成立。新成员不覆盖已有手动顺序，观察缺失不删除原成员或重置顺序。排序只改变展示，不移动 Tab／Region、不改 cwd、不启动或停止 Run。
- **状态清楚，位置稳定。** 复用 Focus 的准确状态与未知／恢复判定，在原卡片的固定状态位置表达；列表上方可按真实状态筛选并给出对应数量，筛选只临时收窄可见成员，清除后恢复原顺序。状态变化不使未筛选列表跨区跳动；未知、空闲和恢复不能靠一条混合分组标题冒充同一事实。需要回答、真实错误及非阻塞服务说明继续可读，不因筛选或紧凑呈现取消原请求或已有能力。
- **与 Focus 使用同一张卡片。** 身份、名称、固定状态、两行已知进展、预览及 Agent 级动作消费[共享卡片合同](focus-context.md#卡片内容预览与-agent-操作)；Space 只提供本列表的成员、顺序、选择与打开目标。列表不另加 Context 百分比、活动时间或另一套详情行；用量和详细来源沿同一资料层可读，必要压力、请求、错误及未知服务原因仍按共享合同呈现。打开仍沿准确 Session 与已确认的完整展示位置继续原内容，不以 Focus 导航、首位置或执行 cwd 代替本入口的目标。
- **多选是管理选择，不是切换工作面。** 提供明确的选择入口、逐项选择、选择当前可见成员和清除选择；选择、范围选择及其键盘操作不自动打开 Agent 或改变执行焦点。批量工具栏显示准确选中数量及动作范围，筛选后仍选中的隐藏成员必须可辨，不能把隐藏选择悄悄加入一次关闭。更换列表范围不沿用另一范围的选择。
- **批量关闭沿原生命周期 owner。** 动作明确说明将停止哪些 Agent 的当前 Run、保留原历史与恢复数据，再复用同一准确 Host／AgentSession／Run 的原关闭／停止能力；不能把移除列表项、关闭 Tab 或清空投影冒充停止成功。确认期间 Run 身份变化只拒绝该目标的旧请求，不停止新 Run；每项完成、失败与未知分别呈现。只有 Core 确认终局事实才收尾对应投影；部分失败保留未完成目标、原请求、工作面及恢复动作，不自动重放未知结果或关闭健康同伴。
- **批量复制标题与名片。** 按当前列表顺序复制所选 Agent 的可读标题与原稳定 Session 名片／链接，复用同一显示名与对象分享 owner；每项标题和名片的边界清楚，重名也保各自准确身份。复制只写剪贴板，不发送消息、改变选择、启动 Run 或授予控制权限；失败保留选择并如实说明。

- **已关闭单独复选。** 默认 All 及状态筛选均不含 Core 已确认关闭的 Session；`+ Closed` 可与任一筛选叠加，加入当前准确成员范围内保留的已关闭 Session，数量和隐藏选择保持准确。观察 unknown 不算已关闭，关闭 Tab 也不代表关闭 Session。保留原身份与派生组，提供直接恢复原 Session 的动作；失败与未知保留原请求、历史和恢复入口，不暗中另建空会话。

列表顺序沿原持久展示／空间 owner 保存，不另建 Session、状态、用量或名片事实库；新增的可查询、可修改顺序及受影响的公共消费按[公共能力贡献约定](../../guides/public-capability-contributions.md)随同交付。状态投影和批量操作只处理本范围相关事实，不能为列表管理追加全局时间线扫描、终端读取或后台轮询。视觉及密度见[同主题呈现](../presentation/spaces-and-layout.md#space-的-agent-列表)。

### 项目如何使用空间模型

**项目设计目标。** 用户可以在已有工程、普通资料目录或从空目录开始的 Project 中按 Topic 组织 Agent 和讨论，直接使用[项目知识](knowledge-workflows.md#直接使用项目目录与-markdown)。Git、知识模板和普通文件能力可以共存。用户无需预先选择互斥的项目类型，也无需为讨论离开当前项目。Git 项目优先提供工作树与分支视角，普通目录可优先按话题进入。工作树视角按实际目录找工作，话题视角按正在做的事情找工作。

Project、Topic 和 Worktree 分别提供项目上下文、讨论主题和实际检出目录。它们使用已有 Space 与 Zone 组织工作面。用户选择工作目录或继续原工作面时，两种意图须可区分。同目录下可有独立工作，多个入口也可回到同一原工作面。切换视角不执行 checkout、不合并分区、不改变已有会话的执行位置。

具体基数、默认动作与验证场景见[项目中的话题、工作树与知识](project-workspaces.md)。既有 Folder、Category 与 Scratch 的读取、寻址和恢复仍按下文各自约束处理。项目设计目标不对旧对象执行隐式转换。

### Project 与 Workspace

Project 是来源项目事实，Workspace 是特定 Host 上登记的实际工作目录；二者提供空间实体的资源上下文，其身份与 owner 见[概念词典](#统一概念与空间寻址)。资源 Host、目录、仓库根与分支不由展示位置改写。

Folder 资源可由 Source Core 显式登记到原空间资源 owner，不要求另一客户端代写 Source 的桌面配置。已有配置或图中的准确资源复用原 Workspace／Zone／Space ID；新目录先由原 Source 确认真实目录及当前 witness，写入前重核同一资源。路径文本、观察端的 Workspace ID、Node 发布读取或 SSH 命令成功均不能代替登记资格。原目录只留下容器与唯一原目录绑定时，显式登记须在确认同一资源后沿原位置恢复 Folder，保留已有名称、成员和工作面。真实分类、Home、Topic 或冲突绑定不能被改写。登记不修改 Node 分享、接收授权或已有 Agent 的执行资源。

Source 的项目发现、Files 与普通侧栏消费同一资源解析；目录资源不因客户端配置未枚举而消失，也不另建项目注册表。客户端只保来源限定的入口、视图与私有输入，既有原配置、空间、工作面和草稿仍归原 owner。未知写保完整原目标，只读回同一资源；当前找到、未找到、多个候选及读取未知分别表达，不推断旧 ACK，不自动重铸或重复登记。

同一 Host 的目录树分组从路径派生，属于对象导航；它既不是[持久 Project Group](#跨设备关联项目组)，也不是[Tab Group](#tabtab-group-与-region)。目录导航、移除入口及路径恢复见[Folder 与项目树](#folder-与项目树)，Topic 的成员及工作面选择见[Topic 导航与成员范围](#topic-导航与成员范围)。

## 导航上下文与入口

### 左下角导航、Space 与 Goals

窗口只有一组主导航，固定顺序为 **Mote、Space、Focus、Goals、Human Context、Survey、Recall**，在所有主工作面及 Project Rail 开合状态下都位于窗口左下角。Know 组内 Survey 在 Recall 之前；Settings 位于 Know 组之外，与 Recall 保有可辨分隔，不夹在 Survey 与 Recall 之间。Survey 的职责和 Browser 入口归属见[《Survey、临时 Zone 工作面与知识入口》](knowledge-workflows.md#survey临时-zone-工作面与知识入口)。

- **Mote** 是固定协调对象的快捷入口：打开或收起同一快捷面，保留当前主工作面的选中状态和执行焦点。Mote 排第一不意味着启动默认进入 Mote；启动仍恢复用户上一次工作面。PMO 是其初始化默认角色之一，产品身份见[《Space、Folder 与 Topic》](#spacefolder-与-topic)。
- **Space** 是实际工作现场，承载既有 Agent、Terminal、文件、Browser、Tab 与 Region；顶级入口、说明和可访问名称使用 Space。Space 作为共同外层产品对象，其 Folder、Mote 与知识分类的定义见[《Space、Folder 与 Topic》](#spacefolder-与-topic)；Workspace 继续表达底层工作区对象。
- **Focus** 查看执行状态、最近上下文与需要用户处理的事项；进入已有 Session 时继续复用原 Tab/Region。
- **Goals** 是全局目标集合，单项显示为 Goal。标题、创建、搜索、详情、清单和统计使用同一名称；显式创建后记录真实 Goal 草稿，待澄清的想法由 Mote 整理目标与完成标准，具体闭环见[《Goals 的 Grill 与 Grounding》](goals.md#goals-的-grill-与-grounding)。Goal 沿用原 Demand 的持久身份；原内部类型与存储名称不改变公开 Goal 词汇，Goal 状态与执行 Session 状态独立。
- **Human Context** 供本人[跨平台阅读聊天和话题](settings-and-observation.md)，保留当前 Work 的定位，个人来源选择只在本机阅读器内生效。
- **Survey** 先提供日常浏览，再承载明确创建的研究及初步成果，向 Recall 和 Topic 显式输送；入口资格、与项目 Browser 的区分及成果流转只见[《Survey、临时 Zone 工作面与知识入口》](knowledge-workflows.md#survey临时-zone-工作面与知识入口)。
- **Recall** 是积累、组织和回顾知识的独立主工作面，以 Notebook 和页面为入口；与 Survey 并列，不藏在 Survey 左侧顶部切换器内。笔记、来源与块引用沿[《Recall、Notebook 与块知识》](knowledge-workflows.md#recallnotebook-与块知识)，存储沿[《笔记目录、设置与搬迁》](knowledge-workflows.md#笔记目录设置与搬迁)。

Mote 作为独立协调入口，与 Work、Know 的工作面导航分开；Settings 打开既有设置面，不改变当前工作面选中状态和执行焦点。Settings 的入口归属，以及 Toolkit、快捷键帮助与状态提醒的右侧工具排列，统一见[《Toolkit 与官方 Performance 工具》](settings-and-observation.md#toolkit-与官方-performance-工具)。窄窗口保留全部入口与需要用户处理的状态，长摘要可以收紧，控件不能重叠或被裁掉；这些规则不依赖 Project Rail 是否可见。底栏高度与局部尺寸约束只定义在密度 SSOT[《左下角导航与右下角工具组》](../presentation/spaces-and-layout.md#左下角导航与右下角工具组)。

### Work、Survey、Recall 与 Mote 的导航上下文

Work 是 Space、Focus、Goals 共同的产品工作范围；Know 是 Survey、Recall 共同的知识探索与积累范围。两者是产品分组，不是新增的 Space 实体、空间层级或导航按钮。Know 分组不产生一份共享的 Survey／Recall 选择。Work、Survey、Recall 与左下角 Mote 面板分别保留自己的导航与选择上下文；复用空间底座不合并各自当前目标。

| 上下文 | 导航与选择范围 |
| --- | --- |
| **Work** | Space、Focus、Goals 共用当前 Space／Zone／Tab／Region 的准确定位语义；AgentSession 是可选关联，不是工作目标存在或可导航的前提。 |
| **Survey** | 保留自己明确创建／保存的准确网页或完整研究入口、当前 Zone／Tab／Region 与恢复引用；Profile 组织及精确页面的入列范围见[Profile 与 Survey](knowledge-workflows.md#profile-与-survey)，普通浏览不跟随 Work 的项目选择。 |
| **Recall** | 保留自己的 Notebook、页面、原 Zone／Tab／Region 与块选择；进入知识目录不接管 Survey 正在浏览的页，也不跟随 Work 项目。 |
| **Mote 面板** | 保留左下快捷面自己的 Mote 对象、Tab／Region 与恢复引用；Mote 实体在 Space 中复用共同框架，不把面板的导航并入 Work。 |

Work 内从树、Tab／Region、Focus、Goals 或其他明确入口选择同一目标，消费同一份准确空间引用和定位规则；文件、Browser、Launcher 等没有 Agent 的内容同样成立，不为每个表面另猜最近 Session 或保存一份相互竞争的工作目标。切换 Space、Focus、Goals 读取当前 Work 上下文：Space 继续原工作面，Focus 按已确认引用呈现原 Tab／Region；已有表面选择不能阻止沿当前准确引用继续。Goals 保留 Goal 自身身份及原多 Session 关联，只在已有准确关联能确认目标时定位对应行或卡片；没有唯一已知关联时保留原 Goal 选择与 Work 引用，不按当前 Session、名称或最近活动猜一个 Goal。Focus 的执行 Agent 资格与语义关注仍沿[Focus 合同](focus-context.md#执行-agent-焦点历史与-pmo-上下文隔离)，没有 Agent 不清除已选空间目标。

主表面与内部界面的切换应在几十毫秒内响应，交互完成最多300ms；Space→Focus 同样成立。验收从真实输入到准确目标可见且可继续交互计时，不以选择回执、CLI启动耗时或单函数测试代签。切换工作量随本次变化的展示消费者增长，无关保留 Tab／Region 不因全局呈现对象换引用而重绘；原 Session／Run、草稿、工作面、焦点与阅读位置继续沿原合同保全。

Survey、Recall 与 Mote 面板中的局部对象、Tab／Region 选择只更新各自上下文，不覆盖 Work 或其他上下文。Survey 内新建或切换 Tab 后继续留在 Survey，创建完成与本地激活不能隐式导航到 Space；只有用户明确选择跨上下文打开动作才交接主表面。进入、收起或返回一个上下文时继续它自己保存的目标；背景更新、目录或 Session 顺序、共享实体在别处被选择、切换主表面和迟到恢复都不能替换该目标。关闭 Mote 面板只收起它的呈现，背景继续所属上下文的当前引用；背景是 Work 时，不能用打开面板时的快照覆盖用户后来已选的 Work 目标。普通重启分别恢复各上下文的原目标与引用；目标或位置未知时保原引用、已确认内容与可行动说明，不改选邻居或首位置。

`Open Mote Space`、打开来源、从 Focus／Goal 显式打开 Mote 面板中的讨论等跨上下文动作，只在这次明确操作中将准确对象及位置带入目标上下文，来源上下文继续保留自己的选择。动作完成后各自保存后续导航，不建立持续跟随或双向选择同步。未确认准确目标时保留原工作、引用与失败说明；迟到结果不能覆盖后来选择。选择与 DOM 输入焦点分开，输入交接沿[公共导航与对话输入合同](public-control.md#agent-操作桌面主画面与保留对话输入)，较晚主动焦点继续优先。

独立导航不复制实体、内容、布局、Session／Run 或模式事实；这些仍消费各自原 owner，同一实体在多处的合法展示绑定继续保留，见[实体与展示绑定](#zonetabsregions-的实体与展示绑定)。执行与协调 Session 的语义角色不因展示在 Work、Survey、Recall 或 Mote 面板而改变；空间选择不冒充执行聚焦事件，具体语义焦点和历史政策只见[Focus 合同](focus-context.md#执行-agent-焦点历史与-pmo-上下文隔离)。Goal 专属讨论属于主 Mote 的关系继续沿[Goals 合同](goals.md#goals-的-grill-与-grounding)，不据此将 Goals 归入 Mote 面板。

## Space 对象与知识组织

### Space、Folder 与 Topic

Space 是共同的外层产品概念，Project 表达可选项目来源，不能与 Space 等同；当前词典见[《统一概念与空间寻址》](#统一概念与空间寻址)。Folder 围绕目录，Topics 围绕知识分类与具体主题，Mote 围绕持久协作对象，组织特点必须可辨认。知识库的 Category/Topic 分层以[《Topics 知识库的层级与沉淀》](#topics-知识库的层级与沉淀)为准：Category 是 Space，普通 Topic 是 Zone。共同工作能力不变，树中使用可读分组、类型图标和父子层级帮助定位，目标是好懂好找；历史 Folder/Project 文案不能改变当前含义。

- Folder/Project 类围绕已有目录组织工作。Project 可以由普通目录承载，Git 能力按真实仓库事实提供；不因采用 Space 概念就要求目录使用 Topic 的 Wiki 脚手架。
- Topic 类围绕一件事情组织工作，保留独立 Wiki、资料、产出与 Agent 铭牌。它为日常临时讨论提供低门槛起点，让相似讨论在同一 Topic 持续聚集，并从交流中积累可长期使用的知识。Topic 的存在与耐久内容不依赖 Agent 或 Tab 是否仍打开。
- Folder、Topic 与 Mote 的共同工作能力遵守[《Space 的统一工作面框架》](#space-的统一工作面框架)及同一重启恢复与健康 Session 保留合同。Space 不复制 Core 的 Session/Agent 状态或 ctxmux 的 Run 事实，启动继续恢复用户上次工作面。

#### 对象发现与创建

顶部通用创建保留跨类型菜单。打开已有目录走 Open Folder，新建知识项目走 Create project，在项目中另行创建 Topic。

- Space 导航与分类页对 Folder/Project 与 Topic 使用各自适合的内容来源。Folder/Project 表达打开的目录与实际项目事实；Topic 按识别规则自动发现，从该目录的 `topic.md` 读取人类可读标题、摘要等显示信息。自动发现只读取原收纳目录的直接 Topic 子目录，不扫描无关项目或全盘；内容和工作面身份保持连续。Topic 不要求用户手动注册或绑定，发现与显示不依赖当前 Tab、Region 或 Session。
- Space 树保留用特殊图标识别的 Topics 总入口与已 polish 的总览列表；树与分类页的导航范围沿知识库合同，使用同一分类、Topic 集合、选中与工作面事实。分类层不改变 Topic 的自动发现，不把每个 Topic 的二级内容恢复成全局列表。总览页的视觉与控件约束只定义在 surface-density[《Project Rail 与 Topic 行密度》](../presentation/spaces-and-layout.md#project-rail-与-topic-行密度)。
- Space 左侧树负责工作上下文导航。Mote、Topics 与 Folders 在同一导航滚动区内保持可达，顶部创建与侧栏动作共用一层固定控制行，密度动作紧邻就地查找；展开与收起只改变树的显示，不启动、停止或替换 Session。长标题可通过 hover 信息和可访问名称读全；名称打开对象，折叠动作与 Mote 人格编辑各自有完整命中区，键盘操作能清楚看到当前焦点。窄栏与短窗口继续保留原对象、选中、折叠和工作面事实。对齐、缩进及视觉节奏只定义在 surface-density[《Project Rail 与 Topic 行密度》](../presentation/spaces-and-layout.md#project-rail-与-topic-行密度)。
- 树需要承担快速找 Space、辨认当前位置和继续操作的完整导航职责。就地查找只筛选已知的 Mote、Category、Topic 和 Folder 名称、摘要、路径及 Host，不扫描磁盘、不启动 Agent；命中具体 Topic 时定位其分类与分类页内结果，不重新把 Topic 叶项铺回 Space 树。匹配项的导航上下文临时可见，清除查找后还原用户原有折叠与滚动位置。无结果必须明确可恢复，不能表现为对象被删除。键盘可沿当前可见对象连续移动、到达首尾、展开或收起分组，Enter 打开明确聚焦的对象；移动焦点本身不改变工作面。Topic 的 pin 等既有事实、原总览入口和 Folder 导航身份继续共用原 owner。状态摘要优先展示需要用户处理的情况，完整分类与准确数量仍在同一入口的提示、无障碍名称与展开面中可读；收敛常驻信息不能把未知当作正常，或隐藏待回答与错误。视觉层级与信息预算只定义在密度 SSOT 同节。
- 从树头的「＋」选择「Create project」创建知识项目。项目页新建 Topic 时形成持久目录、Wiki、资料、产出和 Agent 铭牌，在准确分类可见可进入。从任意 Space 创建 Topic 或 Mote 都进入原持久目录，无须先切到默认 Topics。工作面绑定用内容 owner 确认的 Topic／Zone 身份，不从容器路径预造。内容已保存但呈现未知时，只查原对象并继续打开，不再创建。见[知识库导航层级](../presentation/spaces-and-layout.md#topics-知识库的导航与内容层级)。
- 显示信息读取失败属于流程状态：保留已有 Space 与工作面，在对应条目或服务窗明确说明问题。一个 Topic 的读取失败不能隐藏其他健康 Topic，也不能清空其已有 Tab/Region 或停止健康 Agent。

### Folder 与项目树

#### 目录操作与草稿授权

资源文件的目录创建、移动／改名与删除须能经原 Files owner 公共接入，GUI与CLI共用准确资源映射、Note写租约、原文件系统安全原语与命名审计。先发现原entry／parent／root witness和能力，再带完整预期与原 operation执行；同 Host／Workspace与no-replace等原边界不因新入口而扩大。witness只是对象代次，不授予权限；验证后至 native效果前的原source／parent换代仍由原安全原语拒绝。符号链接只作用于原entry、不追随其目标，root／在用执行cwd和原工作不被顺手删除。

目录默认只删空目录，显式recursive授权准确原subtree，不冒称原root witness冻结了全部子文件内容；无支持的原平台安全能力如实unsupported，不退回shell `rm -rf`。原operation查询只读物理效果、保存与辅助审计等原事实；原路径现在缺席不证明某次删除完成，派发未知不自动再执行。

**文件系统效果与丢弃用户草稿分别授权。** CLI或其他客户端确认删除后，原dirty buffer默认保为可恢复的deleted／conflict工作面；不能复用会删除全部matching documents/dirty generations的旧成功reducer。GUI本人明确discard也要冻结准确draft witness，等待文件效果后在最终state transaction重新CAS，等待期的新输入必须保留。移动的路径采用只消费仍匹配的原资源／lifetime，保正文与未保存编辑；不能以watcher的old missing/new present猜同一次move或改变Session cwd。原资源事件与operation查询承接离线client，不增加全目录／全操作轮询。

Git 分支比较沿原 Git owner公开准确base／target分支与merge-base／two-point模式的观察，返回固定完整OID snapshot及entries，供已有文件diff读取；后续分支移动不重新按label解析旧比较。普通Git写入、同步与PR继续用成熟git／gh工具在准确执行Host／cwd完成，AgentMux只持有自己的资源定位、工作面与worktree收尾，不再造通用Git／GitHub状态机。

#### 项目选择、运行状态与目录分组

- 导航围绕 Space 的工作上下文组织；Folder/Project、Mote 与知识分类／Topic 的产品归属见[《Space、Folder 与 Topic》](#spacefolder-与-topic)。当前 Project Rail 负责选择工作上下文、显示紧凑状态和进入 Settings/Hosts。

- **选中和运行状态是两件独立的事实。** 选中项目只用中性的整行 Surface 与 `aria-current` 表达；项目行尾的独立状态槽对所有有 Agent 的项目都显示，不因项目未选中而隐藏，也不因选中而变亮。状态槽沿[全窗共享的 Agent 状态判定](agent-capabilities-and-messaging.md#agent-全局状态唯一事实与投影)计数，不维护第二份 Session 状态：进程存活但当前回合安静计为 idle，只有已确认的当前语义活动计为 working，Run 未观察到、进程不在运行或活动无法确认计为 unknown，同一 Agent 不能同时读成 working 和 idle。待回答与错误即使活动未确认也照常计入；已确认的完成结果不因之后失去 Run 观察而消失。图形与数量的呈现只见密度 SSOT[《Project Rail 与 Topic 行密度》](../presentation/spaces-and-layout.md#project-rail-与-topic-行密度)。

- **Project 的共同父目录与真实嵌套必须可辨。** 同目录的项目按组呈现，真实子项目相邻缩进。本机和各设备上已打开的 Folder 共用同一套树、折叠和查找规则，在同一台设备的同一资源 Host 内，配置、原设备登记和文件树打开的项目一起确定父子关系。主动展开设备浏览入口时，未打开的目录一起参加这棵树的分组与查找。收起浏览入口后只保留已打开的项目。浏览本身不登记目录。对同一项目，从分组和目录进入时沿用相同的工作区选择规则，精确指定的历史位置仍可单独进入。判据如下：
  - 分组的键是「同 Host + 共同父目录」，不是路径字面相同。`~/proj/agentmux` 与 `~/proj/bagakit` 归到 `~/proj` 一组；远程 Host 上的 `~/proj` 与本机 `~/proj` 不同组，因为路径字符串相同不代表是同一个地方，跨 Host 混排会让用户点错机器。
  - 只有真实嵌套才缩进：一个 Project 位于另一个 Project 的目录内时，两者相邻排列，子项缩进成树。
  - 判断“在目录内”必须按路径段边界，不能用裸字符串前缀。`bagakit/agentmux-preview` 以 `bagakit/agentmux` 开头，但它是 `agentmux` 的兄弟而不在其内。一个 Project 嵌在多个 Project 里时，以最深的祖先为父节点，否则中间那层会从树上消失。同一 Host 的等价路径去掉尾部分隔符后互为同级，保留各自身份。子项只挂到首个等价父项，避免重复展示。
  - 在每一层，处于同一未登记父目录的两个及以上同级 Project 归成一组。登记了 Home 或其他更高祖先时，下级共同父目录仍可辨。已登记的直接父 Project 自身承担归属，单个同级成员直接呈现。分组计数只含直接成员，子孙仍由原父子关系表达。
  - 只有概览、没有登记工作目录的项目也按同一规则聚合，直接父目录默认与主目录并列。已登记的父目录沿用项目行。按设备与原目录辨认 AgentMux 的默认存储目录，自动前置，同名路径不继承。用户固定的入口排在自动入口之前，同级内沿用项目顺序。
  - 可以给项目目录或路径上的父目录设置显示名，也可以将其固定在设备下。各项偏好按 Host 和原路径独立保存。分组有自选图标、显示名或固定位置时，即使只剩一个成员仍保留。清除偏好后恢复自动规则。搜索兼顾显示名和原路径。保存失败保留草稿。展示变化不登记项目、不改文件名、执行目录、归属、权限或工作面。
  - 点分组头只切换展开状态。折叠后提示当前项目所在组，按原工作区、话题成员与已确认的 Region 绑定汇总隐藏成员，重复引用同一 Agent 只计一次。展开的项目行仅显示自身活动。图标沿用[目录图标](#用户图标与近期活动)的选择和恢复操作。沿路径段查找祖先，目录增加时不逐对比较项目。
  - worktree 不进这棵树。新建 worktree 的默认位置是 `<repo>/.worktrees/<branch>`，天然是子目录，但它已经是所属 Project 内展开的一个 Workspace；再按路径包含关系把它变成子节点，同一个目录就有两套嵌套。worktree 只归它的 repo，树只表达 Project 之间的真实嵌套。

- 分组与缩进只改变呈现：它们从原 Workspace 的路径与 Host 身份派生，不新增第二份 Project 注册表，也不把层级写进配置。路径是唯一事实，用户在磁盘上移动目录后，树随之变化。

#### 设备与项目入口

- **各设备已打开和正在浏览的 Folder 共用项目行和右键菜单。** 相同事实和可用能力对应相同操作。设备接入方式只决定从哪里取得目录事实和执行目标，不能自行裁剪菜单、折叠或搜索字段。右键名称、路径或图标，以及从行上用菜单键或 Shift+F10，都操作该行，关闭后焦点回到原行。复制路径保留原设备地址，分支以该行确知的工作区为准。菜单沿用项目的已有能力，不能把远端目录当成查看端的本地工作区来执行操作。

- 左侧 Project Rail 的项目行支持“从侧栏移除视图”。这只撤销该 Project 的 Workspace 注册与导航入口，不删除磁盘目录、文件、布局、Session 或正在运行的 Agent；移除当前项目后应落到仍可用的 Scratch/其他 Project，并保留 Runtime 中未被停止的事实。 在其他设备上已打开的目录也可加入跨设备项目组。对这些目录移除视图只收起当前查看端的目录入口，保留组内引用、远端登记、草稿和原工作面。移除前开始的读取和重启均不自行恢复入口，显式再打开原目录时恢复显示。

- 当已登记的本地 Workspace 目录被移动、导致 Explorer 报 `Could not read workspace` 时，错误面必须提供“选择新目录/重设路径”出口。重设更新原 Workspace 的路径并保留 Workspace id、Session 归属与已有工作面；取消选择或选择失败不应清空原记录。仅把失败重试留给用户是不完整的恢复路径。

- Projects 必须能区分项目、路径自动聚合分组与实际目录；父子关系可扫读。项目图标的来源与优先级只见[用户图标与近期活动](#用户图标与近期活动)。分组仍是路径派生事实，不新增实体。
- 活动提示应直接说明正在运行的 Agent；通知必须能解释哪个 Agent 在等什么或出了什么问题，悬停显示明细，点击直达对应会话。已读提醒可消退，但尚待回答的请求不可伪装成已解决；查看后继续显示明确的待处理原因，处理后由 Session 事实自动消失。

- **文件树目录是可操作的项目入口**。目录右键菜单提供“作为项目打开”：把该目录注册为新项目并立即切换到该项目；动作只对目录显示，复用既有 Workspace 创建/选择 seam。通过设备工作面访问的目录沿原设备核对和登记，打开其准确 Space 和 Zone，不要求在查看端重复配置 Host。原登记回执未知时保留原请求和失败原因。复查只读，能确认唯一位置时可直接打开；原设备确认仍需登记且目录身份一致时，用户可明确再次登记。复查和重开应用均不自动重发，晚回复不抢走后来选择的工作面。失败时保留当前项目，并用持续可见的服务窗提示说明恢复动作。

#### 工作线切换与注意力

- Workspace Tools 的工具选择和工具创建必须各有清楚作用域，有创建动作的目录与功能区就地提供创建入口，顶部不叠两层图标或多余标题。Agents 的就地 `+` 打开已有 Launcher 让用户选择 Executor；Files 已有 New File、New Folder 和刷新动作继续在文件工具的原上下文生效。不为所有工具发明一个无定义的通用 `+`，不因收敛标题重写文件树，没有可用创建动作的工具不显示假按钮。Browser 的创建、导航与管理在所在工作面就地可达，各入口复用同一 Browser 动作与配置 owner；不以管理操作强制进入 Survey。项目 Browser 的「在 Survey 进一步研究」创建及成果整理只见[《Survey、临时 Zone 工作面与知识入口》](knowledge-workflows.md#survey临时-zone-工作面与知识入口)。工具切换、菜单开合和创建失败保留原工作面与健康 Session。视觉层数和重复标签约束归密度 SSOT[《顶行与 Tabbar》](../presentation/spaces-and-layout.md#顶行与-tabbar)。

- **Branch/Worktree 条与 Topic 条共用交互，保原资源与空间事实。** 两者都沿“挑一个条目 → 进入原 Tab/Region 工作面”呈现（见密度合同[《控件语言》](../presentation/shared-rules.md#控件语言)）。worktree 的目录与 Workspace 是原资源事实，Topic 的内容身份与 Zone 也是原事实；选择从同一空间图定位准确工作面，Tab/Group/Region 不另复制。共享 Scratch 不把 Topic 降为临时活动 Tab 标签，也不要求另建每 Topic 的 layout 或选中 registry；对象选择、全局未绑定内容及局部落焦只遵守[Topic 导航与成员范围](#topic-导航与成员范围)的同一范围合同。

- **注意力沿导航树上卷**：某一层内有 Agent 需要你时，该层的折叠行也必须表达出来，否则折起来的项目与空闲项目无法区分，"先处理谁"就退化成逐层展开去找。上卷复用同一份 Session 投影与共享状态语汇，不建第二个聚合管线；needs-you 与 error 同时存在时保留两类准确 icon+count，其他安静活动按密度 SSOT[《Project Rail 与 Topic 行密度》](../presentation/spaces-and-layout.md#project-rail-与-topic-行密度)的信息预算渐进展示，不靠颜色猜状态。`done` 不升级为待处理告警，`disconnected` 保持中性。

#### 工作线的读取与切换

Branch／worktree 与 Topic 的列表沿各自现有资源入口读取，不另设 Workspace 的 Branch／Topic × 状态矩阵。全局目标清单与看板只沿 [Goals 行为合同](goals.md)组织，不复制工作线或 Session 状态管线。

同一列表的行、读取状态和刷新动作来自原请求 owner；刷新更新对应对象，读取失败保留已知内容并如实说明，不能呈现为空项目。切换 Workspace 时不得短暂显示上一个 Workspace 的 Topic，迟到回执不能覆盖当前来源。对象进入原工作面的导航、原身份与恢复路径保持。

### 对象树与真实注意力

Space 导航必须同时回答「这是什么、在哪里、是否需要我、怎样继续」，顶栏、分区和对象动作各有明确作用域。

- 左栏从 Motes、All Topics 和各设备的项目进入工作。All Topics 打开跨项目总览。已有 Category 以原身份出现在所属设备的项目列表中，打开后中栏列出该项目的 Topic，选中一项后右侧恢复它的工作面。置顶的 Topic 可从项目行下直接进入。导航分组只投影已有对象，不改变归属。
- 树头「＋」提供跨类型创建菜单。All Topics 只打开总览。Motes 旁的「＋」创建 Mote，设备旁的「＋」打开该设备上的目录，项目 Topic 列表旁的「＋」在原项目中创建话题。打开创建入口保留原折叠状态、当前选择和工作面。路径派生的分组没有独立的创建、改名或删除动作。
**热度按准确成员汇总。** 使用原 Session 的 working、needs-you、error、idle 与 completed 事实。无真实活动不显示热度，读取失败不推断空闲。

1. **确定成员。** Topic／Mote 依据 Core 的 Zone、Tab、Region 关系，保留全部合法外来绑定。后台协作者核对原 Host 和持久内容来源，不从 cwd 或共享 Scratch 推断。相对目录以准确内容根解析，不直接与 Session 绝对路径比较。Folder 沿 Workspace／Project 归属。同名、相邻目录或另一 Host 都不能串状态。
2. **汇总与进入。** 折叠分区或父目录时汇总所有隐藏后代，同一 Session 不重复计数。需要回答与错误并存时两项都可见。展开可看准确分类并进入原 Session。
3. **限制订阅。** 只订阅所属 Session 的时间线。空对象不增加消费者，无关时间线不唤醒控件。工作量随已加载对象与相关 Session 增长，不逐行扫描所有 Session，不另建轮询或状态账本。
- 标记由用户拥有。Topic/Mote 的 pin 操作与既有 Topics 总览复用同一 `pinnedItems` 与 toggle owner，标记在 Mote 树行及 Topic 分类页／总览行中可读、可操作、可撤销；已有 Branch pin 仍从属于原 Folder。只在该项目内有唯一已注册的匹配工作树时直接进入。多个匹配时由用户按目录选择，没有匹配时可主动打开原项目的分支列表。保留取消置顶入口，点击分支名不自动切换 Git 分支。pin、选中与运行状态表达不同事实，不能相互冒充。热度变化不重新排序对象；沿用已有用户顺序和置顶规则，保持空间记忆。
- 分区开合、查找、pin、密度和人格入口不改写 Session/Run、Tab/Region 或布局；查找继续暂时显示命中上下文并在清除时恢复原折叠与滚动。进程重启后保留原对象、分区折叠、pin、密度、选中及工作面，并沿既有恢复路径继续原 Session；探测或显示信息失败按原服务窗合同保留健康工作面。顶部层数、左缘、折叠字形与无连线层级的视觉约束只定义在 surface-density[《Project Rail 与 Topic 行密度》](../presentation/spaces-and-layout.md#project-rail-与-topic-行密度)；调整这些外观不能改写对象归属、工作面、焦点、Session/Run 或健康 Agent 的可用性。

### 用户图标与近期活动

Category／Topic等对象头像的公共preview/read/save沿同一原对象、资产与配置发表owner，完整动作区分素材准备、不可变PNG保存、选择发布与原operation查询；新操作由真实上下文提供原actor并绑定原operation，不接受JSON自报主体，旧无actor记录只保旧来源而不补造历史。不能只公开上传helper就称头像已发布。Mote与其他对象复用已有发表／原结果算法，不另造图片Store或对象身份。target与object key由原Category／Topic事实核对，调用参数不授予目录访问或本人批准。普通icon选择保持准确配置CAS；当前选择与历史发表ACK分开，未知操作不重复保存素材或另选目标。

一级归属、身份槽、分类与聚合组的辨认、pin 尺度和目录背景的视觉约束唯一见 surface-density[《Project Rail 与 Topic 行密度》](../presentation/spaces-and-layout.md#project-rail-与-topic-行密度)。

- Mote、Topic、Folder 共用用户拥有的图标选择、恢复自动和显示规则。手动选择优先于已有自动项目图标或自动身份，树与 Topics 总览消费同一选择；自动图标稍后读到不能覆盖用户选择。恢复自动只撤销该对象的手动选择，不修改标题、Topic 内容或已有项目图标。
- 手动图标属于 Desktop 客户端的持久界面身份元数据，沿用现有唯一保存与恢复 owner，不进入 Core/ctxmux、Runtime 配置或 Topic 内容。身份由 Host 与对象的绝对持久目录共同确定：Folder 围绕原 Project 目录，Topic/Mote 围绕其持久 Topic 目录；名称、分类、当前 Session 和工作面都不构成身份。改名、Topic 转为 Mote、进入同一 Project 的 worktree 不丢失选择；不同 Host 或不同持久根下的同名对象不串图标。
- 图标动作在已有对象菜单中可达，鼠标与键盘使用同一紧凑选择面；可预览、选择、恢复自动和取消。保存失败保留选择草稿与原工作面，明确指出失败步骤并可重试，不能假装保存成功后关闭。保存请求的成功不冒称磁盘确认；进程重启后的实际读回才证明该选择恢复。一次保存不覆盖另一个对象的选择，也不丢 pin、布局或并发工作面变更。
- 已登记 Folder 与[原设备主目录](#设备主目录工作面)相同时，自动身份直接表明主目录所在设备。仅使用原 Host 确认的目录，不从名称、显示的 `~` 或当前连接状态推断。不为找图向主目录下递归扫描。手动选择仍优先。
- SSH、Mesh 直连和经 Relay 的项目仅在对应目录展开、行可见时按需向原设备请求外观。使用 `space.inspect` 的 `presentation: "appearance"`（CLI `space inspect --space ID --presentation-appearance`），只取准确 Space 的外观，不读取 Agent 状态、历史或回顾。原设备在已授权的项目目录内沿用有界图像发现。目录列表不批量传图，不因图标登记项目、授予文件访问、探测其他设备或改用本机同路径图片。
- 合并同一来源和项目的在途读取，限制并发和缓存，不轮询。隐藏、折叠或来源变化时释放不再需要的读取，迟到结果不能覆盖其他项目或手动选择。区分确认无图和当前未取得，旧设备不支持、拒绝或读取失败时保留原目录与可用操作，允许重新读取。
- 图标选择不改变导航、折叠、pin、真实注意力、排序、Session/Run、Tab/Region 或焦点恢复。重启保留对象选择及原工作面，显示与保存失败仍按既有服务窗合同保全健康 Agent。

#### Folder 图标的近期活跃色调

近期活跃只辅助 Space 中 Folder 行首的彩色自动项目图像，以及确认无图时的自动字母牌（见下文[无图 Folder 字母牌的身份色](#无图-folder-字母牌的身份色)）；Topic 字母牌、Mote 类型图形、手动线型图标和其他表面的项目身份沿原规则。三档视觉与时间边界唯一见 surface-density[《Folder 自动图像的近期活跃色调》](../presentation/spaces-and-layout.md#folder-自动图像的近期活跃色调)。

- 近期活跃依据本 Project 所属已加载 Agent 的最后确认语义观察，沿 Core 已保留的原生 Hook/ACP 活动事实，不在图像层重复判断语义状态。当前状态未知不否定一次真实工作观察；「近期未知」指缺少可信活动时间。进程健康、仅打开或切换、后台探测、终端字节、文件时间与显示刷新都不是该来源，重复快照不生成新活动。只有有限、正数且不超前的既有时刻可表达年龄；时间未知、无效或超前时不编造当前时间，也不把安静外观称作「从未活跃」或已证实超过某个时长。
- 同一 Project 的所有 worktree 共用所属 Session 的最近可信时刻；按现有 Host、Project 与 Workspace 归属，不能因同名、相邻目录或折叠而把独立子 Project 的活动算到父 Project 图像上。折叠后的尾部注意力仍沿原汇总规则，图像的近期程度不改变该规则。
- 色调只辅助表达最近确认观察的年龄，不代替当前选中、真实运行状态、需要回答或错误；图像来源、手动优先、对象顺序、导航、工作面和健康 Session/Run 保持原事实。不新增持久活跃时间、权限或状态 owner；显示更新只消费已有相关事实与时间边界，不增加后台轮询、时间线或终端扫描。

近期色调必须在实际使用的 Space Folder 行上成立：已有彩色自动图像且所属 Agent 有近期可信观察时，该行必须消费这一事实并显示对应色调；安装版本、事实传递或呈现链的缺项都不能让所有项目一律落为未知灰态。缺少图像、可信活动时间或显示读取失败时如实区分，不能伪造活动来染色。色调不改变原工作面或健康 Agent。

已有项目图像的发现必须有界，隐藏与临时工具目录不能耗尽扫描预算、遮蔽正常项目目录中已有的图标，也不能让隐藏工具目录的图像冒充项目身份。不因单个项目或厂商增加专用路径分支；真正没有图像时保留字母牌或图形，不能为表现热度伪造项目图像。自动字母牌的身份色与近期程度遵守下文[无图 Folder 字母牌的身份色](#无图-folder-字母牌的身份色)；没有可显示字素时退回中性的项目／目录类型图形。该来源约束不扩大到 Focus、Mote、Topic 或手动图标。

#### 无图 Folder 字母牌的身份色

Space 左侧 Folders 即使确认没有原图，也要从自动字母牌看出近期活跃程度，并保持克制。已有项目图像仍优先；确认无图且名称提供可显示字素时，沿已有字母牌呈现稳定身份色，并消费与原图相同的可信活动时间和三档规则。身份色只辅助辨认项目，不能冒充当前状态、选中、需要回答或错误；未知活动仍明确未知，不因无图伪造活动。

- 身份色由原 Host 与 Project 的绝对持久根身份确定，不随名称、当前 worktree、所属 Session、渲染顺序、焦点或刷新改变；同一 Project 的各 worktree 共享身份，不同 Host 或根各按自身身份派生，不承诺有限颜色绝不重复。重启后仍从同一原身份得到同一颜色，不新增持久化配色配置或注册表。
- 只扩展 Space Folder 的自动字母牌；Topic/Mote 字母牌、手动图标、其他表面的项目身份与没有可显示字素的默认图形保留原规则。探测未完成时保留原未知呈现，不提前闪一枚彩色牌，图像稍后读到时仍优先显示原图。原手动优先、归属、名称、顺序、pin、导航、布局与健康 Session/Run 保留。
- 活跃字母牌沿原相关事实立即更新，实际时间越过边界也无需点击；隐藏或卸载停止无效唤醒，恢复可见校准当前年龄。原图与字母牌复用已有时间边界，不增加活动 owner、轮询、终端或磁盘扫描、每行全局 Session 遍历及无关 Session 消费者。视觉强度、主题可读性与正常/窄栏的约束只见 surface-density 同节。

### Topic 导航与成员范围

- Scratch 使用同一工具槽，内容按明确的对象范围提供。Category 的二级 Topic 目录在选中具体 Topic 后仍保该分类范围；Topics／Knowledge 功能及右侧 Chat 导航见本节下文。明确 Topics 总览与 Mote 保各自对象范围，不能只因它们使用 Scratch 就统一挂上全局 Files + Topics。Topic 来自文件系统，不从打开的 Tab 反推；文件树沿同一公共能力和准确资源根。

- Mobile Topics 目录的非空查询覆盖原目录可发现的分类及具体 Topic，无需先展开分类。以分类 Space ID 和 Topic 已确认的归属组成结果，点击具体结果沿原导航一次进入准确 Topic 和已有工作面。分类或目录读取未完整时保留已确认内容，包括首次全目录查询前从原分类读到的 Topic。查询和工作面共用同一 RPC 来源、同一原 Topic 最近一次成功确认的标题和摘要。失败占位仍表达本次读取错误和覆盖缺口，点击结果保留原工作面。分类列表在空查询时也说明加载和读取缺口，重查保留原分类、选择和工作面。读取中、部分／未知和确认无匹配分别表达。清除查询回到原分类浏览。查询、读取及回执不会改变当前选择、已有草稿和运行。

#### Topic 作用域与目录动作

- **一个 Topic 容纳多个 Agent，不是一 Agent 一 Topic**。同一 Topic 里的参与者关系在磁盘侧以 collaborators 表达（Scratch 文件系统是唯一真相），不另建 UI 侧的 Topic Registry；Topic 之间的切换归 Topic 面板，不靠 Tab 的开合暗中改绑。因此 `topicId` **绝不由 `tabId` 派生**——把当前 Tab 的 id 当作 topicId 会让每开一个 Tab 就凭空多出一个 Topic，与"一 Topic 多 Agent"直接矛盾；目标 Topic 由启动意图显式携带，缺失时不绑定任何 Topic 而非发明一个。

- Topic 条目的目录动作只在内置 Explorer 中展开、选中并滚动到对应目录，不调用 Finder 或其他系统文件管理器。

- Topic 条目的改名是对 `topic.md` 一级标题的语义编辑；`topic--*` 目录、`topicId`、Agent cwd 和 Tab 绑定保持稳定，Explorer 不向这些顶层目录暴露通用 Rename。

- Topic 的「Reveal in Files」明确展开二级栏的 Files，并显示被操作 Topic 的原目录；从当前 Topic 定位另一 Topic 的文件时，只改变文件辅助区的范围，不切换当前讨论、Tab、Region、Session 或草稿。随后显式选择 Topic 时，文件区重新随该 Topic 显示。折叠只收起文件呈现，原目录能力与用户显式偏好仍保留。

#### 切换时保留哪些工作

- **切 Topic 就换它的 Chat/Tab 工作面，和项目里选 Branch 是同一种体验。** Topic 是 Zone，选择具体 Topic 即打开该 Zone 的成员 Tabs；不能把 Topic 当成 Tab Group，或只切换共享 Scratch 的一个 Group。Group 只组织成员 Tabs 的展示布局，不决定 Topic 身份或成员；Tab 列表沿准确 Zone 成员筛选，同一 Zone 分布在不同 Group 的 Tabs 仍属于该 Topic，原准确展示绑定保留。当前 Topic 的原 Zone 成员、布局和全部合法绑定是投影来源，不建每 Topic 一份 UI Tab 状态。活动 Tab 要属于所选 Topic，不能以未绑定 Tab 仍可见为理由让切换无效。未绑定内容在 Scratch／Topics 总览的明确入口继续可达，不默认混入具体 Topic 或 Mote，也不因对象范围变化而删除、关闭或改绑。

- **对象选择不能被局部落焦清掉。** 树、总览、恢复及公共导航进入具体 Topic/Mote 时都确认准确对象与原 Zone/Tab/Region 引用；在其工作面选择 Tab、Group、Region、编辑文件或继续输入，仍保当前对象范围。已有显式对象选择不被活动 Tab 的旧字段、资源 Workspace 或 cwd 覆盖；无显式范围的通用入口可由准确空间绑定定位，多个绑定返回候选。未绑定、失效或暂未知位置不等于用户选择了全局 Topics；保原对象、内容和服务窗，不退回全部 Scratch。

- **文件数据复用与展示复用分别判断。** Files、知识正文及来源链接沿同一文件 owner 打开准确资源，展示保本次已确认 Topic／Zone 和导航上下文；同一文档在另一个 Topic 已打开，不授予复用该展示或切分类的意图。空 Topic 新建文件页也沿其明确 Zone。重开原文件或应用 Diff 消费本次操作的实际 Tab／Region 回执，不能在异步结束后用新的当前选择代替。原 Zone 和准确既有文件位置已确认时，分类关系未知不撤销原文件阅读或同 Zone 局部导航；新建落点仍守原公共多候选合同，不猜分类。共享文档、原脏稿、其他合法展示与健康执行保留。

- **从当前工作线新建的 Tab 必须继承明确的对象／Zone 展示范围。** 点击 Tabbar 的 `+`、从当前 Tab 打开 Browser/Terminal/Agent，或由 Control/链接创建新 Tab 时，沿已确认当前目标创建和绑定；不能因新建 Tab（代码名 `WorkbenchTab`）退回未绑定。无对象范围时仍可保未绑定，显式指定另一个目标时以显式意图为准；已有 Session 的执行目录与展示归属仍是两种事实。继承不新增布局、Topic 注册表或另一份当前状态。

#### 分类内导航与焦点

- 用户从 Category 的二级 Topic 目录或明确的 Topics 总览点击具体 Topic 后，右侧必须直接显示该 Topic 已有的 Tabs、Region 和焦点；不能只改后台选中项而让工作面留在 Board 或 Agents。Topic 的 Zone 成员与 Group 布局范围沿本节上文「切 Topic 就换它的 Chat/Tab 工作面」一条。
- Category 的 Topic 目录持续位于中间二级菜单。选择具体 Topic 只切换右侧原 Zone 工作面，二级目录保当前 Category 的准确成员、滚动位置与当前 Topic 标记；不换成 Chat 目录，也不在右侧重复铺同一分类目录。Chat／Tab 导航直接沿右侧原 Tabstrip，包含跨 Group 的准确 Zone 成员；明确选择 Chat 沿其原展示位置落焦，保当前 Topic，不猜当前 Group 或第一个位置。
- 二级菜单顶部提供 Topics／Knowledge 切换：Topics 为分类 Topic 目录，Knowledge 复用现有知识搜索与内容 owner。已选 Topic 时检索该 Topic，选中 Category 且未选 Topic 时只检索该项目范围；只有从 All Topics 总览明确进入 Knowledge 才执行全局搜索并标为 All Topics。未输入查询不把全库搜索冒充知识列表，结果保准确来源 Topic；不声称未实现的分类检索范围。切换二级功能本身保检索输入和已确认结果、原 Topic、右侧工作面、草稿与执行焦点，不启动 Agent。层级、入口和密度只见[知识库呈现合同](../presentation/spaces-and-layout.md#topics-知识库的导航与内容层级)。
- 一次点击只建立被点中 Topic 的这一次导航。首次显示可以复用该 Topic 原已选 Chat／Tab／Region；后续元数据读取、后台准备和恢复回执不能再把工作面切到另一个 Topic、Chat、Agent 或其他对象。Chat／Agent 的独立入口只响应自己的显式动作，不冒泡叠加 Topic 行的导航。
- 已有持久化工作面应先可见；读取 Topic 元数据的流程不能挡住已存在 Tabs。读取失败或分类归属、准确工作面位置尚未确认时，保留原内容、工作面与健康 Run，明确说明失败或未知及恢复动作，不能清空 Tabs、猜另一个对象或另建 Session。
- 分类描述的显式刷新复用原分类只读能力，只更新准确原分类的描述；不改变 Core 分类归属、当前选择或工作面。读取仍未知时保留原描述、目录及真实原因，迟到结果不能重放导航。
- 用户随后选择 Category、Topic、Tab、Region 或其他工作面时，新导航优先；迟到的读取、准备或恢复结果可以更新同一对象已确认的事实，不能重放旧导航、夺回焦点。仍在同一 Workspace 不代表旧导航仍有效。
- 键盘切换焦点格时，输入焦点必须到达目标表面，包括异步加载的编辑器。较晚的指针导航取消旧的移焦意图，旧消费者不得清掉更新的请求；隐藏表面在稍后加载完成时不得夺回焦点。
- Leader Topic 浮层的后台准备不能抢普通 Topic 的导航焦点，也不能重复挂载其他 Topic 的终端；重启后保留原工作面。

### Topic 的打开与工作起点

- 打开已有且权威成员确认为空的普通 Topic，或关闭该 Topic 最后一个 Tab 后，直接显示该 Topic 原 Zone 的普通初始 Launcher，可选择 Agent、输入任务并显式启动，不再先点击 New Tab。虚拟初始页不创建持久占位 Tab／Region／Agent；显式创建 Topic 时的原默认 Terminal 创建沿原生命周期。Scratch 工作面与其他 Workspace 一样进入窗口级 registry，Wiki 收纳身份不能把它过滤掉。
- 不同空 Topic 的未发送草稿各自保留。显式启动 Agent 或打开 Terminal／Browser／Note 时，创建目标沿当前准确 Topic／Zone、资源与显示 Group，不能继承无关活动 Tab 的 Topic；相邻 Topic 的隐藏工作面、草稿和健康 Run 保持。原成员尚未加载、原布局缺失或明确原 occurrence 尚未确认仍是未知，保留原引用与可达恢复说明，不能当作正常空态。
- 已有工作面只聚焦原 Tab／Region／Session。重复点击、创建完成后的打开、恢复或另一投影的挂载不能增加第二个默认 Terminal；用户主动分割或打开的多个终端保真实布局，不隐藏、清空或删除健康 Run。
- 启动或准备沿原 loading／失败服务窗，保留 Topic 的可见工作面、原因与可重试动作。重启先恢复既有分割与引用，不重跑首次创建；后台准备固定协调对象时可明确不抢当前目标。
- 关闭入口在当前 Tab／Region 附近可发现，复用原精确关闭／停止、未保存确认与资源处理 owner；取消或关闭另一格不影响未选健康工作。
- Topic 列表行的标题、摘要和主要内容响应同一次 Topic 导航；复制、定位、头像及右键动作独立阻止冒泡，不要求命中孤立小图标。
- 每件事情的 Wiki、资料、产出和 collaborators 铭牌持续保留，存在及耐久参与身份不依赖 Tab 是否打开；真实运行状态消费 Core。用户能辨认当前对象、工作面和资料／参与者归属，Scratch 的资源收纳不成为另一套产品或导航身份。

### Topic 工作面拓扑与在场状态

Topic 的工作面摘要区分 Tab、Region 布局及内容身份，使用原 Workspace／Session／Timeline 的真实事实。Tab 顺序、标题、Region 边界、Executor、surface 类型、最近活动及焦点均可核对，不另存布局、活动或 Session 状态。

Tab 身份缩略图与 Region 检视复用同一只读呈现能力，调用方提供本次准确 Tab、Region 几何与原内容身份；Topic 的成员聚合、导航选择和后台 Agent 名额仍由各自原 owner 持有。检视某个 Agent 时，只强调被检视 Tab 中已确认绑定该准确 Host／Session 的目标 Region；这与当前 Tab、全局活动 Region 和 Agent 状态分别成立。同一 Session 的多个合法位置保留各自 occurrence，位置或执行身份未确认时不按名称、裸 SID、当前 Tab 或列表首项补猜高亮。悬停或键盘检视只阅读原资料，不切换工作面、重排布局或控制 Session／Run，也不由空间图授予执行、输入或恢复资格；不新增布局、历史、状态 Store 或后台读取。

- **收起态**横向呈现该 Topic 全部原 Tab；每张 Tab 只占一个紧凑缩略图位，不另加总计块或 `Tn`、`nR`。单 Region 显示该内容的身份图标，Agent 使用真实 Executor／头像设计；Terminal、Browser、File、Launcher 使用原类型图标。多 Region 使用原 bounds 比例构成的方形分栏轮廓，每格保留对应内容身份。Tab 数量和 Region 数量仍可在详情中明确核对。
- **导航**按真实 Tab 顺序，每枚缩略图有稳定的独立命中范围。鼠标点击或键盘确认直接激活该 Tab 的准确 Workspace／Group／Tab／Region。当前 Tab 可辨。触摸能明确打开原缩略图的预览，在预览中选择打开才激活原工作面。
- **详情**只使用一个顶层 topology inspector。标题与上下文位于上方，主体按原 Region bounds 绘制所选 Tab 的工作面小地图；每格显示准确 Executor／类型与 Agent 头像，真实名称和最近活动属于对应格，不在地图下重复列同一批 Region。详情不被列表、滚动容器或工具面 overflow 裁掉，靠边时在锚点上方或下方选择可见位置。hover 是快捷阅读，键盘能取得等价信息，Topic 行原打开动作保持。
- **在场状态**把已展示 Agent 嵌入对应 Region，不另列重复头像。没有挂载到可见 Region 的健康后台 Agent 仍在同一行可见可达；已明确结束的进程退出在场名额，unknown／断连不冒充关闭，关闭 Tab 不等于结束 Agent。历史 Session 与 collaborators 铭牌保留。
- **最近活动**消费原 timeline／first prompt 投影中最近可读的用户／Agent 摘要；没有摘要明确为 `No recent activity`，不编造内容或以 Session ID 代替。Branch／Topic 等同形列表使用同一可复用投影组件，仅注入原数据与准确定位动作。

缩略图、头像状态、叠压、选中和详情密度只见[Topic 拓扑呈现](../presentation/spaces-and-layout.md#topic-拓扑与工作面反馈)。

### Topics 知识库的层级与沉淀

Topics 是从日常讨论持续积累知识的入口。临时交流可以先开始，再按实际聚集的主题整理；分类不是开始聊天的前置手续。「自然沉淀」要求知识能被找回、引用、修订和继续讨论，不把全部聊天自动当成已确认知识。

| 公共空间层级 | 知识库中的含义 | 用户面对的对象 |
| --- | --- | --- |
| Space | 知识项目（存储和协议中的 Topic Category） | 工作、学习、Idea 等已有项目。 |
| Zone | Topic | 分类中的具体主题，保有自身知识与持续讨论。 |
| Tab | Chat | 围绕该主题的一次具体讨论，可承载多个 Region。 |
| Region（Agent） | Thread | Chat 内一条 Agent 讨论线，复用原 Region、正文与输入。 |

该映射是确认的产品层级，不是仅替换标签，也不新建聊天、Session 或 Runtime 系统。Thread 不等同于 Session/Run；同一 Session 的合法多位置展示继续成立。普通 Region 仍能承载文件、Browser、Terminal 与 Launcher，不因知识库术语制造虚假 Agent。消息回复形成的子线程并非这里已确认的另一个层级。

#### 分类目录与内容目录

原 Topic Category 直接以知识项目进入原 Host 的项目列表，每个 Space 只列一次。导航不写入分类、不重建归属、不搬文件。点击项目在中间二级菜单显示成员目录，不自动打开 Topic 或 Chat。选中 Topic 时目录留在原位，右侧进入其原 Zone 工作面。[Topic 导航](#topic-导航与成员范围)处理功能组和 Chat。跨分类总览仍可达，使用同一来源。

| 要查的事实 | 以什么为准 |
| --- | --- |
| Category 身份、名称与描述 | 分类有持久身份。原 Host 目录内的 `category.md` 持有描述。明确创建或改名才保存并报告持久确认。标题按字面量处理，取消不写，改名不改目录或身份 |
| Topic 归属 | 只取 Core 空间绑定。分类目录并非成员的磁盘父目录。分别展示两者的内容根，不再用文件记录第二份归属。转移分类保留[原物理目录](motes-and-coordination.md#topic-与-mote-的物理目录) |
| Topic 身份和内容 | 改标题、Chat、分类或目录外观都不换内容身份和 Zone。保留 `topic.md`、Wiki、资料、产出、协作者、pin 与工作面。[Note 的正文、结构与来源](knowledge-workflows.md#recallnotebook-与块知识)仍独立持有 |

**默认归属和读取未知必须分开。** 旧内容未明确归类或新讨论未指定分类时，在 [Inbox 默认项目](project-workspaces.md#inbox-默认项目)可找回并继续讨论。已有分类保持原样。不能猜标题、强建工作／学习／Idea 目录、隐藏旧条目或要求先搬目录。读取暂时失败时保留绑定与引用，不写回 Inbox。全局新建话题时说明默认项目，名称未确认时只标明默认归属。项目内新建始终指向当前项目。原设备或项目描述无法确认时在操作前说明原因，保留读取已有成员、重新获取描述或回原设备操作的路径。

**一次新建只产生一个话题。** 同一窗口从项目首页、话题目录或树头菜单向同一个项目新建空话题，首次请求未返回时重复点击共用该次结果。默认项目的显式选择和默认入口指向同一目标。其他项目、复用已有目录、预备资源和启动 Agent 各自独立。失败后可重试，错误保留在发起项目。用户重新打开原概览、切到 Knowledge 或转去其他地方后，迟到的回执保留已完成的写入，不夺回前台。

#### 已有 Topic 的转换与转移

**适用范围。** 已有分类本身已是 Space。把它显示为项目无需执行下述转换。下述转换只处理更早期每个 Topic 都是独立 Space 的数据，用户主动转移话题则只改指定归属。

**本地内容承接新层级。** 旧 Topic 的目录与原内容身份保持，`topic.md`、Wiki、refs、outcome、协作者铭牌和任意用户文件保全；原 Home Zone、Chat/Tab、Group、Thread/Region、全部合法展示、文件逻辑引用、pin、图标、输入草稿与脏文件保留。旧 Topic-as-Space 导航节点按精确名单一次转换到 Category→Topic，旧目录 Space ID 保为 Topic 内容／来源身份，不作为另一套可导航 Space 并行保留，也不保留永久旧导航解析或分类 registry。Mote 的原 Space/Zone 与 Scratch 全局 Zone/Tab 不进入此转换；未绑定 Topic 的内容继续通过明确全局入口找到，不默认塞进 Mote 或丢弃。未明确归类的旧 Topic 原样进入 Inbox，不复制正文或强制重组用户知识。

层级转换必须可核对、可重入：改动前保留原图、内容清单及受影响元数据并预演精确改动，再经同一业务 owner 以 Core 的 exact-revision 提交；陈旧 revision 拒绝本次写入，并发或未知结果不覆盖较新工作。未确认回执按同一对象与操作核读，不能盲目重放创建；重启读回同一图，已完成的转换再次执行不产生改动，旧图的保存不能复活过时导航。分类转移及层级转换不搬执行目录、不停止或重建健康 Session/Run；已授权的物理目录承接及临时旧文件地址仍只见[《Topic 与 Mote 的物理目录》](motes-and-coordination.md#topic-与-mote-的物理目录)，不与永久旧空间 owner 混同。

**整体转移 Topic。** 用户或获准的 Agent 从分类二级目录或 Topic 内选择同一操作，核对准确 Topic、当前归属和目标 Category。无需先开 Chat 或启动 Agent。两处共用公共能力与原转移 owner，不在 UI 另存关系。

| 本次结果 | 归属与工作面 |
| --- | --- |
| 取消或目标身份矛盾 | 取消不写入。Core 按原内容身份拒绝错误目标的这次写入，保留内容、知识、工作面、健康执行及核对和恢复入口。人格文件缺失或单次 Host 元数据变化不能把已确认 Mote 降为普通 Topic |
| 关系已应用，保存未确认 | 分别报告应用和持久回执。保留原引用、当前工作与核对／重试动作 |
| 已确认转移 | 原 Topic 的 Chat、Thread、知识和来源在目标分类可达，源分类不再列为该次转移的原成员。只改分类关系，不复制内容或移动 Agent。保留 Topic、Zone、Tab、Region、Session、Run、cwd、布局、草稿和其他合法展示绑定 |

GUI 与 CUI 经共同空间应用边界协调同一原 Zone 的选择。原父绑定仍合法就保留。唯一新分类确认后保留原 occurrence。多个候选或未知时保留原工作面并说明。跨分类引用不构成转移，多分类同时作为主归属的规则另行确定。

#### 知识条目编辑与恢复

**讨论与可复用知识分开可读。** Topic 同时保有原 Chat 和已沉淀知识；知识可以是笔记、结论、资料或原内容引用，不要求每次交流先写文档。条目保可确认的来源 Topic/Chat/Thread、Note/Block、Notebook、Survey 或项目资源，以及确认范围与修订事实；事实、推测、提案与已确认决定不得混成同一种结论。可以回原来源继续讨论、更新原知识，内容正文仍由原文件／笔记 owner 持有。Wiki 注入与普通知识资料是不同用途，继续遵守[Topic Wiki 注入合同](motes-and-coordination.md#wiki-与应用协调指令)；新增条目不自动变成整库 prompt。

**桌面知识编辑。** 打开时冻结原 Topic、条目、已读修订及已确认的 Host、Workspace 根、Topic Zone 与实体目录。公开读写在同一次 Host 资源定位中核对。列表和搜索把实际读取的资源交给结果及其编辑器，不能用后来同 ID 的观察补锚。Files 按原实体目录和原 CAS 写入，目录失踪不能视作条目缺失。

| 编辑过程中发生什么 | 如何处理 |
| --- | --- |
| 未改动或请求退出 | 未改动可关闭。有改动时 Escape、遮罩、取消都先确认。继续编辑保留焦点与原稿。明确丢弃只清本地稿，不能撤销可能已生效的保存 |
| 切 Topic、切范围、Quick Switch 或刷新 | 按实际 Zone 与目录保留原稿、在途写入和未知结果。读取失败、冲突或实体换绑不重置原稿。晚回执只处理原稿，不抢后来选择和焦点 |
| 明确保存或被拒 | 仅明确保存才写原 Host。已拒绝则保稿并解释原因。参数在写入前被拒时，允许同稿更正后明确再保存 |
| 保存回执未知 | 只读核对原条目。同一正文只能确认当前内容，原提交仍未知。仅原写成功回执自动完成。用户可明确采用已保存内容，保留晚输入，沿已读修订继续编辑 |
| 考虑再次提交 | 原修订未变，或已确认原目录里新条目仍缺失，用户可沿原 CAS 明确再提交。其他变化或未知时保留原稿、未确认结果与核对入口，保持工作面可用 |

**桌面知识草稿的恢复。** Desktop 沿[本地持久化合同](persistence.md)保全表单、准确来源、目标、原条目与修订、新建条目身份和未确认请求。重挂、重开与进程重启后，在原 Topic 的知识入口或原来源的收集入口可接回原稿，不能按同名、同 ID 的其他位置带入。恢复读取与保存回执都不能覆盖较晚输入；提交中可继续编辑，原提交确认后仅完成对应内容，新输入沿该条目的新修订保留。未确认时先核对原请求，不自动重放。保全失败时说明受影响的原稿并可重试，不影响其他工作面。单稿编辑只持久化该稿的变更，不随无关知识和会话规模重写历史。

#### 知识来源与使用范围

**知识使用与维护方法。** 普通 Topic 的公共方法入口须说明共享上下文、Wiki 注入、来源资料、成果与可复用知识各自的存放职责，以及怎样查找来源和更新相关原知识。默认沿用已有结构：`topic.md` 保简短当前上下文与知识链接，`refs/` 保来源，`outcome/` 保可复用结果，`.agents/` 保简短协作者交接；不强制迁移已有组织方式，也不要求把同一内容复制到多个入口。讨论形成可复用决定、更正或结果时，Agent 应评估需要保留或更新的内容，保准确来源、日期、适用范围及确认程度；已确认且需要持久更正的内容不能只留在后续聊天，让旧结论继续作为当前知识被引用。维护沿同一原知识／文件 owner 与修订保存路径，未保存、冲突或未知如实表达，不以口头承诺代替保存事实，也不将全部聊天自动入库。新旧对象的方法可发现性、原 AGENTS 保全与 Session 采用边界只见[会话入口与原文件记忆](motes-and-coordination.md#会话入口与原文件记忆)；Mote 的合作与记忆方法仍归[原 Mote 方法 owner](motes-and-coordination.md#wiki-与应用协调指令)，不在普通 Topic 另定义一套。

已选 Topic 的分类与身份说明分别消费原 Topic 元数据，知识列表和原文独立消费对应的知识与文件回执。元数据尚在读取或读取失败时，已返回的准确知识仍可立即打开；迟到的说明留在原 Topic。

知识发现的覆盖范围与读取健康分开表达。达到结果、候选或字节预算，以及原 Files 明确省略的候选，只证明本次发现不完整，不证明整个 Topic、原文件或 Agent 故障；显示已展示数量，不冒充完整总数，也不声称尚无回执的后续分页。沿原结构化原因区分部分发现、实际读取失败与未知，不从展示文案猜状态。混合结果保可读条目、原准确来源、失败与恢复说明；空的部分观察不冒充没有匹配。收窄查询和打开准确原文件仍可达，不以反复刷新、无界扫描、提高预算或隐藏错误消除提示。

**其他工作面的内容能流入 Topic。** 在 Survey、Folder/项目、Mote 或其他讨论中，用户及已获授权的 Agent 可以选择有价值的原内容或研究范围，指定已有 Topic 或明确创建新 Topic，然后保存引用或派生知识。操作说明来源、目标、所选范围及是引用还是新内容，保原资源和未选内容；不因浏览、聊天或创建 Browser 自动收集全项目、全文历史或 Mote 记忆。Topic 内的 Agent 也可按真实授权访问相关项目，将所得结论及依据保存回同一明确 Topic；读取项目、得出结论、写入成功分别如实表达。

**收集引用的确认点。** 从原工作面收集来源时，选择新 Topic 与继续编辑只准备本地草稿。明确保存之前逐层取消不创建 Topic、Zone 或知识。保存时先按确定的身份创建目标，再沿其准确资源写入知识。创建未确认时可核对原目标，重复提交不得另建同名对象。目标已创建而知识未完成时说明这两个结果，可在原目标继续保存；丢弃本地稿不删除已创建的对象。保留原来源与未选内容，收集引用与整项研究成为 Topic 的操作分开表达。

Survey 的整理入口沿[《Survey、临时 Zone 工作面与知识入口》](knowledge-workflows.md#survey临时-zone-工作面与知识入口)继续。普通 Topic 对应 Zone，不能再把另一套 Zone 嵌在 Topic 下；整项研究成为新 Topic 时保原研究 Zone 身份，加入所选 Category。整理到已有 Topic 时，以原内容引用、知识条目或准确 Tab/Region 展示关系进入目标 Topic，原研究 Zone、Note/Block 和其他绑定保留，不压扁研究布局或复制生命周期。

普通 Topic 的公共发现沿原内容 owner 返回其原 workspaceId 与 spatial inspection 的 contentIdentity；二者缺失时目标保持未知。头像 target 复用这些事实，不从 Zone ID、目录路径或显示位置推导对象 key；Category 对应原 categoryId/spaceId。PNG 的 saved 回执须绑定可信本次 reader、原 publisher 与完整原请求 hash；其他主体的同 operation 历史与旧无主体记录仍可查询，不能冒充本次提交确认。

**CUI 将 Topics 用作真实知识库。** 人与 Agent 经公共控制界面发现 Category/Topic，按范围搜索与读取知识及来源，创建讨论／知识、修订条目、转移 Topic 归属，并读取真实结果。GUI 与 CUI 消费同一内容、关系、权限与修订 owner；返回可继续寻址的稳定 ID、来源和准确目标，不从调用者 cwd、最近 Tab 或默认 Mote 猜目标。歧义返回候选，局部读取失败表达部分／未知；准确内容或资源 owner 不可用时只报告本次操作未知，未知保存不冒成功，也不盲重放创建。按原准确 Topic 发起的 inspect 与知识读取，在该 Topic 晋升为 Mote 后接续到同一对象并返回其实际类型，规则只见[《完成以后，接着原来的事》](companions-from-work.md#完成以后接着原来的事)。并发编辑沿原 revision-aware 保存与冲突合同，写入不隐式启动、发消息或续跑 Agent。具体命令、权限粒度与存储格式归公共接入合同；这些设计要求不声称当前 CLI 已交付全部知识能力，公共接入与分层仍见[《公共控制与跨客户端接入》](public-control.md)。

**Mote 与普通 Topic 分开组织。** Mote 是带持久人格的协作对象，继续作为自己的 Space；Topics 是知识组织入口，普通 Topic 是 Category 中的主题 Zone。复用公共文件与工作面能力、具有全局工作能力或共享 Scratch，均不使普通 Topic/未绑定 Tab 自动属于某个 Mote。成员可包含通过原空间关系明确绑定的外来内容，不能按 cwd、标题、相邻位置或所有 Scratch Tab 猜成员。Mote 的选择、恢复和同一对象内操作须保持对象范围，具体约束见[《Mote 快捷入口与当前协调上下文》](motes-and-coordination.md#mote-快捷入口与当前协调上下文)。

### Space 设备目录

在 Motes、Topics 和已有 Project Groups 之后，Folders 按设备连续排列。本机在前，远端按名称排列。已配置 Host、签名 Mesh 发现的设备和已打开的原目录都在这里，发现的新设备无需另开网络分组。只有本机时保留原本机入口。既有项目组、pin、Git 关系、目录归属和选中沿原对象。

按已确认的原 Runtime 归并设备，Host 未绑定时保留独立入口。同名、同路径、同网络或相同的局部 ID 都不足以合并。一个 Runtime 有多条已保存 Host 时分别列出准确名称、主目录、添加动作和目录。各 Mesh 来源独立选择，路径和准入沿[远端访问](remote-management.md#级联路径与工作模式)。合并只改变阅读层级，不自动登记、配对、换路或转移工作面。

- 本机、SSH、Mesh 直连和经 Relay 的设备共用名称、加号与[主目录合同](#设备主目录工作面)。浏览原目录与切换路由有独立入口。仅 Mesh 发现的设备沿所选路径核对原 Runtime 和目录，复用原目录打开及登记回执。目录菜单由准确对象和可用动作决定。主目录路径读取失败时保留原始路径和项目入口，只在原连接上重查。不能据此断言设备离线或工作面失效。
- 可见时按需读取本机签名域目录，可就地刷新。未展开 Mesh 来源不向对端发起目录或权限请求。隐藏后释放在途观察，不轮询。缺少 Mesh 观察保留已有 Host、已知设备与已打开的原目录。网络来源消失时，已打开的工作面仍按原 Runtime 与原位置可找回，不推测新来源。
- 查找覆盖已知设备名、别名、Host、网络域和已知目录，保留命中上下文。同一设备内优先显示项目、分组、工作树和路径本身命中的结果。没有直接命中时再结合设备字段查找，仍支持按 Host 标识和项目名组合定位。搜索、清空、焦点移动和密度切换不探测其他设备、不改变原选择和 Host 折叠。临时展开的远端目录不成为重启时自动访问的指令。

### 设备主目录工作面

Space 中各设备的名称可直接打开该设备当前用户的 home 工作面，零个已登记目录时仍可用。名称同行的 `~` 是明确的 home 导航标记，未知实际目录时也不隐式扩展成执行路径；传给登记或启动的目录仍须来自原 Host 的真实 home 事实。设备名称负责打开，独立箭头负责目录分区折叠，原 `+` 继续打开其他目录；单机与多机使用同一规则。项目是可选来源上下文，不以手动建项目或 Git 仓库作为打开设备的前提。

home 必须由准确 Host 的原认证 Core 只读返回，打开工作面时按原操作重新核对，显示用的缩写不代替打开操作的读取；不能从本机 home、SSH 用户名、显示名或预设路径猜远端目录。设备仅改显示名不改变进行中的 home 读取或导航目标；准确路由配置发生变化时仍须拒绝该次操作并保留已有工作面。复用原 Host 与绝对目录的普通 Folder/Workspace 登记及 Core 空间身份，不新增主机类型、项目类型或第二套工作面。重复打开或已登记同目录时复用原工作面；原 Tab、Region、分割布局、草稿与 Session/Run 保留，新建 Agent/Terminal 以该设备 home 为默认 cwd，导航不改已有会话的执行目录。

获取目录、保存或打开失败时保留当前工作面与已有能力，以局部 Home 状态说明本次未确认，并提供原入口重试；详细阶段与安全原因在邻近 hover／键盘聚焦中可读，不把 home 失败显示成整台设备或 Agent 已坏；没有 home 事实时保持未知，不回退本机路径或自动提交 Agent 输入。目录读取沿现有按需能力，不因提供设备入口递归扫描 home、批量恢复 CLI 或创建后台 Agent。公开 SDK、Host 设置 RPC/CLI 与 Desktop 消费同一原 Host 事实，权限、原操作回执和未知不自动重放继续成立。

### 跨设备关联项目组

机器分区和来源归[Space 设备目录](#space-设备目录)。目录按原 Host 身份归属，不能混入其他机器的分区。设备暂不可用仍保留其原目录投影，折叠与过滤不改变资源或 Session。

Space 中通过 Git 仓库来源提示已登记项目的跨设备关联，用户手动选择成员创建独立项目组，并可随时解散。Git 识别只提供建议：优先使用 `origin` 的 fetch 来源；没有 `origin` 时只有唯一 remote 才可确定来源。HTTPS、SSH 与 scp 的等价仓库来源统一比较，不以同名、目录名或相同提交猜项目身份，不把 fork 的共同 upstream 当成同一项目。来源歧义、非 Git、无 remote 和连接未知分别如实表达；识别不 fetch、不改 Git，也不阻断手动编组。

项目组有稳定身份、可编辑名称和原 Project 引用，持久组织事实由 Core spatial 持有。成员由用户按工作需要自由选择，不要求来自不同设备或具有同一 Git 来源；同一个 Folder/Project 允许同时加入多个项目组。组自身没有 Host、cwd 或执行资源。已登记 Host、Workspace 和 Git 目录继续由原 owner 持有，缺失或暂不可用的设备不删除组及成员。

存在项目组时才显示 Space 的 Project Groups 分区。无组时通过通用创建入口创建首组。点击组名只展开或收起，选中具体成员才进入工作面。筛选期间展开命中成员，保留原折叠偏好。向右键进入已展开组的首个可见成员，向左键返回组名。每个成员保留机器与目录身份，选择成员沿其原 Workspace 展示原工作面。原目录树中的项目项始终保留且可以直接选择，不能因多组归属任意跳到某一个组。同 Git origin 的关联提示始终位于原 Folder 上，无论是否归组；提示可核对相关机器和目录，不要求据此创建组或把所有关联项目加入同一组。Git 提示与已经归组是两种不同事实，不能共用含义不明的标记。过滤、键盘导航和窄栏也能找到组与成员，并核对完整路径与可读机器名称。

组建、改名与解散只改变组织关系，不改成员目录、执行 Host、cwd、Zone、Tab、Region、Session 或 Run。解散只移除当前组的成员关系，其他组的同一 Folder 归属与当前成员工作面保留。解散提交须携带 Core 的精确组删除意图（[`AgentMuxSpatialCommit.removedProjectGroupIds`](../../../packages/core/src/spatial-graph.ts)）；仅在新图中省略组不构成授权，该意图不授予实体删除能力。

保存 ACK 和普通进程重启恢复原组与工作面；不同组的并发编辑可合并，同组冲突保留原内容并提供恢复动作，不能覆盖他人的组织或因观察失败自动拆组。

### Mote 与共同空间框架

Mote 保持自己的 Space 身份并复用共同框架；其持久人格、SOUL、新会话加载与预制创建只见[Mote 预制与持久人格](motes-and-coordination.md#mote-预制与持久人格)。快捷面与 Work 各有原选择，边界见[导航上下文](#worksurveyrecall-与-mote-的导航上下文)。

## Tab Group 与分屏布局

### Tab、Tab Group 与 Region

三者的定义只见[概念词典](#统一概念与空间寻址)。本节约束它们的布局操作：

- Tab 是一张完整工作面（代码名 View），Tab Group 整理整张 Tab；在 Group 之间移动 Tab 不改变 Tab 内部的 Region 布局。

- Region 是 Tab 内的内容叶位置，可展示 Agent、Terminal、File、Browser 或 Launcher。

- `split`（`left|right|up|down`）只修改目标 Tab 的 Region 树；`new-tab` 创建新 Tab。用户明确给定的目标、Tab 或分屏方向优先；未指定时，Agent 可在已授权的开启范围内依据任务用途、当前布局与可读空间选择，并简短说明。选择与核验见[开启工作面的意图与落点](#开启工作面的意图与落点)，不把未指定位置视为必须再问一次的条件。

- 显示 Workspace 保存 Tab Group 的分割树，每个 Tab 保存自己的 Region 分割树。两棵树使用不同 ID、焦点、resize 状态和操作入口。

#### 分屏调整与持久化

- **可见工作面的控件直接响应本次操作。** 同一准确 Tab 内，Region 的关闭、菜单等控件和分隔线不以预先聚焦为条件；第一次点击执行所点控件的原动作，第一次拖动调整所命中的原分割节点。需要更新选择时在同次操作内完成，不能只聚焦而吞掉动作。主工作面与合法重复呈现沿同一布局 owner 提供操作；内部焦点更新不能换掉正在操作的准确目标或中断本次点击、拖动。原权限、未保存确认及位置未知边界仍由原动作 owner 判定，不从当前聚焦格猜目标。

- **当前分隔线的就地调整。** 双击当前 Tab Group 或 Region 分隔线只将该节点两侧均分；拖动中按 Escape 回到本次起拖比例，并结束本次拖动，不提交取消的中间比例。既有方向键微调保持，键盘可明确执行同一均分；其他分隔线、Tab／Group／Region、内容实例、Session／Run 与原焦点保持。目标或原位置在拖动期间变化时，不把旧动作写给后来目标；原比例仍沿同一持久空间 owner 保存与恢复。

- **眼前的分屏比例必须与已保存布局一致。** 用户或公开 Control 追加、重排及改变分屏比例后，已打开的原 Region 立即按同一布局显示；不能只写持久树、等重启才变成真实尺寸。拖动仍由原分隔条表达当前意图，不被过时投影拉回。同步尺寸保留 Tab、Group、Region、焦点、原内容实例与健康 Run；普通重启在同窗口尺寸与字体条件下恢复同一最终比例和终端网格。

#### 窗口快捷键与终端输入

关闭当前格、按序号切 Tab、分屏与切换焦点格均须支持键盘。默认键位与其他作用域共用 [SHORTCUT_BINDINGS](../../../apps/desktop/src/renderer/src/lib/shortcut-registry.ts)，可配置范围见[快捷键设置](settings-and-observation.md#settings-中的-keyboard-shortcuts)。

| 动作 | macOS | 其他平台 |
| --- | --- | --- |
| 关闭当前 Region | `Cmd+W` | `Ctrl+Shift+W` |
| 按序号切 Tab，第 9 键指最后一张 | `Cmd+1..9` | `Ctrl+1..9` |
| 向右、向下分屏 | `Cmd+D`、`Cmd+Shift+D` | `Ctrl+Shift+E`、`Ctrl+Shift+O` |
| 聚焦相邻格 | `Cmd+Alt+方向键` | `Ctrl+Alt+方向键` |

非 macOS 禁止窗口接管裸 `Ctrl+字母`，保留 shell 的删词与 EOF 等输入。新增键位按实际组合核对终端作用域（含 `Cmd+F/C/K`、`Shift+Enter`）。相邻格按 Region 归一化屏幕几何判定，复用[方向定义](public-control.md#对象地址分享与方向)，不按树深度猜。沿同一判定与落点解析验证[工作面键盘与地址](../../testing/strategy.md#工作面键盘与地址验证)。

持久布局与 Session 的恢复顺序、未知状态保留和启动边界只见[工作面持久恢复与启动边界](session-recovery.md#工作面持久恢复与启动边界)。

### 开启工作面的意图与落点

打开 Agent 和文件都要分清内容用途与空间意图：是否需要和原内容同时阅读、是否需要一张完整工作面、是否需要方便来回切换。执行机制的选择只见[协作执行机制与下属关系](a2a-collaboration.md#协作执行机制与下属关系)；本节只定义空间判断与核验，不新增启动或派发授权。

- **先观察准确的工作面。** 以本次真实展示 Workspace／Group／Tab／Region、可见内容和当前几何判断，不从执行 cwd、旧焦点、Tab 标题或树深度猜位置。新 Tab 与左／右／上／下 Region 都应纳入判断；分割后的宽高和内容用途、原工作面的可用性与焦点影响共同决定选择，不为所有内容固定同一方向，也不为获得空位搬走现有内容。具体内容的落点偏好沿原领域合同，Browser 见[Browser 放置与焦点](browser-workface.md#复用原页面与就近放置)；其他策略由 skill 的建议级 playbook 表达，真实目标歧义仍沿原公开能力返回候选。
- **相邻 Tab 与同屏分栏分别核对。** 用户明确要求某方向的新分栏时，沿[原方向语义](public-control.md#对象地址分享与方向)创建 Region；明确要求相邻 Tab 时，则按实际 Tab 顺序与能力判断。选择新 Tab 时，可以考虑是否需要紧邻来源 Tab，但创建新 Tab、查询邻居与调整 Tab 顺序是不同能力：只使用本次已确认支持的落点操作，不把同一 Group 的新建成功、列表次序或另一对象的参数当成相邻保证。无法直接指定相邻位置时，如实说明实际落点；任何组合操作都须保留原身份，逐步核对回执，不自动搬动已复用的旧内容。
- **原工作与后来的人类选择保持。** 开启、分割或检查不覆盖已有草稿、未保存文件、选区、内容实例与原 Session／Run，不改变执行 cwd。焦点变化应符合本次开启或导航意图；操作会切换 Tab 或焦点时纳入选择并如实说明，不借整理布局抢走交流输入，也不以迟到的核验或焦点恢复覆盖用户后来主动选择。
- **结果以准确落点为准。** 读取动作后的真实展示位置与归属，核对目标 Tab／Region、方向或已请求的相邻关系，再简短说明内容在哪、是否已展示及焦点是否改变。准确落点尚未确认或实际能力不足时保原工作面、内容与健康 Run，明确未知或不满足的范围，不凭计划宣称成功，也不重复创建替代 Session。

可读性与落点辨识只见[开启内容的可读性与落点呈现](../presentation/spaces-and-layout.md#开启内容的可读性与落点呈现)。具体创建、分割、方向查询、移动和失败恢复继续消费[原公共空间能力](public-control.md#agent-自助创建与空间操作)，本节不复制命令语法或建立另一套布局规则。

### 工作面的独立窗口

Survey 与 Recall 各自可以整面打开到一个独立窗口，让用户在主窗口使用 Focus 或其他工作面时继续浏览网页、切换研究、管理 Notebook 和编辑笔记。窗口承载该面的完整导航、当前选择与内容，即使尚未选择网页或笔记也可打开。再次打开同一面会定位已有窗口。两个面可以同时独立使用。点击笔记的 Notebook 面包屑、从网页打开笔记或从笔记打开研究时，导航在目标工作面所在窗口生效，主窗口保留当前的 Work 选择。最小化 Survey 时暂停页面列表和缩略图的展示订阅，恢复后显示最新页面信息。笔记编辑内容在最小化和恢复时保留。关闭整面窗口保留主窗口当前导航；显式返回则在主窗口继续使用该面的原选择和编辑内容。

#### 独立窗口的接管与回执

人可以把准确选定的 Tab 或 Region 放到独立窗口继续工作，并从原位置导航到该窗口或返回原工作面。窗口属于 client 的展示宿主，不是新的 Space、Zone、Tab、Region、AgentSession 或 Run；原 Core 身份、拓扑、绑定与执行 cwd 保持，不通过重开 Agent、复制会话或另起空状态取得独立画面。可编辑文件和 Composer 的未保存草稿、原固定阅读面、暂存选区与输入意图在交接中保全；关闭子窗口前随原工作面回到明确目标，并释放旧宿主监听；另一个窗口的观察或焦点不能代签本窗口已获原生输入资格。

开窗、前台呈现、选择、实际输入交接与持久确认分别报告。创建或交接失败保原工作面可用并说明准确阶段及重试／返回入口，不移除原投影、不终止健康 Run，不把未知回执自动重做为另一窗口。关闭独立窗口只结束该展示，原实体和可恢复数据保留，返回原工作面仍可达；明确关闭的展示不在随后恢复中冒充仍打开。用户退出应用时，Survey、Recall 与其他独立展示宿主随本次应用退出关闭。正常退出与重启保原独立展示、可见范围、窗口几何和原工作面，健康 Run 经 Core 接回；恢复未知沿原服务窗而非替换对象，边界只见[Session 恢复](session-recovery.md#工作面持久恢复与启动边界)。

窗口保活只保留准确原工作面的宿主，不制造没有真实容器的展示位置；原内容返回时落到真实工作面宿主。一次等待结束不取消原交接，也不丢弃晚到回执或重发移动；原操作的实际结果更新公开回执和对应提醒，无关窗口或另一操作的成功不能代签。未确认时说明等待原宿主、输入法组合、窗口文档或实际内容落位的已知阶段；未取得阶段保持未知。窗口告警不得挤占或裁掉整个主工作面，呈现沿[独立窗口的呈现](../presentation/spaces-and-layout.md)。

独立窗口接管 Tab 或 Region 后，原工作面和当前选中的原 Focus 内容区说明同一准确去向，并提供定位现有窗口与召回原内容。Tab 在独立窗口时，Focus 切到其中一个 Region 仍说明该 Tab 的去向，原 Region 留在独立窗口。定位使准确原窗口到前台，召回沿原返回目标归还同一工作面。两者消费既有窗口及文档身份，保留原 Agent、Run、输入与布局。

定位独立窗口的回执需要两项证据：原 Renderer 确认内容仍归该文档，以及原生窗口 owner 在该次定位期间确认同一窗口的焦点。证据可先后到达。另一窗口、后续定位或已退休文档的焦点不归原操作。只有当前焦点或可见性且缺少原操作证据时，当前窗口照常可用，原回执保留未确认，仍可按原操作 ID 读取。主窗口持有原 Renderer，本次定位只需原生 owner 确认同一主窗口及文档代次的焦点。首次回执写入期间到达的原生焦点同样纳入该次定位。

工作面的 DOM、Browser 原生画面与输入资格须沿同一准确窗口 document 交接；主画面之外或没有其他展示位置的原 Browser stage 也消费同一呈现协议，不能将子窗口坐标用于主窗口。同一应用进程内的原生画面交接保留同一网页实例、导航与未提交表单；网页内部状态的跨进程边界沿[Browser 页面记忆](browser-workface.md#browser-工作面)。返回与重启验收须观察真实原生画面所在宿主，普通输入框、DOM 落位或窗口可见不能代签。

公开空间导航与窗口动作消费同一原业务 owner 和精确目标。窗口路由不从标题、cwd、焦点或第一个 Renderer 猜对象；多个受信窗口共享原业务事实，不能各自注册第二个业务控制端点、复制 Runtime 或在过时快照上覆盖另一个窗口的空间与编辑工作。观察和输入成本随相关窗口及实际展示对象增长，关闭只释放本窗口消费者。移动或缩放仅更新该窗口需要保存的几何；显式查询窗口目录时读取当前边界。

窗口调用沿完整路由保留传输认证的原作者；请求正文不能自报作者。某段桥接无法可信传递该身份时，在产生窗口副作用前明确报告该路径不可用，不把设备作者替换成本机用户；保留原工作面、健康 Agent 和其他已授权路径。原 client owner 直接接收可信设备身份的能力不因此撤销。

### 单格临时铺满 Tab 后还原

- 用户读终端或 diff 时，可把当前一格临时铺满所在 Tab 的内容区，再恢复原分屏；其他 Tab Group 和窗口工具区不受影响。只有一格的 Tab 不提供无意义的铺满动作。
- 原分屏树、比例、Region 身份和内容保持原样，铺满不是关掉其他格或重新打开终端。未保存文件、草稿、历史、Session 与 Run 仍归原 owner；隐藏格不可交互，并沿既有可见性约束暂停原生表面及尺寸同步，不把零尺寸写给健康 PTY。
- 铺满跟随该 Tab 的现有焦点，不再保存另一份目标或旧焦点。切到另一格时它成为铺满格；还原保留当前焦点。铺满期间方向导航仍按原分屏几何定位；显式新增、删除、换位、重排或拖动比例先退出铺满。
- 原树、比例、焦点与铺满状态一起耐久保存；普通重启后先恢复工作面，再接回原 Session/Run。变成单格时不保留无意义的铺满状态，未知 Runtime 事实不能删原 Region。
- 按钮、Region 右键菜单、既有快捷键入口和 typed Control 表达同一操作。inspect 区分原布局几何与 Tab 内当前呈现几何：铺满格占整 Tab，隐藏格当前 bounds 为 null；null 只表示在该 Tab 内隐藏，不表示 Region/Session 不存在。布局结构缩略图明确展示原结构。
- 局部显示或尺寸握手失败留下范围明确的服务窗，健康 Agent 仍能输入；铺满/还原不启动、恢复、停止或替换 Run。

### Tabbar 与切换保活

- Agent/Terminal 内容上方只保留一行 Tabbar，不显示第二条 Session Info Bar。
- Agent Tab 使用 Provider 图标并叠加语义状态点；Terminal Tab 使用 Terminal 图标，不能用同形状态点同时表达内容身份。状态点的字形与颜色语汇只见密度 SSOT[《响应式与可访问性》](../presentation/shared-rules.md#响应式与可访问性)。
- Tab 保持稳定可读宽度和单行名称；窄 Tab Group 使用自身横向 overflow、左右导航和自动滚入可见区。
- Active Run 的 Stop 是 Tabbar 内的图标动作，继续使用统一确认和 Core stop owner。
- `Split` 拆分当前 Tab 的内容；移动整张 Tab 使用独立命令和拖拽落点，两种预览和结果不能混用。
- **切回已打开的 Tab 接续原工作面。** 保留原 Tab、Region、内容身份与布局，回访近期工作面时直接显示原内容。保活须满足以下边界：
  - 不可见 Region 里的展示实例停止测量、fit 和渲染。隐藏终端不向原 Run 发起尺寸修改，仍按序消费该 Run 的权威尺寸事实，直到满足显示停放条件。不为隐藏展示新增常驻定时器或监听；资源开销须沿[测试策略](../../testing/strategy.md#资源与故障证据)实测。
  - Region 管理其展示实例的生命周期，关闭 Region 时释放资源。终端的显示停放与原 Run、读位、输入保护见[切回终端与重放](terminal-reading.md#切回终端与重放)。
  - 恢复态不删：真的没有内容可显示时（首次 attach、断连重连、replay 有缺口），仍如实显示正在恢复，不用空白终端代替说明。
  - 隐藏格保留可测量的尺寸且不占文档流：切回时直接按原行列数显示，不先额外 fit 一帧；隐藏格不能挤压活动格。当前实现机制见[Terminal 运行时《隐藏工作面与冷停》](../../architecture/terminal-runtime.md#4-隐藏工作面与冷停cold-park)。
- **切换 Project 或显示 Workspace 也遵守同一保活合同。** 窗口级 owner 保留所有已打开的工作面与 Session Region。回访近期工作面应直接接续原内容。关闭工作面、删除 Region 和明确停止 Session 各自沿原 owner 释放对应资源。
- **阅读保护只处理该工作面实际持有的阅读与输入。** 没有本地选区、也无需恢复原输入焦点时，普通内容更新不反复检查全窗口选区。原有选区、滚动与迁移后的输入恢复仍须保留，后来的人类选择优先。
- **保活不等于无限常驻重资源。** 活动显示 Workspace 与近期访问的工作面保持 warm，回访不触发恢复态；长期隐藏、超出明确热保留数量的 Terminal、Monaco 与 Browser surface 可以停放（cold-park），前提是该 surface 有可验证的重建或 replay 路径，且停放不切断 Core Session/Run 事实。停放必须有闲置时限、数量上限与冷却期，避免在项目来回切换时反复卸载和挂载；语义 Session、Topic/Region 布局和可恢复的 attachment 归属不得因内存预算被删除。
- **切换项目或 Topic 本身不触发资源停放。** Monaco 仍只在当前显示 Workspace 与所选 Topic 内停放满足重建条件的长期隐藏非活动 Tab。终端按[切回终端与重放](terminal-reading.md#切回终端与重放)判断实际读者与重建条件。Browser 的闲置回收覆盖全部导航位置，规则见[Browser 闲置回收](browser-workface.md#闲置回收与原生资源释放)。

### Agent Region 关闭与身份入口

- **Region 的关闭入口始终可达。** 多 Region 时，原 Region 关闭按钮始终可见、可点击且键盘可达；Terminal、显式 History、待恢复记录与流程告示都不能遮挡它的完整命中区。Tab 关闭成功不能代替 Region 关闭验收。
- History 只保留一个应用入口，使用现有记录阅读与返回 owner，不争用关闭位置。中间的 `Full-screen history` 是 TerminalView 的阅读边界状态告示，不是第二个手动入口，须保留其诚实边界。CLI 原生画面不冒充另一应用按钮，也不能靠遮盖正文掩饰重复内容 owner。

#### 身份与动作入口

- Region 身份与动作沿同一个入口，消费现有 Agent 语义显示名与 Session 事实；用户名称、first prompt、Session label、Provider label 沿既有名字 owner 派生，完整名字与 Executor/Provider、Session 身份沿现 tooltip/可访问名称按需可读。Terminal、Activity、显式 History、冷态内联记录与只读观察共用这一位置；无 Agent 的 Terminal/File/Browser 不制造 Agent 身份。输入区不复制第二名称或身份条。固定 X 与显式 More 保留原完整命中区，长名字先收窄；只读状态仍可辨认。右上自适应角标与正文、命中区的呈现边界只见密度合同[《Agent Region 的关闭与动作密度》](../presentation/spaces-and-layout.md#agent-region-的关闭与动作密度)，原精确 Region 菜单、关闭与 Focus 合并入口仍消费同一 owner，不能以隐藏未知或流程服务窗的三事实换取紧凑。
- Agent 与普通 Terminal Region 的执行 Host 沿原身份入口准确可辨，按需可读原 Host 身份与 cwd。已确认本机不常驻机器标记，已确认远端保留轻量标记，未知归属仍明确可辨；具体图形与密度见同一呈现合同。归属来自原 Session/Terminal 的执行控制事实，空间与执行关系沿[统一概念与空间寻址](#统一概念与空间寻址)；切焦点或移动展示不改变归属，不从显示 Workspace 或同名机器猜执行身份。快照暂未到达的服务面与已结束会话的历史面仍沿原入口提供已提交目标或 Core 保存的准确机器身份；没有记录时如实未知，不根据缺失快照猜本机。已配置 Host 不冒服务健康；标识不另加创建、恢复、输入或停止动作。
- 同一 Agent Region 的右键与 Header More 消费[共享 Agent 菜单组件](agent-capabilities-and-messaging.md#共享-agent-菜单)，通过扩展位提供准确 Region 的上下文与空间动作；实时 Agent／Region 能力、准确目标与原控制器同源，按触发表面的任务组织菜单，不要求整份内容、分组和顺序相同。Take over 的资格沿原 Session／Region 与只读政策，不因分栏数、当前邻格焦点或调用手势消失。Agent 终端正文右键优先提供该正文原有的选区、复制粘贴、查找、路径和输出操作，相关 Agent／Region 动作继续可达；不能用仅含终端操作的另一套菜单切断这些共享能力，也不能为照搬 More 而挤走正文上下文操作。Focus 顶栏操作 Tab 与展示范围，不借顶栏位置隐含操作某个 Agent。
- 正文右键打开后，本次准确终端的上下文工具持续可用，不能在出现后因正常输出、选区事实更新或菜单自身的模态焦点隔离而撤除。弹层为焦点隔离附加的可访问性隐藏不等于终端呈现真正隐藏；准确来源销毁、换 Run 或呈现真正隐藏时仍沿原来源失效边界撤除，旧工具不能继续操作已替换的目标。

#### More 与关闭操作

分组依据动作的后果。复制 Agent 对象链接是首个 Agent 动作。分割和排列等一级布局动作仍直接可达。

| 分组 | 如何处理 |
| --- | --- |
| 资料与维护 | Conversation history 与 Session details 相邻。完整 Session、执行 Host、cwd 和原生来源按需展开。连接设置和维护可收纳，检查原生来源、刷新观察仍可达。来源变更或未知在原入口可辨，详情保留原观察、候选、原因、确认范围和恢复动作 |
| [派生动作](agent-capabilities-and-messaging.md#agent-派生动作) | Take over、Fork current conversation、Pass on experience 与用户动作共用原目录，默认保留原 Agent。分别核对新建与已有接收者。Fork 保留原来源审阅和目的地选择，创建新会话 |
| 生命周期 | Restart Session 和 Stop Agent 作用于原 Run，单独成组，不能从其他菜单操作推断授权 |

More 是应用内唯一 History 入口。菜单沿原 Session／Region 回调处理地址复制、分割、交换和移至新 Tab，不从焦点猜目标，不另造地址格式、配置或后台查询。层级不改变权限、输入资格、身份或生命周期。开关及悬停菜单或 tooltip 不改变终端容器、权威 PTY 尺寸或 xterm 实例。工作量只随本格相关事实增长。

- 从 Terminal 或 Activity 的同一 History 入口进入，原 Session 的记录都必须实际可读，并有明确返回进入前视图的动作；查看和返回不强切 Terminal，不重建原 Activity 或终端，不丢原内容、阅读位置、选区与草稿。返回后键盘能继续操作原视图，较晚主动焦点优先。阅读 History 时，被覆盖的原视图保留状态，但其不可见控件不能进入键盘焦点顺序；返回后原控件恢复可操作。隐藏后的读取和迟到结果沿现持久会话阅读合同处理，不能为入口另建 reader、缓存或消息账本。
- 交换目标中的 Agent 名称与该格当前的语义显示名一致，用户改名与首条 prompt 变化沿[《显示名与身份》](#显示名与身份)的同一优先级链反映。重名按同一 Tab 的视觉顺序区分，唯一名不无谓编号；名称、截断与编号只用于辨认，动作仍绑定原精确 Region 身份。
- 关闭继续走现有精确 Tab/Region、未保存确认与资源处理 owner；关闭展示与停止 Agent 的区别、关闭 Agent 最后一个 View 时的停止或保留确认（分屏 Region 关闭同样适用）、Stop 的回执与核对，以及明确关闭后不得被后台观察补回的边界，只见[关闭最后一个 View](session-recovery.md#关闭最后一个-view)，本节不另定义。同一 Session 的视图切换、History、冷态内联记录及服务窗不另建 Terminal、Session 或 Run。正常与恢复状态、窄分屏、记录面和进程重启后都保持这一合同；无关 Session 不产生额外处理。

### Region 移位入口

Region 的右键菜单必须提供“移位”入口，允许在当前工作面把 Region 与目标位置交换/移动；动作使用统一布局 owner，执行后保留 Session 与 Region 身份，不通过标题或视觉位置猜测目标。

## 导航操作与可读性

### 路径显示与复制

- **项目路径统一遵守路径表示设置。** 所有客户端自行呈现的项目／工作区路径，包括 hover，其正文、摘要、tooltip、菜单与复制同时遵守现有路径样式设置，范围包括 Explorer／Git、相邻 Sidebar／Launcher 和其他确实呈现该路径的 typed metadata；同一准确资源在这些入口采用同一偏好，不再出现正文已缩写而 hover 又露出另一套路径风格。只改变表示，资源身份、原始路径、Host、文件事务、执行 argv 与 Runtime 字节保持；相对路径仍保其真实坐标，不为视觉拼成另一资源。不对文档、Markdown、终端或任意系统字符串猜路径。缩写继续只依据所属主机与真实 home，其他用户、未知 home 和来源不明的路径不猜；原边界见本节路径缩写条目。Explorer 的去重与视觉唯一见密度文档[《Explorer 与快捷输入区》](../presentation/files-and-git.md#explorer-与-editor-的共用头和列表)。

- **路径默认以 `~` 表示已确认的当前用户真实家目录，用户可切回绝对路径。** 复制与显示使用同一偏好。
  - 缩写只在路径确实位于当前用户家目录时发生，判据是真实 home 值而不是路径长相。不得用形如 `任意用户目录前缀` 的正则去猜，否则别人的家目录也会被改写成 `~`，粘给对方时指向错误位置。边界必须是 `home` 本身或 `home + '/'`，不是 `startsWith(home)`，否则 `${USER_HOME}OTHER/x` 会被剥成一个看似合法、实则不存在的 `~OTHER/x`。这条与 Terminal 路径识别的根内判据同源，两侧不得各写一份边界。
  - Space 的目录路径按资源所属设备分别处理。本机、已配置 Host、已打开和正在浏览的 Mesh 目录均使用该设备原 Core 确认的 home，默认缩写。仅该设备明确开启显示绝对路径时用全路径。远端设置未提供时仍沿默认表示，不继承查看端偏好。来源不明、home 未确认或目录在 home 外时保留原路径。查找同时接受原路径和显示形式。
  - 仅对有目录要展示的设备按需读取路径资料，同一设备的目录共用结果。显示不触发打开或登记，不等待资料才允许操作。切换来源不沿用上个来源的 home。读取失败在对应设备提供说明和重试，保留原目录操作。
  - 一个概念一个出口：所有显示与复制路径的入口共用同一个路径表示出口，偏好开关因此对全部入口同时生效，不出现有的入口缩写、有的不缩写。剪贴板写入另有自己的唯一出口，它同时承载终端选区与分支名等非路径文本，不是缩写发生的层；缩写属于“路径怎么表示”，不属于“文本怎么写进剪贴板”。

### 公共空间操作与分享

创建、分割、方向查询、移动、寻址与对象分享消费原公共能力；动作结果、目标歧义及失败恢复只见[对象地址、分享与方向](public-control.md#对象地址分享与方向)和[Agent 自助创建与空间操作](public-control.md#agent-自助创建与空间操作)。终端输出复制见[终端复制范围](terminal-reading.md#终端复制范围与空结果)，不与对象链接混同。

纯展示导航消费已确认的原空间绑定与来源匹配快照，不同步等待无关 Mote、目录或执行器的全量资料发现。刷新与发现由原读取 owner 独立推进，不能成为打开既有工作面的前置门槛；准确父来源缺失或冲突时，仅说明该次目标未知，保留原工作面、草稿和健康执行。导航仍核对准确 Region 的 Session／Host、取消与后来的选择，展示变化不授予恢复、新建或输入资格。

从 Focus 或任一入口进入原空间投影、切换其 Tab／Region 及重启重开，均保留同一来源 Runtime、Space 和 Zone。选择记录不完整时，沿该投影已有的准确来源绑定重取原位置，恢复原工作面及其工具。旧成员由原 Core 确认的同一位置与执行身份仍可用，创建回执不是持续进入条件。同名、相同 Session ID 或上次 Run 均不足以跨来源认领成员。

### 少一步操作

- **能一下解决的，就不要让用户多点一下。** 顶部 Split 和同类仅用于展开选项的下拉入口，鼠标悬停即显示菜单，选择动作只需点击一次；不要求先点开再点选。悬停本身只展示选项，不执行命令。

- 指针从触发器移进菜单（包括间隙与子菜单）时菜单保持可用，离开后收起；禁用入口不展开。悬停不抢走编辑器或终端的输入焦点，Escape、外部点击和选择后正常关闭；点击、键盘与触屏仍能完整操作。同一时刻只显示正在使用的菜单。

- 直接执行的按钮仍直接执行；右键菜单、编辑弹窗与需要确认的动作不改成悬停执行。悬停菜单继续使用既有原生 Browser 让位与资源订阅的开关，不留隐藏遮挡或后台采样。

### 显示名与身份

- Agent 的 Skill 必须能指导它为自己设置用户可读的显示名，并为当前工作区设置用户可读的名称。显示名是可持久化的展示事实，Session、Workspace、路径和其他内部 ID 保持稳定；设置失败要留在当前工作面说明，不得清空工作区。

#### Tab 与 Agent 改名范围

Agent 名描述它正在做的事，Tab 名描述整张工作面。两者分别保存。显示名不进入 ID、寻址键或持久化路径，改名不改变引用。

- Tab 菜单只有一个改名入口。仅当恰有一个 Region、已确认是 Agent 且两者显示名相同时，使用 `Rename tab and agent` 同时编辑原 Tab 与 Session。多 Region、单 Agent 异名或其他类型都只 `Rename tab`。Agent 独立改名留在 Agent 菜单。
- 资格按真实 Region 组成与同一名称优先级判定，不按去重 SID、title Region、截断文字或焦点猜测。保留各目标身份、名称 revision、派生策略与各自写入记录。两者均持久确认才报整体成功。部分完成、冲突或磁盘未确认时说明准确对象和已应用范围，保留编辑稿、工作面与健康能力，不自动重放或回滚另一目标。
- 未指定名称时，只有一个 Agent 的单 Region Tab 默认沿用 Agent 名。增加 Region 后，按成员派生组名，不随 title Region 改变。用户改过 Tab 名后，增减成员不再触发自动改名。

#### 派生显示名与优先级

所有展示共用同一优先级。**用户手改 > 启动时指定 > 从成员或首条 Prompt 派生 > Provider 与 Workspace 派生**。自动命名只更新系统派生值。手动清除保留清除意图，不能靠删键遗忘。

- **首条 Prompt 的派生名优先表达任务正文。** 启动请求以图片引用开头时，跳过连续的开头图片引用及其间空白，从后续正文生成默认 Agent 名；单 Agent 的默认 Tab 名沿同一名称来源。只有图片而没有任务文字时沿原 Provider／Workspace 派生，不以图片路径填名。处理仅用于自动名称提取，原 Prompt 与图片内容保持完整，启动指定、手改名及手动清除保持原优先级。
- **提交派生建议。** Agent 或 Tab 可明确提交派生名，按同一优先级和名称 revision 校验。允许细化原派生名，保护手改、清除、启动指定及来源未确认的保留名。未指定派生时仍是显式编辑。操作者由认证上下文决定，不能凭名称来源冒充人类。
- **读取来源。** 准确 Session 的名称查询给出覆盖名、来源和 revision。空间目录可从同一持久标签提供手工、启动指定、派生建议、保留、首条 Prompt 提取或兜底等分类。缺权威依据或旧端未提供时为未知。只读分类不能证明身份、归属或权限，不按文案猜测，不额外扫描历史或全库。
- **CLI 选目标。** Agent 使用准确 Session ID，Tab 跨显示工作区仍用自身 Tab ID。不能从当前项目或资源归属猜测。改名和清除不改 Space、Zone、Topic、执行目录、Session／Run、位置、焦点或草稿。未观察到 Agent 时报告未知，不推断已退休。
- **核对结果。** 回执分别说明覆盖名或清除、是否变化和保存结果。落盘失败保留已应用名称和原工作面，说明部分完成。可按原 Session ID 只读桌面覆盖名，Tab 名沿工作面查询。Core 会话查询不能替代桌面名称读取。查名不触发恢复，也不证明先前操作成功、Agent 健康或 Session 消失。
- **处理并发。** 手动命名、清除与启动指定均带来源和目标 revision。迟到启动、旧稿、快照与无关布局提交不能覆盖已确认的手动意图。较早回复只推进同一编辑的已确认基线，保留可提交的新稿，不影响取消后重开的编辑。冲突只限本次改名，返回当前名称及可继续的动作，保留原工作面和执行身份。

#### 跨来源改名与确认

Source 名称以原 Source Runtime／Space／Region 和创建 C 或关联 L 定位。Tab 由 Source 原 Tab label owner 写入，Agent 由执行 Core 的原本地 Session label owner 写入。Reach 中 A 独立核权并处理自己的 Agent 名，B 只处理其 Tab 与 L，不补反向连接。

- 原 `agent.rename` 的接收端覆盖保留原语义与记录，不迁移、删除或冒充执行端确认值。定位不授予命名、输入或人类权限。逐跳核对原命名授权，不能借 Terminal、creator 或关联回执升权。
- 只读持久身份、覆盖值和名称 revision，不依赖当前 Run、Native 或 Provider readiness。原本地 Session 已确认且名称文档确实不存在时，只有明确写入可由同一 spatial owner 初始化。读取不初始化，解析未知不算缺失。
- 分开报告原操作、当前名称与本次磁盘 ACK。未知只读原操作，显式 confirm 只确认原文档，不重放改名。保存显示名不能证明原生会话名已同步。
- **读取已保存名称独立于执行观测。** 原名称 owner 按准确 Runtime／Agent Session 返回已有覆盖名、来源、revision 与明确清名；当前 Session 元数据、创建记录或 Run 暂未观察到不阻止这个只读查询，查询不初始化名字文档，也不证明 Agent 存在、健康或原写入已落盘。改名、确认原写入和执行操作继续核对原创建身份及调用者授权；名称读回不能产生这些资格。Focus 的来源卡片消费同一名称查询，不借另一 Runtime 的同 SID、Provider 名或原始 prompt 补造已保存名称。
- **重启恢复保留原名称意图。** 已确认持久的 Agent／Tab 名称、来源、名称 revision 与手动清除意图随原准确实体恢复；冷启动、Runtime 暂不可用、原生身份尚未重新观察到或原生标题读取失败，不使已有手改名退回首条 prompt 或 Provider 派生名。名称读取未知时保留最后已确认的名称并说明读取步骤及恢复动作，不能用原始 query 填回覆盖名，不能为读取名字启动、替换或删除原 Session。
- **Agent 改名同时核对原生名称。** Provider 支持原生会话改名时，Core 通过该 Provider 的原生能力将明确的新 Agent 名落实到已确认绑定的准确原生会话，使原生 Resume 列表能辨认同一会话；Desktop 与公共改名入口消费同一能力，不以终端注入命令或客户端特例代替 Provider 协议。显示名称保存与原生名称修改分别给出真实回执；只改了 AgentMux 显示名不能声称原生会话已同步。原生能力未实现、不支持、目标未确认或调用失败时，保留已应用显示名、原 Session／Run 和工作面，明确未同步的原因及可继续动作。响应未知时沿原改名 operation 与原生目标核对，不自动重放；后来已确认的手改名不被较早原生回执或标题观察覆盖。

#### 命名记录与失败恢复

- **每个改名入口留可核对记录。** Agent、Tab、Topic／Mote、探索名及设置或任务对象的现有改名入口均沿其实际 owner 记录准确目标、operation ID、改前改后、来源、revision／提交边界、发起时间及已知操作者与发起位置。可信身份来自实际认证或宿主调用上下文；调用者自报来源、当前显示名、当前布局和本地用户凭据都不能冒充已确认的人类操作者或历史位置。缺失和外部未归因修改明确记为未知；旧记录不按今天的名称或位置改写，对象删除后仍可按原准确目标读取已有历史。
- **名称与记录只有各自 owner 的提交真值。** Desktop 显示名称与 Core Session／Runtime 身份分开；名称 owner 发布的 revision 决定投影，Renderer 的缓存与全图重基不能成为第二写入权威。Agent／Tab 的名称、来源及记录在所属 durable spatial 提交中一致成立；不同对象无需共用存储或跨 owner 原子事务。独立记录步骤保留 intent 到 applied／failed／unknown 的状态；提交或记录未确认时不声称完整成功，不用 flush 请求或其他数据的 ACK 冒充名称与记录已落盘。
- **可追溯失败保留能力。** 记录失败只影响本次改名；名称、记录或提交结果部分完成时如实说明已经应用、尚未记录或尚未确认的事实及恢复动作，不自动重放改名、回滚工作面或关闭健康 Agent。恢复核对原 operation ID 与拥有者 revision；明确确认动作只对拥有者当前完整数据取得新的持久 ACK，不回放原名称编辑，不由无关保存清除名称未确认服务窗。记录的 applied 与磁盘确认分开，查询旧记录不冒新持久 ACK；不为未知历史补造操作者或成功记录。

## 具体工作流

| 要完成什么 | 唯一行为正文 |
| --- | --- |
| 日常浏览、创建研究、保存到 Recall 或整理到 Topic | [Survey 与 Recall 工作流](knowledge-workflows.md) |
| Notebook、页面、块引用与托管笔记目录搬迁 | [Recall 与笔记目录](knowledge-workflows.md#recallnotebook-与块知识) |
| 在新工作面选择环境、启动工具、委托 Mote 或继续 Session | [Launcher 工作起点](workface-launcher.md) |
| 编辑 Mote 人格、知识与协调职责 | [Mote 与 PMO 协调](motes-and-coordination.md) |
| 查看真实活动、通知和需要处理的事项 | [设置、状态与观测](settings-and-observation.md) |

当前空间持久化与导航机制见[空间状态与导航机制](../../architecture/spatial-state.md)。这些入口消费同一批实体与原 owner，独立选择和执行身份仍按前文成立。

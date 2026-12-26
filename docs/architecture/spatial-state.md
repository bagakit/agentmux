# 空间状态与导航机制

本文说明当前源码中空间事实的 owner、持久化、Desktop 投影及准确导航的公共接缝。整体体系与实体／入口的含义只见[空间模型](../design/behavior/spaces-and-layout.md#空间模型)及[概念词典](../design/behavior/spaces-and-layout.md#统一概念与空间寻址)；源码存在不代表所有设计消费面、实际安装或 Native surface 已通过验收。

## 唯一事实 owner

Core 持有 Space、Zone、Tab、Group、Region 的稳定身份、拓扑、顺序、分割比例、选择与全部绑定，独立于 Electron、React 和图形客户端。客户端持有屏幕几何、DOM 挂载、遮挡和输入焦点；地址索引与屏幕投影由持久关系派生。

没有 App 的远端 Host 仍通过同一公共 API／CLI 保存、查询与管理空间图。加载 Zone 使用稳定身份及原成员、布局，不以某一旧展示地址仍然存在为前提。解除一个绑定不删除实体或关闭 Run；AgentSession、Run 和执行 cwd 分别沿原 owner。

事实模型由 [`AgentMuxSpatialGraph`](../../packages/core/src/spatial-graph.ts) 与 [`AgentMuxSpaceCatalog`](../../packages/core/src/space-control.ts) 定义。空间目录与地址是同一实体图的消费视角，没有独立的 Agent 组织 Space 注册表。资源、Session 和 Run 的身份关系见[系统职责地图](system-ownership.md#身份与位置分开)。

Mote 的公开定位关系由同一 [`AgentMuxSpatialStateStore`](../../packages/core/src/spatial-state.ts) 在原图的 `owned:space-object-links` 元数据中持久保存；原空间锁与耐久写入同时保护定位符、完整目标 tuple 和发行 operation，不另建对象库。`space.link.ensure` 是该元数据的唯一发行入口，普通 graph commit 保留原 owned 元数据且拒绝伪造或重映射；`space.link.resolve` 只读原关系。原 `spaceId`、Zone、布局与执行资源键不因发行地址而变动。公共读取、URI 与旧输入保全规则见[对象地址、分享与方向](../design/behavior/public-control.md#对象地址分享与方向)和[对象链接 wire](../specs/amux-protocol.md#对象链接)。

### 项目工作面的模块边界

[项目行为](../design/behavior/project-workspaces.md#从项目回到原工作面)在下列边界传递同一对象。每次重新观察都保留原目标，新的观察只能更新它有权确认的事实。

| 边界 | 模块职责 | 传给下一步的依据 |
| --- | --- | --- |
| 资源与归属 | Host 确认原文件和 Git 观察。Core `projectCatalog` 在完整图中核对资源描述、原 Zone 与绑定，生命周期操作核对归属和修订 | 展示项目集合、可管理项目或未知、原资源地址。通用空间保存不承担话题管理 |
| 读取与保存 | Desktop 的 `desktopBindingsFromSpatial` 与 `desktopSpatialGraph` 负责可逆投影。布局变化只更新展示关系，保全原描述和冲突 | Core 确认的图修订。局部导航所需的展示值不作为新的归属证据 |
| 选择与创建 | 导航将原 Zone、展示 Workspace 和 Group 交给 Launcher。物化前后分别核对原资源和实际 Region | 同一启动位置、执行选择、草稿版本与请求。上下文工具、快捷键和启动共用这次选择 |
| 恢复与结算 | ctxmux 提供进程事实，Core 确认原 Session 和后继 Run。Main 按 Host 交付观察。Renderer 按准确对象合并事件及回执 | 候选、运行事实和操作结果各自保留。候选可供显式选择，不能代替启动授权 |
| 首页与侧栏 | 从原目录及实际区域成员取有关系的对象，复用 Core 活动语义、任务时间和既有订阅索引 | 只有相应项目的变化触发重新派生。可见性只影响展示工作 |

### Derive 的交接步骤

[Core 的 Derive 目录](../../packages/core/src/agent-derived-actions.ts)按动作与来源数给出目标类型和交接选项。Settings 保存各动作的默认项，Desktop 在明确来源后读取，提交时冻结本次选择。普通任务沿原输入通路投递。[正式接手](../design/behavior/session-recovery.md#接手原会话的工作)按接收者区分两条路径。

**已有 Agent。** 没有创建关系或新增空间位置。Desktop 的 [existing-takeover](../../apps/desktop/src/renderer/src/lib/existing-takeover.ts) 保留完整请求。[Core](../../packages/core/src/public-rpc-takeover-delivery.ts) 按操作 ID 在[原消息日志](../../packages/core/src/agent-global-message-queue.ts)记录双方 Runtime、原请求和交接输入摘要。

1. 跨 Runtime 且需要动态读取上下文时，首次读取沿已核实的来源。Run 或 Runtime 不符就拒绝使用该页。原入口按操作暂存待提交内容，与路由原子写入。
2. 重试须核对原目标和摘要。交付或显式继续时确认接收方持久受理，才释放暂存。只看到接收记录、受理身份待核或恢复后仍待检查，都要保留原件。
3. 核对接收者、准确 Run、输入条件与原会话投递回执。长期路由索引与只读检查不带正文。检查不执行后续动作，恢复后待核的日志也不能推进来源操作。

**新建 Agent。** Desktop 将选择编入 `agent.open` 的 `takeover-agent` 请求。Core 确认接收者创建、交接输入和空间保存后继续原请求。`space.inspect` 只读原回执，已有创建记录仍沿原字段核对。

**处理来源。** [接手执行与检查](../../packages/core/src/public-rpc-service.ts)区分交付、转移 Automation 和关闭原 Run。转移和关闭各有操作 ID。Host 核对转移资格与原事务，Core Stop 核对原 Run。两项都选须先确认转移。新增交接项由动作声明支持范围，原业务 owner 校验并提交。

## 持久化与跨进程观察

Core 状态目录中的 `spatial-state.json` 保存同一空间图；`AGENTMUX_SPATIAL_STATE_STORE` 可指定绝对路径，宿主也可注入该路径。revision 校验和跨进程锁保护并发写入；原子提交保留此前有效文档。读取损坏或不可用不能变成空图，也不授权破坏性覆盖；从保留文档恢复须明确执行。

[`defaultAgentMuxSpatialStatePath` / `AgentMuxSpatialStateStore`](../../packages/core/src/spatial-state.ts) 负责路径、读取、revision 提交、锁与订阅；原子写入沿 [`durableWriteFile`](../../packages/core/src/durable-write.ts)。

Desktop 普通布局保存提交原编辑和最后一次已确认的 revision。Core 在空间锁内校验当前 revision，并在同一次提交中保全已有实体和名称。收到 `SPATIAL_STATE_CONFLICT` 后读取准确的新文档，再按原合并规则提交。提交回执缺失时保留实际尝试的图，依据原文件对账。Renderer 的正常保存无需在提交前另读整图。Desktop 按原挂载 Source 的展示 Workspace 过滤布局，Core 用本次锁内读取的 Tab ID 核对原名称。

原文件解码得到当前读取所拥有的 graph，随后沿原拓扑约束验证。公开结果 codec 在既有协议解码边界执行同一验证。需要隔离调用方持有的输入时，原 parser 生成独立副本。目录查询用原 Tab、Region、Group 和绑定缩小候选，再生成名称及位置投影。查询仍按原顺序保留多个展示位置，也能读取没有展示位置的原实体。

### 指定对象的读取

Main Thread 的发送和回查通过 Host 的原角色与文件 owner 读取 `MOTE.md`，沿 [Core 空间文件](../../packages/core/src/spatial-state.ts) 查询指定 Space、Zone、绑定和原创建记录。成员与这些点读共用由已打开文件版本派生的索引。稳定版本重用索引，原子替换后重建。承接创建、原 Region 与接手取消取同一次空间读取，角色资料仍沿文件修订和角色版本独立核对。原图上的写入继续沿单文件 CAS 提交。[主对话的身份与呈现](../design/behavior/motes-and-coordination.md#欢迎输入与主对话流转)沿各自 owner 消费这些事实。

### 原权威 Space 的公共业务投影

Core 的 `space.snapshot`／`space.watch` 以准确 `{runtimeId,spaceId}` 读取同一原文件 owner，SDK 的 `readSpaceSnapshot`／`observeSpace` 与 CLI 消费同一公共订阅端口。快照 begin／part／complete 和后续实体 delta 复用已有 Hosted 分帧、取消与背压；累计 Space 不受单个传输值预算限制，单条实体仍沿原 Hosted 编码／在途内存边界，失败只结束本次读取并保留源文档；源图 revision 是原 CAS 版本，重新连接明确给全范围快照及 cursor gap，不承诺持久事件日志。来源 Runtime 或 reader instance 不符只拒本次观察，不把原 Run 判为终局。

共享范围只含空间业务实体、成员、原 Session／Run 引用和 Zone–Space 绑定；不传显示 Workspace／Group、分割比例、选择、DOM 焦点、私有草稿或不透明 client resources。原 Core 文档的这些已有数据继续保全，公开业务订阅不接管本机窗口持久化。`space.apply` 的显式范围编辑由服务端合入当前原图，沿同一 CAS／持久写入，不能把过滤投影当整图覆盖；原名称和创建关联仍由既有 mutation owner 维护。

[`space-authority.ts`](../../packages/core/src/space-authority.ts) 定义业务投影、实体索引、delta 和范围编辑；[`space-authority-owner.ts`](../../packages/core/src/space-authority-owner.ts) 只持临时订阅读者与有界的最新待发送状态；[`space-authority-stream.ts`](../../packages/core/src/space-authority-stream.ts) 持分帧组合与 SDK 读者。每个 owner 只借一份原文件观察，按实际受影响 Space 投影并共享给相关读者。原整图文件的解码／CAS 写入仍随该文件规模增长；它没有变成全网 Store，未因网络过滤就宣称所有生产端成本按单 Space 缩减。客户端挂载和真正多跳执行是另外的实际消费，不由这组公共端口的存在代签。

## 实体图与 Desktop 投影

### 保存什么

Core 文档保存实体、全部绑定、原 Group／Region 分割树及选择。客户端资源元数据作为 JSON 保留，由原宿主解释；Core 不创建 Browser 页面、文件、PTY 或 Run。已保存布局不证明 Native surface 已挂载。

Desktop 恢复工作面后，在后台核对已脱离布局的本机原空间投影。只有原 Core 明确确认该 Session 已退役、没有待处理的重新打开请求，且当前原图、展示和私有输入都不再需要这个单一 Agent 视图时，才从客户端快照移除该投影。原 Run 须与创建回执一致，或由 Core 的 `inspectAgentStop` 按同一 Session 和 Run 确认退役，且退役时间与历史记录一致。读取不会发起或继续 Stop。提交前再核对原实例、退役状态、当前空间图和展示。保留原件、历史输入、草稿和队列。外部设备断连、目录缺项或读取失败时保留原视图。详见 [退役投影核对](../../apps/desktop/src/renderer/src/lib/retired-source-projections.ts)。

原空间和成员的观测由工作面持有。[展示状态](../../apps/desktop/src/shared/workbench-binding-status.ts)供通知中心、安装回执与按需核对共用，不写回原会话。原成员释放、关闭提交完成后，工作面只把相关空间交回同一核对流程。收到通知不代表可以删除。核对期间遇到保存、重开、实例更换或工作面退出，旧结果不得覆盖更新的工作面。

[工作台读取登记](../../apps/desktop/src/renderer/src/lib/source-binding-lifecycle.ts)统一管理可见视图和后台核对。Focus、普通工作面和独立窗口只登记需求。同一路由、Runtime 和 Space 共享位置与成员两条订阅。不同 Zone 和 Workspace 分别投影同一份快照，后加入的视图可以直接消费已确认的当前快照。最后一个读者退出时，同一轮同路的接替者沿用订阅及退避。换路时先撤销旧读者，再接收新回执。没有接替者才唤醒对应本机退役核对或原 Mesh 来源的一次后台检查。后台最多并行检查两个原空间，前台接管即撤销相应检查。缓存不能证明订阅仍然有效。

[每条订阅](../../apps/desktop/src/renderer/src/lib/space-source-reader.ts)分别处理首次开流、断开和恢复。配置 Host 就绪只唤醒其失败的读取。Mesh 定位符没有独立的 Host 就绪事件，前台按原路对瞬时失败退避重读。首包期限覆盖完整初始传输，确认后撤销计时。短连不重置退避。拒绝授权时停止自动补读，用户可以核查授权后在原页刷新。缺失、超时和迟到回执都不改变 Run，不发起创建或重放输入。

等待首个 Run 的私有投影保存原创建操作号。原位置结算后，[原来源核对](../../apps/desktop/src/renderer/src/lib/restore-mesh-sources.ts)仅在原空间、位置、会话和创建操作均吻合，且 Core 成员回执同时确认该 Run 是原操作所创建的首个 Run 时解释为已创建。这个诊断不修改原投影，也不赋予实时控制权。旧投影缺操作号、原请求未决或出现后继 Run 时保留原件，不能据当前位置替换原请求。

### 如何提交与合并

仅当 Core 文档不存在时，Desktop 才可导入旧 Workbench。文档一旦存在，其 revision 即为权威，旧客户端副本不能覆盖它。Desktop 经受信 preload port 读写同一文档；Core ACK 之后，偏好文件不保存第二份实体或布局快照。UI 偏好与草稿由 Desktop 宿主文件持有，具体链路见下节。

[DesktopSpatialPersistence](../../apps/desktop/src/renderer/src/lib/desktop-spatial-state.ts) 经文件 owner 观察其他进程提交。订阅与显式刷新共用观察路径，分开保存已观察与已应用状态。读取准确执行事实不能提前消费待应用的布局或分类，本地编辑也不能以提前读到的状态替代原基线。

**普通工作面修改。** `desktopSpatialGraph` 和 `desktopWorkbenchFromSpatial` 负责双向转换。`reconcileSpatialGraphs` 按实体和键合并。

| 同时发生的变化 | 如何合并 |
| --- | --- |
| 各自编辑不同键 | 保留双方增量。Tab、Region、Zone、Space、绑定和资源独立。每个 Group 的 Tab 顺序、选择（含最近记录）和分割树也各自独立 |
| 远端确认 Tab 改名 | Desktop 仅在其余持久字段一致时更新原 Tab 的名称，沿用分割树和 Region 集合，避免重建订阅。改名同时带有新内容或布局时，仍合并这些变化 |
| 修改 Tab 顺序 | 单侧修改保留其顺序。双方都改时，任一方关闭的 Tab 移除，新开的保留。双方以不同方式移动同一批 Tab 才算顺序冲突 |
| 调序后丢失回执，再改回原顺序 | 同时对照原顺序和实际尝试的顺序，保留后来的撤销 |
| 关闭与新增位置交错 | 逐个核对展示 Workspace、Group 和 Tab。只删除旧位置，新位置仍持有原资源。若新增分屏已提交，保留其原 Tab。已删除的实体不接受迟到的展示引用。迟到的新叶按父 Tab 和 Region 的原身份确定唯一的新 Tab，重试复用该位置 |
| 关闭整个 Tab 时，另一端更换归属或新增的分屏尚未解析 | 核对 Tab 的 Workspace 与 Zone 组合和成员列表。即使 Group 未移动，或新叶只有 Region ID，也须保留新归属下的展示、分屏和资源，交给用户复核。仅改名不改变关闭范围，名称和名称修订跟随同一次确认 |
| 保存位置或分屏时丢失回执，随后关闭 | 对照原图和本窗口上次尝试保存的图。已知位置可关闭，即使另一端仍选用原分组树。保留另一端新增的位置和改过绑定的 Region。值相同不能证明写入者身份 |
| 提升 Region 与修改分屏交错 | 分开合并 Region 的位置和整份内容。另一端改名时，新位置显示改名后的文件。两端同时把同一分屏移到不同 Tab 时，原件只到已确认的目标，另一张 Tab 保留新增分屏。原 Tab 只剩最后一格时，撤回移动仍保留内容更新 |
| 分割树取远端值 | 任一方仍展示且双方都没关闭的 Tab 回到原 Group 或活动 Group。Region 成员按合并后的分割树投影，与名称一样不参与 Tab 实体冲突判定。合并结果须是 Core 接受的图 |
| 同一键改成不同值 | 仅冲突键保留已提交远端值，告示点名。其他键照常提交并推进基线，后续保存和跨进程观察继续 |
| 解决冲突前再次断连 | 保存确认后，按用户最后的修改复核曾冲突的键。只提示仍有分歧的项。用户接受其中一项，或重试期间继续改其他项，都不能让其余分歧静默消失 |

分类更新由同一次 apply 调用 [`reconcileWorkbenchSpaceSelection`](../../apps/desktop/src/renderer/src/lib/desktop-focus-navigation.ts)，只改同一 Zone 的分类引用，保留 `tab.space` 原内容身份。GUI 不另修补选择，未知关系沿[行为合同](../design/behavior/spaces-and-layout.md#topic-导航与成员范围)。

**Survey 多 Tab 组成是一笔提交。** 先完成已有编辑的 checkpoint，再由 [`planSurveyTabComposition`](../../apps/desktop/src/renderer/src/lib/survey-tab-composition.ts) 核对已消费的 Core 基线、冻结的原内容集合和准确目标，同一纯计划也处理准确页面的提升。[`composeSpatialTabs`](../../packages/core/src/spatial-tab-composition.ts) 只改变组成关系。原 Core 空间 owner 一次 CAS 提交整图，公共 `space.commit` 使用同一 owner，不能逐键合并拆散本次意图。后续引用由偏好 owner 独立保存。组成已提交而引用未确认时，保留原请求并只修复引用，不重放移动。

DOM 内容的寿命由窗口内 [`WorkbenchRegionOwners`](../../apps/desktop/src/renderer/src/components/WorkbenchRegionOwners.tsx) 按原 Region ID 持有。Tab 的几何与槽位仍由原 Workbench 呈现，Region 的 React 内容和原展示、文档、Mote 对话上下文随槽位移动，避免换 Workspace 或提升为新 Tab 时重建未提交输入。该 owner 只保存 React 内容与局部订阅，结构仍读原 Core 投影；单个 Region 内容更新不复制全部内容记录，也不订阅无关 Session。

[WorkbenchLauncher](../../apps/desktop/src/renderer/src/components/WorkspaceWorkbench.tsx) 在首次实际展示时才建立已保存 Launcher 的输入界面。恢复位置和草稿由原 owner 独立完成。一旦展示，切换工作面继续使用同一编辑器。Launcher 的输入与预热行为见[Launcher 工作面](../design/behavior/workface-launcher.md)。

Topic 创建和新讨论 Tab 使用 [`originalTopicAddress`](../../apps/desktop/src/shared/space-addresses.ts) 写入原内容身份，Category 地址只用于导航。还原时，同一 Core Zone 资源中已确认的内容身份优先于客户端 Tab 描述，分类移动不改写它。带首句的创建先提交原 Launcher 工作面，再由 Host 注册该 Topic，避免客户端自己的待保存布局与注册争用同一图的 revision；失败仍保留原 Launcher 和草稿。

Desktop 从同一 Core 图投影 Zone 的实际绑定，并共享该图已观察的 Space 范围。已观察 Space 的缺边表示确认未绑定，范围之外的缺边表示未知。未提交的显式绑定编辑优先参与目录派生。已观察范围只用于内存中的投影。分类导航沿实际绑定选用原分类顺序，存取协议和拓扑 owner 沿上述同一 Core 图。

### 创建即确认位置与后台保存的停滞

直接占用当前 Launcher Region 的 Agent 由 Main 在 Core 创建回执确认后，经 [`AgentMuxSpatialStateStore.attachLauncherAgent`](../../packages/core/src/spatial-state.ts) 在同一把锁内把原 Launcher Region 改为该 Agent 的 Region，执行目录取创建出的 Session 实际所在目录，不等 Renderer 后台补存。它自行读取当前 revision，已挂好的相同 Region 不产生新 revision。Goal 讨论 Launcher 的位置由 Host 经 `commitOwnedResource` 的 `agentRegion` 与讨论绑定一起提交；两条路径共用同一条 Region 准入规则：只接受空 Launcher，或同一 Session 且 Run 与执行位置未定或相同的 Region，较新的 Run 不会被较早的创建回执改回。原 Region 已变化时只报告位置问题，不影响已创建的 Agent 与 Run。

通过原 Space 后台创建时，[工作起点](../../apps/desktop/src/renderer/src/components/NewTabSurface.tsx)把用户核对的执行端、Executor 与配置版本随 `agent.open` 一起提交。原端负责首次接纳和新 Tab 的位置。窗口按原 Runtime、Space 与操作 ID 保留[创建请求](../../apps/desktop/src/renderer/src/lib/space-mount-launch.ts)，同一输入快照中的起点按归属查找自己的请求。检查只读原操作，继续沿原请求，原工作面与后来编辑的草稿各自保留。

普通本地创建和显式选择同一 Runtime 时，[Core 原请求](../../packages/core/src/spatial-agent-open.ts)先与位置一起记作 `placed`。首次接纳者在原空间锁内核对请求、Session、执行端与位置，取得唯一派发资格后记作 `claimed`。[Host](../../apps/host/src/spatial-agent-target.ts)再调用原创建入口。重复请求和并发迟到者只能核对原件，不能重建执行参数或重投首次输入。Run 或创建号已经变化时，迟到的旧回执不能改写新关联。

`agent.open` 与 `space.inspect` 沿用原操作号和报告。仅能确认落位、已取得派发资格、旧请求无阶段、Core 保留准备或已结束创建时，通过现有 `issues` 区分。派发资格不能证明执行发生。Session 和 Run 仍以原 Core 的创建记录为准。跨 Runtime 继续核对原执行绑定，Takeover 保留原冻结意图和授权。

仅有项目投影时，[打开 Terminal](../../apps/desktop/src/renderer/src/lib/launcher-project-tools.ts)先保存操作、Tab 和 Region 的身份。[Main](../../apps/desktop/src/main/project-terminal.ts)核对原项目目录和已有位置，沿同一个创建操作取得 Run，再以原 Space 的 revision 提交位置。回执丢失时重查原位置，已确认的同一 Run 可直接接回。[终端视图](../../apps/desktop/src/renderer/src/components/ProjectTerminalView.tsx)按原 Run 附着，释放读者时保留 Shell。工具可用性与预热规则见[工作起点](../design/behavior/workface-launcher.md#工具开合与-browsernote)。

**如何判断保存停滞。** `DesktopSpatialPersistence` 记录未确认结构首次出现时间和上次确认保存。以同一计时器处理以下两种等待。

- 结构未确认满 15 秒时告示一次，后台按倍增间隔重试至确认，间隔上限 2 分钟。
- 单次读写应答超过同一时限，按回执丢失处理。保留原尝试，重读并合并，依 Core 的 revision 校验保护后续编辑。等待超时不能证明此前提交失败。

恢复只收起原停滞告示。`app.inspect` 的 `persistence.spatial` 与安装器读取同一事实。停滞与恢复经 Main 的客户端事件档案各留一条有界记录，含阶段、错误码、持有的 revision、未保存时长和冲突数，不含正文或路径，重启后可读。

### Desktop 用户数据与保存回执

Desktop 把工作面用户数据保存在应用 `userData` 根下的 `workbench-user-state.sqlite`。`WorkbenchUserStateStore` 接受受信 preload 的读写，`WorkbenchUserDatabase` 在同一数据库里保存元数据、文档行和输入队列。Renderer 批处理最新投影，Main 提交事务并核实保存结果后返回文档逻辑路径、内容摘要、字节数与确认时间。回执中的逻辑路径仍使用 `.json` 名称，备份读取由原 Store 的 `recoverySource()` 定位实际数据库。草稿正文和任意路径写入只在私有端口处理。[工作面 Store](../../apps/desktop/src/main/workbench-user-state.ts) · [数据库与表](../../apps/desktop/src/main/workbench-user-database.ts)

主 Workbench 投影和固定 `desktopFragments` 共用原 Renderer root 缓存及同一批处理写入器。Renderer 解码原文档后，状态恢复和批处理直接读取这份对象的投影。片段包含 Launcher 草稿与原请求、Agent 书签、Mote 浮层偏好、头像原保存请求和全局巡查 operation 引用，不新增任意 KV 或路径接口。片段缺席才交接原来源，显式空值防止已退休的旧请求复活；损坏或读取未知时保留原字节和用户在等待期间的编辑。需要先保留原请求的业务动作显式等待准确用户文档 ACK，再沿原业务 owner 执行，不以同步 setter 接受输入代签持久保存。

首次打开时，Store 先查数据库。若只有旧 `workbench-user-state.json`，则校验并从其内容创建数据库。宿主数据确认缺席时，才沿原导入路径读取既有 Web Storage。导入与普通写入共用宿主队列，旧内容的清理依赖准确的写入确认。普通读取与历史 `lastConfirmedWrite` 分别报告。

[`checkpointSpatialWorkbench`](../../apps/desktop/src/renderer/src/store.ts) 只捕获当前空间结构并等待原 Core 空间 owner 确认；显式汇总保存与受控退出由 `requestWorkbenchStorageFlush` 另行覆盖用户投影及各片段的待保存编辑。空间观察器与其初始化 owner 同寿命，Runtime 启动失败不撤销空间保存，旧初始化的清理也不释放新 owner。公共空间操作的 `clientStateWritten` 表示客户端用户投影写入，`diskDurability` 仍须覆盖本次空间与用户数据；字段不绑定某个浏览器 API。

Survey 的 [`createSurveyBrowser`](../../apps/desktop/src/renderer/src/lib/survey-browser-creation.ts)、[`openSystemPageInSurvey`](../../apps/desktop/src/renderer/src/lib/survey-system-page.ts) 与页面准入只暴露所需的 `Pick<AppState, …>` 能力；对 Store 的引用仅用于类型。Store 适配器复用 [`planSpatialZone`](../../apps/desktop/src/renderer/src/lib/space-agent-control.ts) 同步准备准确位置，再把原 `checkpointSpatialWorkbench` 作为显式端口注入：Launcher 框架可先显示，Native 创建仍等准确位置确认。页面准入和选中偏好由同一 `saveSurveyPreferences` 保存原用户文档，不调用会汇总 Launcher、书签等片段的通用 Zone 创建或汇总保存。原 getter 身份、页面引用数组代次、Main Browser 回执与 Core 空间身份继续由原 owner 持有。

共同数据分类、失败边界和重启验收归[用户数据与本地持久化](../design/behavior/persistence.md)。

### 缺失资源与 Host 能力

缺少 Host 资源元数据时如实报告，保 Core 身份与当前内容。资源来源和屏幕展示位置分别保留，不能用当前焦点补猜目录。空间管理复用既有 JSON-RPC 与远程传输；可移植 API 不以 OS 安装门禁判断可用性，随包 Native Runtime 的可用性是另一项 Host 能力。本页不为未验证 Host 的 Native surface 宣布完成。

### 工作面模式与局部控件

局部模式的业务选择仍由调用者持有；[`SurfaceModeSwitch`](../../apps/desktop/src/renderer/src/components/SurfaceModeSwitch.tsx) 统一原生选择和焦点机制，[`LiquidSelectionSurface`](../../apps/desktop/src/renderer/src/components/LiquidSelectionSurface.tsx) 只提供局部装饰。两者及其样式属于通用呈现，不依附设置或 Git；行为与视觉约束分别引用[统一工作面框架](../design/behavior/spaces-and-layout.md#space-的统一工作面框架)和[工作面框架的呈现](../design/presentation/spaces-and-layout.md#space-的统一工作面框架)。

## Topic／Mote 物理目录与目录身份

Host 校验原 Mote 归属时，直接消费持久图的 Space、Home Zone 和绑定事实。日程归属校验只需这些事实和原执行目录凭据，展示位置投影由需要 Tab 或 Region 的读者生成。

必须成立的结果归[Topic 与 Mote 的物理目录](../design/behavior/motes-and-coordination.md#topic-与-mote-的物理目录)；本节只说明当前机制。

- **首次认领**　Core 按原 Home 的归属标记核对登记。共享给其他项目后，同址文件夹或项目描述的登记仍须保留首次认领资格。若登记会让展示方取得管理权，先用 `topic move` 明确认领，再重试登记。
- **创建重试**　Host 在写入前和登记时都核对同一话题 ID，包括旧版只在 Topic Space 保存、尚未写入 Home 描述记录的 ID。找回相同内容身份的原件后，可在原目录补齐登记。预检后原目录或正文再次消失时，不补写模板。同一 Host 上，Mote 的原 Space 或 Home 仍保留它的 ID，即使其目录暂不可见。已登记的目录移走时保留原绑定，找回原件后按同一 ID 重试。已有话题须核实物理目录、内容身份和 `topic.md` 才能返回 `confirmed`。辅助资料暂不可读时，原件仍可核实。文件已写入而登记未完成时，重试沿用这份原文。
- **目录根**。[`scratchTopicStorageRoots`](../../apps/host/src/mote-topic-model.ts) 从 Scratch 根派生并列的 `topics/` 与 `motes/` 根；Desktop 的 Scratch 根是 `SCRATCH_BACKING_PATH`，即 `~/.agentmux/scratch`（[config-store.ts](../../apps/desktop/src/main/config-store.ts)）。
- **Mote 短名**。[`moteDirectoryName`](../../apps/host/src/mote-directory-identity.mjs) 取完整内容 ID 的 SHA-256 前 16 位十六进制，只作目录索引，不代替完整对象 ID。
- **身份记录**。记录位于对象内的 `.agentmux/directory-identity.json`（`SCRATCH_DIRECTORY_IDENTITY_PATH`）。当前格式由 `directoryIdentityRecord` 生成：`{version: 3, topicId, identityRoot, identityDirectoryName, identityPathHash}`，其中 `identityRoot` 为 `scratch`、`topics` 或 `motes`，`identityPathHash` 是原逻辑地址的 SHA-256，记录中不写绝对路径。`verifiedRecord` 只在恰好一个候选地址与记录的根、目录名和哈希一致时确认身份；旧格式 v1（绝对路径）与 v2（目录名与路径哈希）仍可读取，但标为 `needsUpgrade`。记录无效或地址无法唯一确认时报告 `DIRECTORY_IDENTITY_INVALID`，保留原记录与内容。
- **写入与升级**。`retainDirectoryIdentity` 为新对象排他创建并同步记录。`normalizeDirectoryIdentity` 把已确认的旧记录无损重编码为 v3，经待确认见证 `.agentmux/directory-identity.pending.json` 发布并核对；发布或持久确认未知时报告 `DIRECTORY_IDENTITY_WRITE_UNKNOWN`。别名交换的待确认见证 `.agentmux/directory-identity.pending.alias` 存在时，先要求确认那次交换，不改写记录。
- **原子交换**。[`migrateTopicDirectories`](../../apps/host/src/mote-directory-maintenance.mjs) 的 `exchange` 调用原生 helper `agentmux-workspace-move --alias-swap <root> <dev> <ino> …`（`AGENTMUX_WORKSPACE_MOVE_HELPER` 可覆盖其路径），在同一卷上以不覆盖目标的一次交换保留原 inode 与完整内容，并把旧地址变为指向同一对象的别名。非 darwin 平台返回 `DIRECTORY_MIGRATION_UNSUPPORTED`，不做非原子迁移；结果无法确认、目标已存在或别名不指向原对象时，分别返回 `DIRECTORY_MIGRATION_RESULT_UNKNOWN`、`DIRECTORY_MIGRATION_TARGET_EXISTS` 与 `DIRECTORY_MIGRATION_ALIAS_INVALID`，保留原内容与交换见证。Host 的 [mote-resources.ts](../../apps/host/src/mote-resources.ts) 与 Desktop 的 [scratch-topics.ts](../../apps/desktop/src/main/scratch-topics.ts) 以 `motesOnly` 调用它。
- **解析**。[`resolveScratchTopicDirectory`](../../apps/host/src/mote-directories.ts) 在三个根中按完整目录名与 Mote 短名查找候选：短名目录必须有确认的完整内容 ID，别名必须解析到同一物理对象，出现多个物理位置时拒绝并保留全部字节，待确认的交换中间地址只在同一操作的见证一致时接受。

### Mote 目录视图与晋升受理

[ScratchTopics](../../apps/host/src/mote-resources.ts)读取原内容和归档事实。[Mote 目录视图](../../apps/host/src/mote-directory.ts)投影完整名册及可选新目标。[Host 内容 owner](../../apps/host/src/topic-knowledge.ts)将原目录快照与 [Core 空间身份](../../apps/host/src/topic-spatial-owner.ts)合并，供桌面 Scratch 的单项读取、全库列举和公共 Mote 名册共同使用。准确 ID 只读一个目录，整批共享一次所需的空间图观察。SOUL.md 暂缺时，已确认的 Mote 保留原身份，归档状态取自同一目录，人格资料缺口单独返回。桌面可保留最近确认的归档事实。

Core 在 [prepareTakeover](../../packages/core/src/public-rpc-service.ts)核实原来源并组装接手上下文。[Host 准入](../../apps/host/src/promotion-policy.ts)按 Core 图的原 Zone 资源定位 Mote，并在持久提交时复核目标。[归档写入与文件 CAS](files-and-git.md#文件读写与修订)和新晋升的空间受理共用该 Mote 的目录锁。锁覆盖归档读取及 Core 空间受理。本地接手在同一锁内准备可能改动目标 Mote 的文件上下文。分端接手的 launch note 在取得锁前准备，仍经同一锁提交 Source 受理。实际 Agent 创建、首条输入与初始 Main 跟进沿其各自回执在锁外执行。每个 Mote 独立定序。

新建接手的源 Run 关闭在原受理 Core 对同一接手操作登记派发，并与接手取消在同一持久事务边界内定序。原 Host 的 Stop owner 持有实际关闭结果和回执，重读不派发。 空间图的布局提交保全原 Core 持有的接手取消记录。

Desktop 的 [prepareTakeoverClub](../../apps/desktop/src/renderer/src/lib/session-takeover.ts)先持久保存原准备、通过 Mote 工厂确认目录与空间，再提交 Takeover。已保存准备与 Core 持久受理分别确认。历史字段 `clubPreparation` 和 `destinationKind: 'club'` 在此仍指目标 Mote，产品中的 Club 对应原内置群。当前行为沿[普通 Agent 进入 Mote](../design/behavior/companions-from-work.md#普通-agent-进入-mote)。

## 独立窗口的宿主与内容

打开整面 Survey、Recall、Tab 或 Region 都经过同一组公共窗口操作。Desktop Main 根据原目标和窗口文档代次打开、复用、归还或恢复展示。Renderer 将原工作面的 DOM 移到新 document，继续使用已有编辑器和状态。窗口生命周期见 [WorkbenchWindows](../../apps/desktop/src/main/workbench-windows.ts)，内容交接见 [StableWorkbenchView](../../apps/desktop/src/renderer/src/components/StableWorkbenchView.tsx)。

接入独立窗口时，内容通过 [useWorkbenchWindowChrome 与 useWorkbenchWindowTitle](../../apps/desktop/src/renderer/src/lib/workbench-document.tsx) 取得当前宿主、设置原生窗口名称，并在自己的顶边排入返回按钮。分割 Tab 只在左上角展示一份窗口控件。返回使用此次交接提供的窗口身份，并沿原窗口操作取得回执。原生安全区、拖动区、窄窗收纳和可点击区域按[独立窗口的呈现](../design/presentation/spaces-and-layout.md#工作面的独立窗口)处理。

## 准确选择与跨视图导航

Desktop 的 [`workbenchSpaceSelection` / `selectMainRegion` / `activateTab`](../../apps/desktop/src/renderer/src/store.ts) 持有并更新 Work 当前选择。原空间目录经 [`workbenchSelectionCatalog` / `resolveDesktopSpaceSelection` / `resolveWorkbenchOccurrenceSelection`](../../apps/desktop/src/renderer/src/lib/desktop-focus-navigation.ts) 确认对象、成员与准确 occurrence；局部选择与显式导航以原 intent 区分，不按最近 Session 或第一处展示推导目标。

Focus 的 [`mainFocusPresentation`](../../apps/desktop/src/renderer/src/lib/focus-tab-projection.ts) 消费同一选择，按原 Tab 或 Region 投影；[`mainRegionReference`](../../apps/desktop/src/renderer/src/lib/desktop-focus-navigation.ts) 从该选择派生准确引用，不成为第二个选择 owner。实体的展示通过 [`WorkbenchProjection`](../../apps/desktop/src/renderer/src/lib/workbench-projection.ts) 及原工作面组件消费；导航选择与 DOM 输入交接是不同事实。

[`GlobalFocusSurface`](../../apps/desktop/src/renderer/src/components/GlobalFocusSurface.tsx) 依原访问历史取得相关 Timeline ID。相邻 Timeline 版本消费[原 Renderer 写入的变更 ID](../../apps/desktop/src/renderer/src/lib/session-timeline-patch.ts)，与相关 ID 相交才重读。首次读取、目录替换或观察跨过版本时重新读取准确的相关 ID。版本关系随投影释放，项目归属和可读性继续核对原 Host、Session 与 Timeline 事实。

空间目录优先使用 Tab 已记录的原 Zone。缺少该引用时才解析 Topic 的 Category 展示地址。Focus 来源说明从当前 Context 的原 Zone 查找同 Host 的绑定，在遇到需要判断 Category 的绑定时读取 Category 身份。共享目录仍提供完整对象，Collection 菜单打开时沿当前原 Category 校验动作。

文件打开由 Store 的 `defaultFileOpenTarget` 捕获 UI 导航上下文，显式公共请求及工作面 projection 保原目标；两条路径消费 [`resolveFileOpenTarget`](../../apps/desktop/src/renderer/src/lib/workface-file-open.ts) 的资源／空间解析。既有准确 File reference 与新建 destination 分别沿原公共机制确认，`FileOpenPlacement` 传递本次目标，`FileOpenResult` 返回实际落点；重开与 Diff 沿本次目标与结果，不全局查找文档，也不读取之后的选择来推定结果。文档数据共享仍由 [`FileWorkbenchState`](../../apps/desktop/src/renderer/src/lib/file-workbench-state.ts) 持有。局部导航只从 App owner 读取必要的遮挡状态，不以前端完整 DOM 呈现探测作为选择资格。

这里核对空间底座和既有 Work 导航接缝；Mote／Work／Know 的产品分组及 Survey／Recall 的独立导航要求归[导航上下文合同](../design/behavior/spaces-and-layout.md#worksurveyrecall-与-mote-的导航上下文)，分组本身不新增 Core 实体或自动同步器。公共服务、JSON-RPC 与 CLI 的原接线见[系统职责地图](system-ownership.md#当前执行与展示链路)，精确参数沿[公共能力源码入口](../specs/public-capabilities.md)。

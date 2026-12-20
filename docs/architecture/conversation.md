# 对话模式的机制与接线

本页解释当前源码怎样读取、核对并呈现同一次对话。用户可见结果见[对话行为](../design/behavior/conversation-mode.md)，布局和交互反馈见[对话呈现](../design/presentation/conversation-mode.md)，字段、分页和覆盖见[公共协议](../specs/conversation-protocol.md)。运行证据的范围见[公共消费者与证据范围](#公共消费者与证据范围)。

| 从问题定位 | 先核对 |
| --- | --- |
| 两份相似正文是否属于同一事件 | [原始来源](#三种来源怎样读取)、[消息身份与原准入](#消息身份的签发与回查) |
| 为什么历史缺页或跳动 | [读取窗口](#公共读窗与原始记录)、[阅读位置](#一个阅读位置的呈现事务)和[方向补读](#有界读取与方向性补读) |
| 输入有没有被原生会话采用 | [原生输入](#原生输入通道与采用)和[消息账本](#mailbox-与-a2a-journal) |
| 外部受众实际收到了什么 | [发布链路](#connector-publication)的 Binding、表示与平台回执 |

## 数据流与 owner

### 记录、身份与唯一 owner

| 事实 | owner 与源码入口 |
| --- | --- |
| 原生记录、parts、回合、问题与原生延续位置 | Provider；[`AgentProvider`](../../packages/core/src/agent-provider.ts)、[`AgentSessionHistoryItem`](../../packages/conversation/src/records.ts) |
| Session、原生绑定、输入／交互回执与 captured 记录 | Core；[`AgentMuxClient`](../../packages/core/src/client.ts) 与 Session Store 接口 [`AgentMuxAgentSessionStore`](../../packages/core/src/agent-session-store.ts) |
| captured 流、提交序号与旧版本 | Session Store 的 [`captured-history`](../../packages/core/src/captured-history.ts)；[`captured-history-import`](../../packages/core/src/captured-history-import.ts) 在同一 writer 与事务内接管旧 JSONL，保留原始文件（见 [captured 记录的存储与版本退休](#captured-记录的存储与版本退休)） |
| 记录到事件、角色、作者、顺序、关系与内容归属 | 对话语义包的 [`projectConversationStream`](../../packages/conversation/src/conversation-stream.ts)；浏览器与 Node 消费同一实现 |
| 通用 Run、PTY 有序字节、Replay 与 Gap | ctxmux；Core 经 [`CtxmuxRunAdapter`](../../packages/core/src/ctxmux-run-adapter.ts) 消费，见 [Terminal 运行时](terminal-runtime.md) |
| 消息、过程、Question、来源与载荷的共同呈现 | [`client-ui`](../../packages/client-ui/src/components/ConversationView.tsx)；宿主注入 [`ClientUiPlatform`](../../packages/client-ui/src/platform.tsx) 能力 |
| 公共读取的已接受贡献、页邻接与有界临时窗 | [`conversation-reader`](../../packages/core/src/conversation-reader.ts)；持久记录仍归各自 owner |
| 草稿、阅读位置、选区、展开、可见性与 caret 意图 | 客户端；不是第二份对话事实 |
| 外部受众、内容表示、待投意图与平台回执 | 连接器的 Binding／Publication Store；不拥有原生或 captured 记录 |

公共 Reader 的完整窗口经 [`projectConversationWindow`](../../packages/core/src/conversation.ts) 适配为共同消息行及可访问的 originals；适配保留已接受的事件、角色和顺序，不重新关联记录。`projectConversationReading` 与 `projectConversationRecords` 仍提供纯投影能力。共同的 `useConversationView` 为已接受窗口生成 Core reading，Desktop、Mobile 与 Focus 复用这一结果，再经 UI 的 [`describeConversationWindow`](../../packages/client-ui/src/lib/conversation-records.ts) 添加 speaker、来源标签及 coverage 的呈现，不为同一窗口再次展开记录或建立输入索引。提交前的候选窗口尚未被接受，仍由 `projectConversationWindow(snapshot)` 独立投影，不复用当前保留帧的 reading。缺少记录的 source Host 时仍保留正文，不从当前焦点补一个引用。source namespace 与 client route 的区别见[来源与路由协议](../specs/conversation-protocol.md#source-cursors-and-client-routes)。

组装器用[私有弱集合](../../packages/core/src/conversation-window-ownership.ts)标记已接受的不可变窗口。同一条完整单元沿用原对象时，适配器按路由、来源和会话复用该单元的事件行与输入，首次访问原记录时再构建对应的行。弱引用项不持有父窗。调用方持有的可写副本每次独立适配，延迟记录始终使用当前窗口切点。窗口内的顺序、成员和来源索引仍按本次窗口构建。

共同输入的消费直接使用 `projectConversationWindow` 结果中的 `inputs` 实体列表，保留 canonical event、revision、作者与全部贡献；`record.input` 仍供单来源详情使用。Desktop 的 [`useSessionUserMessages`](../../apps/desktop/src/renderer/src/lib/session-user-messages.ts) 与 Agent 卡片的 Recent inputs 直接消费实体。Core 在消费者首次读取 `originalRecords` 时构建该窗口的逐来源投影，后续读取复用同一数组及原记录引用。Desktop Composer 与 Mobile 邮箱的来源检索以这些 raw inputs 为种子，沿 `agent.history` 的原记录 ID 寻址和分页。Desktop 的 `sourceMessages` 也在来源检索首次取用时构建。固定预览补入在途实体时，经 Core 的纯函数 `retainConversationInputs` 按当前 coalescence 保留已显示的实体及其阅读版本，同一实体只占一个输入位置。

### 语义流的模块边界

统一对话语义流由 [`@agentmux/conversation`](../../packages/conversation/package.json) 持有。Core 依赖该包，也通过 [`AgentProvider`](../../packages/core/src/agent-provider.ts) 装配 [`@agentmux/providers`](../../packages/providers/package.json) 的原生协议适配。运行时读取经过 [`@agentmux/core/conversation`](../../packages/core/package.json) 的公共合同，原 Session 和读窗归 Core 管理。离线消费者可以直接从 [`@agentmux/conversation`](../../packages/conversation/src/index.ts) 导入 `projectConversationStream`。调用方提供已从来源核对的记录、读取范围和覆盖情况，纯投影仅依赖这些输入，无需宿主、Core 或 Provider。

| 边界 | 实现与责任 |
| --- | --- |
| 来源适配 | [`conversation-timeline`](../../packages/core/src/conversation-timeline.ts) 将 SDK 的 native page 与 captured timeline 按完整来源身份直接索引，保留 source Host、来源顺序与 writer 版本。重复身份保留首次顺序与最后一条原记录。Provider 解释各自的原生协议。 |
| 纯语义流 | [`projectConversationStream`](../../packages/conversation/src/conversation-stream.ts) 消费已接受的 `ConversationSourceRecord`，统一事件、作者、关系、版本、覆盖与部分顺序，返回的记录保留原对象与版本。保存输入的事件排名取原队列及代次内的序号，采集序号继续提供原位置和续页证据。包可在浏览器或 Node 运行，数据来源和读取范围由调用方提供。 |
| 读取协调 | [`conversation-reader`](../../packages/core/src/conversation-reader.ts) 持有来源读取、cut、分页及临时阅读窗，把带版本的源记录直接交给语义流，不从 page／timeline 还原后再造记录或重算版本。scope、frontier 与分页位置的相等比较复用 `conversationValuesEqual` 的 canonical value 语义，不为纯比较生成内容摘要；记录与事件的版本校验、签名续读资格仍在协议边界执行。语义流在原记录对象与完整事件事实一致时复用已确认的事件版本。分页用完整条目的已知 JSON 字节数、固定包装和分隔符计入预算。每份冻结响应只暂存一个正在输送的分片单元编码，读完即释放该编码；最终的完整页仍执行字节预算与严格解析。 |
| 公共输送 | [`conversation-changes`](../../packages/core/src/conversation-changes.ts) 校验并组装完整的版本化窗口；尚未收齐的 wire fragment 不表示语义节点处于半开状态。来源回执保留在页头；按记录派生的诊断沿事件分片，同一语义包的 `conversationCoverageWithDiagnostics` 供阅读与发布汇总准确来源和目标。 |
| 过程分组 | [`conversation-outline`](../../packages/core/src/conversation-outline.ts) 从已接纳的原序、来源和事件构建过程组。Reader 持有父窗冻结成员和按需独立读取的子窗。客户端展开组时消费原切点内的步骤头，展开单步时用精确锚点取得原版本正文。公开行为归[协议](../specs/conversation-protocol.md#process-outline-and-group-pages)。 |
| 客户端消费 | Desktop、Mobile 与 Connectors 消费同一公共 Reader；`projectConversationWindow` 只适配已接受的事件，不重判关联、作者或顺序。 |

客户端有三个独立的决定：

- [完整帧读取](../../packages/client-ui/src/lib/read-conversation-frame.ts)只沿当前帧的分片游标读到收齐。会话窗、Mote 时段和精确原文共用这一步。换页、重放或补开来源在完整帧之间发生，取消和临时窗口的释放由发起读取的消费者负责。
- [呈现准入](../../packages/client-ui/src/lib/use-conversation-record-layout.ts)按具体记录判断新窗口是否会替换正在选择或操作的 DOM。保留阅读位置的可见行只用于恢复几何位置。用户明确越过分页边缘时，普通行被逐出可以继续翻页。
- [滚动观察](../../packages/client-ui/src/lib/reading-scroll.ts)用宿主视口的实际高度识别浏览器夹取，并区分程序恢复、显式定位和读者移动。Desktop、Mobile、Mote 共用这一入口；正文末尾与输入框、诊断浮层的几何关系仍由宿主提供。
- [锚点恢复](../../packages/client-ui/src/lib/conversation-reading-anchor.ts)保留原记录并给出视口实际接纳的偏移。已有的布局观察传递尺寸变化，宿主保存该偏移和实际滚动位置，后续布局沿这里继续。跟随意图和显式定位仍由宿主原入口管理。

实时合同是：来源的 `invalidated`／`unavailable` 通知唤醒读取，再交付新版的完整窗口。`ConversationEvent` 保留贡献版本与关系，没有一个同时代表身份、正文结束、投递和采用的 `final` 位；每项确认都来自对应的协议事实。晚到的关系由同一语义流更新事件与 coalescence；关联缺证时保留独立记录，不能从相同正文、时间或终端 ACK 补造。

### 三种来源怎样读取

Provider 的原生历史解释与 Hook 回调解释消费不同的原始信号，提交记录则由 Core 的输入 writer 产生；出现多路记录本身不表示同一 payload 被解析了两次。它们进入同一个 Conversation 处理边界，接入方不承担厂商信号的整合。Core Reader 持有有界的接受窗口与跨批贡献，Desktop、Mobile 与 Focus 消费该 Reader 的完整窗口。

Core 的阅读适配为每个已接受事件解析一次原贡献成员，用同一组成员选择正文来源并保留完整阅读关系。Focus 摘要复用正文、作者与来源适配，只在完整阅读路径组装事件、贡献与输入引用。

| 来源／需求 | 读取 owner |
| --- | --- |
| Provider 原生页、精确记录及资源 | `sessionHistoryPage` 与 Provider 的 history 能力；精确回读保留 Provider source 和签名资源引用 |
| captured 近期快照、完整分页与旧版本 | `sessionTimeline`／`readAgentSessionHistory` → Session Store；近期快照不代表全量历史 |
| 统一事件页、精确锚点与耐久变化 | [`conversation-reader`](../../packages/core/src/conversation-reader.ts) → native 与 captured 端口 → `projectConversationStream` |
| Terminal Replay | Run output／Attachment → terminal viewport；PTY 字节不自动成为对话或作者事实 |

历史来源由 Store 的 `readHistorySource` 按 Session ID 读取。SQLite 中的活跃记录只校验并投影 source Host、Provider 及当前、观察到与已确认的前序来源，不为读取描述重新校验或克隆无关的恢复账本；行 JSON 的解析照常进行。完整元数据的读写仍执行完整校验，退休与 reopen 的关联沿各自分支；历史描述不授予输入或生命周期权限。

Provider 在 Launch／Resume Plan 中贡献 Hook 载体。需要受管文件的声明由 [`AgentManagedHookInstaller`](../../packages/core/src/managed-hook-installer.ts) 在创建或恢复时准备，只随启动参数携带的声明不进入文件安装器；工作区隔离与原生加载事实见 [Hook 配置隔离](../design/behavior/agent-capabilities-and-messaging.md#hook-配置隔离与非-agentmux-会话)。安装器在 receipt／backup owner 内记录按 Provider、目标与 merge 范围限定的实际新增声明；之后的更新经 [`prepareMergedHookContent`](../../packages/core/src/hook-config-merge.ts) 只替换能够确认是自己写入的旧声明，保留用户、手改与来历不明的条目。目标与声明归属同时参与预览校验；同一目标的写入由文件锁互斥并在锁内复核，写入前保存 pending 的前后哈希，重建的实例据实际字节判定所属代次。出现竞争或归属未知时，保留原回调并给出具名问题，不阻断健康 Agent。这一机制防止安装更新不断累加采集入口；它不补造旧回复快照的消息关联，也不改变 Conversation 或记录读取接口。

客户端的 [`useConversationView`](../../packages/client-ui/src/lib/use-conversation-view.ts) 在读取状态中分别记录当前操作与失败操作的种类。后台变化更新或保留帧的回放成功，不收起另一次相邻页读取的失败；该操作重试成功或新的明确读取成功后，才收起它的失败。已接受帧的来源不可用由来源服务反馈表达，不借自动补读意图改称分页操作失败。这些呈现事实不改变 Core 窗口、游标、来源覆盖或公开读取回执。

Inputs 的有界搜索与分页由 `agent.history` 与 `agent.input.ls` 提供。[`projectSessionInputs`](../../packages/core/src/session-inputs.ts) 在 Core 内复用同一套 same-event／adoption 判定，把 input key、已查询的记录与当前已接受输入之间的关系投影为阅读组。当前实体只贡献关联证明，不把未命中查询的正文塞回结果；记录版本改变或 native 采用出现歧义时撤销相应归并，保留正文与未知回执；source Host 未确认时不拿路由 Host 替代。

Desktop Composer／Mailbox 与 Mobile Mailbox 消费这一个纯投影：发送回执占主行时，各来源正文在同一详情内逐份展开；没有回执的组以原生记录优先的源记录作主行。Copy、填草稿、资源读取与定位都指向具体的源记录，列表不创建新发送，也不另建事实 Store。

共同的 [`inputHistoryText`](../../packages/client-ui/src/lib/input-history-text.ts) 在一次资源读取中给出两种结果：`text` 按答案与阅读范围投影，供填入草稿；`originalText` 按 text parts 的顺序保留完整正文，供 Copy。Desktop 的 [`useComposerInputHistory`](../../apps/desktop/src/renderer/src/lib/use-composer-input-history.tsx) 与 Mobile 的 [`MobileConversationSurface`](../../apps/mobile/src/conversation/MobileConversationSurface.tsx) 消费同一结果，各自保留取消、平台回执与编辑器 Undo，不从可读答案反推原 wire。复制与回填的行为合同见[对话消息的阅读、复制与标注](../design/behavior/conversation-mode.md#对话消息的阅读复制与标注)。

#### 公共读窗与原始记录

`readAgentConversation` 建立窗口，`conversationCheckpoint` 切取来源位置，`readConversationChanges` 从切点读取变化，`observeConversation` 唤醒读取。原事件关联、版本、页邻接与切点由 Core Reader 持有。

[`consumeConversationWindowPage`](../../packages/core/src/conversation-changes.ts) 验证并组装传输页。[完整替换、相对更新和未变回执](../specs/conversation-protocol.md#replacement-and-relative-changes)共用这条路径。后两者用已接受的原快照校验。分片未齐时继续展示旧窗，未变回执沿用原快照。客户端不自行关联跨批事件。

- [watch](../specs/conversation-protocol.md#watching-a-view-and-continuing-a-source-read) 核对 view 的来源范围；最后一个绑定观察结束时，Reader 释放该窗未交付的实时追赶读取。已接纳窗口及源切点继续保留，不因隐藏或其他窗口的数量被淘汰。
- 外部调用者（含 CLI）负责[主动释放临时窗](../specs/conversation-protocol.md#releasing-a-view)。除显式 `releaseConversationView` 外，[删除 Session 记录](../../packages/core/src/client.ts)时的 `releaseSessionRecordReaders` 与 Core Client dispose 也会释放对应临时窗。首个响应未交回就失败的候选由 Reader 清理。读取失败或被取消时，放弃未完成的窗口时用 `conversationPageRelease` 取回释放参数。释放[持久原生快照](../specs/conversation-protocol.md#durable-native-source-snapshots)另有授权。
- deferred part 仍沿资源接口读取。窗口 cursor、耐久 source frontier 与通知各由[协议](../specs/conversation-protocol.md)定义，通知只唤醒读取。
- `sessionHistoryCheckpoint`／`readSessionHistoryChanges` 保留为原生 primitive，`agent.history` 继续提供来源读取。
- Store 事务仍返回 stream 与 changed position，经既有事件进入 raw applier 与 Renderer；临时 view 的合同不替代这条路径。

SQLite Store 的普通首窗在一次读事务内核定 captured 的原切点与首批记录，再开始读取原生页。精确切点由同一快照中的最新记录和流元数据确认。后续旧记录解码失败时，Reader 仍能沿已确认的 captured 来源给出签名重试游标，并交付健康的原生页。事务之后提交的新增与版本变化由原 view 的 changes 读取。显式来源、记录定位、翻页及冻结切点沿各自既有读路径。

相对窗口复用经接纳的原对象。事件图仍按当前有界成员核对来源顺序、关联、输入采纳和诊断。同一组原件及顺序未变时，问答、观察和工具调用关系由原件确定。先比较可随其他记录变化的关系与证据，仅在结果有变化时重新构建正文和内容版本。折叠组的原切点由组自己持有，父窗只保存仍可展开的成员和读取位置，组不反向持有旧父窗。令牌边界见[过程组协议](../specs/conversation-protocol.md#process-outline-and-group-pages)。

已有两个原切点的相对实时追赶，自来源资格核对后并行读两路。临时窗口持有每路正在读取的原切点，仍经同一个窗口版本提交入口合并。已推进来源只续读自己的下一页。绑定观察允许同一有界读取跨 RPC 继续，取消向下传至 Provider 或 Store 的等候，切回时沿原窗口已接纳的版本重读。传输分片沿独立的冻结帧游标输送。

联合刷新先收到一路空结果时，`unchanged` 和 `more` 同时出现表示另一路尚未交付。跟随最新的可见读者优先处理已排队的来源通知，否则立即从原切点普通续读，复用在途工作。刷新前开始的读取若迟到且为空，不能证明刷新后也无变化。有人等待时 Core 当场复查，无人等待时只保留待查切点，由下一次续读或刷新合并核对。

声明 `changesCursor` 与 `replayCursor` 的 Provider（字段见 [`AgentSessionHistoryPage`](../../packages/core/src/types.ts)）从同一次冻结读取取得页快照的 changes 边界与页起点，通常经共享的 [`NativeJsonlHistoryReader`](../../packages/core/src/native-jsonl-history-reader.ts)；这避免了另做一次 checkpoint 时，checkpoint 与页读取之间同一 ID 的版本竞态。支持耐久变化读取的 Provider 在 `AgentProvider` 上声明 `readConversationChanges`（[agent-provider.ts](../../packages/core/src/agent-provider.ts)）。Pi 的 [`readPiConversationChanges`](../../packages/providers/src/pi/native-history.ts) 从切点之前的叶记录继续逐项校验 parent 关系；分支改变由 Reader 表达为来源 gap，之后的 Current 读取重新读取选中的分支。

调用关联以每个 part 对其 scoped invocation 的 `invocation-member` 归属表达，单个成员也保留；`conversationInvocationId` 由对话语义包唯一定义。归属及其所在事件的版本，不依赖同一批是否读到另一个成员，公共 Reader 也不为此反查全部历史。相同的调用身份不合并父发言，也不表示未读的对端内容已经可读。

每条原生答案的 typed `questionAnswers` 独立产生 `answers` 关系，目标只持 source Host、Session、Provider／native source 与完整的不透明 question ID，不要求同批读到问题，也不猜问题所在的记录或 turn。`conversation-questions` 限定读卡片的 Host 与来源；`conversation-stream` 的关系函数同时供投影与严格 codec 使用。`answers` 与 `observes` 只归发起记录所在的事件，读到目标不会改变目标事件的版本；未读的目标保留 gap。多条答案分别保留，卡片显示哪个选择不代替关系的保全。

其他关系只在 Reader 当前已接受的记录之间闭合：

- 之后的 source page 或 changes 加入同一 view 后，纯投影重新形成完整窗口；晚到的 same-event 贡献保留先前的原文并更新同一个事件。
- 暂未读取或已离开有界窗口的关系目标保留 gap，可沿带版本的 anchor 回读。
- 较早、较新页沿 Core 签发的页邻接位置读取；previous-source 意图只选择 Session 保留的原生绑定。客户端保存 DOM 锚点、选区与已接受 frame，不解码 Provider cursor，也不重新拼接贡献。
- 以 `record` 定位时，Core 沿来源分页找到该记录所在的正常阅读窗，保留已接纳的前后文与双向导航；客户端在候选完整接纳后才释放旧窗。`window.anchor` 只表示按版本 anchor 读取的单记录 inspect，与可前后翻页的历史窗分开；park／resume 保留该版本，后到的通知不令它自动跟随，显式返回当前历史时重新打开正常窗口。
- 自动预读较早页而首页仍在窗口中时，`navigation.newer` 为空，实时尾部继续接入；只有首页实际被逐出才保留历史位置，沿 newer 返回后从原 cut 补齐变化。精确原文、来源覆盖与已闭合关系分别解释。

Core 经 [`SessionHistoryObservationPool`](../../packages/core/src/session-history-observation-pool.ts) 共享同一 native source 的 watch；captured 通知沿 Session Timeline publisher 发出。取消一个 reader 不终止 Run。来源失败时保留其他已接受的记录、gap 与重试位置，不用最新版本替换失效的锚点。

来源标签集中在 [`conversation-sources`](../../packages/client-ui/src/lib/conversation-sources.ts)，只索引已接受的 Core 记录与已确认的关系；同一事件可以有多个来源，invocation 来源按 Core 的归属与唯一调用身份只标记对应的 selector。Focus、搜索与 Mobile 复用这个映射；来源标签不产生关联、作者、采用或完成事实。

### captured 记录的存储与版本退休

[Session Store](../../packages/core/src/captured-history.ts) 在同一 SQLite 库中保存 captured 流身份、版本头、正文和顺序索引。近期窗口只限定查询范围。原生历史不复制进该流。默认压缩帧随原库保存。已关闭会话可按[独立冷存储规则](../design/behavior/persistence.md#已关闭会话的独立冷存储)显式迁移符合条件的工具详情。

[FileStore](../../packages/core/src/agent-session-store.ts) 在读快照按原会话、epoch 和序号选取一批版本。[冷段](../../packages/core/src/captured-cold-segments.ts)只处理退休切点后已有压缩帧、仍为当前头的已结束工具。连续查询用返回的序号向后推进。先按版本校验原帧，将原始 JSON 字节按最多 128 KiB 一组压缩。定位符记录段身份、块范围、成员位置和独立校验。回热时按原格式编码，再核对解压后的原始字节。先提交归属登记，写文件前再次核对同一笔登记、原库、关闭版本、原头和原字节，连同登记的成本计算 SQLite 净可复用字节。仅当它超过新段实际分配且逐条能读回时，才提交本批定位符。跳过或回滚不会退休原文。

[独立段文件](../../packages/core/src/captured-cold-file.ts)保存在原库同级的私有目录。按内容命名，不追加修改已经发布的段。需要正文时只解开对应的有界块。目录、用量、已有过程摘要和只查用户输入的路径无需取冷工具详情。读取范围内的缓存不跨请求保留。目录区分待发布、已转冷和已回热。重试时沿同一归属找回未提交的段。回热后清理前重新校验仍在库内的原帧。删除按同一原记录的清理进度移除段。完整备份由[快照回热](../../packages/core/src/session-tier-recovery.ts)逐段处理，在独立副本内校验，不修改原段。快照存在段表或原库旁存在段目录时，按主表行号分批核对无剩余定位符。两者均不存在时走旧库路径，不扫描整库。该判断不覆盖段表和目录同时被外部删除的情况。此机制尚未将完整会话备份精简为只备份主干。

[旧库整理](../../packages/core/src/session-compaction.ts)只从原用户的本机 CLI 进入。在线 RPC 的服务端本身占用语义租约，无法满足离线条件。持有原语义和写入租约后，先查 APFS 独占量。若存活数据已超过可返还的分配，跳过整库写入。否则在同目录用 SQLite `VACUUM INTO` 生成增量回收候选，核对实际分配。用[逐表校验](../../packages/core/src/session-compaction-check.ts)核对双方完整性、定义、原身份、行内容、隐式行号和自增序列。在原库排他事务内复核代际与读者，原子替换并同步目录。中断后仅按原身份和候选文件身份回收暂存件。整理不创建恢复点，也不更改保留策略。

- 一个 Session 只有一条 captured 流。新建的版本索引按 Session、记录 ID 和序号定位，精确版本索引还包含 revision。两者都从原行核对 epoch。排序树按 Session 清理时，节点号直接使用 SQLite 索引已有的 rowid。旧库沿用原索引，打开或写入时不重建整库。
- [排序树](../../packages/core/src/captured-order-tree.ts)为每个已覆盖的历史切点保留原根。普通记录和输入日志都按所属来源、原序和首次序号比较完整排序键。在叶节点右侧插入新记录时，原叶可以直接作为新节点的左子树。顺序追加时，旋转可能重新组成早先的子树。左右子节点已落盘时，可按后序写入顺序用右子节点的下一个编号试查一次。只有 Session、epoch、排序键、记录 ID、记录时间、左右子节点和高度全部相同才复用。未命中照常写新节点，已发布的根和节点保持不变。
- 新建的记录头索引按首次提交序号递增存储。普通历史页在原 Session 内按首次提交序号降序翻页，每条记录取指定切点及以前的最后一个版本。
- 近期 Timeline 按活动标记和记录种类分别选取最近的记录头，组成输入、活动状态和其他活动三组窗口。只对入选头读取最新版本，按首次提交序号升序返回。普通历史页和近期 Timeline 都在记录头核对原 epoch。
- 新增版本只保存一份正文。[captured-body.ts](../../packages/core/src/captured-body.ts) 按版本独立编码非输入类工具记录及符合条件的普通助手回复和系统正文。带输入关联、权限、通知或未知结构的消息保留 JSON。为避免旧读者重建顺序时对时间戳舍入，16 位的毫秒时间戳在新写入和存量整理时均保留 JSON。通常从 2 KiB 正文开始尝试压缩。如果库内已有压缩帧表，且工具记录在同一事务中替换并退休前一版正文，则按该行正文加上单独存储的记录 ID、Session ID 和 revision 的字节数判断是否达到 2 KiB。正文超过 128 KiB，或 Zstd 负载节省不超过 512 字节（未计 4 字节校验值）时，仍保留 JSON。采用 Zstd 的记录将绑定 revision 的校验值和压缩帧存入原列，原文长度及排序时间随版本写入窄表 `captured_tool_frames`。计量与选页按原文字节，读取正文只解码选中版本。帧损坏时保留该版本的缺口，不用最新版本代替。
- 启用压缩写入前，同库所有读写端及恢复、回切候选均须支持这种帧。启动和查询不改变已有正文，原生历史不转码。用 `packages/core:captured-storage-cost` [分阶段验证](../../packages/core/test/captured-storage-cost.test.ts)追加、重放、替换、完整页读取和备份还原，计量口径见[持久化合同](../design/behavior/persistence.md)。
- 每个流有一个私有、耐久、排他的退休切点（`captured_retirement_cuts`），由该规则下第一次改动内容的普通写入，从写入前的序号原子建立。切点及之前的正文保持原样，直到用户确认的显式回收；新写入首次替代规则之前的头版本时，该头版本同样受保护。打开、读取、内容不变的写入与旧格式接管都不建立或移动切点；接管来的原件在之后第一次普通写入前已受保护。
- 已有帧的库可以[整理旧工具正文、普通助手回复和系统正文](../../packages/core/src/captured-frame-maintenance.ts)。普通消息沿用新增版本的字段白名单，规范化时无法识别的扩展字段保留原 JSON。非输入工具版本提交并释放原写锁后，Store 在空闲时只读选取候选，关闭读连接后再尝试压缩。原文至少半页，连同同一行的记录 ID、revision、Session ID 和 epoch 至少占一页。正文不足一页时，先核对同一 Session、epoch 和记录 ID 的头版本序号与种类。只有该版确为当前工具、助手回复或系统消息才读取正文并计入候选。只计正文，编码后须至少少半页，解码结果须逐字节一致。下一笔合格工具写入已有的投影事务核对库身份、进度、原流、退休切点、版本和原字节。只替换切点之后、流已就绪且符合编码条件的非输入正文。窄表和正文使用同一保存点。整理失败保留原正文，仍可维护排序和摘要。
- 首批固定扫描上界，按行号记录扫描进度。行号只用于定位。每批至多检查 64 行，最多选取两条，合计至多 32 KiB。单条大记录可以单独处理，仍受 128 KiB 限制。没有新写入时不轮询。完成后不反复回扫。整理会增加一次性的读写量，页可由原库复用。已有备份共享原数据块时，改写可能暂时增加物理占用。
- 过程摘要投影事务失败，或读取旧切点时已选中退休标记与对应的滞留摘要，Store 可在内存中保留最多两个准确版本键。仅删除未命中不记录。下一笔实际变更的非输入工具提交确认后，在既有投影事务中用独立保存点核对一个键。原库、Session、epoch、记录、序号、revision、退休切点和退休标记仍对应，且记录头已移向同记录的非空后续版本，才可移除旧摘要。此处只检查后续版本行和长度，不解码或确认后续正文完整。原版本头、顺序证据与缺口保持不变。读取不为清理发起写入，后台整理不扫描滞留摘要。
- 退休沿用 SQLite 原列中的 TEXT `'null'` 标记，保留版本头、内容 revision、序号和 epoch。正文在替代版本的同一事务内、插入新正文之前退休，继续复用溢出页。压缩版本同时移除对应的窄表项。
- 已准备顺序索引的流，在原写入持久确认后独立保存该版本的排序证据，以原 Session、epoch、序号和 revision 绑定。后续写入核实这个证据才退休该版本，证据缺失时原正文继续保留。未准备顺序索引的流沿用原退休规则。版本证据随原版本删除，顺序投影随原流删除。
- 读到已退休的正文时，`capturedBodyGaps` 生成一个读取范围内的 `AGENT_CONVERSATION_VERSION_UNAVAILABLE` gap（不为每个退休版本持久化一条 gap）；分页沿版本头前进，使用该 Session 的索引与有界结果，不加载累计历史，也不扫描无关 Session。读者可见的合同见[协议《Ordering and coverage》](../specs/conversation-protocol.md#ordering-and-coverage)。

已有的 captured JSONL 只接管一次（[captured-history-import.ts](../../packages/core/src/captured-history-import.ts) 的 `importCapturedFile`）：沿 writer、事务、source generation 与 durability 边界进行，保留全部完整记录与原文件（`archiveCapturedOriginal` 按内容摘要归档），确认同一个 source witness，之后只有一个活跃的事实 owner，没有双写或 fallback reader。确认结果不确定时，按原事务对账。末尾不完整的记录保留字节与诊断，之前完整的历史照常保留。

原写事务先持久确认正文。同一 Store 在独立事务内维护排序和过程摘要，各用一个保存点。单项失败时保留另一项，整笔回滚后只重做被撤销的成功项。提交结果未知时不重交。派生失败按索引告警，原写回执照常交付。重放原记录可追平排序。

过程窄索引以 Session、epoch、序号、记录身份和 revision 关联。命中可独立解释的步骤时，SQLite 只读取该版本的窄头。缺头时先查正文长度，在当前选页预算内定点读取，能生成窄头时在读事务结束后核对原版本再补写。需要完整语义的记录依旧由其原版本正文给出。超预算的记录使用[精确版本续位](../specs/conversation-protocol.md#process-outline-and-group-pages)，原窗口仍可读。

过程分组只在 Core 内从当前有界成员得出。折叠后的网络与 DOM 成本按组增长，源端挑选和 Core 投影仍与该页成员数有关。原生历史由 Provider 持有，复用受同一文件见证限定的读取范围，未索引冷源首次仍须读取确定成员与版本所需的原始字节。

[AgentMuxClient](../../packages/core/src/client.ts) 为打开对话和翻页保留一个独立的 Provider 读取名额。普通历史、日常增量以及按[对话协议](../specs/conversation-protocol.md)标记的后台读取使用常规名额。是否在预读由发起方说明，Core 无需猜测界面是否可见。两类读取由同一处调度，取消后等底层读取实际结束才归还名额。后台补上一页时，若普通名额已满且原生页尚未开始，Core 明确回报本次让位。客户端保留读位并结束本轮自动补页。若用户已经点击「更早」，就用原游标发起前台读取。原生页一旦开始，用户接管时继续等这一页的结果。其他等待中的对话页沿原请求和游标继续。

Codex 的压缩事件沿原记录展示其私有摘要。供模型恢复使用的上下文替换数组由 Codex 读取规则排除在对话物化范围外；Core 的 JSONL 读取器仍验证完整字节并沿原范围定位、续读和计算摘要。未知事件或缺少文本摘要的压缩记录沿完整读取规则和原预算处理。

Codex 的反向历史读取按正文和实际游标计页。合计达到页预算时，下一页从尚未加入的原记录继续。可选的结构化问答详情使用页内余量，完整详情仍可按原记录读取。单次物理缓冲、记录装配和可传输的页各自约束其所在阶段，原历史可以远大于任一单次读取预算。

大文本以原记录的分段资源读取。Core 连续扫描同一原生字符串时复用文件句柄，块读取仍核对原路径、文件身份和读取边界。资源回查按原分块摘要核验字节。

分级前后的实测及适用范围见[对话过程分级读取案例](../casestudy/conversation-tiered-reading.md)，耗时、可靠性和变更验收归[测试策略](../testing/strategy.md#对话阅读的验证与性能测量)。

读取已接管的 captured 流时，Session Store 从同一 SQLite 只读快照取流状态、切点、原文件见证及有界正文。读取事务结束后，用该见证观察保留的原文件，并将变化作为这次阅读的诊断。普通写入只负责自己的变更和持久确认。同一次对话请求的原生页复用已取得的原来源描述，Provider 读取前后仍核对当前原来源。

已准备的 captured 流使用可重建的位置索引按原序选页。每个已覆盖切点对应不可变的有序树根，节点只持有成员定位和排序依据。Store 从原根按观察流的 `firstSequence` 和各输入日志实例的原提交序分别取有界尾部候选，再沿共同语义排序选页。后到的数据和新来源只进入后续根，已耗尽的来源仍保留在原切点的归并结构中。普通读取和 outline 共用成员，选中的正文版本沿原正文切点读取。

位置索引尚未就绪时，首窗可以先按采集顺序提供已确认的正文。普通首窗如何推进索引准备，见[页位置索引](#页位置索引)。

原事务确认持久后，Store 在同一 writer 锁内独立维护已准备的位置索引。Store 持有清理未确认的派生连接，并在下一笔原写开始前重试释放该句柄。已有索引的流无法确认当前切点时，新窗口按首次采集顺序选页，并说明排序确认缺口。已接纳的有序窗口继续读取原切点。活动写入和原提交的幂等重试都能从已提交版本有界补齐索引。旧 writer 退休的版本若缺少排序证据，普通写入仍保存缺口前已验证的连续区段。显式重建以最新的原记录补出另一个已确认区段，间隔继续报告缺口。读窗核对实际选中的原版本头，并报告正文缺口。

提交记录模式打开当前窗时，Store 可以在本地普通 captured 写事务内，从独立连接读取写入前已确认的快照。资格由同一事务及原会话写入顺序决定，连接打开后再次核对。写入离开事务而持久确认仍在途时，读取沿原确认边界等待。Core 复用本次取得的原生来源和只读见证，交付前仍按当前资格核对来源和删除；已接纳窗沿原切点读取后续增量。增量上界随正文页返回，冻结读取同时核对指定上界。

Hook 的活动查重沿原 Session、captured 流及活动 ID 核对一个已提交记录。流已接管时，同一数据库快照确认删除状态、原流和记录。近期阅读窗口独立于查重，旧活动离开阅读窗口后仍可按原 ID 核对。准确活动的记录或来源读失败时，沿已有活动历史缺口处理，保留已确认状态和健康 Run。

### Provider 原生来源

对话读取的公共合同在[对话协议](../specs/conversation-protocol.md)。下表列出部分内置 Provider 实际打开的原生来源与变化观察（核自各 history／session 适配器）；是否提供原生读取以该 Provider 是否实现 `readSessionHistoryPage`／`observeSessionHistory` 为准，不代表任意安装或厂商版本已验收。

| Provider | 原生来源与身份 | 变化观察 | 原生 Resume |
| --- | --- | --- | --- |
| Grok | [`native-history.ts`](../../packages/providers/src/grok/native-history.ts)：耐久对话 owner 为 `updates.jsonl`；`chat_history.jsonl` 可被 compaction 替换；仅有 ID 时与 Hook 共用原启动环境及工作区定位目录，核对同目录 `summary.json` 与 Session 身份。备份遇到消息流缺失时单列缺口，保留同组可读文件 | 已核验的 JSONL（含首次落盘） | Session ID |
| Pi | [`provider.ts`](../../packages/providers/src/pi/provider.ts)／[`native-history.ts`](../../packages/providers/src/pi/native-history.ts)：`session_file` 的分支 JSONL；身份来自原生 session header 与受信 Hook binding | 同一份 JSONL | session file |
| Antigravity | 终端模式用原生 Hook 或主 CLI 持有的 [`presence/<UUID>.lock` 见证](../../packages/providers/src/antigravity/native-session.ts)。两种见证报告同一 UUID 和日志目录的精简／完整文件时，按[原生文件合同](../../packages/providers/src/antigravity/transcript-source.ts)保留已绑定的文件。ACP 用原 actor 返回的对话 ID 和[原启动 Profile 下的定位](../../packages/providers/src/antigravity/native-session.ts) | `transcript_full.jsonl` 绑定直接观察完整文件，沿同页的切点读取新增记录。`transcript.jsonl` 绑定观察精简文件及同目录的完整文件，按原生步骤匹配截断字段 | Conversation UUID |
| Cursor | [`cursor-native-history.ts`](../../packages/providers/src/cursor/native-history.ts)：当前 Run 打开的 `store.db` 与原生 metadata／conversation protobuf | DB／WAL／journal 原生提交的实际 revision（`observeNativeSqliteHistory`） | Conversation UUID |
| TraeX | [`traex.ts`](../../packages/providers/src/traex/provider.ts) 经 [`app-server-native-session.ts`](../../packages/providers/src/app-server/native-session.ts)／[`app-server-native-history.ts`](../../packages/providers/src/app-server/native-history.ts)：当前 Run 打开的 `rollout-*.jsonl` 与 `session_meta`；页读取由原生 app-server 解释 indexed history | 同一份 rollout（`observeNativeJsonlHistory`） | Session ID |

Hook、Permission、Usage 与问题回答各自单独声明；history reader 可用不代表它们已接入。

历史页为完整内容引用记录原生字节区间与校验值。同一块源数据的转换、块校验和正文校验在一次读取中完成。后续读取引用时独立检查准确源、原记录、块校验与偏移，保留可验证的完整正文。

### Provider 的原生格式差异

公开消息的 `messagePhase` 由各 Provider 解释，公共 `agent.history`、`agent.conversation.inspect/changes` 与共同 UI 直接消费这些记录与阶段，不按厂商另分消息呈现，也不从正文推断完成：

- [Claude](../../packages/providers/src/claude/native-history.ts) 对未中断的真实助手消息读取 `message.stop_reason`，把 `tool_use` 映射为 progress、`end_turn` 映射为 final；未知原因保留为未分类的正文。
- [Codex](../../packages/providers/src/codex/saved-history.ts) 消费消息的 `commentary`／`final_answer`。
- [Hermes](../../packages/providers/src/hermes/native-history.ts) 保留含原生工具请求的助理正文。Hermes 可能已将同一条正文作为答复交付，而保存的记录以工具结果收尾。`finish_reason = tool_calls` 和单次模型响应的 `stop` 都不足以证明整轮阶段，此类正文的阶段保留为未知。
- [Grok](../../packages/providers/src/grok/native-history.ts) 把同一 Session／prompt 的连续公开文本块组成一条消息：首块的字节位置持有稳定身份，之后的文字与成功终局更新这条消息；工具、思考与其他原生记录各保用途。 原 `user_message_chunk` 的 `_meta.syntheticPrompt === true` 明确标记原生合成输入，Provider 将其投影为 `activity` 并贡献既有 `recordPurpose: system-event`；`hideFromScrollback` 单独出现不改变分类，原正文标签不参与判定，`hostTurn` 的私有内容资格保持。组装只存在于本次 Provider 读取中：历史页保留快照切点，精确读取沿字节位置定位，旧的成功终局引用仍能读到完整回复。

Codex 保存的 rollout 由首条 `session_meta` 中的 `history_mode` 声明格式；之后被复制进 fork 的元数据不能改写它（[saved-history.ts](../../packages/providers/src/codex/saved-history.ts) 的 `open`）：

- `history_mode` 为 `paginated` 时，canonical 用户发言是同一 thread、带 turn 的 `event_msg`／`item_completed` 中的 `UserMessage` TurnItem；`response_item` 中 role 为 user 的消息只作为「Model context」过程记录保留原文，内容资格为 private。typed MCP 工具结果中的文件 part 也只在这种格式下提取。
- 同格式下，已由 `retained_source` 确认自身身份的助手模型记录，若前序有同一原 thread 和回合的完整可读 `AgentMessage` 完成记录且原 ID 不同，则沿原 ID 作为 Model context 保留。实际发言由完成记录提供。分页、精确读取和增量共用该判定，正文及两条各自身份均保留，不产生跨 ID 关联。
- 其他格式保留各自原有的合同：`response_item` 的用户消息仍是用户发言。
- 异步 `AgentMessage` 的 `delivery` 表达交付方式。普通通知按原 `content` 呈现并保留消息阶段，问答控件需要经 Provider 核验的原 `questions` 数据。
- 有界的 app-server indexed history（[app-server-native-history.ts](../../packages/providers/src/app-server/native-history.ts)）要求 `thread/read` 返回的 `historyMode` 为 `paginated`，否则页读取报告 `AGENT_SESSION_HISTORY_UNSUPPORTED`，精确记录读取报告记录不受支持；保存的 JSONL 读取不依赖这个 helper。

[Codex 保存历史](../../packages/providers/src/codex/saved-history.ts)中，`multi_agent_v1` 工具会用 user 角色承载回报。适配器核对非客户端写入标记、单个输入项对应的 `multi_agent.subagent_notification` 类型和工具来源后，按原生格式取发送者与可读正文的[阅读区间](../specs/conversation-protocol.md)。未知封装保留原文与诊断。用户粘贴的同形文本不建立协作身份，回报中的状态不判定主回合结果。

原生协作回报由 Provider 的历史适配解释，沿 `collaboration.kind = message` 保留 source、发送者、接收者、记录与回合；[`session-history`](../../packages/core/src/session-history.ts) 核对其原生命名空间，[对话语义流](../../packages/conversation/src/conversation-stream.ts) 把它当作真实的消息边界，不借用父 Session 的作者。共同的 `ConversationView` 显示原生参与者与正文，不以 actor 字符串查询 AgentMux 身份或补头像。没有消息关联的 Hook 快照仍是独立的观察；[`conversation-reply-preview`](../../packages/client-ui/src/lib/conversation-reply-preview.ts) 只生成有界的阅读摘要，不持有关联或正文事实。

### 原生结果的接线与能力边界

[`AgentTurnOutcome`](../../packages/core/src/types.ts) 是记录上的结果合同，与计量、当前活动和 Run 健康分开。Codex 的 [`codexTurnOutcome`](../../packages/providers/src/codex/turn-outcome.ts) 由原生状态观察、输入完成证据与 saved-history 共用；[`codexFailure`](../../packages/providers/src/codex/errors.ts) 保留原生错误码、有限诊断以及 Provider 明确提供的公开摘要。Claude 的结构化主轮错误由它自己的 Hook 适配贡献，缺少可信 turn 身份的信号只作诊断。

Codex 的实时状态与首轮证据共用 [rollout 边界解析](../../packages/providers/src/codex/turn-evidence.ts)。已核对来源的完整记录以追加位置归属；有原生序号时继续核对序号。省略序号的 rollout 以同一文件的准确字节位置识别记录，重叠读取不会再发布旧完成。

Core 在当前活动排序与显示资格判断之前保存结果。历史归一、公共 wire、changes 与 deferred header 都保留 `turnOutcome`；native 记录与 captured witness 只凭明确的 `same-event` 关系归并，迟到的失败不覆盖新的一轮，也不被新的一轮抹去。共享 [`ConversationView`](../../packages/client-ui/src/components/ConversationView.tsx) 把失败卡放在过程折叠之外，原始详情按需读取。外部发布如何使用结果见 [Connector publication](#外部-publication-的接线)。

Provider catalog 的 `turnOutcomes.observation`／`history` 只声明对应适配器已验证能解释的结果类别，不保证所有来源完整。Codex 当前只声明 observation 的结果覆盖：有界的 app-server indexed history 没有轮结果 envelope，因此不声明 history 覆盖；保存的 JSONL 与实时观察仍可提供结果，缺字段时不补成功，也不为补结果无界读取所有 turn。读取故障与模型请求失败由不同 owner 表达。协议见[原生结果协议](../specs/conversation-protocol.md#native-request-and-turn-outcomes)。

### 可读信封与原输入

[`agent-outbound-message`](../../packages/core/src/agent-outbound-message.ts) 组合平台说明和原请求。[`agent-message-render`](../../packages/core/src/agent-message-render.ts) 用 Core 模板生成并解析直发正文和引用通知的 `<msg>` 信封。该模块可供浏览器使用，格式由[统一消息信封](../specs/amux-protocol.md#统一消息信封)定义。

[`ConversationMessage`](../../packages/client-ui/src/components/ConversationMessage.tsx) 与 [`ConversationResourceText`](../../packages/client-ui/src/components/ConversationResourceText.tsx) 复用 Core 的前导解析，将声明和正文交给 [`ConversationInputText`](../../packages/client-ui/src/components/ConversationInputText.tsx) 呈现。完整 Copy 仍从原 parts 与资源取内容。[共同阅读与复制合同](../specs/conversation-protocol.md#reading-and-projection)

输入 coordinator 的 admission intent 保存实际 wire 与 producer 事实。`AgentMuxClient` 核对原 claim、条件与当前授权。受管消息重试复用原 wire；普通 prompt 复用原 wire 时，显式正文、平台内容与来源须和原提交一致。Connector publication 沿 captured writer 的 `inputRef` 与 `publicContent` 核对来源；正文一经编辑，reducer 取消原已核对的共享边界。

### 消息身份的签发与回查

[`agent-message-identity`](../../packages/core/src/agent-message-identity.ts) 复用统一的短对象 ID 分配组件。普通人工对话提交由原 Session、原 Run 和逻辑提交 ID 派生 MID。`agent.send` 省略 MID 时，[原消息账本](../../packages/core/src/agent-global-message-queue.ts) 用自身的 incarnation 和发送 operation ID 派生。已绑定的消息或路由复用原 MID，显式指定的 MID 由原账本核对。`AgentMuxClient.performPromptSubmission` 使用原提交键或已冻结 MID，`prompt-submission` 在实际派发前把 MID、完整 wire 和当时可确认的原生来源一起保存。投递尝试沿各自的 InputKey 寻址。人工首条消息由原 Session 和创建操作派生 MID，启动前与完整 wire 一起冻结于创建输入。Run 绑定后的派发向普通准入传递同一 MID。启动输入的原生历史回读也可用同一来源上完整匹配的冻结 wire 和创建回执核对；无需额外读取历史或增加消息账本。

Session Store 随新 claim 增加 `(Session, MID)` 到原准入位置的索引，正文仍保存在原 claim。历史页、changes 和精确记录读取都由 [`native-input-adoption`](../../packages/core/src/native-input-adoption.ts) 核对原 claim，查找范围只随本次相关的候选增长。纯文本路径使用 MID 定点查找；可用的 Provider 原生元数据沿原 InputKey 和原生准入计划核对。两条路径产生的采用证据由[共同对话协议](../specs/conversation-protocol.md#records-events-and-content-ownership)定义，客户端和 Connector 直接消费共享事件关系。

所有消息发送方共用上述索引。外部渠道原件只有投递键、缺少独立文本定位时，Core 用 MID 在原消息账本的同一快照中取得收件 Session、原 Run 和派发凭据，再按实际投递键读取一次原准入。凭据须对应同一代派发和已接纳的原生输入。来源与原文核验沿共同协议。读取不补写索引、不扫描其他 Run，也不推进收件箱。

读取委派原件时，应用通过 [`AgentMuxClient.readDispatch`](../../packages/core/src/client.ts) 提交原信和参与者身份。直接使用队列 SDK 时，[`DurableAgentMuxMessageQueue.readDispatch(input, reauthorize, diagnose)`](../../packages/core/src/agent-global-message-queue.ts) 要求两个独立回调。队列在回查回复前后分别用原信核验参与资格；第二次核验通过后，才把原信和已准入回复交给 `diagnose` 一次。诊断描述原参与者的身份差异，不能授权，也不推进消费游标。候选索引只提供原件位置和两端 Runtime，正文与回执仍取自原消息。

### A2A 引用通知与邮箱回执

一封原信可以经历多次提醒。[`AgentMuxMessageNotifications`](../../packages/core/src/agent-message-notifications.ts) 按收件 Session 合并唤醒，记录当前空闲机会和有限的延时复核。定时器只触发检查。是否允许重试由 [Core 输入回执](../../packages/core/src/client.ts) 和 [Provider 准备阶段的失败分类](../../packages/core/src/prompt-preparation.ts) 共同确定。每次投递重新经过原输入资格核验。回执未知、明确拒收和短暂观测失败的处理见 [A2A 引用通知与主动取信](../design/behavior/a2a-collaboration.md#a2a-引用通知与主动取信)。

[`DurableAgentMuxMessageQueue`](../../packages/core/src/agent-global-message-queue.ts) 在同一事务中释放明确未应用的空闲提醒，并为仍待提醒的原信保留最近一次带原因的结果位置。[`a2a_pending_notice_failures`](../../packages/core/src/agent-message-journal.ts) 只保存原信和结果的序号，重新分配或业务结算时清除。打开旧库不扫描历史补建失败原因。按 MID 查看当前状态时，`message.ls` 与 `message.read` 从原结果取得 `pending.reason`，指定通知 ID 则读取那一次尝试。即使前后两次观察都处于等待，[邮箱](../../apps/desktop/src/renderer/src/components/MailboxA2A.tsx)也能在原因变化时更新已打开的回执。收件详情直接使用列表中的回执，已发详情按选中的 MID 重读。

### 注入上下文与发现入口

下表记录当前的 producer 与输入 owner 接线；产品要求见[注入上下文行为](../design/behavior/agent-capabilities-and-messaging.md#agentmux-注入上下文)，格式见 [amux 协议](../specs/amux-protocol.md)。独立的热上下文、用户正文与首次 Input 各有 producer 边界，不因共享 formatter 而合并。

| 路径 | 接线 |
| --- | --- |
| 启动握手与首条输入 | [Core Client](../../packages/core/src/client.ts) 按已确认的作者生成 H2A 或 A2A，另传创建说明和平台任务。[启动组合器](../../packages/core/src/agent-outbound-message.ts) 原样保留首条消息，只从显式提交的 note 读取自动触发声明，放在平台段首行。只有既无请求也无任务的平台说明才提示等待。可选上下文和后续问题按最终发出文本的字节预算取舍。 |
| Goal／PMO 任务上下文 | [Desktop `openGoalPmo`](../../apps/desktop/src/renderer/src/store.ts) 把职责、项目与执行上下文作为显式 `agentMuxNote`，与用户请求分开交给 Core；队列与同 Region 启动器分别保留 note 与可编辑正文，重试不重算已冻结的上下文，正文中的 amux 标签不升级为平台来源。 |
| Goals 探索与 Browser annotations | [Goals `startGoalExploration`](../../apps/desktop/src/renderer/src/lib/goals-entry-actions.ts) 在请求发起时冻结项目说明，以显式 `agentMuxNote` 沿 Region 草稿与启动通路交给 Core，正文独立保留；缺少 Executor 或准备未确认时，两者仍留在同一个启动器。[Browser context formatter](../../apps/desktop/src/renderer/src/lib/browser-annotations.ts) 沿共用的分享外框，经 [Browser Tools Panel](../../apps/desktop/src/renderer/src/components/BrowserToolsPanel.tsx) 加入可编辑草稿；用户编辑、审批后的整段仍按用户正文发送。两者都不新增专用信封，也不从正文标签恢复平台来源。 |
| Core 的普通提交、恢复与 Host 通路 | [Core `composeAgentPrompt`](../../packages/core/src/agent-outbound-message.ts) 统一组合显式平台内容与用户正文，启动引导委托同一个组合 owner；独立的热上下文不附加启动等待语。公开 SDK、Hosted RPC、Main 与 Preload 显式传递 `agentMuxNote`，Core 分别记录平台来源与正文来源。首次 Input 的完整 wire、来源分界与作者冻结在持久意图里；同一 operation 的相同 wire 不允许改变来源，缺少来源事实时明确未知，并保留 Input 与健康 Run。原生 resume 保留用户的空白与换行。 |
| 自动推进与已保存的日程 | [Host Loop Manager](../../apps/host/src/continuous-progress-loop-manager.ts) 首次认领普通推进时冻结用户原文。平台段保留自动触发声明、原安排标识和短通信入口。按需加入签到、Goal 角色和工作流预算说明。已有未来消息时，核对原操作和正文后复用 [Core 保存的消息](../../apps/host/src/goal-runtime.ts)。[投递](../../apps/host/src/continuous-progress-delivery.ts) 沿原操作和条件分别提交正文与平台说明，回执未知时保留原内容。 |

[恢复入口](../../packages/core/src/agent-session-recovery/lifecycle.ts) 优先使用已冻结的输入。新提交的普通恢复输入由 [`composeAgentResumePrompt`](../../packages/core/src/agent-outbound-message.ts) 加入短通信入口，并保留触发声明的首行位置。无输入时不生成消息，独立的 Goal 确认保持完整。

[启动握手](../../packages/core/protocols/agent-runtime.amux.prompt.md)与恢复、自动推进共用[短通信入口](../../packages/core/src/agent-messaging-entries.ts)。[协作模板](../../packages/core/protocols/peer-messaging.amux.prompt.md)另有 A2A 原信和引用通知两种提醒。完整协作合同由 [`message --skill`](../../packages/core/src/agent-messaging-guidance.ts) 展开。

`whoami` 的[公共类型、服务与严格 codec](../specs/public-capabilities.md) 只返回 Session、状态、View 与 unavailable，不带静态 Topic 提示或通信指南。模块目录与本地 Skill 由 [`agentmux-cli-module-skills`](../../packages/core/src/agentmux-cli-module-skills.ts) 按实际命令根生成，基础目录不内联模块全文。已知任务域可以直接读取对应模块；root／object help 由注册表列出下一层，叶子 help 给出该操作的参数、选项与回执说明。Browser program／task、原生恢复、空间 playbook 等各在自己的入口可达，不在所有相邻模块与叶子重复展开。路由由 [`agentmux-cli-help`](../../packages/core/src/agentmux-cli-help.ts) 持有，不新增规则或已读状态 Store；文本可达和被读取，不证明当前模型已经采用。

## Desktop 阅读链

### Focus 的来源与投影寿命

[Focus 行为](../design/behavior/focus-context.md)由同一条读取链兑现。Core 的 Session Store 持有来源身份与终局。Desktop 目录按设备发现，事件携带准确身份时复用单 Session 查询，按 Host 与 SID 合并增量。只有该范围的有效回执才完成复核，缺席、部分失败和隐藏期间未完成的需求仍可重查。目录与正文分别按需取页，后续页不能覆盖已确认删除。

搜索、来源选项、Map 和单轨阅读共同消费目录的终局与读取资格，按准确来源撤回已读窗口并阻止旧异步结果重新发布。独立用户文档不参与撤回。公共 Focus 查询继续共享投影，目录缓存只保建组输入，单轨比较不持有过期 Session 或原始输入。名称变化复用未变的时间线索引与行。

List 与 Cards 共享一个组序投影。项目和 Collection 先聚合活动，再按固定偏好和所选规则排列，交互只临时占住准确组的位置。Recent Focus 保留独立浏览顺序。Mote 入口负责协调提醒，搜索与 Map 复用原协调来源。

访问事件按新到旧保存，计算区间时按写入顺序恢复同值。事件预算为 2000 条和 512 KiB UTF-16 序列化体积，复用未变事件的成本。用户文档写入器以已确认版本为基准省略未变历史，SQLite 保留原值，保存失败不推进基准。

### Desktop 的共同阅读链

```mermaid
flowchart LR
  Provider[Provider 原生记录] --> Core[Core 来源读取与适配]
  Captured[Session Store captured 流] --> Core
  Core --> Semantics[Conversation 纯语义投影]
  Semantics --> Public[Core 公共读取窗口]
  Public --> Window[Desktop IPC 与 Focus 阅读状态]
  Public --> Mobile[Mobile Hosted 阅读状态]
  Window --> Shared[client-ui 共同消息与过程]
  Mobile --> Shared
  Public --> Publication[Binding 与 Publication Outbox]
  Publication --> Adapter[平台适配器]
```

[`SessionPane`](../../apps/desktop/src/renderer/src/components/SessionPane.tsx) 按实际阅读需求启用 [`useSessionUserMessages`](../../apps/desktop/src/renderer/src/lib/session-user-messages.ts)。共同的 [`useConversationView`](../../packages/client-ui/src/lib/use-conversation-view.ts) 经 Desktop 的 [`conversation-read-api`](../../apps/desktop/src/renderer/src/lib/conversation-read-api.ts)、preload 与 Main 的 [`conversation-read-ipc`](../../apps/desktop/src/main/conversation-read-ipc.ts) 调用公共服务。IPC 只持有 sender trust、取消与观察资源，完整窗口严格校验后才交给呈现。

原 Region 在等待连接、创建已确认但状态待观测、Activity 或 Terminal 就绪时，由 SessionPane 在同一个挂载位置持有主 Composer。恢复状态和操作使用 Region 可伸缩的正文区，窄窗中该区可滚动，输入区保留原位置。各阶段提供当前输入资格和呈现，原编辑器、草稿和选区随同一 Session 延续。输入资格沿[输入环境判定](../design/behavior/agent-capabilities-and-messaging.md#输入环境判定与复用边界)，阅读、浮出展示和输入各自沿原 owner。

- 首次读取同时取得同一页的 changes cut，关闭 read→watch 之间的空隙。首窗已显示一侧正文、另一侧仍有首批游标时，观察接通或首批就绪可以在下一次调度补读。仅限原窗空闲、没有待合并来源通知且阅读未被保护时。整窗追读期间收到定源通知，沿用该通知本身的合并期。其间追读完成时，从更新后的切点处理通知，避免取消已经推进原窗的回执而触发整窗重放。到期仍在等整窗时，单个就绪来源可先读，处理完该回执就补先前的整窗缺口，即使单源没有新内容也一样。两路同时通知时，沿原窗把两个切点交给 Core，由有进展的一路先返回，消息抵达的次序不决定先读哪个来源。需要单独复核的来源仍用原切点确认。
- 两路通知合并后按[增量协议](../specs/conversation-protocol.md)重新取样。只有 Core 知道上批还有哪一路未读完。新取样沿用两路已接纳切点，独立于上批余下的读取。两路合读期间的新通知合并排队，避免持续唤醒打断每张回执。一侧确认无变化而另一侧未完成时，保持当前窗版本，继续等待未完成的一侧。普通续读不重复采集已确认空的来源，有新通知仍可接手。相同切点可能对应多次采样。普通续读只匹配这次采样，明确指定签名游标则重放它冻结的原页。并发读者可以独立完成；显式释放原窗会取消仍属这个窗口的全部在途读取。
- 隐藏时取消观察而保留 frame，重新可见时按同一个 view 恢复；卸载或身份切换时显式释放 view。观察断开时，在仍相关的消费者内重开同一个 view，不更换来源，也不重放输入。
- 相邻页或实时读取遇到版本冲突时，共同 Reader 先按原 view 完整重放一次。只有同一范围内的更新版本通过校验，才沿其中的新游标继续原方向。返回最新时，窗口版本冲突沿已接受的来源返回，真实来源变化仍走明确的来源选择。原 view 无法重放时保留已呈现的正文和原恢复入口。重开窗口与后台准备最新页共用同一条来源核验规则。原生首帧先到且已知的 captured epoch 尚待确认时，Reader 沿该窗的 captured opening 游标取得 epoch。新窗通过原来源校验后才替换屏上的正文。
- 重连先尝试呈现已到达的首批内容。若同源首批因焦点、选区或锚点被暂留，Reader 仍用该候选窗的 opening 游标补读。补读和实时变更各自结算，补读结果再次经过原呈现检查。首批游标失败后保留错误与重试入口，同一次唤醒不自动重发。重试取得冻结首批后，仍须沿同窗切点补齐观察间隙，不依赖另一条就绪通知。旧连接的游标不交给新连接。
- 共同阅读面按正文区域是否实际挂载、是否活跃，在该区域所属的文档上监听焦点和选区。这样空态首次显示内容时也能接回监听。焦点移开或选区解除后，重新检查已到达的候选窗，无需等下一条消息触发刷新。
- 新窗口被取消、未取得来源切点，或在等待观察时被另一次切换取代，原窗口仍从原切点继续处理排队中和被打断的读取。观察接通、另一来源首批就绪或整窗还有下一页时，保留一次整窗追读。单来源通知按来源合并，定源读取只消费自己的需求，不能清掉整窗追读。解除选区等呈现限制后也从同一队列取下一次读取。新窗口接管时才清掉旧需求，由新观察从自己的切点补齐。可取消的记录定位要等呈现接纳才算接管。
- 首次普通 latest 从已保存来源读取，完整帧经过 `beforeCommit` 接纳后才启动当前来源发现及同一 view 的实时观察。已接纳的空帧如带有另一来源的 opening 续位，共享 Reader 立即用该续位继续同一窗口。首次绑定及同一已呈现窗口的观察重连都由 view 持有，已完成的普通读取可独立接纳，观察成功后沿该窗切点补齐间隙。显式切换至当前来源先核对来源，Core 的 `activeNativeHistoryBinding` 可从准确观察资源借用尚未保存的 locator。固定 view、cursor 和记录定位各沿原来源，定位的 prepared／cancel／admission 事务保持，临时观察随原操作释放。
- 阅读来源身份与确认操作身份分开：前者使用完整的原生 locator（Provider／Adapter、原生 ID 与记录路径），后者保留确认操作，以隔离并发选择与 A→B→A 的旧资格。对同一 locator 的重新确认不会把阅读窗误标为来源改变，已接受另一来源的窗口仍需显式导航（[session-conversation-window.ts](../../apps/desktop/src/renderer/src/lib/session-conversation-window.ts) 的 `bindingKey`）。宿主只收窄自己的来源变化提示，不清除 Core 的 scope、过期、held、错误或未知事实。

Renderer 桥使用 Core [`conversation-changes`](../../packages/core/src/conversation-changes.ts) 的 `parseConversationReadPageForWindow`／`parseConversationChangesPageForWindow`，严格解析后持有本次响应的不可变副本。窗口组装只复用这个对象已完成的 unit 校验，不重复规范化记录或计算 revision；拷贝或 raw 页仍走严格校验，fragment 收齐后仍校验其内容。这份私有持有权不跨响应缓存、不进入 wire，不改变普通 SDK parser 返回可变 DTO 的行为，也不授予作者、输入或恢复权限。

[`ActivityView`](../../apps/desktop/src/renderer/src/components/ActivityView.tsx) 用 [`useSessionConversationWindow`](../../apps/desktop/src/renderer/src/lib/session-conversation-window.ts) 保持阅读锚点与返回位置，沿同一 view 的 `navigation.older`／`navigation.newer` 补充相邻范围。时间范围读取与 Current／Previous source 是明确的阅读意图。退休 Session、History 与当前对话复用共同读取与呈现，来源失败时保留内容与恢复入口。窗口提交调用共同呈现端口，待提交数据仍由 Reader 持有；Focus pin 保留完整的已接受 frame，不裁出记录再重新投影。

[`RecentFocusTimeline`](../../apps/desktop/src/renderer/src/components/RecentFocusTimeline.tsx) 只为已选择的 Context 挂载共同 view；已读 Context 的完整 frame 在呈现预算内保留，未选中的观察停放而不读取。淘汰以完整 frame 为单位，当前与 pin 的内容保留；Core 暂存的 view 已过期时明确显示错误，不把旧 frame 当成可继续的 cursor。Context 目录、已记录的工作区间与时间尺由 Focus owner 提供，不成为对话关联的来源。

**时间轴的坐标与关系。** [独立时间轴模块](../../apps/desktop/src/renderer/src/timeline/README.md) 提供 ESM 时间映射、区间索引、片段定位和标记排布。标尺、网格与指针读数在可选的 React 入口。Desktop 负责格式、时间窗口、原始记录和选择，[比例适配](../../apps/desktop/src/renderer/src/lib/timeline-scale.ts) 向两个工作面提供 `timePosition` 与 `timeAtPosition`。把窗口内过去的时间归一为从左至右的 `u ∈ [0,1]`，指数位置为 `expm1(k·u) / expm1(k)`，逆向使用 `log1p`。按档位预先求出使右端斜率等于倍率的 `k`。Focus 的过去范围放大同一倍数，参照点两侧的时间精度连续。Goal 使用完整范围。线性沿用原等距投影。工作区间和排期均先裁剪绝对时间，再分别投影两端。指针在标尺反查真实时刻，已知记录直接用原时间。[比例控件](../../apps/desktop/src/renderer/src/components/TimelineScaleControl.tsx) 分别订阅工作面偏好 `timelineScales.focus` 与 `timelineScales.goal`。只保存倍率，沿用 Desktop 的工作面持久化与恢复路径。

Focus 先按时间边界筛选访问，窗口内的记录集合未变时复用分组。项目概览仅合并同一基线上的工作笔画，缩放时从首个相交区间开始绘制。当前工作只延伸到观察时钟，已知结束沿用原记录，未知终点保留为点。各轨保留原片段、原身份与独立命中。离屏轨道在窗口成员、裁剪起点和读数不变时复用按钮，重新展开时以新滚动区观察可见性。

[Focus 时间窗导航](../../apps/desktop/src/renderer/src/lib/use-focus-time-navigation.ts) 统一处理滚轮、档位、显式定位与返回。定位时用标尺的逆映射比较各档可用时长，仅在用户发起操作时求两侧相等的像素留白。返回前取消待保存的手势，避免延迟写入覆盖已恢复的窗口。

Focus 在指数缩放时按行更新片段位置。对具备共同坐标系、按时间排列且互不重叠的 3 到 16 个可见片段，时间轴模块将间隙和片段排成成对的网格列。每个按钮只占一列，保留独立的原始时间、最小命中宽度和键盘顺序。列数上限控制亚像素取整的累积偏移。更长或交叠的行仍逐个定位。标尺每次解析当前系统时区，日期输入沿用相同锚点、时区和草稿的结果。每种语言和时区下，片段的简短时间标签最多保留 256 项，刻度与消息共用的详细时间标签最多保留 1024 项，覆盖一分钟间隔的密集标尺。缓存不含会话、消息或屏幕位置。

[FocusRelationScope](../../apps/desktop/src/renderer/src/components/FocusCardRelations.tsx) 共用参与者窗口。卡片按选择投影，时间轴沿用轨道可见性观察与上下两行预热，只为当前可见范围、选中和追踪的参与者订阅，每人最多读最近 50 个事件。按原 Host、日志代次和 MID 合并两端的同一封信，追踪仍读取原参与者的完整已载入线程。创建与派生只取直接记录，当前轨道与保留历史轨道都按原身份匹配。历史轨道只解析已载入的关系，不增加读取权限。[时间轴关系](../../apps/desktop/src/renderer/src/components/FocusTimelineConnections.tsx) 保留轨道顺序，在几何测量之前按两端的可见范围筛选。主动跳转时可单独查找范围外的原轨道。[通信投影](../../apps/desktop/src/renderer/src/lib/focus-timeline-messages.ts) 按原消息证据去重后的事件时间排序，复用卡片的双向计数。[片段定位](../../apps/desktop/src/renderer/src/lib/focus-timeline-anchors.ts) 用原信时刻、Run 和半开工作区间找发送端。目标时刻按确认的直接输入、原信对应的通知提交、投递、同时工作依次取证。收件输入必须匹配 MID、双方和接收 Run。直接创建或派生用父 Run 和创建时间找起点，用子 Run 与未裁剪工作史找首次工作。两端按同一标尺分别投影。只有实际落在同一对片段且两端相距都小于 10 CSS 像素的相邻消息才共用一次布线，方向相反时交换端点核对。保留首条的几何和各成员的事实，未找到唯一落点时省略该箭头。[跨轨走线](../../apps/desktop/src/renderer/src/lib/focus-timeline-route.ts) 只在两端可见时考虑中间泳道。在一轮定位中，各跨越行共用一次整理的可见区间，用工作时刻、共享标题宽度和消息显示位置找空隙，无需逐段测量排版。每对轨道先合并障碍区间，再按消息时序二分查找两侧可用落点。以两个端点的横向范围为基准，额外绕行不超过标尺宽度的 20%（限制在 30 至 90 CSS 像素）。超出时就近穿行，在中间片段和标记处裁去线条、高光及命中，复用同形状的 SVG 裁剪区域。相邻消息共用一个转角时，优先错开竖段和横段。鼠标经过时使用缓存的泳道与外侧留白坐标。多条命中区相交时先检查曲线的实线底描边，再按原顺序检查扩展命中区。片段或分组事实变化使对应命中失效。滚动复用同层几何，越过可见边界才重新定位。屏外短历史复用不可见按钮的 React 元素，保持原生键盘顺序和逐段命中。跨过左边界的片段仍更新读数起点。长历史只实例化区间索引命中的部分。通用样式按控件语义选取元素，避免使用全局匹配内联样式属性的选择器，减少缩放时的位置变动触发额外样式匹配。正文查找的两种高亮只匹配 ReadingFind 登记范围所在的内容区。Desktop 的文字选区从根元素继承主题，缩放中的片段无需逐个匹配这三条全局伪元素规则。[共用绘制组件](../../apps/desktop/src/renderer/src/components/FocusConnectionDrawing.tsx) 统一绘制线型、箭头、悬停和键盘提示。Goal 消息方向复用 [FocusRelationMark](../../apps/desktop/src/renderer/src/components/FocusRelationMark.tsx) 的通信标志，来源为该次尝试的原始派发和回报。新增使用箭头的界面按同一关系语义复用这两个组件，不能用任务依赖推断创建或通信。上述投影不修改 Core、JSON-RPC、CLI 和 Runtime 事实。

时间轴沿用已布局的连线和可见端点。工作片段、单条提问和收件标记复用现有命中层，按可见原信关联，不从标题或屏幕距离推断关联。检视只更新变化的端点标记和连线强调，不因指针跨过同一片段而重算几何或请求原文。

[通信追踪](../../apps/desktop/src/renderer/src/lib/focus-communication-trace.ts) 仅在主动追踪时从同一观察主体、Host 与来源代次下的线程提取步骤。保持原信键和消息事件顺序，几何投影只决定端点是否可见和收件依据。原文复用协作视图的来源核验。选择仅驻留在时间轴，关闭即释放，无持久化、JSON-RPC 或 CLI 变更。

[时间轴通信索引](../../apps/desktop/src/renderer/src/lib/focus-timeline-mail.ts) 仅连接参与者窗口里的去重原信与已挂载轨道实际使用的记录。收件轨道、消息身份、发送 Session 必须唯一，原生合并还要核验输入采纳关系。片段、追踪和检索复用同一份投影。按轨道订阅，来源变化只失效本行与去重后的对端。未来收件由既有时间轴时钟重新判定。平移和缩放不重读正文。

[检索定位](../../apps/desktop/src/renderer/src/components/FocusTimelineFind.tsx) 持有临时命中身份和返回位置，正文始终由原阅读窗持有。时间导航负责保存和恢复视野，临时展开的行不增加观察需求。索引和定位均为 Desktop 只读呈现，不新增持久状态、JSON-RPC 或 CLI。

[提问回看](../../apps/desktop/src/renderer/src/lib/focus-question-trail.ts) 只在主动打开提问时计算。先从当前阅读来源按范围、Runtime 与展示轨道取已观察的工作记录，再核对原执行 Host、来源 Host 与 Session。原生轮次还须核对 Provider 和原生会话。缺少轮次时复用片段的 Run 和区间匹配规则。定位栏仅保留原记录地址、时刻与修订，刷新后从原页重解，失效项不以附近消息替代。已核的原生输入可定位，摘录仍经过片段与来信的可见性判断。

指针首次在当前连线投影中命中测试时才建立空间索引。同一投影复用索引，换投影后按需重建。键盘聚焦直接定位原线，不依赖指针索引。只有可见及预热的轨道向浏览器提示复用消息头像的合成层，每轨最多 12 个。可见区域外的轨道仍按时间窗维护数量组和键盘顺序，进入预热范围或获得焦点时再绘制头像。隔行直连沿用已有障碍索引，检查两端横坐标之间的完整区间，折线路径只用于留白不足、近邻冲突或需侧向进入的端点。

标尺使用独立布局边界。字体实测和标签避让仍在绘制前完成，避免标题偏移反过来触发外层网格布局。连续缩放应分别测量带连线与无连线的窗口，核对逐帧时间、窗口错位和附加读取。

[时间轴包](../../apps/desktop/src/renderer/src/timeline/package.json) 独立构建。根入口不依赖 React，React 19 和样式分别从 `/react` 与 `/styles.css` 导入。Desktop 在工作树内直接消费同一份源码，保持原构建路径。[打包校验](../../apps/desktop/src/renderer/src/timeline/scripts/check-package.mjs) 在包外离线安装实际归档，先以无 React 环境调用根入口，再验证两种严格 TypeScript 解析、样式和服务端渲染。[发布前检查](../../apps/desktop/src/renderer/src/timeline/RELEASING.md) 分开核对产物、授权和目标作用域。

[区间索引](../../apps/desktop/src/renderer/src/timeline/src/intervals.ts) 缓存每对相邻子树覆盖的起止时刻。查询时跳过与窗口不相交的整段，保留输入顺序、原对象和两端恰落在窗口边缘的事件。时间顺序且互不重叠的区间查询成本为 O(log n + 命中数)，交错或大量重叠时最坏仍为 O(n)。[Focus 标记](../../apps/desktop/src/renderer/src/lib/focus-message-markers.ts) 按原消息页的对象身份弱引用索引，页替换时重新读取时刻，检查是否存在记录可在首次命中时停止。工作轨道在累计 32 段后索引，进行中的结束时间只在裁剪时从当前时钟取得。读取预算、原始时间和来源仍由宿主维护。

[日历刻度](../../apps/desktop/src/renderer/src/lib/focus-timeline-ruler.ts) 每个已挂载标尺最多保留十二份本地日期的网格。键含解析后的时区、模式、实际步长、相位和民用日期。平移复用日期内的候选时刻，按新窗口筛选、定位并测量文字。自由模式始终从当前屏幕坐标反查。日期缓存不含会话信息，不写入数据库。

同轨可见工作区间达到三个时，[Focus 工作轨道](../../apps/desktop/src/renderer/src/components/RecentFocusTimeline.tsx) 调用 `timelineRowBounds`。短历史的左右两端共用一屏预留范围，整体宽度最多两屏。`place()` 只把可见部分交给片段按钮。边界在预留范围内移动时，内部片段沿用原有局部坐标。平移更新容器和发生裁剪的端点，超出预留范围或跨度变化时重新布局。指数窗口有内锚点且两侧斜率连续时，用固定原始起终点之间的指数比例作为历史段局部坐标。平移只改变容器的起点和宽度，锚点以后的端点仍按右侧线性映射换算。越界、退化、斜率不连续或容器过宽时逐段投影。时间事实、焦点和检视仍绑定原区间。轨道源组件保留 Session 订阅与工作区间索引。窗口变化由投影组件消费，轨道事实稳定时无需重跑源组件。消息控件随窗口内的消息组挂载和释放作者订阅。

访问记录按事实版本与观察时钟排序，再按窗口二分查找并保留左缘之前的相交访问。平移与缩放共用 180 ms 的停手保存，`pagehide` 和卸载提交最后选择。项目分组消费原始创建索引的直接边，当前端点按已解析的身份核对，保留历史按原 Host 与 Session 核对。分支只改变可见顺序和左列缩进。

项目概览在轨道绘制边界之外，收起轨道时仍按实际时间更新。每个项目把工作线和在线点各绘制为一条 SVG 路径，同次提交的轨道变更在一个微任务中汇总。卸载时撤回对应贡献。访问、消息和缺口保留各自的悬停颜色。日期标签按语言和时区最多复用 256 个时刻。

固定高度的轨道内容、身份栏、时间区域和移动片段组分别使用 `content-visibility: auto`。每个面板共享一个 `IntersectionObserver`，在视口上下各预留两行。其余行继续计算工作边界、概览和可访问名称，推迟片段的位置样式与文字、胶片排印。聚焦原生按钮也会恢复绘制。没有观察器时直接完整呈现。浏览器是否采纳提示不影响时刻、焦点顺序、命中和数据更新。Goal 按原始记录复用时间范围、事件顺序与概览，在可用宽度变化时重排标记。

[连线路径](../../apps/desktop/src/renderer/src/lib/focus-timeline-route.ts) 按帧共享行缝的占用范围，每层只记录已用横坐标的包围区间。消息按发送时间排序，整组落在时间窗外时在测量端点前跳过。相邻轨道长线直接连接两端。跨行端点近乎对齐、通道畅通且箭头和相邻线有足够空间时直接连到目标，不预留横向折返。片段、头像或相邻连线占用通道时才为避让选择侧向路径。

[Focus 列表](../../apps/desktop/src/renderer/src/lib/focus-context.ts) 批量接收 Session 更新时，未变化的 Session 若仍使用同一时间轴集合，就复用已知的消息数组引用，继续核对来源、版本和流代次。时间轴集合重新发布时，即使单条时间轴对象和版本未变，也要核对消息数组是否被替换。

**时间轴的内容投影。** [Focus 片段规则](../../apps/desktop/src/renderer/src/lib/focus-work-clips.ts) 分开处理原消息、工作区间和封面。未打开独立阅读窗的轨道只将当前来源的用户和助手消息交给 Core 做会话投影，工具输出不进入片段摘要计算。紧凑投影保留原问题的 Run、自动触发排除标记和回复的结局。片段和消息标记共享一次 Core 摘要投影。只有已确认作者、内容可展示的消息能补充标记，其他 Agent 的输入只贡献标记和对话摘录。原消息对象、来源和流代次未变时复用结果。点击只把组内的原记录地址交给同一 Context、Runtime 和 Session 的阅读窗，逐条核对采集 ID 与时刻，完整匹配后显示原文。缩放和悬停不新增历史读取。阅读窗打开后以其记录为准，空窗也不混用其他来源。`focusClipCues` 从已读记录提取有归属的短摘录和惰性图片引用，`focusMessageCues` 按原记录 ID 保留逐条入口。未署名的回复快照仅作为候选文字，不申请图片、不进入对话计数或追踪。`matchFocusClipCues` 只接纳区间与 Run 可唯一匹配的材料。`focusClipStory` 分别选择摘要、封面和按时刻排列的预览帧。纯图消息不会遮掉说明任务的提问。图像只与各自来源绑定，不根据同段出现推断问答关系。

[片段摘录](../../apps/desktop/src/renderer/src/components/FocusExcerpt.tsx) 只解析有 Markdown 特征的有界消息。静态排印和短标题共用解析结果，标尺宽度变化无需重新解析相同的可见摘录。原文和媒体资格由记录来源决定。

[消息标记](../../apps/desktop/src/renderer/src/lib/focus-message-markers.ts) 沿真实时间布局，作者身份与消息角色分开解析。[头像](../../apps/desktop/src/renderer/src/components/FocusSpeakerAvatar.tsx) 复用原来源可用的身份资料。[相邻发言](../../apps/desktop/src/renderer/src/lib/focus-message-context.ts) 从已排序的可见标记向两侧有限查找，数量组只取组内节选。其他 Agent 的发言经 `focusPeerExcerpt` 单独提取，不进入工作摘要。[片段检视](../../apps/desktop/src/renderer/src/lib/focus-timeline-event-facts.ts) 分开提供摘要、对话节选和时间边界。

[移入保护](../../apps/desktop/src/renderer/src/lib/focus-preview-transit.ts) 在指针离开标记时读取一次浮层边界，向浮层移动期间暂缓关闭和切换。[记录窗](../../apps/desktop/src/renderer/src/components/FocusMessagePreview.tsx) 在同一已读列表上检索、筛选和虚拟化显示。大窗由视口确定尺寸和中心，虚拟列表首次测量即可取得可用空间。只有紧贴消息的预览需要持续追踪标记的位置。`Other agents` 和轨道角标共用 `focusMessageVoice`。选中后沿原记录与原读取端口呈现共同正文。阅读范围见[共同消息的有界阅读](../design/behavior/focus-context.md#共同消息的有界阅读)。

[Goal 执行时间轴](../../apps/desktop/src/renderer/src/components/GoalExecutionTimeline.tsx) 使用原尝试的请求、报告、执行人和核验项，只有打开预览才统计核验项。[胶片组件](../../apps/desktop/src/renderer/src/components/TimelineFilm.tsx) 复用已有可见帧和缓存。指针移动更新局部播放头，切帧时才换图，不触发会话查询。缩略图、头像、文字和悬停选择均不写入 Runtime，也不新增 JSON-RPC 或 CLI 能力。

用户命名的阅读点由 [`SaveConversationLandmark`](../../apps/desktop/src/renderer/src/components/ConversationLandmarks.tsx) 经 Main 与公共控制服务写入 [`ConversationLandmarkStore`](../../packages/core/src/conversation-landmark-store.ts)，该 Store 只持引用元数据。`ConversationLandmarkList` 沿 SessionPane 的导航返回原记录。写入未确认时保留 operation 与暂存草稿，不另建一份已保存事实。

资源读取沿 `SessionPane.readHistoryResource` → IPC → [`RuntimeController`](../../apps/desktop/src/main/runtime-controller.ts) → `sessionHistoryResource`。共同的 [`ConversationResourceImage`](../../packages/client-ui/src/components/ConversationResourceImage.tsx) 与 [`readSessionHistoryTextResource`](../../packages/core/src/session-history-content.ts) 校验记录、part、引用、完整 extent 与 digest。粘贴的图片另经 Main 受限的 [`readPastedImage`](../../apps/desktop/src/main/pasted-image-read.ts) 读取，它不能替代原生资源 owner。 已合并的含图输入有唯一且可见的原上传引用时，共同正文会在该引用位置读取对应的原生资源。冻结选区末尾的分隔空白留在原文中，读取按准确的引用和资源摘要进行。

### Session Timeline 的快照与观察失败

Desktop 的 [`RuntimeController.snapshot`](../../apps/desktop/src/main/runtime-controller.ts) 发布 Runtime 成员。Renderer 依据当前读者或需要核对的原输入，沿准确 Host／Session 独立读取 Timeline。

实时助手答复首次追加时，Main 按原 Host／Session 和窗口导航代次选择 Electron 事件的内容。窗口已确认没有该来源的正文需求时，Main 使用 [Core 的有界摘要](../../packages/core/src/session-timeline.ts)，携带原提交位置与版本，供 Renderer 按原顺序更新展示。打开阅读面或核对原输入的窗口继续接收完整事件。打开期间迟到的摘要只触发同源补读，已读正文保留。工具、原输入、upsert 和 update 沿既有完整事件路径。Core 到 Main 的 Hosted 传输仍发送原事件。

- 单个 Session 的 Timeline 读不到时，已确认的同 Host 成员与 Run 事实照常发布；失败只附在该 Session 的 `SessionSnapshot.timelineObservation` 上，带着它的 Run 与具体原因。
- Renderer 对齐成员时保留该 Session 最后一次可读的页，[`sessionServiceNotices`](../../apps/desktop/src/renderer/src/lib/session-service-notices.ts) 在该 Session 的本地与全局服务窗里说明重读动作。整个 Host 不因此被标为不可用，缺页也不被补成成功的空记录。
- 准确 Host／Session／Run 的 Timeline 读取成功后，收起该次观察失败。摘要、其他 Session 或连接恢复各自保留原含义。
- 状态读取已明确切换到新 Run 时，旧 Run 的观察诊断不再投影；旧页仍由持久 Session 保留，旧 Run 迟到的读取不能清除新 Run 的失败。Timeline 返回另一个 Session 的身份时明确拒绝。

### 共同呈现的职责分层

| 层 | 持有的事实与责任 | 不持有 |
| --- | --- | --- |
| Core 已接受窗口 | 记录、事件、贡献关系、角色、顺序、覆盖、版本、分页与资源引用 | DOM、选区、卡片外壳与滚动位置 |
| 共同阅读适配（`describeConversationWindow`） | 把完整窗口投影为统一的 records／originals，附加来源与 speaker 的呈现 | 第二次关联、按正文去重、来源页拼接 |
| 共同呈现序列（[`conversation-record-sequence`](../../packages/client-ui/src/lib/conversation-record-sequence.ts)） | 按顺序生成消息与过程布局、稳定的展示身份与纯视图锚点 | Provider 特例、输入资格、完成或历史完整性 |
| 一个阅读位置的呈现事务（[`useConversationRecordLayout`](../../packages/client-ui/src/lib/use-conversation-record-layout.ts)） | 已呈现版本、候选布局、锚点、选区／焦点保护、展开与提交反馈 | 新的消息账本、持久状态、其他位置的阅读选择 |
| 共同正文与卡片（`ConversationMessage` 等） | 原文、资源、Copy、来源详情、可访问的披露与薄外壳 | 读取调度、发送／恢复状态机 |
| 宿主容器 | Host／Session 绑定、平台能力、输入控制器、布局槽与可见性 | 独立的消息归并或同类的过程 renderer |

Core 语义窗口、已呈现布局与视口是三个不同的范围。取得完整合法的窗口，不要求在同一帧挂载全部重内容；延后呈现也不能把部分传输片段当作已接受的窗口。

### 统一序列与展示身份

[`ConversationView`](../../packages/client-ui/src/components/ConversationView.tsx) 把统一有序的 records 直接交给 [`ConversationRecordSequence`](../../packages/client-ui/src/components/ConversationRecordSequence.tsx)，不把 canonical records 拆成 native 主干与 captured 插入列表再恢复顺序。来源差异留在记录与资源的内容适配中，不形成第二套定位、折叠与排序协议；`originalRecords` 继续供完整原文、来源详情与资源定位使用。

纯函数 `projectConversationRecordSequence` 的分组规则：

- 连续的 `process` 记录组成一个过程组。observation，以及 native 协作消息（`collaboration.kind = message`），在已有过程组打开时作为组内成员加入，Core 角色不变；没有打开的过程组时，它们作为独立记录呈现。turn metrics 与 observation 保留各自的实际范围：[`projectConversationMetrics`](../../packages/client-ui/src/lib/conversation-metrics.ts) 只把 metrics 贴到原 native 记录上（同一 turn 的读数合并后，挂在本窗口已载入、带该 turn 读数的最后一条记录），是叶节点适配，不参与排序，也不代表完整回合的覆盖。
- 来源或 turn 改变时分组断开；两个已挂载的过程组不会被合并，已保留的成员持有它所在的组。
- 带失败 `turnOutcome` 的记录总是断开分组单独呈现，过程被折叠时失败仍然可读。历史分界与尾部标记是独立的纯视图锚点，没有业务记录、作者或回合身份。
- 过程组 ID 沿上一次布局的成员映射复用：只要任一成员曾属于某个组，就沿用该组 ID；否则由首个成员的展示 key 派生。首个成员离开窗口、后续追加或跨源输入分割时，已挂载的过程不会因为数组下标或新的首项而整组重挂载。

相邻的 `process` 并不自动构成一个业务回合，未知的回合也不从标题、时间或工具名补齐。展示定位以统一记录身份进入，raw 引用经贡献映射回该记录；canonical event、源记录与 DOM key 分别表达。合并贡献使代表记录或事件的身份变化时，只沿 Core 的关系保持阅读连续性，不以正文相同猜测同一个节点。折叠选择属于统一记录或稳定的过程身份。过程组节点以 `data-conversation-process-members` 公布客户端已接纳的成员及其原记录引用。Core outline 的折叠组先呈现摘要，成员按需经原组读取进入呈现序列。时间尺消费已有的记录坐标；点击已加载记录的时间点时，沿同一身份先显露所在的过程组与步骤，再定位记录。未披露的原记录定位沿 Core 的组与成员位置。历史范围入口消费同一普通读窗，可在没有时间尺坐标时继续有界补读。

Desktop 时间尺将 [ConversationView](../../packages/client-ui/src/components/ConversationView.tsx) 已提交的序列与 [ConversationOutlineGroup](../../packages/client-ui/src/components/ConversationOutlineGroup.tsx) 当前接纳的子页关联。原组持有按位置索引的步骤与组内顺序，时间尺沿该顺序以组版本和原记录引用投影记录点。选择记录点由原组核对位置和引用后展开，DOM 只用于确认并定位已通过核对的呈现。组换版或阅读面释放撤下对应记录点。已展开的旧页与精确正文沿原读取所有者保留，公共组和正文协议见[过程分组](../specs/conversation-protocol.md#process-outline-and-group-pages)。

[回复快照](../../packages/client-ui/src/components/ConversationReplyObservationRows.tsx)在普通序列和执行过程内复用同一披露逻辑。单次扫描按来源和可见边界分组，每组只计算一次展开状态。每份快照沿原呈现键记录上次是否已挂载。收起时可以跳过尚未展示的成员，同时保留已读单条在并入组后的原节点。位置表随本次提交替换，不增加 Core 读取或另存消息。

[定位请求](../../packages/client-ui/src/lib/conversation-message-location.ts)与持续高亮的记录键分开传递。命中已接纳记录后，组入口与目标原文都响应本次操作。用户收起后再次定位同一条仍能打开，普通重绘保留用户的收起选择。

[ConversationView](../../packages/client-ui/src/components/ConversationView.tsx) 按各自输入复用阅读派生。原贡献索引随已接纳的原记录数组更新，进度接续、来源标记与回合用量随已接纳的展示记录更新。问题候选沿现有 Core 投影，随已接纳的原页、会话及 Host 身份或同源答案上下文更新。历史分界仅在存在原记录 ID 时查找，随候选记录或该 ID 更新。这些结果借用已有记录，详情开关沿当前结果呈现。

### 一个阅读位置的呈现事务

共同的 [`useConversationRecordLayout`](../../packages/client-ui/src/lib/use-conversation-record-layout.ts) 是每个阅读位置唯一的呈现准入 owner：同时比较版本、canonical 代表项、角色、过程父节点与纯视图锚点，沿实际的 `ownerDocument` 保护 Range、焦点与阅读偏移。`beforeCommit` 调用同一端口，直接传入 records 的共同消费者也经过这个边界。

- 呈现准入只检查与本阅读位置相交的非折叠选区及面内焦点。无法判断选区交集时保留保护。版本、父节点与挂载 key 都未变的节点直接跳过，滚动锚点独立判断。详情档位复用同一个选区边界，只从可能隐藏的记录里保留原选区、焦点或显式定位。单条正文内划词和面内焦点沿 DOM 祖先回到原记录，跨记录选区由 Range 的两个端点及偏移限定所经分支。完整落在选区中的分支直接读取所需记录。已接受记录和档位未变时复用分档结果。
- records、originals、coverage 与布局保持同一个已接受版本；保护解除后由 Reader 核对当前意图再提交。候选帧与提交准入用的选区判定只在这一个事务中（`useConversationReadingSelection`），Desktop 的段落与 Sequence 不各自保留。共享的 `ConversationMessageDisclosure` 与 `CapturedConversationMessage` 目前仍在自身正文含选区时各自监听 `selectionchange`，只用来让含选区的披露保持展开，不参与提交准入；这与[同一阅读位置只有一份阅读保护](../design/behavior/conversation-mode.md#history-使用共同对话阅读面)的约束仍有差距，是实现缺口，不是第二个准入 owner。
- 普通滚动与选区通知复用既有的序列和 placement，不重复计算全窗记录。独立的输入与权限回执由各自 owner 更新，保护不会冻结这些操作事实，也不授予旧卡片当前资格。

[`useConversationReadingSelection`](../../packages/client-ui/src/lib/use-conversation-reading-selection.ts) 把 DOM 中选区的端点与焦点接入 React 提交前的一致性检查：每个候选重新核对真实 DOM，不以 `selectionchange` 已交付为前提；活动的阅读位置只保留一套订阅，停用、换 document 与卸载时释放，快照不持有另一份消息或窗口。没有 DOM 包裹的 [`ConversationReadingCommit`](../../packages/client-ui/src/components/ConversationReadingCommit.tsx) 在 mutation 前让 [`ConversationBodyWork`](../../packages/client-ui/src/lib/conversation-body-work.ts) 采样当前锚点，提交后沿原几何恢复；整帧与首次正文挂载复用这个边界。Desktop 的显式几何端口更新同一个宿主锚点，Current 与贴底意图由宿主持有。

消息呈现提供主正文的角色，BodyWork 用原视口和宿主的跟随意图决定下一次挂载。跟随时，同屏待装入的主正文优先，同级候选优先靠近末尾的正文。读取旧页继续按当前视口调度并保全原锚。所有重正文共用每帧一次的挂载预算，已聚焦的展开入口仍交给原交互处理。

### 有界读取与方向性补读

读取由 Core Reader 沿不透明游标完成，Core 窗口最多保留 `CONVERSATION_MAX_WINDOW_RECORDS`（1200）条记录（[conversation-changes.ts](../../packages/core/src/conversation-changes.ts)）。Desktop 有两种自动补读，分别计数：

- **首窗与时间范围的覆盖补读**（[session-conversation-window.ts](../../apps/desktop/src/renderer/src/lib/session-conversation-window.ts)）。新打开的当前窗在实际阅读区完成布局后，正文不足一屏且没有原用户输入时，沿原 Earlier 游标补到出现现有可读用户消息或本批停止。采用窗口容量对应的总页数上限，包含首窗。普通时间范围在默认 24 小时目标下最多补 2 页，扩大范围时最多补 3 页。折叠的纯原生过程组以摘要的开始时间计入时间跨度，已读到目标时间可以结束时间补读。每页条数为 `min(100, floor((1200 − 已接受记录数) ÷ 来源数))`。两类补读共用一个在途读取并使用 `preserveCurrent`，都保留原尾部。错误、阅读保护、停用、来源变化、无更早记录、达到窗口边界、窗口已有更新缺口及用户接管都结束当前需求。回到同一窗和按版本 anchor 读取沿各自原续读位置。
- **方向性补读**（[`useConversationReadAhead`](../../packages/client-ui/src/lib/use-conversation-read-ahead.ts)）。Desktop 和 Mobile 根据各自视口判断手势是否接近阅读边缘，并同时上报正文高度及距边缘的距离。贴边时距离可保持不变，正文高度仍能证明读到了新的可读空间。共同 Reader 依据已接纳窗的游标串行读取。一份需求最多读取一个 Core 窗口对应的页数，双向预读都使用 `preserveCurrent`。可读储备没有增长、达到保留预算或已移动窗口时，结束当前预读。共同 Reader 把 Core 的 `AGENT_CONVERSATION_WINDOW_FULL` 映射到发起预读的方向，两端继续消费原窗和该方向的原游标。需求的取消与正文保护归[连续回翻的渐进加载](../design/behavior/conversation-mode.md#连续回翻的渐进加载)。

一个阅读位置只有一个在途读取。主动反向且已展示的原窗有对应游标时，共享 Reader 用该游标接替在途的方向读页。被接替的页若先到 Core，Reader 重放同一窗并沿其已确认的新游标继续。Desktop 和 Mobile 的会话阅读入口用 `retainLatest` 打开 Core 窗口。重新可见的最新窗从已接纳切点开始读增量，同时接回观察。历史与最新是两个位置。[最新窗预备](../../packages/client-ui/src/lib/conversation-latest-preparation.ts)只在可见历史保留一个同源、有界的最新位置，复用原观察通知、增量及窗口释放；它没有自己的订阅或持久缓存。显式返回把已备帧交给原接纳流程，也可以立即返回 Core 仍保留的 `navigation.latest` 并接着补读。合法页提交后的几何反馈只推进原有的方向阅读。行为约束见 [History 阅读面](../design/behavior/conversation-mode.md#history-使用共同对话阅读面)。

当一个来源的首批记录仍在读取时，Core 的普通相对增量同时等这批记录和已接入来源的变化。首批记录先到时，只取消本次增量查询，保留已接入来源的原切点，沿已有的 `more` 提示补读。增量先到时，首批记录继续由原窗口持有。Core 在签发新续页游标之前比较切点和覆盖状态，未变化的回执沿用已接纳版本与原游标。指定来源、冻结范围和重放仍各自读取所指的内容。见[来源交错验证](../../packages/core/test/conversation-source-isolation.test.ts)。

[共享视图](../../packages/client-ui/src/lib/use-conversation-view.ts)接通观察后从已接受切点补齐空档。两个来源同时就绪时，同一代观察只需一次补读。首窗先交付原生正文、后补齐 captured 代次时，旧订阅的最后一条通知可能仍在途中。第二代观察接通前，即使已从同一切点读过一次，也无法覆盖随后发生的写入。交接后仍从该切点补读，迟到的旧通知失去提交资格。[首窗交接测试](../../apps/desktop/test/conversation-latest-auto.integration.test.tsx)分别验证这两条路径。

覆盖补读从实际阅读区所属 document 的呈现机会之后开始，沿同一 Reader 读取。显式 Earlier 接管已经发出的同向页时沿用原在途操作和窗版本，同时推进当前用户意图，阻止迟到的首次来源发现替换窗口。仅当 Core 确认原页因保留当前记录的预算无法接纳时，才沿同一原游标续一次普通 Earlier。

#### 页位置索引

Core Reader 为每个 view 保留一份位置索引（[conversation-reader.ts](../../packages/core/src/conversation-reader.ts) 的 `HistoryPosition`），只记录实际访问过的页：该页的输入位置（Provider 提供 `replayCursor` 时带上它）、limit、切点和各来源的原序边界。已访问的历史页保存 native 首末记录 ID、条数和原序记录版本摘要，以及 captured 首末序号、条数和原序记录位置摘要。没有 `replayCursor` 的原生首页保留原先读到的页快照对象。

按原序选取的 captured 页记录准确的原物理成员和每个来源的继续位置。续页以首窗已确认的切点冻结成员，补录或后到归属仍沿原 changes 路径推进。向下返程及返回最新使用同一批已接纳成员。

新 captured 流在首次原写提交后建立原序根，后续沿原写增量维护。普通首窗由 Store 推进未建或落后的派生原序，每次处理同一 epoch 内的一个有界区间。后台区间分别尝试取得原写入锁，在独立 SQLite 连接提交，区间之间释放锁并交还执行机会。旧库某条历史正文已退休时，可从仍有确证的当前记录版本建立新切点。锁忙或准备未完时，首窗保留可读原文并标明原序未确认，已接纳的旧窗沿原切点和原游标续读。`conversation.inspect`、CLI 和两种正文投影复用同一 Store 选择。

源的原页可以在独立首窗接入或活跃变化时加入位置索引。窗内不再有该源的正文时，Reader 沿实际淘汰的一侧找回该源最近的原位置。任一方向重访同一原页时，如果该页拥有另一来源已经淘汰、且当前方向没有单独续位的原成员，一次读取恢复同页两路贡献。已确认但未访问的 Earlier 尾部仍使用原页的续位。方向游标绑定原 view、修订和实际相邻页号，完整读取位置从这个 view 的索引取得。两个来源的相邻位置相同才共读原页，其余分别沿各自位置读取。已保留最新页仍沿原窗直接返回。

- 沿 navigation 回到已访问的相邻页时，Reader 先复用已保留的完整原页贡献。较新页须匹配最新保留帧的同一原位置与切点；其余相邻页沿原位置与 limit 读取。无游标的原生首页使用保留的原页快照。成功读取的来源须核对自己的原序位置与续位，证明失配则保留原窗并报告失败。读取失败的来源保留原索引和明确的 coverage 缺口，另一健康来源的已核记录可先接回。缺失来源仍可沿原位置重试。
- 不相邻的位置直接拒绝。冻结的历史窗中原记录的版本改变时同样拒绝，不悄悄换成新版本，新版本只经 changes 的切点进入。
- 由 changes 首次交付的记录写入同一位置索引的实时段。原生来源记录原 ID、顺序、已接受版本与首次交付的切点范围。已离窗记录的迟到版本仍回原位置，返程只重读原范围与该版本实际交付的范围。Captured 沿原 epoch 和已接受切点重开，限额按原 `firstSequence` 成员计算。正文退休或本次无读取资格的成员仍占原来源位置，只有已接纳正文参与阅读导航。两种来源各自确认与重试。记录凭据属于临时窗预算，保留的原始正文仍归各自来源。

### 数据准备与渐进呈现

共同布局为每个阅读位置持有一个 [`ConversationBodyWork`](../../packages/client-ui/src/lib/conversation-body-work.ts)：经 `ownerDocument` 的 IntersectionObserver 维护邻近候选，每个动画帧最多启动一个重正文的首次挂载，等实际组件提交后再继续。短正文立即呈现；重 Markdown、代码、图片与已展开的工具载荷经 [`ConversationProgressiveBody`](../../packages/client-ui/src/components/ConversationProgressiveBody.tsx) 延后首次工作，记录外壳、来源与 Copy 仍可达。默认折叠的思考或工具详情不使短答案整体变成占位；未自动呈现的正文保留显式展开入口，键盘焦点所在的占位不被后台挂载替换。

- Desktop 已通过时间尺跟踪可见消息，向共同布局提供锚点捕获与恢复动作。此时共同布局只观察阅读区和等待挂载的重正文，首次进入视口仍触发锚点捕获。没有宿主锚点时，共同布局自行跟踪消息行。两种方式都保留原跟随意图，尺寸变化与正文挂载只恢复屏幕位置。
- 首次正文提交复用该次变更前取得的锚点，提交后执行一次几何动作。没有捕获可用锚点时，保留当前用户位置；仍在跟随时由实际贴底动作更新尾部事实。
- 已读正文离屏、隐藏或收起后保留节点；只有内容改变或离开 Core 窗口时才随所属组件释放。隐藏与换 document 解除相应的观察，旧回调不能更新新的阅读位置。
- Sequence 仍遍历完整的已载序列，所以这是有界窗口内的渐进首次挂载，不是固定 DOM 数量的完整虚拟列表。

局部查找由 [`ReadingFind`](../../packages/client-ui/src/components/ReadingFind.tsx) 持有，范围是一个工作面已载入的可读正文，内容与滚动仍归原宿主；Desktop 的 Activity 与 Markdown 预览各自挂载它。尚未挂载的重正文经 [`ReadingFindBodies`](../../packages/client-ui/src/lib/reading-find-body.ts) 登记自己的 `reading` 文本投影与 `reveal` 回调，查找读取这份投影；移到其中的命中时，由同一回调挂载正文，再在原视口内定位。局部查找不读取历史或资源，也不扩大 Core 窗口。Desktop 对话的明确继续动作沿 [公开搜索](../../packages/core/src/search-reader.ts) 传入原 Host、Session、查找词和返回的游标；选中结果以原来源和记录 ID 打开对话阅读器，主阅读面继续保留。

[`ConversationReadingRuler`](../../apps/desktop/src/renderer/src/components/ConversationReadingRuler.tsx) 独立持有可见区状态，IntersectionObserver 的更新只重绘标尺；被观察的节点同时作为 [`conversationReadingAnchor`](../../packages/client-ui/src/lib/conversation-reading-anchor.ts) 的候选，wheel／scroll 优先测量可见节点，不逐条测量历史前缀。观察尚未建立或候选失效时，仍可从当前实际 DOM 取得锚点。性能与选区、返程的验证责任见[测试策略](../testing/strategy.md#任务验收与假绿防护)；源码机制不代表用户现场的测量结果。

### 共同过程、正文与卡片外壳

[`ConversationMessage`](../../packages/client-ui/src/components/ConversationMessage.tsx) 统一正文、Question、reasoning、tool、resource、来源详情与批注；[`ConversationMessageCard.tsx`](../../packages/client-ui/src/components/ConversationMessageCard.tsx) 中的`ConversationSpeechCard`、`SubagentReportCard` 与 `ConversationEventCard` 分别控制发言、协作回报和系统记录的头部与展开，`compact` 是独立的密度维度。captured 的输入、回复与系统记录由 [`CapturedConversationMessage`](../../packages/client-ui/src/components/CapturedConversationMessage.tsx) 适配。

共享的[消息样式](../../packages/client-ui/src/styles/conversation-message.css)与[协作样式](../../packages/client-ui/src/styles/conversation-collaboration.css)经 [`client-ui` 样式入口](../../packages/client-ui/src/styles/index.css)供各宿主消费，变体选择器只作用于本卡片所属的槽，正文中嵌套的原消息按自身类型布局。Mobile 的触控尺寸、外层容器与本端覆盖归 [`conversation.css`](../../apps/mobile/src/conversation/conversation.css)；共同组件的存在不代表两端的视觉、性能或交互已验收。

Core 的 `conversationA2ANotificationId` 从 producer 与 adoption 事实适配通知身份，Desktop、Mobile 与 Focus 交给共享的 `ConversationMessage`。首个 text part 是引用通知时，`ConversationA2AReferences` 按来源范围只读 journal，并以普通 Agent 消息卡直接呈现原信；`ConversationNotificationDetails` 在同一通知位置保留协议与全部贡献的按需原文／JSON，不再次调用消息 renderer。Mobile 沿所选 hosted client 的 `readMessage` 读取，Desktop 沿 Host 路由读取；通知、原信与来源身份各自保留。

[`conversation-input-source`](../../packages/client-ui/src/lib/conversation-input-source.ts) 的纯阅读边界规则区分原 message-key 提交的 rendered wire 与 prompt 的已记录正文。`CapturedConversationMessage` 与 `InputMailboxRecords` 的原提交回执分支消费同一规则；Captured 沿 Core 保存的 `authorExternal` 正文 producer 事实保留外部 journal `envelope.body` 边界，Mailbox 的原提交 `userContent` 仍保留 wire。直接 journal body 和受控输入的显式正文也按 body 阅读。共同 Core parser 只解释完整原信封，完整复制仍取原内容，不把 public-content 资格、协议声明和作者／采用事实混为一个判断。

整条、SID 与局部的 Copy 共用 [`useContentCopyAction`](../../packages/client-ui/src/lib/use-content-copy-action.ts) 的动作原语，各自持有操作、反馈与到期状态；整条 Copy 沿资源 reader 异步取得 deferred 原文。同一消息中后发起的 Copy 取消旧的整条 Copy 尚未完成的准备，已经发往平台的写入仍等待自己的回执；切换来源、卸载与迟到完成都按各自的动作身份处理。原生工具与思考详情的动作身份沿消息来源与 trace 保持，工具调用与结果另外区分字段种类，同字节的新 part 快照不重建动作。`ContentCopyButton` 在原文字节真正改变时重置；缺少稳定 trace 或来源身份的独立 part 保持自身归属。

Desktop 与 Mobile 共用 [`CapturedProcessRecord`](../../packages/client-ui/src/components/CapturedProcessRecord.tsx)、[`WorkflowObservation`](../../packages/client-ui/src/components/WorkflowObservation.tsx) 与 [`ConversationToolPayload`](../../packages/client-ui/src/components/ConversationToolPayload.tsx)，保留参数摘要、来源、完整原文 Copy、编辑差异、定位展开与 `aria-controls`。首次披露后保留详情节点，关闭只隐藏；宿主 wrapper 只提供自己的标尺与定位引用。captured 图标按记录 kind、原生步骤图标按调用／结果 part 决定，工具名称不决定图标种类。观察沿同一过程的固定节点披露，过程开合只隐藏步骤；连续的同一已核作者的进度只收敛重复装饰，消息、SID、时间与动作独立保留。

聊天页的身份轴 [`ConversationAxis`](../../apps/desktop/src/renderer/src/components/ConversationAxis.tsx)、正文 [`AgentMarkdown`](../../packages/client-ui/src/components/AgentMarkdown.tsx)、请求回答卡 `AgentInteractionCard`、IME 输入框 [`ComposerTextarea`](../../packages/client-ui/src/input/ComposerTextarea.tsx)、状态点 [`StatusDot`](../../apps/desktop/src/renderer/src/components/StatusDot.tsx) 与服务窗 [`ServiceWindowNotice`](../../apps/desktop/src/renderer/src/components/ServiceWindowNotice.tsx) 各自持有对应事实，没有聊天专用的副本；Activity 的标尺是 `ConversationReadingRuler`，Activity 内部目前没有独立的行、Run 或回合组件。

标尺用阅读视口已观测的尾部位置和当前窗口选取记录。滚动、实际布局变化和返回最新沿阅读视口的原入口更新位置，标尺渲染沿用该结果。

#### Human Context 的消息正文和附件

[个人消息卡片](../../apps/desktop/src/renderer/src/components/human-context/HumanMessage.tsx) 复用 `ConversationSpeechCard`。同一份存档可按不同目的读取。每个判断只由持有相应事实的一层做出。

| 判断 | 归属和消费 |
| --- | --- |
| 可以保留和交付哪些字段 | [Host 存档](context/human.md#存档身份与留存)先按来源留存，再按本次调用者与版本交付。目录只处理本页最新消息，不为摘要取全文或下载媒体。 |
| 哪些内容对读者有意义 | [连接器](context/connectors/human.md#读取消息和附件)从原件选出一份可见内容。文字、表单标签、显式链接、表格列和媒体位置用 Core 的[只读部件](../specs/connection-protocol.md#正文与附件)表达，原生回调不出连接器。 |
| 文字如何呈现与使用 | [ConversationParts](../../packages/client-ui/src/components/ConversationParts.tsx) 按已确认的标题范围分组，复用 [AgentMarkdown](../../packages/client-ui/src/components/AgentMarkdown.tsx) 的格式化内容和表格。正文、附件名、链接和命中区间来自同一份阅读结果。[正文适配器](../../apps/desktop/src/renderer/src/components/human-context/MessageContent.tsx) 只提供宿主的链接与取件操作。相邻正文先识别完整链接，再应用各段强调。显式目标、只读标签、代码和块边界隔开识别范围。 |
| 何时发生操作 | Desktop 持有阅读位置、焦点和取件请求。[链接和引用](../../packages/client-ui/src/components/ConversationProse.tsx)只在用户操作后回调宿主。查看原文不会执行卡片动作。 |

[`ConversationAttachment`](../../packages/client-ui/src/components/ConversationAttachment.tsx) 呈现文件卡片、播放控件和缩略图。放大图片时固定已载入图片的次序，复用[对话画廊](../../packages/client-ui/src/components/ConversationImageGallery.tsx)的键盘切换、缩放与拖拽。[Desktop 的附件读取器](../../apps/desktop/src/renderer/src/components/human-context/MessageAttachments.tsx) 以来源、消息序号和资源 ID 标识附件，同一聊天和话题共享缩略图与撤回通知，普通采集翻页不清空未变更版本。

[MessageTimeline](../../apps/desktop/src/renderer/src/components/human-context/MessageTimeline.tsx) 只为符合[读取条件](../design/behavior/settings-and-observation.md#图片与附件)的聊天与话题开启自动预览。History 结果及其定位视图保持手动取件。[预览调度](../../apps/desktop/src/renderer/src/components/human-context/imagePreviews.ts) 按窗口限制并发，跳过隐藏窗口或面板。来源修订与附件身份相同才跨阅读器合并在途请求。切换视图后未结束的请求仍占用名额。[Host](context/human.md#个人资料与图片缓存) 核验每次取件，预览不能替代放大和保存原件时的核验。

#### Workflow 组件与 a11y

正式 Desktop 对话经 `SessionPane`／`SessionActivityPresentation` → `ActivityView` → [`ConversationProcessSurface`](../../apps/desktop/src/renderer/src/components/ConversationProcessSurface.tsx) → [`NativeProcessObservation`](../../packages/client-ui/src/components/NativeProcessObservation.tsx) 消费共同观察组件。`RecordedStepsCard` 与宿主的摘要 slot 使用同一个 `RecordedProcessObservation`；`ObservedProcessDock` 只提供受控摘要外壳，共同几何由 [`workflow-observation.css`](../../packages/client-ui/src/styles/workflow-observation.css) 持有。每个展示工作面通过自己的 React context 提供 `AgentSessionComposer` → `AgentComposer.aboveInput` 的 DOM 放置点，所选过程身份留在该 `ActivityView`，不新增 Reader、事实缓存或持久 Store。范围与阅读行为见[对话行为合同](../design/behavior/conversation-mode.md#可复用对话与-workflow-表面组件)，视觉见[共同组件密度](../design/presentation/conversation-mode.md#可复用对话与-workflow-组件密度)。

共同观察组件中的 `WorkflowStatusGlyph`（`WorkflowObservation.tsx`）接受 running、completed、failed、interrupted、killed、paused、queued 七种状态，running 按已记录与在途使用不同图形，只有在途状态带动效；卡片、步骤与 Agent 元信息的展开按钮使用 `aria-expanded`／`aria-controls`。Desktop 的 [`components/workflow/`](../../apps/desktop/src/renderer/src/components/workflow/) 组件集（`WorkflowCard`、`WorkflowDock`、`WorkflowToolRow` 等）目前只由组件 Gallery（`?agentmux-component-gallery=1` 或独立的 Gallery 入口）消费：其中 `workflowPresentation` 把带 `legacyNotice` 的 workflow 退化为普通工具行，旧 daemon 的固定文案只出现在 Gallery fixture 中，生产链路没有设置 `legacyNotice` 的 producer。

SDK 函数 [`capturedToolEdit`](../../packages/core/src/conversation-tool-edit.ts) 只接受唯一、准确的 toolInput invocation。它把来源 Provider ID 和原始字段交给 [Providers 的工具编辑解释入口](../../packages/providers/src/recorded-tool-edit.ts)，取得统一的请求编辑结构。来源未知或有歧义时，原始载荷仍可阅读与复制。共享的 [`conversation-tool-diff`](../../packages/client-ui/src/lib/conversation-tool-diff.ts) 负责排版和有界预览，[结果回顾](../../apps/desktop/src/renderer/src/components/SessionResultReviewContent.tsx) 复用同一结构定位文件。预览截断只影响显示，执行结果由原工具事实确认。

### 原生结果的共同消费

共同阅读适配把已接受记录的 `turnOutcome` 原样交给共享结果卡。卡片只决定摘要、详情、复制与定位的布局；Desktop、Mobile、History 与 Focus 的宿主不解析原生错误，也不因自己的当前状态或过程折叠删去历史结果。deferred 阅读先保留结果与有限摘要，完整载荷沿精确读取取得；当前服务提示收起时，历史卡的身份与内容不变。

### Mobile、样式与宿主差异

[`useHostedConversation`](../../apps/mobile/src/conversation/use-hosted-conversation.ts) 把 Hosted Session 交给同一个 `useConversationView`；[`MobileConversationSurface`](../../apps/mobile/src/conversation/MobileConversationSurface.tsx) 以完整窗口驱动 `ConversationView`。Mobile 的连接、草稿、未确认操作与活动状态保留在各自 owner；历史窗口中存在 Question 时，才挂载同来源的当前答案读取需求。保留页的资源继续使用其 client、Session 与 Host，连接或 Session 改变后不接受旧结果。

手机连接显式采用 [Hosted Session 摘要投影](../specs/public-capabilities.md#hosted-session-摘要投影)。[`useMobilePromptController`](../../apps/mobile/src/conversation/use-mobile-prompt-controller.ts) 继续一条保留的未知消息时，先以摘要中的原 submission 身份确认是否需要正文，再通过既有 `readAgentSession` 读取准确 Session；读取失败保留未知、原请求与编辑草稿。Core 的冻结 wire 和手机保存的用户正文分属各自 owner，手机不重建冻结 wire，也不把两种文本的差异当成输入资格。Agent 恢复继续由 [`recoverMobileAgent`](../../apps/mobile/src/conversation/mobile-agent-recovery.ts) 精确检查原 Session 与 continuity operation，不以摘要缺少正文推断恢复成功或失效。

Hosted Client 已通过所选连接绑定 semantic Host，读取中的 `hostId: 'local'` 是接收方的 route-local namespace，不表示手机或 Desktop 所在的机器：

- [Core `readAgentSessionHistory`](../../packages/core/src/client.ts) 先按 Session descriptor 取得执行 Host，再把响应路由映射回 `local`。
- Desktop 的 [`RuntimeController.readSessionHistory`](../../apps/desktop/src/main/runtime-controller.ts) 对远端同样先选择 client、发送 `local`，最后映射回外侧的 Host。
- MobileMailbox 传给 `useAgentInputMailbox` 的 Host 只用于本地读窗的作用域与 key，不是该 mailbox RPC 的 Host 参数。

这几种 Host 不能按同名字符串比较或互相替换；source Host、执行 Host 与连接路由分别核对，也不能用合法的 route-local 语义掩盖跨连接的迟到结果。当前只接线单个已选的 semantic Host，不等于 Mobile 已支持浏览该 Host 登记的全部其他 Host。

## 输入与 Mailbox

### 消息身份和独立验证

- 上传身份由 Host 保存。Core 在 [附件准备与读取](../../packages/core/src/agent-input-resource.ts) 核验原文件与逻辑输入的归属，沿 [原生续接凭据](../../packages/core/src/agent-session-resume-sources.ts) 识别先前 Run。客户端和连接器只传原引用，图片内容相符不能授予读取权。
- [消息日志](../../packages/core/src/agent-global-message-queue.ts) 持有逻辑输入、等待代次、派发授权和投递尝试的绑定。物理尝试编号用于互斥，反查时还须匹配原 Session、生产者种类和逻辑编号。[回执投影](../../packages/core/src/input-receipt-projection.ts) 区分未读到认领与已派发但结果未知。Core 负责复查和调度，客户端只提交用户所选动作。
- 在已构建依赖和 Core 的工作区运行 `pnpm --filter @agentmux/core test:messages`，独立验证消息日志、授权、输入、交接与恢复。构建连接器和客户端依赖后运行 `pnpm --filter @agentmux/core test:messages:integration`，通过信箱、图片、[派发进程被强制结束](../../packages/core/test/durable-input-handoff-crash.test.ts)和[跨进程用例](../../packages/core/test/message-attachment-process-restart.test.ts) 验证客户端草稿、Host 文件、真实 Runtime 和受控 Provider。不能用纯投影测试替代这条链路。
- [独立消息引擎](../../packages/message-engine/README.md) 提供纯状态转换与三类可替换适配接口。[Core 领域映射](../../packages/core/src/agent-input-engine.ts) 用 `KeyCodec` 映射原件、生产者、目标和物理尝试，把终端、原生和启动协议映射成输送事实。引擎不引用这些协议。Core 负责原消息受理、权限、目标与实际持久资源。SDK、RPC、CLI 仍沿原输入接口取得回执。
- [持久化](../../packages/message-engine/src/journal.ts) 通过一个事务处理等待、停止、恢复、派发和重试。Core 的 [SQLite 适配](../../packages/core/src/agent-global-message-queue.ts) 保留原库、互斥、日志序号、投影及落盘确认。逻辑键相等与物理编号占用是两项检查。创建重试后继时就在同一事务占住尝试编号。可重建的 `input_retry_slots` 索引保留尚未派发的占位，停止后重开时更新代次。派发只豁免原件同代在该目标上的占位，在同一事务转成实际绑定。原件和历史绑定仍独占编号。旧写端也会更新原件的控制位置。SQLite 触发器在同一事务记录有变动的原件，新版写入前按主键重读这些原件的最新控制，修正预留代次或清除已派发的预留。跟踪表、触发器或预留表缺失时在写事务中重建一次。修复事务回滚时变动标记也保留。旧写端运行期间可能忽略预留，回切后不得假定旧版已执行新版的排他检查。导入旧日志时保留已有冲突的所有记录，拒绝占用冲突编号的重试派发，不妨碍无关输入。停止和原回执一起提交。接回未认领交接时记下同库的读取位置，重放旧停止回执不释放新观察。重试只有写入后继的一方可绑定观察者。提交确认丢失时按原操作核对。
- [待恢复交接索引](../../packages/core/src/agent-message-journal.ts)只存原件与收件人标识、日志位置、代次和许可编号。新许可与索引在同一事务写入，停止或控制记录前移时删除对应候选，回切旧写者也会触发删除。冷启动把候选与原等待按原件序号归并分页，不回扫已完成的投递。已认领项按原代次和许可编号随下一次写事务批量清理。崩溃留下的候选只能触发[重新核对](../design/behavior/agent-capabilities-and-messaging.md#保存后谁负责继续)，不能证明可写。
- [调度](../../packages/message-engine/src/scheduler.ts) 按收件人合并唤醒并串行推进。后台优先输入不得越过受保护的输入、交接或等待存储恢复的位置。按[后台输入顺序](../design/behavior/agent-capabilities-and-messaging.md#当前进程与可用通道)限制连续优先推进次数，重建就绪队列保留本轮计数。普通项和优先项分别按轮推进。[就绪索引](../../packages/message-engine/src/round-index.ts)按顺序维护每棵子树最早应获机会的任务。最早屏障可推进时固定两类已等待项的轮次上限，前段重入不能延后屏障或改变后段次序。实际存储失败后原对象第一次复查仍是屏障。核对成员失败后，下一次唤醒重新读取成员，保留同序号存活对象的登记顺序。[Core](../../packages/core/src/client.ts) 持有活跃授权、目标观察、计时器和按收件人索引。同一收件人的等待对象按变化逐个通知，调度器核对当前成员身份后更新普通项、优先项和屏障的顺序。存储重查期间只保留阻塞位置及尚待推进的项。Session 目标未变时只检查新取得观察资格的对象，原生接纳只唤醒本收件人同一 Run 的等待者。活动任务的手动接续由调度器登记。Core 在释放失败观察前核对登记，明确停止和撤权仍优先。调度器不跨重启保存进程状态。
- [传输](../../packages/message-engine/src/transport.ts) 检查派发许可和认领回执所指的原输入、代次、物理尝试。[Core 适配](../../packages/core/src/agent-input-transport.ts) 在原写入租约下读取认领，接入终端、原生协议和启动携带消息。适配器须持有租约等授权完成。提前结束后，迟到授权和拒绝都不能改变该次已关闭的交接。能够确定整条未应用时才允许重试。已认领或结果未知的写入由原载体核对。
- [回执顺序](../../packages/message-engine/src/receipt.ts) 先核对原身份与代次。同一日志内用控制记录位置区分先后，独立核对字节、原生和启动回执。没有位置的旧回执仍按已知派发、认领和等待事实保护。日志位置无法证明实际送达，也不能用来比较不同日志实例。观察者接管按同一 Core 实例的观察版本另行核对。
- [适配器一致性](../../packages/message-engine/src/conformance.ts) 是供独立使用者调用的测试入口，使用可丢弃的隔离资源。内存实现与 Core SQLite 共用同一套回滚、并发和重开检查。增量调度适配器须提供跨收件人对象、同键旧对象和索引实际访问计数，按[检验步骤](../../packages/message-engine/README.md#checking-a-tracked-scheduler)排查错误接纳与隐性遍历。独立传输与调度测试补充故障路径，实际重启和载体写入由宿主验证。
- 在模块目录运行 `npm test`，验证状态转换、乱序、反复恢复、工作区外构建及离线安装。`@agentmux/conversation` 继续单独处理已接受的记录。引擎没有运行时依赖，当前保留私有发布标记。独立分发前需确定许可证并审查版本兼容性。

### 阅读入口与控制入口

| 动作 | 接线与独立事实 |
| --- | --- |
| 普通消息、Queue／steer | Desktop [`AgentSessionComposer`](../../apps/desktop/src/renderer/src/components/AgentSessionComposer.tsx) → store.send／enqueueAgentSteer；Mobile → Hosted Core 输入。草稿、入队、投递与原生采用分别解释。 |
| 当前同步问题与权限 | [`AgentInteractionCard`](../../packages/client-ui/src/components/AgentInteractionCard.tsx) → interaction owner；历史记录不取得当前 pending 资格。 |
| 原生异步问题 | [`projectConversationQuestions`](../../packages/core/src/conversation-questions.ts) → [`AgentAsyncQuestionCard`](../../packages/client-ui/src/components/AgentAsyncQuestionCard.tsx) → 共同的 [`submitQuestionReply`](../../packages/client-ui/src/lib/conversation-question-reply.ts)；Desktop／Mobile 宿主先保存完整意图，再调用 `agent.question.reply`／`replySessionQuestion`。Provider 读取记录并编码原生异步答复，Core 复用输入 journal、条件与 native input owner。选项、草稿、Copy 与导航不派发输入，未知结果只续接原操作。Mobile 的原生异步问题由 [`question-replies`](../../apps/mobile/src/conversation/question-replies.ts) 适配。 |
| 显式打开终端 | SessionPane 选择展示 Region，再向 caret owner 请求该终端；[`TerminalView`](../../apps/desktop/src/renderer/src/components/TerminalView.tsx) 只消费目标明确、可见且非 inert 的请求，保留之后的人工焦点。 |
| reaction／Mailbox | [`useConversationReactions`](../../apps/desktop/src/renderer/src/lib/conversation-reactions.tsx) 沿输入队列发送；[`SessionMailbox`](../../apps/desktop/src/renderer/src/components/SessionMailbox.tsx) 保留消息与 read-marker，详情复用共同 Message。 |

具体行为由[范围与唯一归属](../design/behavior/conversation-mode.md#范围与唯一归属)指向的专题持有。Desktop Composer 的提交资格由纯函数 [`composerSubmitMode`](../../apps/desktop/src/renderer/src/lib/composer-submit-mode.ts) 只从 Session 快照与宿主传入的禁用／只读标记判定，不读取对话阅读窗或历史读取的状态；读取失败与输入资格的关系按[按操作判断强弱依赖](../design/behavior/shared-rules.md#按操作判断强弱依赖)判定。

### Message Tool 的提及与资料读取

[快捷输入与资料选择](../design/behavior/conversation-input.md#message-tools-的事实来源与快捷语法)在 Session 和 Launcher 共用一份草稿。共享编辑器只处理触发范围、选择、异步返回与撤销。[候选入口](../../apps/desktop/src/renderer/src/lib/use-composer-candidates.tsx)按原会话、执行设备和项目限定来源。普通输入不订阅名册或查询资料。切换来源后，旧结果不能写进新草稿。

- `@` 从 Agent 名册和 Mote 目录提及对象。已关联的 Mote 保留原 Runtime 和链接，尚无地址的本地 Mote 仅在选中后向原服务取得地址。提及不改变消息接收者。
- `&` 和 References 使用[同一资料查询](../../apps/desktop/src/renderer/src/lib/use-composer-materials.tsx)。打开时按目录列文件，有关键词时复用项目文件名清单。[目录观察](../../apps/desktop/src/renderer/src/lib/use-composer-directory.ts)按来源区分待查、成功和失败。只有成功回执允许引用该目录，返回行数只描述内容。部分清单保留已确认项。清单不完整或来源失败只在该来源提示。
- [资料、技能和命令入口](../../apps/desktop/src/renderer/src/components/ComposerPicker.tsx)使用编辑器已解析的触发符。打开预览与显示提示共用菜单开关，提示只消费本地说明和配置，不订阅来源，也不注册全局按键。
- [类型与页大小](../../apps/desktop/src/renderer/src/lib/composer-material-filter.ts)由 Desktop 共享。对原清单先匹配和去重，再取每组 30 项，用下一项判断能否翻页。切换类型和页码只更新当前浮层，关闭后释放。客户端编辑器以查询标识核对当前页，更新时复用同一对象的候选行，旧查询不能提交。网格导航按实际行列移动。
- [网页预览](../../apps/desktop/src/renderer/src/components/ComposerBrowserPreview.tsx)仅为可见的内嵌页面读取已有恢复图，核对 Browser、工作区、模式、配置、地址和导航身份。离屏或身份变化后丢弃迟到的结果。不发起页面截图，不把图片写入草稿。选择和读取仍走原对象定位协议，无需新增 JSON-RPC 或 CLI 操作。
- [选中与写入](../../packages/client-ui/src/lib/use-composer-choice.ts)由原编辑器统一处理。快捷输入核对原替换范围，工具按钮沿原选区写入。两者共用一次可撤销的替换。异步选择限定在原来源、草稿和光标，变更后丢弃旧结果。Session 和 Launcher 根据这次选择的状态控制原稿提交，不缓存发送意图，也不阻塞独立的消息队列。
- 设置沿原 Settings、JSON-RPC 和 CLI 的标量设置入口保存。`messageToolCompletion.reference` 控制提及，`messageToolCompletion.material` 控制资料。旧配置未声明资料键时，若已关闭提及或另一个前缀占用 `&`，保留原选择并关闭资料快捷输入。按钮始终独立可用。

[资料来源适配](../../apps/desktop/src/renderer/src/lib/composer-material-sources.tsx)把对象地址或 Browser 标识和 JSON 读取提示存入[语义草稿](../../packages/client-ui/src/lib/composer-semantic-reference.ts)。提交才展开为普通正文。`method` 和 `params` 指向已有公开查询，`expected` 用于与原来源的返回结果比对，不能当作调用参数或执行授权。文件继续走原文件引用和路径处理。面向远端收件人时，本机来源需要可核对的 Runtime。缺少传输观察时向原 Desktop 查询已连接的 owner。未确认只影响依赖此身份的候选，可单独重试。沿用已有 JSON-RPC 和 CLI 能力。

| 资料 | 按原来源核对 |
| --- | --- |
| Browser | 在原 Desktop 的 `browser.targets` 中核对 Browser ID 和导航 ID，再按当前可用的 Browser 能力观察该文档。页面已跳转时不能把新页面当作原文。正文不包含页面 URL、标题或授权信息。 |
| Capsule | 核对原地址、版本和可用实例。`capsule.asset.read` 从入口开始按返回的资源标记续读。实例不可用时仅给出 `capsule.inspect` 查阅入口。 |
| Recall | 选中时才读取相应笔记，核实原库、笔记、文件与已保存修订。接收方按 `notebook.inspect` 核对同一库和笔记的当前修订。 |
| 知识库 | 项目使用 `topic.knowledge.project`。托管 Topic 用 `topic.knowledge.ls` 取得条目资源。目录型 Topic 从所属项目的 Space 和原 Zone 调用 `file.list`，核对 Host、工作区和目录后沿原资源用 `file.read` 续读。展示该 Topic 的其他 Space 不能替代所属项目。 |

对象或修订无法核实时，说明缺失的事实，保留原引用。目录、地址和版本都不证明正文已读。页面和知识库可以变化，投递、读取与采纳各自沿原服务的实际结果判断。

### Message Tool 的追问与投递回执

[输入行为](../design/behavior/conversation-input.md#推荐追问)与[输入呈现](../design/presentation/conversation-input.md#推荐追问)分别约定用户操作与显示位置。Desktop 复用原有历史、观察和输入回执接口。CLI 可用 `amux agent history --source native --kind follow-ups` 核对原始建议。

- [追问读取器](../../packages/client-ui/src/lib/composer-follow-up-reading.ts)限定原 Host、Session、Run、Provider 和原生会话，核对轮次。[追问选择](../../packages/client-ui/src/lib/use-composer-follow-ups.ts)分别处理空页、错源和读取失败。完成态正常只读一次。失败时只在原编辑面保留一个恢复观察，连接后补读。读取中的通知合并为一次复核，持续变化时停止采用。取消或换源使迟到结果失效。
- [Core 输入调度](../../packages/core/src/client.ts)按接收 Session 合并唤醒。处理期间新登记的输入触发下一轮检查。最后一次检查与释放该 Session 的调度权在同一个微任务内完成。随后登记的输入自行启动处理，不依赖下一次输出、重连或用户重试。原派发条件、权限和去重仍由各自的输入回执约束。
- 发送时保留原生来源冲突事实，Core 决定通道。[回执投影](../../packages/core/src/input-receipt-projection.ts)的 `originalInputDeliveryConfirmed` 决定传输是否完成，`originalInputAcceptance` 判断原输入的接收证据。终端确认写入后，本地条目可归档。[输入列表](../../apps/desktop/src/renderer/src/lib/mailbox-input-projection.ts)合并原生采用证据。Mailbox 用 `agentInputDeliveryKey` 与 `agentPromptInputId` 核对实际 Run 和本次尝试编号，并校验原 Host 与 Session。消息帧 MID、逻辑输入编号与本次尝试编号各有用途。热队列归档后，当前告警可保留这一条已加载的原记录用于查看。打开详情沿用逻辑输入编号。普通打开和编辑不扫描归档，不增加定时查询。
- [选择回归](../../apps/desktop/test/composer-follow-up-selection.test.tsx)核对读取次数、观察释放和迟到结果。[真实投递链](../../apps/desktop/test/agent-explicit-steer.test.tsx)通过 Composer、Main 与 Core 连续提交两条同文输入，对照原始写入、身份和提示。[Mailbox 回归](../../apps/desktop/test/session-mailbox.test.tsx)检查未知与等待中回执的显示及原消息入口。
- [连续发送回归](../../packages/core/test/controlled-input-retry.test.ts)在前一条处理结束时登记第二条同文输入，分别核对单次写入和先粘贴再回车两种方式的消息编号、顺序和字节。桌面端另核对回执丢失时原消息留存、后续草稿可编辑，以及权限请求和 Run 变化时没有越界写入。

### 原生输入通道与采用

显式的 `native-conversation` 意图进入输入 journal 与 admission，由 [`prompt-submission`](../../packages/core/src/prompt-submission.ts) 在首次派发前保存 InputKey、Run、目标与 client correlation；同一 key 的未知结果只读回执，不重新发送。Provider 的原生接纳与原生记录采用分别成立，普通终端发送不改变默认目标。外部输入沿 Binding 的显式 `inputTarget` 进入同一准入链，不从发布 frontier 推导写授权。

按正文投递的消息进入 Core 的语义 message key；首次准入时，同一个输入 owner 可以选择 Provider 确认的原生通道。普通受管 A2A 的默认引用通知持有独立的 prompt key，不提前输入原正文。

- 目标是 Core 已确认保存的 Provider source，不是 TUI 当前的选择。来源由进程／FD 采集与保存 ACK 提供；已有 binding 必须属于同一个 Run。当前来源有缺口时不关闭终端通路，也不新增 binding producer。
- Provider 的准备结果在认领前与派发前各重核一次来源；Core 的 CAS 重核前序、来源与私有 actor 快照，不要求 Provider 所选通道与平台私有 actor 同形。
- 冻结后不升级旧的 PTY 计划，不重发未知的原生请求。Provider planner 与采用校验复用同一个机器来源 tuple，精确条件不改写成另一种调用者意图。公共 RPC／CLI 复用消息入口，不另增 reader、journal 或客户端 matcher。

Codex 的受管 actor 写通道由 [Core 的 actor 装配](../../packages/core/src/providers/codex-native-input.ts) 在 executable probe 之后、Runtime prepare 之前选定。它复用 [Provider 的原生调用／输入协议](../../packages/providers/src/codex/input-protocol.ts) 解释 create 与带明确 UUID 的有限 resume 形状：

- ctxmux Run 内的 [`runCodexManaged`](../../packages/core/src/providers/codex-managed-run.ts) 启动同一个认证 app-server。create 时由 TUI 创建初始 thread；resume 时由同一 actor 的生命周期准备先向原 thread 发出原生恢复请求，核对实际生效的 sandbox／approval 与明确的 model／cwd 后，再让 TUI 接回这个已加载的会话。
- 订阅保持到后台 Run 结束；前台退出不停止仍健康的 actor。Provider 的私有认证控制通道报告前台代次，Core 把安全的 `terminalFrontend` 事实投影到 Session。明确的 Resume 沿同一 actor／Run／原生 thread 重开前台，用 Run 的有序输出观察确认新的握手，不释放客户端已有的 Attachment。只有首次恢复的启动输入由该次 TUI 携带，前台接回不重放它；消息 writer 不承担恢复。相对 cwd 在 Run 内解析。
- Core 的 sandbox／approval 选择都进入请求。已有的 `--dangerously-bypass-approvals-and-sandbox` 参数在 create 时交给 TUI，在 resume 时由 helper 按原生语义传递 `danger-full-access`／`never`，只移除 TUI 的权限 token；重复或混用权限形式时不升级。自定义 profile、任意配置覆盖、未知参数／版本与 fork 保持原启动计划。
- [受管进程](../../packages/core/src/providers/codex-managed-run.ts)选定接收进程与端点后，启动和后续读取共享在途的内核身份查询，首次成功即固定该代次。若查询失败，只有仍由启动者直接持有且未退出的子进程可以在下次读取时补查。经启动器间接发现的后代进程缺少连续存活证明，不能仅凭 PID 补认。补查不重新选择端点，不改变原生会话，派发前仍由[接收端核验](../../packages/core/src/providers/codex-managed-frontend.ts)校验原 Run、接收进程和监听关系。
- 认证 token 与实际的 TUI invocation 只存在 StoredSession 的私有 lifecycle 字段里，请求权限沿生命周期计划保留，公开 Session 不展开它们。进程／FD 采集与保存确认核对实际的 TUI，不用转换前的 argv 代表。每次原生派发仍核对同一 Run 的进程 birth、监听者、认证与 thread；受管计划冻结后，请求结果未知或生效策略不符时，在 TUI 提示词交接前明确失败，保留失败阶段与恢复身份，不改用另一个 actor。旧 Run 不迁移，Hook 安装与终端输入走各自的 owner。

没有平台私有 actor 的 Codex Run，由同一 Provider 的[原生持久队列适配](../../packages/providers/src/codex/native-queue.ts)核对主记录 writer、内核进程代次、映射的可执行文件，以及它实际打开的原生 queue／state 文件对象。私有 stdio helper 只初始化、读取 thread 并提交 `thread/queue/add`；它使用隔离配置，必须打开与 writer 相同的原生存储对象，不加载、恢复或开始另一个模型会话。它只贡献 `queue-idle`，不能代表 direct input 或 steer。原生 watcher 的传播时机沿原协议，持久队列接纳不表示会话已取用；采用仍由原生记录上的 correlation 与完整 wire 核对。准备与派发之后的 helper 清理分别结算，清理故障记入 Run 诊断，不覆盖输入回执。

Provider 的 saved-history owner 保留 canonical 用户条目的 client correlation、语义 item ID 和来源。Codex 的旧格式 rollout 从 `response_item` 和配对的 `user_message` 分别读取各字段的原生枚举；两侧的图像细节等级可以使用不同的已知值，图片采用仍须满足[共同对话协议](../specs/conversation-protocol.md#records-events-and-content-ownership)的准确身份核对。普通 PTY 文本沿[消息身份的签发与回查](#消息身份的签发与回查)进入同一事件投影。

共享回执的只读呈现策略归 [`conversation-send-receipts`](../../packages/client-ui/src/lib/conversation-send-receipts.ts)：由原记录、Core 已接受的原生对应和客户端偏好纯投影接收确认、必要提示、等待资格及默认开合／隐藏。`ConversationSubmissionMetadata` 和 `CapturedConversationMessage` 消费同一结果，前者组合原回执、正文及动作，不在 JSX 另算披露规则；[`ConversationMessageDisclosure`](../../packages/client-ui/src/components/ConversationMessageDisclosure.tsx) 保留显式开合、定位、焦点和选区的优先级，实际可见性由原 `useVisibleWork` 限制动效。该策略不调用 Runtime、读取来源、保存配置或创建关联。

### Mailbox 与 A2A journal

外部入站的 `DurableIngressHost.deliver` 调用 `submitAgentMessage`，与本地输入复用 `DurableAgentMuxMessageQueue`、input journal 与准入 owner。[`readAgentInputMailbox`](../../packages/core/src/client.ts) 沿 journal 的 recipient／intent-sequence 索引有界读取受控输入与只读的 submission 引用，SDK、`agent.input.ls` RPC／CLI 与 Hosted 消费同一份严格结果合同，字节分片复用 `JsonReadEntry`。新的 claim CAS 与 typed launch commit 记录首次的 key，旧 claim 或 unknown launch 不回填；每条 admission 仍从其 owner 读取，失败时保留该条内容与缺口。

A2A 与输入共用的消息 journal 是一个 SQLite 数据库（[agent-global-message-queue.ts](../../packages/core/src/agent-global-message-queue.ts)、[agent-message-journal.ts](../../packages/core/src/agent-message-journal.ts)），默认路径由 `defaultAgentMuxMessageQueuePath` 决定（`AGENTMUX_MESSAGE_QUEUE_PATH` 可指定）：

- **单一事务提交**。数据库经 `node:sqlite` 的 `DatabaseSync` 打开；每次操作在 writer mutex 下以一个 `BEGIN IMMEDIATE` 事务执行，不可变记录、收件人、operation、consumer 游标与 Dispatch 索引一起提交或一起回滚。
- **跨进程写互斥**。写入方在相邻的 `<path>.mutex.sqlite` 上取得 `BEGIN EXCLUSIVE`；进程死亡时由内核释放这把锁，因此没有需要回收的 lock 路径，也就没有 check-then-unlink 竞争，遗留的 `.lock` 文件被忽略。只有取锁会等待：最多 300 次、每次间隔 5–15 毫秒的异步重试，失败的句柄立即关闭，避免残留的 SHARED 读租约挡住持有者提交；取锁前尚未执行任何操作，所以等待不会重发效果。
- **持久性**。journal 使用 `journal_mode = DELETE` 与 `synchronous = EXTRA`，保留 SQLite 的原子回滚协议与目录同步 ACK；`busy_timeout = 0`，同步的忙等待不会占住终端或 Hook 的事件循环。只读快照只在持有 writer mutex 时打开，不与 DELETE 模式的提交竞争。
- **权限**。所在目录以 0700 创建，数据库、mutex 与归档文件为 0600。
- **从旧 JSONL 的一次切换**。首次遇到旧格式时，先按内容摘要把原文件归档为 `<path>.original-<sha256>`（复制、校验摘要、同步后再链接发布），再在临时数据库中逐条严格导入（流式 UTF-8 解码，残缺或损坏的记录不会发布部分数据库）并同步；原子 rename 之前再次核对原文件的摘要没有变化（变化时放弃这次切换），rename 之后在 mutex 库中记录这次切换的 incarnation。确认切换后 journal 被移除或替换时明确报错，不会把旧事实当成新历史重新导入；发布完整数据库与写入确认标记之间崩溃时，只需补做持久确认，不会再导入一次或出现第二个 writer。

Desktop 的 [`SessionMailbox`](../../apps/desktop/src/renderer/src/components/SessionMailbox.tsx) 与 [`AgentSessionComposer`](../../apps/desktop/src/renderer/src/components/AgentSessionComposer.tsx)、Mobile 的 [`MobileMailbox`](../../apps/mobile/src/conversation/MobileMailbox.tsx) 通过共同的 [`useAgentInputMailbox`](../../packages/client-ui/src/lib/use-agent-input-mailbox.ts) 消费这份日志。Desktop 沿 Host 路由与 typed IPC 调用，Mobile 使用 Hosted 读口；完整条目通过严格的分片校验后才进入当前读窗。共同的 [`InputMailboxRecords`](../../packages/client-ui/src/components/InputMailboxRecords.tsx) 保留作者、正文、回执与当前的读取失败，本地未发意图与可编辑控件仍归输入 owner。信箱的来源历史与登记行按显示时刻一起排序；只有 input key 相同才连接已有的本地操作，不按正文或时间认定原生采用。

### 邮箱、输入控制器与宿主几何

#### 三类输入的派生投影

本地草稿与待发意图、Core 输入 mailbox、会话输入历史是三个不同 owner 的事实，三路来源本身不构成重复账本。Desktop Inputs 组合三者，各自有独立的覆盖与游标，不能相互代表。Core 的 [`projectSessionInputs`](../../packages/core/src/session-inputs.ts) 唯一解释输入关联；纯函数 [`projectMailboxInputs`](../../apps/desktop/src/renderer/src/lib/mailbox-input-projection.ts) 消费已关联的组与 scoped input 引用，输出 journal／history／local 三类行与本地队列对象。它不按正文、时间或裸 ID 去重，不从 journal 推断本地操作已确认；已打开的本地编辑器在 journal 晚到后保持原节点与未保存的正文，unknown 操作仍可核对。

[`SessionMailbox`](../../apps/desktop/src/renderer/src/components/SessionMailbox.tsx) 直接呈现这些行：共同的 `InputMailboxRecord` 只呈现一条登记，`InputMailboxFrame` 保留读取覆盖与恢复入口，`InputHistoryList` 接收已组合的内容。当前选中的贡献、版本、位置与 Copy／Fill 目标由阅读意图保留，关联与作者更新不会暗中改读另一个版本；hover、pin、键盘与控件由视图持有。Composer 经 `useComposerInputHistory` 持有 Inputs 的原生阅读窗；`SessionMailbox` 接到这个 owner 时复用其记录、输入实体、读取错误、观察失败、冻结与刷新动作，不激活第二个 native view；联合刷新重读查询与原生归属，主刷新另外更新 input mailbox，独立的 Mailbox 持有自己的 scoped reader。

Core 的输入分组比较外部作者时，复用只读的外部作者投影，排除输入授权字段在完整信封与只读记录之间的表示差异；connection、完整 actor、平台会话与消息、binding 及修订仍必须一致。比较不改写作者对象、输入信封或授权回执，也不授予新的执行资格；事实冲突时表达为未知。

#### 记录定位

从邮箱定位到对话记录时，读取与呈现由 Session 宿主的同一次导航意图串接：[`SessionPane`](../../apps/desktop/src/renderer/src/components/SessionPane.tsx) 的 `revealConversationItem` 以 `setRevealRequest` 冻结目标记录、来源与取消信号，目标 [`ActivityView`](../../apps/desktop/src/renderer/src/components/ActivityView.tsx) 消费这个请求，经阅读窗的 `selectRecord` 读取并确认呈现；请求与结果的类型见 [mailbox-message-navigation.ts](../../apps/desktop/src/renderer/src/lib/mailbox-message-navigation.ts)。即使界面仍停在 Terminal，也先启用目标阅读位置的消费者，再等它自己的读取结果；另一个邮箱消费者已返回同一记录不能代表。已有 `ConversationItemRef` 而目标不在最近窗口时，复用 Core 的按记录读取，由该阅读位置打开来源的有界窗口，不以固定次数的 Earlier、全历史扫描或其他消费者的窗口代替。记录进入真实的 Activity 后才确认呈现；成功、失败或被之后的用户意图取消都结束这次导航需求，不留下仅为它启用的后台 reader、轮询或正文副本。行为合同见[邮箱记录一键定位对话](../design/behavior/conversation-input.md#邮箱记录一键定位对话)。

#### 控制器与 Host 身份

Mobile Surface 组合两个独立控制器：[`useMobilePromptController`](../../apps/mobile/src/conversation/use-mobile-prompt-controller.ts) 保留 CAS、冻结的正文、operation／waiting generation 与重连核对；[`useMobileInteractionController`](../../apps/mobile/src/conversation/use-mobile-interaction-controller.ts) 核对请求与同步答复回执。设备上的意图归 [`local-drafts`](../../apps/mobile/src/conversation/local-drafts.ts)，准入、权限与操作回执归 Core。能力目录观察失败时，Surface 提供核对动作，不阻断普通输入，也不清除草稿。控制器没有新增发送协议或操作副本；同步权限与原生异步问题是不同的业务通路，不为共用 hook 合并资格。

#### 浮层布局边界

[`SessionPane`](../../apps/desktop/src/renderer/src/components/SessionPane.tsx) 经 [`usePendingDeliveryLayout`](../../apps/desktop/src/renderer/src/lib/pending-delivery-layout.ts) 提供当前工作面的边界，以及 interaction wrapper／卡片的显式 ref；只有显示终端的 Region 提供该 Session／Run 的 [`TerminalInputGeometry`](../../apps/desktop/src/renderer/src/lib/terminal-view-observation.ts)。辅助阅读面使用自己的边界，不借用主终端的几何。端口沿 Composer／Mailbox 传给 [`ComposerPendingDelivery`](../../apps/desktop/src/renderer/src/components/ComposerPendingDelivery.tsx)，浮层测量自己的 composer 并复用 Floating UI 与 RAF 合并，不从祖先或兄弟节点发现终端或请求。终端 owner 保留有界的输入行与 textarea 观察，可见性与身份变化时解除订阅。这些引用只服务呈现，不授予发送或权限资格，也不进入父工作面高频更新的 React state。

### 人工输入与定时安排的交接

人工输入沿原客户端发送路径及时可用。编辑观察通过同一公共 RPC 通知原 Host，安排和输入分别在各自 owner 核对。行为约束见[自动推进的触发、暂停与认领](../design/behavior/agent-capabilities-and-messaging.md#自动推进的触发暂停与认领)。

| 模块 | 持有的事实与失败范围 |
| --- | --- |
| Desktop 与 Mobile | 客户端观察明确的编辑边沿，只向准确的 Host、Session 和 Run 通知。Desktop 复用 [输入观察](../../apps/desktop/src/renderer/src/lib/continuous-progress-input.ts)与 [主进程入口](../../apps/desktop/src/main/ipc.ts)，Mobile 经[对话输入控制器](../../apps/mobile/src/conversation/use-mobile-prompt-controller.ts)发送同一请求。草稿仍由客户端持有。 |
| Host 输入保护 | [`goal-automation-pause`](../../apps/host/src/goal-automation-pause.ts)核对原 owner instance、Run 和操作回执，再委托原调度器。保护回执的未知只描述这个请求。 |
| Host 调度 | [`ContinuousProgressLoopManager`](../../apps/host/src/continuous-progress-loop-manager.ts)持有原安排的操作和生命周期，通过 [Automation 接入](system-ownership.md#automation)驱动检查。编辑信号仅让未交接的当次定时检查让路，普通持续推进和驻留心跳沿各自规则处理。重复确认已完成的创建只涉及原 Host 保存。原创建的准备可以继续，以后发生的明确控制由同一安排保持。 |
| Core 输入与 Provider | [`deliverContinuousProgress`](../../apps/host/src/continuous-progress-delivery.ts)完成交接前观察，[Host 的 Core 适配](../../apps/host/src/goal-runtime.ts)在实际调用 Core 时标记交接。[Core 输入 owner](../../packages/core/src/prompt-submission.ts)核对原 Session、Run、输入字节、到期项与 Provider 条件，持有原认领与回执。交接后的未知结果沿原输入键核对。 |

操作发现与参数见 [`agent` 模块](../../packages/core/guides/modules/agent.md)和 [`schedule` 模块](../../packages/core/guides/modules/schedule.md)。
Desktop 的 [Mote 快捷配置](../../apps/desktop/src/renderer/src/components/MoteQuickMode.tsx)和 [Mobile 配置控制器](../../apps/mobile/src/navigation/useMoteQuickDraft.ts)读取原恢复操作和控制阶段。查看准备状态保留原请求，用户明确继续时复用同一操作。调度控制和原输入投递分别核对回执。

## Connector publication

这里的发布链路使用 Agent 身份连接器。用户账号、两侧上下文与跨身份授权见[身份连接器与上下文总览](context/README.md)。

### 连接器的 Host 组合与设置路由

[`startAgentMuxHost`](../../apps/host/src/host.ts) 把连接器挂在语义 Host 上；[`createHostConnectionOwner`](../../apps/host/src/connections.ts) 组合一份连接存储、接收器、publication、外部输入授权，以及 Mote 私聊和资料操作。普通 `MOTE.md` 偏好与默认身份的写入由 Host 内部的文件 owner 消费；公开 profile／PNG 由显式的 client 准备，之后 parent 的推进不依赖 Desktop 回调。执行客户端来自同一 Host 的配置，连接器托管身份与 Agent 执行身份分别保留。

Desktop 的 [`desktop-host`](../../apps/desktop/src/main/desktop-host.ts) 启动或连接后台 Host，关闭客户端只释放读取连接，Main 不另建连接器的收发 owner。[`connection-host-ipc`](../../apps/desktop/src/main/connection-host-ipc.ts) 经 RuntimeController 与公共 transport 传递托管目标。设置页的 [`ConnectionHostingSettings`](../../apps/desktop/src/renderer/src/components/settings/ConnectionHostingSettings.tsx) 只为全新的访问发现默认 Host；已有的保存、扫码、Mote 选择与群操作使用各自保留的 Host／Runtime。设置页的手工保存、凭据与 profile 读取复用 [`connectionSettingsPort`](../../apps/desktop/src/renderer/src/lib/connection-settings-port.ts)，其他操作的查询同样携带各自冻结的目标；没有记录 owner 的引用不会绑定到之后选中的 Host。

凭据由 [`ConnectionSecrets`](../../packages/connectors/src/connection-secrets.ts) 保存，写入口为 [`createCredentialAdministration`](../../apps/host/src/credential-administration.ts)；存储格式、权限与旧格式交接只在 [Host 凭据存储](../../apps/host/credential-storage.md) 定义，行为边界见[凭据存储与格式交接合同](../design/behavior/conversation-channels.md#凭据存储与格式交接)。这些是源码接线，不能代替旧凭据交接、安装加载或实际远端收发的验收。

### 外部 publication 的接线

[`RoomBindingHost`](../../packages/connectors/src/room-binding.ts) 在授权动作内冻结 source frontier；native cut、Binding revision、scope 与受众保持各自的含义。旧 Binding 缺少 captured 起点时保留明确的 gap，不用当前的 discovery 重设历史起点。

[`createPublicationConversationPort`](../../packages/connectors/src/core-conversation-port.ts) 复用 Core 的 checkpoint／changes／inspect／watch 与 route／source fence；[`PublicationHost`](../../packages/connectors/src/publication-host.ts) 把之后的读取与观察绑定到同一个 view，经共同 assembler 收到完整窗口后读取 deferred part，再交给 [`PublicationStore`](../../packages/connectors/src/publication-store.ts)。该 Store 在同一事务内持久化表示意图、gap 与下一次读取的 frontier，不再自行选择原生或 captured 的角色、顺序、作者或关联。owner 重开后从持久 cut 继续，gap 沿带版本的 anchor 恢复；临时 view 不成为第二份持久事实。

[`PublicationStore.commitPage`](../../packages/connectors/src/publication-store.ts) 核对当前页请求后，复用 Core 的 `parseConversationUnitsForPage`：只有该不可变页内的原 item 对象免去重复的正文校验，复制、其他页或跨页组装的单位仍严格解析。成员身份只在本次调用内比较，不建立长期缓存；Binding 授权、frontier 与发布事务不变。内容恢复的 `recoverableGaps` 查询与派生索引共享同一套完整资格条件，按 Binding 修订与 rowid 分页，只扫描可恢复的候选；Store 初始化时退役被替代的宽 gap 索引，诊断 gap 仍由覆盖读取与其索引保留。没有可读对象的历史增加，不扩大每页的恢复工作，也不改变 gap 状态或恢复顺序。

[`publication-content`](../../packages/connectors/src/publication-content.ts) 只决定已授权的内容怎样用现有平台能力表示，对原生结果只选取 Provider 声明可公开的摘要。Outbox 保留每个 part／revision 的平台表示与已确认映射；Core 之后的 coalescence 会更新这些表示，但无权重做结果未知的效果。无法表示的资源、未确认的 public span、失效的版本或缺少关系的内容，仍可由 `connection.delivery.ls` 查询，其他可投内容继续流转。平台 ingress 的表示只由持久 ingress 与 Core writer 的 `inputRef` 对账，作者与正文相同不是关联证据。Outbox 的上传、重试与限流合同见 [Connection 协议《投递》](../specs/connection-protocol.md#投递)。

同一单元中带失败 `turnOutcome` 的记录（优先取原生记录）由 `publicationContent` 组成独立的 `failure` 载荷：原生 turn、错误码、Provider 声明的 `publicMessage`、`recovery` 与可选的 HTTP 状态；显式选中单个 part 分享时不生成。[`PublicationStore`](../../packages/connectors/src/publication-store.ts) 以 `<projectionId>-failure` 作为独立表示排入同一个 Outbox，不经 query-feedback；captured 失败早于 Binding 的 captured 起点时记为 `start-cut-unconfirmed` gap。`FeishuPublicationAdapter` 只负责失败卡的格式与回执，缺 `publicMessage` 时使用固定的通用文案，不外发本地原始错误，也不以 Agent 身份发言。

公开作者资料与头像媒体沿同一条可复用链路接入：可信的用户输入由 [`preparePublicUserProfile`](../../apps/host/src/public-author-profile.ts) 准备资料，Input 保存 `authorProfile`，头像字节沿 [`agent.input.resource`](../../packages/core/src/agent-input-resource.ts) 的 `author-avatar` 用途读取；[`publicationSpeaker`](../../packages/connectors/src/publication-speaker.ts) 消费作者及其资料，Agent／A2A 则读取各自的作者 owner。`PublicationHost` 共用相关资料与媒体的在途准备，`PublicationStore` 在连接、应用与原图内容的范围内复用已确认的上传回执；角色卡与 Question 只消费结果，不各自读取配置、上传头像或维护缓存。这条接线复用公开输入与资源合同，不扩展 Agent Provider 的输入语义，也不新增身份或资源 Store；展示的弱依赖与迟到补齐见[公开作者资料与头像](../design/behavior/conversation-channels.md#公开作者资料与头像)。

[`FeishuPublicationAdapter`](../../packages/connectors/src/adapters/feishu/publication.ts) 持有平台编码、请求容量、预备字节与平台回执的解释，不持有对话合并。平台投递、原生采用与个人身份互不代表；权限与 public-content producer 的能力边界见[公共协议](../specs/conversation-protocol.md#state-change-and-delivery)。

### 接收反馈与读取观察窗

连接器只自动发布两个 query-feedback 阶段（[publication-query-feedback.ts](../../packages/connectors/src/publication-query-feedback.ts) 的 `queueQueryFeedback` 只接受 `received` 与 `dispatched`）：

- `received`：外部输入在等待时发布。来源可以是 Core 已确认采用的原生记录，也可以是带 `inputRef` 的 captured 输入，后者在原生采用之前就可恢复这一效果（`projectQueryFeedback`）。
- `dispatched`：只在该输入的 Core 回执确认已投递（`terminal-confirmed`、`admitted` 或 `launch-carried`）后发布（[publication-query-input.ts](../../packages/connectors/src/publication-query-input.ts) 的 `queryInputReceipt`）。

处理中与完成的反应由 Agent 自己选择（[接收反馈与自主 reaction](../design/behavior/conversation-channels.md#接收反馈与自主-reaction)），自动反馈不根据 metrics 或轮结果推断完成、失败或中断。较早阶段的记录仍可读：更新的阶段只取代从未发送的较早显示；已确认的较早标记由一条 `withdraw` 操作撤下，若新旧标记是同一个原生效果，则只取代尚未发送或已确认未应用的旧清理，绝不重放未知的效果（`reconcileQueryFeedback`）。

外部来源的弱读取各自使用 15 秒的观察窗，不给整段区间或整个启动套总时限：入站前文的每次只读资源读取（[durable-ingress.ts](../../packages/connectors/src/durable-ingress.ts)）、飞书 adapter 的每次读取观察与接收器握手（[adapters/feishu/index.ts](../../packages/connectors/src/adapters/feishu/index.ts) 的 `READ_OBSERVATION_MS`、`RECEIVER_HANDSHAKE_MS`）、Discord 的每页历史读取（[adapters/discord/history.ts](../../packages/connectors/src/adapters/discord/history.ts)）。观察窗到期只结束这一次观察；行为边界见[上下文与输入承载](../design/behavior/conversation-channels.md#上下文与输入承载)。

### 连接器的消费与验证

按消息经过的边界核对实现与测试。产品约束见[共同来源与双向交付](../design/behavior/conversation-channels.md#共同来源与双向交付)，接口与授权见 [Connection 协议](../specs/connection-protocol.md)，适配器支持范围见[连接器说明](../../packages/connectors/README.md#conversation-capability-ownership)。[Telegram 验证脚本](../../packages/connectors/scripts/verify-telegram-channel.mjs)覆盖本地协议、CLI 与 Settings，真实账号及平台呈现需单独验证。

| 边界 | 实现与调用者 | 消费测试 |
| --- | --- | --- |
| 原生入站、作者与输入 | [Durable ingress](../../packages/connectors/src/durable-ingress.ts), Core input and the Binding/Grant owners | [Feishu post intake](../../packages/connectors/test/feishu-post-intake-consumer.test.ts), [Discord channel](../../packages/connectors/test/discord-channel.test.ts) |
| 共享对话、来源资格与防回声 | [Publication content](../../packages/connectors/src/publication-content.ts) reads the Core conversation; [PublicationHost](../../packages/connectors/src/publication-host.ts) keeps each audience and effect | [Conversation completeness](../../packages/connectors/test/group-conversation-completeness-consumer.test.ts) |
| 客户端资料展示 | [Channel metadata](../../packages/connectors/README.md#channel-display-metadata), the shared [profile hook](../../apps/desktop/src/renderer/src/lib/use-connector-room-name.ts) and [avatar component](../../packages/client-ui/src/components/ChannelProfileAvatar.tsx); each client owns its image policy | [Profile refresh](../../apps/desktop/test/connector-profile-refresh.test.tsx) |
| 作者公开信息 | [Speaker projection](../../packages/connectors/src/publication-speaker.ts) and adapter rendering | [Human author](../../apps/host/test/author-profile-publication-consumer.test.ts), [A2A](../../packages/connectors/test/a2a-publication-consumer.test.ts) |
| App 图片附件 | [Composer attachment producer](../../apps/desktop/src/renderer/src/lib/use-composer-attachments.ts), the Core input resource and [input image publication](../../packages/connectors/src/publication-input-images.ts) | [App image recovery](../../packages/core/test/vitest.input-image-recovery.config.mts), [input resource cases](../../apps/host/test/input-image-publication-consumer.test.ts) |
| 已记录图片、文件与图表 | The recorded Core resource and [durable publication](../../packages/connectors/README.md#durable-publication); adapter upload and message receipts | [Recorded image](../../packages/connectors/test/recorded-image-publication-consumer.test.ts), [recorded file](../../packages/connectors/test/recorded-file-publication-consumer.test.ts) |
| 问题、权限与反馈 | Core question and interaction responders with independent grants; adapter actions and the Outbox | [Question actions](../../packages/connectors/test/feishu-question-actions.test.ts), [permission actions](../../packages/connectors/test/feishu-permission-actions.test.ts), [query feedback](../../packages/connectors/test/feishu-query-feedback.test.ts) |
| 答复指标与持久效果 | Source turn metrics, [reply metadata](../../packages/connectors/src/publication-reply-metadata.ts), the [Outbox](../../packages/connectors/README.md#durable-publication) | [Reply metadata](../../packages/connectors/test/publication-reply-metadata-consumer.test.ts), [reply footer](../../packages/connectors/test/feishu-reply-footer.test.ts), [worker](../../packages/connectors/test/publication-worker-consumer.test.ts) |

两个 SDK 补丁只在采用工作区依赖配置时生效。[飞书补丁](../../patches/@larksuiteoapi__node-sdk@1.76.0.patch)保留等待 pong 的超时检测，[Discord 补丁](../../patches/@discordjs__ws@2.0.4.patch)为分片连接注入代理。独立安装连接器时需核对实际 SDK 行为。

### 公共消费者与证据范围

[`AgentMuxRpcService`](../../packages/core/src/public-rpc-service.ts) 把 `agent.conversation.inspect`／checkpoint／changes／watch／release 接到统一的 Core owner；[Hosted 合同](../../packages/core/src/hosted-client-contract.ts)、本地 SDK 与 [CLI 命令树](../../packages/core/src/agentmux-cli-commands.ts) 消费同一类型与严格 codec。`agent.history` 与资源 API 保留各自的读取职责，GUI 不需要绕行 CLI。

当前机制与完整的产品验收分别成立。没有提供 native 采用、公开用户内容边界或可寻址答复能力的 Provider，不能由 UI 文案补齐；记录、输入与缺口照常保留。真实的跨接入一致性、进程重启、活跃终端阅读、选区、性能、视觉、安装与当前加载身份，由[测试策略](../testing/strategy.md#任务验收与假绿防护)规定的各类证据分别证明。

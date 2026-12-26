# AMUX 协议管理架构

Core 持有 AMUX 的编译模板和文本生成 API。产品要求见[AMUX 协议与内置 Prompt](../design/behavior/amux-protocols.md)，精确字节形状见[可读协议](../specs/amux-protocol.md)。

## 仓库阅读路径

先分清要改哪一次输入。新消息从[模板源文件](../../packages/core/protocols/README.md)追到[业务调用者](#知识沉淀的业务入口)。历史消息或重试先查[冻结输入](#原-owner-与冻结输入)。

| 想确认的事实 | 读到哪里就够了 |
| --- | --- |
| 初始输入包含哪些固定文字 | 读场景的 `.amux.prompt.md` 变体，沿 `amux:include` 查看静态展开的片段。任务里引用的 CLI 命令只占命令本身的文字 |
| 谁选中变体、填入目标、确认权限 | 查调用 [Core 模板 API](../../packages/core/src/amux-protocol.ts) 的业务代码和上游请求。条件可能在 Core、Host 或客户端，由持有该事实的一侧决定 |
| 后续可以读到哪些说明 | 从 [Guide 入口](../../packages/core/guides/README.md) 找到模块或专项手册。核对实际返回内容时再查 CLI 注册与分发 |
| 构建是否交付了正确版本 | 用生成检查和实际消费测试核对。编译输出在 [Core 生成目录](../../packages/core/src/generated/) 和[官方日程目录](../../packages/official-schedules/catalog.json)，修改回到上游源文件 |

## 模板到调用者

Core 将 `packages/core/protocols/` 中的 `.amux.prompt.md` 元数据、模板与显示样本编译为静态模块。[AMUX API](../../packages/core/src/amux-protocol.ts)提供目录、原模板和参数化渲染。Desktop 协议参考与 CLI 的 Settings guide 使用同一目录。语言或平台差异可在同一模板身份下表达。

调用者从原业务类型取值。formatter 完成 canonical 转义、JSON 编码与内容分界，渲染器只替换一遍模板参数。参数中的模板字符保留为字面量。用户正文只在原输入的正文边界拼接。构建检查模板、变体、必需参数和样本。

### 共用知识沉淀提示

[知识沉淀模块](../../packages/core/protocols/knowledge-consolidation.amux.prompt.md)分别维护召回、提炼、对照、方法、整合与核验。场景模板和 CLI guide 用带 `"amux:include"` 标题的 Markdown 链接引用无参数片段。编译器按源文件解析相对路径和片段名，展开嵌套引用，拒绝未知、循环或含参数的引用。运行时传入的正文和候选不参与展开。

日常启动只展开召回。是否需要写回取决于下一次同范围的普通任务会不会改变。Mote、Knowledge 和 Topic 指南共用 [lookup](../../packages/core/protocols/knowledge-consolidation.amux.prompt.md#lookup) 核对主体、时效和原件版本。长期变更的登记、补交和局部编辑步骤集中在 [integrate](../../packages/core/protocols/knowledge-consolidation.amux.prompt.md#integrate)，只供有写入权限的阶段使用。

长步骤在构建时组成独立手册，实际任务只带权限边界和读取命令。CLI 根据[命令注册表](../../packages/core/src/agentmux-cli-commands.ts)中的静态文档标识，在本地返回一个手册的 Markdown。操作名、只读标志和正文可核对。没有远端资源、模型调用或业务写入。读取回执只能证明返回过说明，采用与复用由[后续任务评测](../testing/mote-knowledge-reuse.md)另行验证。

新 Session 的 `MEMORY.md` 只提供导航。Host 从准确原件读取至多 1 MiB，通过 Core 的 `memoryIndexForLaunch` 取受管状态，连同索引自身的路径与版本交给 Core。普通笔记、链接标题、链接目标和标记原文不随索引进入创建意图。需要历史时从原索引选择相关来源。状态超过 8 KiB 时只报各类数量。缺项不能证明规则有效或不存在。超限、版本不稳或解码失败仍给出诊断和原路径。Core 按最终转义后的预算试装 `text`、调用方提供的 `compactText` 和 `omittedText`，创建意图冻结并签名。已有 Session 和重试沿用原内容。

### 记忆的主体与范围

Agent 根据原件和用户指向区分说话人、被讨论的对象、适用规则与例外。用户明确说改名或两处能核对到相同的稳定身份，才沿用同一主体。两个同名对象都可能符合时，先保留各自的默认值，必要时只问能区分它们的问题。切换窗口、转述、引用和当前接班 Session 本身都不能确定指代。

已有记忆沿用原 `scopeRef`，包括更名后的再次纠正、撤回和重新批准。对有确切身份的新规则，可传入 `{"kind":"project","id":"P17","key":"daily-count"}`。支持 `project`、`mote`、`topic` 和 `session`。只在规则本身属于某个 Session 时使用它的身份。ID 使用原系统的完整稳定标识，不能拿显示名填补未知身份。没有适用实体 ID 的普通规则仍可用原字符串键。

[Core](../../packages/core/src/knowledge-memory.ts) 将类型和 ID 的摘要与简短规则名组合为原有格式的字符串键。按返回值复用，避免跨 Agent 自行换词。原始 ID 不额外写入索引，摘要不能用于授权或证明身份。Core 不推断自然语言含义，也不扫描其他会话。主体、原文和授权由调用者分别核对。同一路径可能有多条独立规则。首次登记时，`previousLine` 指定唯一的目标行，`keepLines` 列出已核对的其他同路径普通行。两者须完整覆盖原版本里的相关行。目标行重复、指向多个入口，或与跨行的链接或图片、引用式链接或其定义相交时，整行替换会误删入口，Core 拒绝登记。先核对拆行再按新版本登记。同一行混有其他事项或无法确定指代时保留原件，不另开新键绕过。

同篇规则共享文件版本。用 ``- `memory:SCOPE` 规则`` 标记的独立行，读写都按完整范围键唯一定位。`finish` 只允许在目标行内改写，撤回时整行换成票据注释。局部替换和部分保存后的重试都不能命中另一行。普通段落仍由人或 Agent 确认语义边界，不可改动其他带标记的规则。

要让核对过的邻居继续有效，传 `finish.preserve: [{scopeRef}]`，由 Core 在同一次读取中比对完整标记行。若提供 `text`，必须与该行一致。无标记的邻居须提供唯一且前后不变的完整原文行，可含多行。邻居必须属于同一原件、已完成、未撤回且版本相同。在同一次索引条件写入中只刷新这些邻居的版本。漏列的邻居仍需复核。

Dreaming 先查本次获准查看的用户纠正和生效决定，再按主体找到当前原件。没有票据也可以提出候选。由复盘者核实决定的权限、适用范围和时效，Core 只核对同一 Zone 的原件身份、版本、局部差异和索引是否变化。候选仍须单独决定是否采纳。缺少登记、没有后续使用或多人重复转述都不能证明原件错误。

### 知识沉淀的业务入口

场景模板限定当前任务，阶段手册组合步骤，共用片段定义单个判断。普通 Takeover 由 [agentTakeoverInput](../../packages/core/src/agent-takeover-context.ts)提供接手指令及准确来源，交给[已有会话](../../packages/core/src/public-rpc-takeover-delivery.ts)和新建接手都使用这一入口。原资料引用只确定读取范围。普通交接不附加 Mote 任务。对晋升的两个分支，先看 Core 确定的目标，再读初始化或加入已有 Mote 的模板。

| 场景 | 任务模板 | 按需读取 | 业务入口 |
| --- | --- | --- | --- |
| 日常启动 | [mote-role](../../packages/core/protocols/topic-context.amux.prompt.md#mote-role) 引入 [recall](../../packages/core/protocols/knowledge-consolidation.amux.prompt.md#recall) | [Mote 指南](../../packages/core/guides/modules/mote.md)在有变化时指向 [consolidate](../../packages/core/guides/actions/knowledge-consolidate.md) | Host 的 [ScratchTopics.prepareAgent](../../apps/host/src/mote-resources.ts) 选择 [MOTE_COORDINATION_ROLE](../../apps/host/src/mote-topic-model.ts)，Core 的 [composeAgentLaunchPrompt](../../packages/core/src/agent-outbound-message.ts) 组合输入 |
| 已有对话中的普通 Mote 输入 | [ordinary](../../packages/core/protocols/mote-task.amux.prompt.md#ordinary) | [Mote 指南](../../packages/core/guides/modules/mote.md) | [agentInputGuidance](../../packages/core/src/agent-input-submit.ts) 选择 [MOTE_INPUT_GUIDANCE](../../packages/core/src/mote/input-source.ts) |
| Promotion | [初始化 Main](../../packages/core/protocols/mote-promotion.amux.prompt.md#initialize) 和 [加入既有 Mote](../../packages/core/protocols/mote-promotion.amux.prompt.md#integrate) 都引入 [handoff](../../packages/core/protocols/mote-promotion.amux.prompt.md#handoff) | [consolidate](../../packages/core/guides/actions/knowledge-consolidate.md) | Desktop 的 [takeOverAtDestination](../../apps/desktop/src/renderer/src/lib/session-takeover.ts) 提交选择，Core 的 [prepareTakeover](../../packages/core/src/public-rpc-service.ts) 确定目标，[agentTakeoverInput](../../packages/core/src/agent-takeover-context.ts) 选择模板 |
| 转正提案 | [extract](../../packages/core/protocols/agent-learning.amux.prompt.md#extract) | [extract](../../packages/core/guides/actions/knowledge-extract.md) | Host 的 [AgentLearningOwner.call](../../apps/host/src/agent-learning-owner.ts) 使用 [composeAgentExtraction](../../apps/host/src/agent-learning-prompts.ts) |
| 确认后学习 | [learn](../../packages/core/protocols/agent-learning.amux.prompt.md#learn) | [learn](../../packages/core/guides/actions/knowledge-learn.md) | [AgentLearningOwner.confirm](../../apps/host/src/agent-learning-owner.ts) 核对确认和目标，[composeAgentLearning](../../apps/host/src/agent-learning-prompts.ts) 组合已批准的内容 |
| Dreaming | 官方日程包的 [dreaming-rsi](../../packages/official-schedules/official-schedules.amux.prompt.md#dreaming-rsi) | [dream](../../packages/core/guides/actions/knowledge-dream.md) | [定义与周期](../../packages/official-schedules/definitions.json) 由 [Core 日程目录](../../packages/core/src/agent-plugin.ts) 解析，Host 的 [ContinuousProgressLoopManager](../../apps/host/src/continuous-progress-loop-manager.ts) 处理订阅 |

### 文件引用如何变成读取命令

[源目录](../../packages/core/scripts/guide-sources.mjs)在编译时发现 Markdown。模块名取自文件名。操作手册还须绑定[本地读取命令](../../packages/core/src/agentmux-cli-guide-commands.ts)。[协议编译器](../../packages/core/scripts/generate-amux-protocols.mjs)与[指南编译器](../../packages/core/scripts/generate-guides.mjs)都从声明引用的文件解析相对地址。

| 读者何时需要正文 | 用哪种引用 | 必须检查 |
| --- | --- | --- |
| 首次输入就需要 | `amux:include` 内联无参数片段 | 渲染的正文与边界，含嵌套引用。运行时参数及用户正文不能再次展开 |
| 后续按任务读取 | [手册引用](../../packages/core/guides/README.md#reference-a-local-guide) | 首次只发送读取命令。按需引用允许相互指路，不递归发送目标正文 |

[注册表](../../packages/core/src/agentmux-cli-commands.ts)消费同一份读取定义。[CLI 分发](../../packages/core/src/agentmux.ts)经 [agentMuxPlaybook 或 agentMuxModuleSkill](../../packages/core/src/agentmux-cli-module-skills.ts)读取构建结果。目录只查询模块元数据。选中后才渲染命令用法、协议目录和 Goal 角色说明，运行时不解析源路径。业务调用者选择动态目标并核对权限。

PMO 复用同一路径。启动与角色模板保留公开的 `goal` 和 `entry` 参数，默认值由 [Goal 角色模块](../../packages/core/src/goal-role-guidance.ts)通过共用的模块读取函数取得。[应用内参考](../../apps/desktop/src/renderer/src/components/documentation/AmuxProtocolReference.tsx)展示当前构建的渲染结果。

索引保存文档引用，选中后才取正文和渲染参数。生成的 JavaScript 仍包含正文，按需渲染只减少求值和发给 Agent 的文本。不要在模块顶层提前展开其他手册。[冷启动测试](../../packages/core/test/agentmux-guide-isolation.test.ts)从真实 CLI 入口加载前开始计数，并验证参数缺失的手册只影响对应读取。

[启动消息](../../packages/core/src/agent-outbound-message.ts)只从生产者单独提供的说明中提取来源。任务、批准的知识候选和可选资料进入平台信封，即便其中有格式完全合法的来源示例也保留为原文。检查交付时同时核对存档里的系统段和实际送给 Provider 的首条消息。

### 改完验证什么

- **检查已有产物。** 从仓库根运行 `node packages/core/scripts/generate-guides.mjs --check`，只比对生成物。需要同时核对类型与实际渲染时按[指南验证表](../../packages/core/guides/README.md#validation-and-delivery)执行。
- **更新产物。** 改过模板或指南正文，运行 `pnpm --filter @agentmux/core generate:guides`，再执行上述检查。它导入协议编译器，同时生成协议、官方日程和手册。仅编译协议不能保证引用它的手册已更新。
- 改发送路径，核对[日常、转正和 Dreaming 的实际输入](../../apps/host/test/knowledge-consolidation.test.ts)、[普通输入和心跳](../../apps/host/test/mote-work-continuity-guidance.test.ts)或[晋升接手](../../apps/desktop/test/takeover-flow.test.tsx)。
- 改 Mote 心跳时，从 [Host](../../apps/host/src/mote-presence.ts) 写入的原 FutureIntent 核对[正文和系统上下文的合计长度](../../apps/host/test/mote-work-continuity-guidance.test.ts)。[心跳模板](../../packages/core/protocols/mote-task.amux.prompt.md#heartbeat-source)保留原目标和证据边界，具体督办步骤由[团队手册](../../packages/core/guides/shared/mote-supervision.md)提供。测试预算包含夹具路径，实际路径和身份长度可变，须完整传递。
- 改 Goal 角色或模块引用，从仓库根运行 [`node apps/host/scripts/verify-goal-role-inputs.mjs`](../../apps/host/scripts/verify-goal-role-inputs.mjs)。首次讨论只注入一次管理者职责，复用只追加本次上下文。有限任务启动交付执行者职责，Supervisor 续办保留管理者职责和原服务路由。按原操作重试要核对 Core 保存的原输入，包括原本没有系统段的情况。验证器只在测试进程里注入错误，逐项核对实际加载的代码和失败的断言。
- 改手册路由，核对[阶段组合](../../packages/core/test/knowledge-playbook.test.ts)和[编译后的 CLI 回执](../../packages/core/test/agentmux-cli-module-skills.test.ts)。[独立安装检查](../../packages/core/scripts/verify-system-guides.mjs)逐个调用注册手册，核对操作名、只读回执、正文、连接数和用户目录。验证后续任务是否用对记忆，另见[复用评测](../testing/mote-knowledge-reuse.md)。

### 项目资料如何按问题读取

Agent 在用户项目中如何找原文、处理断链和例外，由[知识指南](../../packages/core/guides/modules/knowledge.md)与[维护手册](../../packages/core/guides/actions/knowledge-consolidate.md)说明。读取范围见[评测方法](../testing/mote-knowledge-reuse.md#按需读取的补充对照)。

### 内置 Schedule 的发布入口

在 [definitions.json](../../packages/official-schedules/definitions.json) 编辑定义，在 [Schedule 模板](../../packages/official-schedules/official-schedules.amux.prompt.md) 编辑任务。仅核对协议和[可分发目录](../../packages/official-schedules/catalog.json)的生成时，`node packages/core/scripts/generate-amux-protocols.mjs` 会写入这两类产物。交付时沿[联合生成与检查](#改完验证什么)核对引用，再用 `pnpm --filter @agentmux/official-schedules pack` 单独打包[资源包](../../packages/official-schedules/README.md)。

## 原 owner 与冻结输入

Core 共享 reader 验证各协议的固定结构及数据，保留原 span 和正文。可编辑说明通过文本边界读取。业务 owner 核对真实来源、授权和操作事实，客户端在同一份目录上展示原格式和预览。引用只描述原资料及其发现入口。

原 input、continuity 和 launch owner 分别冻结本次实际交付的 wire、来源与回执。跨版本重试按原归属、操作和已保存的结构化来源核对，重用原说明和输入。模板编辑只参与新输入。历史格式沿原 owner 的实际读取能力对账。

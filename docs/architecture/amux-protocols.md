# AMUX 协议管理架构

Core 持有 AMUX 的编译模板和文本生成 API。产品要求见[AMUX 协议与内置 Prompt](../design/behavior/amux-protocols.md)，精确字节形状见[可读协议](../specs/amux-protocol.md)。

## 仓库阅读路径

从[模板目录](../../packages/core/protocols/README.md)阅读源文件，从[知识沉淀的业务入口](#知识沉淀的业务入口)反查负责选择和发送模板的代码。源文件按职责存放。场景通过相对路径直接引用所需的说明。

| 想确认的事实 | 读到哪里就够了 |
| --- | --- |
| 初始输入包含哪些固定文字 | 读场景的 `.amux.prompt.md` 变体，沿 `amux:include` 查看静态展开的片段。任务里引用的 CLI 命令只占命令本身的文字 |
| 谁选中变体、填入目标、确认权限 | 查调用 [Core 模板 API](../../packages/core/src/amux-protocol.ts) 的业务代码和上游请求。条件可能在 Core、Host 或客户端，由持有该事实的一侧决定 |
| 后续可以读到哪些说明 | 从 [Guide 入口](../../packages/core/guides/README.md) 找到模块或专项手册。核对实际返回内容时再查 CLI 注册与分发 |
| 构建是否交付了正确版本 | 用生成检查和实际消费测试核对。编译输出在 [Core 生成目录](../../packages/core/src/generated/) 和[官方日程目录](../../packages/official-schedules/catalog.json)，修改回到上游源文件 |

## 模板到调用者

`packages/core/protocols/` 中的 `.amux.prompt.md` 分别持有协议或内置 prompt 的元数据、文本模板和必要的显示样本。构建把这些文件编译为 Core 静态模块。源文件变更由同一生成步骤刷新，生成物可用构建检查核对。运行时由 [Core AMUX 模块](../../packages/core/src/amux-protocol.ts) 提供目录、原模板与参数化渲染。Desktop 协议参考和 CLI 的 Settings guide 直接消费这个目录。CLI guide 用 Markdown 引用需要复用的无参数片段，编译时从同一模板展开。

模板参数由调用方按原业务类型取值。协议的 formatter 继续负责 canonical 转义、JSON 编码和内容分界，再把编码后的值交给模板渲染。用户正文只在原输入的正文边界拼接。模板参数的一次替换保留值中的字面模板字符。模板名称和变体是编译定义，构建可校对缺少的参数和样本。新增或修改模板后一并运行 `node packages/core/scripts/generate-guides.mjs`。语言和平台适配可沿同一模板身份增加匹配的内容。

### 共用知识沉淀提示

[知识沉淀模块](../../packages/core/protocols/knowledge-consolidation.amux.prompt.md)分别维护召回、提炼、对照、方法、整合与核验。场景模板和 CLI guide 用带 `"amux:include"` 标题的 Markdown 链接引用无参数片段。编译器按源文件解析相对路径和片段名，展开嵌套引用，拒绝未知、循环或含参数的引用。运行时传入的正文和候选不参与展开。

日常启动只展开召回。长步骤在构建时组成独立手册，实际任务只带权限边界和读取命令。CLI 根据[命令注册表](../../packages/core/src/agentmux-cli-commands.ts)中的静态文档标识，在本地返回一个手册的 Markdown。操作名、只读标志和正文可核对。没有远端资源、模型调用或业务写入。读取回执只能证明返回过说明，采用与复用由[后续任务评测](../testing/mote-knowledge-reuse.md)另行验证。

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

[指南源目录](../../packages/core/scripts/guide-sources.mjs)在编译时发现系统 Markdown。模块从文件名得到模块名，操作手册只有在[本地命令定义](../../packages/core/src/agentmux-cli-guide-commands.ts)中绑定后才能按需读取。[协议编译器](../../packages/core/scripts/generate-amux-protocols.mjs)和[指南编译器](../../packages/core/scripts/generate-guides.mjs)在声明引用的文件内解析相对地址，随后才展开内联片段。按需引用不会沿目标继续展开，手册可以相互指路。写法见[指南引用](../../packages/core/guides/README.md#reference-a-local-guide)。

[命令注册表](../../packages/core/src/agentmux-cli-commands.ts)消费同一份读取定义。[CLI 分发](../../packages/core/src/agentmux.ts)调用 [agentMuxPlaybook 或 agentMuxModuleSkill](../../packages/core/src/agentmux-cli-module-skills.ts)，从已编译的文档返回说明。目录仅读取模块元数据。模块与手册在选中后用同一渲染器解析所需的命令用法、协议目录和 Goal 角色说明。PMO 也沿这条路径读取。运行时不解析源文件路径。动态目标由业务调用者选择，引用不能代替权限检查。启动和角色模板保留公开的 `goal` 与 `entry` 参数。两处默认值都由 [Goal 角色模块](../../packages/core/src/goal-role-guidance.ts)从 CLI 共用的模块读取函数取得。应用内的[协议参考](../../apps/desktop/src/renderer/src/components/documentation/AmuxProtocolReference.tsx)继续展示当前构建的渲染结果。

索引保存文档引用，选中后才取正文和渲染参数。生成的 JavaScript 仍包含正文，按需渲染只减少求值和发给 Agent 的文本。不要在模块顶层提前展开其他手册。[冷启动测试](../../packages/core/test/agentmux-guide-isolation.test.ts)从真实 CLI 入口加载前开始计数，并验证参数缺失的手册只影响对应读取。

[启动消息](../../packages/core/src/agent-outbound-message.ts)只从生产者单独提供的说明中提取来源。任务、批准的知识候选和可选资料进入平台信封，即便其中有格式完全合法的来源示例也保留为原文。检查交付时同时核对存档里的系统段和实际送给 Provider 的首条消息。

### 改完验证什么

- 改正文或组合，运行 `node packages/core/scripts/generate-guides.mjs`，再用 `--check` 核对。[协议编译器](../../packages/core/scripts/generate-amux-protocols.mjs)和[指南编译器](../../packages/core/scripts/generate-guides.mjs)负责生成文件。
- 改发送路径，核对[日常、转正和 Dreaming 的实际输入](../../apps/host/test/knowledge-consolidation.test.ts)、[普通输入和心跳](../../apps/host/test/mote-work-continuity-guidance.test.ts)或[晋升接手](../../apps/desktop/test/takeover-flow.test.tsx)。
- 改手册路由，核对[阶段组合](../../packages/core/test/knowledge-playbook.test.ts)和[编译后的 CLI 回执](../../packages/core/test/agentmux-cli-module-skills.test.ts)。[独立安装检查](../../packages/core/scripts/verify-system-guides.mjs)逐个调用注册手册，核对操作名、只读回执、正文、连接数和用户目录。验证后续任务是否用对记忆，另见[复用评测](../../docs/testing/mote-knowledge-reuse.md)。

### 项目资料如何按问题读取

Agent 在用户项目中如何找原文、处理断链和例外，由[知识指南](../../packages/core/guides/modules/knowledge.md)与[维护手册](../../packages/core/guides/actions/knowledge-consolidate.md)说明。读取范围见[评测方法](../testing/mote-knowledge-reuse.md#按需读取的补充对照)。

### 内置 Schedule 的发布入口

在 [definitions.json](../../packages/official-schedules/definitions.json) 编辑定义，在 [Schedule 模板](../../packages/official-schedules/official-schedules.amux.prompt.md) 编辑任务。仓库根目录运行 `node packages/core/scripts/generate-amux-protocols.mjs` 后，Core 文案与[可分发目录](../../packages/official-schedules/catalog.json) 来自同一次编译。用 `pnpm --filter @agentmux/official-schedules pack` 单独打包[资源包](../../packages/official-schedules/README.md)。

## 原 owner 与冻结输入

Core 共享 reader 验证各协议的固定结构及数据，保留原 span 和正文。可编辑说明通过文本边界读取。业务 owner 核对真实来源、授权和操作事实，客户端在同一份目录上展示原格式和预览。引用只描述原资料及其发现入口。

原 input、continuity 和 launch owner 分别冻结本次实际交付的 wire、来源与回执。跨版本重试按原归属、操作和已保存的结构化来源核对，重用原说明和输入。模板编辑只参与新输入。历史格式沿原 owner 的实际读取能力对账。

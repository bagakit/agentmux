# 从场景找 Prompt、Guide 和入口代码

查 Agent 收到的文字，先看任务模板。查谁决定发送、目标或权限，直接读业务入口。查 Agent 接到任务后还能读到什么，跟到对应手册。

## Mote 知识沉淀

| 场景 | 任务模板 | 按需读取 | 业务入口 |
| --- | --- | --- | --- |
| 日常启动 | [mote-role](topic-context.amux.prompt.md#mote-role) 引入 [recall](knowledge-consolidation.amux.prompt.md#recall) | [Mote 指南](../guides/modules/mote.md)在有变化时指向 [consolidate](../guides/actions/knowledge-consolidate.md) | Host 的 [ScratchTopics.prepareAgent](../../../apps/host/src/mote-resources.ts) 选择 [MOTE_COORDINATION_ROLE](../../../apps/host/src/mote-topic-model.ts)，Core 的 [composeAgentLaunchPrompt](../src/agent-outbound-message.ts) 组合输入 |
| 已有对话中的普通 Mote 输入 | [ordinary](mote-task.amux.prompt.md#ordinary) | [Mote 指南](../guides/modules/mote.md) | [agentInputGuidance](../src/agent-input-submit.ts) 选择 [MOTE_INPUT_GUIDANCE](../src/mote/input-source.ts) |
| Promotion | [初始化 Main](mote-promotion.amux.prompt.md#initialize) 和 [加入既有 Mote](mote-promotion.amux.prompt.md#integrate) 都引入 [handoff](mote-promotion.amux.prompt.md#handoff) | [consolidate](../guides/actions/knowledge-consolidate.md) | Desktop 的 [takeOverAtDestination](../../../apps/desktop/src/renderer/src/lib/session-takeover.ts) 提交选择，Core 的 [prepareTakeover](../src/public-rpc-service.ts) 确定目标，[agentTakeoverInput](../src/agent-takeover-context.ts) 选择模板 |
| 转正提案 | [extract](agent-learning.amux.prompt.md#extract) | [extract](../guides/actions/knowledge-extract.md) | Host 的 [AgentLearningOwner.call](../../../apps/host/src/agent-learning-owner.ts) 使用 [composeAgentExtraction](../../../apps/host/src/agent-learning-prompts.ts) |
| 确认后学习 | [learn](agent-learning.amux.prompt.md#learn) | [learn](../guides/actions/knowledge-learn.md) | [AgentLearningOwner.confirm](../../../apps/host/src/agent-learning-owner.ts) 核对确认和目标，[composeAgentLearning](../../../apps/host/src/agent-learning-prompts.ts) 组合已批准的内容 |
| Dreaming | 官方日程包的 [dreaming-rsi](../../official-schedules/official-schedules.amux.prompt.md#dreaming-rsi) | [dream](../guides/actions/knowledge-dream.md) | [定义与周期](../../official-schedules/definitions.json) 由 [Core 日程目录](../src/agent-plugin.ts) 解析，Host 的 [ContinuousProgressLoopManager](../../../apps/host/src/continuous-progress-loop-manager.ts) 处理订阅 |

**三处 `extract`，改哪一处？** 改提案面向谁、交付什么，读[任务模板](agent-learning.amux.prompt.md#extract)。改提案采用哪些步骤，读[阶段手册](../guides/actions/knowledge-extract.md)。改所有场景如何判断证据，读[共享片段](knowledge-consolidation.amux.prompt.md#extract)。

**为什么晋升输入里出现了这句话？** 普通 Takeover 不附加 Mote 任务。两个晋升分支共用的要求在 `handoff`，与日常共用的维护方法在 `consolidate`。沿 `amux:include` 可以找到编译时展开的正文。遇到 `amux knowledge playbook …` 时，手册由另一次命令返回。

## 其他场景怎么找

| 要改的内容 | 先读哪里 |
| --- | --- |
| 任务正文、参数和示例 | 本目录的 `<场景>.amux.prompt.md` 或[官方日程包](../../official-schedules/)。文件名去掉后缀是协议 ID，二级标题是模板名。用二者找 [Core 渲染 API](../src/amux-protocol.ts) 的调用者 |
| 模块发现、操作步骤、共用说明 | [modules/](../guides/modules/) 放模块指南，[actions/](../guides/actions/) 放专项流程，[shared/](../guides/shared/) 放跨指南复用的说明。具体写法见 [Guide 维护说明](../guides/README.md#maintaining-system-guides) |
| 手册命令怎么到达正文 | [命令注册表](../src/agentmux-cli-commands.ts) 的 `playbook` 绑定文档标识，[CLI 分发](../src/agentmux.ts) 调用 [agentMuxPlaybook](../src/agentmux-cli-module-skills.ts)。模块指南由同文件的 `agentMuxModuleSkill` 提供 |
| 设置里展示的协议 | [AGENTMUX_PROTOCOL_CATALOG](../src/amux-protocol.ts) 提供目录，[协议参考](../../../apps/desktop/src/renderer/src/components/documentation/AmuxProtocolReference.tsx) 读取目录 |

在仓库根目录反查时，第一条查共享片段的直接引用，第二条查晋升模板的渲染者。遇到常量或函数再跟到调用处。

```sh
rg -n -F 'knowledge-consolidation.amux.prompt.md#compare' packages -g '*.md' -g '!README.md'
rg -n -F "renderAmuxProtocol('mote-promotion'" packages/core/src apps/host/src apps/desktop/src -g '!**/generated/**'
```

## 改完验证什么

- 改正文或组合，运行 `node packages/core/scripts/generate-guides.mjs`，再用 `--check` 核对。[协议编译器](../scripts/generate-amux-protocols.mjs)和[指南编译器](../scripts/generate-guides.mjs)负责生成文件。此 README 只供维护者阅读。
- 改发送路径，核对[日常、转正和 Dreaming 的实际输入](../../../apps/host/test/knowledge-consolidation.test.ts)、[普通输入和心跳](../../../apps/host/test/mote-work-continuity-guidance.test.ts)或[晋升接手](../../../apps/desktop/test/takeover-flow.test.tsx)。
- 改手册路由，核对[阶段组合](../test/knowledge-playbook.test.ts)和[编译后的 CLI 回执](../test/agentmux-cli-module-skills.test.ts)。验证后续任务是否用对记忆，另见[复用评测](../../../docs/testing/mote-knowledge-reuse.md)。

协议、权限与冻结输入的边界见[协议管理架构](../../../docs/architecture/amux-protocols.md)。

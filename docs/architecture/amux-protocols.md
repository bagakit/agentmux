# AMUX 协议管理架构

Core 持有 AMUX 的编译模板和文本生成 API。产品要求见[AMUX 协议与内置 Prompt](../design/behavior/amux-protocols.md)，精确字节形状见[可读协议](../specs/amux-protocol.md)。

## 模板到调用者

`packages/core/protocols/` 中的 `.amux.prompt.md` 分别持有协议或内置 prompt 的元数据、文本模板和必要的显示样本。构建把这些文件编译为 Core 静态模块。源文件变更由同一生成步骤刷新，生成物可用构建检查核对。运行时由 [Core AMUX 模块](../../packages/core/src/amux-protocol.ts) 提供目录、原模板与参数化渲染。Desktop 协议参考和 CLI 的 Settings guide 直接消费这个目录。CLI guide 用 Markdown 引用需要复用的无参数片段，编译时从同一模板展开。

模板参数由调用方按原业务类型取值。协议的 formatter 继续负责 canonical 转义、JSON 编码和内容分界，再把编码后的值交给模板渲染。用户正文只在原输入的正文边界拼接。模板参数的一次替换保留值中的字面模板字符。模板名称和变体是编译定义，构建可校对缺少的参数和样本。新增或修改模板后一并运行 `node packages/core/scripts/generate-guides.mjs`。语言和平台适配可沿同一模板身份增加匹配的内容。

### 共用知识沉淀提示

[知识沉淀模块](../../packages/core/protocols/knowledge-consolidation.amux.prompt.md)分别维护召回、提炼、对照、方法、整合与核验。场景模板和 CLI guide 用带 `"amux:include"` 标题的 Markdown 链接引用无参数片段。编译器按源文件解析相对路径和片段名，展开嵌套引用，拒绝未知、循环或含参数的引用。运行时传入的正文和候选不参与展开。

日常启动只展开召回。长步骤在构建时组成独立手册，实际任务只带权限边界和读取命令。CLI 根据[命令注册表](../../packages/core/src/agentmux-cli-commands.ts)中的静态文档标识，在本地返回一个手册的 Markdown。操作名、只读标志和正文可核对。没有远端资源、模型调用或业务写入。读取回执只能证明返回过说明，采用与复用由[后续任务评测](../testing/mote-knowledge-reuse.md)另行验证。

| 修改目的 | 从这里读 | 需要时继续读 |
| --- | --- | --- |
| 改日常召回、判断何时沉淀 | [角色](../../packages/core/protocols/topic-context.amux.prompt.md)和 [Mote 路由](../../packages/core/guides/modules/mote.md) | 有变化时与晋升共用 [consolidate](../../packages/core/guides/actions/knowledge-consolidate.md) |
| 改新建 Main 或加入既有 Mote 的接手范围 | [晋升](../../packages/core/protocols/mote-promotion.amux.prompt.md) | [consolidate](../../packages/core/guides/actions/knowledge-consolidate.md) 组合全部五步 |
| 改转正提案或确认范围 | [经验转正](../../packages/core/protocols/agent-learning.amux.prompt.md) | [extract](../../packages/core/guides/actions/knowledge-extract.md) 生成提案，[learn](../../packages/core/guides/actions/knowledge-learn.md) 只对照、整合和核验已批准的内容 |
| 改 Dreaming 时机或取材 | [日程定义](../../packages/official-schedules/definitions.json)和[任务](../../packages/official-schedules/official-schedules.amux.prompt.md) | [dream](../../packages/core/guides/actions/knowledge-dream.md) 核验候选，省略正式整合 |

改共用判断时只改对应片段。改阶段组合时只改该手册。改交付范围或授权时回到原场景和业务 owner。验证从[实际任务输入](../../apps/host/test/knowledge-consolidation.test.ts)、[晋升接手](../../apps/desktop/test/takeover-flow.test.tsx)和[本地命令回执](../../packages/core/test/knowledge-playbook.test.ts)进入。生成物供构建和比对使用。

### 项目资料如何按问题读取

沿用项目的文件和权限。让下一位 Agent 从当前要做的决定找到适用原文，链接可跨层直达。每层只负责一种信息。

| 读者要解决的问题 | 读取位置 | 何时继续 |
| --- | --- | --- |
| 这件事由谁定义 | 项目指令与已有短入口。Mote 的 `MEMORY.md` 按任务写链接，注明适用对象 | 已知原条目就直达。相近条目多时再加专题目录 |
| 现在该怎么做 | 一个现行条目，包含范围、步骤或判断、例外、核对办法和失效条件 | 遇到冲突、例外或需要举证时追原始资料 |
| 结论从何而来 | 原项目里带日期和修订的决定、验证或结果。记录替代关系 | 已足以决策就停止。缺失时在相关主题内查找，仍无法确认则保留未知 |

例如核算标准件时，索引可写「核定东仓标准件数量 → 仓库项目的结算口径」。项目规则链接原始确认记录。改口径时在同一原文标明撤回与替代，只在路径或适用范围变化时改索引。资料迁移后先核实新位置，旧草稿不能补作当前依据。单条知识可以一页写完，按需分层，无需给现有项目批量建目录、复制正文或重排文件。

### 内置 Schedule 的发布入口

在 [definitions.json](../../packages/official-schedules/definitions.json) 编辑定义，在 [Schedule 模板](../../packages/official-schedules/official-schedules.amux.prompt.md) 编辑任务。仓库根目录运行 `node packages/core/scripts/generate-amux-protocols.mjs` 后，Core 文案与[可分发目录](../../packages/official-schedules/catalog.json) 来自同一次编译。用 `pnpm --filter @agentmux/official-schedules pack` 单独打包[资源包](../../packages/official-schedules/README.md)。

## 原 owner 与冻结输入

Core 共享 reader 验证各协议的固定结构及数据，保留原 span 和正文。可编辑说明通过文本边界读取。业务 owner 核对真实来源、授权和操作事实，客户端在同一份目录上展示原格式和预览。引用只描述原资料及其发现入口。

原 input、continuity 和 launch owner 分别冻结本次实际交付的 wire、来源与回执。跨版本重试按原归属、操作和已保存的结构化来源核对，重用原说明和输入。模板编辑只参与新输入。历史格式沿原 owner 的实际读取能力对账。

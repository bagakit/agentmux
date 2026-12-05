# 按场景阅读 Prompt 和 Skill

任务模板从这里开始。文件名去掉 `.amux.prompt.md` 后缀是协议 ID，二级标题是变体名。打开变体后，沿 `amux:include` 读初始正文，沿 `amux:ref` 找 Agent 需要时才打开的手册。命令由目标文件的读取入口决定，链接文字只给维护者看。

## 按输入找职责

- Agent 先区分[等待、用户请求与显式任务](agent-runtime.amux.prompt.md#await)。跨 Session 协作沿[消息入口](peer-messaging.amux.prompt.md#entry)读[消息模块](../guides/modules/message.md)。
- Mote [普通输入](mote-task.amux.prompt.md#ordinary)按当前角色回答。[心跳](mote-task.amux.prompt.md#heartbeat-source)另带原资源与[监督入口](mote-task.amux.prompt.md#supervision)，具体检查归[团队手册](../guides/actions/mote-team.md)。
- [群聊点名](mote-group.amux.prompt.md#addressed)与[邀请旁听](mote-group.amux.prompt.md#contextual)的回应条件不同。群内结论走[群聊手册](../guides/actions/mote-group.md)，[私信](mote-task.amux.prompt.md#private-input)沿原线程按[私信手册](../guides/actions/mote-direct.md)回复。

## Mote 知识沉淀

- 日常启动从 [mote-role](topic-context.amux.prompt.md#mote-role) 开始。已有会话的普通输入从 [ordinary](mote-task.amux.prompt.md#ordinary) 开始。
- 晋升的[新建 Main](mote-promotion.amux.prompt.md#initialize)与[加入既有 Mote](mote-promotion.amux.prompt.md#integrate)共用 [handoff](mote-promotion.amux.prompt.md#handoff)。沿其引用能打开与日常维护共用的手册。
- 转正从[提案](agent-learning.amux.prompt.md#extract)或[确认学习](agent-learning.amux.prompt.md#learn)开始。三处 `extract` 的区别见下文。
- Dreaming 从仓库的 `packages/official-schedules/official-schedules.amux.prompt.md` 开始。Core 提供[候选整理手册](../guides/actions/knowledge-dream.md)。

**三处 `extract`，改哪一处？** 改提案面向谁、交付什么，读[任务模板](agent-learning.amux.prompt.md#extract)。改提案采用哪些步骤，读[阶段手册](../guides/actions/knowledge-extract.md)。改所有场景如何判断证据，读[共享片段](knowledge-consolidation.amux.prompt.md#extract)。

## 其他入口

- Agent 通用启动规则见 [agent-runtime](agent-runtime.amux.prompt.md)，模块发现见[指南目录](../guides/index.md)，具体引用语法见[指南维护说明](../guides/README.md#reference-a-local-guide)。
- 业务代码、测试和跨包调用关系见仓库的 `docs/architecture/amux-protocols.md`。模板目录与 CLI 都消费同一版编译输出。只改源文件，不手改生成物。

在仓库根目录反查时，第一条查按需读取维护手册的来源，第二条查共享判断的直接引用，第三条查晋升模板的渲染者。

```sh
rg -n -F 'knowledge-consolidate.md "amux:ref' packages -g '*.md' -g '!README.md'
rg -n -F 'knowledge-consolidation.amux.prompt.md#compare' packages -g '*.md' -g '!README.md'
rg -n -F "renderAmuxProtocol('mote-promotion'" packages/core/src apps/host/src apps/desktop/src -g '!**/generated/**'
```

# AgentMux 协作入口

明确目标、边界和验证方式。按[任务](#需求与验收)或[导航](docs/README.md)查专题。

- 在授权内自主推进。遇阻换方法，完成独立部分，说明阻碍和所缺条件，不降低验收标准。
- 对质疑据实解释、查证或纠错。除非用户改向，补充约束时保留原目标与成果，重验受影响部分。
- 长任务约每分钟择机报告新进展，无变化略过。达标即收尾，说明结果、证据与缺口。

## 目标与优先级

`packages/core` 优先，可独立发布。以类型安全的公共 API 统一 Agent CLI 发现、配置、Session、输入输出、状态、权限和恢复。新增 Agent 原则上只加 Provider。Desktop 是 Agent-first、terminal-first 的第一方 client，用真实编辑、终端、工作区、worktree 与多 Agent 流程验证 Core，交互与视觉须达到成熟产品水准。

P00 是[全局底线](docs/design/behavior/shared-rules.md#低资源下的正确性与可恢复性)，P0 须优先保证。二者与[事故等级](docs/guides/incident-writing.md#1-定性--事故等级)、[评审严重度](docs/testing/strategy.md#任务验收与假绿防护)不互换。

## 分层与身份

| 唯一 owner | 权威事实与职责 |
| --- | --- |
| ctxmux | PTY、进程、Run 生命周期、ordered bytes、Replay、Gap、Attachment 与 Runtime 状态 |
| AgentMux Core | Provider、AgentSession、Hook、Permission、readiness、语义恢复、持久空间身份、拓扑与绑定 |
| Desktop / client | 呈现、焦点、宿主编辑、文件、Git、Browser。消费 Core 给出的位置，所有 Agent 操作与生命周期均经 Core 公共 API |

各层不复制 Runtime 或语义实现。Core 不依赖 UI、宿主框架或编辑器实现。区分[空间与执行身份](docs/design/behavior/spaces-and-layout.md#统一概念与空间寻址)，移动展示不改变执行 cwd。

## 不可破坏的行为

### 健康能力与未知状态

确认正常不打扰，确有故障说明权威依据，只阻断受影响操作。健康 Agent 的握手、探测、校验或记账失败时保留能力，持续用非阻塞服务窗说明失败步骤、运行状态和恢复动作。无法判断就明示未知，保留原身份、请求、已有能力与恢复路径。

目标错误或未授权只拒绝该次操作，不关闭健康 Agent。Host 故障不得阻断独立本地开发。新增 `throw`、早退、置灰或静默跳过前，按 [RED-LINES](RED-LINES.md) 判断依赖、回答四问并在提交留痕。

### 工作面恢复与终端阅读

- **持久 Session 和原身份恢复是 P00。** 失效按重大故障处理。保全原数据、草稿、队列、未保存编辑和健康 Run。[原上下文续接](docs/design/behavior/session-recovery.md#durable-runtime-健康)须验证原 Session、Provider 原生身份与已保存上下文，禁止把 Level B 暗降为 Level A 空会话。
- 重启、重装或 Runtime 不可用时先恢复工作面、布局与焦点。健康 Run 自动接回，结束或丢失的 Run 经 Core [按需恢复](docs/design/behavior/session-recovery.md#冷启动按需恢复p0-末位)。自动移除投影须经 Core 确认 Session 终局。用户选择[仅关视图](docs/design/behavior/session-recovery.md#关闭最后一个-view)须保留 Session。失败保留原工作面与服务窗。
- **活跃终端连续向上阅读与性能是 P0。** 用真实活跃会话验证[阅读与成本](docs/design/behavior/terminal-reading.md#terminal-连续向上阅读历史)及[呈现](docs/design/presentation/terminal-reading.md#terminal-历史阅读的呈现)。热路径工作量只随相关消费者和事实增长。

### 通用机制与 Provider 适配

输入资格、权限、身份、状态迁移、语义恢复、完成和自动动作只依据准确对象的权威 Runtime／Provider 协议事实与真实回执。禁止用展示内容、阅读位置、样式或其识别结果推断、授予或撤销这些控制事实。据文本或终端控制序列判定控制事实时，须有稳定机器协议，核对来源、主体与用途。

Provider 在 Core 内解释原生协议，Core 结合原对象、意图、权限与回执判定恢复。工具和 client 复用同一语义，不另建检测器、事实 Store 或厂商分支。Core、Main、设计与公共测试不特判站点、产品、按钮文案或厂商协议。

## 实现选择

选满足需求、职责清晰的最简单长期方案。先查依赖，优先成熟且有人维护的库和已验证模式。先跑通最小端到端再扩展，期间保留原能力。删除过时实现，不留兼容层、migration 或 fallback，不丢数据、身份或工作面。

## 需求与验收

按[需求流程](docs/guides/document-truth-and-maintenance.md#以-idea-为原点记录和整合)整合 idea，确认后原位更新行为与呈现专题。决定执行后、改实现前用 `feature-tracker.sh` 建或更新同一目标的 Feature。

动手前读适用规范，逐项验收，缺证据不报完成。

| 涉及的改动 | 必须核对 |
| --- | --- |
| 功能或行为 | 同一计划判断 [JSON-RPC／CLI 影响](docs/guides/public-capability-contributions.md)，无变更也说明理由 |
| 实现 | [变异与产品调用链](docs/testing/strategy.md#任务验收与假绿防护)都通过，未接真实消费者标 `blocked`。站点暴露的通用缺陷按[至少两种形态](docs/testing/product-behavior-validation.md#枚举有区分力的场景)验证 |
| pnpm 模块 | 按[模块质量门禁](docs/testing/strategy.md#模块质量门禁)评估成本，每轮更新清单、统一校验并回流故障 |
| 热路径、状态、历史、保存、订阅与扇出 | [持久化合同](docs/design/behavior/persistence.md)与[定向成本测试](docs/testing/strategy.md#定向成本测试) |
| 界面与生命周期 | 视觉须[独立 Agent 看图复审](docs/guides/agent-visual-e2e-review.md)，布局或 Session 生命周期须[真实重启恢复原工作面](docs/testing/strategy.md#真实重启与恢复) |
| 输入与 Prompt | Core 判定[输入环境](docs/design/behavior/agent-capabilities-and-messaging.md#输入环境判定与复用边界)，内置 Prompt 统一走 [AMUX 模板](docs/architecture/amux-protocols.md) |
| 文档 | 按[维护规范](docs/guides/document-truth-and-maintenance.md#完成一次文档修改)核对语义并运行 `pnpm verify:docs`，纯文档免实现验收 |

## 并行协作与交付

协作默认中文，代码、命令、标识符与证据保留原文。Root 按风险划分独立工作，负责目标、优先级、依赖、冲突和集成，交付节点安排评审与验收，平时仅在偏离或长期无响应时介入。下属按需求流程处理反馈，独立评审、验证或承担明确的小改动。不降验收要求，不催报或强迫停工。

- 小改动优先在当前树完成，大改动用 worktree。按职责独立验收、分别提交，尽早基于最新 main HEAD 以单亲提交合入。核对并保全他人工作，禁止 stash、切分支或破坏性清场解决冲突。
- commit、rebase、merge 一律加 `--no-verify`。可结束卡住的钩子，不手删仍被持有的 `.git/index.lock`。
- [过程资料](docs/process-directories.md)只留本机。创建者负责安全复用、清理与交接，归属不明时保留。

### 打包

打包或安装前按[交付指南](docs/guides/macos-packaging.md)核实唯一负责人和授权。停机前说明中断影响并取得用户确认，保全原库与工作面。

## 维护本入口

- **准入**　只留跨任务约束、重大风险与专题入口。新增须指出缺失时的具体误判。优先用架构、类型、工具或回归测试消除风险。
- **替换**　合并重复项，删失效项。步骤归专题，事故归复盘，不另建全员必读副本。
- **复核**　改本文件时，提交前比较 `git cat-file -s HEAD:AGENTS.md` 与 `wc -c < AGENTS.md`。净增须说明理由。上限 8192 字节，超出先精简，不得删减底线。调整上限须单独说明依据并评审。独立 Agent 按原任务复核决策与验收。

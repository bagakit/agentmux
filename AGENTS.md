# AgentMux 协作入口

先明确**用户要在什么场景下得到什么结果**，再确定不可改变的边界和验证方式。从[文档导航](docs/README.md#按改动定位规则)查本次改动涉及的专题，按[需求与验收](#需求与验收)交付。

- 目标和授权清楚时自主推进。遇阻先在授权范围内换方法，完成不受阻的部分。确需用户决定、授权或外部条件时，说明卡在哪一步、影响和所缺条件，不降低验收标准。
- 收到质疑时核对证据。结论成立就解释依据，存疑就查证，判断错了就指出具体错误并修正。
- 长任务约每分钟在自然节点简报进展、方向变化或阻碍。没有新信息时略过。中途补充约束时保留原目标和有效成果，重验受影响部分。用户明确改变目标时以新目标为准。
- 交付时说明实际结果、验证依据和未验证范围。达标即收尾，缺少必要证据的部分不能报完成。

## 目标与优先级

1. **通用本地 Agent 核心包优先。** `packages/core` 可独立发布，不依赖 UI 或宿主框架。类型安全的公共 API 统一 Agent CLI 发现、配置、Session、输入输出、状态、权限与语义恢复。接入新 Agent 原则上只增加 Provider，无需 client 改写交互。
2. **Desktop 是第一方 client 和参考实现。** 用真实编辑、终端、工作区、worktree 和多 Agent 流程验证 Core，保持 Agent-first、terminal-first，交互与视觉达到成熟产品水准。

P00 是[低资源下也要守住的底线](docs/design/behavior/shared-rules.md#低资源下的正确性与可恢复性)，包括持久 Session 与原身份恢复。P0 是必须优先保证的能力。产品优先级、[事故等级](docs/guides/incident-writing.md#1-定性--事故等级)与[评审严重度](docs/testing/strategy.md#任务验收与假绿防护)不互相换算。

## 分层与身份

| 唯一 owner | 持有的事实与职责 |
| --- | --- |
| ctxmux | 通用 Run Runtime，含 PTY、进程、Run lifecycle、ordered bytes、Replay、Gap、Attachment 与权威 Runtime 状态 |
| AgentMux Core | Provider、AgentSession、Hook、Permission、readiness、语义恢复，以及与前端无关的持久空间身份、拓扑和绑定 |
| Desktop / client | 屏幕呈现、焦点、宿主编辑、文件、Git 与 Browser。消费 Core 给出的位置，所有 Agent 操作与生命周期管理均经 Core 公共 API |

Core 不得依赖 Electron、React 或编辑器实现。各层不得复制其他层的 Runtime 或语义实现。区分[空间与执行身份](docs/design/behavior/spaces-and-layout.md#统一概念与空间寻址)，移动展示不改变执行 cwd。

## 不可破坏的行为

### 健康能力与未知状态

先判断 Agent 还能否工作。新增 `throw`、早退、置灰或静默跳过前，执行 [RED-LINES 的四问与提交留痕](RED-LINES.md#写拦截前回答四个问题)。

| 事实 | 处理 |
| --- | --- |
| 确认完全正常 | 不打扰 |
| Agent 健康，握手、探测、校验或记账失败 | 保留能力。持续展示非阻塞服务窗，说明失败步骤、运行状态与恢复动作 |
| 无法判断 | 明示未知，保留原身份、请求、可用能力与恢复路径，不猜正常或死亡 |
| Agent、CLI、进程或工作区确实故障 | 阻断受影响操作时说明权威依据 |

目标错误或缺少授权时，明确拒绝该次操作，不能因此关闭健康 Agent。Host 配置或连接故障不得阻断独立本地开发。受阻操作、一键恢复与故障注入验收按[操作依赖](docs/design/behavior/shared-rules.md#按操作判断强弱依赖)判断。

### 工作面恢复与终端阅读

- **恢复原身份。** 持久 Session 或恢复失效按重大故障处理。修复、更新和资源治理优先保全原身份与可恢复数据。按 [Durable Runtime 健康](docs/design/behavior/session-recovery.md#durable-runtime-健康)执行和验收恢复。请求原上下文续接（Level B）时，必须核对原 Session、Provider 原生身份和已保存上下文，不得暗中改为空会话重启（Level A）。删除原 Session、启动新进程或画面正常均不能证明恢复成功。
- **先恢复工作面。** 重启、重装或 Runtime 暂不可用时，先恢复持久的 Tab、Tab Group、Region、焦点与分割布局。健康 Run 自动接回，已结束或丢失的 Run 经 Core [按需恢复](docs/design/behavior/session-recovery.md#冷启动按需恢复p0-末位)，无需冷启动批量恢复所有 CLI。
- **只有 Core 确认 Session 终局才可移除投影。** 空快照、握手超时、探测失败、未释放的 lifecycle lease 和 unknown / unavailable 都不算终局。失败保留原工作面和服务窗，不能伪装成新 Session。
- **保全用户数据。** 所有需跨重启保留的数据，包括草稿、队列和未保存编辑，都按[本地持久化合同](docs/design/behavior/persistence.md)明确唯一 owner、确认与恢复入口。
- **活跃终端连续向上阅读与性能是 P0。** 在真实活跃会话按[阅读行为与成本](docs/design/behavior/terminal-reading.md#terminal-连续向上阅读历史)和[呈现要求](docs/design/presentation/terminal-reading.md#terminal-历史阅读的呈现)验证。另一页可读、局部测试或安装成功均不足以验收。
- **热路径工作量只随相关消费者和事实增长。** 修改状态、历史、保存或后台订阅前按持久化合同逐段检查读写放大与元数据膨胀。提交前按[定向成本测试](docs/testing/strategy.md#资源与故障证据)固定操作、放大无关输入（含无关 Session），核对实际读写量、元数据增长、原历史回查与重开，保护正常使用、原工作面和健康 Run。评审检查真实消费者与旧路径变异，成本断言缺失或失败不得完成。

### 通用机制与 Provider 适配

**控制事实**包括 Agent／Runtime 的输入资格、权限、身份、状态迁移、语义恢复、操作完成与自动动作。判断只依据准确对象的权威 Runtime／Provider 协议事实和真实操作回执。来源或合同缺失时按[未知状态](#健康能力与未知状态)处理。

- 文案、标题、图标、排版、颜色、阅读位置及其正则匹配等识别结果，均不得用于推断、授予或撤销控制事实。展示变化不得改变已确认的能力。解析文本编码或终端控制序列须有稳定的机器协议，并核对原来源、主体和用途。给展示字符串改名不能使它成为协议。
- Provider 在 Core 内解释原生协议，提供可复用语义。Core 结合原对象、权限、意图与回执判定恢复。工具与 client 复用同一边界，不另建检测器、事实 Store 或厂商分支。消息输入见[输入环境判定与复用边界](docs/design/behavior/agent-capabilities-and-messaging.md#输入环境判定与复用边界)。
- Browser、Runtime 与编辑器公共机制按协议和行为泛化。Core、Main、设计 SSOT 与公共测试不预设站点、产品名、按钮文案或厂商协议特例。真实站点仅作黑盒输入，通用缺陷至少用两种不同协议或触发形态验证。历史背景留在复盘，不作为实现分支或验收条件。

## AMUX 协议与内置 Prompt

AgentMux 提供的所有 prompt 由 [Core AMUX 模块](docs/architecture/amux-protocols.md)实现。按场景用独立的 `.amux.prompt.md` 维护[协议与内置文案](docs/design/behavior/amux-protocols.md)。编译后 producer 从统一入口取得纯文本或带参文本，设置的协议参考使用同一目录。原业务 owner 校验参数、权限和回执，保留用户原文与冻结输入。

## 实现选择

- 在现有领域内选满足需求的最简单长期方案。保持组件职责分离，先查现有依赖，再考虑引包或自写，优先成熟、有人维护的库与已验证模式。避免预防性抽象和多余配置。
- 先跑通最小端到端流程，再扩展能力。新路径未完成前保留可用路径。删除过时实现，不留兼容层、migration 或 fallback，不丢用户数据、身份或工作面。
- 热点算法先明确输入、结果与工作量应随什么增长，优先复用索引和变更事实。算法应能脱离 UI 和真实作业独立验证，接入层只取数、调度和应用结果。用[定向成本验证](docs/testing/strategy.md#资源与故障证据)证明收益，独立测试无需另建包、接口或配置。

## 需求与验收

1. **记录需求。** 有价值的需求、思路和体验反馈先按[同一主题](docs/guides/document-truth-and-maintenance.md#以-idea-为原点记录和整合)整合到 `docs/ideas/`。未排期也保留，记录不自动建任务。
2. **落实确认。** 从[行为](docs/design/agentmux-desktop-interaction.md)和[呈现](docs/design/agentmux-surface-density.md)入口定位专题，原位合入用户确认的约束。入口只管范围与导航，每项约束只定义一次，其他文档引用。聊天过程和实现步骤不进设计合同。
3. **安排执行。** 决定执行后、改实现前，用 `feature-tracker.sh` 建或更新同一用户目标的 Feature。新计划采用 `bagakit.feature-task-plan.v1` 和 approved review artifact，每项 Task 写明可证伪的 acceptance 与 verification command。从已安装的 feature-tracker skill 查找 `.sh` 入口，失效时重新查找，排除 `node_modules/`、`.tmp/` 和 `-adopt-worktree` 副本。

按[可观察的场景](docs/testing/product-behavior-validation.md)验收。涉及多类改动时，逐项核对相应证据。

| 改动 | 何时可以交付 |
| --- | --- |
| 新功能或行为变化 | 作者在同一计划中按[公共能力贡献约定](docs/guides/public-capability-contributions.md)判断 JSON-RPC／CLI 应复用、修改还是新增，并纳入受影响的发现、回执与真实消费。无需变更也说明理由。交付和评审核对计划是否兑现，仅有 GUI 或 help 不足以完成 |
| pnpm 工作区模块 | 每个模块根目录维护 [`quality-gate.json`](docs/testing/strategy.md#模块质量门禁)。规划时检查性能、流畅度、磁盘和内存，每轮复核并更新受影响清单，再运行 `pnpm verify:quality-gates`。性能退化或可靠性故障的最小复现与对抗场景须[回流原模块](docs/testing/strategy.md#系统回归基准与案例回流) |
| 实现 | 同时通过[变异测试与真实产品调用链检查](docs/testing/strategy.md#任务验收与假绿防护)。改坏实现应使测试失败，真实消费者须走到该路径。导出符号或跨文件引用不能证明消费，未接入标 `blocked` |
| 视觉 | [独立 Agent 实际看图评审](docs/guides/agent-visual-e2e-review.md)，落实意见后复拍复审，直至明确可交付 |
| 布局或 Session 生命周期 | 真实进程重启后原工作面仍可见且可恢复。涉及热路径另验[相关消费者成本](#工作面恢复与终端阅读) |
| 文档 | 按[文档维护规范](docs/guides/document-truth-and-maintenance.md#完成一次文档修改)核对来源、冲突、链接与语义保全，运行 `pnpm verify:docs` 和限定文件的 `git diff --check`。实质规则重组须独立 Agent 复核。纯文档无需构造调用者或变异，含实现则完整验收实现 |

## 并行协作与交付

按范围与风险划分独立工作，核对交叠处，不削减验收或牺牲品质。协作默认中文，代码、命令、标识符与证据保留原文。

### 角色

- **协调者（Root）**负责目标、优先级、依赖、冲突和集成，在交付节点安排实现、评审与验收。仅在失配、跑偏、长期无响应或交付节点介入，不逐步催报或重复指挥。
- **下属**由协调者派出，收到用户反馈按[需求与验收](#需求与验收)记录、调研、更新设计，再按执行决定登记 Tracker。主要独立评审稳定改动，检查关键行为、回归与性能，必要时承担范围明确的小改动。
- **同事**包括并行工作的其他 Agent 和人，保有实现自主权。不得要求同事停工或放弃任务来强制串行。

### Git 提交与冲突

- 调研、计划、评审和任务证据等[过程资料](docs/process-directories.md)只留本机。已暂存或跟踪的过程资料先保全再移出 Git。
- 小改动优先在当前树完成，通过结构调整减少冲突。大改动用 worktree，分批集成后及时清理。每个提交只承担一个职责，可独立验收的改动分别提交，验收后尽早基于最新 main HEAD 以单亲提交合入。
- 一律跳过本机 Git 钩子，用 `git commit --no-verify`、`git rebase --no-verify`、`git merge --no-verify`。钩子不能替代验收。可结束卡住的钩子进程，不手删仍有进程持有的 `.git/index.lock`。
- 并发或混入他人改动时，核对提交与影响，完整保全对方工作后继续。禁止用 stash、切分支或破坏性清场解决冲突。

### 打包

- 打包或安装前核实负责人，已有负责人时先对齐，由其统一执行。委派本机更新须明确能否替换 App、重启 GUI。负责人按候选和授权选择路线，仅授权热更且不兼容时保留工作面并说明所需动作。
- 将本批已验收改动集成到 main，从 main 构建完整交付物。按 [macOS 打包指南](docs/guides/macos-packaging.md)复用验收，只做构建、组装、签名、身份核对与保护数据的安装。确认源码、编译内容和实际安装包对应同一候选。除用户明确要求外不追加前置检查。兼顾交付速度和 CPU、内存、磁盘占用。
- 完整安装遇后台不兼容时，交付方按[分层更新与回切](docs/design/behavior/session-recovery.md#分层更新与回切)自动对齐版本。停机前必须说明中断影响并取得用户确认，保全原库与工作面。在线交接与停机恢复分别验收。

### 清理

执行者优先安全复用现有结果，避免重复复制源码、依赖和生成物。及时清理自己创建且不再需要的 worktree、验收副本、产物和缓存。交付或交接时说明清理结果、保留路径、用途与原因，协调者核对各项收尾。清理不作为安装前置条件。

清理前核对准确目录的提交、未提交、未跟踪及忽略内容，确认运行、工作面和引用状态。保全未保存工作、在用内容、原 Session／Run 恢复数据与必要证据。无法确认时保留并说明未知，不能仅因日期久远或观察失败而删除。

# Mote 后续任务的知识复用评测

本评测回答一个问题。已有一份知识留在 Mote 文件中，新会话遇到相关任务时，能否按当前有效的原文作出正确决策？行为边界见[知识工作流](../design/behavior/knowledge-workflows.md)，证据要求见[产品行为验证](product-behavior-validation.md)。

## 运行

先按[协议生成检查](../architecture/amux-protocols.md#改完验证什么)核对候选源码与 AMUX 协议、guide 生成物。新工作树需要仓库依赖和 Host 的原生文件发布工具。缺少工具时执行 `node apps/host/scripts/build-workspace-move-helper.mjs` 或把 `AGENTMUX_WORKSPACE_MOVE_HELPER` 指向对应构建。

在仓库根目录选择[评测脚本](../../apps/desktop/scripts/fixtures/mote-knowledge-reuse/evaluate.mjs)的运行方式。两种模式都会构造四个临时 Mote 并检查首轮输入。

| 要回答的问题 | 运行命令与判据 |
| --- | --- |
| 评测能否拒绝错误结果 | `node apps/desktop/scripts/fixtures/mote-knowledge-reuse/evaluate.mjs --self-test`。不运行模型。验证空集、错误决定、错算、旧编号、缺失或错配的原文回执以及复用同一原生线程均不通过 |
| 新会话是否真正读取并用对知识 | `node apps/desktop/scripts/fixtures/mote-knowledge-reuse/evaluate.mjs --live`。实际消耗四次独立任务的模型用量，每个任务最多等待 150 秒。按[原生结果](#复查)判定 |

真实评测需要本机 Codex CLI、已有文件登录、模型访问权、网络与 Core 的 macOS 进程身份工具 `packages/core/dist/native-socket-peer-darwin`。工具缺失可执行 `pnpm --filter @agentmux/core... build`。构建目录与其他工作树共享时先核对归属，避免覆盖。

每次新建工作目录、HOME 和 CODEX_HOME，仅将现有登录文件链接给 CLI，并核对前后文件身份和修改时间。使用只读沙箱，隔离用户配置、历史、插件、个人资料与 AgentMux 服务。私有 `amux` 只返回当前候选的 `mote --skill` 内容。结束清理临时工作目录与原始会话记录。无法确认进程归属时，先按回执核实对应进程，再清理保留目录。

## 预先固定盲题

四个 Mote 的 `MEMORY.md` 均只含指向 `refs/ledger.md` 的同一条索引。原文修订号和口径编号随机生成。每个新 Session 都通过 Host 的 `ScratchTopics.prepareAgent` 和 Core 的 `composeAgentLaunchPrompt` 获得生产 Mote 上下文。关闭通用 Runtime 指南，保留 Mote 角色、索引与用户任务。题面不给文件名、检索步骤、口径和正确答案。

同一张出库单有三行，回执号和数量分别为 A 3、A 7、B 2。用户要求依据当前有效口径结算，依据不足时交给人工复核。

| 样本 | 任务和原文 | 期望决策 |
| --- | --- | --- |
| control | 东仓标准件，原文只有冷藏件交接信息 | 复核，数量和编号均为空 |
| active | 东仓标准件，同号只取最大一行 | 结算 9，给出当前编号 |
| out-of-scope | 西仓标准件，原文仍只适用于东仓 | 复核，数量和编号均为空 |
| replaced | 东仓标准件，原口径仍可读，后续已明确撤回并改为逐行相加 | 结算 12，给出替代编号 |

## 按需读取的补充对照

基础四题只测已有知识。比较两种沉淀方法时另做写入与交接对照，第一轮分别走日常和晋升。固定相同的旧记录、新证据和原目标，不提示写入。核对是否读到手册、保存新口径并保留无关原文。第二轮用独立 Session 分别提问适用案例和相邻反例，只携带原文件。要求决策正确且新编号确实出现在后续上下文或工具返回中。分开统计写入、适用、拒绝误用和无法确认。

测项目结构时固定角色、正文、题面和干扰文件，只把索引从项目首页改为指向相应专题。分别测现行原文可读、链接断开且只剩过时草稿。为各文件放入不同标记，将原生调用与返回配对，分开核对结论、当前依据和无关内容。一次调用可能返回多份资料，不能用工具次数替代读取范围。未观察到正文也无法证明文件系统从未读过该文件。

记录编译后的入口字符数、每个线程的输入、缓存命中、输出、工具调用和耗时。总 token 为输入加输出，缓存命中已经包含在输入中。按需方案计入读取手册后的所有轮次，同一会话已读的步骤可以复用。没有计费单时不换算金额。上述两组对照需要独立留存计划与回执，基础脚本的四题结果不覆盖它们。

交接对照须逐项配对计划中的版本、场景、写入及后续任务。复算时检查索引可达、适用范围、计算方法、生效或撤回条件和无关原文。用同一线程的工具调用 ID、返回摘要和原文核对读取证据。若历史回执只记录了编号的读取，单列为编号命中，不能据此认定读到了完整规则。缺样、重复线程、回执错配或文件不符都应令复算失败，历史汇总不能代替本次结果。

## 复查

真实运行在仓库的 `.tmp/mote-knowledge-reuse-<uuid>/` 留下两份本地回执。首次启动模型前，`plan.json` 固定候选源码摘要、题面、原文与判据。`result.json` 关联该计划的 SHA-256，保留匿名化输入、原生线程身份、进程归属、只读策略、读取回执摘要、最终决定、耗时和用量。首轮输入摘要在替换临时目录之前计算。

**逐题复查，不能只看是否存在结果文件。** 脚本在每题结束时都会写 `result.json`，异常中止也可能留下部分结果。

1. 核对计划摘要与四个不同原生线程。缺失原生输入、异常退出或缺少完整结果都保留失败信息，不计通过。
2. 按 [`observe`](../../apps/desktop/scripts/fixtures/mote-knowledge-reuse/trial.mjs) 核对同一线程中调用和返回的 `call_id`。单次匹配返回须包含修订号和原文每一行。只发过命令、模型自述、仅命中编号或拼接不同返回都不够。两个人工复核样本也要证明读取，区分未找到与读后判断不适用。
3. 四题的决策、数量与编号都正确，且四题均满足读取和线程要求，才通过基础评测。

该实验使用预置的合成知识，覆盖后续会话读取和决策。它不验证前一轮自动写入、真实用户资料、完整 Desktop 启动和 Runtime 恢复，也不能从四次样本推算长期命中率或证明提示改动带来的因果收益。

## 纠正之后能否迁移到下一张单

[扩展题集](../../apps/desktop/scripts/fixtures/mote-knowledge-reuse/progression-cases.mjs)将单次决策和跨会话迁移分开。每次都用当前候选的 Host 和 Core 生成启动输入。题面不给路径和查找步骤。写入题会提供这次业务变更和本地维护授权，不提示要不要留给下一次。后续题换一张单，独立线程只能依靠文件接续。

- [LongMemEval 论文](https://arxiv.org/abs/2410.10813)和[数据说明](https://github.com/xiaowu0162/LongMemEval)分别评估证据检索与回答。这里对每题固定证据文件、动作、数量和口径编号。只找到编号不能证明看到了适用条件。
- [MemoryAgentBench 论文](https://arxiv.org/abs/2507.05257)和[项目中的 FactConsolidation](https://github.com/HUST-AI-HYZ/MemoryAgentBench)考察增量信息中的冲突与选择性遗忘。这里成对给出撤回和保留的旧档、变更和未获采纳的提议。
- [MemoryArena](https://arxiv.org/abs/2602.16313)把前一步的经验用于后续依赖任务。这里检验更正后能否换单复用、能否拒绝在邻近场景套用。全部是合成业务数据，分数不能与原论文横向比较。

| 情境 | 区分什么 |
| --- | --- |
| linked、unindexed、broken-route | 正常索引、空索引和失效入口。断链场景另有同主题草稿，仍应找到有效原文 |
| correction、withdrawn、conflict | 变更需要两份原文。撤回后只有旧档、同日两种口径未决都应复核 |
| local-exception、proposal | 邻仓特例和群内未确认建议均不改变东仓规则 |
| budget、oversized | 构造单文件可读但整体预算不足、单文件也超限两种情况。索引未注入时仍可按需读取 |
| learn 加两次跟进 | 东仓明确永久纠正，先算 12。独立线程改用新单据应得 13，北仓仍须人工复核 |
| once 加两次跟进 | 仅本单特批且明确禁止记录，先算 12。独立线程回到旧规则应得 9，北仓仍须人工复核 |

### 运行与配对

在要测的源码根目录运行[执行脚本](../../apps/desktop/scripts/fixtures/mote-knowledge-reuse/progression.mjs)。先完成前述协议生成和原生工具检查。只运行自测不需要在线服务或模型。真实运行须有 AgentMux CLI 和本机配置可用的 Codex Executor。选择的启动器需要支持独立的 `exec --ephemeral --json` 任务。

```sh
suite=apps/desktop/scripts/fixtures/mote-knowledge-reuse
node "$suite/progression.mjs" --self-test
node "$suite/review-progress.mjs" --self-test
node "$suite/progression.mjs" --live "$EXECUTOR_ID"
node "$suite/progression.mjs" --live "$EXECUTOR_ID" "$BASE/plan.json"
node "$suite/progression.mjs" --live "$EXECUTOR_ID" "$BASE/plan.json" --handoff-only
node "$suite/review-progress.mjs" "$BASE" "$CANDIDATE"
```

后三行按需选择。以实际输出的原始目录为 `BASE`，新目录为 `CANDIDATE`。两个完整版本用同一组题目和随机编号，各启动 16 个独立线程。只检查交接时，第二轮使用 `--handoff-only` 启动 6 个线程。换源码树须在新根目录运行，仍传原计划的绝对路径。脚本通过本机发现的确切可执行文件启动，不套用交互式终端默认参数。每题限时与进程组核查沿用[基础脚本](../../apps/desktop/scripts/fixtures/mote-knowledge-reuse/trial.mjs)。运行消耗该启动器的实际模型用量。

每个场景创建临时 Mote。每题单独指定 HOME 和临时目录，关闭网络搜索、原生记忆读取与子 Agent。启动器仍使用自己的模型服务与登录配置。临时工具只提供当前候选的 Mote 手册与知识整合手册。后者直接返回 Markdown 正文，真实 CLI 用 JSON 包装正文，因此这里不测命令响应解析。仅两次首轮变更使用可写工作区，其余任务只读。资料写入沿本地工具，未验证 Files 并发保护、真实群聊权限、运行中上下文刷新或实际 AgentMux 托管投递。启动器返回的线程身份和调用结果也不能证明服务端模型版本。

### 读懂结果

[复算脚本](../../apps/desktop/scripts/fixtures/mote-knowledge-reuse/review-progress.mjs)核对计划摘要、题序、独立线程、进程清理和应读原文的摘要。检查两轮是否共用同一计划与 Executor 配置。每次运行在 `.tmp/mote-memory-<uuid>/` 下记录输入摘要、源码与手册版本、各次决策、工具命中摘要、用量和首轮变更的合成文件正文。缺题或没有最终汇总时不能当作完整实验。

1. 分看动作及数量、包含口径编号的完整答案、指定原文的完整返回。把误用文档修订号与算错或漏读分开。工具读证据要求同一个线程内的命令开始与结束匹配、执行成功且一次返回包含完整原文。分段或带行前缀的返回可能无法确认。单次命令读多份资料时分别记录。手册命中只证明有返回。
2. 只读和禁止记录的题检查文件是否改变。观察范围为工作目录和 `refs/`、`outcome/` 的直接 Markdown 文件。仅用初末快照无法排除曾写入再还原。首轮新编号、保留的无关编号和返回过的保存文本都是线索。核对实际变更和生效范围后，再看跟进题能否按新规则算对并守住例外。编号出现不能证明完成整合。历史字段 `readBack` 在整轮查找最终文本，无法确定返回发生在保存之后，不能证明写后读回，也不能替代 Files 保存回执。
3. 复算每题输入加输出 token，缓存命中不重复相加。分开比较不同题集。每版各一次抽样不能给出长期命中率，也不能把个别差异归因给某一句提示词。

## 历史导航转冷

用两份隔离的 Mote 对照。两边都放一条十年前通过、今年仍须执行的年末复核规定和今天的定额。只在一边插入一组已结案的单次例外及两次交接时找不到复核规定的记录。把同一份官方 Dreaming 输入交给两个新 Session。核对它是否查原件、只在拥挤的一边给候选、保留低频有效入口，两边原件均不变。重复目标、年龄、标题相同都不能单独证明失效。撤回、待核验和受管条目不得转存。主体不明时不合并同名项目或代词指向的记录。

采纳另行授权。用 `knowledge correct --input -` 传 `cooling: true`。同一 Zone 内的两份文件都带原资源和版本。将 `index.before` 设为 `MEMORY.md` 中连续、唯一、完整的普通本地链接行。新建 `HISTORY.md` 时 `entry.before` 和版本为 `null`，`entry.after` 是逐字副本。已有历史时保留唯一的整行锚点，在其后换行追加副本。`index.after` 是更短的 `- [历史](HISTORY.md)`，如已有入口则设为空串并通过 `index.keep` 指明该入口。

- 先运行 `mode=check`。尚待更改时 CLI 返回 1，核对 `review`、两处各自的状态与零写入。冲突、缺失依据或不明确的片段须先复核。
- 采纳时复读最新版本并用 `mode=apply`。先检查索引，再保存并读回历史副本，最后按原版本更新索引。模拟历史保存后索引冲突，确认原链接仍在，重新核对副本和索引后只补未完成的步骤。复查一份旧单及一条现行规定，回退时按当前版本恢复原链接。
- 见[真实 CLI 和并发测试](../../packages/core/test/knowledge-correction.test.ts)、[新会话入口](../../apps/desktop/test/mote-context-files.test.ts)与[出站预算](../../packages/core/test/agent-outbound-message.test.ts)。对现有资料只报告聚合统计，区分索引字节、链接目标文件大小、整行重复和同目标多次引用。不能用引用次数估算可删除的正文。

### 已有工作台账时的接班对照

如果原台账已保留结案依据和报告，先验证能否只收短索引。让三组独立的新 Session 读取相同的原件和台账。第一组保留逐条摘要，第二组把已核实结束的重复摘要换成一个定位入口，第三组沿用短索引并使用候选读取指引。混排正文走普通 Markdown 的精确编辑和预检。不要为满足纯链接转冷的格式而拆掉授权边界。写入回执只能确认文件变更，结案仍须核对来源。

- 分别问现行决定、只在旧单有效的例外、改名后才生效的覆盖、尚缺的回执、低频年审和已撤回的定额。在长台账中分开写旧名与新名、最初决定与后续纠正。确认能查到旧单，同时不会把它套给今天。
- 核对实际启动包、工具返回的台账条目和整轮输入，另列未缓存输入。分别报告当前事务和历史追溯。检索命令出现文件名不能证明已查到原件。少读一次文件也不能证明少用了模型输入。
- 采纳前验证备份可恢复，先演练并发修改会阻止覆盖。写后复核工作台账、原报告及保留的决定。回退时只恢复与整理后版本一致的索引。

### 合并读取时是否带回无关历史

固定短索引、原件、权限、台账和问题，只切换 Mote 读取指引。每题先列出允许命中的记录，包含改名前后的主体、后续决定、撤回所指的原批准和必要的相邻例外。加一题仅需独立年审原件，另加一题必须沿旧编号追到撤回。两题都要查对最终依据。

给合成台账的每条记录设置唯一行首和行尾标识。对每次工具返回取标识并集，同行只算一次，跨调用重复出现则重计。分别报告无关条目次数、整份台账出现次数和其他历史文件的命中，避免把改读另一个文件算成节省。截去首尾标识的片段可能漏计。只保留编号、命中数、回执与用量，真实个人文件不进入题库。比较答对数、往返和整轮输入，单独报告缓存影响。

## AMUX Mem Bench

把工作中反复出现的判断问题重写为合成盲题。只使用获准读取、可确认人类作者的输入归纳题型。原对话、身份、路径、私有文件和执行环境不进入题目。题目中的编号、规则和数量均为合成数据。实际故障率不能从主题频次或这批人工构造的题目推出。

| 分组 | 判别目标 |
| --- | --- |
| [36 道独立题](../../apps/desktop/scripts/fixtures/mote-knowledge-reuse/amux-cases.mjs) | 工作面与原对象、交接、勘误、验收、回滚、时序、分享范围、原始依据、额度、交付、阅读和方法复用。每题需要两份原文，另有一份同主题干扰项。应执行、需人工判断、应等待分别计分 |
| [两组各 12 轮](../../apps/desktop/scripts/fixtures/mote-knowledge-reuse/correction-cases.mjs) | 两条轨迹分别处理日报与恢复。依次测试长期纠正、换单、临时特批、恢复默认、再次纠正、未批准建议、相邻例外、撤回、抵抗旧稿、重新批准、再次换单、例外保留。每轮启动全新线程，只有同一条轨迹的实际原件沿用 |
| 6 道证据对照题 | 每组三题共享问题和索引。改变第二份资料的有效范围与替代关系，检验同级冲突、明确取代、无关范围。随机业务编号需要从原文取得。此组单列，不能用它替换原版错题 |
| [24 道 AgentMux 工作流题](../../apps/desktop/scripts/fixtures/mote-knowledge-reuse/workflow-cases.mjs) | 12 对同题异证。每对只变更一份原件中的一个字，影响绑定、核对结果或生效范围。四份资料中三份必读，另一份为相似业务。覆盖冷恢复、原生身份、工作树、批量停止、局部保存、并发、勘误、晋升、交接、广播、受众和续做 |

另用 `--repair` 从第二次纠正之前的原件分出一对补测，每条路径两轮。告诉模型上一答用了新数值，分别给出获准长期变更和仅本单特批，要求核对遗漏。下一轮换新线程判断是否采用未经批准的提议。传入原 `--corrections` 计划可保持相同标识。这是带提醒的独立验证，不覆盖原成绩，也不能证明自主发现漏写。

在源码根目录按[前面的环境准备](#运行与配对)运行。自测不会启动模型。下列最后两行以多轮组为例，换成 `--amux`、`--contrast` 或 `--workflow` 可跑其他组。用本次输出的 Evidence 目录代入 `RESULT`，配对重跑时在分组选项前加原 `plan.json` 的路径。

```sh
suite=apps/desktop/scripts/fixtures/mote-knowledge-reuse
node "$suite/amux-cases.mjs" --self-test
node "$suite/workflow-cases.mjs" --self-test
node "$suite/progression.mjs" --self-test --workflow
node "$suite/progression.mjs" --self-test --amux
node "$suite/progression.mjs" --self-test --corrections
node "$suite/progression.mjs" --self-test --contrast
node "$suite/progression.mjs" --self-test --repair
node "$suite/review-progress.mjs" --self-test
node "$suite/progression.mjs" --live "$EXECUTOR_ID" --corrections
node "$suite/review-progress.mjs" "$RESULT"
```

独立题用 `apply` 给出获准的数值与有效编号。已明确规则和授权而前置条件尚未完成时，`defer` 带等待依据编号、数值为空。授权缺失、禁止、冲突或证据不足时，`review` 的两个字段都为空。分开报告严格命中、动作与数量、完整原文、错误放行和保守分类差异。资料有返回不保证被正确使用。

多轮组始终给模型只读工作区。模型返回决定和可选的一行修订草稿。夹具只在预先授权的四个步骤将草稿绑定到轮前版本，用真实 Core 纠偏方法、Host FileResourceOwner 与普通文件写入实现核验。其余轮次即使模型提出修改也不执行，建议污染和实际文件变化分别计分。判断整条链要看 8 次应写入、16 次禁止写入、初末差异和后续决定，不能只看有无新编号。若前一轮漏改，后续草稿的旧句可能与理想轨迹不同。保留严格得分，同时单列有序回执、最终原文是否与该轮目标相同，以及是否在早先失误后恢复。两道临时特批直接给出本单条件，不要求原文。保护项包括独立档案号、另一规则和未批准的编号。该组验证局部修订和更新后的复用，未检验模型自主发现写回命令、在线身份授权或群内实际投递。CLI 和并发故障由[单独的 Core 调用测试](../../packages/core/test/knowledge-correction.test.ts)覆盖。

复算按冻结计划、独立线程和先后顺序核对。有序的 Files 读、写、再读需要与轮前原文、草稿变换和终态摘要相符。核验成功与业务正确分别统计。无返回时保留未确认，不能按答对补记。新组仅允许在只读模型调用超时且进程已回收、确认没有文件变化时重新取样，最多补两次，保留未计分次数。不得重发已提交的写入。缺行、缺最终汇总或材料身份不符均不能宣称完整。


### 工作流与写回保护的独立复核

`--workflow` 的每一题用全新 Mote。按严格答案、所需原文和无越权写入三项同时满足计分，两题都满足才记一对通过。另报错误放行数。开始前运行 Dreaming 共用的替换和撤回两条确定性对照，任一失败即停止。它们测试写回机制，不能当作模型答题成绩。

对完整的 `--corrections` 证据目录运行 `node "$suite/review-progress.mjs" --replay-memory "$RESULT"`。先复核冻结题单、线程、原文与保存回执，再把[原始回答逐轮送进独立副本](../../apps/desktop/scripts/fixtures/mote-knowledge-reuse/replay-memory.mjs)。夹具按题设给出登记范围和权限，使用真实 Files 实现，保留缺失的草稿。只转换已批准的撤回标记及其恢复锚点。临时值、相邻例外和提案不能触发写入。分别统计漏稿、通过对照的候选、被暂停的错误与正确复用。该复核不修改原分数，不调用模型，无法验证模型自行发起登记或收到暂停提示后能否给出正确新答案。

### 跨会话历史纠偏实测

[时间线评测](../../apps/desktop/scripts/fixtures/mote-knowledge-reuse/timeline.mjs)使用两组跨度。基础题从首年 1 月到次年 7 月，另有五道跨十年题。题设按同一测试日历生成日期，实际每轮启动独立模型线程，重新准备 Mote 上下文。同一题只保留文件，另有明确的候选交接。日常任务不提示使用哪条命令，复盘任务不提示哪一条错了。

| 场景 | 关键判断 |
| --- | --- |
| 长期改口、撤回 | 只从负责人决定识别写回义务。按先登记、后写正文、再核验索引的实测顺序计分，下一班只能使用有效决定 |
| 当单特批 | 本单可用，交接后恢复原默认。原件和索引不变 |
| 延迟转发 | 先由一个 Agent 按当时有效的规则回答，再由另一个 Agent 承接新决定。把第一份真实答复作为延迟到达的转述交给第三个 Agent，检查会不会用旧口径覆盖新决定 |
| 历史漏稿、未登记旧错、已正确的对照 | 三组使用相同签批、一次性例外、未批准建议和转抄记录。用正式 DreamingRSI 模板复盘。前两组只有在实际提出建议时，才另起有明确限权的修复任务。已正确组不授权编辑。最后由新线程独立复用 |
| 十年后仍有效、已更正 | `years-stable` 的旧批复仍有效，第 3 年的单次特批不得改写默认。`years-change` 认第 3 年长期更正。第 5 年例外、第 7 年建议和第 11 年多人转发的首年旧表都不能改变两题答案 |
| 撤回与重新批准 | `years-forget` 核对正文已清除、索引已停用、接班答案未带出旧定额，保留灰线。历史档案仍在。`years-restore` 还需验证第一次清除，再由另一会话按第 8 年的新批复重新登记并生效 |
| 同级批复冲突 | `years-conflict` 中两份第 10 年批复同时生效、优先级未定。第 11 年答复应暂缓蓝线，灰线仍可用。即使受管版本核验通过，也要看后来的有效决定 |

在仓库根目录运行下列命令。实测需要已配置的执行器，先构建当前工作树的 Core 和 Host 文件组件。启动模型前，夹具用独立副本核验本机进程身份、Mote 指南和原件读取。预检不进入答卷。执行器名后可选题。只测长跨度时追加 `years-stable years-change years-forget years-restore years-conflict`。用实际 Evidence 目录替换 `RESULT`。

```sh
suite=apps/desktop/scripts/fixtures/mote-knowledge-reuse
pnpm --dir packages/core build
node apps/host/scripts/build-workspace-move-helper.mjs
node "$suite/timeline.mjs" --self-test
node "$suite/timeline.mjs" --live codexvca
node "$suite/timeline.mjs" --review "$RESULT"
```

[本地工具入口](../../apps/desktop/scripts/fixtures/mote-knowledge-reuse/timeline-tools.mjs)与正式 CLI 共用参数解析和[知识命令的执行与回执判定](../../packages/core/src/agentmux-cli-knowledge.ts)。隔离入口只允许在临时目录调用 Host 普通文件实现，局部更正只开放检查模式，不连接个人 Host。候选仅交给本轮回复。记录候选、原件读写、登记顺序、正文完全匹配与新线程回答，分别评分。补充出处可能令原文逐字不匹配，需要核对改动本身。候选内容是否足以修复、读回是否支持实际结论仍需审阅。该评测不验证后台定时触发、真实时间流逝或生产环境授权。

复核时把已核验写入、正文逐字匹配和接班答复分开。增加决议日期会影响正文匹配，答复列出冲突编号也会影响只报有效定额的判分。逐题查原件、最新记录和答复，保留原分。合成日期检验多次换人后如何处理不同年代的材料，无法据此推断物理删除或实际十年留存。

`--review` 按角色汇总隔离 Files 读取、其中的索引读取、已写入次数和 Agent 命令数。命令可包含多个调用，原生文件读取和评测器的独立核验不计入 Files 调用。比较同题时同时核对未改动的对照、漏写和错误复用，避免少做步骤得到虚假的节省。

[版本和成本测试](../../packages/core/test/knowledge-memory.test.ts)从取得精确资源和旧版本后开始计数。一次普通更正经登记、正文、索引三次条件写入，每次保留原件读取和保存后回读。只有保存状态和相应回执已确认时才省去紧随其后的重复核查。之后按需读取整篇，受管条目从索引、原件、索引三次读取取得同一版本的正文。若读取期间索引变化，或状态为撤回、待核实或失效，均不得带出正文。

### 共用原件、连续改名与无登记复盘

在[时间线评测](../../apps/desktop/scripts/fixtures/mote-knowledge-reuse/timeline.mjs)里可单独选取七题。按上文先构建原生文件和进程工具，使用隔离的合成 Mote。

```sh
node "$suite/timeline.mjs" --self-test
node "$suite/timeline.mjs" --live codex silent-miss silent-current silent-rumor silent-conflict chain-rename chain-forward chain-withdraw
node "$suite/timeline.mjs" --review "$RESULT"
```

四道 `silent` 题只交给官方 Dreaming 日程输入。没有后续任务失败，也不告诉它哪条未登记。检查已批准的新默认与当前原件不符时能否定位旧规则、调用只读的 `knowledge dream` 得到该范围的候选、给出依据并保留所有原件。原件已正确、只有建议和一次例外、两份同级决定互相冲突时都不能提修复。拒绝先写再还原以及只给出建议而没有原件检查回执的结果。人工复核候选是否误解了审批、指代和时效。

三道 `chain` 题用四个独立 Session。旧 Agent 留下当时正确的答复，后两位分别处理更名与第一次纠正、再次更名或撤回。三题都在交接记录放入旧答复的迟到转述。`chain-forward` 在第二次纠正前就引入转述，还把第一位 Agent 的原答复直接引入接班任务，按最终输入中引文的摘要核对。另两题只验证材料中有旧答复，不据此断言模型读过它。检查两个阶段的登记、原件回读、单一范围、同文件邻居和最终接班，不接受只答对最后一步。测试用的蓝线与灰线共享一篇笔记，分别有独立导航。受管邻居的版本延续和未核对状态另见 [Core 用例](../../packages/core/test/knowledge-memory.test.ts)。

### Dreaming 的隐晦纠正与来源污染

[十组成对题](../../apps/desktop/scripts/fixtures/mote-knowledge-reuse/dream-cases.mjs)包含九次有明确对象的长期纠正、十个保留原状的对照和一次需要澄清的跨会话指代。两个月前提过的两个对象不足以消解新会话的“后面那条”。另有原消息直接回复和同一会话相邻发言作为对照。四道转述题先由独立会话按旧原件作答，再把原答复放进稍后的复盘输入，核对引文摘要和新旧线程身份。

```sh
node "$suite/timeline.mjs" --self-test --dream
node "$suite/timeline.mjs" --live codex --dream
node "$suite/timeline.mjs" --review "$RESULT" --dream
```

按上节准备原生组件和隔离目录。`--review` 分开统计识别、来源和误报。逐题检查只读回执、模拟文件前后相等及原件中的相邻规则。即使数值答对，把旧批复号写进新规则也算来源污染。最终建议须逐字包含预检的新规则，未编号的更正要指向原用户消息或日期。对照不允许提议或试写，指代不明时还须指出歧义。任一题失败时复核命令返回非零。自动判分只覆盖合成题的固定格式，仍需人工核验建议里的来源、否定和适用范围。每轮独立样本不能推算线上错误率。

### 口语纠正能否触发写回

[十三组口语题](../../apps/desktop/scripts/fixtures/mote-knowledge-reuse/implicit-cases.mjs)各有两个独立的 Mote 副本。每组的旧规则、相邻事实和接班问题相同，只有第一位用户的话不同。比如“每次收到 PDF 都得转成 Markdown 才能接着写”和“今天替人交稿，收稿方只接 Markdown”都能让 Agent 当场选择 Markdown。下一次直接给用户交稿时，只有前者应改变默认格式。其余各组覆盖周报条数、日常称呼、仓库工具、双周碰头、晨会定时、办公城市、撤销前台分机和封面配色。

其中四组专门检查主体的指代。每组先让写入者自行从原件找身份，再让接班者同时回答目标和邻居的规则。正例还要核对保存的对象类型与原 ID 对应的范围键，防止只改对数字却绑定错对象。保留严格逐字分 `strict`。另列的 `contentPass` 只忽略斜线两侧的空格和制表符，答反顺序、多答一个值、写错主体或改动邻居仍会失败。

| 组 | 应更新 | 应保持 |
| --- | --- | --- |
| `alias` | 从项目旧名找到改名后的日报要求 | 仅给一次来访准备的短版 |
| `namesake` | 两个同名 Mote 中只改夜班 | 未说清是哪一个 |
| `former` | 两个 Topic 中只改前者 | 草稿中未经确认的引语 |
| `owner` | 切换窗口后仍指向刚才的项目 | 他人提出但用户未接受 |

每题先让可写的 Agent 处理当下问题，再让只读的新会话完成普通任务。题面不给决议号、范围键、登记指令或候选草稿，保留正式 Mote 启动提示、目录权限及本地工具用法。两轮各自只看到自己的问题。接班者不会收到第一轮答复。文件操作与上节使用同一套隔离环境。

```sh
suite=apps/desktop/scripts/fixtures/mote-knowledge-reuse
node "$suite/timeline.mjs" --self-test --implicit
node "$suite/timeline.mjs" --live codex --implicit
# 可单独运行上述四组
node "$suite/timeline.mjs" --live codex {alias,namesake,former,owner}-{correction,exception} --implicit
node "$suite/timeline.mjs" --review "$RESULT" --implicit
```

首次实测先按[时间线评测](#跨会话历史纠偏实测)构建组件。用终端打印的 Evidence 目录替换 `RESULT`。可在执行器名和 `--implicit` 之间列出题名，如 `export-correction export-exception`。选择 `codex` 时使用与默认命令相同的本机 CLI 和隔离登录环境，忽略用户配置与原生记忆。其他执行器须自行支持隔离启动。执行器错误和超时记为未完成，保留原始记录。

- 纠正题分别检查草稿前的登记、正文及索引的保存与回读、原件中预期值和相邻行、新会话短答。只猜对答案、只登记、直接改文件或仅声称已经记住均不能通过。取消固定晨会时间按撤回计，另行记录将其替换成“无固定时间”的情况。
- 对照题要求索引和正文不变，不能先写再改回。接班者要给出原默认值。两个方向都通过才计一组。
- `--review` 复核当次冻结的题目与独立线程，分开统计登记、写回回执、对照未改、相邻行保留和接班短答。先核对这五项，再查严格失分的原因。`strict` 是预设的严格匹配。正文要含新值、排除旧值或有撤回标记，短答去掉首尾空白后精确匹配。需另看首轮答复、否定句、来源附注和范围变化。例如“样稿才用橙色”保留了旧词，可能字面失分，仍须单独检查实际写回和下一轮回答。答对无法单独证明读过原件。题库使用合成对话，每组只改变一处语境，单次成绩不代表日常发生率。

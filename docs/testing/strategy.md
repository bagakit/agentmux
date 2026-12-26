# AgentMux 测试策略

先确定改动影响的行为，再选能推翻错误实现的最短验证路径。这里定义证据范围。当前候选是否通过，看真实运行记录。

| 要解决的问题 | 入口 |
| --- | --- |
| 如何判断任务完成？ | [选场景](#从需求选择行为场景) · [变异与真实调用链](#任务验收与假绿防护) · [评审与未完成项](#评审严重度与未完成项) · [授权边界](#授权边界验收) |
| 要跑哪些命令？ | [分层命令](#suite-分层) · [组合验证](#gate) · [隔离与清理](#隔离与清理) · [模块质量门禁](#模块质量门禁) · [跨设备执行](#跨设备执行) |
| 如何验证真实工作面？ | [Shell 与 Desktop](#shell-与-desktop-的验证义务) · [空间 CLI](#agent-first-space-cli-的私有纵切) · [重启与恢复](#真实重启与恢复) · [界面行为](#界面规则与真实行为) · [体验与已交付优化](#体验阅读品质与已交付优化) |
| 如何证明性能与故障边界？ | [定向成本](#定向成本测试) · [资源数据](#资源与故障证据) · [前台响应](#混合负载下的前台响应) · [资源故障](#隔离资源故障与恢复验证) · [对话阅读](#对话阅读的验证与性能测量) · [动效](#动态视觉的浏览器成本验证) |
| 哪些场景另有专门判据？ | [Provider 输入](#provider-输入边界回归) · [键盘与地址](#工作面键盘与地址验证) · [Survey 开页](#survey-开页依赖回归) · [证据边界](#证据边界) |

## 权威边界

AgentMux 验证 Core、客户端和 ctxmux 的公共行为。不要读取 ctxmux 的私有协议、数据库、PID 表或模块。PTY、Replay、Signal 与 Stop 的底层正确性由对应版本的 ctxmux 源码测试验证。AgentMux 另须在仓库外安装打包产物，证明组包和接口映射保留了这些能力。

从[制品合同](../../packages/core/src/ctxmux-artifact-contract.json)定位平台，再核对随包 manifest（[darwin-arm64](../../packages/core/vendor/ctxmux/darwin-arm64/manifest.json) · [linux-x64](../../packages/core/vendor/ctxmux/linux-x64/manifest.json)）。终端输出是原始 PTY 字节的 UTF-8 投影，不能证明模型上下文、工具行为、权限、回复或任务完成。

## 从需求选择行为场景

先写出可被反例推翻的预期，再挑选能区分正确与错误实现的场景。[从产品需求到行为验证](product-behavior-validation.md)说明如何选择证据、对 Agent 上下文做知情和盲读诊断，以及何时需要人来裁定预期。

## 任务验收与假绿防护

实现任务须同时通过变异与真实产品调用链检查。同一候选的一次验证可以分别给回归、变异与实际消费提供证据，缺哪项补哪项。仅说明性修改按[文档修改验收](../guides/document-truth-and-maintenance.md#完成一次文档修改)处理，混合任务中的实现仍按本节验证。

1. **改坏实际实现时，测试会失败吗？** 核对原候选通过、变异实际命中目标实现、对应行为断言失败。同一用例中别的断言失败不能代签。改写过的候选须还原复验，隔离变异可复用未变候选的正例。只改测试、编译错误或超时都不算。授权变异遵循[授权边界验收](#授权边界验收)。
2. **产品实际使用了这条路径吗？** 从受影响的实现追到业务入口和实际消费者，核对调用条件、参数和结果。文件边界和符号导出都不能证明调用成立。

验证异步操作时，分开检查请求、完成回执和实际效果。例如，收到同一阅读窗口的释放回执后，再用原游标验证窗口已失效。延迟回执时仍应通过，漏掉释放或返回错误窗口时必须失败。

私有 helper 经同文件 owner、原生 helper 协议或模块入口接到实际消费者，可以构成该链；不为取得跨文件命中额外导出、拆文件或增加包装。可用 `rg -n "<symbol>" packages apps` 定位，再沿入口核对生产路径；测试、生成物、接口声明或仅有内部自调用都不能单独证明产品消费。没有真实产品路径时仍是竖切未闭合，如实标记为 `blocked`。

### 现场故障与独立回归

分别回答三个问题。

| 要判断什么 | 需要的证据 |
| --- | --- |
| 用户现场为何报错 | 现场原始错误、日志或状态。隔离环境中出现同一报错不足以确认现场原因。 |
| 哪个问题已复现并修复 | 隔离复现条件、原结果及修复后同一场景的测试结果。 |
| 用户现场是否恢复 | 原现场的实际恢复证据。缺少时写明尚未确认。 |

删除同样以真实调用链为依据。删除死 props 或分支，依据是真实生产调用链与生成路径，不是文件行数；只向废弃入口喂数据的测试不能代表现有产品消费，组件变薄时仍保留实际的当前、历史、退休与无数据路径。删除任何现有保护前，须能在它所在的共同边界解释它防住的原反例；解释不出就不能删。

独立启动子进程的场景分开验证，依赖同一前置状态的连续流程保留。安全性质逐操作验证，断言故障注入确实生效。按影响选定向回归，跨边界时扩展。能隔离才并发，需串行的场景沿用原约束。

新增或修改公共能力时，接口影响判断、原业务 owner 到 RPC／CLI 的真实接线及完成边界按[公共能力贡献约定](../guides/public-capability-contributions.md#同一任务交付和验收)核对；本节继续持有变异与调用者证明的方法，不另维护方法或命令全集。

### 评审严重度与未完成项

按实际影响定级，包括修复引入的问题。与[事故等级](../guides/incident-writing.md#1-定性--事故等级)、[产品优先级](../../AGENTS.md#目标与优先级)分别判断。不得按位置、修复难度或为取得通过改级。

| 级别 | 影响 | 处理 |
| --- | --- | --- |
| P0 | 丢失数据、身份或 Session，安全缺口，正常使用中拿走健康能力 | 阻止该 Task 完成、合入与发布，修复后重验 |
| P1 | 真实路径的可见缺陷或违约 | 同 P0 |
| P2 | 代价明确且影响有界的缺陷、边界情况或维护漂移 | 记录问题、影响与下一步，交后续 Task 或评审，不阻止合入与发布 |
| P3 | 轻微体验或措辞问题 | 同 P2 |

问题分级不能豁免既定验收。必需检查失败、缺证据或未获必需的独立批准时，保留未完成项。怀疑失败与本任务无关时，先核对已有证据。在授权且能隔离时，用相同条件比较基线和交付候选的失败点，记录归属与影响。继续独立工作，不跳过检查或把失败记为通过。

### 限制与容量的反例

限制类改动按 [RED-LINES《时限与容量必须守真实边界》](../../RED-LINES.md#时限与容量必须守真实边界)验证依据与影响范围。测试从正常业务规模和保护的不变量选择输入，分别证明正常使用、真实越界或故障、其他健康能力以及原身份恢复；覆盖触发后的重试、取消和回执未知时，不能重新种入数据或换身份代签恢复。仅导入实现常量再断言第 `N + 1` 项拒绝，或把常量改大后测试仍绿，只能证明实现遵循自己的选择，不能证明该限制合理。拒绝分支的变异与资源成本检查仍保留，但不代替这些行为证据；按本次受影响的 owner 和消费者选场景，不增加全仓扫描或无关验收。

### 慢告警与验证中断

- 正常推进但超过预计耗时，只告警。记录慢在哪一步、已完成的必要工作和清理结果。先减少重复工作，再用相同输入、版本和负载的多次测量校准预期。不要因一次慢样本放宽性能承诺。
- 进展以完成阶段、收到预期回执或完成必要数据处理为准。重复轮询、输出等待日志不算进展。长链由持有进程的一方观察停滞，取消时等自己的子进程退出再清理目录。运行器和 CI 的资源上限是最后保护，不能抢先截断正常业务等待。
- 未取到必要证据、失去进展或环境中断，标明未完成及最后确认的阶段，不签通过。行为错误、清理失败仍须失败。操作本身有时限承诺时，用受控时钟验证先后和到期行为，在明确负载下验证真实响应与资源代价。

### 受测对象与本机资料

默认测试自带可移植输入，不依赖[本机计划、评审](../process-directories.md)、个人 Tracker 或原仓旧 Git 对象。本机资料缺失或过期不应改变结论。必需受测对象缺失须失败，不能提前返回算通过。Tracker／Git 守卫用临时目录和真实自建提交验证原 scanner 与 CLI 的正反行为。

本机任务资料另用 `node scripts/audit-tracker-test-targets.mjs --root <repository>` 核对已推进任务中无守卫 Vitest 命令点名的测试文件。目录与禁用副本不算测试文件。缺资料或空扫描退出 2，存在缺失目标退出 1，无缺失退出 0。实际收集与执行仍由 Vitest 证明。

### 行为断言与静态检查

行为测试从实际入口触发操作，断言业务结果、协议回执或相关成本。禁止用生产源码中的局部变量名、私有调用写法、分支顺序或具体语句作为行为通过条件。等价重构应继续通过。以重试为例，验证原输入和操作身份能否保全、是否重复写入，并确认故障确实在该输入路径上触发。

`pnpm lint:test-source-assertions` 在当前 Git 改动的测试和验收脚本中提示源码断言候选。验收脚本包括 `scripts/` 下的 `audit-*`、`verify-*` 和 `prepare-*`。`--base <ref>` 可检查包含已提交内容的改动，`--all` 用于全量巡检。告警只提示复核，按[源码断言审查 Skill](../../.agents/skills/review-test-source-assertions/SKILL.md)核对原约束、等价重构和行为反例。

当约束本身就是静态事实（例如包依赖方向、导出边界或受管样式结构）时，可以扫描该约束的权威来源。扫描式契约测试必须先证明扫描有收获（如 `expect(found.size).toBeGreaterThan(0)`），再从来源反推约束，不维护与来源一起漂移的手写清单。豁免按具体选择器点名，不能全局放行某个数值。静态约束和相应行为各自提供证据，以失败对实际结果的影响定级。

切片扫描还须证明起止锚点都存在（各自 `expect(index).toBeGreaterThan(-1)`），并断言切出来的内容确实是目标片段。`indexOf` 返回 `-1` 时，`slice` 可能产出空串，让每条 `not.toContain` 恒真。守护来源：[sliced-scan-surface-not-empty.test.ts](../../apps/desktop/test/sliced-scan-surface-not-empty.test.ts)。

运行期集合的 `[].every(p)` 为 true，`[].some(p)` 为 false；测试这两个方向时，同一个 `it()` 必须证明集合非空。能用 `toEqual([...])` 钉死整体集合时优先这样写。反向断言对空集合会直接变红，不需要该守护；有意接受空集合时用紧贴上一行的 `// vacuous-ok:` 解释，不建集中豁免清单。守护来源：[vacuous-on-empty-predicate.test.ts](../../apps/desktop/test/vacuous-on-empty-predicate.test.ts)。这一族变异须按块把同一 `it()` 中该集合的每次读取都改为空，模拟生产「什么都不返回」；只在 `.every()` 调用点喂空集合无法证明整体守护有效。

### 授权边界验收

授权验收保持原 owner 的鉴权逻辑启用。用隔离的测试身份、对象和状态，沿公开入口建立准确授权、缺少授权和撤回授权的用例。经实际产品入口验证获准用途可用，以及未获准用途由原 owner 明确拒绝且未产生对应副作用。授权按用途独立核对。例如撤回终端写入后，已获准的对话输入和终端阅读仍可用。已打开的健康工作面、草稿、Session 和 Run 继续按各自合同保留。

界面误报的变异限于消费授权结果的呈现或映射，用同一产品用例确认错误结果会被发现。验证接收方授权决策时，通过原入口改变测试授权和目标，观察原决策及副作用。涉及放宽接收方授权的反事实时，在不接业务执行端的决策单测中验证。实际产品链路的变异保持接收方鉴权启用。

### 体验、阅读品质与已交付优化

界面审美的看图流程与各表面场景归[独立 Agent 看图评审](../guides/agent-visual-e2e-review.md)；本节规定体验类结论需要什么证据。

- 自行体验验收须实际走完完整使用流程，记录实际操作、可见结果、响应成本与保留的原身份；组件测试通过或安装成功不能代替。发现的缺陷与未验证边界如实保留。
- 修复有代表性的呈现缺陷时，把最小复现放进受影响调用链的回归及已有可操作示例。两处保留导致缺陷的输入组合、触发动作与正确结果。示例已有同一消费者时直接补场景，普通样例只覆盖正常路径时补能区分正反结果的案例。先以窄用例证明原错误会被发现，再按实际影响扩大验证范围，发布优先级仍按缺陷影响判定。
- 「达到成熟产品水准」「优于竞品」是目标，不是已完成的事实；比较结论须绑定对比对象的版本、同等数据和任务条件。阅读入口的键盘、选区、复制、链接及原展开选择须实际操作验证；同内容、宽窄与关键阅读操作按成熟产品的阅读品质做有限匹配的独立评审，不足则返修，缺少比较不算完成。已接入 Provider 的原生会话阅读，须对照成熟参考项目已有的实现核验覆盖范围。
- 大数量资格验证须绑定实际数据来源、版本与窗口条件；真实观测集合与扩展压力样本分别声明，合成样本或自然窗口之外的局部测试不能称为真实使用通过。
- 原生协议须接到真实产品调用；内容顺序、主会话身份、恢复、长对话阅读和资源边界分别验证。
- 输入类能力（如 Message Tool）的交付证据覆盖真实宿主调用、关键实现变异变红、浏览器交互及草稿恢复；已归档的状态不能代替当前候选的验证。
- Composer 布局改动的进程重启验证使用有来源标识的 Desktop 产物。两次私有 Desktop 进程共享原私有 Runtime 与工作面，以真实编辑器、未发送草稿、原空间绑定和原 Run 核对恢复。产物准备、调用方法与证据边界见 [Composer 重启验证](../guides/composer-workface-restart.md)。
- Browser 协作普通重启的生产变异在干净独立 worktree 内运行。锁定依赖安装后，执行 `node apps/desktop/scripts/verify-browser-collaboration-recovery.mjs --output "$BROWSER_PROOF_EVIDENCE"`，由正式 Desktop 构建与 App 运行载荷入口产出该候选。验证保留正常重启、草稿和原输入身份两个变异、恢复原产物后的重启回执；变异文件只存在于本轮私有运行载荷。
- 已交付的优化须在并行集成与实际安装后仍可用。体验退化时，结论区分四种情况：实现被改回、实现还在但当前产物没包含、当前运行副本没用上、尚未确认。历史提交或当前源码还在，都不能证明用户正在用的界面保留了这项优化。


## Suite 分层

在仓库根目录执行。命令定义见[根目录脚本](../../package.json)和 [Desktop 脚本](../../apps/desktop/package.json)。

| 验证层 | 命令 | 证明范围 |
| --- | --- | --- |
| Fast | `pnpm test:fast` | 领域逻辑、Store、Provider、Desktop 与 UI reducer。此层不启动打包后的原生夹具。 |
| Native package | `pnpm test:native` | 通过 `pnpm pack` 生成包，在仓库外离线安装，验证真实 ctxmux PTY、Control 握手、Codex 夹具、崩溃恢复与公共 Runtime 边界。真实 SSH 与 Linux 资格单独验证。 |
| Security | `pnpm test:security` | ACP 默认拒绝、Hook 认证/Secret scope/在途背压、Store 格式与身份、Control endpoint、Hook installer、Workspace 与 Browser 权限边界。 |
| Seeded fuzz | `pnpm test:fuzz` | 固定 seed/case 数的 Hook/Store/terminal byte 与 Workspace path 边界；失败可由测试名中的 seed 重放。 |
| Reliability | `pnpm test:reliability` | 16 个真实 Run、并发 Attachment、attach/detach churn、stop/input race、slow/fast Consumer、5 MiB 输出和显式的 4 MiB 单 Run 保留窗口、live daemon `SIGKILL`、恢复与 Core 资源斜率。 |
| Desktop resources | `pnpm test:resources` | 隔离 runtime 中验证七轮 reusable Terminal、Monaco 和 Browser WebContents 的资源释放，记录工作集诊断，并验收恢复后代表工作面的主 Renderer 预算。 |
| macOS 打包与启动烟测 | `pnpm --filter @agentmux/desktop package:mac` | [打包脚本](../../apps/desktop/scripts/package-macos.mjs)核对构建、DMG、挂载与身份。隔离的 LaunchServices 检查到 ready 后退出，ad-hoc 开发签名跳过该检查。核对实际回执，将 bundle、报告与制品哈希绑定到同一 commit/tree/version/platform/arch。按[打包指南](../guides/macos-packaging.md#必要核对与触发式补查)复用任务验收。 |
| Desktop 文件交互 | [文件编辑探针](../../apps/desktop/scripts/probe-file-editing.mjs) | 对开发构建按[隔离与清理](#隔离与清理)准备环境，核对实际 Renderer 操作与文件结果。入口继承调用环境，直接运行不能证明隔离。打包烟测不执行这些交互。 |
| Nightly | `pnpm test:nightly` | Native Package、Security、fuzz、reliability 和 Desktop resources 各执行一次。单项失败后继续其余独立检查，最终汇总失败。取消时停止。 |

根 Vitest 配置在测试实际加载工作区包的 `dist` 文件时核验构建身份。包构建记录输入与输出内容的摘要，检查失败会指出需要重建的包。只加载源码的用例可以独立运行。[加载时检查](../../vitest.dist-freshness.ts) · [构建标识](../../scripts/package-build-identity.mjs)

验证桌面持久化时，先核对写入和冷读使用同一份用户数据库。例如，验证 Goal 评审回执丢失后能恢复原请求且不会重发，运行 `pnpm exec vitest run --config apps/desktop/test/vitest.goal-plan-delivery-workflow.config.mts`。[这套配置](../../apps/desktop/test/vitest.goal-plan-delivery-workflow.config.mts)让保存路径走桌面接口。用根配置直接运行[同一用例](../../apps/desktop/test/goal-plan-delivery-workflow.test.tsx)会写入 Web 预览存储，无法据此判断桌面草稿是否丢失。

Security、fuzz 和相关输入、可靠性用例各有分工。按实际运行的用例确认覆盖，不能只看命令名。

- **输入**　公共 recoverable Input、option-like prompt、并发 prompt、Stop 与输入竞争。
- **Workspace**　根目录范围、静态 symlink、按 seed 生成的路径遍历，以及 worker 固定 cwd 后将父目录换成外部 symlink。核对 read/list/reveal/create/write/move/delete。
- **凭据与权限**　随机 Hook bearer、私有 Stored Session、公共 Session／View 去密和 managed Hook receipt。核对 ACP 默认拒绝、无效决策与超大事件。
- **运行适配**　只测 AgentMux 公共错误和 Replay 投影，不 fuzz 或复制 ctxmux wire。

## Gate

按[分层表](#suite-分层)选择单项命令，跨边界时组合执行。`pnpm check` 不运行文档校验、模块清单校验或下表的真实 Codex 用例。涉及文档时另按[文档修改验收](../guides/document-truth-and-maintenance.md#完成一次文档修改)处理，涉及模块时另核[模块质量门禁](#模块质量门禁)。UI 的采图、评审与复拍由 Agent 按[独立看图流程](../guides/agent-visual-e2e-review.md)完成。

| 需要验证什么 | 从仓库根目录运行 |
| --- | --- |
| 工作区类型 | `pnpm typecheck` |
| Core 的发布源码和指南 | `pnpm --filter @agentmux/core check:guides` |
| Core 的 Vitest 用例及跨模块依赖 | `pnpm --filter @agentmux/core typecheck:test` |
| Desktop 测试配置中的 TypeScript 文件及依赖 | `pnpm --filter @agentmux/desktop typecheck:test` |
| Fast 与 Native | `pnpm test` |
| 工作区类型、Fast、Native 与其余工作区包构建 | `pnpm check` |
| 真实 Codex 生命周期 | 先按[隔离与清理指南](../guides/real-codex-private-lifecycle-test.md)准备独立 seed，再运行 `CODEX_HOME="$private_seed" pnpm test:real-codex` |

单独检查测试前先运行 `pnpm build:test-dependencies`。Core 的 `typecheck` 同时检查 NodeNext 发布边界和[跨模块用例](../../tsconfig.core-tests.json)。Desktop 的 `typecheck` 只带定向 Activity 用例，核对其余用例要单独运行 `typecheck:test`。[分批检查](../../scripts/typecheck-tests.mjs)每批读取同一个完整类型图。批间输入变化或编译中断时，本次结果不完整。

组合执行 `pnpm test` 或 `pnpm check` 时，Fast 与 Native 共用一次依赖构建。`pnpm check` 用同一份产物验证类型和测试，完成后构建其余工作区包。单独运行 Fast 或 Native 时，各自仍准备所需依赖。

独立 `node:test` 套件使用 `*.node-test.mjs`，用所属 Node 命令验证。根 Vitest 只收集注册给 Vitest 的套件。执行前核对[隔离与清理](#隔离与清理)，按实际运行、跳过和失败项目分别报告。

对话连续阅读的 Electron 验证、配对与交付判据见[连续阅读的配对验证](#连续阅读的配对验证)。

### 跨设备执行

按原测试目标授权选择入口。物理双机场景只从隔离项目触发故障，安装回执须绑定原目标。一个方向的结果不能证明反向也成立。

| 路径 | 入口和证据范围 |
| --- | --- |
| 跨设备逻辑 | [本机验证](../../packages/core/scripts/verify-cross-host-execution.mjs) `node packages/core/scripts/verify-cross-host-execution.mjs --mutations` 编译 Core，运行变异、公共 CLI／RPC 与原生工具样例。 |
| 双向 Reader | [双机验证](../../packages/core/scripts/verify-cross-host-execution-remote.mjs) `node packages/core/scripts/verify-cross-host-execution-remote.mjs --receipt "$receipt"` 消费同一已安装候选，核对两个方向的 Reader Gap、性能和 Desktop 重启。见[验收汇合](../../packages/core/scripts/fixtures/cross-host-execution-complete.mjs)。 |
| 项目侧 Native 更换 | 双机入口加 `--mode executor-recovery --direction remote-agent`，核对原 Agent 和 frontend 的 Run、PID、旧工具效果及新连接的真实文件回包。只覆盖项目在协调器本机、原 frontend 能接受新 Provider 连接的情形。 |

Claude 原工具连接的项目恢复使用[专项验证](../../packages/core/scripts/verify-project-execution-recovery.mjs)。先用 `node packages/core/scripts/verify-project-execution-recovery.mjs --mutations` 验证对应变异。对同一已编译候选加 `--native` 运行真实 Claude 和私有 Core／ctxmux，核对原 Run、原前端连接、待答写入的显式未确认回执与恢复后的真实文件结果。加 `--physical "$installation"` 验证实际双机故障，覆盖项目在协调器本机、Agent 在远端的方向。

### 隔离与清理

**只操作本次验证持有的进程组、临时目录与 Runtime。** 不影响正式应用、用户 Agent 和数据。一轮 Electron 尚未完成回收时，不启动下一轮。

#### 启动前锁定范围

- **Native。** Fast 与 Native 分开归因。Native 夹具使用独立 runtime／state、真实随包 `ctxmuxd` 和 PTY，Mock 不能代验。夹具的 synthetic uid 等实现不决定产品能否 override，路径策略见 [runtime-paths.ts](../../packages/core/src/runtime-paths.ts)。
- **Desktop Main。** 在动态加载生产模块之前，设置并核对 Electron 的 `home`、`appData`、`userData` 和 `sessionData`，避免模块顶层提前固定用户目录。仅覆盖 `HOME` 或读取 `os.homedir()` 不足。清除或显式替换继承的 Agent 身份、Hook、端点与队列上下文。
- **打包启动烟测。** [package-smoke-context.mjs](../../apps/desktop/scripts/package-smoke-context.mjs) 只保留系统搜索路径、语言和时区，替换私有 HOME、shell 配置目录、Store、消息队列与 Runtime／state，不继承执行检查的 Agent 凭据。

启动后复核实际 Store、scratch、Notes、Mote 与 connector 的目录。初始工作区只决定启动落点，不能持续覆盖用户或探针的 Workspace 切换。发现隔离缺口时保留原回执和未知副作用，修正后的新夹具不能证明旧运行未触达用户数据。

#### 收尾与失败保全

初始化超时后，异步代码仍可能继续创建 Host 或写入文件。取得资源时就登记释放动作，夹具初始化成功后再把清理责任交给调用方。下一条用例重置模块前，等待上一条的初始化和清理结束。[Goal 计划验收](../../apps/desktop/test/goal-plan-discovery-product.test.tsx)在收集阶段加载首例使用的模块，每例独立创建用户文档和 Host。

1. **结束在途工作。** 阅读测试取消订阅后，Core 可能仍在复核原 Session 或等待读写队列。关闭桥接并等待结束，再核对原始数据。用受控在途读取验证删除顺序和目录未被重建。
2. **确认归属和真实退出。** 按原依赖顺序尝试每项登记的清理。即使验证失败、超时或中断，也须在报告结束前确认 Electron、文件 observer、测试 Runtime 已回收。超时日志不能证明进程已退出。观察失败须报告，不能记零残留。
3. **保留失败证据。** 打包启动烟测失败时，先将私有 Desktop stdout／stderr、Host 日志与收尾回执保存在仓库本机状态目录。每份日志最多保留末尾 1 MiB，标明完整、截断、读取期间变化或缺失。保存失败则保留原暂存位置，不宣称清理完成。该证据不证明启动成功，也不授权清理原 App、Run 或用户日志。
4. **释放临时资源。** 确认依赖进程退出后再删对应临时目录和临时包。一步失败仍须继续独立的释放、Mock 与环境恢复，汇总主错误及所有收尾错误。失败变异的补救只操作其准确私有资源，补救成功不能代签被测收尾路径。

## 模块质量门禁

每个由 `pnpm-workspace.yaml` 发现的模块在根目录维护 `quality-gate.json`。`checks` 以稳定名称指向相对仓库根的真实测试或验证脚本，可以是跨模块的实际消费者。

分别判断 `coverage` 中的 `performance`、`fluency`、`disk` 和 `memory`。

- 适用且有检查，列出检查名。不适用，写明 `notApplicable` 的理由。
- 已有适用维度缺测试，写明 `gap` 与缺失证据，按[评审严重度与未完成项](#评审严重度与未完成项)判定发布影响。新增或改动的高风险能力须补足相应验收。
- 只要会落盘，就按[状态保存与历史读取](#状态保存与历史读取)验证写入和留存。沿 `coverage.disk` 登记原检查。只读调用方可以引用实际写入方的同一入口。

1. 每轮先按[定向成本测试](#定向成本测试)写清受影响的场景、负载、成本判据与命令。复核涉及的模块，包括共用入口改变的所有引用模块。
2. 在最终验收前，即使沿用检查，也逐个运行 `pnpm verify:quality-gates --update <模块目录>` 刷新清单。
3. 运行 `pnpm verify:quality-gates` 统一校验，提交更新的清单。校验只检查清单、引用文件和 `revision`，不能代替具名用例的实际执行。

检查会读取工作树，含未暂存改动及未忽略的新文件。并行写入影响模块或共享入口时，在包含本次依赖的隔离候选刷新和校验。不要把他人的改动写进本次指纹，也不要在验证中改写已锁定的候选。

本机与 Verify CI 共用[清单校验脚本](../../scripts/verify-quality-gates.mjs)。指纹取决于模块文件的 Git 内容身份、直接引用的入口、验收维度、基准声明和运行配置。

- 模块根 README、模块内 `docs/` 的说明性 Markdown 和 [Core 指南导航](../../packages/core/guides/README.md#maintaining-system-guides)走文档验收。
- 其他目录的嵌套 README、生成指南的正文和 `.amux.prompt.md` 仍计入指纹。构建产物按 Git 忽略规则处理。

稀疏检出时，未展开的普通文件按当前工作树索引里的 `skip-worktree` 记录核对。实际删除或被目录替换的文件不能沿用原记录。`--update` 只写已检出的清单。具名验证的实际执行、收集非空、缺口是否可接受，以及结果对应的候选版本，继续由原验证和回执负责。

### 系统回归基准与案例回流

这里的 kernel 指可以给定输入、独立核对结果与成本的领域算法。可以是原模块里的一个函数。先写出固定操作和放大项，再选择能推翻设计的场景。

| 要回答的问题 | 原模块提供的证据 |
| --- | --- |
| 结果还对吗 | 原身份、顺序、内容和回执等领域不变量。至少一个正常输入和一个最容易误判的反例。 |
| 工作量随什么增长 | 固定有用工作、放大无关数据，在算法与实际消费者上核对完成量、读取、分配或写入。时延和峰值另记候选、机器、负载和分布。 |
| 遇到故障能恢复吗 | 按风险组合并发、乱序、重复、资源不足或中断，验证故障隔离、恢复后的原结果及残留成本。用旧行为或变异证明断言能抓到退化。 |

每个现场性能或可靠性问题都沿原模块回流。先把触发条件缩成可公开复现的输入，去掉用户内容和本机信息。同一机制的变体追加到已有用例。修复前证明能复现，修复后核对原结果和代价，保留实际调用链。可靠性案例还要观察有意义的数量，例如重复次数、漏项数、重试工作量或恢复后残留量。没有可信量尺时先保留行为验证，明确缺什么、由谁补和复验条件，不能填零。复盘用模块与检查名指向基准，不复制基准清单。每项修复还须给出[可复核的结果与依据](../guides/incident-writing.md#8-验证)。

各模块在自己的 `quality-gate.json` 声明基准。系统从同一份清单汇总验证、基准与缺口。登记不会自动证明通过。日常只跑受影响的检查，跨模块共用真实消费者；全量和装机对照按风险安排。发布影响仍按[评审严重度与未完成项](#评审严重度与未完成项)判断。

**登记与复测**

- `pnpm --silent benchmark:list` 输出 JSON。按模块查 `checks`、四个维度的覆盖与缺口、可统一运行的 `ids` 和尚未接入的模块。已有 `benchmark:*` 专项命令单列在各模块的 `benchmarkScripts`，仍按各自的场景和环境运行。
- `pnpm --silent benchmark:run packages/conversation:reading-cost` 按 `模块目录:检查名` 复测，多个名称用空格隔开。`pnpm --silent benchmark:run all` 逐一运行已登记的测量。输出附带起始提交、平台、Node 版本、模块指纹和各样本读数。`reviewed` 仅表示清单指纹吻合，跨模块的依赖版本、装机身份和机器条件仍需单独核对。
- 跨模块链路用同一个真实消费者文件。基准由一处声明，参与模块在自己的 `checks` 和相应覆盖维度引用该文件，可用不同检查名。以文件路径关联，名称相同而文件不同的检查不合并。`benchmark:list` 的 `shared` 列出这些关系。变更上游实现时也要运行相关消费者，检查真实装配、原操作结果、对抗场景和成本。避免用预热连接或直接传入的查询结果代替待测步骤。
- `pnpm test:shared` 构建依赖后运行所有共享基准，纳入 `pnpm test:nightly`。已有对应构建可用 `pnpm --silent benchmark:run shared`。报告记录各参与模块指纹和每个基准的读数。无共享项、参与模块未复核、缺少样本或用例跳过均失败。该命令只覆盖已登记的共享关系，新增跨层调用时要核对 `shared` 的实际参与方。
- [渠道回复长尾](../casestudy/feishu-silent-after-host-update.md)用 `pnpm --silent benchmark:run packages/core:channel-query-cost packages/connectors:independent-identity-sources packages/connectors:main-reply-isolation packages/connectors:mote-reply-wait` 复测逐响应计时、重复调用、身份读取、已绑定 Main 的输入成本和回执等待成本。已命中首选且配置备用项的热路径分别统计首次提交前的文件和 Session 查询、首次写入内核前的持久元数据读取。另在[原生输入](../../packages/core/test/native-conversation-input.test.ts)统计发给 Provider 前的读取，核对同一输入重试无第二次派发。对[输入恢复](../../packages/core/test/session-input-recovery.test.ts)在原 Store 注入读失败，验证后继 Run、原地重试和停止。
- 在同一输入锁内阻塞 Run 查询，验证原回执点查可并行且派发仍须等两项都通过。用本地断线分别覆盖受理前、已外发但丢回执、连续失联和原连接明确拒绝，核对同一操作及平台正文次数。用 `packages/core:response-timing-wire` 走编译 CLI 和原生日志索引，验证重试子集、旧版字段及隐私边界。

- 新案例在拥有该验证的模块中复用 `checks` 的名字。在 `benchmarks` 对应键写明固定负载 `scenario`、要守住的结果 `invariant`、对抗条件 `adversary`、仓库相对路径的 Vitest 配置 `config` 和 `samples`（样本名到必需数值字段名的映射）。同一入口被多个模块引用时，只由一处登记测量。
- 用例通过真实调用取得指标，连同输入规模写入 `task.meta.benchmark[样本名]`。单位写进字段名。正确性和成本预算仍由原测试断言。整份测试通过、文件匹配且每个样本恰好出现一次、必需指标齐全且为有限数时才返回读数。某项失败保留失败原因，继续跑独立项，命令最终以非零退出。

## Shell 与 Desktop 的验证义务

按受影响的调用路径选择下列验证。表中是待证明行为，测试存在或过去通过均不能代签。原 Shell checkpoint 记录绑定 ctxmux commit `073e206407ce28331aa882c2c80e9354cfe2879a`、tree `3ddf0706c35517c0dd6bdf4d4f7fa251d88c0e0a`、protocol 13。当前版本另核随包 manifest。

[制品与加载](#制品与加载) · [Run 与附件](#run-与附件) · [Agent 身份与输入](#agent-身份与输入) · [终端与响应](#终端与响应) · [工作面与文件](#工作面与文件) · [控制与服务入口](#控制与服务入口)

### 制品与加载

| 不变量 | 实际核对 |
| --- | --- |
| exact artifact identity | manifest 唯一绑定随包 source commit/tree/protocol，build/runtime 复核 size/mode/SHA-256。核对随包产物与核对正在服务的 daemon 是两项事实。 |
| exact endpoint owner | [runtime-paths.ts](../../packages/core/src/runtime-paths.ts) 提供与 artifact 无关的稳定宿主 namespace，endpoint 临时目录与用户目录下的 durable state 分开；升级不能另建 Runtime。已有服务按公开身份、协议与能力核验，业务 dispatch 在实际连接上匹配 expected Runtime identity。owner receipt 缺失只限制清理权限并明确告知，不能阻断兼容服务上的健康 Run。 |
| checkout independence | `package-consumer.integration.test.ts` 在系统临时目录执行 `pnpm pack` 和 offline/no-save npm install；真实 package root 不在 checkout |
| Connector adapter runtime | `node apps/desktop/scripts/verify-connector-adapter-package.mjs --mutations` 消费正式 Main 构建配置、原依赖组装与默认适配器，在无工作区依赖兜底的包布局验证延迟加载。预先取消的登录初始化须零网络返回；撤掉 SDK 交付接线须产生真实加载失败。该检查不代签扫码授权、应用创建或安装成功。 |
| Renderer dependency singleton | `node apps/desktop/scripts/verify-renderer-react-singleton.mjs` 加载三个生产 Vite 配置，以同字节的不同物理依赖根覆盖绝对 alias 和外链组件；真实菜单、对话框及回调须可用。移除生产 dedupe 须复现 Radix 的空 Hook dispatcher；单独测试解析配置、版本相等、加载失败或超时不能代签这条行为。 |
| Renderer 按需启动 | `pnpm exec vitest run --config apps/desktop/test/vitest.workbench-chrome-cost.config.mts renderer-startup-graph.test.ts` 从主 Renderer 入口追踪真实静态链。按需界面不能同时经另一条静态路径进入启动图；失败报告给出动态请求点与静态路径。关键入口另核对整条动态边被换成静态边的回归。界面呈现、焦点和原资源可用性由实际消费者测试核对。 |

### Run 与附件

| 不变量 | 实际核对 |
| --- | --- |
| one Run identity | 公共 `AgentMuxRunRef` 只有 CtxMux `runId`；重连后 RunId 与 PID 均不变 |
| ordered byte replay | fixture 拆分一个四字节 emoji 的两次 write；Client 不产生 replacement character；从 byte 7 interior cursor 重连后得到连续 suffix |
| recoverable Input | 公共 Input operation 保留 owner instance、operation id、expected byte 和 exact data；丢弃首次 receipt 并换 Client 重试后恢复同一 applied range，真实 PTY 只观察到一次输入 |
| Attachment lifecycle | 第一个 Client dispose 后 Run 继续，第二个 Client attach 同一 Run；detach/dispose 不 stop |
| Resize | public resize 到 `101x37`，真实 PTY 子进程从 TTY 读回并输出同一尺寸 |
| Interrupt | public `SIGINT` 经 CtxMux portable Interrupt；fixture 观察信号后继续 running |
| complete Stop | 忽略 HUP/TERM 的 root + child fixture 经 public Stop 后全部 PID 消失 |
| Remote boundary | `connectSshAgentMux` 组合系统 SSH 和唯一 Hosted SDK，连接远端已有 Core owner；真实远端 Provider、权限、原 Session／Run 恢复和原活跃终端阅读分别取得同源证据。此边界不宣称 ctxmux 独立 Remote Runtime 已交付。 |
| no second runtime | packed file list 和源码审计不得保留第二份 daemon、wire、journal 或 `node-pty` owner；公开可执行入口由 [Core package 的 bin](../../packages/core/package.json) 定义，随包 `ctxmux`/`ctxmuxd` 不是第二份实现。 |

### Agent 身份与输入

| 不变量 | 实际核对 |
| --- | --- |
| Agent identity resolver | AgentMux id、Provider + native id、ACP handle 与 exact RunRef 唯一解析；unknown/conflict/retired 失败关闭 |
| cross-process lifecycle | 两个真实 Node 进程竞争 Create/Resume，只允许一个 File Store reservation/CAS commit；Owner crash 按 CtxMux Run spec operation id 回收 orphan |
| natural terminal retire | public CtxMux status 证明 Run 已 terminal 后只退休语义绑定，不伪造 Stop 成功 |
| Codex terminal handshake | fake + real Codex 发出 terminal query；Core 只回复 flags 0 并持久化可恢复 Input receipt |
| Prompt readiness epoch | 用原 Run 的 continuation、ordered bytes 与 Resize 检验[屏幕观察](../../packages/core/src/screen-evidence.ts)可报告的渲染位置，并以 epoch/CAS 验证过期帧不能更新投递记录。Gap、checkpoint 或观察不可用时保持未知，保留健康终端。输入资格归[输入环境合同](../design/behavior/agent-capabilities-and-messaging.md#输入环境判定与复用边界)。 |
| Prompt crash recovery | 分别检查人工当前终端、原生输入和含准备阶段的冻结计划。按确定性 operation ID 核对各阶段的已写字节和回执；在重启、历史同文、丢失 ACK 后均只续接原操作。对冻结中断覆盖两种反例：画面空闲但缺原生编辑区事实时保留原输入；画面布局变化而原生来源、回合和编辑区仍被确认时只继续尚未执行的阶段。 |
| typed Agent interaction | Core 核对原 Session、Run、请求和选项。拒绝错目标、不完整或冲突的回答。同一操作查询原回执不能再次派发。按[原请求与输入回执](../design/behavior/agent-capabilities-and-messaging.md#原请求与输入回执)分别验证通道写入、退出待答与原生完成。 |

用两种相反的请求证明回答资格。可回传的原权限 Hook、ACP 或原生 RPC 请求须核准回答者和原通道。只有终端观察的请求应拒绝首次结构化回答，断言零写入且保留原请求和健康 `writeAgent` 输入。已有 PTY 回答只核对原操作与原字节范围。部分写入、结果未知或仅共享游标推进时不重发、不代签批准。

待答期间普通 Prompt 不能冒充回答。另验[独立原生队列](../design/behavior/agent-capabilities-and-messaging.md#steer-与-provider-输入能力)已获准确资格时的新人工消息，不能把排队成功当成旧请求已经结束。

### 终端与响应

| 不变量 | 实际核对 |
| --- | --- |
| terminal color capability | packed consumer 在父环境显式设置 `NO_COLOR=1`，真实 daemon/PTY child 仍观察到 `TERM=xterm-256color`、`COLORTERM=truecolor` 且 `NO_COLOR` 不存在 |
| Terminal appearance query | Desktop Main 在 Renderer 未 attach 时识别完整及跨 chunk OSC 10/11 query，等待 Core 发布 ready Agent Session 后才经 Core → CtxMux Input 回复当前 shared palette，不能与 Core Terminal handshake 竞争 Input cursor；Renderer replay handler 消费旧 query 而不重复注入 |
| Terminal/Explorer interaction | Fast suite 固定纯黑 Graphite 工作面、完整 ANSI 色槽、OSC parser、历史 Run 只读 fit、平台路径、Workspace Root reveal 边界、Move plan 与 Store action；Desktop 文件交互验证真实 PointerSensor/drop、Radix `Move This Item to`、`Shift+F10`、invalid drop、500ms hover expand/cancel cleanup、Workspace 回访和 Workbench DnD overlay 隔离；Production build 证明 Search/WebLinks/WebGL/Context Menu 可打包 |
| 终端输出和拖动 | Fast 核对 raw `terminal-output` 绕过全局 Zustand 投影。单个 ACK 在途时折叠至最新游标。Split 拖动只提交一次最终 ratio，viewport owner 在拖动中不做 fit／resize，释放时只同步最终 grid。验证真实像素门控、latest-wins PTY Resize 和 View dispose 丢弃排队 Resize。 |
| 停止、共享与慢启动 | Stop 未获回执时原窗口仍可读，确认停止后旧 lease 的 Resize 被拒绝。同 Run 两窗口各有原 Attachment 和各自游标的历史。慢启动在 attach 后、首段输出前显示启动中。首段 Replay 或 Live 输出到达后立即显示真实 TUI，失败或退出不伪装成启动中。 |
| ordered Input under concurrency | 双 Client 交错写入仍各自取得准确范围；前一条回执延迟时，后一条 raw 输入已实际被接纳且字节有序；突发输入经过真实窗口后完整到达；授权准备乱序、Run 替换、语义输入交错、观察 detach 或失败、部分写与断连，都不换目标、不丢字节、不自动重放未知输入。链路见 [Terminal Runtime《输入顺序与等待成本》](../architecture/terminal-runtime.md#12-输入顺序与等待成本)。没有实际交互或尚未更新的实例不能证明流畅度已改善。 |
| Agent 用量采集 | 对声明 usage 能力的 Provider，Hook 只在原收尾事件读一次自家 transcript 尾部，不新增轮询。核对 `agent-usage-transcript.test.ts`、`agent-usage-capability.test.ts` 与 catalog 到 Hook 的 `agent-usage-env-injection.test.ts`。 |
| Agent 用量显示 | 按[状态栏](../design/behavior/settings-and-observation.md#状态栏)核对 `agent-usage-display.test.ts` 和 `agent-roster.test.ts`。区分已有用量、已声明但尚无样本、无上报能力。缺值不补 0，真实零值按原报告显示，用量只落在所属 Agent 的名册行。 |
| Agent exact-Run control | Native package consumer 在 provider-native Resume 后用旧 Run 调用 resize/stop，证明 `STALE_AGENT_SESSION` 发生前没有改变 rebound Run 的 runId、grid 或运行态；合法 exact Run resize 仍成功 |
| Desktop input response | 用[装机输入与可读帧](#装机输入与可读帧)分开验收后台实际进展、原输入回显、页面正文与编辑就绪。常态装机回归运行 Desktop 的 `benchmark:terminal-screen`，按场核对原按键、WindowServer 显示时间、前台覆盖和清理。 |
| 隐藏终端协议与续读 | 在历史选区隐藏原 Region。让同一 PTY 依次发出由 Renderer 和 Native 负责的查询，按原输出区间、Native 应答账本和已应用输入核对每条恰好回复一次。分列逻辑批次、xterm 实际写入和字节、解析、绘制与回复。隐藏时零绘制，Native 负责的查询允许延后呈现。切回核对原 Run、进程、读位与选区，再用滚轮读到两条原回复并核对键入回显。另验实例释放后的冷接回。 |

### 工作面与文件

验证[项目原工作面](../design/behavior/project-workspaces.md#从项目回到原工作面)时，跨过实际模块边界观察结果。

| 起点 | 必要对照与终点 |
| --- | --- |
| 持久图与共享话题 | 原描述正确、工作区冲突、目录冲突。只改布局后冷读原描述及归属。对照通用保存、共享展示与显式转移，核对其他绑定 |
| 置顶工作树或空话题 | 从实际入口切到 Focus 或使用新标签快捷键，核对物化后分区、派发目录、工具上下文和草稿。目标失联、重试和新输入不串用 |
| 启动、重连与首页 | 从成员快照进入，覆盖无视图候选、展示别名、同名跨 Host、同 Run 退出、准确后继和无关换代。核对操作次数、工作面、原身份与重启读回 |
| 活动与导航 | 比较 Core、Focus 与首页的未知、过期和新鲜活动。同目录不同话题互不借用。固定参与者增加无关事件，记录派生与重绘。对照搜索显示顺序、键盘实际目标、迟到配置与窄窗当前页 |

| 不变量 | 实际核对 |
| --- | --- |
| Workbench presentation persistence | [workbench-persistence.ts](../../apps/desktop/src/renderer/src/lib/workbench-persistence.ts) 保存 Tab Group、Region 树、焦点与持久内容描述（Agent、Terminal、File、GitDiff、Launcher、Browser），不保存活 WebContents 或复制 Run／PTY／状态。 |
| 工作面重建 | 启动先恢复原工作面。空 snapshot、探测失败或 lease 未释放不能删除投影。健康 Run 自动接回。确认原 Run 结束或丢失后，按[冷启动按需恢复](../design/behavior/session-recovery.md#冷启动按需恢复p0-末位)判断原 Session 能否续接。未被保存的 Runtime Session 不自动补 Tab，也不因未认领推断应杀掉健康 Run。 |
| View 关闭计划 | Fast 冻结各 Surface owner 的计划。验证 Browser／Session 清理独立并发、部分成功只保留失败 owner、重试或重复关闭不重复清理、共享 Session 的唯一 Stop 责任。另核[关闭最后一个 View](../design/behavior/session-recovery.md#关闭最后一个-view)的停止与保留选择。 |
| View 关闭竞争 | 覆盖关闭期间 View／Session 接纳、owner 事件早于回执的幂等收敛和 Recover／Refresh 的准确 Run 代次检查。旧 Stop 回执不能删除新 Run。Recover owner 丢失后，清理失败须留下可发现的 View。Renderer 不建第二份 Stop 账本、tail 或回退路径。 |
| Native Browser geometry | Fast suite 证明 DOM CSS bounds 会按当前 Renderer `webFrame` Zoom Factor 换算为 BrowserWindow DIP；100%、放大和缩小界面后原生网页仍贴合自己的 Region。窗口/侧栏交互缩放期间 Browser 不冻结旧 viewport，而是在最多一个 IPC 在途的前提下持续跟随，积压值只保留最新尺寸；瞬时零尺寸转为隐藏，Browser 已关闭后的迟到 bounds 幂等忽略而不弹全局错误 |
| Terminal Replay Gap recovery | 分别验证公开 continuation 可恢复当前画面、缺失历史如实提示，以及原始后缀不冒充完整屏幕。确需重绘的 Running Run 只经唯一 viewport owner 请求；Historical Run 与拖拽期间不写 PTY。重绘只能恢复当前画面，不能补回淘汰的 scrollback，也不能替代活跃会话连续向上阅读验收。 |
| Workspace Agent discovery | Fast suite 证明二级菜单只保留 Files、Agents、Browser；Agents 从现有 Session Snapshot 过滤当前 Workspace 的 Agent，复用 Board 状态分组和 `selectSession` 重开 View，不包含 Raw Terminal 或第二份 Session Registry |
| Workspace revision save | Owner tests 注入临时写入和替换故障并锁定原字节；Store tests 覆盖每文件串行、generation、close/reopen epoch、clean/dirty invalidation、Reload/Overwrite、删除与 read error；Desktop 文件交互验证真实 Renderer → preload → IPC → `WorkspaceFiles`。 |
| Workspace atomic move | 按[移动与跨工作区竞争](#移动与跨工作区竞争)分别核对磁盘对象、状态投影、实际手势和安装副本。 |

### 控制与服务入口

| 不变量 | 实际核对 |
| --- | --- |
| Hook acceptance/drain | Hook command 的 receipt id 跨重试稳定；bound ingress 仅在 owner persistence 成功后 `204`，失败以非 2xx 触发同 receipt 重试；Server shutdown 排空已接受事件 |
| Desktop Control owner | Fast suite 对真实 Renderer Store 验证 caller identity、Tab/Region 投影、四向 split、精确 focus、三类 typed open、send 唯一性、arrange 和 owner-loss rollback；bridge 测试证明跨 Electron world 只传普通 request/response/cancellation，所有布局 mutation 继续通过同一个 workbench reducer，ctxmux 只接收最终 viewport size |
| Packed Control CLI | checkout-external packed consumer 从 injected `PATH` 执行同版本 `amux`，通过一个版本化 endpoint 验证 `inspect/list/open/send/focus/arrange/output/interrupt/resume/stop`、稳定 JSON receipt、literal `--help` payload、UTF-8 分片和 peer early-close；Core endpoint 测试另锁定 protocol mismatch、closed target、typed candidates 与 owner unavailable error |
| Agent-owned CLI discovery | fake Codex 复核 `AGENTMUX_ENV`、权威 `AGENTMUX_CLI` 与 Agent Session identity；Fast suite 固定逐级帮助、typed flags、子命令成功语义和 `--skill` 的 fail-closed Control 边界；Desktop package smoke 在 `PATH=/usr/bin:/bin` 下证明 launcher 使用 `.app` 自带 Node runtime |
| Managed Agent 启动指南 | Core 验证开启、关闭、原任务与空任务的组装；Desktop 使用 [config-store.ts](../../apps/desktop/src/main/config-store.ts) 的当前 Executor 模型与默认配置，RuntimeController 把同一 Executor 交给 Core。历史 Config/Profile 版本不能充当现行合同。 |
| Darwin endpoint bound | 默认 Unix endpoint 按 runtime-paths.ts 的稳定短 namespace 构造，并与 durable state 分离；绝对路径 override 仍需验证平台 socket 长度边界。Native package/LaunchServices oracle 使用真实随包 ctxmuxd。 |
| bounded Consumer publication | 公共类型表达同步 callback 合同；运行时违规消费者获得可观察诊断与恢复入口，异常或永久 pending Promise 不阻断其他消费者和生命周期，永久 pending Promise 不保留 Client/Publisher。正常消费者不因无关观察者增加而失去事件；不建立隐式无界队列，也不在“忙碌期”静默漏掉仍注册 listener 的 lifecycle/permission 事件。需要异步处理的 Consumer 在同步 callback 内复制到自己的有界队列；需要无损字节流则使用独立 Attachment/Replay |
| bounded Hook/ACP ingress | 在途队列与 body 边界按真实内存、协议和处理成本验证；背压明确区分未受理与已受理但回执未知，排队时间纳入 sender 等待与重试验证，重试保原 receipt 且不重复提交。stable binding identity 与随机 bearer 分离，公共 Session/View 不含二者；bound callback 接受 AbortSignal，旧 owner 真正 settle 后同 token 才恢复 admission，其他 binding 不受牵连；取消只作用于本次排队或执行中的 Store write，不能中止同 Agent Session 的前序 lifecycle/readiness 持久化；close/stop 排空已接收 delivery |
| daemon activation ownership | readiness 与 public handshake 确认服务，按准确 Runtime 身份与 artifact 寻址的 owner receipt（[`ctxmuxOwnerReceiptPath`](../../packages/core/src/runtime-paths.ts)）记录启动归属。[CtxmuxRunAdapter](../../packages/core/src/ctxmux-run-adapter.ts) 中 receipt 保存失败不能终止兼容 daemon 或其健康 Run；归属不明应告知并限制清理。测试隔离进程的 cleanup 须证明精确 owner，不得外推为对用户 daemon 的强杀授权。 |

打包消费者的入口见[打包消费者集成测试](../../packages/core/test/package-consumer.integration.test.ts)和[仓库外消费者](../../packages/core/test/fixtures/packed-consumer.mjs)。

### 装机输入与可读帧

1. **形成真实负载。** [打包装机探针](../../apps/desktop/scripts/verify-terminal-product-response.mjs) 接受 App bundle 和回执文件，按空载、持续后台 PTY、四个独立客户端经公共 RPC 并发读取 Provider 历史分页运行。传入同机 Codex 可执行文件时，后台 PTY 场同时经真实 Provider 流式响应。仅探针的私有执行器关闭可选 Hook，避免原生审批阻塞此负载。此场不验证 Hook 审批或回调。[负载判据](../../apps/desktop/scripts/verify-terminal-product-response.node-test.mjs)只统计首键完成后、末键发出前的进展。终端核对原 Run 和进程的输出增量，聊天还需在两次采样之间实际刷出流式片段，历史读取则逐个核对客户端收到的分页和原始记录增量，游标不得停在原页。
2. **首开与重访。** 在持续 PTY 输出下，首轮点击 Space Tab、Focus 卡片前不预读回复。流式服务写完不证明原回复已可读。首轮结束后通过原 Host 的 `agent.history` 分别核对采集记录与原生记录，单列查询耗时及缺测，再反序重访 Focus、Space。重访用已核对的原回复身份验证可见内容。两轮保持同一 Session、Run、进程、Region 和未提交草稿。
3. **区分预览和正文。** 分别记录首个可见回复片段、折叠预览、正文和编辑器可用的帧。若首轮 Focus 或重访先出现预览，正文在按下鼠标前自行可读时计入导航耗时。仍需展开时，另测在原控件点击到正文可读，标明重访前的展开操作，导航到正文的时间保留缺测。鼠标按下后未命中原按钮，后到的正文或诊断用的键盘展开都不能抵销这次失败。
4. **区分输入和绘制。** 可信按键到输入事件和到草稿更新帧分别记录。导航点击到首键更新含脚本操作时间，跨包对照保持入口顺序。对同一准确 App、隔离 profile 和原 Run，终端分别记录真实 Chromium 键入到 PTY 回显、xterm 解析和对应行绘制回调、首次匹配像素的被动采集回调。[回显探针测试](../../apps/desktop/scripts/verify-terminal-product-response.node-test.mjs)随快速验证运行。向上阅读时，只有绘制范围包含回显在当前视口中的行，才记为绘制。历史重绘和解析成功都不能代替可见回显。跨进程时钟给出区间，缺测保留。报告各场成功分母、回显及采集回调 p50/p95/p99、后台实际进展、Renderer 忙时与慢帧。
5. **核对连续性。** 核对已应用输入与连续原字节，以及滚轮到达原历史读位后后台 PTY 仍推进、切回原 Run 保留读位。各场按原失败阶段报告。导航超时在清理前保留该次已观察到的点击、可编辑、正文、按键和草稿帧时点，未观察到的阶段留空。单独报告失败次数，不能把部分时点当成完整打开。绘制与像素回调都不能代替系统显示时刻。

**追查回显等待。** 同一键在 Renderer 的 xterm 数据事件、[原 PTY 子进程](../../apps/desktop/scripts/fixtures/terminal-product-response/pty.mjs)收字节和调用写入、Main 的 SDK 收齐原始回显处分别计时。按 Run、进程和原字节顺序匹配。同场每个读入时刻不早于派发，每个调用写入时刻不晚于 SDK 收齐。取各键给出的时钟偏移交集，空集不归因。写调用本身可能与传输重叠。跨钟区间跨过零时无法判定先后。

**追查缺键。** 在每组原按键范围内记录 `keyEvents`，对照可信的 `keypress`、`beforeinput`、`input`、原 textarea 焦点、xterm 的 `onKey` 和 `onData`。同字符同类事件保留首次观察和计数。用 `terminalFocusChanges` 检查组字和焦点变化。窗口仍在前台时，按键也可能到达另一个元素。某个事件缺测只能缩小排查范围，不能据此认定没有派发。结合已应用字节、连续原回显与后续字符核对，禁止重发来补齐分母。

**常态装机屏幕回归。** 终端输入、调度、渲染和后台争用的装机验收，在已解锁、有录屏权限及 Swift 编译器的 Mac 上，对指定签名包运行下列专项基准。先准备 Host 构建产物，两个参数用绝对路径，回执路径须未占用。该验证会激活隔离窗口，保持其在前台直至退出。可在 `pnpm --silent benchmark:list` 的 Desktop `benchmarkScripts` 查到。快速测试覆盖判据，装机结果须出自真实窗口。

```sh
pnpm --filter @agentmux/desktop benchmark:terminal-screen "$APP_BUNDLE" "$RECEIPT_JSON"
```

逐场核对 20 个原按键和顺序。以之前各场显示上界 p95 约 27–32 ms、最慢约 36 ms 为参照，本机回归预算取[各场上界 p95 ≤ 50 ms、p99 ≤ 100 ms](../../apps/desktop/scripts/fixtures/terminal-product-response/window-server.mjs)。20 键的 p99 即最慢一键，保留首键。超限以 `window-server-latency` 失败，列出超限的键。若从派发到首次匹配之间没有可确认的有效帧，另列这些键，不能仅凭该读数判定画面持续卡顿。缺权限、缺原键、失焦、清理失败和未跑完都不能签通过。检查命令退出状态、`screenBudgetMs`、`foregroundPassed` 和 `cleanup`，失败另列。原 `--foreground --screen` 不加 `--check` 可单独采样，无屏幕观测的环境仍可做其他定向检查。

**普通终端首次输入归属。** 在新进程分别验证创建后接入、接入原 Run 和直接写入原 Run。记录启动与接入耗时、首键到 PTY、写入回执、显示上界、连续键的事件循环空档和索引查询次数。macOS 的原生代次读取器只做可选加速。首次加载期间和加载失败时，仍查原 Store，异步授权后复核归属。用[原通道与跨客户端测试](../../packages/core/test/terminal-input-ownership.test.ts)验证读取器就绪后稳定通道不逐键查库，绑定、撤销或代次变化能立即阻止错投。

**定位首键。** 关闭每组采样和后台负载后，通过原私有 Desktop 的 `system.metrics.watch` [核对输入记录](../../apps/desktop/scripts/fixtures/terminal-product-response/input-trace.mjs)。在同一窗口代次、原 Run 与 daemon 下，用观察者、来源和序号匹配 Renderer、Main、Host，逐键对照子进程实际收字节和首次显示。检查 `inputTrace` 的覆盖数，记录被淘汰、重复、身份不符或序列断裂时保留未知。各阶段可能嵌套，不能依次相加。`hostCallOutsideRecorderMs` 还包括调度、传输和输入记录以外的工作，不能单独当成网络延迟。

**核对系统显示时间。** 每组只读[原窗口标记区域](../../apps/desktop/scripts/fixtures/terminal-product-response/window-server.swift)，不保存像素。以 ScreenCaptureKit 完整帧的 `displayTime` 和[采样前后时钟夹测](../../apps/desktop/scripts/fixtures/terminal-product-response/window-server.mjs)给出派发到首次观测到匹配帧的 `windowServerMsBound`，分场列出上下界的分位数。核对前一有效帧间隔与跳过数。按键检查 `windowServerSampling` 的回调间隔、回调相对显示时间的有符号差值、上一帧处理耗时、空闲帧与其他跳过数。用 `sharedMatches` 标出首次同帧出现的键。回调延迟不能平移显示时间，共帧也不能补造缺失的中间帧。标记仍留在历史时，漏采可能使测量偏晚。该时间不代表面板发光时刻。缺帧、窗口变化、时钟冲突或失焦不能报前台通过。原探针逐键等回显和像素回调，不能外推连续打字吞吐量。

**归因像素采集长尾。** 逐键对照[对应行绘制与首个非空采集回调](../../apps/desktop/scripts/fixtures/terminal-product-response/observers.mjs)。若第一帧就匹配，先查绘制后等帧的时间。若多帧才匹配，再查旧帧和匹配检查的开销。对齐[跨进程时钟和帧间隔](../../apps/desktop/scripts/fixtures/terminal-product-response/response-window.mjs)后，可在独立实例另录 Chromium `gpu.capture`，沿同一订阅检查 `FpsRateLimited`、`Capture` 的触发来源与起止时间。只有采集回调晚，无法判定用户看到的画面停顿了同样久。改变键间隔的对照单列，保留原负载的结果。

### 移动与跨工作区竞争

- **Main。** 在确认目标缺席后、最终系统调用前制造竞争目标，覆盖 no-follow、no-replace 与 typed unsupported。提交后分别替换来源与目标，覆盖移回、两处都缺失、目标父目录或 Workspace Root 换代、修改与读取交错。回执保持 `unknown`，不按路径占用推断对象身份。
- **Store。** 核对保存期间的修改接纳、目标 owner 冲突、未知不改投影。Document／Dirty／Last Active／Tab／Region／Selection／Expanded／changed observed payload 按路径段一次换键。订阅断言核对每次 Rename 恰有一次 Explorer 投影引用变化，A→B→A 为零次。
- **Fast 交互。** 在同一计划中核对同父目录、自身或后代、已加载目标冲突。成功或未知后并发刷新恰好两个父目录，重复目标去重。
- **Desktop。** 指针和菜单只表达单项 Move。非法目标不提交。真实输入驱动 A→B→A 时，多选保留且 Explorer 零投影通知。以提交屏障制造 A 已提交、B 已激活、旧 A 回调才继续的顺序。除一次路径事务通知外，两个父目录加载均因 Workspace 身份或代次不符被拒，B 的 DOM 和缓存不受污染。回 A 后由当前 owner 自行恢复。
- **事件归属。** 按操作与 Workspace 代次归属事件。挂载重建后不以聚合 DOM 计数推断单次修改。一次 Move 只产生一条权威回执，旧代次刷新记为 rejected，已消失 Run 的 Stop 归入幂等终态。
- **安装副本。** 另核对 no-replace helper 身份，文件语义复用上述行为验证。

## Production Desktop Control smoke

**目标场景，尚无实现脚本。** [package-macos.mjs](../../apps/desktop/scripts/package-macos.mjs) 的 LaunchServices 验证（`verifyLaunchServices`）只覆盖 ready receipt 与产品身份、owner receipt 与 socket owner 归属、正常退出及隔离 runtime 清理，不执行下列 CLI 纵切。

目标是在隔离 Runtime 的 `AgentMux.app` 上检查以下完整路径。空间操作见 [Core space 指南](../../packages/core/guides/modules/space.md)和[交互合同](../design/agentmux-desktop-interaction.md)，准确参数用目标版本的 `amux --help space inspect` 和 `amux --help agent open` 核对。

- ready receipt 确认 `packaged: true`；caller Agent Session 由 `.app` 内随包 Core/ctxmux artifact
  创建，packaged Desktop 从同一 Store 建立其唯一 Tab/Region 投影；
- 受管 caller 执行 `amux space inspect --tab self`，读取确切 Region ID，再用
  `amux agent open --executor <executor-id> --region <region-id> --split right`；
  receipt 的 `result.agent` 返回新 Agent Session/Run，`result.to` 返回实际空间地址，
  新 Run 的 public status 为 `running`；
- launch 前后按 [`ctxmuxOwnerReceiptPath`](../../packages/core/src/runtime-paths.ts) 寻址的 owner receipt 中 `daemonInstanceId` 与 exact `ctxmuxd` PID 均不变；同一份受信 Core artifact
  从 checkout 搬到 packaged App 后可以继续使用原 daemon，receipt 中的启动路径只作诊断，不参与身份判断；
- 将随包 source/manifest 身份、正在服务的 Runtime identity/capability 与 cleanup 归属分别核对；
  兼容服务可以继续承载健康 Run，旧启动路径或缺失 owner receipt 不能代替不兼容判据；
- smoke 后通过公开 `amux agent stop --session SID --run RUN --operation-id OP` 分别停止两个测试 Run，每次使用对应的测试身份及独立操作 ID，退出 test Desktop，确认没有隔离 runtime
  进程残留，再删除系统临时目录中的 test-only 子目录。Stop 结果未知时，沿[同一操作只读核对](../../packages/core/guides/modules/agent.md)，不重发停止。

空间方向的非视觉合同由 Desktop Control/Layout 测试对真实 Layout Store/reducer
自动化锁定；上述场景要验证打包后的跨进程调用链 CLI → Desktop → Core → ctxmux，范围不含
多 Desktop、Remote/SSH 或 headless Control Host。

## Agent-first Space CLI 的私有纵切

[空间 CLI 验证](../../apps/desktop/scripts/verify-space-agent-cli.mjs)使用实际 CLI、Control socket、Desktop IPC、Main 的 Git 和配置服务、Renderer Workbench 与公开 Core。运行 `node apps/desktop/scripts/verify-space-agent-cli.mjs <本轮证据目录>` 会创建独立目录、用户配置、Session Store 和 Native Runtime。默认场景依次启动五个独立 Electron 进程，验证跨 Space 新建 worktree、打开首个 Tab 和投递首条任务。随后核对移动到指定 Region、继续发送、丢失回执后的查询与持久恢复，覆盖首份快照为空和仅保存意图就退出两种故障。

验收核对原 Session/Run/PID/native handle/cwd、完整 Tab/Group/Region/焦点、真实终端正文与 Chromium 键入；查询和重复 request 不执行第二次 Git、启动或投递。私有 Provider fixture 不证明上游 CLI 版本；普通 Electron 不代替已安装 App，flush 请求也不宣称 disk ACK。原始回执、变异与独立看图意见保存到本轮 Feature 的 acceptance 证据中。

## POSIX signal 安全语义

Interrupt 使用 CtxMux 在 retained PTY 上的 `TIOCSIG`，由内核在 PTY owner 上执行，不经过 PID lookup gap。Stop 需要遍历完整 POSIX session/process tree；在 macOS 公共 API 上，身份重验与发信号之间仍有无法绝对消除的 PID reuse 窄窗。

ctxmux 只支持本机同一用户的非提权 daemon。每次发信号前重验 Session 身份，保留 zombie leader anchor。核验异常时拒绝本次信号操作。没有可量化的 PID 复用概率或内核级绝对保证，不把 daemon 当作提权或多租户隔离边界。

## 资源与故障证据

本节的代表数值和故障结果是历史观测，适用范围由对应 receipt 的源码、产物、Runtime、机器和场景身份决定；它们不证明当前候选已通过，也不替代本轮热路径的相关消费者成本检查。当前预算与 harness 是执行来源。

### 可靠性历史样本

`test:reliability` 的 `agentmux.t017-reliability.v1` receipt 绑定 AgentMux HEAD、tracked diff 状态、精确 CtxMux commit/protocol/capability 和前后 daemon instance。下列 darwin-arm64 历史数据只说明本次观察范围。

| 阶段 | daemon RSS 约值 | FD |
| --- | --- | --- |
| 基线 | 5 MiB | 19 |
| 16 个 idle Run | 8 MiB | 67 |
| 16 个 live Attachment | 8.4 MiB | 83 |
| 5 MiB 输出，保留 4 MiB Replay | 19 MiB | 未列出 |

斜率约为 179 KiB、2 threads、3 FD/Run，以及 27 KiB、1 FD/Attachment。精确数值随机器采样波动，Gate 比较冻结预算并把每轮原始 JSON 写入日志，不把这组代表值当固定等式。

停止 16 个 Run 后 child、Attachment 和 transient thread 全部归零；daemon 相对基线保留 32 FD，即 2 FD/历史 Run。这不是未追踪泄漏：`reliability-budgets.json` 定义资源限额，版本取自 Core 制品合同。上述样本中，在没有 global Run GC 时，exited Run metadata、retained PTY descriptors 与部分 RSS 是有界历史成本。AgentMux Gate 分别验收 live owner 释放与这项显式保留成本，不能把“历史仍可查询”误写成 Run 已被删除。

### Desktop 资源探针与轻载循环

`test:resources` 由 [measure-desktop-resources.mjs](../../apps/desktop/scripts/measure-desktop-resources.mjs) 驱动 Main 的 [resource-probe.ts](../../apps/desktop/src/main/resource-probe.ts)，报告 schema 为 `agentmux.t001-desktop-resources.v2`，外层脚本以 `T017_DESKTOP_RESOURCE_RECEIPT=` 行输出并附加源码与 ctxmux 身份。

在系统临时目录中使用短路径的测试专属 Runtime。按准确 socket、daemon executable 与完整 argv 确认归属，每次发信号前重验。先证明已 ready、尚无回执的真实测试 daemon 能被准确清理，再运行 Desktop。

轻载场景记录至少 300,000 字节的 xterm 输出、Monaco、Browser 和释放阶段的工作集增量。七轮包含两轮预热与五轮稳态观测。硬检查验证有限读数和资源收敛。

- **终端。** 以实际 ready 的 reusable Terminal 建立 View、Addon、listener、Main Attachment 与 Renderer lease 基线。每个 View 持有一个 Fit Addon。图片和 WebGL 各按实际挂载计数，每个 View 最多各持有一个。此场景不开 Search，基础 Addon 总数等于 View 数加已激活图片数。
- **切换与停止。** Browser 打开后，隐藏终端释放 WebGL。每轮 claim 沿用同一 Run。Stop 核对原 Native 回执后，新的 reusable Terminal 恢复同等 owner。关闭 Browser 后复核资源恢复。
- **编辑器。** Monaco 首次请求前以原加载入口和 registry 缺席确认冷态。实际编辑核对准确 File Tab／Region、Editor、Model、Document 与 watcher。关闭后须读到加载后的真实零计数，加载后缺测单列。

轻载探针按原 Host 和 Run 查询终端进度，每个采样点按 Host 各读一次 Core 成员投影。两条路径均不读取 Agent Timeline。终端明确缺席时继续等待，身份不符或读取结果未知时报告该次观测失败。默认采样不读取调试 DOM。显式开启后，调试只记录工作区和 Tab 结构、文件行状态与有界错误。

### 代表工作面短试

代表工作面短试沿同一资源入口，使用私有实例恢复 430 个 Tab、三个工作区和六个原 Run。核对主窗口实际加载的 Renderer、原终端与后台进展。预热输入获得原 Run 回显后采集 5 秒暖态，再采集 10 秒有界输出、跨工作区切换和回到原终端输入的活动。原轻载资源循环继续核资源释放并记录多轮增长。

每窗在首点和过半后的首点查询每个原 Run，记录请求、返回时刻与输出字节数。两次读取须按序在同窗内完成且原 PID 上的输出有增长。单列并发请求数、返回数和最长耗时。最后一个计分样本后限时核对六个原进程仍在运行，末态不能补证窗内增长。未返回的读取保留未知，不延长观察窗。

用私有 Host 的就绪身份和原连接的 Runtime 身份核对主窗口所见的本地服务实例与构建标识。协议相同不能证明服务相同，实例匹配也不能代替实际加载镜像的校验。

短试每窗沿单调时钟从起点每 200 毫秒采样，包含首尾。只计实际主窗口文档唯一匹配的 Renderer PID、进程创建时间和文档代次，工作集取 Electron 的 `workingSetSize`，单位为 KiB。回执分列应采、实采、有效点、缺失数、最长间隔与采样开销。跳过的时段不能靠补采、重复点或拼接另一轮填满。按[产品预算](../design/behavior/settings-and-observation.md#资源观察诊断与释放)单列已观测超限的阶段，即使同窗有缺口也保留有效点的峰值。

短试回执以 `scope: terminal-short` 标明范围，机器容量另列。覆盖缺失、候选不符或观测到超限时，命令保留回执并以非零退出。短试成功只确认本轮负载和采样链完整、有效点均在限内。正式验收按[主界面双场资源测量](#主界面双场资源测量)在目标容量上单独取证。

默认资源命令运行两个场景。复用当前已构建的 Desktop 单独复测代表场景时，使用 `node apps/desktop/scripts/measure-desktop-resources.mjs --representative-only`。回执标明选中的场景，代表预算和证据要求保持相同。

### 定向成本测试

验证时把无效工作算在决定是否保存或渲染之前。网页用经过传输复制的同值、瞬时和持久变化分别计无关区域读取、空间采集和提交。窗口加载按需样式后，对照局部节点增删和读者挂卸时的样式重算范围。Focus 与 Space 在点击时固定原终端身份，区分原 Run 切换、首次挂载和另一次恢复。事件排队、内容可读、输入开放、回执和可见回显分别核验。

终端并发测试固定前台输入和回显，增加后台读者、跨任务小包、超过单批的突发和慢解析。对照[分段观测](../design/behavior/settings-and-observation.md)与原输出范围，分别核对进入实时队列、合并、写入、解析完成和绘制。用跨包查询、显示切换、读位与退出检验及时性和原字节顺序。实际链路从 PTY 到屏幕的结果与隔离组件的测量分列。

验证[读位恢复](../design/behavior/terminal-reading.md#手势交给谁读位从哪里恢复)时，让读位前进到检查点之后，再分别保持静默和继续输出。覆盖同一字节处多次改尺寸、释放解析器后重建、只有持久读位的首次打开。挂起读位查询，在查询返回前编辑草稿并核对原 Run 只收到一次输入，取消后迟到的结果不得改变新读者。删去检查点到读位之间的字节，测试必须失败。

验证[按位置读取](../design/behavior/terminal-reading.md#手势交给谁读位从哪里恢复)时，固定新增输出，放大读位之前的历史。再固定所查的历史区间，放大截止位置之后的输出。分别计量 ctxmux 读取、进程间传输、Core 解码与界面收到的字节，检查点单列。两组都要能识别先全读再裁剪。文件读取量与设备物理 I/O 分列。

用同一原 Run 对照直连与受限 Space 路由。只授予读取所需权限，核对实际调用、原始字节和传输量。一次短读、只有淘汰边界的空页、跨页字符和读取失败应分别覆盖。既有实况与按键回执保持连续，权限拒绝不改道重试。完整回放后裁剪单列，不计入区间读取的收益。

- **实况。** 让第一页只差一个字节追平，在两页之间连续改两次尺寸，再追加输出。核对第二页含余下字节、两次有序尺寸变化和新增内容。另测空读、只改尺寸与应用失败。按原 Run 最新输出和已应用边界计算积压，持续输出时前台输入仍能得到回显。
- **历史。** 使用同样的页间追加，核对两页合起来恰好覆盖原区间。让一页在持久化与内存交界提前结束，覆盖跨页字符、部分或全部淘汰、临时失败后重试。短页不得误报淘汰，失败不推进读位。

按[前台交互优先](../design/behavior/shared-rules.md#前台交互优先)验证闲置规模。固定目标、活跃 Run、可见行和操作量，分别扩大已停身份、保留的空闲 Run、后台工作面。首次建表与持续更新分开计。每档都从相同状态出发，分别覆盖从未打开和用过后留下的对象，例如已跨组未读的卡片、切走的标签和留有草稿的会话。测长列表时，逐档滚过不同数量的卡片，再回到同一屏。分开记录仅更新预览和重新分组时的索引复制、卡片读取与提交。让键盘先于视口通知到达，核对首次打开的位置和内容。

从真实入口分两个方向测。后台更新时，检查前台输入和切换。当前 Agent 更新时，检查同组其他标签、卡片和旧消息。先确认事件被接受、目标内容或回执已更新，再沿外层工作区到组件分别数通知、身份与历史读取、派生、渲染提交和布局。例如，测流式回复要让正文真的改变，只推进时间戳可作对照。任何一项随无关规模线性增长都要定位，即使组件没有重画。改变目标和可见成员作正例，确认内容、焦点和输入回执仍然正确。

先明确热点算法的输入、必须保持的结果和工作量应随什么增长。例如只改一个 Agent 的进度，读取的身份数应与其他 Agent 数无关。在原领域内让算法可脱离 UI 和真实作业独立验证，优先复用索引与变更事实。接入层只取数、调度与应用结果。无需为独立测试另建包、接口或配置。

提交前必须验证实际成本。优先用已有测试在算法入口计数，再用原消费者核对结果。评审时确认旧路径变异会使成本断言失败。必要成本断言缺失或失败，任务不得标为完成。合并后台任务还要验证最迟执行边界，防止少做或不做也通过。

定向成本测试固定相关操作、目标与初始状态，只扩大无关数据或消费者。按实际产品链路选用读取和编码字节、解码次数、订阅唤醒、派生、绘制或保留 owner 数量等独立判据。每项同时证明相关变化仍及时到达，原对象、操作回执及恢复语义仍成立。变异恢复全量广播、历史读取或重复处理时，同一断言须能捕获增长。缓存场景覆盖首次加载、命中、相关版本变动和释放，分别保留相应成本与恢复结果。发布验证另测同一代表负载的内存、CPU 或交互响应预算，判级沿[任务验收](#任务验收与假绿防护)。

#### 状态保存与历史读取

每条新增或改动的落盘路径都要验证[写入和占用预算](../design/behavior/persistence.md#存储增长与前后台竞争)。在隔离目录沿原调用链完成一次真实写入，重放同一操作，再做一次有效变更。允许独立提交的场景还要用新操作提交相同内容。分别在成功和故障恢复后重开读回。放大无关历史，分别断言写了多少和清理后留下多少。让重写相同字节、多留一份副本两种退化分别触发失败。不得靠跳过有效写入、丢失回执或删除仍有引用的版本达标。

[基准](#模块质量门禁)在同一样本中报告有效写入 `writeBytes`、原操作重放写入 `replayWriteBytes` 和静止后留存 `retainedBytes`。说明计量边界，区分文件接口或 SQLite VFS 的写入量、文件长度、分配块与独占空间。另列锁、日志、失败重试等有意义的额外成本。`pnpm benchmark:list` 通过 `disk` 单列同场景有三项读数的声明和缺测的入口，不能把一项测量推广到整个模块。缺测写明原因，不能填零。

验证默认备份策略时，用两组新库模拟空间不足或写入竞争。会话库未备份成功的当轮，采入同一个待补会话和数量不同的其他会话。让后者追加内容，再由同一新点完整覆盖它们。等旧点退出普通窗口后，有充分绑定证据时补缺成本应与其他会话数无关，缺证据时须保全原件并单列占用。

核对原输入与回执、冷读和固定还原点。分别报告额外保留的文件组、暂存峰值、回收后去重逻辑字节与实际磁盘增量。共享块或同卷并发写入无法拆分时注明范围，不能把文件长度之和或整卷余量变化当作产品独占量。

修改状态、历史、保存、后台订阅或扇出前，按[保存合同](../design/behavior/persistence.md#保存合同)逐段检查读放大、写放大与元数据膨胀。用同一调用链对照少量和大量无关历史，记录实际读写量、编码字节、写入次数和新增元数据，并覆盖无动作重复观察、单条相关变化、两写者冲突、未知回执、原历史回查和真实重开。验收以记录、字节或事件计数为主，另保留耗时观测。让测试对重新引入整行、全量读取、重复持久化或额外调用的变异失败。

竞争场景中用独立客户端读同一实际来源，分开测 Provider 历史与 Core 捕获历史，各自报告前台响应尾部、后台翻页完成量和失败分母。磁盘成本按持久 owner 分别比较逻辑变化、物理写入和静止后的占用，注明数据库、WAL、索引、临时文件与备份的采样范围。内存成本固定可见工作面，逐档扩大无关留存量，分开记录冷态、暖态、短峰和释放后低点，并用原对象计数验证释放。进程归属与预算沿[资源观察](../design/behavior/settings-and-observation.md#资源观察诊断与释放)。

空间保存沿[实际 Preload/Main](../../apps/desktop/test/startup-connection-ipc.test.ts)核对同 revision 的普通提交没有整图预读。第二个 writer 先推进原文件时，验证类型化冲突触发准确重读和合并。用[真实文件与复启用例](../../apps/desktop/test/desktop-spatial-state.test.ts)扩大 Tab 和 Workspace 数量，记录原行访问次数，保留挂载 Source、原工作面和既有名称边界。

#### Run 工具进程

用 `pnpm benchmark:run apps/desktop:run-tool-usage` 对照相同的工具负载和不同数量的空闲 Run。核对进程表读取次数、归属次数、单个后代变化和退出后仍保留的成员。把[同一启动器的不同子命令、微小涨页、PID 复用、采样中断与重新认领](../../apps/desktop/test/run-tools.test.ts)作为误报反例。真实子进程至少走到 Main 资源端口，受控观察帧再核对[公共读取与订阅](../../packages/core/test/run-tool-metrics.test.ts)和[面板明细](../../apps/desktop/test/performance-workbench.test.tsx)。面板折叠时保留提示，隐藏时不扫描工具组。进程退出后样本清空只能证明观察器释放了记录，实际回收另核工具执行端。

#### Focus 与空间目录

用 `pnpm benchmark:run apps/desktop:focus-message-reading` 在卡片和列表中保留消息线与派生线。连续推进同一 Session 的观测时间，核对 Store 确实更新、连线没有重建或重读布局。再折叠、展开项目并改变可见时段，核对该消失和重绘的线。用实际窗口区分图层测量次数与整帧耗时。

[Focus 消费成本用例](../../apps/desktop/test/focus-consumer-cost.test.tsx)分别扩大原访问次数与不同 Session 数量。无关 Store 发布不重遍历原访问历史，无关 Runtime Timeline 发布不重读相关 Session。原 Host 的相关变化只读取对应 Timeline 条目后到达展示，草稿继续保留。

同组用例扩大无关 Category 数，分别记录共享空间目录的首次投影、没有相关 Zone 绑定的 Focus 来源重算，以及真实打开 Collection 菜单后的准确 Category 查找。原 Zone 已确认时复用 Tab 的引用，缺失时验证 Topic 仍可解析位置。菜单沿原 Category 地址复制链接，关闭后还原焦点。

#### Run 成员查询与重开

用[冷 Host／Main 集成用例](../../apps/desktop/test/runtime-membership-cold-host.integration.test.ts)固定原 Agent、活动 Terminal 和已保存的结束 Terminal，只扩大无关已结束摘要。在实际 Hosted RPC 到 Native SDK 边界核对完整 `Status` 的目标。

- 新版候选用 `AGENTMUX_TEST_REQUIRE_LIST_LIVE=1` 运行，要求 `native.list_live` 已确认且只收到活跃摘要。旧同代 Runtime 验证逐页筛选。
- 重开原 Host 后，已保存 Region 仍指向已结束的原 Run，能读到原输出标记。零参数 SDK 和公开 CLI 仍能列出无关的保留 Terminal。
- 将成员投影变异回完整目录，测试须因同一次观察读取不相关 Run 而失败。用[Preload 与 Main IPC 用例](../../apps/desktop/test/startup-connection-ipc.test.ts)核对原空间文件损坏时仍有独立告示和健康 Run 事实。

跨 Host 用例让原 Host 的 Terminal 已结束、保存索引损坏，同时另一 Host 有同 Run ID 的活跃 Terminal。实际 IPC 须交付另一 Host 的活动事实和原 Host 的独立索引告示。合成工作面时保留原 Terminal 的 Host、结束状态和 Region。首次采用已保存的 Region 时，依据 Core 的原 execution Host。无准确 Host 时保留待确认的 Region，不能依据展示 workspace 采用另一 Host 的事实。

压力测试给单个 Run 的内存和磁盘回放各设 4 MiB 上限。实时输出可以领先写盘，此时读者可能同时读到更早的磁盘内容与最新的内存内容。实时读者先独立记录字节数、缺口和结束标记。原进程确认同一 Run 的写盘位置追上输出末尾后，慢读者再通过 Core 从字节 0 回放。须有真实缺口，缺口后字节连续到原末尾，保留量不超过 4 MiB。实时读者收到的总量不能超过原输出，任何短缺都必须有该 Run 的显式缺口。

另一个 Run 的崩溃前标记也须确认写入持久存储。在 Run 与 Attachment 仍活跃时对原 daemon 发出 `SIGKILL`，核对原来的子进程消失、接替进程身份不同、同一 Run 恢复为 historical/interrupted，且回放仍含原标记。

保活与资源停放须显式断言隐藏消费者不新增 fit／resize／绘制／定时器／监听及无关 Session 工作；画面正确不能证明相关成本。内存结果按原进程和 surface owner 分层：至少分别记录 Main、Renderer、GPU／Utility 与 Browser target 进程，以及 Terminal、Monaco、Browser 与 Attachment owner 的数量。不能把 Chromium helper 的 RSS、共享页或 V8 保留容量相加后称为应用泄漏，也不能只看进程退出；只有同一场景的工作集与 owner 数量同时收敛，才把冷停（cold-park）记为有效回收。与其他客户端比较时按同样的分层记录；没有测量证据的数值不写成产品承诺。

### 主界面双场资源测量

用 `node apps/desktop/scripts/measure-desktop-resources.mjs --paired rehearsal <App绝对路径>` 检查同包双场与重启。把 `rehearsal` 换成 `long` 执行长测。运行前记录机器容量、主线来源、签名程序、Native、[负载与判据](../../apps/desktop/src/main/representative-resource-budget.ts) 和[夹具](../../apps/desktop/scripts/representative-resource-fixture.mjs)身份。测试只用本次私有档案和 Host。掉线后仍沿同一 Unix 端点观察，不能注册或替换系统服务。

私有实例只播种一次，三个工作区共 478 个 Tab、34 个 Run。每个 Run 先写 256 KiB。随后每半秒，前台 Agent 写 4 KiB，其余 33 个 Run 合计写 20 KiB。先从 Focus 卡片进入，再从 Space 的 Tab 进入同一 Agent。两场共享主窗口文档、Renderer 进程和原 Run。每场只保留一个可见终端。先核实预热按键、原 PTY 回包与 xterm 绘制，再计分。每个活动窗向原终端输入一次，触发 256 KiB 输出。按原 Run 的实际读取间隔核对各段输出进度，扣除该次突发与回显。独立核验 Host 的输入与输出游标。

| 模式 | 每场的暖态、活动、回落 | 每场应采点数 | 证明范围 |
| --- | --- | --- | --- |
| 预演 | 5、10、5 秒，连续一轮 | 201 | 量具是否可用，独立报告已观测超限 |
| 长测 | 160、10、10 秒，连续十五轮 | 27,001 | 在记录的机器与负载下判断[工作集预算](../design/behavior/settings-and-observation.md#资源观察诊断与释放) |

双场按单调时钟每 100 毫秒取一次主 Renderer 工作集。每场独立计时，阶段交界只记下一段的首点。为识别持续 200 毫秒的峰值，前次有效读取开始至本次有效读取返回的间隔必须小于 200 毫秒。分报应采、实采、有效、缺失、最长间隔、采集开销及各段实测超限。换进程、换文档、漏采或后台未按负载推进，均保留缺口。有效点已出现的超限不随后续失败消失。

关闭私有 GUI 后先确认原进程组已退出，再从同一包打开原档案。先核对原身份、焦点、选区、读位、草稿和输入回执，随后回到末尾，验证新按键和原 Run 继续输出。工作集结果只覆盖该项预算。点击到正文可读和可输入、按键到可见帧、进程 CPU 及长期持有者分别取证。xterm 绘制回调不能证明屏幕像素已呈现。

### 混合负载下的前台响应

日常快测与装机验收回答不同的问题。

| 要验证的行为 | 入口 | 证据 |
| --- | --- | --- |
| 后台 Tab 和窗口变化是否打断其他工作面 | `pnpm test:renderer-input-retention` | 固定一次改动，放大保留面板，分别检查[选择器求值](../../apps/desktop/test/retained-consumer-notifications.test.tsx)和[实际提交](../../apps/desktop/test/renderer-fanout-cost.test.tsx)。独立网页还要核对展示注册、可见区域和租约归还。 |
| 快速切换后谁归还迟到的对话页 | `pnpm test:conversation-reading-cost` | [原始读取与路由](../../packages/core/test/vitest.conversation-route-owner.config.mts)共用签发方。取消新读取时验证原窗口归还，借用已有窗口时验证原读者继续阅读。 |
| 窗口退到后台后终端能否合批和及时应答 | [隐藏窗口调度验证](../../apps/desktop/scripts/verify-terminal-work-yield.mjs)与[实时队列测试](../../apps/desktop/test/terminal-live-queue-cost.test.tsx) | 在开启限速的真实隐藏窗口复现普通计时器延迟，核对同窗共享唤醒和最后一包。再用原终端分别验证到期、查询抢占、唤醒失败和迟到回执。记录入队事件、实际写入与绘制，分别判断。 |
| 真实输入、切换和阅读是否被后台负载拖慢 | [装机前台测试](../../apps/desktop/scripts/verify-terminal-product-response.mjs)的 `benchmark:terminal-screen` 专项 | 核对实际焦点、后台进展、正文、可见回显与系统显示预算。内存另按上文的代表工作面双场长测取证。 |

按[前台交互优先](../design/behavior/shared-rules.md#前台交互优先)选择受影响的操作。在同一候选、设备和原工作面上配对测量后台空闲与繁忙两组。固定前台动作，只增加其他任务的输出、历史读取或持久写入。记录实际重叠区间、后台完成量、失败与总请求数。未形成竞争、暂停后台任务或丢弃输出的样本不能证明隔离有效。

跨产品比较先配平窗口前后台状态、可见内容、终端几何、活跃任务数、输出速率与历史量，记录双方版本。在同机交替重复相同动作，以用户可见的结果为终点。分别报告静置、持续输出和交互期间的主线程长任务、慢帧及进程占用。区分单核 CPU 和整机利用率，内存注明进程范围与口径。工作量或终点不同的观察只用于定位，不能给出快慢倍数或达标结论。

前台验收核对操作期间实际获得焦点的应用、窗口和内容。模拟焦点只用于隔离诊断。键入和滚动分别计量帧间隔，记录每个区间的首帧等待、尾段空白和有效间隔数。中途失焦或没有有效帧间隔时保留样本、说明缺口，不计为流畅。

- 在真实产品入口分别测按键到可见回显、滚动时的慢帧与读位，以及从 Focus 卡片和 Space Tab 打开同一原 Agent 到正文可读、首键可用的时间。输入回执单独核对。选中、挂载、收到字节或出现占位都不能代替用户看见结果。
- 按操作比较配对差值、尾部延迟、最长停顿与超时，保留样本量和缺测。用相同负载复核改动前后，按对应场景的预算和重复测量的波动判定回退。后台吞吐改善不能抵消前台的持续回退。
- 定向测试固定前台操作，放大无关工作，核对实际唤醒、读取、分配或提交次数。恢复旧的全量处理或串行等待时，同一测试要能识别回退。运行压测、打包和诊断也要保护用户工作面，重负载放在隔离环境，按宿主余量安排并发。

#### 存量回收与长期增长

[多代 Hook 发布](../casestudy/hook-storage-after-upgrades.md)和保留恢复点的数据库都有同一种风险。旧读者仍持有原块，单个文件变小后，整组可能占得更多。按[存储预算](../design/behavior/persistence.md#存储增长与前后台竞争)固定同一份输入、原引用、留存范围和设备，再做以下对照。

1. 先给出计量边界。分别记录原件、活跃文件、旧版本、暂存和恢复点的逻辑量、分配量与同卷区段并集。单列卷余量、并发写入和无法映射的范围。研发产物退出不计入产品减量。
2. 固定一个旧读者或恢复点，完成两轮升级、写入或转冷。测量原样重放、只改一项、仍持有旧引用和最后引用退出四种状态。记录峰值、每次有效变化的写入、静止后的并集及原读者可读性。无权释放的引用只在隔离样本中退出。
3. 在交接前后中断并重开。复读原输入、结果、顺序、旧切点及原入口。只看新库、只看克隆成功或只统计文件数的测法应被双来源对照识别。无法确认原状态时保留缺口。
4. 报告中区分源码、已签候选和实际运行的版本。用相同负载对照多轮净增长，记录前台尾延迟和后台完成量。短时进程写入速率不能推算每日占用。

透明压缩另测工具跳过大文件却正常退出的情况。先用跨过工具尺寸上限的隔离样本，从原读取入口核对边界两侧和末尾，再让候选完整读回并与原字节摘要比对。验证摘要不符时拒绝交换，交换后故障能回到原件。仅在原有读者、权限和内容保持，且同组实际占用下降后计入收益。旧清单的共享标记不足以确定今天的独占量，原引用退出后要重新测量。

#### 备份调度与静止成本

后台观察与恢复必须证明可以静止。按[持久化合同](../design/behavior/persistence.md#备份与正式还原)分别验证首次覆盖、稳态、真实提交、失败与重新打开。保持目标不变，扩大无关 Tab、历史字节和相同对象的引用次数。覆盖以下边界。

- 用[真实 Headless 进程](../../packages/core/test/vitest.backup-boundary.config.mts)分别验证默认启动、独立停用自动采集和目标故障。更换进程后核对原 Runtime、Session、Run、Agent PID、输入回显和断线期间保留的快照。在有恢复证据却缺原件时，两种配置都必须拒绝创建空库。普通存储独立冷开和草稿回读不得加载调度器、归档服务和还原执行器。
- 让原件在快照中发出通知，另用真实文件监听交叉验证。跨多个调度周期计数实际快照、业务写入、同步、临时数据库、清单和待执行任务。仅统计最终文件数会漏掉重复覆盖和先建后删。
- 注入原子替换、丢通知、WAL 提交和目录确认失败。区分初始化期间延迟到达的通知与被测提交，先确认待办清空，再核对提交后的实际次数。对尚未创建的目录，分别触发同级无关变化和目标创建。核对同一身份仍可操作，后续变化被覆盖或显示缺口。用独立进程重开并读取原始内容，验证同一副本覆盖多个目标及旧操作固定关系。
- 手动复制中首次出现的变更必须在后续恢复点可读。分别检查无调度的显式失败、自动采集长时间停滞、历史维护报错，核对计时器、真实重试次数和未变更恢复点的身份。
- 固定一次日志改写，增加无关的独立 SQLite 原件。用真实在线复制次数验证静止时不复制、替换时只复制变化的库。保持 WAL 写入端打开，分别核对提交前后的还原内容。即使复核必须重新复制，内容和覆盖不变时也不应仅因时钟推进而发布新恢复点。
- 分开记录业务读写、暂存、内容校验和元数据访问。放大 SQLite 页数并核对进度检查次数、两次检查间的字节数与完整副本。增加引用同一内容的恢复点，实测每次规划的清单读取与对象校验次数。证明能检出替换与损坏，避免把某个实现的重复读遍数规定为必须达到的成本。扩大真实后台工作时，独立的前台输入和轻量来源都必须能完成。
- 按[存储增长约束](../design/behavior/persistence.md#存储增长与前后台竞争)验证保留成本。固定缺口，扩大其他会话及其旧版本，比较补充点的引用和去重后的逻辑字节。再让不同批次各缺一份文件，核对原配套文件仍能还原。用 `pnpm benchmark:run packages/core:backup-session-witness` 重现。实际释放的磁盘块单独测量。
- 在 [Core 质量门禁](../../packages/core/quality-gate.json) 所列用例中恢复旧触发条件、禁用必要的版本复核或改回逐引用检查，同一业务断言应变红。覆盖路径见[恢复服务与各原始来源](../architecture/agent-session-recovery.md#自动备份的观察和发布)。

#### 隐藏视图、输入与快照

[启动页首次展示](../../apps/desktop/test/composer-tools-first-presentation.test.tsx)要区分已保存的 Tab 与已挂载的 Region。首次打开前核对纯 Launcher 的目标仍在，工具尚未挂载。打开后检查真实编辑器和工具，再切走并切回，核对草稿、搜索与焦点。

[关闭 Tab 或分栏时恢复原库](../../apps/desktop/test/workbench-user-state-consumer.test.ts)要等到空间写入确实提交了删除请求，再暂缓回执并恢复本地文档。回执前，界面和持久布局仍有原目标。确认后，核对目标只删除一次，邻近会话和草稿仍在。两组用例使用 [原生存储测试配置](../../apps/desktop/test/vitest.question-owner.config.mts)。

验证保留视图时，让后台读者和前台交错读取各自的空间快照。只改草稿或 Browser 页面，分别检查当前目录的引用、实际重算次数和隐藏视图的提交次数。再改变真实绑定，确认切回时能看到新位置，原选择和读位仍在。多个展示入口使用同一 ID 时，沿实际打开动作核对原 Host、Agent 和 Run。

验证隐藏会话时，固定会话总数和前台操作，逐步增加已访问后隐藏的工作面。让真实面板、头像和输入框保持挂载。改一次前台草稿或状态，在 Store 入口计全局订阅回调和读取次数，再计组件的检查和提交。两层都应与无关面板数量无关。另放大会话和子 Agent 总数，检查单次更新是否扫描无关身份。用来源变化校准探针，再交替发布同一 Run 不带轮次标识的简短状态与完整会话。让完整会话携带持续推进的任务活动时间，核对 Store 收到最新值，隐藏面板与输入框不因这次校时额外提交。故障、输入资格与恢复状态须及时更新，切回应显示最新详情并保留草稿和选区。

通过 [Core 的原始输入路径](../../packages/core/test/session-resumed-interruption.test.ts)验证 Agent 按键。固定当前 Run 和输入，增加无关恢复记录，分开计首次读取、连续键入与协议回执、记录替换后的重新判定。核对写入顺序和已应用字节，确保用户输入仍能优先于尚未下发的恢复动作。普通 Terminal 的回显测试不经过这条路径。

验证原文阅读时，先确认主、副面板的正文探针在可见时都能计数。隐藏后保持原窗口、读位和选区，增加已加载记录数，核对状态更新引起的逐行访问。命中已有投影与重新构造正文分开计量。更换来源、移动位置和切回后追加的消息仍须送到原面板。

验证输入释放时，让恢复输入经过 Desktop 事件链，保持原 Run、控制对象和面板不变。确认输入从会话中清除后，检查旧正文能否回收，同时核对仍待交付的输入和未发草稿。卸载面板或替换控制对象会掩盖长期回调对旧会话的引用。

验证 Session 快照时，从 Main 实际交付的字段开始，分开计算传输和 Renderer 发布时的复制量。固定一次小变更，放大未变内容。重复投递、同一时钟下的修正、字段撤回和旧 Run 的迟到回执都要经过真实读者。修改已交付的事件，确认界面和原草稿不受影响。检查回收时，先证明当前对象确实可达，再验证它退出投影后能释放。

#### 终端调度与长停顿

验证终端调度时，让实时输出、历史回放和缺口补读同时竞争。记录按键到前台回显之间先执行的后台批次数，覆盖补读成功、空结果、失败、切回和释放。核对原字节顺序、应答与后台进度。解析器写入完成与屏幕可见分开计量。

验证[隐藏终端的应答分工](../design/behavior/terminal-reading.md#当前网格与终端协议回复)时，分开测隐藏但仍解析、全部视图断开且无轮询、原 Run 重接。让普通状态查询、私有光标位置查询和 SGR 状态请求跨包，分别核对 Native 应答、画布生成的回复与 PTY 实收字节。只在写回前拦住重复答复仍算重复生成。换用已接管 SGR 的配置时，单测 CSI 标记为空、字符串取消位置非空、结束符分属两包的情况。另验未接管查询仍能得到回复，用户输入相同字节只按原请求发送一次。

定位长停顿时，沿同一次操作区分触发样式失效的修改与迫使浏览器立即结算的几何读取。在真实渲染引擎中放大无关节点，核对预览的指针、触摸和键盘顺序，以及组字更新、提交和中途关闭。记录重算元素数、同步布局和输入等待。分别统计终端检查点、历史回放、实时输出的字节与绘制次数。后台持久化也要分开记录 SQL 返回量、实际变更行和物理写入量，注明未取得的观测。

### 隔离资源故障与恢复验证

以下验证[全局 P00 资源与恢复底线](../design/behavior/shared-rules.md#低资源下的正确性与可恢复性)，并沿[按操作判断强弱依赖](../design/behavior/shared-rules.md#按操作判断强弱依赖)选择本次受影响的故障与消费者，不代表当前候选已通过，也不把整张矩阵变成无关改动的全量 gate。

| 故障边界 | 可证伪的接受与证据边界 |
| --- | --- |
| 无关观察慢、pending 或 failed | 在真实消费链阻住无关目录、历史、名称或整组恢复，原持久工作面仍可见，已具备前提的准确健康 Run 仍能附着／交付已有能力，持续服务窗表达缺口；再移除本次自己的准确目标、授权或必要事务条件，该次错误操作仍被拒绝。核到同一次回执与结果投影，不能只证入口不等待。 |
| ENOSPC／不可写与提交边界 | 分别制造写前已确认未提交、写入／替换后持久结果未知及 cleanup 失败；核原记录、operation、已确认进度与可达重试。必要持久提交不能跳过或假成功，缺回执不等于未执行；资源恢复不自动重投未知输入。 |
| 内存压力、挂起、分配失败、OOM／强杀 | 记录实际故障及进程／Run 事实。仍存活则保原 PTY 和已有可用能力；进程丢失后另进程从第一次真实保存的数据恢复原 SID、上下文来源、工作面和原未知操作。超时不证明 OOM，模拟分配失败不代签真实进程丢失，未保存内存不冒充已持久。 |
| 系统断电与存储耐久性 | 区分持久来源恢复、Provider 原上下文确认与旧物理进程连续性；不要求失电后原 PID／PTY 存活。声明失电耐久性须有实际失电或覆盖相同存储故障模型的受控环境证据，明确文件系统、刷盘及设备假设；`SIGKILL`、正常重启或读取仍在缓存中的文件不能单独代签。缺测明确未知。 |

恢复验收保留准确原 SID、Provider native conversation／上下文、durable 工作面与 operation／投递进度，并消费其原已保存输入；不换新身份、不重新种数据，不以新进程成功或终端有输出代签[原生上下文恢复](../design/behavior/session-recovery.md#durable-runtime-健康)。沿本次受影响的 Core／Runtime／Main／客户端真实链逐项证明；实现修改仍需承重变异及真实产品消费，纯文档不宣称矩阵已执行。

- 在测试专属目录、存储或进程边界注入真实 errno，使实际 Owner 消费 ENOSPC、EACCES、EIO、短写，以及调度或内存压力；覆盖写前、写入／替换后回执与 cleanup 失败，断言故障确已触发。注入发生在隔离的临时 state-dir 等测试专属位置：不得为注入故障耗尽宿主磁盘、改动用户 Runtime 或压迫用户 Run，也不把宿主带入故障态；这类测试只证明服务窗分类与恢复边界，受控注入不能代签真实宿主资源耗尽后的自动恢复。慢响应、分配失败和进程被杀分别记录，不能仅凭超时推断资源原因；声称覆盖 OOM／强杀时，须有独立进程的实际退出及持久恢复证据。
- 对比故障前、故障期间与资源恢复后的原草稿、消息身份、条件、已确认输入进度和工作面。失败不能覆盖最后已确认记录；未保存内容仍在当前进程时须可见，并与持久确认区分。释放真实故障后，验证原操作可在同 Owner 及实际受影响的跨 Owner 入口显式重试、已确认字节不重复、未知输入不自动重投，健康能力不因旧失败持续被占用。
- 按本次改动选择定义外生产消费者及受影响的公共 SDK／RPC／CLI 链，核对同一次失败的原因、标识与查询结果；不为未改动的接口复制全部场景。诊断存储失败或观测不完整也须可辨认，不以缺记录代替零输入或成功，不要求在不可写或 OOM 时凭空生成完整持久日志。
- 涉及持久恢复时，用第二个测试专属进程直接读取第一次实际保存的记录，不重新种入数据。已确认内容应保持原身份与进度；强杀前未确认的内容只按真实可恢复结果陈述。记录本轮源码、实际故障、恢复条件、缺失证据与精确归属的清理结果，不将历史资源样本外推为本轮通过。
- 持久化故障的回归在临时 state-dir 中分别制造真实容量不足与受控 I/O 失败，验证原始错误分类、同一 Owner 的后续写入与失败边界；固定容量且逻辑历史尚未超额的场景须证明不会永久等待。真实的第二个 Run、原 Run 的健康控制，以及不同进程从第一次实际保存的数据恢复，须一并保全身份、确认水位与可用的连续历史。不能用增大预算、重新种数据或「文件存在」代替持久 Session 的证明；不得杀掉宿主应用，也不能把测试故障伪装成真实用户数据损坏。

构建与变异资格须量测宿主实际可用空间及本批产物占用，优先构建本次选定的精确 target；复用输出时绑定未变的源码、依赖、构建参数和实际产物身份，不将重编全部 integration 输出当作默认前置。空间不足时只释放本批已结束、可重建的缓存，保留在用产物、源码与执行证据；构建因外层资源不足应明确终止并记为未资格，编译失败、链接失败或资源超时均不计语义 RED 或 GREEN。这些要求约束 fixture 成本，不定义新的产品容量硬配额。

### 真实重启与恢复

`node apps/desktop/scripts/verify-agent-launch-projection-restart.mjs` 在两个 Node 进程间核对投影失败后的原 Session、布局、草稿和真实 PTY 读写。它使用独立的 Core 空间库和模拟浏览器环境。Desktop 重启与原生上下文消费还须按本节分别取证。

布局或 Session 生命周期变更须验证[工作面恢复](../design/behavior/session-recovery.md#durable-runtime-健康)。Composer 草稿和邮箱入口参照[重启验证指南](../guides/composer-workface-restart.md)。仅操作探针自建的隔离资源，不能停止用户的 App、daemon 或 Run。

1. **退出前。** 启动真实隔离 Electron Main 和 Renderer。首次 hydrate 前提供真实非空持久输入，确认已进入实际工作面。记录应用进程、布局、焦点、草稿、Session、Run 及 Provider 原生 handle。
2. **跨越进程。** 至少正常退出一次，验证原 Renderer 确实消失。用不同 PID 的进程从同一 userData 根恢复。组件重挂、Store 序列化、比较启动文件或 hydrate 后补 seed 再读回都不能代签。
3. **重开后。** 先核对原非空 Tab、Region、焦点和草稿，再验证原 Session 的接回或续接。Run 可按原授权和策略换代，Session、工作面与草稿不能换成新对象。需要原上下文时，另按[恢复证据](#隔离资源故障与恢复验证)核对已保存输入确被消费。
4. 按[隔离与清理](#隔离与清理)回收进程和临时目录。

配置升级保留每个可读的 authored Host；所有 authored Host 都不可读时保留原文件并确定性拒绝，不能用本机 `local` 的回填掩盖。这项判断须有 focused regression，且验证命令能在打包前单独运行。

## 证据边界

| 观察 | 可下的结论与缺失证据 |
| --- | --- |
| [真实 Codex 生命周期](../guides/real-codex-private-lifecycle-test.md) | `pnpm test:real-codex` 为选跑，限实际版本和执行的 create、reconnect、resume 与 natural-retire 路径。原生身份一致且新 Run 能回答，仍须另证读取了仅在恢复前保存的信息，才能判断 Level B。 |
| 固定规模的 security／fuzz、慢消费者、daemon 崩溃重启、chaos／stress 与资源上限 | 这些结果只证明相应正确性与资源边界。要比较延迟、吞吐、CPU 或 RSS，须有同条件 Benchmark、独立重复样本与离群值处理规则。 |
| Terminal 当前画面 | Core 通过 `terminal-continuation.ts`、`screen-evidence.ts` 和 `CtxmuxRunAdapter` 消费公开 `basic-vt` checkpoint、restore bytes 与有序 Resize。无需一律从 byte 0 重放等待 TUI 全屏重绘。restore bytes 不能冒充新 PTY 输出。缺失 checkpoint、历史或观察时明示缺口。 |
| Terminal 连续阅读 | Runtime 持有字节、checkpoint 与 Resize 事实。headless 与 Renderer 共用公开 continuation 顺序，各自解释和绘制。存在实现不能证明当前候选呈现通过，恢复画面也不能代签长期 scrollback。 |
| 远程连接与平台 | SSH 管理连接远端已有语义 owner，按公共 SDK／服务合同另验。不能从本机结果推断 SSH、远端 Provider 或桌面验收。按[制品合同](../../packages/core/src/ctxmux-artifact-contract.json)与对应 manifest 逐平台取得同源 Native 证据。分开验证 portable 空间 API 可安装性与 Native Run 能力。 |

### 连接器从生产者到平台

改动行为须在原消费者用带负载的反例验证，保留授权、未知效果与独立内容用例。候选结果与现场回执留在当次任务。历史结果不能证明当前安装。

- **输入与附件。** 手工 typed attachment 不能证明粘贴或提交。App 图片恢复须将真实 Composer 输出交给 Host 和两个 SDK，预制引用不能证明 App 生产者。
- **身份与展示。** 两个 SDK 收到正文不能证明两端都渲染头像。Profile refresh 只覆盖 IPC／SDK 观察。`<img src>` 不能证明真实 Renderer 按生产策略解码图片。
- **授权与建群。** [room-public-journey](../../packages/connectors/test/room-public-journey.integration.test.ts) 经受控 RPC adapter 验证 Host 授权，不证明生产 Host 组合或本地直接授权。建群 adapter 只验证通用 Host 边界。
- **发布与订阅。** 锁定 SDK 与 Axios 的 loopback HTTP 合同测试验证实际序列化字节和产品调用链。Channel metadata 的 SDK 消费不证明现场订阅、数据可见性或权限。飞书／Lark 协议样本和 Core／CLI／Mailbox 测试也不能证明真实凭据、现场群、通用 Host 启动组合或最终送达。

### 连接器安装版成员权限与主对话

本节是验收方案。执行前按[打包与安装](../guides/macos-packaging.md)核实负责人和授权。用独立系统账号或虚拟机、专用测试租户、无生产数据的两个测试机器人和两个测试群。准备同名不同 ID 的两名测试成员、两个可轮换的私有主会话 A 与 B、一个普通会话。旧版先保存一份仅收消息设置，保留升级前快照。另从空配置验证新绑定。锁定同一候选的提交、安装路径、版本、包摘要和实际启动的 Desktop、Host、CLI 来源。只用安装包自带入口及对应 Host，先留存各对象的身份与版本。无法隔离或确认目标时，受影响的场景记为未验证。

| 场景 | 安装版操作 | 可核验结果 |
| --- | --- | --- |
| 逐人编辑 | 群详情与机器人设置分别在宽窄窗、明暗主题下查看同名成员，展开账号，对照 ID，键盘编辑一人的继承权限，给另一人留草稿，切页、关闭、重开再保存第一人 | 正常行只显示一次当前能力。查看、展开和编辑均无授权写入。首次改勾就生成本群草稿，保存前显示工具上下文受众。一次保存只改变该人、该群，另一草稿、同名账号和原对话不变 |
| 历史发布 | 对同一原件先预览、读资源再投递，混入工具内容、旧授权、改写副本、退休正文及升级前的多次观察，再按单条游标遍历 | 仅已授权部分能读缓存、资源或进入平台。旧范围不扩大，版本头不借当前正文。原回执只出现一次，旧游标仍可续读，缺口不阻断后续独立内容 |
| 范围与撤权 | 给机器人默认允许两项，本群清空保存，再改默认值。随后选回继承，预览后先从另一客户端改变默认值，再保存 | 本群保持明确拒绝，另一群跟随默认值。预览失效时要求复核，确认后才恢复继承。用新输入、回答和工具批准三类受控请求分别核对实际效果，不能只看勾选 |
| 并发保存与局部故障 | 在继承预览和写入之间改变默认值，在本群草稿提交前从另一窗口恢复继承，重复切换来源。分别让建群、私聊、入站初始化与另一群快照或同应用另一连接配置读取失败 | 旧编辑不能扩大权限，未改变的预览一次保存。普通群能撤权、暂停、解绑，必要的待发布内容退役失败时事务回滚，同操作恢复。健康群可独立启动，已保存的原回执继续可见。托管读取只返回已核对归属的快照。 |
| 暂停与故障 | 暂停一个群，先只撤掉一项本群能力，核对另一项保留，尝试替换为新能力。分别隔离发布、入站和默认权限读取，撤权并查看原回执。保持机器人设置不变，恢复继承后重放旧请求并发起新请求。对另一次保存模拟响应丢失，切页并重启测试 App，再恢复服务 | 无需恢复同步即可部分或全部撤权，替换能力不生效。独立方向的已存回执仍可查，默认权限未知时本群决定仍可见。恢复继承只允许符合条件的新请求，旧输入和旧卡片不重新执行。另一连接仍可操作，异常项保留已知结果和未知原因。按原操作 ID 查回执，写入次数不增加。原草稿、原会话和未决请求保留 |
| 主对话与入站 | 新绑定一次保存，旧版升级先核对仅收消息，再从原位置确认一次。尚未发私聊时用 A 发现身份并发起一次文档规定的只读请求。另用普通会话验单条回复 | 新绑定可立即发现，旧绑定确认前不新增身份。按返回选择器原样调用，预期平台只读结果和调用者回执一致。普通会话仅凭入站消息不能获得机器人 API，回复仍回原消息 |
| 换主与停用 | A → B → A，每次切换用前次选择器和重新发现的选择器分别尝试。另测暂停同步、解除发件人关联，以及替换、解绑、停用机器人和关闭全部聊天路由 | 旧选择器始终不能发起新平台请求，现任主会话重新发现后可用。单独暂停或解除发件人关联不撤机器人身份。其余撤销动作后旧身份不再发起请求，原调用者仍可查历史回执 |
| 重启与回切 | 带着撤权、另一人的草稿和已确认主会话重启隔离安装，复查原对象，再按交付流程回切测试快照 | 未恢复已撤权限、未重发原请求、未换空会话。重启后仍以当前主角色和原绑定重新发现。恢复测试环境并清理本轮专属资源 |

每步对照安装版 `connection binding inspect --binding ID`、`connection application access get --input FILE`、`connection api identities --session ID` 以及原调用者的 `connection api inspect --operation-id ID`，按实际场景选择。原生请求用 `connection api request --input FILE`，保留原选择器的版本及返回的 `moteSpaceId`。对照平台测试端的实际调用次数与目标，拒绝和查询均不得多发。跨平台机制用第二种协议或触发形态复验。保留脱敏截图、请求 ID、前后版本、计数和结果，勿记录凭据或私聊正文。宽窄窗截图按[视觉评审](../guides/agent-visual-e2e-review.md)单独核验。任何错对象、越权、重放或丢失原工作面均停止该候选交付，保留证据并回切。缺平台、故障注入或独立看图证据时逐项列出缺口，源码测试不替代安装版结论。

## 界面规则与真实行为

共享对话用 `node packages/client-ui/scripts/verify-shared-conversation.mjs --mutation-and-callers` 检查构建、类型、渲染与变异。源码命中用于定位，沿真实宿主入口核对参数、分支和效果。Browser 上下文用 `node packages/client-ui/scripts/verify-browser-context-reading.mjs` 核对对话、资源与邮箱读取同一原记录。变异未命中、收集异常或无对应行为断言失败都不能算验证通过。

`capture-shared-conversation.mjs` 与 `capture-browser-context-reading.mjs` 在独立 Electron profile 采集常规与窄窗，由[独立视觉评审](../guides/agent-visual-e2e-review.md)核对实图。认证、原生设备、终端挂载和持久恢复分别沿各自场景验收。

按[空间与布局](../design/presentation/spaces-and-layout.md#工作面与注意力密度)选择要验证的视觉约束。以下静态检查只证明各自扫描到的事实。实际状态变化、写回和画面须走真实入口，旧事故样本不能证明本批通过。

### 样式与受管节点

样式改动运行 `pnpm lint:ui`，单独复跑 `pnpm check` 的 Vitest 套件中负责样式组织、选中与提醒的检查。样式拆分须比较展开前后的规则与顺序，并让采图、指纹和变异用例继续命中实际来源。

- **负值。** [样式组织检查](../../apps/desktop/test/stylesheet-organisation.test.ts)要求样式表中 `-var(` 为零并报告位置。数字扫描会漏掉 `-var(--sp-2)` 这种无效声明。改用 `calc(-1 * var(--sp-2))` 或随元素尺寸变化的 `translate(-50%)` 等合适写法。重新核对原本未生效的值。
- **圆角。** [圆角检查](../../apps/desktop/test/surface-radius-contract.test.ts)从 CSS 反推低于最小 token 的圆角，须有具名例外。
- **选中与提醒。** [检查入口](../../apps/desktop/test/surface-selection-contract.test.ts)遍历 Desktop 样式入口与组件导入、Mobile 和 Client UI 的源码 CSS。[PostCSS 规则](../../apps/desktop/test/helpers/surface-signals.ts)按常用状态选择器查单侧边框、内阴影与窄伪元素，查持续提醒是否显式允许动态，查同文件循环关键帧是否改变布局。增加规则时配对验证应拦截的声明和合法的分隔、引用、焦点或静态样式。
- **检查边界。** 静态规则只识别约定写法和字面声明，无法还原变量、完整级联、跨文件动画、运行时绘制或领域语义。按[独立看图评审](../guides/agent-visual-e2e-review.md#选择场景并采图)核对实际呈现和操作，用原回执验证动作对象与结果。
- **状态标志。** 对 `data-x={cond ? '' : undefined}` 这种在场标志，[渲染类名检查](../../apps/desktop/test/rendered-class-has-rule.test.ts)按同一元素的 class 与属性配对核对 CSS，不设例外。用正确配对与不同元素同名标志两组样本验证。`.log-row__chevron[data-open]` 仍在，不能证明 `.log-fold[data-open] .log-fold__chevron` 还会旋转。除 BEM 外也检查以 `-button` 结尾的扁平类名。按钮档位归[控件语言](../design/presentation/shared-rules.md#控件语言)。
- **状态颜色。** [状态语汇检查](../../apps/desktop/test/topic-agent-status.test.ts)核对 Agent 状态与颜色只映射一次，其他表面复用。
- **开合动画。** [Presence 检查](../../apps/desktop/test/presence-exit-animation.test.ts)从 Desktop 和共享 UI 组件推导非空受管节点集合，不手抄类名。保留入场动画断言，要求只在 `[data-state='open']` 生效。有意的退出动画仍须在真实 Native Renderer 验证完成与卸载。

### 样式刻度检查能证明什么

[surface-scale-contract.test.ts](../../apps/desktop/test/surface-scale-contract.test.ts)从样式中核对字号、间距、颜色字面值、token、具名例外与引用来源。[字号阶梯](../design/presentation/shared-rules.md#字号阶梯)已含 10px，无需额外豁免。`.agent-catalog` 先核对命中规则，再核对同一规则体中的 `max-height` 和 `overflow`。目标是有界，避免复制像素常量。

1. **实际入口。** [样式读取器](../../apps/desktop/test/helpers/styles.ts)的 `allStyles()` 通过 `componentStyleImports()` 收入 [GoalDetail](../../apps/desktop/src/renderer/src/components/GoalDetail.tsx) 等组件直接导入的 CSS，并从这些入口和 `index.css` 展开 `@import`。检查非空入口并区分应用与第三方样式。跨组件的真实层叠顺序还需核对生产构建。
2. **变量作用域。** 测试的 `rootBlock` 仅取首个 `:root`，不能代表全部层叠、组件作用域和[共享运行时主题投影](../../packages/client-ui/src/theme/runtime.ts)。未分类字面值和未找到定义只列作诊断候选。
3. **例外是否仍有效。** `FONT_SIZE_EXCEPTIONS` 仍登记旧 `.status__dot::after` 字形，实际状态点使用[语义图标遮罩](../../packages/client-ui/src/theme/icon-sprite.ts)。先核对真实选择器和消费者。不能靠绕过收集、删除断言或扩大白名单宣称全仓合规，也不据此批量改视觉。

### 真实排版与输入

- **几何与命中。** happy-dom 不计算布局。子元素数量会改变 `justify-content: space-between` 的结果。按[控件语言](../design/presentation/shared-rules.md#控件语言)消除排版歧义，或用真实 Renderer 采图及几何读数验证。
- 对话阅读工具或吸顶区域有改动时，运行 `node apps/desktop/scripts/fixtures/conversation-reading-density/capture.mjs <证据目录> --retry`。同一宽窗内缩窄阅读面，展开查找，用指针点击原重试，再从底部定位唯一命中。检查点击实际落到哪个控件，以及高亮原文是否落在时间尺与阅读面底部之间。这条路径也包含在[阅读密度的常规 Electron 验收](../../apps/desktop/scripts/fixtures/conversation-reading-density/main.cjs)中。
- **写回。** [受控输入检查](../../apps/desktop/test/controlled-input-is-writable.test.tsx)扫描组件文件并核对 React 告警。`value`／`checked` 必须有实际写回的 `onChange`／`onInput`，或无条件声明 `readOnly`／`disabled`。非受控初值用 `defaultValue`。不设例外清单。
- **反例。** 仅丢弃式读取事件值不能写回。`disabled={busy !== null}` 在空闲时仍需接受输入。删除启动对话框名字框的写回后，类型检查和 `renderToStaticMarkup` 都可能通过。必须实际输入并观察结果，静态渲染不运行 effect 也不派发 DOM 事件。

## Survey 开页依赖回归

`pnpm verify:survey-opening --checks=baseline` 从当前 checkout 的源码检查类型、运行依赖和实际消费路径。真实 Store／Core、系统 URL／网页文件入口和编译后的公共 CLI 都须参与，用例与实际加载集合必须非空。Verify 在 `pnpm check` 前运行这一入口。

修改相应边界时，用 `pnpm verify:survey-opening` 执行专项变异，改坏目录等待、保存、请求并发和提前呈现等实现，要求对应行为断言失败，再恢复正例复验。变异找不到注入点时，专项证据未成立。常规 Verify 仍按当前候选的依赖、类型和实际行为判定。

两种模式共用私有 CLI、原 Identity runtime 构建配方和同一份 Headless Terminal 载荷。临时状态、编译产物和测试进程由同次验证清理。此入口覆盖因果依赖和原位置回执，已安装 App、默认浏览器关联、Native 首帧和网络正文加载另有实测入口。

在 macOS 上运行 `node apps/desktop/scripts/verify-browser-profile-survey-workface.mjs --case survey-opening-latency`，测量真实 Electron 内从 Main 收到系统 URL，或从 Survey 点击已保存页，到准确 Browser 画面与网页接受输入的时间。回执分别记录冷启动、热开新页、原页复用和操作回执时间。系统 URL 从 Main 入口计时，macOS 外部应用和 LaunchServices 的分发时间另测。两次启动共享测试工作面，沿原命令分别核对两条变异。

- `--mutation ignore-queued-survey-page` 应暴露排队系统链接未在工作面恢复期间开始加载 Survey 模块。
- `--mutation await-startup-names` 应暴露旧名称回执阻塞网页呈现。重启时延迟这条独立回执，原网页应先画出，名称交接随后照常返回。

本地快页的测试预算按每个进程的三次样本判定。热开新页的首帧中位数须在 2 秒内，复用原页的首帧中位数须在 1 秒内，点击已保存页须在 1 秒内看到网页。回执保留每次原始样本，并确认已保存页确实接收网页输入和滚轮。

macOS Verify 执行此原生用例，计时使用与 Desktop 一致的 Vite 生产压缩。首次进程提供小工作面对照，第二个冷进程从原持久 owner 恢复至少 600 个 Tab 和 160 条 Survey 保存页，并与一个约半核的后台线程竞争。回执核对后台线程在请求与首帧之间消耗的 CPU 时间、首帧附近的活动和每个已保存的原身份。受压冷进程从 Main 收到本地快页链接起须在 3 秒内看到准确画面、3.5 秒内接收输入。验证还须能用准确身份重新打开原本未呈现的已保存页。Verify 日志记录两轮首帧、受压输入耗时和负载规模。用 `--mutation delay-system-page` 验证首帧预算能捕获慢路径。

## Provider 输入边界回归

行为真值只归[输入环境判定与复用边界](../design/behavior/agent-capabilities-and-messaging.md#输入环境判定与复用边界)；本节规定如何验证，不另定义输入许可或 Provider 能力。

- 通用 Core 回归从实际注册表取得 Provider 定义，验证集合非空，使用原终端编码和公共输入提交／查询 owner。对可选原生准备贡献注入失败后，核对原操作的准确目标、key、等待原因和未认领事实，确认没有转写终端或重放；再验证同一健康 Run 的独立人工输入可用，错 Run 仍拒绝。Runtime 字节端口与 Provider 协议端口的夹具边界明确记录。
- Provider 自身的准入条件以其受支持协议逐项举证。构造附带观察缺失、但必要事实仍由准确原协议确认的正例，以及目标、权限或冻结对象真实变化的反例；通过实际消费者核对原操作、接纳与未知结果。能力隔离和对象核验的变异遵循[授权边界验收](#授权边界验收)，对应断言须能识别错误决策。
- 注册表驱动测试证明通用 Core 隔离边界；注入的原生端口不证明该 Provider 的真实 CLI 已有此能力。原生协议、版本与真实输入回执仍各自取得同源证据，不能从一种队列或一种终端计划推广到所有 Provider；缺少协议资格如实保持未知或未支持，不为取得绿灯增加隐藏输入通路。

## 工作面键盘与地址验证

工作面快捷键的判定及落点解析使用原纯函数，组件负责实际注册与 `preventDefault`。静态渲染不会运行 effect，因此既验证判定，也验证生产接线；删除注册调用须使断言失败。不同平台与终端作用域键按真实键位比对，不能凭惯例猜无冲突。

地址失败与恢复命令给出的下一步，按动词逐行经实际 CLI parser 验证对象、动词、必填参数及转义，也须核语义是否对应真实失败分支；`send` 与 `inspect` 的必填项分别校验，不能共用一条粗形状断言。复制与错误回执共用出口时，两侧使用同一个校验函数，并各自断言检查行数的下界，证明实际检查集合非空。文案方向用语义断言钉住：`self` 多位置歧义的提示必须点名 `self`，能与显式 ID 分支区分；只断言形状抓不到措辞张冠李戴，也不以错误码名字猜含义。修「断言太粗」时，回查同一条断言里是否还有第二处粗糙。

## 对话阅读的验证与性能测量

纯序列、布局事务、卡片与宿主控制器的重构，以及渐进阅读的性能改动，按下列方法验证；接口影响按[公共能力贡献约定](../guides/public-capability-contributions.md)判断。

验证按承诺的结果区分：统一序列保持原顺序、贡献与定位；呈现事务覆盖跨贡献变更、跨过程选区、没有 Reader 的共同消费者及迟到操作；共同组件覆盖两端的差异能力、完整复制、两个按钮交错操作及切换来源；输入控制器覆盖失败与未知、重连、切换与原操作核对。删除真实保护或接线的实现变异必须使对应场景变红（方法见[任务验收与假绿防护](#任务验收与假绿防护)）。

渐进阅读分别测量「下一段何时可读」和「数据到达后主线程做了多少工作」：记录读取、组装、提交的时刻，长任务、帧耗时、节点规模与锚点偏移；使用折叠过程密集、长正文或已展开过程两类长会话，并核对隐藏位置、无关 Session 的输出和双向返程。受控批量输入先以原 Provider／Store 的准确回执确认准备完成，输入状态处理与阅读呈现的成本分别记录。新增正文只有进入原接受窗口后，才能比较挂载成本；待保护帧尚未呈现时的零挂载不算优化收益。首段可读正文与长答案完整呈现是两个指标，不能互相代替。源码里有 memo、分页或虚拟化都不是性能通过的证据；文档审查只证明设计与事实边界，不代替实现、真实产品或安装验收。

成本比较保留原长任务的时长和时间条目。观察到的阻塞量按每项 `max(0, duration − 50ms)` 相加，复用[阻塞部分的定义](https://developer.chrome.com/docs/lighthouse/performance/lighthouse-total-blocking-time)，但不冒称 Lighthouse 的页面加载窗口，也不沿用它的评分阈值；只记录超过门槛的任务时，整项时长不代表全部任务成本。全部工作另以原生 `timeTicks` 的任务占用墙钟度量：「真实起点到终点」与「首次可读原样本到同一终点」两个窗口分别比较，不能用前段节省抵消连续阅读的增加；它不是 CPU 时间，重叠的子类不相加，采样开销不扣除。首次可读延迟、帧与长任务分布仍独立保留。

测量起止点在正式样本之前固定。Current 原状态完成后的两个绘制帧之后，依次读取呈现快照与原生最终计数，保留各自的真实端点，不把两个独立读数称为同一时刻。Observer 快照先排空当时已完成且已入队的条目；当前快照任务及其后到原生端点之间的任务不保证在该集合中，须声明覆盖边界。旧的失败不按新口径回算成通过；任何窗口或指标持续退化、超过同基线样本的波动时，仍须调查并阻止性能通过。

### 连续阅读的配对验证

对话连续读取用 [独立 Electron 验证](../../apps/desktop/scripts/verify-conversation-progressive-reading.mjs) 核对原 Session、Run、草稿和选区。首读与旧页成本从准确的候选工作树依次执行 `node apps/desktop/scripts/verify-conversation-progressive-reading.mjs --continuity-sample <证据目录>`，在长正文和密集折叠过程里核对同一套测量点。结果保留原记录、Core 页回执、实际 DOM、Renderer 长任务和翻页请求数。

共同阅读面的[移焦用例](../../packages/client-ui/test/conversation-presentation.test.tsx)从空态开始，验证首个过程获得焦点后，单靠移焦就能放行暂留的更新。Hosted Mobile 的重连用例先等新连接读到原记录和完整切点，再区分直接呈现与焦点保护。只有后者且实际观察到过程失焦、原草稿框获焦，才计为移焦恢复证据。两条路径最后都复核原正文末行可见且可命中，草稿不变。

延迟预读要在窗口仍能容纳相邻页时验证，随后再连续上翻。越过容量后，通过原来的返回最新入口核对同一来源切点。重开后在尾部选中正文再追加，复核原节点、选区和选中行的位置。两端的[跟随用例](../../packages/client-ui/test/conversation-follow-policy.test.tsx)另覆盖上方内容增高、外部选区和解除选区前主动上滚。[窗口交接用例](../../packages/client-ui/test/conversation-view-custody.test.tsx)核对定位取消、观察未完成时切换失败后，原窗口是否仍从原切点追读正确来源。

用 `node apps/desktop/scripts/verify-conversation-progressive-reading.mjs --direction-input <证据目录>` 核对真实 Electron 中 Chromium 接受的 PageUp、模拟触摸与滚轮事件是否伴随原游标请求和可读正文，另验收满窗返回及新进程恢复原 Run 和草稿。记录分两步。预读可以保持锚点不动，先核相邻页已提交。继续真实手势后，核相邻原记录的正文片段实际进入视口、文字可见且未被遮挡。回尾后追加正文，核同窗继续跟随。准备完成至继续滚动之间的固定观察期单列，避免计入手势至正文的等待。

#### 配对和复算

将相同 fixture 和 Electron 版本的原基线与候选配成至少三组，交替运行顺序。`node apps/desktop/scripts/verify-conversation-continuity-costs.mjs --input <配对文件>` 读取 JSON 的 `pairs`，每项的 `baseline` 与 `candidate` 指向各自 `receipt.json`，`restart` 指向同一候选的方向与重启回执。检查器核对实际候选和样本身份，同时比较从原 Activity 启动呈现与从第一条读取请求起算的最新正文时延，并输出追加、回翻、分位数和观察到的波动。

确定性成本另验。`pnpm test:fast` 编译后通过 `pnpm test:conversation-reading-cost` 运行分片与 [Core 阅读成本套件](../../packages/core/test/vitest.conversation-reading-cost.config.mts)，持续检查确定性工作量上限。

交付检查要求候选测量和隔离进程重启回执对应当前工作树的 Git HEAD，配对运行时段互不重叠。各轮配对与恢复使用相同的测量夹具，包含进程引导、来源生成和长任务采集。所有配对使用同一 Electron 版本。历史回执用采样时的同版检查器加 `--offline` 复算。该选项仅解除当前 HEAD 绑定，仍校验夹具指纹和当时要求的观测。隔离进程不能证明用户原工作面的重开结果。

#### 回退判据

每轮都检查相邻正文可见后固定观察期内的长任务阻塞和最长帧间隔。按场景逐对比较继续滚动到相邻正文可读的时延及期间的长任务阻塞。仅纳入双方都确实继续滚动的配对，至少三对且覆盖两种执行顺序才判持续回退。任一侧已经可见时，保留该轮手势和正文证据，不填零，也不丢弃同场景的其他可比配对。布局耗时和次数用于定位。

计时轮的事件标记只记录时间与事件详情。首读、追加和翻页从原记录的实际正文取得时点，正文占位和展开按钮不计。截图由独立行为或图审场景采集。追加正文可读后，保持同一个可见阅读窗直到 250 ms 后真实 rAF 到达，再发送 Earlier 输入。Earlier 正文出现后，对同一阅读窗继续观察 250 ms。两个阶段分别衡量已可读后才发生的卡顿，阶段之间的探针等待不并入独立阶段指标。阶段报告保留完整帧间隔和各阶段内的长任务阻塞，排除原 Activity 意图之前的工作。

全程帧间隔 P95 和 P99 用于诊断。交互提早完成会减少平滑帧，可能单独抬高这两个分位。交付检查比较各用户阶段的最长帧间隔、超过 50 ms 的累计帧等待和长任务阻塞，并检查首次帧等待。各项沿同场景、同阶段的配对波动判断持续回退，单次波动保留为诊断。正文可读时延、读取次数和传输量独立验收。Verify 先运行[流畅性判定测试](../../apps/desktop/scripts/verify-conversation-continuity-costs.node-test.mjs)，覆盖过早翻页与反复出现的追加后卡顿。涉及主线程或可见阅读提交的高风险改动，交付另核对固定候选的 Electron 配对回执。

### 分级过程阅读的测量口径

过程缩略索引的故障验证沿私有 SQLite、公开 inspect 和实际消费逐层核对。只撤掉目标版本的窄头，分别观察预算内补提、超预算缺口、一次补建后再次打开、同屏正常正文，以及打开精确旧原文期间更晚版本到达。SQLite 记录实际取得与解码的字节和冷连接页未命中。用 `node apps/desktop/scripts/verify-conversation-progressive-reading.mjs --tiered-reading --scene=tier-gap` 验证 Desktop 与 Hosted Mobile 的同一原文入口、独立子窗、关闭后的焦点、原正文、原 Session 与草稿。原写丢失、串版、原位正文不可读或隐藏步骤随正常首窗搬运属于交付阻断。同一动作的偶发时延波动先按一致条件复测，轻微视觉差异走常规评审。

`node apps/desktop/scripts/verify-conversation-progressive-reading.mjs --tiered-reading` 在真实 Electron Desktop 与 Hosted Mobile 的隔离工作面，比较同时放大步骤数和载荷的两组输入。覆盖折叠、首批步骤、单步原版本及重开的 Session 和草稿。折叠组的节点和编码字节按组观测，同屏可见消息与独立来源完成顺序造成的整窗变化另记。定位原因时一次只放大一个成本因素，例如步骤数、单步载荷或切点后的无关记录。来源侧分别记录 SQLite 查询及页缓存计数、Provider SDK 原文件读取调用／返回字节和原版本。整组响应、首帧、后续分片、源字节和实际 DOM 是不同观察点。历史对照见[分级读取案例](../casestudy/conversation-tiered-reading.md)。

| 指标 | 起点与终点 |
| --- | --- |
| 最新正文首次可读 | 原阅读面被打开或取得呈现资格 → 原最新正文的可读段进入视口。另记首个读取请求到同一终点，以定位启动、取数、组装和呈现分别花了多久 |
| 打开会话后可输入 | 分别从 Focus、Space 打开同一原 Session → 同一 Composer 的第一次测试键入进入可见草稿。独立记录首段原正文可见的时间、各来源读取次数和处理期间的长任务。分别覆盖仅聚焦、方向键召回及打开历史搜索，验收在隔离工作面保护原草稿、选择和输入身份 |
| 相邻页、返回最新 | 真实手势抵达边界或点击导航 → 同一来源与读窗中的准确相邻正文或已确认的最新正文可见。携带原位置，另记手势之后的请求数与锚点偏移 |
| 展开组、展开单步 | 用户动作 → 原组首批步骤标题可见，或所选步骤标题和原正文起始同时可见。完整长文呈现另记，含轮询开销的夹具值标明观察方式 |
| 可靠性 | 每次具备前置条件的原动作按准确目标记一次。主动取消单列，其余原动作是首次正确完成率的分母。发生首次失败且执行重试的原动作是恢复率的分母，其中恢复到准确原目标的动作计成功，另保留未重试的数量。记录局部失败、错误结果、恢复耗时和预先声明的观察边界内是否仍无进展 |

按动作、宿主和来源标明条件，区分首次打开与重开、来源健康与挂起。时间对照沿[同输入配对方法](#gate)记录候选身份、样本数、范围与波动；样本少时保留各次耗时，尾部结论需要足够样本。受控故障用例的通过率只描述该组用例，生产可靠率须有实际动作分母。确定性的身份、顺序、工作量与上界应在既有测试内断言。墙钟明显或持续退化按前文配对判据调查，单次计时波动和一次截图不升级成门禁。

### 按变化选择回归用例

下表按[评审严重度](#评审严重度与未完成项)定级。组合输入按所改 owner 选择，同一不变量在最快权威层反证一次，再沿实际产品消费者证明接线。影响公共行为、回执、发现或路由时验证受影响的 RPC／CLI。不同故障状态共用同一实际出口时，优先验证能同时覆盖出口与影响的场景。

| 受影响路径 | 最小用例与观察 | 常见失败定级 |
| --- | --- | --- |
| 首开与双向回翻 | 准备有最新正文的满窗，越过容量后暂停来源读取，用反向滚动和点击返回最新两条实际路径回到已确认正文。核对原 Session、相邻原记录、顺序及有限请求 | 正文永久丢失或原身份丢失是 P0。正常阅读路径稳定错序、重复或无法返回是 P1，按实际影响上调 |
| 分组、位置、原文 | 原生和 captured 混合，组中夹一条直接可见消息和一次失败。翻到上一批、精确定位至首批外，并在更新到达后展开同一冻结原版本。按有序记录身份及版本对照；分片仍服从真实字节预算 | 跨 Session 串读或越权是 P0。正确作用域内的误归来源、漏项、错序、错误版本或不能展开是 P1，按实际影响上调 |
| 来源局部故障与重开 | 单个来源挂起或明确失败，另一已确认来源可读。迟到结果仅接入原读窗，恢复读取沿原位置。涉及恢复原工作面时重开进程核对原 Session、Run 和草稿 | 失去健康能力、原工作面或草稿是 P0。局部恢复被卡住或状态误报是 P1 |
| 时间、数据与渲染成本 | 固定可见正文，放大折叠组或无关历史，核对步骤正文及节点未进入折叠层，展开页有界，另对照准确正文的可读延迟 | 正常规模持续卡顿或确定性成本合同失守是 P1。有界小尺寸遮挡、轻微位移等按影响记 P2／P3 |

合入使用受影响路径的最短真实证据。完整跨端跑法用于共享逻辑、跨宿主接线或主要性能改动；独立视觉证据随实际可见修改触发。现有用户库补建、安装后原工作面和物理设备验收各自保留证据边界。

## 动态视觉的浏览器成本验证

[动态视觉的渲染边界](../design/presentation/shared-rules.md#动态视觉的渲染边界)以实际 Native Renderer 的样式、布局、绘制与输入证据验收。happy-dom、mock 几何、React commit 计数、CSS 属性检查和静态图各有用途，不能证明浏览器逐帧成本或隔离。动态过程和小尺寸品质仍沿原视觉评审，不以性能通过代签。

持续共享动效的新增或相关修正，应在实际产品组件、原样式与主要交互消费者共同工作的场景验证：保原动画及必要状态／指针响应，固定可见实例数与输出负载，分别增加无关留存工作面的规模和相关可见动态实例，核对局部工作、传播范围及成本增量。涉及 Terminal 时包含真实 xterm 的持续输出、滚动和组字输入，不以空 replay、Activity 面或拒绝写入的桩代替该消费链；测试使用隔离 fixture，不向用户的健康 Run 注入探测输入。

候选与基线绑定实际 Renderer／构建身份、场景规模、观察时段及工具开销；结合 Layout／Style／Paint 失效来源与范围、耗时和输入／滚动响应判定，缺测明确未知。根为 `#document`、`partialLayout=false` 或 `totalObjects` 不能单独证明所有节点逐帧重排，也不能单独作为失败阈值；成本判据按要保护的交互和无关规模增量制定，不将某台机器的一次耗时写成永久预算。修复的承重变异须撤销真实隔离／局部化机制后使同一成本判据变红，恢复后通过；不能靠停掉动画、强制 GC、删掉留存面或只检查 `contain` 字符串得到绿。纯规范修改按文档验证，不宣称这些实现资格已存在。

有长静止阶段的周期动画须覆盖完整自然周期，核对原生呈现政策、实际部位矩阵与最终像素继续变化；像素范围按实际位图与 CSS viewport 的比例换算。只看动画处于 running、合成层理由或短静止时段，不能代签真实运动与成本。浏览器完整管线另观察 Layerize／Commit／Intersection 等阶段，主线程总工作按同进程、同线程任务区间去重，不叠加父子事件的 inclusive 耗时；局部 Layout 通过不代签合成或全页成本。诊断替换树时排除重复动画干扰，正式验收始终使用单一生产树；背景成本改善不代签原活跃终端的冻结已经解决。

# 性能技术剖面

先确定要解释的现象。底栏 Performance 显示[内置工具脚本](../../apps/desktop/resources/toolkit/performance.mjs)消费 `system metrics watch` 后发布的结果。

- 工具没产出结果时，用 `toolkit inspect performance` 查这次执行。工具故障不能证明目标进程空闲。
- 要看资源占用，直接用 `system metrics get` 或 `watch`。按下表选择对应来源和分母，不能把不同口径的 CPU 百分比相加。

资源面板行为见[资源观察、诊断与释放](../design/behavior/settings-and-observation.md#资源观察诊断与释放)。操作与参数见 [Core system 指南](../../packages/core/guides/modules/system.md#resource-metrics-and-captures)和当前 CLI help。

## 从进程到调用者

先确定症状出现在哪个构建、哪个进程、哪段时间。Main、主 Renderer、Browser、GPU、Agent Run 和 Runtime 各有自己的成本。核对同一来源、同一实例的读数后，再决定要看函数、渲染管线还是对象持有关系。

| 层 | 当前 owner 与消费者 | 能回答的问题与边界 |
| --- | --- | --- |
| App 进程 | [ProcessResourceSampler](../../apps/desktop/src/main/process-resource-sampler.ts) → [metrics port](../../apps/desktop/src/main/resource-usage-control.ts) → 公共 metrics／Performance | 单进程 CPU 取同一 PID 和创建时间的累计 CPU 差分，以一个逻辑核为 100%，`intervalMs` 给出实际间隔。进程组先逐次合计，再取窗口内峰值。`rssKib` 是 Electron 最新工作集。 |
| Run 子树 | 同一采样器读取本机进程表，按 Core 提供的 Run 根 PID [归并子树](../../apps/desktop/src/shared/process-usage.ts) | CPU 来自 `ps` 的 `pcpu` 读数。Run 总 CPU 先按同批 PID 去重合计，再取窗口内峰值；总 RSS 取最近一次合计。跟踪的根有缺失时，总量未知。 |
| Host 环境 | [HostResourceObserver](../../apps/desktop/src/main/host-resource-observer.ts) → 原共享 sampler／diagnostics → metrics／Performance 总览 | 全 Host 容量口径的区间 CPU、物理内存、平台 Swap／压力与准确接口吞吐；不相加物理／VPN 流量，不归因给 App／Run，不从空闲内存猜压力。卷容量仍来自原 Main home 卷观察。 |
| Renderer 业务活动 | [renderer-performance](../../apps/desktop/src/renderer/src/lib/renderer-performance.ts) → 原 metrics Renderer source | 状态检查、提交、写入、交互与观测成本；检查次数不是 CPU，parser callback wall time 不是纯解析成本。 |
| V8 函数样本 | [RendererV8Profiler](../../apps/desktop/src/main/renderer-v8-profile.ts) → 原 metrics capture → [共享分析器](../../packages/core/src/v8-profile-analysis.ts) → [Performance](../../apps/desktop/src/renderer/src/components/performance/PerformanceCapture.tsx)／[本机分析](../../packages/core/src/v8-profile-analysis-cli.ts) | 原生成脚本的 self／inclusive 权重、行列和调用者；不保证原 TS 模块、全部 native 或 worker CPU。 |
| 浏览器管线 | [RendererTimelineTracer](../../apps/desktop/src/main/renderer-trace.ts) → 原压缩 trace | 原线程上的脚本、Style／Layout、Paint 与合成事件。按实际 PID／线程和区间去重；没有调度 CPU 数据时，事件 wall time 不能代替线程 CPU。 |
| 内存 | [AppMemoryEvidenceOwner](../../apps/desktop/src/main/app-memory-evidence.ts)；Renderer 的 [memory inspector](../../apps/desktop/src/main/renderer-memory.ts)、[allocation sampler](../../apps/desktop/src/main/renderer-allocations.ts) 与 [heap owner](../../apps/desktop/src/main/renderer-heap-snapshot.ts) | Main 按自身进程生命周期留存 Electron 工作集的采样峰值，分别报告采样和写盘状态。Renderer 可显式读取 heap／backing 计数、窗口内存活的采样分配或对象持有链。这些口径会重叠，无法合计为 RSS。 |
| 现场组合 | [PerformanceSceneOwner](../../apps/desktop/src/main/performance-scene.ts) → [安全诊断投影](../../packages/core/src/performance-scene-evidence.ts) | Scene 串行采集，各阶段分别保留目标、区间、原件和结果。`performance.scene` 按原 captureId 查阶段摘要。原件由 `system metrics scene inspect` 读取。 |

公共 metrics 按订阅采样。每个周期独立读取 App／Main，进程表最多一次扫描在途。扫描完成只更新进程树结果和来源时间，随正常周期发布。

| 读数 | 解释 |
| --- | --- |
| 首帧有 App 数据，进程树仍 `pending` | 子树尚未取得，不能按零计。 |
| 多帧复用同一来源观察 | 按该来源观察时间去重，不能把发布次数当采样次数。 |
| Renderer 超时，仍有 `stale` 数据 | 保留原窗口读数和失败原因。App 进程表可以独立更新。 |

最后一个订阅者离开时结束本轮观察，迟到结果不能写入下一轮。Main 的 App 内存峰值由内存证据 owner 独立采样。

Renderer 记录终端写入到回调的墙钟时间，字符串按 UTF-16 code units 计，二进制按字节计。累计量和时段统计共用一次记录，记录器仅为慢样本保留原归属和载荷大小。要定位停在接收、回放还是揭示，沿[终端字节与附着链路](terminal-runtime.md)核对原 Host、Session、Run 和视图，并从[终端异常留证](../design/diagnostic-evidence.md#terminal-呈现异常的自动留证)回查事发前后。回调完成只确认解析，屏幕呈现需要独立观察。

保留工作面的通知沿原 Session 集合发布。单行替换登记准确的前一集合，通知层只读该 Session 对应的订阅；整体快照或跳过中间集合的发布按实际前后集合比较。记录不持有历史集合，业务读取仍取 Store 当前事实。

Focus 接收单条时间线变化时，复用 Store 标出的变化位置。若同时更新会话，两处变化必须指向同一张卡片。跳过中间版本、身份重复或展示依据过期时，按当前事实复核。固定活动量并增加闲置会话，分别检查无关会话的读取次数和结果发布成本。

列表中出现父子关系后，独立的根卡仍沿用普通卡片的呈现。只给子卡、有子项或有跨组引用的卡片提供树形分支。用[已访问的离屏卡片](../../apps/desktop/test/focus-timeline-cost.test.tsx)核对单卡更新引起的实际提交，同时检查折叠、展开和草稿。

Focus 卡片和 Space Tab 共用 [工作面切换记录器](../../apps/desktop/src/renderer/src/lib/tab-switch-observation.ts)。原 Region 宿主确认落位，TerminalView 分别提供逻辑可见、揭示和输入门，其中 `terminalVisibleMs` 到 `terminalMs` 可区分视图等待与视图内等待。记录使用同一 Renderer 的单调钟，以入口处理开始为基准。终端文字可读和用户输入回执沿[实际使用验收](../design/behavior/settings-and-observation.md#操作成本与当前卡顿)独立核对。

Focus 导航、菜单和讨论入口共用原位置解析。选定原 Tab 与 Region 后，导航复用空间目录的来源规则，语义投影只读该 Tab。仍需选择位置时，同一解析器检查全部可选 occurrence。只有展示工作面的消费者构建展示投影。再次选择已确认的同一位置时，Store 保留原焦点引用。

需要定位成片重算时，给单次 `system metrics trace capture` 加 `--style-invalidations`，对应 JSON-RPC `system.metrics.trace.capture` 的 `purpose: "style-invalidations"`。与分配器采集互斥。建议先录 1000 ms，写入本机私有新文件。Main 在原时间线上追加节点失效、display lock 和 accessibility 类别，沿用原来的目标、时限、容量、清理与完整性校验。节点名和属性可能暴露页面内容。旧服务拒绝新用途时保留该错误，不能悄悄改录普通时间线。

分析时先以 PID 和线程锁定原 Renderer，按原时间戳核对 `ScheduleStyleInvalidationTracking`、`StyleRecalcInvalidationTracking` 和 `StyleInvalidatorInvalidationTracking` 的目标节点、原因、选择器片段与栈。再对照 `UpdateLayoutTree`、布局对象增删、屏外内容的跳过与恢复、后续 `RunAccessibilitySteps`。无障碍工作可能跨帧。首个调度点不能单独证明哪次修改放大了范围。用同一输入去掉单个触发因素再恢复验证，关闭额外追踪另测耗时。缺少某类事件时不推断该工作量为零。

若样式阶段报告的元素很少而排版耗时较高，还要数同一线程上嵌套在 `Layout` 内的 `StyleResolver::ResolveStyle`。`Invalidation set invalidates subtree` 里的选择器可来自不同界面。用同一节点核对伪类、失效集合与受影响子树，在重新加载的页面上验证修改。无障碍序列化耗时和树中实际变化的节点数分别记录。

窗口跨过宽高断点时，如果根节点出现 `PropertyRegistration` 并伴随整页重算，先对比断点两侧和同侧的等量缩放。Electron 的[桌面样式构建](../../apps/desktop/scripts/viewport-media.ts)在原声明位置用 `if(media(…): …; else: revert-rule)` 表达尺寸条件。这样 Chromium 可以按使用条件的元素更新，条件失效时恢复原有级联。只转换 Desktop Renderer 与 client-ui 的普通规则，媒体类型、嵌套规则、关键帧和第三方样式保留原文。升级 Electron 或调整样式构建时，运行[窗口断点回归](../../apps/desktop/scripts/verify-viewport-media.mjs)，对照同一份样式的计算值、资源加载与解析次数。

Focus 的回归场景覆盖两种触发方式。等值改写分组的偏移、宽度和列数，核对网格几何与重算元素数。再勾选、取消同一张卡片，核对[工具条和末行空间](../design/presentation/focus-context.md)同步变化，且两次均不使看板整棵子树失效。

显式 Renderer 时间线请求 Chromium 的 `devtools.timeline.stack`，在平台实际提供时保留脚本触发样式或布局的调用位置；它不是完整 CPU 采样，也不保证每个事件都有栈。节点级 invalidation tracking 不属于默认录制。回执的 `requestedCategories` 保存原 producer 当时请求的类别与顺序，不与当前 reader 的录制列表强制相等；读取旧原件不能补造当时没有的栈。调用栈中的名称和 URL 只随原显式材料导出，不写入普通安全诊断投影。

各层沿原公共 owner 接线。分析器是无 IO 的便携纯函数，不持有 Session、进程、debugger 或历史；本机 CLI 只转换用户明确指定的导出文件，不创建另一套服务事实。[Performance 本机导入](../../apps/desktop/src/renderer/src/components/performance/PerformanceProfileImport.tsx)通过用户选择的 `File` 读取有界原字节，复用同一解析、加权分析和技术摘要；[共享视图](../../apps/desktop/src/renderer/src/components/performance/PerformanceProfileView.tsx)同时服务原现场和导入结果。文件选择与下载归 client，Core 不引入文件系统或 UI 服务。

### 核对一次提交和一次工作面更新

在同一进程的 `prompt-submit` 记录里，`provider-send` 包含发送前复核与等待原生协议回执。支持细分的 Provider 另记 `provider-send-check` 和 `provider-request`。前者包含同一已认证连接上的并行只读检查，后者从进入协议调用算到结果或异常。缺项表示没有该观察。不能把子项与外层累计相加，也不能从回执时间推算首条回复时间。可用[输入通道回归](../../packages/core/test/input-lane-evidence.test.ts)检查经过 Hosted、公共指标与 Toolkit 的同一条记录。

`input-receipt` 累计同一次提交中的回执处理时间。可选的 `input-journal` 记录原消息日志记账与确认耗时，`native-receipt` 记录将原生结果写入 Session Store 的耗时。复查原提交时还可能读取先前回执。两项已计入外层，缺项表示未观测到该步骤。

重新交付等价的 Session Tab 快照时，原工作面可以保留。用[隐藏会话回归](../../apps/desktop/test/hidden-session-presentation.test.tsx)对照同一时段的真实 Run 移除、其他面板的提交和同址替换后的新内容。单凭长任务和某次提交落在同一采样区间，无法判定调用栈。

Survey 和 Recall 退到后台后，主窗在同一布局内改变宽度，不应仅因窗口按钮被重新创建而刷新两边的列表。用[工作面切回试验](../../apps/desktop/test/survey-surface.test.tsx)分别核对主窗渲染次数、两边的标题栏渲染次数、原按钮节点和切回后的实际更新。这个计数只覆盖该触发条件，不能替代 Chromium 的样式、布局和无障碍更新时间。

## 函数样本的解释

分析器保留原调用树和 `timeDeltas`。self 权重只分配到实际采样节点，inclusive 权重再沿树聚合；父子 inclusive 不能相加计算总工作。脚本热度按原 URL 聚合，属于生成脚本，不能从 bundle 名推断 React 组件或业务模块。

技术摘要分别报告 profile 的原始起止时长、样本数、加权时长、最大样本间隔及末次样本至结束的未代表尾段。权重超过原区间时保留负尾段和异常，不裁剪或归一化成正常；这些数字都不是进程 CPU 覆盖率或丢样率。idle 和 GC 仅识别精确 V8 合成节点，其余无法归属的样本保持未知；四类只分 self 权重。

GUI 与离线分析共用 `agentmux.v8-profile-analysis.v1` 技术摘要。派生摘要限制展示行、调用者深度和标签长度，报告省略并保留原文件。

本机报告保留输入原字节 SHA。要归属到进程和构建，须另行关联捕获回执。裸 `.cpuprofile` 及文件名都不能证明 PID、进程创建身份或构建归属。默认诊断封套只读安全投影，不自动记录、上传或向普通查询扩散函数名、原 URL 或源代码。

## 复用成熟分析工具

[Electron 性能指南](https://www.electronjs.org/docs/latest/tutorial/performance)和 [VS Code 性能排障](https://github.com/microsoft/vscode/wiki/Performance-Issues)采用先找高成本进程、再分析 profile 的路径。这里复用平台采集，不引入常驻探针或第三套 profiler。

- 函数树和对象持有链分别交给 DevTools CPU／Memory；显式离线 profile 也可用 [speedscope](https://github.com/jlfwong/speedscope) 查看。通用查看器不证明构建或对象身份相同。
- 跨线程 timeline 使用 [Perfetto UI／Trace Processor](https://perfetto.dev/docs/analysis/perfetto-sql-getting-started)；固定查询和原材料能够复现分析，避免临时手工累加嵌套事件。无原调度数据时不输出推测的线程 CPU。
- source map 只有与实际 bundle 内容绑定才可用于源码归因；当前构建未生成这样的映射，不能拿当前 checkout 解释旧包的行列。

## 逐轮响应耗时

用 `amux agent history --host HOST --session SID --source native --kind turn-timing --limit 30` 查询。先按 `turnStartedAt` 区分原生回合，再看其中从 1 开始的响应序号 `ordinal`。即使只返回尾部，序号仍相对原回合。时间戳为 Unix 毫秒，时长为毫秒。下表给出 Codex 证据口径。

| 字段 | 观测区间与限制 |
| --- | --- |
| `reportedAt`、`outputTokens`、`toolCalls` | 原生响应计量回执时刻、输出量和关联的函数或自定义工具调用数。回执时刻可以早于工具完成。 |
| `engineMs`、`generationMs` | 同线程、回合与响应的非预热单引擎关键路径。分别取 `engine_iapi_total_ms` 和其中的 `sampling_and_stream_total_ms`。后者含流式阶段。旧受管进程可能只报告后者。 |
| `firstTokenMs` | 完成回执的整轮首 token 时长，仅列于首响应。 |
| `localResumeMs`、`preparationResumedMs` | 回合开始或前组工具最后一个结果至准备事件的墙钟，以及该事件单独报告的 `resumed_us` 换算值。前者含未细分的本地等待。 |
| `firstOutputWaitMs`、`connectMs` | 准备事件到同一首项开始。其间只认一对非预热连接开始与 101 确认。握手无法代表整轮网络耗时，连接复用也不能记成零延迟。 |
| `outputWindowMs`、`streamMs` | 同一首项开始至最后一项的原件记录时间，可能含本地落盘。另有唯一末项完成事件时，另报首项至该事件的流式区间。 |
| `toolWallMs`、`toolDispatchMs`、`toolHandlerMs` | 调用至原结果的区间并集。所有调用均有原执行回执时另报派发与处理总和，并发时总和可能超过墙钟。 |

加 `--timing-details` 后按证据增加以下字段。旧客户端仍可读取默认结果。

| 字段 | 观测区间与限制 |
| --- | --- |
| `reasoningObservedMs` | 同一响应中全部推理项在客户端从开始至完成的区间之和。依据原线程、回合、项 ID 与类型配对。遇到缺项、重叠或逆序则省略。不能当作纯推理时间。 |
| `reasoningReceiveWaitMs`、`messageReceiveWaitMs` | 分别累加推理项和消息项完成事件上直接记录的 `codex.response.receive_wait_ms`。只覆盖这些事件的等待，可能包含服务端工作，与项区间重叠。 |
| `repeatedToolCalls` | 当前响应中与本轮先前调用的类型、命名空间、名称和原始输入完全相同的次数，包括同响应较早调用。尾页仍从本轮开始比较。没有调用或比较依据不全时省略。不解析脚本子命令，不持久化输入摘要。 |

`--timing-retries` 在上述详情外增加两个可选计数。每个原响应自上一个用量回执之后至当前用量回执（含）为一个观测窗口，首窗从轮次开始之后算。只计原线程、轮次、采样请求和错误处理范围一致且已安排的流重试 `responseRetries`。其中标记请求超时的次数另列为 `requestTimeoutRetries`。这两个值可能覆盖工具执行期间的事件，不能相加。单次 HTTP 发送失败、退避计划和实际等待时长均不从次数推算。没有匹配证据就省略，日志轮转或采样截断后仍可读取原响应。没有另存日志或请求内容。

排查请求长尾时，先数清各字段在本次原始响应中的覆盖条数。保留的旧后端可能只给生成时钟。混合写入时可从[短期表补录](../design/behavior/persistence.md#引擎计时缓存)，缺失时不要用另一个响应估算。首 token 计时从整轮起点算，不能再叠加首项等待或准备时间。

回合与响应依据原件确定，日志只能补充计时。建连、首项等待、引擎和输出区间有交叠。缺少传输两端的同步证据时，不能从差额分离服务端排队、推理或网络往返。见[三次渠道回复的实测](../casestudy/feishu-silent-after-host-update.md)。

按原件截点逆读最近 32 MiB，最多处理 4096 条候选记录，只对请求尾部查[响应摘要](../design/behavior/persistence.md#引擎计时缓存)。仅当原件在原执行环境的原生目录内，才按线程与时间索引只读查询原生日志。最多 64 个窗口、共 1024 行和一条越界探针，每条相关日志上限 4096 字节。窗口不完整时不取局部匹配。无索引、来源不可读或日志已过期时保留其余可证指标。普通历史和用量采样不走这条日志读取路径。

## 当前可观测边界

内置函数采集覆盖 Renderer V8 主目标。Main 尚无对应入口；原生栈里的匿名 JIT 地址不足以定位 JS 函数。Worker、GPU 和系统压力各查对应来源。一次 RSS 回落或对象计数稳定也不足以判断长期泄漏。

性能材料只覆盖当时实际发生的操作和负载。比较同机直接运行 CLI／TUI 与 AgentMux 的打字、输出和滚动，沿[活跃终端的 P0 基线](../design/behavior/terminal-reading.md#terminal-连续向上阅读历史)；判断资源压力或重启后原身份与工作面能否恢复，沿[低资源下的 P00 合同](../design/behavior/shared-rules.md#低资源下的正确性与可恢复性)。采样器返回成功只证明本次取得了相应读数。

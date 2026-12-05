# AgentMux 测试策略

按改动选择验证层，按实际观察确定结论。这里定义验证方法和证据范围。某次候选是否通过，要看对应的运行记录。

| 要解决的问题 | 入口 |
| --- | --- |
| 怎样从需求选场景，怎样判定任务完成？ | [场景推导](product-behavior-validation.md) · [变异、调用链与假绿防护](#任务验收与假绿防护) · [授权边界](#授权边界验收) |
| 跑哪些命令，怎样隔离和清理？ | [分层命令](#suite-分层) · [组合验证与隔离](#gate) · [模块质量门禁](#模块质量门禁) |
| 如何验证真实工作面与恢复？ | [Shell 与 Desktop](#shell-与-desktop-的验证义务) · [空间 CLI](#agent-first-space-cli-的私有纵切) · [重启与恢复](#真实重启与恢复) · [界面行为](#界面规则与真实行为) |
| 怎样证明性能和故障边界？ | [定向成本测试](#定向成本测试) · [资源与故障](#资源与故障证据) · [对话阅读](#对话阅读的验证与性能测量) · [动态视觉](#动态视觉的浏览器成本验证) · [证据边界](#证据边界) |

## 权威边界

AgentMux 验证 Core、客户端和 ctxmux 的公共行为。不要读取 ctxmux 的私有协议、数据库、PID 表或模块。PTY、Replay、Signal 与 Stop 的底层正确性由对应版本的 ctxmux 源码测试验证。AgentMux 另须在仓库外安装打包产物，证明组包和接口映射保留了这些能力。

从[制品合同](../../packages/core/src/ctxmux-artifact-contract.json)定位平台，再核对随包 manifest（[darwin-arm64](../../packages/core/vendor/ctxmux/darwin-arm64/manifest.json) · [linux-x64](../../packages/core/vendor/ctxmux/linux-x64/manifest.json)）。终端输出是原始 PTY 字节的 UTF-8 投影，不能证明模型上下文、工具行为、权限、回复或任务完成。

## 从需求选择行为场景

先写出可被反例推翻的预期，再挑选能区分正确与错误实现的场景。[从产品需求到行为验证](product-behavior-validation.md)说明如何选择证据、对 Agent 上下文做知情和盲读诊断，以及何时需要人来裁定预期。

## Suite 分层

在仓库根目录执行。命令定义见[根目录脚本](../../package.json)和 [Desktop 脚本](../../apps/desktop/package.json)。

| 验证层 | 命令 | 证明范围 |
| --- | --- | --- |
| Fast | `pnpm test:fast` | 领域逻辑、Store、Provider、Desktop 与 UI reducer。此层不启动打包后的原生夹具。 |
| Native package | `pnpm test:native` | 通过 `pnpm pack` 生成包，在仓库外离线安装，验证真实 ctxmux PTY、Control 握手、Codex 夹具、崩溃恢复与公共 Runtime 边界。真实 SSH 与 Linux 资格单独验证。 |
| Security | `pnpm test:security` | ACP 默认拒绝、Hook 认证/Secret scope/在途背压、Store 格式与身份、Control endpoint、Hook installer、Workspace 与 Browser 权限边界。 |
| Seeded fuzz | `pnpm test:fuzz` | 固定 seed/case 数的 Hook/Store/terminal byte 与 Workspace path 边界；失败可由测试名中的 seed 重放。 |
| Reliability | `pnpm test:reliability` | 16 个真实 Run、并发 Attachment、attach/detach churn、stop/input race、slow/fast Consumer、5 MiB 输出、live daemon `SIGKILL`、恢复与 Core 资源斜率。 |
| Desktop resources | `pnpm test:resources` | 隔离 runtime 中验证七轮 reusable Terminal、Monaco 和 Browser WebContents 的资源释放，记录工作集诊断，并验收恢复后代表工作面的主 Renderer 预算。 |
| macOS 打包与启动烟测 | `pnpm --filter @agentmux/desktop package:mac` | [打包脚本](../../apps/desktop/scripts/package-macos.mjs)核对构建、DMG、挂载与身份。隔离的 LaunchServices 检查到 ready 后退出，ad-hoc 开发签名跳过该检查。核对实际回执，将 bundle、报告与制品哈希绑定到同一 commit/tree/version/platform/arch。按[打包指南](../guides/macos-packaging.md#必要核对与触发式补查)复用任务验收。 |
| Desktop 文件交互 | [文件编辑探针](../../apps/desktop/scripts/probe-file-editing.mjs) | 对开发构建按[隔离与清理](#隔离与清理)准备环境，核对实际 Renderer 操作与文件结果。入口继承调用环境，直接运行不能证明隔离。打包烟测不执行这些交互。 |
| Nightly | `pnpm test:nightly` | Native Package、Security、fuzz、reliability 和 Desktop resources 各执行一次；不重复 packed smoke 冒充 chaos。 |

根 Vitest 配置在测试实际加载工作区包的 `dist` 文件时核验构建身份。包构建记录输入与输出内容的摘要，检查失败会指出需要重建的包。只加载源码的用例可以独立运行。[加载时检查](../../vitest.dist-freshness.ts) · [构建标识](../../scripts/package-build-identity.mjs)

Security/Fuzz 的 Input 证据由 public recoverable Input、option-like prompt、并发 prompt 与 stop/input race 提供；Workspace 除 rooted path、静态 symlink 与 seeded traversal 外，还会在 worker 固定 cwd 后交换父目录为 outside symlink，覆盖 read/list/reveal/create/write/move/delete；Secret 由随机 Hook bearer、私有 Stored Session、公共 Session/View 去密及 managed Hook receipt 边界提供；Permission 由 ACP default-reject/invalid decision/oversized event 提供；运行适配层只测试 AgentMux public error/Replay 投影，不 fuzz 或复制 CtxMux wire。

## Shell 与 Desktop 的验证义务

下表列出需要证明的行为及其 oracle；测试存在或过去通过不等于本轮候选通过。原 Shell checkpoint 的历史记录绑定 ctxmux commit `073e206407ce28331aa882c2c80e9354cfe2879a`、tree `3ddf0706c35517c0dd6bdf4d4f7fa251d88c0e0a`、protocol 13。该身份只描述原记录，不是当前 manifest，也不能把原结果改写成新协议的通过记录。

| 不变量 | AgentMux public oracle |
| --- | --- |
| exact artifact identity | manifest 唯一绑定随包 source commit/tree/protocol，build/runtime 复核 size/mode/SHA-256。核对随包产物与核对正在服务的 daemon 是两项事实。 |
| exact endpoint owner | [runtime-paths.ts](../../packages/core/src/runtime-paths.ts) 提供与 artifact 无关的稳定宿主 namespace，endpoint 临时目录与用户目录下的 durable state 分开；升级不能另建 Runtime。已有服务按公开身份、协议与能力核验，业务 dispatch 在实际连接上匹配 expected Runtime identity。owner receipt 缺失只限制清理权限并明确告知，不能阻断兼容服务上的健康 Run。 |
| checkout independence | `package-consumer.integration.test.ts` 在系统临时目录执行 `pnpm pack` 和 offline/no-save npm install；真实 package root 不在 checkout |
| Connector adapter runtime | `node apps/desktop/scripts/verify-connector-adapter-package.mjs --mutations` 消费正式 Main 构建配置、原依赖组装与默认适配器，在无工作区依赖兜底的包布局验证延迟加载。预先取消的登录初始化须零网络返回；撤掉 SDK 交付接线须产生真实加载失败。该检查不代签扫码授权、应用创建或安装成功。 |
| Renderer dependency singleton | `node apps/desktop/scripts/verify-renderer-react-singleton.mjs` 加载三个生产 Vite 配置，以同字节的不同物理依赖根覆盖绝对 alias 和外链组件；真实菜单、对话框及回调须可用。移除生产 dedupe 须复现 Radix 的空 Hook dispatcher；单独测试解析配置、版本相等、加载失败或超时不能代签这条行为。 |
| Renderer 按需启动 | `pnpm exec vitest run --config apps/desktop/test/vitest.workbench-chrome-cost.config.mts renderer-startup-graph.test.ts` 从主 Renderer 入口追踪真实静态链。按需界面不能同时经另一条静态路径进入启动图；失败报告给出动态请求点与静态路径。关键入口另核对整条动态边被换成静态边的回归。界面呈现、焦点和原资源可用性由实际消费者测试核对。 |
| one Run identity | 公共 `AgentMuxRunRef` 只有 CtxMux `runId`；重连后 RunId 与 PID 均不变 |
| ordered byte replay | fixture 拆分一个四字节 emoji 的两次 write；Client 不产生 replacement character；从 byte 7 interior cursor 重连后得到连续 suffix |
| recoverable Input | 公共 Input operation 保留 owner instance、operation id、expected byte 和 exact data；丢弃首次 receipt 并换 Client 重试后恢复同一 applied range，真实 PTY 只观察到一次输入 |
| Attachment lifecycle | 第一个 Client dispose 后 Run 继续，第二个 Client attach 同一 Run；detach/dispose 不 stop |
| Resize | public resize 到 `101x37`，真实 PTY 子进程从 TTY 读回并输出同一尺寸 |
| Interrupt | public `SIGINT` 经 CtxMux portable Interrupt；fixture 观察信号后继续 running |
| complete Stop | 忽略 HUP/TERM 的 root + child fixture 经 public Stop 后全部 PID 消失 |
| Remote boundary | `connectSshAgentMux` 组合系统 SSH 和唯一 Hosted SDK，连接远端已有 Core owner；真实远端 Provider、权限、原 Session／Run 恢复和原活跃终端阅读分别取得同源证据。此边界不宣称 ctxmux 独立 Remote Runtime 已交付。 |
| no second runtime | packed file list 和源码审计不得保留第二份 daemon、wire、journal 或 `node-pty` owner；公开可执行入口由 [Core package 的 bin](../../packages/core/package.json) 定义，随包 `ctxmux`/`ctxmuxd` 不是第二份实现。 |
| Agent identity resolver | AgentMux id、Provider + native id、ACP handle 与 exact RunRef 唯一解析；unknown/conflict/retired 失败关闭 |
| cross-process lifecycle | 两个真实 Node 进程竞争 Create/Resume，只允许一个 File Store reservation/CAS commit；Owner crash 按 CtxMux Run spec operation id 回收 orphan |
| natural terminal retire | public CtxMux status 证明 Run 已 terminal 后只退休语义绑定，不伪造 Stop 成功 |
| Codex terminal handshake | fake + real Codex 发出 terminal query；Core 只回复 flags 0 并持久化可恢复 Input receipt |
| Prompt readiness epoch | 用原 Run 的 continuation、ordered bytes 与 Resize 检验[屏幕观察](../../packages/core/src/screen-evidence.ts)可报告的渲染位置，并以 epoch/CAS 验证过期帧不能更新投递记录。Gap、checkpoint 或观察不可用时保持未知，保留健康终端。输入资格归[输入环境合同](../design/behavior/agent-capabilities-and-messaging.md#输入环境判定与复用边界)。 |
| Prompt crash recovery | 分别检查人工当前终端、原生输入和含准备阶段的冻结计划。按确定性 operation ID 核对各阶段的已写字节和回执；在重启、历史同文、丢失 ACK 后均只续接原操作。对冻结中断覆盖两种反例：画面空闲但缺原生编辑区事实时保留原输入；画面布局变化而原生来源、回合和编辑区仍被确认时只继续尚未执行的阶段。 |
| typed Agent interaction | Core 验证 exact Session/Run/request/option，拒绝未知、重复或不完整 response；ACP delivery 与 semantic settlement、Native recoverable Input claim 分开证明。普通 Prompt 在 pending interaction 期间受限，原生 `writeAgent` 输入仍可用，不能把 typed response 路径变成对健康终端的封锁。accepted/unknown 不等于批准，不自动重放。 |
| terminal color capability | packed consumer 在父环境显式设置 `NO_COLOR=1`，真实 daemon/PTY child 仍观察到 `TERM=xterm-256color`、`COLORTERM=truecolor` 且 `NO_COLOR` 不存在 |
| Terminal appearance query | Desktop Main 在 Renderer 未 attach 时识别完整及跨 chunk OSC 10/11 query，等待 Core 发布 ready Agent Session 后才经 Core → CtxMux Input 回复当前 shared palette，不能与 Core Terminal handshake 竞争 Input cursor；Renderer replay handler 消费旧 query 而不重复注入 |
| Terminal/Explorer interaction | Fast suite 固定纯黑 Graphite 工作面、完整 ANSI 色槽、OSC parser、历史 Run 只读 fit、平台路径、Workspace Root reveal 边界、Move plan 与 Store action；Desktop 文件交互验证真实 PointerSensor/drop、Radix `Move This Item to`、`Shift+F10`、invalid drop、500ms hover expand/cancel cleanup、Workspace 回访和 Workbench DnD overlay 隔离；Production build 证明 Search/WebLinks/WebGL/Context Menu 可打包 |
| Terminal interaction latency | Fast suite 证明 raw `terminal-output` 绕过全局 Zustand projection、输出 ACK 在单一在途调用后折叠到最新游标、pointer Split drag 只提交一次最终 ratio；viewport owner 在拖动中执行零 fit/resize、释放后只同步最终 grid，并继续证明必需的真实像素门控、latest-wins PTY resize 与 View dispose 丢弃排队 Resize；分别验证 Stop 未获回执时原窗口仍可读取、确认停止后旧 lease 的 Resize 被拒绝，以及同一 Run 的两个窗口各自取得原 Attachment 和各自游标的历史；慢启动 Agent 在 attach 后、首段输出前显示启动中，首段 Replay 或 Live 输出到达后立即让位给真实 TUI，失败或退出不伪装成启动中 |
| ordered Input under concurrency | 双 Client 交错写入仍各自取得准确范围；前一条回执延迟时，后一条 raw 输入已实际被接纳且字节有序；突发输入经过真实窗口后完整到达；授权准备乱序、Run 替换、语义输入交错、观察 detach 或失败、部分写与断连，都不换目标、不丢字节、不自动重放未知输入。链路见 [Terminal Runtime《输入顺序与等待成本》](../architecture/terminal-runtime.md#12-输入顺序与等待成本)。没有实际交互或尚未更新的实例不能证明流畅度已改善。 |
| Agent token usage | Core 的 `agent-usage-transcript.test.ts`、`agent-usage-capability.test.ts` 证明声明 usage 能力的 Provider 只在既有收尾事件由 Hook 读一次自家 transcript 尾部，不新增轮询；`agent-usage-env-injection.test.ts` 守 catalog 到 Hook 环境的注入。Desktop 的 `agent-usage-display.test.ts`、`agent-roster.test.ts` 证明「报了用量」「声明能力但尚无样本」「根本不报」三态可辨，缺值不补 0，真实零值按原报告显示，用量只落在所属 Agent 的名册行。口径见[状态栏](../design/behavior/settings-and-observation.md#状态栏)。 |
| Agent exact-Run control | Native package consumer 在 provider-native Resume 后用旧 Run 调用 resize/stop，证明 `STALE_AGENT_SESSION` 发生前没有改变 rebound Run 的 runId、grid 或运行态；合法 exact Run resize 仍成功 |
| Desktop input response | [打包装机探针](../../apps/desktop/scripts/verify-terminal-product-response.mjs) 接受 App bundle 和回执文件，按空载、持续后台 PTY、四个独立客户端经公共 RPC 并发读取 Provider 历史分页运行。传入同机 Codex 可执行文件时，后台 PTY 场同时经真实 Provider 流式响应。[负载判据](../../apps/desktop/scripts/verify-terminal-product-response.node-test.mjs)只统计首键完成后、末键发出前的进展。终端核对原 Run 和进程的输出增量，聊天还需在两次采样之间实际刷出流式片段，历史读取则逐个核对客户端收到的分页和原始记录增量，游标不得停在原页。随后在持续 PTY 输出下，首轮点击 Space Tab、Focus 卡片前不预读回复。流式服务写完不证明原回复已可读。首轮结束后通过原 Host 的 `agent.history` 分别核对采集记录与原生记录，单列查询耗时及缺测，再反序重访 Focus、Space。重访用已核对的原回复身份验证可见内容。两轮保持同一 Session、Run、进程、Region 和未提交草稿。分别记录首个可见回复片段、折叠预览、正文和编辑器可用的帧。若首轮 Focus 或重访先出现预览，正文在按下鼠标前自行可读时计入导航耗时。仍需展开时，另测在原控件点击到正文可读，标明重访前的展开操作，导航到正文的时间保留缺测。鼠标按下后未命中原按钮，后到的正文或诊断用的键盘展开都不能抵销这次失败。可信按键到输入事件和到草稿更新帧分别记录。导航点击到首键更新含脚本操作时间，跨包对照保持入口顺序。对同一准确 App、隔离 profile 和原 Run，终端分别记录真实 Chromium 键入到 PTY 回显、xterm 解析和对应行绘制回调、首次匹配像素的被动采集回调。跨进程时钟给出区间，缺测保留。报告各场成功分母、回显及采集回调 p50/p95/p99、后台实际进展、Renderer 忙时与慢帧。核对已应用输入与连续原字节，以及滚轮到达原历史读位后后台 PTY 仍推进、切回原 Run 保留读位。各场按原失败阶段报告。帧时点均无操作系统呈现时间戳。 |
| 隐藏终端协议与续读 | 沿同一装机探针，在选中的历史读位上隐藏原 Region，再由该 PTY 发出设备状态查询。以原输出字节和 Native 已应用输入区间证实恰有一份回复，同时报告 xterm 的解析、绘制及回复发射计数。切回先核对原 Run、进程、读位与选区。再用实际滚轮将隐藏期间的新记录滚入原 Region 的 xterm 视口，并在点击聚焦后的键入中核对原 PTY 回显和视口文字。该场的视口行、上表的匹配像素回调，以及完整的协议接管与零视图续读，各有对应的验收证据。 |
| Workbench presentation persistence | [workbench-persistence.ts](../../apps/desktop/src/renderer/src/lib/workbench-persistence.ts) 保存 Tab Group、Region 树、焦点与持久内容描述（Agent、Terminal、File、GitDiff、Launcher、Browser），不保存活 WebContents 或复制 Run/PTY/状态。启动先恢复原工作面；空 snapshot、探测失败或 lease 未释放不能删除投影。健康 Run 自动 reattach；ended/missing Session 的恢复时机按 SSOT「冷启动按需恢复」。未被保存的 Runtime Session 不自动补 Tab，也不因未认领推断应杀掉健康 Run。 |
| Workbench View close transaction | Fast suite 冻结逐 Surface owner 的关闭计划，并确定性覆盖 Browser/Session cleanup 独立并发 dispatch、部分成功只保留失败 owner、retry 不重复已成功资源、同 View 重复 close 不重复 cleanup、共享 Session 的唯一 Stop 责任、关闭期间 View/Session admission、owner event 先于 receipt 的幂等收敛，以及 Recover/Refresh 的 exact Run epoch fence；旧 Stop receipt 不能删除新 Run，Recover owner 丢失后的 cleanup failure 必须留下可发现 View。Renderer 不建立第二份 Stop ledger、tail 或 fallback。 |
| Native Browser geometry | Fast suite 证明 DOM CSS bounds 会按当前 Renderer `webFrame` Zoom Factor 换算为 BrowserWindow DIP；100%、放大和缩小界面后原生网页仍贴合自己的 Region。窗口/侧栏交互缩放期间 Browser 不冻结旧 viewport，而是在最多一个 IPC 在途的前提下持续跟随，积压值只保留最新尺寸；瞬时零尺寸转为隐藏，Browser 已关闭后的迟到 bounds 幂等忽略而不弹全局错误 |
| Terminal Replay Gap recovery | 分别验证公开 continuation 可恢复当前画面、缺失历史如实提示，以及原始后缀不冒充完整屏幕。确需重绘的 Running Run 只经唯一 viewport owner 请求；Historical Run 与拖拽期间不写 PTY。重绘只能恢复当前画面，不能补回淘汰的 scrollback，也不能替代活跃会话连续向上阅读验收。 |
| Workspace Agent discovery | Fast suite 证明二级菜单只保留 Files、Agents、Browser；Agents 从现有 Session Snapshot 过滤当前 Workspace 的 Agent，复用 Board 状态分组和 `selectSession` 重开 View，不包含 Raw Terminal 或第二份 Session Registry |
| Workspace revision save | Owner tests 注入临时写入和替换故障并锁定原字节；Store tests 覆盖每文件串行、generation、close/reopen epoch、clean/dirty invalidation、Reload/Overwrite、删除与 read error；Desktop 文件交互验证真实 Renderer → preload → IPC → `WorkspaceFiles`。 |
| Workspace atomic move | Main owner tests 在 destination-absent 后、最终 syscall 前制造竞争目标，并覆盖 no-follow、no-replace、typed unsupported；post-commit receipt matrix 覆盖 source/destination replacement、moved-back、双缺失、destination parent/Workspace Root 换代与 mutation/read interleave，所有场景都保持 `unknown`，不从 pathname occupancy 猜对象身份。Store tests 覆盖 save mutation admission、目标 owner 冲突、unknown 不改投影，以及 Document/Dirty/Last Active/Tab/Region/Selection/Expanded/changed observed payload 的一次性 segment-aware rekey；订阅断言证明每次 Rename 恰好一次 Explorer projection 引用变化，A→B→A 为零次。Fast interaction tests 固定同 parent、自身/后代与 loaded collision 的共享 plan、成功或 unknown 后恰好两 parent 并发去重刷新。Desktop 文件交互须证明 Pointer/菜单只表达单项 Move、非法目标不提交、真实 input 驱动的 A→B→A 保持多选且产生零 Explorer projection 通知；commit barrier 另制造 A Move 已提交、B 已激活、旧 A closure 才继续的时序，证明一次路径事务通知之外两个 parent load 都被 Workspace identity/epoch admission 拒绝，B DOM/cache 不受污染，回 A 后由当前 owner 自行恢复。安装副本另核对 no-replace helper 身份，文件操作语义沿用对应的行为验证。验证事件按操作与 Workspace epoch 归属：挂载重建后不复用聚合 DOM 计数推断某一次 mutation，一次 Move 提交只产生一条权威 receipt，旧 epoch 的刷新记为 rejected，对已消失 Run 的 Stop 归入幂等终态。 |
| Hook acceptance/drain | Hook command 的 receipt id 跨重试稳定；bound ingress 仅在 owner persistence 成功后 `204`，失败以非 2xx 触发同 receipt 重试；Server shutdown 排空已接受事件 |
| Desktop Control owner | Fast suite 对真实 Renderer Store 验证 caller identity、Tab/Region 投影、四向 split、精确 focus、三类 typed open、send 唯一性、arrange 和 owner-loss rollback；bridge 测试证明跨 Electron world 只传普通 request/response/cancellation，所有布局 mutation 继续通过同一个 workbench reducer，ctxmux 只接收最终 viewport size |
| Packed Control CLI | checkout-external packed consumer 从 injected `PATH` 执行同版本 `amux`，通过一个版本化 endpoint 验证 `inspect/list/open/send/focus/arrange/output/interrupt/resume/stop`、稳定 JSON receipt、literal `--help` payload、UTF-8 分片和 peer early-close；Core endpoint 测试另锁定 protocol mismatch、closed target、typed candidates 与 owner unavailable error |
| Agent-owned CLI discovery | fake Codex 复核 `AGENTMUX_ENV`、权威 `AGENTMUX_CLI` 与 Agent Session identity；Fast suite 固定逐级帮助、typed flags、子命令成功语义和 `--skill` 的 fail-closed Control 边界；Desktop package smoke 在 `PATH=/usr/bin:/bin` 下证明 launcher 使用 `.app` 自带 Node runtime |
| Managed Agent 启动指南 | Core 验证开启、关闭、原任务与空任务的组装；Desktop 使用 [config-store.ts](../../apps/desktop/src/main/config-store.ts) 的当前 Executor 模型与默认配置，RuntimeController 把同一 Executor 交给 Core。历史 Config/Profile 版本不能充当现行合同。 |
| Darwin endpoint bound | 默认 Unix endpoint 按 runtime-paths.ts 的稳定短 namespace 构造，并与 durable state 分离；绝对路径 override 仍需验证平台 socket 长度边界。Native package/LaunchServices oracle 使用真实随包 ctxmuxd。 |
| bounded Consumer publication | 公共类型表达同步 callback 合同；运行时违规消费者获得可观察诊断与恢复入口，异常或永久 pending Promise 不阻断其他消费者和生命周期，永久 pending Promise 不保留 Client/Publisher。正常消费者不因无关观察者增加而失去事件；不建立隐式无界队列，也不在“忙碌期”静默漏掉仍注册 listener 的 lifecycle/permission 事件。需要异步处理的 Consumer 在同步 callback 内复制到自己的有界队列；需要无损字节流则使用独立 Attachment/Replay |
| bounded Hook/ACP ingress | 在途队列与 body 边界按真实内存、协议和处理成本验证；背压明确区分未受理与已受理但回执未知，排队时间纳入 sender 等待与重试验证，重试保原 receipt 且不重复提交。stable binding identity 与随机 bearer 分离，公共 Session/View 不含二者；bound callback 接受 AbortSignal，旧 owner 真正 settle 后同 token 才恢复 admission，其他 binding 不受牵连；取消只作用于本次排队或执行中的 Store write，不能中止同 Agent Session 的前序 lifecycle/readiness 持久化；close/stop 排空已接收 delivery |
| daemon activation ownership | readiness 与 public handshake 确认服务，按准确 Runtime 身份与 artifact 寻址的 owner receipt（[`ctxmuxOwnerReceiptPath`](../../packages/core/src/runtime-paths.ts)）记录启动归属。[CtxmuxRunAdapter](../../packages/core/src/ctxmux-run-adapter.ts) 中 receipt 保存失败不能终止兼容 daemon 或其健康 Run；归属不明应告知并限制清理。测试隔离进程的 cleanup 须证明精确 owner，不得外推为对用户 daemon 的强杀授权。 |

主要验证入口为[打包消费者集成测试](../../packages/core/test/package-consumer.integration.test.ts)和[仓库外消费者](../../packages/core/test/fixtures/packed-consumer.mjs)。

## Production Desktop Control smoke

**目标场景，尚无实现脚本。** [package-macos.mjs](../../apps/desktop/scripts/package-macos.mjs) 的 LaunchServices 验证（`verifyLaunchServices`）只覆盖 ready receipt 与产品身份、owner receipt 与 socket owner 归属、正常退出及隔离 runtime 清理，不执行下列 CLI 纵切。

目标是在隔离 Runtime 的 `AgentMux.app` 上检查以下完整路径。空间操作见 [Core space 指南](../../packages/core/guides/modules/space.md)和[交互合同](../design/agentmux-desktop-interaction.md)，准确参数以 `amux space --help` 为准。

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
  进程残留，再删除系统临时目录中的 test-only 子目录。

空间方向的非视觉合同由 Desktop Control/Layout 测试对真实 Layout Store/reducer
自动化锁定；上述场景要验证打包后的跨进程调用链 CLI → Desktop → Core → ctxmux，范围不含
多 Desktop、Remote/SSH 或 headless Control Host。

## Agent-first Space CLI 的私有纵切

[空间 CLI 验证](../../apps/desktop/scripts/verify-space-agent-cli.mjs)使用实际 CLI、Control socket、Desktop IPC、Main 的 Git 和配置服务、Renderer Workbench 与公开 Core。运行 `node apps/desktop/scripts/verify-space-agent-cli.mjs` 会创建独立目录、用户配置、Session Store 和 Native Runtime。默认场景依次启动五个独立 Electron 进程，验证跨 Space 新建 worktree、打开首个 Tab 和投递首条任务。随后核对移动到指定 Region、继续发送、丢失回执后的查询与持久恢复，覆盖首份快照为空和仅保存意图就退出两种故障。

验收核对原 Session/Run/PID/native handle/cwd、完整 Tab/Group/Region/焦点、真实终端正文与 Chromium 键入；查询和重复 request 不执行第二次 Git、启动或投递。私有 Provider fixture 不证明上游 CLI 版本；普通 Electron 不代替已安装 App，flush 请求也不宣称 disk ACK。原始回执、变异与独立看图意见保存到本轮 Feature 的 acceptance 证据中。

## POSIX signal 安全语义

Interrupt 使用 CtxMux 在 retained PTY 上的 `TIOCSIG`，由内核在 PTY owner 上执行，不经过 PID lookup gap。Stop 需要遍历完整 POSIX session/process tree；在 macOS 公共 API 上，身份重验与发信号之间仍有无法绝对消除的 PID reuse 窄窗。

CtxMux 的实际边界是：同一用户、本地、非提权 daemon；每次信号前重新验证 session identity；保留 zombie leader anchor；异常一律失败关闭；不把 daemon 当作多租户安全隔离。此处没有可量化的 PID 复用概率，也没有内核级绝对保证。提权或多租户部署不在支持范围。

## Gate

单项命令与覆盖范围见[分层表](#suite-分层)。界面改动的采图、评审、复拍与交付处理由 Agent 按[独立看图流程](../guides/agent-visual-e2e-review.md)完成，发布脚本不会自动代办。

| 需要验证什么 | 从仓库根目录运行 |
| --- | --- |
| 工作区类型 | `pnpm typecheck` |
| Fast 与 Native | `pnpm test` |
| 类型、Fast、Native 与全部构建 | `pnpm check` |
| 真实 Codex 生命周期 | 先按[隔离与清理指南](../guides/real-codex-private-lifecycle-test.md)准备独立 seed，再运行 `CODEX_HOME="$private_seed" pnpm test:real-codex` |

组合执行 `pnpm test` 或 `pnpm check` 时，Fast 与 Native 共用一次依赖构建。`pnpm check` 用同一份产物验证类型和测试，完成后构建其余工作区包。单独运行 Fast 或 Native 时，各自仍准备所需依赖。

独立 `node:test` 套件使用 `*.node-test.mjs`，由所属 Node 命令执行。根 Vitest 收集注册给 Vitest 的套件。

对话连续阅读的 Electron 验证、配对与交付判据见[连续阅读的配对验证](#连续阅读的配对验证)。

### 跨设备执行

本机入口 `node packages/core/scripts/verify-cross-host-execution.mjs --mutations` 编译 Core，运行变异、公开 CLI／RPC 与原生工具样例。双机入口 `node packages/core/scripts/verify-cross-host-execution-remote.mjs --receipt "$receipt"` 消费同一已安装候选和原目标授权，核对两种分端方向的 Reader Gap、性能及 Desktop 重启证据。项目侧 Native 更换可单独用 `--mode executor-recovery --direction remote-agent` 验证，核对原 Agent 和 frontend 的 Run、PID、旧工具效果及新连接的真实文件回包。该模式的结果只覆盖项目在协调器本机的方向，以及原 frontend 接受新 Provider 连接的能力。覆盖范围与原生证据见 [本机 Gate](../../packages/core/scripts/verify-cross-host-execution.mjs)、[双机 Gate](../../packages/core/scripts/verify-cross-host-execution-remote.mjs)和[验收汇合](../../packages/core/scripts/fixtures/cross-host-execution-complete.mjs)。

Claude 原工具连接的项目恢复用 `node packages/core/scripts/verify-project-execution-recovery.mjs --mutations` 单独验证。对同一已编译候选加 `--native` 运行真实 Claude 和私有 Core／ctxmux，核对原 Run、原前端连接、待答写入的显式未确认回执及恢复后的真实文件结果。加 `--physical "$installation"` 重做实际双机故障，安装回执须绑定原测试目标授权。测试只从隔离项目触发故障。物理模式覆盖项目在协调器本机、Agent 在远端的方向。[专项 Gate](../../packages/core/scripts/verify-project-execution-recovery.mjs)

### 隔离与清理

Fast 与 Native 分开是为了让失败归因清晰，不允许用 Mock 代替 Native proof。Native fixture 使用独立 runtime/state 与真实 packaged `ctxmuxd`、真实 PTY；具体隔离方法以 harness 为准。产品进程级路径策略由 runtime-paths.ts 持有，不能把某一版 fixture 的 synthetic uid 方案写成「产品不支持 override」。清理只针对已证明归属的测试资源。每个已登记的清理动作须按原依赖顺序尝试完成，某一步失败不能跳过后续资源释放或 mock／环境恢复；保留所有原始错误并在收尾后汇总报告。失败变异的兜底清理仍只操作其精确私有资源，不能把兜底成功计为被验证收尾路径已经成功。

验证进程必须在报告结束前真正回收，因为用户内存有限。验证失败、超时或中断后不得留下 Electron、文件 observer 或测试 Runtime；runner 须确认本次进程已经退出，一条超时日志不算进程结束。一次验证尚未完成回收时，不启动下一份 Electron 验证。清理只针对本次验证的进程组、独立临时目录和 Runtime 身份，不影响正式应用和用户 Agent；先回收进程，再删除它们依赖的临时目录。观察失败必须明确报告，不能当作零残留。验证模式的启动落点只决定初始选择，不持续覆盖用户或 probe 随后的 Workspace 切换，也不能让项目切换在测试模式下失效。

阅读测试取消订阅后，Core 可能仍在复核原 Session 或等待读写队列。关闭桥接并等这些操作结束后，再核对原始数据和删除私有目录。用受控的在途读取验证删除顺序，检查用例结束后目录没有被重建。

真实 Desktop Main 夹具还须在加载生产模块前设置并核对 Electron 的 `home`、`appData`、`userData` 与 `sessionData`；仅覆盖 `HOME` 或读取 `os.homedir()` 不能证明这些路径已隔离。独立启动入口先设置路径，再动态加载 Main，避免模块顶层提前固化用户目录。启动后复核实际 Store、scratch、Notes、Mote 和 connector owner 的目录；继承的 Agent 身份、Hook、端点及队列上下文须清除或由夹具明确替换。隔离缺口保留原回执和副作用未知，不以修正后的新夹具通过证明旧运行未触达用户数据。

官方打包的私有启动检查由 `package-smoke-context.mjs` 提供明确环境：只保留系统搜索路径、语言和时区，替换私有 HOME、shell 配置目录、Store、消息队列及 Runtime/state，不继承执行检查的 Agent 凭据。检查失败后，先将该次私有 Desktop stdout/stderr、Host 日志及收尾回执保存在仓库本机状态目录，再删除临时包；每份日志最多保留末尾 1 MiB，回执明确完整、截断、读取期间变化或缺失，保留原主错误与收尾错误。证据保存本身失败时明确保留原暂存位置，不冒称已完成清理。该证据不代替启动成功，也不授权清理原 App、Run 或用户日志。

## 资源与故障证据

本节的代表数值和故障结果是历史观测，适用范围由对应 receipt 的源码、产物、Runtime、机器和场景身份决定；它们不证明当前候选已通过，也不替代本轮热路径的相关消费者成本检查。当前预算与 harness 是执行来源。

`test:reliability` 的 `agentmux.t017-reliability.v1` receipt 绑定 AgentMux HEAD、tracked diff 状态、精确 CtxMux commit/protocol/capability 和前后 daemon instance。代表性 darwin-arm64 观测中，daemon 基线约 5 MiB RSS/19 FD；16 个 idle Run 为约 8 MiB/67 FD；16 个 live Attachment 为约 8.4 MiB/83 FD；5 MiB 输出并保留 4 MiB replay 时约 19 MiB。斜率约为 179 KiB、2 threads、3 FD/Run，以及 27 KiB、1 FD/Attachment。精确数值随机器采样波动，Gate 比较冻结预算并把每轮原始 JSON 写入日志，不把这组代表值当固定等式。

停止 16 个 Run 后 child、Attachment 和 transient thread 全部归零；daemon 相对基线保留 32 FD，即 2 FD/历史 Run。这不是未追踪泄漏：固定 CtxMux commit 的 `reliability-budgets.json` 明确声明，在没有 global Run GC 时，exited Run metadata、retained PTY descriptors 与部分 RSS 是有界历史成本。AgentMux Gate 分别验收 live owner 释放与这项显式保留成本，不能把“历史仍可查询”误写成 Run 已被删除。

`test:resources` 由 [measure-desktop-resources.mjs](../../apps/desktop/scripts/measure-desktop-resources.mjs) 驱动 Main 的 [resource-probe.ts](../../apps/desktop/src/main/resource-probe.ts)，报告 schema 为 `agentmux.t001-desktop-resources.v2`，外层脚本以 `T017_DESKTOP_RESOURCE_RECEIPT=` 行输出并附加源码与 ctxmux 身份。它使用系统临时目录下的短、测试专属 Runtime。清理以 exact socket、daemon executable 与完整 argv 确认 owner，每次发信号前重验。Harness 先证明一个已 ready、尚无 receipt 的真实 test-owned daemon 能被精确清理，再运行 Desktop。

轻载场景记录至少 300,000 字节的 xterm 输出、Monaco、Browser 和释放阶段的工作集增量。七轮包含两轮预热和五轮稳态观测。硬检查验证有限读数与 owner 收敛。实际 ready 的 reusable Terminal 建立 View、Addon、listener、Main Attachment 和 Renderer lease 基线。每个 View 持有一个 Fit Addon。图片与 WebGL 各按实际挂载计数，每个 View 最多各持有一个。该场景不开 Search，基础 Addon 总数应等于 View 数加已激活的图片数。Browser 打开后，隐藏终端须释放 WebGL。每轮 claim 继续使用同一 Run。Stop 核对原 Native 回执后，新的 reusable Terminal 恢复同等 owner。Browser 关闭后再次核对资源恢复。Monaco 首次请求前以原加载入口和 registry 缺席确认冷态。实际编辑以准确 File Tab／Region、Editor、Model、Document 和 watcher 确认，关闭后须读到加载后的真实零计数。加载后缺测单独报告。

轻载探针按原 Host 和 Run 查询终端进度，每个采样点按 Host 各读一次 Core 成员投影。两条路径均不读取 Agent Timeline。终端明确缺席时继续等待，身份不符或读取结果未知时报告该次观测失败。默认采样不读取调试 DOM。显式开启后，调试只记录工作区和 Tab 结构、文件行状态与有界错误。

代表工作面短试沿同一资源入口，使用私有实例恢复 430 个 Tab、三个工作区和六个原 Run。核对主窗口实际加载的 Renderer、原终端与后台进展。预热输入获得原 Run 回显后采集 5 秒暖态，再采集 10 秒有界输出、跨工作区切换和回到原终端输入的活动。原轻载资源循环继续核资源释放并记录多轮增长。

每窗在首点和过半后的首点查询每个原 Run，记录请求、返回时刻与输出字节数。两次读取须按序在同窗内完成且原 PID 上的输出有增长。单列并发请求数、返回数和最长耗时。最后一个计分样本后限时核对六个原进程仍在运行，末态不能补证窗内增长。未返回的读取保留未知，不延长观察窗。

用私有 Host 的就绪身份和原连接的 Runtime 身份核对主窗口所见的本地服务实例与构建标识。协议相同不能证明服务相同，实例匹配也不能代替实际加载镜像的校验。

短试每窗沿单调时钟从起点每 200 毫秒采样，包含首尾。只计实际主窗口文档唯一匹配的 Renderer PID、进程创建时间和文档代次，工作集取 Electron 的 `workingSetSize`，单位为 KiB。回执分列应采、实采、有效点、缺失数、最长间隔与采样开销。跳过的时段不能靠补采、重复点或拼接另一轮填满。按[产品预算](../design/behavior/settings-and-observation.md#资源观察诊断与释放)单列已观测超限的阶段，即使同窗有缺口也保留有效点的峰值。

短试回执以 `scope: terminal-short` 标明范围，机器容量另列。覆盖缺失、候选不符或观测到超限时，命令保留回执并以非零退出。短试成功只确认本轮负载和采样链完整、有效点均在限内。正式验收按[主界面双场资源测量](#主界面双场资源测量)在目标容量上单独取证。

默认资源命令运行两个场景。复用当前已构建的 Desktop 单独复测代表场景时，使用 `node apps/desktop/scripts/measure-desktop-resources.mjs --representative-only`。回执标明选中的场景，代表预算和证据要求保持相同。

### 定向成本测试

先明确热点算法的输入、必须保持的结果和工作量应随什么增长。例如只改一个 Agent 的进度，读取的身份数应与其他 Agent 数无关。在原领域内让算法可脱离 UI 和真实作业独立验证，优先复用索引与变更事实。接入层只取数、调度与应用结果。无需为独立测试另建包、接口或配置。

提交前必须验证实际成本。优先用已有测试在算法入口计数，再用原消费者核对结果。评审时确认旧路径变异会使成本断言失败。必要成本断言缺失或失败，任务不得标为完成。合并后台任务还要验证最迟执行边界，防止少做或不做也通过。

定向成本测试固定相关操作、目标与初始状态，只扩大无关数据或消费者。按实际产品链路选用读取和编码字节、解码次数、订阅唤醒、派生、绘制或保留 owner 数量等独立判据。每项同时证明相关变化仍及时到达，原对象、操作回执及恢复语义仍成立。变异恢复全量广播、历史读取或重复处理时，同一断言须能捕获增长。缓存场景覆盖首次加载、命中、相关版本变动和释放，分别保留相应成本与恢复结果。发布验证另测同一代表负载的内存、CPU 或交互响应预算，判级沿[任务验收](#任务验收与假绿防护)。

修改状态、历史、保存、后台订阅或扇出前，按[保存合同](../design/behavior/persistence.md#保存合同)逐段检查读放大、写放大与元数据膨胀。用同一调用链对照少量和大量无关历史，记录实际读写量、编码字节、写入次数和新增元数据，并覆盖无动作重复观察、单条相关变化、两写者冲突、未知回执、原历史回查和真实重开。验收以记录、字节或事件计数为主，另保留耗时观测。让测试对重新引入整行、全量读取、重复持久化或额外调用的变异失败。

竞争场景中用独立客户端读同一实际来源，分开测 Provider 历史与 Core 捕获历史，各自报告前台响应尾部、后台翻页完成量和失败分母。磁盘成本按持久 owner 分别比较逻辑变化、物理写入和静止后的占用，注明数据库、WAL、索引、临时文件与备份的采样范围。内存成本固定可见工作面，逐档扩大无关留存量，分开记录冷态、暖态、短峰和释放后低点，并用原对象计数验证释放。进程归属与预算沿[资源观察](../design/behavior/settings-and-observation.md#资源观察诊断与释放)。

空间保存沿[实际 Preload/Main](../../apps/desktop/test/startup-connection-ipc.test.ts)核对同 revision 的普通提交没有整图预读。第二个 writer 先推进原文件时，验证类型化冲突触发准确重读和合并。用[真实文件与复启用例](../../apps/desktop/test/desktop-spatial-state.test.ts)扩大 Tab 和 Workspace 数量，记录原行访问次数，保留挂载 Source、原工作面和既有名称边界。

[Focus 消费成本用例](../../apps/desktop/test/focus-consumer-cost.test.tsx)分别扩大原访问次数与不同 Session 数量。无关 Store 发布不重遍历原访问历史，无关 Runtime Timeline 发布不重读相关 Session。原 Host 的相关变化只读取对应 Timeline 条目后到达展示，草稿继续保留。

同组用例扩大无关 Category 数，分别记录共享空间目录的首次投影、没有相关 Zone 绑定的 Focus 来源重算，以及真实打开 Collection 菜单后的准确 Category 查找。原 Zone 已确认时复用 Tab 的引用，缺失时验证 Topic 仍可解析位置。菜单沿原 Category 地址复制链接，关闭后还原焦点。

Run 观察成本用 [冷 Host／Main 集成用例](../../apps/desktop/test/runtime-membership-cold-host.integration.test.ts) 检查。保持原 Agent、活动 Terminal 与保存的结束 Terminal 不变，只扩大无关的已结束摘要。在真实 Hosted RPC 到 Native SDK 边界核对完整 `Status` 的准确目标。新版候选用 `AGENTMUX_TEST_REQUIRE_LIST_LIVE=1` 执行此用例，要求 `native.list_live` 已确认、只收到活跃摘要。旧同代 Runtime 验证逐页筛选。原 Host 重新打开时，确认保存 Region 仍指向已结束的原 Run，可读取其原输出标记。验证零参数 SDK 和公开 CLI 仍能列出无关的保留 Terminal。将成员投影变异回完整目录时，测试须因同一次观察读取不相关 Run 而失败。通过 [Preload 与 Main IPC 用例](../../apps/desktop/test/startup-connection-ipc.test.ts) 验证原空间文件损坏时仍有独立告示与健康 Run 事实。

跨 Host 用例让原 Host 的 Terminal 已结束、保存索引损坏，同时另一 Host 有同 Run ID 的活跃 Terminal。实际 IPC 须交付另一 Host 的活动事实和原 Host 的独立索引告示。合成工作面时保留原 Terminal 的 Host、结束状态和 Region。首次采用已保存的 Region 时，依据 Core 的原 execution Host。无准确 Host 时保留待确认的 Region，不能依据展示 workspace 采用另一 Host 的事实。

live daemon `SIGKILL` 发生在 Run 与 Attachment 仍活跃时；fixture 证明 child 消失、同 Run ID 恢复为 historical/interrupted、崩溃前 Replay marker 保留，并由 replacement daemon 的不同 instance identity 证明没有复用死亡 Owner。slow Consumer 从 byte 0 读取时得到真实 Gap，另一 fast Consumer 仍连续收到超过 4 MiB 和最终 marker。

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
| 真实输入、切换和阅读是否被后台负载拖慢 | [装机前台测试](../../apps/desktop/scripts/verify-terminal-product-response.mjs)的 `--foreground` 模式 | 核对实际焦点、后台进展、正文与可见回显。内存另按上文的代表工作面双场长测取证。 |

按[前台交互优先](../design/behavior/shared-rules.md#前台交互优先)选择受影响的操作。在同一候选、设备和原工作面上配对测量后台空闲与繁忙两组。固定前台动作，只增加其他任务的输出、历史读取或持久写入。记录实际重叠区间、后台完成量、失败与总请求数。未形成竞争、暂停后台任务或丢弃输出的样本不能证明隔离有效。

跨产品比较先配平窗口前后台状态、可见内容、终端几何、活跃任务数、输出速率与历史量，记录双方版本。在同机交替重复相同动作，以用户可见的结果为终点。分别报告静置、持续输出和交互期间的主线程长任务、慢帧及进程占用。区分单核 CPU 和整机利用率，内存注明进程范围与口径。工作量或终点不同的观察只用于定位，不能给出快慢倍数或达标结论。

前台验收核对操作期间实际获得焦点的应用、窗口和内容。模拟焦点只用于隔离诊断。键入和滚动分别计量帧间隔，记录每个区间的首帧等待、尾段空白和有效间隔数。中途失焦或没有有效帧间隔时保留样本、说明缺口，不计为流畅。

- 在真实产品入口分别测按键到可见回显、滚动时的慢帧与读位，以及从 Focus 卡片和 Space Tab 打开同一原 Agent 到正文可读、首键可用的时间。输入回执单独核对。选中、挂载、收到字节或出现占位都不能代替用户看见结果。
- 按操作比较配对差值、尾部延迟、最长停顿与超时，保留样本量和缺测。用相同负载复核改动前后，按对应场景的预算和重复测量的波动判定回退。后台吞吐改善不能抵消前台的持续回退。
- 定向测试固定前台操作，放大无关工作，核对实际唤醒、读取、分配或提交次数。恢复旧的全量处理或串行等待时，同一测试要能识别回退。运行压测、打包和诊断也要保护用户工作面，重负载放在隔离环境，按宿主余量安排并发。

后台观察与恢复必须证明可以静止。按[持久化合同](../design/behavior/persistence.md#备份与正式还原)分别验证首次覆盖、稳态、真实提交、失败与重新打开。保持目标不变，扩大无关 Tab、历史字节和相同对象的引用次数。覆盖以下边界。

- 用[真实 Headless 进程](../../packages/core/test/vitest.backup-boundary.config.mts)分别验证默认启动、独立停用自动采集和目标故障。更换进程后核对原 Runtime、Session、Run、Agent PID、输入回显和断线期间保留的快照。在有恢复证据却缺原件时，两种配置都必须拒绝创建空库。普通存储独立冷开和草稿回读不得加载调度器、归档服务和还原执行器。
- 让原件在快照中发出通知，另用真实文件监听交叉验证。跨多个调度周期计数实际快照、业务写入、同步、临时数据库、清单和待执行任务。仅统计最终文件数会漏掉重复覆盖和先建后删。
- 注入原子替换、丢通知、WAL 提交和目录确认失败。区分初始化期间延迟到达的通知与被测提交，先确认待办清空，再核对提交后的实际次数。对尚未创建的目录，分别触发同级无关变化和目标创建。核对同一身份仍可操作，后续变化被覆盖或显示缺口。用独立进程重开并读取原始内容，验证同一副本覆盖多个目标及旧操作固定关系。
- 手动复制中首次出现的变更必须在后续恢复点可读。分别检查无调度的显式失败、自动采集长时间停滞、历史维护报错，核对计时器、真实重试次数和未变更恢复点的身份。
- 固定一次日志改写，增加无关的独立 SQLite 原件。用真实在线复制次数验证静止时不复制、替换时只复制变化的库。保持 WAL 写入端打开，分别核对提交前后的还原内容。即使复核必须重新复制，内容和覆盖不变时也不应仅因时钟推进而发布新恢复点。
- 分开记录业务读写、暂存、内容校验和元数据访问。放大 SQLite 页数并核对进度检查次数、两次检查间的字节数与完整副本。增加引用同一内容的恢复点，实测每次规划的清单读取与对象校验次数。证明能检出替换与损坏，避免把某个实现的重复读遍数规定为必须达到的成本。扩大真实后台工作时，独立的前台输入和轻量来源都必须能完成。
- 在 [Core 质量门禁](../../packages/core/quality-gate.json) 所列用例中恢复旧触发条件、禁用必要的版本复核或改回逐引用检查，同一业务断言应变红。覆盖路径见[恢复服务与各原始来源](../architecture/agent-session-recovery.md#自动备份的观察和发布)。

验证保留视图时，让后台读者和前台交错读取各自的空间快照。只改草稿或 Browser 页面，分别检查当前目录的引用、实际重算次数和隐藏视图的提交次数。再改变真实绑定，确认切回时能看到新位置，原选择和读位仍在。多个展示入口使用同一 ID 时，沿实际打开动作核对原 Host、Agent 和 Run。

验证隐藏会话时，保持面板、输入框和头像挂载，交替发布同一 Run 的简短状态和完整会话。固定前台操作，分别增加无关会话和子 Agent 的数量。先用真实的来源切换确认探针能观察到更新，再核对纯展示变化触发的读取与提交次数。切回时应显示最新状态。这组测试由 `pnpm test:fast` 准备依赖并带探针运行。

验证原文阅读时，先确认主、副面板的正文探针在可见时都能计数。隐藏后保持原窗口、读位和选区，增加已加载记录数，核对状态更新引起的逐行访问。命中已有投影与重新构造正文分开计量。更换来源、移动位置和切回后追加的消息仍须送到原面板。

验证输入释放时，让恢复输入经过 Desktop 事件链，保持原 Run、控制对象和面板不变。确认输入从会话中清除后，检查旧正文能否回收，同时核对仍待交付的输入和未发草稿。卸载面板或替换控制对象会掩盖长期回调对旧会话的引用。

验证 Session 快照时，从 Main 实际交付的字段开始，分开计算传输和 Renderer 发布时的复制量。固定一次小变更，放大未变内容。重复投递、同一时钟下的修正、字段撤回和旧 Run 的迟到回执都要经过真实读者。修改已交付的事件，确认界面和原草稿不受影响。检查回收时，先证明当前对象确实可达，再验证它退出投影后能释放。

验证终端调度时，让实时输出、历史回放和缺口补读同时竞争。记录按键到前台回显之间先执行的后台批次数，覆盖补读成功、空结果、失败、切回和释放。核对原字节顺序、应答与后台进度。解析器写入完成与屏幕可见分开计量。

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

以下验证[工作面恢复](../design/behavior/session-recovery.md#durable-runtime-健康)在真实进程边界上成立。Composer 草稿和邮箱入口可直接使用[重启验证指南](../guides/composer-workface-restart.md)。

- 重启验收启动隔离的真实 Electron 主进程和 Renderer，记录应用进程身份、持久化布局身份、焦点、草稿以及 Session、Run 与 Provider 原生 handle。至少发生一次真实退出，再由不同的进程从同一 userData 根目录恢复；组件 remount、Store 序列化或只比较启动文件都不能代替。恢复先重建 Tab、Region 与焦点，再尝试 reattach 或 resume 原 Session；Run 可以依法换代，但 Session、工作面和草稿不能被换成新对象。
- 完整产品的私有恢复验收在首次 hydrate 之前提供真实、非空的持久化输入，并确认它进入实际工作面、正常退出后仍可恢复；不能在 hydrate 之后补写 seed，再把即时读回或人工修补当作重启保留的证明。
- 退出与恢复类改动须有私有的真实 Renderer 消失证据和不同进程重启证据，原非空工作面仍可见且可恢复。
- 探针只操作自己创建的隔离资源，记录前后不同的 PID 与身份匹配，结束时清理临时目录；故障注入不得停止用户当前的 App、daemon 或 Run。
- 配置升级保留每个可读的 authored Host；所有 authored Host 都不可读时保留原文件并确定性拒绝，不能用本机 `local` 的回填掩盖。这项判断须有 focused regression，且验证命令能在打包前单独运行。

## 证据边界

- opt-in 真实 Codex lifecycle E2E（`pnpm test:real-codex`，隔离前提与清理见[真实 Codex lifecycle 的隔离输入与清理](../guides/real-codex-private-lifecycle-test.md)）覆盖 create、reconnect、resume 和 natural-retire；某次结果只证明该次实际 Codex 版本下被执行的 Agent Session vertical；
- 固定规模的 security/fuzz、slow consumer、daemon crash/restart、chaos/stress 和 Core/Desktop resource ceiling 证明 correctness 与资源边界，不构成性能排名；
- latency、throughput、CPU/RSS 的对比结论需要独立的重复样本、outlier policy 和同条件 Benchmark，不能从 correctness/resource receipt 外推“全面胜出”；
- 当前 Core 已消费公开 `basic-vt` checkpoint、restore bytes 与 ordered Resize 的 continuation；来源为 terminal-continuation.ts、screen-evidence.ts 和 CtxmuxRunAdapter。存在这条实现不证明新候选画面或长期 scrollback 已验收；restore bytes 不能冒充新的 PTY output，缺失 checkpoint/历史或观察未知须如实表达；
- headless 与 Renderer 共用公开 continuation 顺序，各自拥有解释和像素；Runtime 持有字节、checkpoint 与 Resize 事实。不能再把「从 byte 0 重播且等 TUI 全屏 redraw」写成唯一现行恢复模型，也不能从当前画面恢复外推连续向上阅读历史通过；
- SSH 管理连接远端已有语义 owner，按当前公共 SDK／服务合同验证；本机通过记录不代签真实 SSH、远端 Provider 或桌面验收；
- 连接器回归守在被修改的边界，改动行为须用原消费者与带负载的反例，保留授权、未知效果与独立内容用例。各类证据只证明自己的范围：`<img src>` 断言不证明浏览器解码；手工构造的 typed attachment 不证明粘贴或提交；两个 SDK fixture 都收到正文不证明两个平台都渲染了头像；飞书／Lark SDK 协议样本与 Core／CLI／Mailbox 消费测试不证明真实凭据、订阅权限、现场群、通用 Host 启动组合或最终平台送达。发布合同测试用锁定的 SDK 与 Axios 序列化对 loopback HTTP，证明产品调用链与准确字节；[room-public-journey](../../packages/connectors/test/room-public-journey.integration.test.ts) 的 Host 授权经受控 RPC adapter，不证明生产 Host 组合或本地直接授权路径；建群 adapter 测试只建立通用 Host 边界；Channel metadata 的 SDK 消费测试不证明现场订阅、数据可见性与权限；Profile refresh 只覆盖 IPC／SDK 观察，真实 Renderer 的图片解码需要生产策略；App image recovery 配置把真实 Composer 输出接到 Host 与两个 SDK，单有预备好的输入引用不证明 App 生产者。候选结果与平台现场回执留在任务证据，历史结果不代表当前安装；
- 原生产物平台从 [artifact contract](../../packages/core/src/ctxmux-artifact-contract.json) 与对应 manifest 取得；每个平台必须有同源 Native proof，不能从本机结果推断。portable 空间 API 的可安装性与 Native Run 能力分别验证。

## 界面规则与真实行为

共享对话用 `node packages/client-ui/scripts/verify-shared-conversation.mjs --mutation-and-callers` 检查构建、类型、渲染与变异。源码命中用于定位，沿真实宿主入口核对参数、分支和效果。Browser 上下文用 `node packages/client-ui/scripts/verify-browser-context-reading.mjs` 核对对话、资源与邮箱读取同一原记录。变异未命中、收集异常或无对应行为断言失败都不能算验证通过。

`capture-shared-conversation.mjs` 与 `capture-browser-context-reading.mjs` 在独立 Electron profile 采集常规与窄窗，由[独立视觉评审](../guides/agent-visual-e2e-review.md)核对实图。认证、原生设备、终端挂载和持久恢复分别沿各自场景验收。

空间呈现的视觉约束归[空间与布局](../design/presentation/spaces-and-layout.md#工作面与注意力密度)。本节描述样式与输入的失效形态和 oracle；以下原事故样本只说明当时的假绿边界，不代表当前候选已验收。静态扫描、类型检查和静态渲染各有证明范围，真实状态变化与输入写回仍按任务场景操作验证。

- **CSS 中不能写 `-var(...)` 形式的负值。** `-var(--sp-2)` 不是合法 CSS，浏览器会静默丢弃整条声明：不报错、不回退，样式表看起来正常，效果却从未发生（例如负外边距归零，依赖它居中或叠压的元素一直错位）。数值型契约测试扫不到这一类，因为其中没有数字字面量。负值写成 `calc(-1 * var(--sp-2))`，或改用不依赖数值的手法（如随自身尺寸变化的 `translate(-50%)`）。守护测试是 `apps/desktop/test/stylesheet-organisation.test.ts`，它断言全部样式表中 `-var(` 出现零次，并报出文件与行号。这类失效还会掩盖第二层错误：声明从未生效，写在里面的数值也从未被验证；修复时要重新核算那个值，不能照抄进 `calc()`。
- **低于最小 token 的圆角必须是已声明的例外。** 守护测试 `apps/desktop/test/surface-radius-contract.test.ts` 从 CSS 推出所有低于最小 token 的圆角，并核对它们是否在例外清单内；新增未声明的硬编码圆角会使它变红。
- **状态在场标志必须与样式规则成对，按元素判定。** `data-x={cond ? '' : undefined}` 只有空串与不在场两种取值，对 JS 没有信息量，存在的唯一理由是被 `[data-x]` 选中；渲染了它却没有对应的 `.该元素的class[data-x]` 规则，说明规则在重构中丢了，或这个属性本就多余、应删除。这条按定义成立，没有例外清单。守护测试 `apps/desktop/test/rendered-class-has-rule.test.ts` 逐元素把 class 与该元素的标志配对，并用一对成对样本和一对「属性名存在但不在同一元素」的样本自证这个区别。只查选择器名字是否出现会漏判：曾有一次删掉 `.log-fold[data-open] .log-fold__chevron` 的旋转规则后折叠箭头永久不转，而旧测试因为 `.log-row__chevron[data-open]` 仍在而保持全绿。同一测试的扫描面除 BEM 记号外，还收 `-button` 结尾的扁平类名：曾有人按密度合同的档位名写出 `.secondary-button`，全仓没有任何规则，按钮落成 macOS 原生样式，在深色主题里比相邻的主操作还重。扁平名此前整族不在扫描面内，这是判据形状的缺口，修法是扩大判据而不是加豁免。按钮档位与类名的对应归[控件语言](../design/presentation/shared-rules.md#控件语言)。
- **列表选中态不能出现左侧竖条。** 守护测试 `apps/desktop/test/surface-selection-contract.test.ts` 从 CSS 推出 `box-shadow: inset <n>px 0 …` 与 `border-left`（含 `border-inline-start`）两种画法的全部左缘竖条，并断言选中态类名上不存在；两个形状判定各带一条自证样本（合法的容器分隔线与内容引用条），因为认不出竖条的检查会因「没找到」而全绿。
- **Agent 状态到颜色的对照只在状态语汇定义一次。** 守护测试 `apps/desktop/test/topic-agent-status.test.ts` 防止新表面再列一遍状态与颜色。
- **样式字面值必须落在刻度或具名例外内。** [surface-scale-contract.test.ts](../../apps/desktop/test/surface-scale-contract.test.ts) 的目标是从真实消费的样式反推字号、间距与颜色字面值，核对 token、具名例外及引用来源；同一测试判断 `.agent-catalog` 的规则体同时有 `max-height` 与 `overflow`（先断言确实扫到这条规则），守的是「有界」而不是某个像素值，避免同一个数值住在两处。尺寸规则归[全局尺度与样式 owner](../design/presentation/shared-rules.md#字号阶梯)，10px 已在字号刻度内，不需额外豁免。该守卫当前待修，不能作为全仓合规或完整覆盖的证据：[样式读取器](../../apps/desktop/test/helpers/styles.ts) 只沿 `index.css` 的 CSS 导入图检查目录，却未识别 [GoalDetail](../../apps/desktop/src/renderer/src/components/GoalDetail.tsx) 等组件直接导入样式的生产路径，已会在收集阶段拒绝这些真实入口；测试只取首个 `:root`，不能代表完整层叠及[共享运行时主题投影](../../packages/client-ui/src/theme/runtime.ts)；`FONT_SIZE_EXCEPTIONS` 仍按旧 `.status__dot::after` 的 `content` 字形登记，而实际状态点已消费[语义图标遮罩](../../packages/client-ui/src/theme/icon-sprite.ts)。修复须先核非空的真实入口、全局与组件作用域及运行时变量来源，区分应用样式与第三方样式，再判断消费是否违规；未分类的字面值或未找到定义只能算诊断候选。临时绕过收集错误、删除旧断言或扩大白名单均不证明守卫已恢复，也不授权机械修改全仓视觉。
- **happy-dom 不计算布局。** 依赖子元素个数或几何的排版错误（例如 `justify-content: space-between` 遇到数量不定的子元素）不会让任何组件测试变红；这类约束在写法上消除（规则见[控件语言](../design/presentation/shared-rules.md#控件语言)），或用真实 Renderer 的采图与几何读数验证。
- 对话阅读工具或吸顶区域有改动时，运行 `node apps/desktop/scripts/fixtures/conversation-reading-density/capture.mjs <证据目录> --retry`。同一宽窗内缩窄阅读面，展开查找，用指针点击原重试，再从底部定位唯一命中。检查点击实际落到哪个控件，以及高亮原文是否落在时间尺与阅读面底部之间。这条路径也包含在[阅读密度的常规 Electron 验收](../../apps/desktop/scripts/fixtures/conversation-reading-density/main.cjs)中。
- **受 Radix `Presence` 管理的入场动画只在 `[data-state='open']` 生效。** 守护测试 `apps/desktop/test/presence-exit-animation.test.ts` 从 Desktop 与共享 UI 包的实际组件源码推导受管节点，集合必须非空，不维护手抄类名，同时保留入场动画的断言，不能靠删动效满足。静态守护不能证明退出动画完成；有意的退出动画须由真实 Native Renderer 证明完成与卸载。
- **受控表单控件必须有写回口，或显式声明永不接受输入。** 判据直接取自 React 运行时的规则：给了 `value`／`checked`，却既没有 `onChange`／`onInput`，也没有无条件的 `readOnly`／`disabled`，React 会报 "without an `onChange` handler … read-only"。受控取值与写回口按定义成对，同样没有例外清单；`defaultValue`、`readOnly`、`disabled` 本身就是判据的另一半。只有无条件的 `disabled` 才算自洽：形如 `disabled={busy !== null}` 的条件禁用在空闲时仍不可写。守护测试 `apps/desktop/test/controlled-input-is-writable.test.tsx` 静态扫描每个组件文件，并把 React 的这句告警接成断言。只用 `renderToStaticMarkup` 的测试不运行 effect、不派发 DOM 事件，抓不到这类交互失效：曾有启动对话框的两个名字输入框删掉 `onChange` 后永久不可写，相关组件测试与 `tsc --noEmit` 仍全绿。事故中的输入框正带着 `disabled={busy !== null}`；若把任何 disabled 算作自洽，这次变异仍会全绿。

## 模块质量门禁

每个由 `pnpm-workspace.yaml` 发现的模块在自身根目录维护 `quality-gate.json`。`checks` 用稳定名称直接指向真实测试或验证脚本文件。引用相对于仓库根，可指向实际验收该模块的跨模块消费者。`coverage` 分别记录 `performance`、`fluency`、`disk`、`memory`。每项列出对应的检查名称，或说明 `notApplicable` 的理由。已有适用维度缺少测试时写 `gap` 和缺失证据，沿[验收分级](#任务验收与假绿防护)确定发布影响。新增或改动的高风险能力须补足相应验收。

每轮先按[定向成本测试](#定向成本测试)在任务中写清受影响的场景、负载、成本判据和命令。逐模块复核检查与覆盖，包括共用入口改变的所有引用模块。即使沿用检查，也在最终验收前逐个运行 `pnpm verify:quality-gates --update <模块目录>`，再运行 `pnpm verify:quality-gates` 统一校验，提交更新的清单。

检查会读取工作树，含未暂存改动及未忽略的新文件。并行写入影响模块或共享入口时，在包含本次依赖的隔离候选刷新和校验。不要把他人的改动写进本次指纹，也不要在验证中改写已锁定的候选。

`pnpm verify:quality-gates` 是本机与 Verify CI 共用的入口。它检查模块是否有清单、指定测试或验证脚本文件是否存在，以及 `revision` 是否对应当前内容。指纹由模块文件的 Git 内容身份、直接引用的入口、验收维度、基准声明与其运行配置生成。模块根 README、模块内 `docs/` 的说明性 Markdown 和 [Core 指南导航](../../packages/core/guides/README.md#maintaining-system-guides)走文档验收。其他目录中的嵌套 README、生成指南的正文及 `.amux.prompt.md` 仍计入指纹。构建产物按 Git 忽略规则处理。

稀疏检出时，未展开的普通文件按当前工作树索引里的 `skip-worktree` 记录核对。实际删除或被目录替换的文件不能沿用原记录。`--update` 只写已检出的清单。具名验证的实际执行、收集非空、缺口是否可接受，以及结果对应的候选版本，继续由原验证和回执负责。

### 系统回归基准与案例回流

这里的 kernel 指可以给定输入、独立核对结果与成本的领域算法。可以是原模块里的一个函数。先写出固定操作和放大项，再选择能推翻设计的场景。

| 要回答的问题 | 原模块提供的证据 |
| --- | --- |
| 结果还对吗 | 原身份、顺序、内容和回执等领域不变量。至少一个正常输入和一个最容易误判的反例。 |
| 工作量随什么增长 | 固定有用工作、放大无关数据，在算法与实际消费者上核对完成量、读取、分配或写入。时延和峰值另记候选、机器、负载和分布。 |
| 遇到故障能恢复吗 | 按风险组合并发、乱序、重复、资源不足或中断，验证故障隔离、恢复后的原结果及残留成本。用旧行为或变异证明断言能抓到退化。 |

每个现场性能或可靠性问题都沿原模块回流。先把触发条件缩成可公开复现的输入，去掉用户内容和本机信息。同一机制的变体追加到已有用例。修复前证明能复现，修复后核对原结果和代价，保留实际调用链。可靠性案例还要观察有意义的数量，例如重复次数、漏项数、重试工作量或恢复后残留量。没有可信量尺时先保留行为验证，明确缺什么、由谁补和复验条件，不能填零。复盘只引用模块和检查名。

各模块在自己的 `quality-gate.json` 声明基准。系统从同一份清单汇总验证、基准与缺口。登记不会自动证明通过。日常只跑受影响的检查，跨模块共用真实消费者；全量和装机对照按风险安排。发布影响仍按[验收分级](#任务验收与假绿防护)判断。

**登记与复测**

- `pnpm --silent benchmark:list` 输出 JSON。按模块查 `checks`、四个维度的覆盖与缺口、可统一运行的 `ids` 和尚未接入的模块。已有 `benchmark:*` 专项命令单列在各模块的 `benchmarkScripts`，仍按各自的场景和环境运行。
- `pnpm --silent benchmark:run packages/conversation:reading-cost` 按 `模块目录:检查名` 复测，多个名称用空格隔开。`pnpm --silent benchmark:run all` 逐一运行已登记的测量。输出附带起始提交、平台、Node 版本、模块指纹和各样本读数。`reviewed` 仅表示清单指纹吻合，跨模块的依赖版本、装机身份和机器条件仍需单独核对。
- 新案例在拥有该验证的模块中复用 `checks` 的名字。在 `benchmarks` 对应键写明固定负载 `scenario`、要守住的结果 `invariant`、对抗条件 `adversary`、仓库相对路径的 Vitest 配置 `config` 和 `samples`（样本名到必需数值字段名的映射）。同一入口被多个模块引用时，只由一处登记测量。
- 用例通过真实调用取得指标，连同输入规模写入 `task.meta.benchmark[样本名]`。单位写进字段名。正确性和成本预算仍由原测试断言。整份测试通过、文件匹配且每个样本恰好出现一次、必需指标齐全且为有限数时才返回读数。某项失败保留失败原因，继续跑独立项，命令最终以非零退出。

## 任务验收与假绿防护

实现任务须同时通过变异与真实产品调用链检查。同一候选的一次验证可以分别给回归、变异与实际消费提供证据，缺哪项补哪项。

1. **改坏实际实现时，测试会失败吗？** 核对原候选通过、变异实际命中目标实现、对应行为断言失败。改写过的候选须还原复验，隔离变异可复用未变候选的正例。只改测试、编译错误或超时都不算。授权变异遵循[授权边界验收](#授权边界验收)。
2. **产品实际使用了这条路径吗？** 从受影响的实现追到业务入口和实际消费者，核对调用条件、参数和结果。文件边界和符号导出都不能证明调用成立。

验证异步操作时，分开检查请求、完成回执和实际效果。例如，收到同一阅读窗口的释放回执后，再用原游标验证窗口已失效。延迟回执时仍应通过，漏掉释放或返回错误窗口时必须失败。

私有 helper 经同文件 owner、原生 helper 协议或模块入口接到实际消费者，可以构成该链；不为取得跨文件命中额外导出、拆文件或增加包装。可用 `rg -n "<symbol>" packages apps` 定位，再沿入口核对生产路径；测试、生成物、接口声明或仅有内部自调用都不能单独证明产品消费。没有真实产品路径时仍是竖切未闭合，如实标记为 `blocked`。

修复用户现场报错时，以下两件事须分开取证。用户现场错误的原因，取自现场的原始错误、日志或状态；隔离环境里复现并修好的问题，取自复现条件与修复后的测试结果。隔离环境复现出相同报错，不等于找到了现场原因；隔离复现或局部测试通过，也不能代替用户现场错误已消失的证明，缺少现场证据时写明现场错误是否消失仍未确认。

删除同样以真实调用链为依据。删除死 props 或分支，依据是真实生产调用链与生成路径，不是文件行数；只向废弃入口喂数据的测试不能代表现有产品消费，组件变薄时仍保留实际的当前、历史、退休与无数据路径。删除任何现有保护前，须能在它所在的共同边界解释它防住的原反例；解释不出就不能删。

独立启动子进程的场景分开验证，依赖同一前置状态的连续流程保留。安全性质逐操作验证，断言故障注入确实生效。按影响选定向回归，跨边界时扩展。能隔离才并发，需串行的场景沿用原约束。

新增或修改公共能力时，接口影响判断、原业务 owner 到 RPC／CLI 的真实接线及完成边界按[公共能力贡献约定](../guides/public-capability-contributions.md#同一任务交付和验收)核对；本节继续持有变异与调用者证明的方法，不另维护方法或命令全集。

**评审严重度**按实际影响决定，包括修复引入的问题。与[事故等级](../guides/incident-writing.md#1-定性--事故等级)、[产品优先级](../../AGENTS.md#目标与优先级)分别判断。不得按位置、修复难度或为取得通过改级。

| 级别 | 影响 | 处理 |
| --- | --- | --- |
| P0 | 丢失数据、身份或 Session，安全缺口，正常使用中拿走健康能力 | 阻止该 Task 完成、合入与发布，修复后重验 |
| P1 | 真实路径的可见缺陷或违约 | 同 P0 |
| P2 | 代价明确且影响有界的缺陷、边界情况或维护漂移 | 记录问题、影响与下一步，交后续 Task 或评审，不阻止合入与发布 |
| P3 | 轻微体验或措辞问题 | 同 P2 |

问题分级不能豁免既定验收。必需检查失败、缺证据或未获必需的独立批准时，保留未完成项。怀疑失败与本任务无关时，先核对已有证据。在授权且能隔离时，用相同条件比较基线和交付候选的失败点，记录归属与影响。继续独立工作，不跳过检查或把失败记为通过。

限制类改动按 [RED-LINES《时限与容量必须守真实边界》](../../RED-LINES.md#时限与容量必须守真实边界)验证依据与影响范围。测试从正常业务规模和保护的不变量选择输入，分别证明正常使用、真实越界或故障、其他健康能力以及原身份恢复；覆盖触发后的重试、取消和回执未知时，不能重新种入数据或换身份代签恢复。仅导入实现常量再断言第 `N + 1` 项拒绝，或把常量改大后测试仍绿，只能证明实现遵循自己的选择，不能证明该限制合理。拒绝分支的变异与资源成本检查仍保留，但不代替这些行为证据；按本次受影响的 owner 和消费者选场景，不增加全仓扫描或无关验收。

默认测试自带可移植输入，不依赖[本机计划、评审](../process-directories.md)、个人 Tracker 或原仓某条旧 Git 对象。本机资料缺失或过期都不应改变结论。必需的受测对象缺失须失败，不能提前返回算通过。Tracker/Git 守卫以临时目录、真实自建 Git commits 验证原 scanner 和 CLI 的正反行为。本机任务资料另用 `node scripts/audit-tracker-test-targets.mjs --root <repository>` 检查已推进任务的无守卫 Vitest 命令点名的测试文件是否存在。目录与禁用副本不算测试文件，收集配置及实际执行仍由 Vitest 证明。缺资料或空扫描退出 2，存在缺失目标退出 1，完成且无缺失退出 0。

行为测试从实际入口触发操作，断言业务结果、协议回执或相关成本。禁止用生产源码中的局部变量名、私有调用写法、分支顺序或具体语句作为行为通过条件。等价重构应继续通过。以重试为例，验证原输入和操作身份能否保全、是否重复写入，并确认故障确实在该输入路径上触发。

`pnpm lint:test-source-assertions` 在当前 Git 改动的测试和验收脚本中提示源码断言候选。验收脚本包括 `scripts/` 下的 `audit-*`、`verify-*` 和 `prepare-*`。`--base <ref>` 可检查包含已提交内容的改动，`--all` 用于全量巡检。告警只提示复核，按[源码断言审查 Skill](../../.agents/skills/review-test-source-assertions/SKILL.md)核对原约束、等价重构和行为反例。

当约束本身就是静态事实（例如包依赖方向、导出边界或受管样式结构）时，可以扫描该约束的权威来源。扫描式契约测试必须先证明扫描有收获（如 `expect(found.size).toBeGreaterThan(0)`），再从来源反推约束，不维护与来源一起漂移的手写清单。豁免按具体选择器点名，不能全局放行某个数值。静态约束和相应行为各自提供证据，以失败对实际结果的影响定级。

切片扫描还须证明起止锚点都存在（各自 `expect(index).toBeGreaterThan(-1)`），并断言切出来的内容确实是目标片段。`indexOf` 返回 `-1` 时，`slice` 可能产出空串，让每条 `not.toContain` 恒真。守护来源：[sliced-scan-surface-not-empty.test.ts](../../apps/desktop/test/sliced-scan-surface-not-empty.test.ts)。

运行期集合的 `[].every(p)` 为 true，`[].some(p)` 为 false；测试这两个方向时，同一个 `it()` 必须证明集合非空。能用 `toEqual([...])` 钉死整体集合时优先这样写。反向断言对空集合会直接变红，不需要该守护；有意接受空集合时用紧贴上一行的 `// vacuous-ok:` 解释，不建集中豁免清单。守护来源：[vacuous-on-empty-predicate.test.ts](../../apps/desktop/test/vacuous-on-empty-predicate.test.ts)。这一族变异须按块把同一 `it()` 中该集合的每次读取都改为空，模拟生产「什么都不返回」；只在 `.every()` 调用点喂空集合无法证明整体守护有效。

纯文档按[文档修改验收](../guides/document-truth-and-maintenance.md#完成一次文档修改)核对。混合任务中的实现仍按本节验证。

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


## Survey 开页依赖回归

`pnpm verify:survey-opening --checks=baseline` 从当前 checkout 的源码检查类型、运行依赖和实际消费路径。真实 Store／Core、系统 URL／网页文件入口和编译后的公共 CLI 都须参与，用例与实际加载集合必须非空。Verify 在 `pnpm check` 前运行这一入口。

修改相应边界时，用 `pnpm verify:survey-opening` 执行专项变异，改坏目录等待、保存、请求并发和提前呈现等实现，要求对应行为断言失败，再恢复正例复验。变异找不到注入点时，专项证据未成立。常规 Verify 仍按当前候选的依赖、类型和实际行为判定。

两种模式共用私有 CLI、原 Identity runtime 构建配方和同一份 Headless Terminal 载荷。临时状态、编译产物和测试进程由同次验证清理。此入口覆盖因果依赖和原位置回执，已安装 App、默认浏览器关联、Native 首帧和网络正文加载另有实测入口。

在 macOS 上运行 `node apps/desktop/scripts/verify-browser-profile-survey-workface.mjs --case survey-opening-latency`，测量真实 Electron 内从 Main 收到系统 URL，或从 Survey 点击已保存页，到准确 Browser 画面与网页接受输入的时间。回执分别记录冷启动、热开新页、原页复用和操作回执时间。两次启动共享测试工作面。排队的系统链接应在工作面恢复期间就开始加载 Survey 模块。重启时延迟独立的旧名称回执，要求原网页先画出、名称交接随后照常返回。用同一命令分别加 `--mutation ignore-queued-survey-page` 和 `--mutation await-startup-names` 验证两条断言。系统 URL 样本从 Main 入口计时，macOS 外部应用和 LaunchServices 的分发时间需另外测量。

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

将相同 fixture 和 Electron 版本的原基线与候选配成至少三组，交替运行顺序。`node apps/desktop/scripts/verify-conversation-continuity-costs.mjs --input <配对文件>` 读取 JSON 的 `pairs`，每项的 `baseline` 与 `candidate` 指向各自 `receipt.json`，`restart` 指向同一候选的方向与重启回执。检查器核对实际候选和样本身份，同时比较从原 Activity 启动呈现与从第一条读取请求起算的最新正文时延，并输出追加、回翻、分位数和观察到的波动。`pnpm test:fast` 编译后通过 `pnpm test:conversation-reading-cost` 运行分片与 [Core 阅读成本套件](../../packages/core/test/vitest.conversation-reading-cost.config.mts)，持续检查确定性工作量上限。

交付检查要求候选测量和隔离进程重启回执对应当前工作树的 Git HEAD，配对运行时段互不重叠。各轮配对与恢复使用相同的测量夹具，包含进程引导、来源生成和长任务采集。所有配对使用同一 Electron 版本。历史回执用采样时的同版检查器加 `--offline` 复算。该选项仅解除当前 HEAD 绑定，仍校验夹具指纹和当时要求的观测。隔离进程不能证明用户原工作面的重开结果。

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

下表按[评审严重度](#任务验收与假绿防护)定级。组合输入按所改 owner 选择，同一不变量在最快权威层反证一次，再沿实际产品消费者证明接线。影响公共行为、回执、发现或路由时验证受影响的 RPC／CLI。不同故障状态共用同一实际出口时，优先验证能同时覆盖出口与影响的场景。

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

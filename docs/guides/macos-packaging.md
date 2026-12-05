# macOS 打包与安装

打包或安装前核实负责人。已有负责人时先与其对齐，由其统一执行。委派本机更新须说明能否替换 App、重启 GUI。负责人依据候选与授权[选择入口](#入口产物与安装位置)。仅授权热更且不兼容时，保留工作面并说明所需动作。

先将本批已验收改动集成到 main，从锁定的提交构建完整交付物。复用任务验收，除用户明确要求外不追加前置检查。交付范围限于构建、组装、签名、身份核对与保护用户数据的安装。核对源码、编译内容和实际安装包是否对应同一候选，兼顾速度和 CPU、内存、磁盘占用。

构建机制见 [Desktop 更新架构](../architecture/desktop-updates.md)。完整安装遇后台不兼容时，交付方按[分层更新与回切](../design/behavior/session-recovery.md#分层更新与回切)自动对齐版本，保全原库和工作面。遵守[停机授权](../../AGENTS.md#打包)，在线交接与停机恢复[分别验收](../design/behavior/session-recovery.md#更新安装与恢复验收)。

- 首次打包先看[最短交付路径](#最短交付路径)，再按[交付目标选择命令](#入口产物与安装位置)。
- 更新遇到 `runtime-review` 时，先看[现有 Runtime 的升级](#现有-runtime-的升级)。原库与候选格式不同时，按[跨格式转换](#跨格式转换)核对。
- 已有签名候选时，从[失败阶段续做](#失败后从准确阶段续做)，最后核对[实际加载身份](#安装后的身份核对)。

## 最短交付路径

影响当前操作的修复（如 Terminal 或 TUI 故障）在自身验证通过后及时打包安装，无需等待无关功能。保全原工作面和健康 Run，分别验证安装成功和用户问题是否解决。

### 1. 锁定 main 提交

记录开包时最新 main 的 commit 和 tree。共享工作区有并行修改时，在该提交的独立干净 worktree 构建。保留他人的修改，不用 stash、切换共享分支或清场换取干净目录。构建中 main 继续前进无需自动重打。交付时注明锁定的提交，开包后的改动不在本包范围内。

可以复用一份明确由打包流程持有的专用 worktree。先确认它仍在本仓库注册，没有在途构建、未提交或未跟踪的工作，再只更新这份 worktree 到锁定的提交。可选的本机记录 `.local/package-delivery/reusable-worktree.json` 由打包 Agent 自行维护，仓库脚本不会读写。记录缺失或状态不明时保留原内容，另建隔离 worktree。

### 2. 准备依赖，选择入口

复用专用 worktree 中与锁文件一致的 `node_modules` 和原路径的原生构建缓存。依赖输入变化时，按锁文件重新安装。

- 缓存齐全时可用 `pnpm install --offline --frozen-lockfile`，缺项时用正常锁定安装补齐。
- 同路径的本地 `file:` 归档内容变化也算依赖变化。pnpm 的重复安装优化可能漏刷归档，此时用 `--config.optimistic-repeat-install=false` 更新受影响依赖。
- 运行时沿锁定依赖的官方安装入口准备。不要依赖开发目录残留、自建下载器或其他 App。

从[交付命令表](#入口产物与安装位置)选择一条路径。完整打包命令从干净源码树重新构建，已包含依赖构建、组包、签名和产物检查，外层无需再跑完整 build、typecheck 或测试套件。签名候选安装失败时，按[失败阶段](#失败后从准确阶段续做)复用原产物。

### 3. 复用同一候选与已有结果

App、DMG 和安装副本来自同次构建。逐阶段核对身份，复用功能任务已有验收。DMG 压缩和 App 复制会争用磁盘，默认错开重 I/O 任务。同机还有其他 Agent 工作时，优先减少并发和重复副本。

只在阶段转换或具体失败时读相关日志，避免高频扫描全局进程、目录和工作面，避免重复计算整包散列。镜像创建、准确卸载和验证均成功后，立即释放 DMG 输入副本，再创建核验副本。失败时保全诊断与暂存内容，不提前删除输入或改变已签源。

### 4. 安装后核对实际加载，再清理

安装 App 后，从 `~/Applications/AgentMux.app` 经 LaunchServices 正常启动并通过就绪检查。按[安装后的身份核对](#安装后的身份核对)确认实际加载的 Main 与 Renderer、必要持久保存、原工作面和相关 Runtime／Run 状态。仅凭磁盘身份或版本号无法判断进程加载了什么。

最后清理本次不用的中间产物和 worktree。可保留一份供后续打包复用的专用 worktree 和构建缓存。保全在用映像、未保存工作和必要原始回执。清理不作为安装前提。

## 入口、产物与安装位置

整包从锁定的干净提交构建，Desktop 的 prebuild 负责工作区依赖、原生组件与资源。

| 本次要交付什么 | 入口 | 结果与后续动作 |
| --- | --- | --- |
| 更新本机，允许按需重启 GUI | `pnpm update:local` | 构建一次。候选与已装 App 的 `shell`、`ctxmux` 指纹都匹配时热更 Renderer；`ctxmux` 匹配而 `shell` 不匹配或缺失时，用同一次构建签出并安装完整 App。已装 App 缺少前端 release 清单也走 App 安装，由安装器核对实际 Runtime。 |
| 仅允许热更 | `pnpm update:renderer` | 匹配时只切换 Renderer，Main 与 Run 继续运行。需要安装 App 或评审 Runtime 时，命令返回原因与后续入口，负责人按本次委派范围处理。 |
| 本机直接安装完整 App | `pnpm package:mac:install --app-only` | 签名、核验并安装到 `~/Applications/AgentMux.app`。原 GUI 正在运行时先确认保存并正常退出，再启动候选；已有旧 App 移入 Trash。 |
| 暂缓 Native 升级，明确要安装 App | `pnpm update:local --ui-only` | 直接选择 App 安装并启动候选 GUI，已有 Runtime 服务时核对候选能否接入，无 listener 时由正常启动创建 Runtime。安装器按需重载 semantic Host，分别报告 UI 与 Native 的结果。 |
| 构建分发件 | `pnpm package:mac` | 生成 `apps/desktop/release/mac/AgentMux.app` 与包含该已签 App 的同批 DMG（未公证）。选择 `pnpm package:mac:install` 会同时安装该候选。 |

`--app-only` 选择产物，本机 App 路线省去 DMG 的创建、挂载核验与发布，保留 App 的签名、Runtime 核验和启动验证，回执为 `dmg=not-requested`。`--ui-only` 选择安装意图，在直接安装入口也可与 `--app-only` 合用。两者可以独立选择。

回切前端用 `pnpm update:renderer:rollback` 或应用菜单 View > Revert frontend update。排查同名 App 用 `pnpm package:mac:report` 核对候选、canonical 安装、系统 Applications、开发缓存与运行实例。报告在候选缺失或输出不完整时给出缺少的路径，仅作诊断。

`apps/desktop/out`、DMG 挂载目录和任意临时或旧的 `.app` 都不能安装；只有同一次 clean build 产生的 `release/mac/AgentMux.app` 能进入安装动作。远端机器安装可以传输这份同批已签候选及准确安装源码／运行依赖闭包，保持 `release/mac/AgentMux.app` 的构建来源、签名与传输完整性，再调用原 `installApplication`；传输不产生第二候选或第二安装器，也不能把任意 DMG 提取副本当作已核候选。候选在签名、身份核对或安装前启动验证的任一步失败时，入口保留现有 canonical 安装并报告失败阶段，不能把旧包或半成品报告为新版本。已安装的旧副本只移入 Trash 或经用户确认清理；可再生的私有暂存沿下文 owner 自动收尾，不删除 Application Support、Session、Run 或工作区数据。

### 现有 Runtime 的升级

本机完整更新发现两个已知的 `ctxmux` 指纹不同时，自动进入完整安装。仅热更或指纹缺失时仍报告 `runtime-review`。复用[原默认预算下的冷启动与恢复验证](../design/behavior/shared-rules.md#低资源下的正确性与可恢复性)及 Provider 恢复评审。已有材料可通过 `--runtime-reviewed=<评审记录路径>` 提供。以实际签名制品、服务归属和双方声明决定交接方式。

1. 支持在线交接时，沿原 Runtime 验证健康 Run。在线握手失败或归属未知时保留服务，不能转为停机。
2. 交接格式明确不兼容、磁盘格式相同时，安装程序须独立于原 Runtime 运行。原后台在线时，系统弹窗列明本机任务数和中断影响。用户取消则退出安装。确认后复核工作面保存，正常退出 GUI 和 Core，复核任务清单，再由原 Native 正常停止任务并提交输出。新增任务、停止未确认或写入未完成时保留原恢复入口。原后台已停止则直接核验。
3. 持原锁在同级目录保留 Native 备份，Core 的 `hooks` 留在原位。用两版 Native 分别打开私有副本，逐 Run 比对完整终态、输出范围和保留字节。切换前复核原库与备份摘要。重开时核对原身份、历史和工作面，在 `native.restart` 记录已停任务和恢复目录。已结束的任务需要沿原 Session 继续，不重放输入。磁盘格式不同按下节处理。

界面先打开时，`wait-for-cold-listener` 只等待原后台地址就绪，不重复启动应用、重发停机信号或重新扫描历史。后台响应后仍要核对实际映像、Runtime、原库和每条历史。等待耗尽只说明尚未确认，不能据此回切。

同格式停机升级由安装器负责提示。调用方保留 `ui.failure` 和原事务，不要根据退出码再弹通用警告。若 `ui.observation` 已存在，沿原安装和原备份补验尚未确认的后台状态，保留首次记录。详情和路径只写入本机记录。

用下方隔离测试命令复核同格式停机时，改用环境变量 `AGENTMUX_TEST_RESTART_OLD_ARTIFACT` 和 `AGENTMUX_TEST_RESTART_NEW_ARTIFACT` 指定两版制品。

包内制品相同而当前后台仍在上一个映像时，普通更新进入原完整安装路径。已移走的旧映像没有可读制品时，可在同一个评审 JSON 的 `outgoingArtifact` 字段提供已核准的原 manifest 所在目录，相对路径从评审文件计算。安装器用实际进程的代码签名身份核对准确旧制品，随后按原热交接流程验证。

发送交接信号后，旧后台可以在校验历史期间继续服务。观察期结束仍读到旧映像时，安装器报告交接结果未确认，保留两个 App 和已就位的候选，供负责人继续核对同一次操作。只在确认信号尚未发出且原后台及其 Run 可用时才走原回切路径。

### 跨格式转换

跨状态格式时，用新目录验证新制品，用旧版与旧库验证原恢复，再在停机封存副本上演练转换。切换前暂停向原 Runtime 提交新工作，等原 Run 自然结束或取得用户对中断的确认。逐 Run 核对已发布和已持久提交的输出位置，包括已经退出的 Run。记录已知的发布位置，必要时由原版在原库完成恢复。原 Runtime 确认提交位置覆盖所记录的发布位置后，才可封存。无法确认时，保留旧包和原库并停止切换。

由 ctxmux 在停机封存副本上执行转换。验证候选确实冷读到原 Runtime、Run 和原字节，再将准备好的状态目录交给完整安装。转换或本机验证尚未完成时，保留已安装 App 和原库，继续在隔离目录验收候选。

完整安装通过 `--runtime-reviewed=<文件>` 读取 JSON 评审。跨格式切换使用其中的 `coldConversion` 对象。

| 字段 | 内容 |
| --- | --- |
| `schema` | `agentmux.cold-runtime-conversion.v1` |
| `source` | 当前已装 Runtime 的 `manifestSha256`、原 `runtimeId` 和停机原库的 `stateSha256` |
| `target` | 经验证候选的 `manifestSha256`、冷读所得 `runtimeId`、`stateSha256` 和 `stateDirectory`。该目录与原库同级，路径可以相对于评审文件。 |
| `conversion` | ctxmux 成功转换的原 JSON 回执 |
| `runs` | 封存前由原 Runtime 确认的完整 Run 清单。每条记录 `id`、已结束的 `state`、`published` 和 `committed` 输出位置。 |

人工评审使用旧制品核验时，如果已安装的 App 已经携带候选 Runtime，而原库仍需转换，在同一评审 JSON 中设置 `outgoingArtifact`，指向原库写入者的完整制品目录。安装器按 `source.manifestSha256` 核对该制品，再使用同一个冷转换事务。当前 App 包内的候选制品不能充当原制品。

### 修复已安装 App 的本机 Runtime

正常启动已安装的 macOS App 时，主实例确认本机端点已停且候选声明的格式高于原库，自动调用包内维护程序。已认领但结果不明的操作继续查原回执。安装激活和回切重开不会再发起升级，设置刷新与 Region 观察均只读。

包内 ctxmux 的 `convert-state` 持锁读取支持的原库，校验并复制原有历史。维护程序比对原 Runtime 身份、Run 数和保留字节总数，保存 `source.verifier` 为 `ctxmux.convert-state` 的本机评审。安装器用同一候选从独立封存副本重新执行原生转换，核对原生回执，再冷读比对两份结果的每条 Run、输出范围与回放摘要。此路径只接受同一已安装制品，不需要临时 owner 文件或旧 App。原程序仍在运行时不能走这条路径。

核验通过后，原安装事务保存工作面、正常退出、保留原库并重开。安装器在交换前复制 Core 管理的 Hook 和回执，按原样保留托管框架相对链接。自动准备失败时可在原 Region 使用 **Review local Runtime repair…** 再次检查。人工提供的评审仍需单独核对和确认。

已有上述评审与转换目录时，可直接用已安装 App 作为候选，沿原安装事务修复其本机 Runtime。执行时由安装器保存工作面并重开 App。执行和查询使用同一操作 ID 和评审文件路径，查询只读原回执。

```sh
node apps/desktop/scripts/repair-installed-runtime.mjs apply "$operation_id" "$review_file"
node apps/desktop/scripts/repair-installed-runtime.mjs inspect "$operation_id" "$review_file"
```

评审所在目录保留该操作的原始请求和结果。Runtime 与界面结果分别报告。结果未知时沿同一操作查询，等待核对原库、转换库和运行状态。已确认回切时，重新核对本次评审仍适用于原库及候选，随后可以选择新的操作 ID 重试。

安装器还未记录原认领时，可在原 Region 选择 **End unclaimed repair**。维护程序通过同一操作目录确认是否仍可结束，记录已确认的未开始状态后才允许用户建立新评审。已经认领的操作继续沿原回执核对。

### 目录交换与回切

目录封存摘要由安装器的 [`sealColdRuntimeDirectory`](../../apps/desktop/scripts/package-cold-runtime-conversion.mjs) 对已停机、持锁的原库和验证后的转换库分别生成。正式安装在同一事务中交换目录，并把旧库保留在评审中所选的同级目录。回执记录旧库位置及实际启动的 Runtime 身份。首次允许候选接收工作前的交换失败可回切。候选已经可能接收新操作时，若启动结果未确认，则保留两份库和两个包供原事务核对。

退出原 App 前，安装器从两份封存库的私有副本核对实际格式和 Runtime 身份。手工评审用对应的新旧 Native 制品，自动评审用本机原生转换复验。两条路径都核对完整 Run 清单、保留输出位置及原始输出字节摘要。安装器从 SDK 读取各 Run 的[完整终态](../design/behavior/session-recovery.md#分层更新与回切)，在副本对照和正式重开时分别核对。评审清单中的状态类别只用于清点。输出校验每次读取一个 Run，沿 Native 的原始回放输出计算摘要。任一实际事实与评审不符时保留原界面和原库。

原生确认取消后，安装器使用同一 Native 锁核对待回收的转换副本。只有确认副本仍属于本次未执行的评审时才将它移出原位置并清理。已经交换后留下的原库仍随原操作保全。

### 隔离验证跨格式转换

在 macOS arm64 上，从已安装测试依赖的仓库根目录运行[隔离冷转换测试](../../apps/desktop/test/package-install-cold-conversion.test.ts)，可复现转换、提交和回切。两个变量分别指向原版和候选的完整 `darwin-arm64` 制品目录，内含同源的 daemon、SDK 与 manifest。原制品可从对应 AgentMux 提交的 [vendor 目录](../../packages/core/vendor/ctxmux/darwin-arm64/manifest.json)取出。源库资格以候选 `ctxmuxd convert-state` 的原始回执核对。版本页的 wire protocol 号码不能判断磁盘格式。

```sh
AGENTMUX_TEST_COLD_OLD_ARTIFACT="$old_artifact" \
AGENTMUX_TEST_COLD_NEW_ARTIFACT="$candidate_artifact" \
node node_modules/vitest/vitest.mjs run --no-cache --maxWorkers=1 apps/desktop/test/package-install-cold-conversion.test.ts
```

两份制品都提供时用例才运行。测试在临时目录内以真实旧版 Native 生成数据，再经原安装器运行候选 Native，核对原 Runtime ID、Run ID、回放和失败保全。GUI 与 Semantic Host 用测试替身，Desktop 工作面与 Provider Session 的原身份恢复沿[恢复验收](../design/behavior/session-recovery.md#更新安装与恢复验收)单独验证。

### 仅在明确新建 Runtime 时使用冷替换

`--cold-runtime` 仅用于明确选择全新 Runtime 的完整安装。安装器两次核对所选监听已停止且状态目录为空或尚未创建。目录里已有文件、监听恢复或观察不明时，保留现场并停在替换前。现有状态的跨格式升级沿[转换流程](#跨格式转换)验收，普通同代更新仍用原入口。

安装预检沿正式启动使用的登录会话解析 Runtime 地址。冷替换开始启动候选后，如果激活结果不明，保留两个 App 和现场，按结果回执核对目标库及 daemon，再决定恢复动作。

### 产物的自动收尾

创建副本的流程负责释放它，不另设后台清理器：

- 安装器创建的私有暂存，在复制、验签或安装前资格检查失败、尚未开始目录切换且原已签源仍能确认同一候选时自动移除。唯一候选、明确采用的原暂存、已经进入切换或回滚的候选继续保留供续做。清理失败附在原错误上，不覆盖原失败，也不触发重放安装。
- Mac DMG 与 Linux 命令行分发入口将归档发布到同一仓库的共享 `.local/package-delivery/artifacts/<target>/`，打印准确路径、摘要和清理结果。直接交付该路径，不再自行复制日期目录或额外 App。`--app-only` 不发布归档；可复用的 Linux 构建函数仍只写调用者指定的输出。
- 每个 target 尽力保留最近两次完整发布；新包完整写入并核对身份后才清理更旧的归档。挂载、打开或占用观察不明的包保留，后续发布再尝试。并发发布可暂时多留，不为严格数量引入锁或守护进程。只处理此 writer 的完整回执与原对象，不扫描旧历史目录、未完成发布、worktree 或 Trash。
- 发布或清理失败单独提示，原构建输出、安装结果和可用能力保留；不为此重构、重签或重新安装。小回执保留，构建缓存与专用 worktree 沿原归属规则复用。

### 签名身份

普通打包入口在干净 checkout 上先走原签名检查。该检查与辅助模块导入可在 Core 和 Host 编译产物尚未生成时完成。安装阶段按实际操作加载平台 Host 服务，短暂的所有者核对沿被核对 App 的准确 RPC 与路径规则执行。

- 正式签名：把 `AGENTMUX_MACOS_SIGN_IDENTITY` 设为可用 Developer ID Application 证书的准确 SHA1；未设置时读取本机记录 `~/.agentmux/signing/identity.json`。
- 本机签名身份：先运行一次 `node apps/desktop/scripts/macos-local-signing.mjs --setup` 建立身份，再运行 `--trust`，由本人认证当前用户的代码签名信任策略。
- 开发打包须显式加 `--ad-hoc`。它与环境变量中的证书互斥，也不能与 `--install` 一起使用（每次构建都会改变隐私授权身份）；不确认授权连续性，并跳过 LaunchServices 检查。

### 安装后的身份核对

- 候选携带来源身份 `package-identity.json`：源码 commit、tree、应用版本、平台与架构。安装前后核对同一身份；版本号相同不等于产物相同，排障不能只看 `CFBundleVersion`。
- 重启从 `~/Applications/AgentMux.app` 发起，把运行进程的真实 executable path 与 bundle 内的 `package-identity.json` 对上；对不上时报告「启动了其他副本」，不能解释成代码回滚。
- 热更返回 `frontend_already_active=true` 只说明候选与磁盘上的选择相同。用 `connectAgentMuxRpc()` 的只读 `app.inspect` 核对实际加载的 UI 身份和完整工作面，成败都释放连接。观察失败保留原状态，不能据此判定 Main、Session 或 Run 失效或停机。
- 交付说明里的关键用户能力沿用任务验收已有的「设计约束 → 生产实现 → 测试调用者」三段证据。删除了实现文件时，指出替代实现与仍在生产路径上的调用者，或标为待人工复核；单元测试本身不能证明能力没有被并发改动从产品路径上去掉。

## 必要核对与触发式补查

| 阶段 | 本次应消费的证据 | 何时才补查 |
| --- | --- | --- |
| 源码与构建 | 锁定的 commit／tree、准确构建结果 | 源码身份漂移或具体编译失败 |
| 候选与 DMG | 原入口产生的签名、来源身份、组装结果 | 候选字节变化、签名失败或容器身份不符 |
| 安装与重启 | 原安装动作结果、实际加载的包和 Renderer、工作面及相关 Runtime 事实 | 退出、加载或保全出现具体失败／差异 |
| 清理 | 本次准确目录的提交、未保存内容与占用事实 | 目录存在独有工作、在用引用或归属未知 |

这不是让操作者再手工执行一遍同名检查。入口已有准确结果时直接复用；缺口只补该项。打包复用各任务已完成的功能与视觉验收：除用户明确要求，不把全量回归、功能 E2E、重复图审、深度签名核验、多轮全文件比对、全仓资源盘点、无关验收或等待后续提交加成前置条件；候选未变且没有具体失败依据时，不以「多验一次总没错」重复构建、扫描或校验。安装不重新证明全部功能、打开隐藏 Browser 页面、等待所有页面联网或要求同事停止开发。原安装入口对新复制目标的签名与身份核对仍有自己的范围。

## 失败后从准确阶段续做

先按[现有 Runtime 的升级](#现有-runtime-的升级)或[跨格式转换](#跨格式转换)核对原事务、授权与输出提交。健康 Runtime 优先原地交接。确须冷停且已获中断确认时，按出站版本的合同使用原生停止或其公开的 Run Stop。回执未知只查原操作，不能重发停止或启动候选。

只修复失败阶段，复用仍有效的构建、签名候选和暂存副本。时限只约束它准确保护的对象，观察未知不授权停止进程、重放操作或重构未变化的候选。

- **Renderer 构建耗尽 Node 堆时。** Electron Vite 报 `JavaScript heap out of memory` 且主机有足够可用内存时，可仅为这次打包命令设置 `NODE_OPTIONS=--max-old-space-size=12288`（12 GiB），从同一干净提交重试。
- **先保留原 operation 与结果。** 区分未开始、暂存完成、已替换、已启动和观察未知。确认原进程及实际副作用后再续做，后续成功仍保留原失败回执。已有签名源和原暂存目录时，直接调用 [installApplication](../../apps/desktop/scripts/package-macos.mjs)，通过 `preparedApplicationPath` 指定该次安装的独立暂存目录。函数保留并复用原暂存，核对它与签名源的包身份、主程序和签名封印，继续原验签与后续检查。`package:mac*` 命令没有对应参数。
- **复制慢不等于 App 故障。** 不给额外包装器随意套一个比真实复制更短的总超时；原安装入口的复制并未使用 GUI 就绪时窗。超时后先确认复制进程已结束、canonical App 是否变化，再处理该次不完整暂存目录。不要因复制失败重编译或重签未变化的候选，也不要改大 GUI／Runtime 时窗来处理磁盘复制问题。
- **启动烟测等待原消费者的真实就绪。** Hosted consumer 初次连接尚未确认时，保留原诊断并等待其既有后台重连；恢复通知只唤醒同一消费者的完整 bootstrap 确认，不直接代签 ready。父级原总时窗继续约束烟测，不另加重连循环、预算或 Runtime；准确终局与取消仍释放本次观察。
- **Host 身份与 UI 读取不另套固定子进程总时窗。** 续做原安装时，消费原 fenced bootstrap／`app.inspect` 的真实回复或失败，不提前杀掉仍可完成的查询。保留原 UI activation 的轮次等待范围，不把它宣称为已实现的在途取消。原 Runtime、PID、UID、出生时间与映像归属核对继续有效；观察未知不授权停止未知进程，也不要求重构未变化的已签候选。
- **Runtime 声明查询等待原进程实际退出。** 已签候选复制后的 `--version` 读取不另加固定取消时窗；完整输出仍须通过版本、protocol、handoff 及前后 inode／digest 核对。等待期间立即报告准确候选、查询 PID 和已等待时长，并每五秒更新；SIGINT／SIGTERM 只结束这一个声明查询子进程，等待其真实关闭后沿原安装失败回执说明中断，保留同一已签候选。原已签源仍在时可释放可再生暂存；唯一或明确采用的原暂存继续保留。查询中断不能证明 Runtime 故障；原 App、运行中的 Runtime 和用户数据保持原样，复用同一已签候选从准确阶段续做，不因此重构或重签 App。
- **签名深度核验等待真实结果。** `codesign --verify --deep` 的耗时随候选内容增长，正式入口显示当前核验阶段，不以固定短时窗杀掉仍在进行的核验；终端可沿原方式中断本次打包。证书、身份和签名失败仍按原结果拒绝，其他原生查询的时窗不变。
- **GUI 与 Node 模式分开。** GUI 启动沿原入口从环境副本移除 `ELECTRON_RUN_AS_NODE`；CLI 和 semantic Host 的有意 Node 模式保留。这里只调整 Electron 启动模式，不移除、改写或伪造 Agent 凭据与权限身份。
- **退出检查只判断真实当前对象。** 进程 `admissions` 是历史，当前 `serving` 与准确 UID/PID/birth、实际映像和执行模式才参与当前归属判断；展示 title 或 argv 变化不撤销同一对象的模式读取，也不授予 GUI 身份。安装器对这个 GUI 的 PID、启动时间和 App 路径核对后发出 macOS 正常 Quit，等待原 GUI 和工作进程真实退出。请求回执仅确认请求阶段；Desktop 本地诊断保留 Renderer 或窗口保存的准确失败阶段。semantic namespace、GUI worker 和独立 Run 的范围沿原机制核对。旧 GUI 在切换前重开时，刷新它的准确保存／退出观察，复用已准备好的候选。
- **首次升级 Desktop 用户数据存储 owner。** 旧运行版本缺少 native 保存观察时，热安装会在退出前拒绝；Chromium 目录存在和 void flush 都不能补成写入回执。先经原 App 的正常退出保留其数据，再沿同一安装入口走已有 cold 路径，不强杀 GUI 或另开数据根。[安装事务](../../apps/desktop/scripts/package-macos.mjs)只切换应用目录；新 Renderer 读取原根中的旧数据，并由 Main 的一次性导入取得真实写入确认。缺少 outgoing 工作面观察的 cold 收据保持 `unknown`，不能证明原布局、草稿或 Session 已完整连续恢复；实际恢复仍按[持久化合同](../design/behavior/persistence.md#退出更新与恢复)核对。
- **接口拒绝只解释该次操作。** Core `runtime.*` 的身份拒绝不等于 macOS 文件安装也被拒绝；但不能通过去掉凭据、换终端或代按确认来重做同一个被拒操作。依据用户已有安装授权和准确操作范围继续可执行步骤，不额外制造人工确认门。仅完成 App／Renderer 替换、保留旧 semantic Host 时，应分别报告这些结果，不能宣称 Core 服务已重载或 Native 已升级；正式安装器的 Host reload 路径仍以实际源码与回执为准。

## 记录耗时，不把经验变成额外验收

打包和安装日志应让操作者区分构建、组包、签名与验证、DMG、安装和工作面恢复。记录已结束阶段的耗时。等待原 GUI 或重启后的 GUI 通过资格检查时，报告当前检查、已等多久以及最近一次可报告的具体原因。恢复观察尚未返回时保留未知，沿原安装回执确认结果。按阶段消除重复构建、过短时窗引发的重复制和不必要的轮询。常规交付复用已有阶段耗时与失败回执，具体异常再做定向测量。

安装调用方须完整保留返回或异常中的 `transaction`，包括 `ui.continuity.before/after`，沿原诊断规则写入本机回执；只摘录 status／error 会丢失正式保存与恢复的比较依据。包装器较早的 inspect 不能代替安装器实际退出前的观察。正式原件缺失时，该次连续性保持 `unknown`；当前已装版本的独立重启验证是新操作，不能追认旧次成功，也不能据跨越正常操作的两次快照差异直接重写用户布局。

切换 Native 状态前触发原 App 恢复时，原安装回执的 `ui.failure` 记录触发恢复的阶段与原因。恢复应用目录、重开原 App 或核对原工作面失败时，`ui.recoveryFailure` 记录第二个阶段与原因，界面结果为 `unknown`。原 Native 未切换时仍为 `unchanged`。原 Region 的修复详情与随包 Worker 的 `inspect` 沿同一操作读取该回执。

每次打包的原始时间线、具体提交、PID、临时脚本与重试证据只留本机过程目录；后续可复用做法保留在本页，不能从文档更新推断打包工具已获得新的实现能力。

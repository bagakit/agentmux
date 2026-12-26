# macOS 打包与安装

打包或安装先核实唯一负责人，已有负责人时先与其对齐，由其统一执行。委派须明确能否替换 App、重启 GUI。**仅获热更授权时用 `pnpm update:renderer`。** 不相容就保留工作面，说明还需要哪些动作。`pnpm update:local` 可能直接进入完整安装。

- [首次交付](#最短交付路径)先锁定已验收的 main 候选，再按[授权和产物选命令](#入口产物与安装位置)。
- [已有 Runtime](#现有-runtime-的升级)先核对实际服务与候选。在线交接与停机恢复[分别验收](../design/behavior/session-recovery.md#更新安装与恢复验收)。[停机前说明中断影响并取得用户确认](../../AGENTS.md#打包)。安装授权不代替这项确认。
- [已装 App 的本机 Runtime 需要修复](#修复已安装-app-的本机-runtime)时先查原操作。其余失败按[准确阶段续做](#失败后从准确阶段续做)，保全原库与工作面。

构建机制见 [Desktop 更新架构](../architecture/desktop-updates.md)。完整安装遇到后台不兼容时，在已授权范围内按[分层更新与回切](../design/behavior/session-recovery.md#分层更新与回切)对齐版本。

## 最短交付路径

影响当前操作的修复（如 Terminal 或 TUI 故障）在自身验证通过并集成到 main 后按授权及时交付，无需等待无关功能。保全原工作面和健康 Run，分别验证安装成功和用户问题是否解决。

### 1. 锁定 main 提交

记录开包时最新 main 的 commit 和 tree。热更也要核对构建来源，[打包入口](../../apps/desktop/scripts/package-macos.mjs)选中 Renderer 后会在整包的干净树检查前返回。

共享工作区有并行修改时，在该提交的独立干净 worktree 构建。保留他人的修改，不用 stash、切换共享分支或清场换取干净目录。构建中 main 继续前进无需自动重打。交付时注明锁定的提交，开包后的改动不在本包范围内。

可以复用一份明确由打包流程持有的专用 worktree。先确认它仍在本仓库注册，没有在途构建、未提交或未跟踪的工作，再只更新这份 worktree 到锁定的提交。可选的本机记录 `.local/package-delivery/reusable-worktree.json` 由打包 Agent 自行维护，仓库脚本不会读写。记录缺失或状态不明时保留原内容，另建隔离 worktree。

### 2. 准备依赖，选择入口

复用专用 worktree 中与锁文件一致的 `node_modules` 和原路径的原生构建缓存。依赖输入变化时，按锁文件重新安装。

- 缓存齐全时可用 `pnpm install --offline --frozen-lockfile`，缺项时用正常锁定安装补齐。
- 同路径的本地 `file:` 归档内容变化也算依赖变化。pnpm 的重复安装优化可能漏刷归档，此时用 `--config.optimistic-repeat-install=false` 更新受影响依赖。
- 运行时沿锁定依赖的官方安装入口准备。不要依赖开发目录残留、自建下载器或其他 App。

从[交付命令表](#入口产物与安装位置)选择一条路径。完整打包命令从干净源码树重新构建，已包含依赖构建、组包、签名和产物检查，外层无需再跑完整 build、typecheck 或测试套件。签名候选安装失败时，按[失败阶段](#失败后从准确阶段续做)复用原产物。

### 3. 复用同一候选与已有结果

App、DMG 和安装副本来自同次构建。逐阶段核对身份，[复用已有验收](#必要核对与触发式补查)。兼顾 CPU、内存和磁盘占用，默认错开 DMG 压缩与 App 复制。同机还有其他 Agent 工作时减少并发和重复副本。

只在阶段转换或具体失败时读相关日志，避免高频扫描全局进程、目录和工作面，避免重复计算整包散列。镜像创建、准确卸载和验证均成功后，立即释放 DMG 输入副本，再创建核验副本。失败时保全诊断与暂存内容，不提前删除输入或改变已签源。

### 4. 安装后核对实际加载，再清理

完整安装和仅更新界面都须通过[升级授权核验](../design/behavior/remote-management.md#升级必须保全授权)。即使旧服务未运行或只剩原资料目录，也须在激活服务前读取原授权。原库读取可能等待写锁。等待后须重新核对原服务的 Owner、PID 和进程启动身份，再向原进程请求退出。已有服务退出后、交换应用前再检查一次。新服务通过原库、进程映像和授权核验后，安装器才输出 `upgrade_authority=confirmed`。首次安装且没有原资料目录时无旧授权可比较。Finder 触发已安装 Host 的替换也须通过前后核验。

若停服后、切换前核验失败，保留原 App 和资料目录，核实原授权后从原 App 恢复服务。若激活后核验失败，保留两份映像和原回执，先查当前服务实际加载的映像与原库绑定。不得交换正在使用的目录或自动写回旧授权。

安装 App 后，从 `~/Applications/AgentMux.app` 经 LaunchServices 正常启动并通过就绪检查。按[安装后的身份核对](#安装后的身份核对)确认实际加载的 Main 与 Renderer、必要持久保存、原工作面和相关 Runtime／Run 状态。仅凭磁盘身份或版本号无法判断进程加载了什么。

安装后按[产物归属](#产物的自动收尾)和[回收条件](../process-directories.md#生命周期与回收)清理本次不用的副本，可保留一份专用 worktree 与构建缓存。保全在用映像、未保存工作和必要原始回执。清理不作为安装前提。

## 入口、产物与安装位置

整包从锁定的干净提交构建，Desktop 的 prebuild 负责工作区依赖、原生组件与资源。

| 本次要交付什么 | 入口 | 结果与后续动作 |
| --- | --- | --- |
| 更新本机，允许按需重启 GUI | `pnpm update:local` | 构建一次，按[本机更新的选择条件](#本机更新的选择条件)热更 Renderer、签出并安装完整 App 或要求评审。 |
| 仅允许热更 | `pnpm update:renderer` | 匹配时只切换 Renderer，Main 与 Run 继续运行。需要安装 App 或评审 Runtime 时，命令返回原因与后续入口，负责人按本次委派范围处理。 |
| 本机直接安装完整 App | `pnpm package:mac:install --app-only` | 签名、核验并安装到 `~/Applications/AgentMux.app`。原 GUI 正在运行时先确认保存并正常退出，再启动候选；已有旧 App 移入 Trash。 |
| 暂缓 Native 升级，明确要安装 App | `pnpm update:local --ui-only` | 直接选择 App 安装并启动候选 GUI，已有 Runtime 服务时核对候选能否接入，无 listener 时由正常启动创建 Runtime。安装器按需重载 semantic Host，分别报告 UI 与 Native 的结果。 |
| 构建分发件 | `pnpm package:mac` | 生成 `apps/desktop/release/mac/AgentMux.app` 与包含该已签 App 的同批 DMG（未公证）。选择 `pnpm package:mac:install` 会同时安装该候选。 |

`--app-only` 选择产物，本机 App 路线省去 DMG 的创建、挂载核验与发布，保留 App 的签名、Runtime 核验和启动验证，回执为 `dmg=not-requested`。`--ui-only` 选择安装意图，在直接安装入口也可与 `--app-only` 合用。两者可以独立选择。

回切前端用 `pnpm update:renderer:rollback` 或应用菜单 View > Revert frontend update。排查同名 App 用 `pnpm package:mac:report` 核对候选、canonical 安装、系统 Applications、开发缓存与运行实例。报告在候选缺失或输出不完整时给出缺少的路径，仅作诊断。

### 本机更新的选择条件

[`update:local`](../../apps/desktop/scripts/update-local.mjs) 依[已装清单](../../apps/desktop/scripts/local-update-route.mjs)和[指纹比较](../../apps/desktop/src/shared/update-policy.ts)选择路径。`--ui-only` 直接走 App 安装，其余按下表判断。

| 观察 | 后续动作 |
| --- | --- |
| 已装 App 缺少前端 release 清单 | 完整安装，由安装器核对实际 Runtime。 |
| 清单在，但任一方 `ctxmux` 指纹缺失 | 返回 `runtime-review`。提供 `--runtime-reviewed=<评审记录路径>` 后转入安装器核验，参数本身不证明通过。 |
| 两个已知 `ctxmux` 指纹不同 | 完整安装，按[现有 Runtime 的升级](#现有-runtime-的升级)核对交接条件。 |
| `ctxmux` 相同，`shell` 缺失或不同 | 完整安装。 |
| 两项指纹都相同 | 核对运行中的 Native 映像。确认不同时完整安装，其余走热更。观察未知时保留 `runtime_update_unconfirmed`，不能宣称 Native 已更新。 |

[`update:renderer`](../../apps/desktop/scripts/update-renderer.mjs) 只接受热更。若需 App 安装或评审 Runtime，按本次委派范围处理，不自行换入口。

### 哪个副本能安装

仅同次干净构建产生的 `release/mac/AgentMux.app` 可作为安装源。不能从 `apps/desktop/out`、DMG 挂载目录、任意临时或旧 App 安装。远端可传输同批已签候选与准确安装源码、运行依赖闭包，核对构建来源、签名与传输完整性，再调用原 `installApplication`。传输不产生第二候选或第二安装器。

安装不同应用包时，更新器自动执行 [Toolkit 吞吐读者预检](../architecture/desktop-updates.md#toolkit-reader-preflight)。`toolkit_readers.outgoing` 只描述原安装包的解码器。要求更新时为 `requires-upgrade`，可读默认窗口为 `accepts-default`，无原包为 `absent`，无法核实为 `unknown`。这些结果均不妨碍合格候选接替。候选未通过 `toolkit-reader-preflight` 时原应用不退出，检查候选读者后重试。通过时 `candidate` 为 `ready`，启动前的 `toolkit_readers_published=true` 表示该包已就位。最终是否启动和恢复仍查原安装事务。

`externalReaders: unverified` 提醒操作者核对独立、远端或离线读者。若有[要求逐桶输入或回执的严格读者](../specs/public-capabilities.md#帧回压与观察成本)，先更新这些读者，再启动提供观测的新版服务。本机安装不会替换其他设备或独立部署的 CLI。

如用户另行授权在统一交付期间[整理连接器旧库](../design/behavior/conversation-channels.md)，负责人可在本机调用 `installApplication` 时传入异步函数 `maintainStoppedHost`。只有完整安装沿用已核实的原 Native、原界面正常退出、原 Host 已停止且授权仍有效时才会调用。函数收到原 Host 的进程号、Store 路径、Runtime 和 owner 实例身份、两版来源提交。没有进入该窗口时继续原流程，不能把安装成功计作已整理。默认安装、启动和远端接口都不触发整理。

负责人在函数内核对用户许可、原身份、两版读者、独占锁、备份及可用空间，再由原数据负责人核实换库和回切。调用前和结束后均核对登录环境、授权、目录身份、进程与原 Runtime。函数仅在已确认写入结束、独占锁已释放、当前数据库对新旧两版均可读时返回 `{ safeToOpen: true }`。未改动原库时也须先核实并单独记录跳过。抛错、取消、超时、缺少肯定回执、身份不明或应用已重开时保留现场，安装器报告 `unknown`，不切换目录或自动启动应用。负责人须先核对维护进程、原件、候选与回执，再决定如何重开。应用一旦可能重开，须核对实际生效的文件与新增写入，禁止按退出码直接反换。确认原任务与读者、旧件去向和净分配之后才报告释放。

同卷升级时，新建的安装暂存可与旧 App 共享 Electron 框架中未变的磁盘块。候选包决定全部文件内容和元数据。只在私有副本逐字节核对成功后替换暂存中的对应文件，随后仍须通过原整包验签。旧 App、复用的安装暂存和已发布的 Hook 路径保持不动。核算节省量看独占块，另列尚被构建产物或旧包引用的空间。

签名、身份核对或安装前启动验证失败时，保留现有标准安装并报告失败阶段。旧包和半成品不能报告为新版本。旧安装副本只移入 Trash 或经用户确认清理。可再生暂存按[归属收尾](#产物的自动收尾)，不删除 Application Support、Session、Run 或工作区数据。

### 现有 Runtime 的升级

按实际签名制品、服务归属和双方声明决定能否交接。复用[原默认预算下的冷启动与恢复验证](../design/behavior/shared-rules.md#低资源下的正确性与可恢复性)及 Provider 恢复评审。已有材料可通过 `--runtime-reviewed=<评审记录路径>` 提供。磁盘格式不同，改走[跨格式转换](#跨格式转换)。

#### 可以在线交接

沿原 Runtime 验证健康 Run。在线握手失败或归属未知时保留服务，不能据此转为停机。

- 包内制品相同而后台仍运行上一个映像时，普通更新走完整安装。旧映像已移走、没有可读制品时，可用评审 JSON 的 `outgoingArtifact` 指向已核准的原 manifest 所在目录，相对路径从评审文件计算。安装器用实际进程的代码签名身份核对原制品。
- 发信号后旧后台仍可在校验历史期间服务。观察期结束仍读到旧映像时，结果保持未确认。保留两个 App 和已就位的候选，继续核对同一次操作。只在确认信号尚未发出且原后台及其 Run 可用时才走原回切路径。

#### 交接格式明确不兼容，磁盘格式相同

安装程序须独立于原 Runtime 运行。[隔离测试](#隔离验证跨格式转换)可复核该分支。

1. **取得停机确认。** 原后台在线时，系统弹窗列明本机任务数和中断影响。取消则退出安装。确认后复核工作面保存，正常退出 GUI 和 Core，复核任务清单，再由原 Native 正常停止任务并提交输出。新增任务、停止未确认或写入未完成时，保留原恢复入口。原后台已停止则直接核验。
2. **核对停机副本。** 持原锁在同级目录保留 Native 备份，Core 的 `hooks` 留在原位。用两版 Native 分别打开私有副本，逐 Run 比对完整终态、输出范围和保留字节。切换前复核原库与备份摘要。
3. **核对重开结果。** 验证实际映像、Runtime、原库、每条历史、原身份和工作面，在 `native.restart` 记录已停任务与恢复目录。继续已结束的任务时沿原 Session 续接，不重放输入。

界面先打开时，`wait-for-cold-listener` 只等待原后台地址就绪，不重复启动应用、重发停机信号或重新扫描历史。等待耗尽只说明尚未确认，不能据此回切。

安装器负责同格式停机升级提示。调用方保留 `ui.failure` 和原事务，不按退出码再弹通用警告。已有 `ui.observation` 时沿原安装和备份补验未确认的后台状态，保留首次记录。详情和路径只写入本机记录。

### 跨格式转换

1. 用新目录验证新制品，用旧版与旧库验证原恢复。切换前暂停向原 Runtime 提交新工作，等原 Run 自然结束或取得用户对中断的确认。
2. 逐 Run 核对已发布和已持久提交的输出位置，包括已退出的 Run。记录已知发布位置，必要时由原版在原库完成恢复。原 Runtime 确认提交位置覆盖所记录的发布位置后才可封存。无法确认时保留旧包和原库，停止切换。
3. 由 ctxmux 在停机封存副本上演练转换。验证候选确实冷读到原 Runtime、Run 和原字节，再将准备好的状态目录交给完整安装。转换或本机验证未完成时，保留已安装 App 和原库，继续在隔离目录验收候选。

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

按原事务记录操作顺序。任一事实与评审不符时保留原界面和原库。

1. **退出前。** 安装器用 [`sealColdRuntimeDirectory`](../../apps/desktop/scripts/package-cold-runtime-conversion.mjs) 分别生成已停机、持锁的原库及验证后转换库的封存摘要。在两份库的私有副本核对实际格式和 Runtime 身份。手工评审用对应的新旧 Native 制品，自动评审用本机原生转换复验。
2. **比对内容。** 两条路径都核对完整 Run 清单、保留输出位置及原始输出字节摘要。每次读取一个 Run，沿 Native 原始回放计算摘要。评审清单中的状态类别只用于清点。[完整终态](../design/behavior/session-recovery.md#分层更新与回切)从 SDK 读取，在副本比对和正式重开时分别核对。
3. **交换与重开。** 在同一事务中交换目录，旧库保留在评审所选的同级目录，回执记录旧库位置及实际启动的 Runtime 身份。首次允许候选接收工作前的交换失败可回切。候选已可能接收新操作而启动结果未确认时，保留两份库与两个包供原事务核对。

原生确认取消后，安装器使用同一 Native 锁核对待回收的转换副本。只有确认副本仍属于本次未执行的评审时才将它移出原位置并清理。已经交换后留下的原库仍随原操作保全。

### 隔离验证跨格式转换

在 macOS arm64 上，从已安装测试依赖的仓库根目录运行[隔离冷转换测试](../../apps/desktop/test/package-install-cold-conversion.test.ts)，可复现转换、提交和回切。两个变量分别指向原版和候选的完整 `darwin-arm64` 制品目录，内含同源的 daemon、SDK 与 manifest。原制品可从对应 AgentMux 提交的 [vendor 目录](../../packages/core/vendor/ctxmux/darwin-arm64/manifest.json)取出。源库资格以候选 `ctxmuxd convert-state` 的原始回执核对。版本页的 wire protocol 号码不能判断磁盘格式。

```sh
AGENTMUX_TEST_COLD_OLD_ARTIFACT="$old_artifact" \
AGENTMUX_TEST_COLD_NEW_ARTIFACT="$candidate_artifact" \
node node_modules/vitest/vitest.mjs run --no-cache --maxWorkers=1 apps/desktop/test/package-install-cold-conversion.test.ts
```

核对目标用例确实执行。上面的 `AGENTMUX_TEST_COLD_*` 只选择跨格式用例。复核同格式停机时，改用 `AGENTMUX_TEST_RESTART_OLD_ARTIFACT` 和 `AGENTMUX_TEST_RESTART_NEW_ARTIFACT` 指向两版制品。对应变量不全或平台不符会跳过，退出码 0 不能单独证明该分支通过。

测试在临时目录内以真实旧版 Native 生成数据，再经原安装器运行候选 Native，核对原 Runtime ID、Run ID、回放和失败保全。GUI 与 Semantic Host 用测试替身，Desktop 工作面与 Provider Session 的原身份恢复沿[恢复验收](../design/behavior/session-recovery.md#更新安装与恢复验收)单独验证。

### 仅在明确新建 Runtime 时使用冷替换

`--cold-runtime` 仅用于明确选择全新 Runtime 的完整安装。安装器两次核对所选监听已停止且状态目录为空或尚未创建。目录里已有文件、监听恢复或观察不明时，保留现场并停在替换前。现有状态的跨格式升级沿[转换流程](#跨格式转换)验收，普通同代更新仍用原入口。

安装预检沿正式启动使用的登录会话解析 Runtime 地址。冷替换开始启动候选后，如果激活结果不明，保留两个 App 和现场，按结果回执核对目标库及 daemon，再决定恢复动作。

### 产物的自动收尾

创建副本的流程负责释放它，不另设后台清理器。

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
- 热更的 `frontend_update_requested` 只说明已发请求，`frontend_already_active=true` 只说明候选与磁盘上的选择相同。核对本次 `frontend_update_applied` 或原操作状态。
- 如原工作面含普通 Browser，重启后的核验按 [app.inspect](../design/behavior/public-control.md) 请求新 Main 的冷恢复摘要。与重启前最后保存的原 Browser、工作区、Profile 和完整地址逐项核对。首个地址不符时，即使随后跳回原网址也不能确认；首个地址匹配后的正常导航保留在实时观察中。明确的持有者冲突即使同地址也不能确认恢复。旧接口或无摘要时仍严格核对原地址。私密页面重启后仍须为 `about:blank`。
- 用 `connectAgentMuxRpc()` 的只读 `app.inspect` 核对实际加载的 UI 身份和完整工作面，成败都释放连接。观察失败保留原状态，不能据此判定 Main、Session 或 Run 失效或停机。
- [原工作面验收](../design/behavior/session-recovery.md#原工作面验收)时，原组末尾新增的标签可以出现在该组的最近列表中。移除这些新增项后，原顺序、布局、区域和运行绑定仍须一致。查看 `ui.workbenchContinuity.sourceProjections` 单独核对新增来源。若选中了新增标签，`originalPositions: confirmed` 仅确认原位置保留，`selectionChanges` 列出变化的选择字段，界面状态保留 `unknown`。此时核对前后观察，不因这一差异重试安装或切回旧版。回切旧版时仍须核对原选择。
- 交付说明里的关键用户能力沿用任务验收已有的「设计约束 → 生产实现 → 测试调用者」三段证据。删除了实现文件时，指出替代实现与仍在生产路径上的调用者，或标为待人工复核；单元测试本身不能证明能力没有被并发改动从产品路径上去掉。

### 分辨绑定未确认和连接异常

安装回执的 `ui.unconfirmedBindings` 按更新前的展示地址分列原空间投影与其他区域。投影可以指向仍在运行的会话。两组均保留原身份和缺失 Run 检查，单凭未确认总数无法推断掉线数。

在本机仓库按需运行 [`pnpm package:mac:bindings`](../../apps/desktop/scripts/report-package-bindings.mjs) 复核当前工作面。命令使用现有 `amux` 的 `app inspect`、`space state`、`agent ls` 和 `settings hosts` 只读接口，可向已配置的 Host 发起查询。安装不依赖这一步。需要逐项比对时加 `--details`，原始区域地址可能包含本机路径，不要直接对外分享。外部投影的可选字段 `sourceReceipt` 独立记录本次观察取得的正证据。`position` 只确认原位置，`mountedRun` 还确认同一读取器的挂载 Run 匹配。没有字段时不能推断原对象已下线。

先看 `review`。`affected` 统计连接受阻或确需核实恢复的展示，`pending` 是还在核对的展示，`detached` 是已脱离布局的位置。旧客户端缺少布局时保守纳入展示侧，不能当作已脱离。安装时只看原工作面的即时证据，按需报告还会查询已配置设备及对应目录。原始控制缺口仍参与升级的安全核对，展示状态不会放宽缺失运行的交接检查。

| 明细 `status` | 依据与处理 |
| --- | --- |
| `session` | 原读取器已匹配，或同一会话能解释原运行。查看 `runCheck` 和进程状态区分当前运行、续接前的运行与正常退出。 |
| `history` | 已脱离布局且有退役记录。只有 Desktop 能进一步确认是否可移除本地视图。 |
| `device` | 原连接超时或来源暂不可读。按设备处理，独立的原会话读取仍可用时优先采用当前回执。 |
| `recovery` | 已明确授权失败、成员缺失、运行不匹配或保留展示对应的会话已退役。保留原件并核对相应操作。 |
| `checking` | 暂无充分证据。保留请求并等待原读取、连接恢复或显式刷新，不能据此宣告失败或发起新运行。 |

`review.counts` 按状态覆盖全部位置，原 `counts` 记录底层观测结果。例如已配置的主机连接失败时，独立读取器仍可能确认当前会话。此时明细仍保留连接失败，展示按 `session` 处理。核对界面参见[重启恢复告示](../design/presentation/session-recovery.md#重启恢复告示)。

处理建议跟随展示状态。即使直连超时，原空间能确认当前运行或同一会话的历史运行时，仍建议保留原会话。读取被拒时先核对原空间授权。连接失败仍计入 `counts.connectionFailure`，可单独排查。仅有上次匹配记录不能证明当前会话可用。

按 `actions` 看下一步的分布。`--details` 的 `action` 和 `cleanup` 按区域列出。报告只读。`keep` 保留原件，`desktopRecheck` 表示由 Desktop 核对脱离布局的本机私有投影。启动后及原空间刷新时，Desktop 只对原 Runtime、同一实例、确切 Session 和原 Run 复核退役记录。原图、布局、挂载、其他视图、待处理请求、重开、输入与草稿仍有引用时保留。清理只移除已确认脱离的展示副本，不删除会话或历史。证据不足可在原来源恢复后刷新重查。

如果恢复时原空间或成员仍在读取，两个读取器都就绪后只补查受影响的原空间。本机连接恢复时可重新核对未能读取的凭据。并发刷新合并处理，窗口退出后不提交迟到的结果。验收时按原 Tab 和 Region 对照安装前后回执，另核实 Session、Run、草稿与队列。仅有目录退役标记或主机超时不能作为删除依据。

本机目录命中且空间记录提供 Run 字段时，明细里的 `runCheck` 单独报告原绑定。`matched` 表示同一个 Session 和 Run。空间保留创建时的 Run，续接后可能与当前 Run 不同。`priorRun` 表示原 Session 的历史明确包含这条 Run，保留当前会话。`otherRun` 表示 Run 不同且未能核对这段历史。`sessionOnly` 表示原位置尚未绑定 Run。这些核对都不能证明原进程存活。

重启时，Desktop 按保存的 Mesh Space 核对原位置，同时至多读取两个来源。刷新或连接恢复时仅重新核对仍待确认的原来源，并发通知合并。前台读取器接手后取消对应的后台读取。原路由、标签或窗口换代后，迟到的结果丢弃。可选的 `workbench.desktop.mountedChecks` 由本次启动产生，正向核对须与同次原位置回执配对，明细显示为 `restoreCheck`。它与实时 `mountedRun` 分开。

- `sourceUnavailable`、`sourceTimeout` 表示没有取得原位置，先检查原设备。路由尚未发布或连接实例刚切换时，在同一 15 秒期限内最多重读一次原位置。
- `accessDenied` 表示读取位置、成员或创建回执时权限被拒绝。核对原来源授权，后台不自动重试被拒的读取。

可通过 `amux app inspect` 返回的 `workbench.desktop.mountedReads` 按原 Tab 核对读取过程。该字段可选。顶层 `attempts` 是本次工作面的后台检查次数。前台接管时，可分别核对 `foreground.space` 与 `foreground.sessions` 的阶段和开流次数。每条订阅的 `lastFailure` 只保留最近一次失败的阶段和错误码，不包含原文或设备地址。它不会改变安装的控制回执判定。

- `foreground` 只表示前台订阅持有读取权。位置和成员分别从 `opening` 进入 `observed`。Mesh 首包超过 15 秒或来源暂时不可达时，失败的订阅进入 `retrying`，从 1 秒起逐步退避到每分钟一次。离开最后一个可见视图会取消计时。授权拒绝为 `denied`，不会自动补读。
- `released` 表示准备交还，`reading` 表示后台核对中。读者更替不会使其他离线设备重新读取。
- `observed` 只表示读到来源快照，仍要对照原位置和 `mountedChecks`。`superseded` 表示原视图、目标或观察已变，旧结果被丢弃。`timeout`、`unavailable`、`denied` 分别表示来源超时、不可读和拒绝。
- 旧投影缺原创建操作号，或当前 Run 无法按该操作和首个 Run 核实，保留 `creationUnknown`。此时可以没有位置回执，不可据此发起或重发创建。

原位置核验结果按下列规则解释。

- `matchedAtRestore` 表示恢复时核实过同一原位置、实例、修订、Session 与 Run。`lastMatched` 表示原先匹配的前台读取器已释放。查看实时状态需打开原 Space。
- `runUnconfirmed` 表示读取未能确认原 Run。`sessionMissing` 表示原来源本次未找到该成员，`priorRun` 和 `otherRun` 沿用上述历史核对规则。这些结果均不能授权清理或另起执行。
- `noRun` 表示位置上没有 Run。`creationUnknown`、`creationOpened`、`creationRetired` 是原创建操作的只读核对结果。保留原请求，到原来源检查，不自动重发。
- 本机目录没有会话时先核对[旧会话归档](../../packages/core/guides/modules/storage.md#recover-legacy-native-history)。只有归档记录时保留工作面。

| 分组 | 判定依据 |
| --- | --- |
| `retiredProjection` | 同一原本机 Runtime 有明确退役记录，当前本机空间图没有对应位置和会话，且未见原位置仍在的回执 |
| `localSession` | 原位置、会话、执行端和当前 Run 的身份可核实。这里只报告当前状态，不证明更新前后的 Run 连续性 |
| `remoteSession` | 外部原空间的位置回执、唯一绑定该 Runtime 的 Host 及当前 owner 实例一致，远端传输已连接，同一路由的可见目录能核对唯一 Session 和 Run。按 `remoteStates` 汇总当前状态。读到状态不代表投影已接回控制，也不能证明升级前后是同一 Run。 |
| `mountedSession` | 外部原空间没有对应的已配置 Host。桌面已打开的挂载读取器在同一原实例、空间修订和位置上，核对了该来源本机执行的 Session 和 Run 引用。`app inspect` 的可选 `workbench.desktop.mountedRunMatches` 只列出匹配的展示标签和区域，须与同一观察的 `sourceTabProjections` 核对。未核实进程状态、控制或升级前后连续性。 |
| `connectionFailure` | 精确 Host 和配置的 Runtime 相符，传输已断开，owner 不可用且诊断明确返回连接失败或超时。按关联区域计数，Host 单独列出。仅说明该配置 Host 的传输失败，原投影可能正经其他路径读取，Session 和 Run 状态仍须另查 |
| `unknown` | 其余证据不足或冲突，包括能确认原位置却没有运行证据的投影。辅助查询错误另见 `unavailable` |

`unknownReasons` 只细分 `unknown`，逐项原因见 `--details` 下的 `unknownReason`。

- `localCatalogMiss` 表示原位置和本机执行身份匹配，完整翻页后本机当前和退役目录均未列出该会话。保留原身份，不能据此认定已退役或永久丢失。
- `missingExecution` 表示图中同一位置和会话的执行信息为空。不能据此指定执行主机。
- `projectionWithoutConfiguredHost` 表示已观察到外部原位置，主机清单没有绑定该 Runtime 的条目，且未取得挂载读取器的匹配回执。旧版桌面、已释放的读取器和过期观察都可能没有这项回执。原空间仍可能经 Mesh 等路径可读，位置回执不能证明 Run 状态。
- `projectionWithoutCurrentReceipt` 表示外部原空间投影地址仍在，主机清单没有绑定该 Runtime 的条目，且本次返回的投影回执列表未列出该标签页。缺少当前回执不能证明原空间已离线、授权已失效或会话已结束。
- `other` 保留其余证据不足或冲突的情况，包括未返回整份投影回执列表、主机清单缺失或对应条目有歧义。分页中断或涉及目标的本机目录错误都不能证明会话缺失。

统计按区域出现次数计，`projections` 是其中属于原空间投影的数量，不能和六个分组相加。报告不替代更新前的原始回执，也不执行重连修复、清理、停止或恢复。

## 必要核对与触发式补查

| 阶段 | 本次应消费的证据 | 何时才补查 |
| --- | --- | --- |
| 源码与构建 | 锁定的 commit／tree、准确构建结果 | 源码身份漂移或具体编译失败 |
| 候选与 DMG | 原入口产生的签名、来源身份、组装结果 | 候选字节变化、签名失败或容器身份不符 |
| 安装与重启 | 原安装动作结果、实际加载的包和 Renderer、工作面及相关 Runtime 事实 | 退出、加载或保全出现具体失败／差异 |
| 清理 | 本次准确目录的提交、未保存内容与占用事实 | 目录存在独有工作、在用引用或归属未知 |

入口已有准确结果时直接复用，缺口只补该项。原安装入口仍核对新复制目标的签名与身份。

- 复用已完成的功能验收和[独立图审](agent-visual-e2e-review.md#交付前核对)。除用户明确要求，不追加全量回归、功能 E2E、重复图审、深度签名核验、多轮全文件比对、全仓资源盘点、无关验收或等待后续提交。
- 候选未变且无具体失败依据时，不重复构建、扫描或校验。安装不要求再次证明全部功能、打开隐藏 Browser 页面、等待所有页面联网或暂停其他开发。

## 失败后从准确阶段续做

先保留原 operation 和回执，区分未开始、暂存完成、已替换、已启动和观察未知。确认原进程及实际副作用后只修复失败阶段，后续成功仍保留原失败回执。观察未知不授权停进程、重放操作或重构未变化的候选。

### 停机与身份拒绝

- 按[现有 Runtime 的升级](#现有-runtime-的升级)或[跨格式转换](#跨格式转换)核对原事务、授权与输出提交。健康 Runtime 优先原地交接。确须冷停且已获中断确认时，按出站版本的合同使用原生停止或其公开的 Run Stop。回执未知只查原操作，不能重发停止或启动候选。
- Core `runtime.*` 身份拒绝只解释本次操作，不能去掉凭据、换终端或代按确认重做。仍可按已有安装授权处理独立的 macOS 文件安装，不另设人工确认。若仅替换 App／Renderer 而保留旧 semantic Host，分别报告结果。Host 重载和 Native 升级各据实际入口与回执确认。

### 构建、复制与签名

- **Renderer 耗尽 Node 堆。** Electron Vite 报 `JavaScript heap out of memory` 且主机内存充足时，可仅为这次打包命令设 `NODE_OPTIONS=--max-old-space-size=12288`（12 GiB），从同一干净提交重试。
- **复制未确认。** 原复制不受 GUI 就绪时窗约束。外层不套更短的总超时，也不扩大 GUI／Runtime 时窗。先确认复制进程是否结束、标准安装是否改变，再处理本次不完整暂存。不要因此重编译、重签未变候选。
- **原暂存可复用。** 已有签名源和原独立暂存目录时，直接调用 [`installApplication`](../../apps/desktop/scripts/package-macos.mjs)，用 `preparedApplicationPath` 指定该目录。`package:mac*` 命令无此参数。安装器保留并复用原暂存，核对包身份、主程序和签名封印后继续原验签与后续检查。
- **深度验签尚未返回。** `codesign --verify --deep` 耗时随候选内容增长。正式入口显示当前阶段，不用固定短时窗杀掉核验。终端可沿原方式中断本次打包。证书、身份和签名失败仍按原结果拒绝，其他原生查询时窗不变。

### 查询尚未返回

时限只约束它保护的对象。对照下表判断当前阶段。

| 等待的操作 | 沿用的依据与时窗 |
| --- | --- |
| 启动烟测 | Hosted consumer 初次连接未确认时，保留诊断并等待原后台重连。恢复通知只唤醒同一消费者的完整 bootstrap，不能代签 ready。沿用父级总时窗，不另加循环、预算或 Runtime。准确终局与取消仍释放本次观察。 |
| Host 身份与 UI 读取 | 等原 fenced bootstrap／`app.inspect` 的回复或失败，不套固定子进程总时窗。保留 UI activation 的轮次等待范围，不宣称实现了在途取消。继续核对原 Runtime、PID、UID、出生时间和映像归属。 |
| 已签候选复制后的 Runtime 声明 | 等 `--version` 进程真实退出，不另加固定取消时窗。核对完整版本、protocol、handoff 与前后 inode／digest。立即报告准确候选、查询 PID 和已等时长，此后每五秒更新。 |

对上述 Runtime 声明查询，SIGINT／SIGTERM 只结束该查询子进程。等它实际关闭，沿原安装失败回执说明中断。查询中断不能证明 Runtime 故障。保留原 App、运行中的 Runtime、用户数据和同一已签候选。暂存按[原归属](#产物的自动收尾)处理，续做不重构、不重签。

### GUI 保存、退出与重开

1. **辨认当前对象。** 进程 `admissions` 是历史。核对当前 `serving`、准确 UID／PID／birth、实际映像与执行模式。展示 title 或 argv 变化不撤销同一对象的模式读取，也不授予 GUI 身份。分别核对 semantic namespace、GUI worker 和独立 Run 的范围。
2. **正常退出。** 安装器核对 GUI 的 PID、启动时间和 App 路径后发出 macOS 正常 Quit，等待原 GUI 和工作进程真实退出。请求回执只确认请求阶段。Desktop 本地诊断保留 Renderer 或窗口保存的准确失败阶段。切换前旧 GUI 重开时，刷新该 GUI 的保存和退出观察，复用已准备的候选。
3. **按原模式重开。** GUI 启动从环境副本移除 `ELECTRON_RUN_AS_NODE`，保留 CLI 和 semantic Host 有意采用的 Node 模式。不移除、改写或伪造 Agent 凭据和权限身份。

首次升级 Desktop 用户数据存储 owner 时，旧版本缺少 native 保存观察会使热安装在退出前拒绝。Chromium 目录存在和 void flush 都不能充当写入回执。先经原 App 正常退出保留数据，再沿同一安装入口走已有 cold 路径，不强杀 GUI、另开数据根或选择新建 Runtime。

[安装事务](../../apps/desktop/scripts/package-macos.mjs)只切换应用目录。新 Renderer 读取原根旧数据，由 Main 一次性导入取得真实写入确认。缺少退出前工作面观察时，该次连续性保持 `unknown`。按[持久化合同](../design/behavior/persistence.md#退出更新与恢复)核对原布局、草稿和 Session 的实际恢复。

## 记录耗时，不把经验变成额外验收

打包和安装日志应让操作者区分构建、组包、签名与验证、DMG、安装和工作面恢复。记录已结束阶段的耗时。等待原 GUI 或重启后的 GUI 通过资格检查时，报告当前检查、已等多久以及最近一次可报告的具体原因。恢复观察尚未返回时保留未知，沿原安装回执确认结果。按阶段消除重复构建、过短时窗引发的重复制和不必要的轮询。常规交付复用已有阶段耗时与失败回执，具体异常再做定向测量。

## 保全安装与恢复回执

安装调用方须保留安装器返回的完整事务或异常中的 `transaction`，含 `ui.continuity.before/after`，写入本机回执。只摘录 status／error 会丢失正式保存和恢复的比较依据。

[`reportInstallTransaction`](../../apps/desktop/scripts/package-macos.mjs) 在 `ui.continuityBaseline` 为 `outgoing-preflight` 时，会从输出的 `install_transaction` 中省略 `ui.continuity`。仅有这行日志时不能推断退出前已正式保存。

正式原件缺失时，该次连续性保持 `unknown`。外层较早的 inspect 不能代替退出前观察，之后的独立重启验证也不能追认旧次成功。不能凭跨越正常操作的两次快照差异直接重写用户布局。

切换 Native 状态前触发原 App 恢复时，原安装回执的 `ui.failure` 记录触发恢复的阶段与原因。恢复应用目录、重开原 App 或核对原工作面失败时，`ui.recoveryFailure` 记录第二个阶段与原因，界面结果为 `unknown`。原 Native 未切换时仍为 `unchanged`。原 Region 的修复详情与随包 Worker 的 `inspect` 沿同一操作读取该回执。

每次打包的原始时间线、具体提交、PID、临时脚本与重试证据只留本机过程目录；后续可复用做法保留在本页，不能从文档更新推断打包工具已获得新的实现能力。

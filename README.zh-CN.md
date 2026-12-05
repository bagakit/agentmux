<div align="center">

<img src="docs/assets/readme/hero.webp" alt="AgentMux：为多 Agent 协作而生的本地工作台" width="100%">

**让多个编程 Agent 并行工作，随时回到原来的终端和对话。**

AgentMux 在你的电脑上运行 Codex、Claude Code、Gemini 等 CLI。<br>
打开 Focus，看谁在等你。关掉工作台，Agent 继续运行。

![Providers](https://img.shields.io/badge/agents-multi--provider-8de3ae?style=flat-square&labelColor=30363d)
![amux](https://img.shields.io/badge/amux-CLI-8de3ae?style=flat-square&labelColor=30363d)
![JSON-RPC](https://img.shields.io/badge/JSON--RPC-typed-8de3ae?style=flat-square&labelColor=30363d)
![SDK](https://img.shields.io/badge/SDK-TypeScript-8de3ae?style=flat-square&labelColor=30363d)
![Platform](https://img.shields.io/badge/desktop-macOS_Apple_Silicon-6e7781?style=flat-square&labelColor=30363d)
![Node](https://img.shields.io/badge/node-%E2%89%A524-6e7781?style=flat-square&labelColor=30363d)

[English](README.md) · **简体中文**

[快速开始](#快速开始) · [Core SDK](#接入-core) · [CLI](#使用-amux) · [工作台](#桌面工作台) · [架构](#架构) · [文档](docs/README.md)

</div>

## AgentMux 是什么

一个 Agent 在改代码，一个在跑测试，还有一个在等你授权。**现在该看哪一个？** AgentMux 把散在各个终端里的请求和结果放到一起。选中一项，就能回到那个 Agent 的对话、终端和项目现场。

你可以直接用 **Desktop**，也可以把 **[Core](packages/core/README.md)** 接入自己的 Node 应用。两者共用同一套会话、权限和恢复机制。Agent 自己也能用 `amux` 查询进度、委派任务和操作工作台。模型调用仍由你安装的各家 CLI 负责。

<img src="docs/assets/readme/focus-list.webp" alt="Focus：按 Attention、Working、Results、Idle 分组的执行上下文与项目泳道" width="100%">

<p align="center"><sub>Focus 按状态汇集各项目的 Agent。选中一项即可回到原工作面。截图使用真实组件和演示数据。</sub></p>

## 快速开始

> [!NOTE]
> AgentMux 仍在开发中。当前从源码运行 Desktop 需要 Apple Silicon Mac。只用 Core 时，也可以在 Linux x64 上[从这里开始](#接入-core)。

### 从源码运行 Desktop

准备好 [Node.js 24 或更新版本](packages/core/package.json)、[项目指定的 pnpm](package.json)，以及带有 clang 和 Swift 6 的 [Xcode 或命令行工具](packages/native-desktop/README.md)。先在本机安装并登录至少一个你要用的 Agent CLI，然后在仓库根目录执行以下命令。

```sh
pnpm install --frozen-lockfile
pnpm dev
```

开发版使用独立的数据目录。打开一个项目，在新标签页中选择已配置的 CLI，让它「只读检查这个项目，告诉我如何运行测试」。切到 **Focus**，选中这个 Agent，查看它的输出。如果列表里找不到想用的 CLI，先在 **Settings → Agent → Runtime → Providers** 核对执行主机，再检查该主机上的安装与登录。

要安装到本机、更新已有应用或回切版本，见 [macOS 打包与安装](docs/guides/macos-packaging.md)。

## 接入 Core

`@agentmux/core` 不依赖 Electron 或 React。在 macOS arm64 或 Linux x64 上准备好 [Node.js 24+](packages/core/package.json) 和[项目指定的 pnpm](package.json)。在仓库根目录执行 `pnpm install --frozen-lockfile`，然后构建 Core 及其依赖，查看本次构建的命令目录。

```sh
pnpm --filter @agentmux/core... build
node packages/core/bin/amux --skill
```

| 你的程序需要什么 | 从哪里开始 |
| --- | --- |
| 管理 Agent、发送首条消息、处理权限请求 | [用 `connectLocalAgentMux()` 创建 Agent，保留首条输入的回执](packages/core/README.md#创建与首个-prompt) |
| 只打开终端、读写 PTY 或接回输出 | [用 `connectLocalAgentMuxRuntime()` 连接 Runtime](packages/core/README.md#terminal-调用) |
| 从其他设备或语言接入 | [公共 JSON-RPC 服务](packages/core/README.md#公共-json-rpc-服务) · [远程 Runtime](packages/core/README.md#远程-runtime) |

## 使用 `amux`

在 AgentMux 打开的终端里，先列出可用的执行配置、空间和会话。受管 Agent 还可以用 `"$AGENTMUX_CLI" whoami` 查询自身身份和能力。

```sh
amux settings executors ls
amux space ls
amux agent ls
```

**在现有 Zone 新建一个 Agent。** 从上面的结果选取执行配置和目标 Zone，为这次创建指定一个新操作 ID。替换命令里的占位符，再执行。

```sh
amux agent open --executor '<executor-id>' --zone '<zone-id>' --new-tab \
  --prompt '只读检查当前项目，告诉我如何运行测试。' --operation-id '<operation-id>'
```

- **创建成功**后，用 `result.agent.agentSessionId` 查询 `amux agent inspect --session '<session-id>'`。`result.to` 是确认的展示位置。首条输入送达后，任务可能仍在执行。
- **报错或没收到完整回复**时，Agent 也可能已创建。先检查回执中可用的 `agent`、`to`、`issues` 和 `save`，再用 `amux space inspect --operation-id '<operation-id>'` 查原操作。结果未知时保留原请求，避免重复创建或重发首条消息。

用 `amux --skill` 找模块，`amux agent --skill` 看用法，`amux agent open --help` 核对当前版本的参数。更多示例见[打开与恢复 Agent](packages/core/guides/actions/agent-open.md)。

## 桌面工作台

修一个偶发故障，可能只需要一个下午。跟踪同一类故障，可能要几个月。AgentMux 用[五层注意力](docs/design/multi-layer-attention.md)把眼前的请求、项目现场、目标、长期责任和知识串起来。下面以一次排查为例。

### Work

测试跑到一半，负责测试的 Agent 发来权限请求，**Focus** 会把它列出来。项目即使折叠，等待处理的请求也会显示在项目行上。回到 **Space**，可以把复现故障的终端、正在修改的文件和负责修复的 Agent 放在同一个标签页里。

<table>
<tr>
<td width="33%" valign="top">
<img src="docs/assets/readme/art-space-workchamber.webp" alt="Space" width="100%"><br>
<b>Space</b><br>
<sub>一个 Zone 组织相关的 Tab。一个 Tab 可以分成多个 Region，分别放 Agent、文件、终端或浏览器。<br><a href="docs/design/behavior/spaces-and-layout.md#空间模型">空间模型</a></sub>
</td>
<td width="33%" valign="top">
<img src="docs/assets/readme/art-focus-workframe.webp" alt="Focus" width="100%"><br>
<b>Focus</b><br>
<sub>从待处理、执行中、已有结果和空闲／待恢复四组切入。切换到 Map，沿消息找到协作者。<br><a href="docs/design/behavior/focus-context.md">执行上下文</a></sub>
</td>
<td width="33%" valign="top">
<img src="docs/assets/readme/art-goals-companions.webp" alt="Goals" width="100%"><br>
<b>Goals</b><br>
<sub>先确认目标和验收条件，再逐项核对证据。Agent 可以提议，由获授权的人或设备确认目标、接受结果。<br><a href="docs/design/behavior/goals.md">目标与验收</a></sub>
</td>
</tr>
</table>

把「修好这个问题」写成可验收的 **Goal**，例如「补一条回归测试，证明它在旧实现上失败、在修复后通过」。目标确认后，你可以另行授权 [Supervisor](docs/design/behavior/goal-execution-and-supervision.md) 持续跟进。你仍然决定是否接受结果。

<img src="docs/assets/readme/goals.webp" alt="Goals 列表：目标、关联 Session 与执行绑定" width="100%">

### Know

测试通过以后，把触发条件和排查方法留给下一位处理故障的人。

<table>
<tr>
<td width="33%" valign="top">
<img src="docs/assets/readme/art-survey-prism.webp" alt="Survey" width="100%"><br>
<b>Survey</b><br>
<sub>在浏览器里查资料，选择要留给 Recall 或 Topic 的内容。</sub>
</td>
<td width="33%" valign="top">
<img src="docs/assets/readme/art-recall-fold.webp" alt="Recall" width="100%"><br>
<b>Recall</b><br>
<sub>把关键回复存成笔记卡片，保留返回原消息的链接。</sub>
</td>
<td width="33%" valign="top">
<img src="docs/assets/readme/art-topic-atlas.webp" alt="Topic" width="100%"><br>
<b>Topic</b><br>
<sub>把同一主题的来源、讨论、产出和参与者放在一起，供后续工作引用。</sub>
</td>
</tr>
</table>

你和 Agent 可以[同时编辑笔记](docs/design/behavior/knowledge-workflows.md#note-中-agent-与人的协同编辑)。互不重叠的改动自动合并。发生冲突时，保存暂停，回执带回共同基线、当前正文和拟写内容。需要回退时，可从[版本历史](docs/specs/note-markdown.md)恢复整页或撤销一轮编辑。

### Mote

<table>
<tr>
<td width="40%" valign="top">
<img src="docs/assets/readme/art-promotion-identity.webp" alt="让重要的方向，成为长期伙伴" width="100%">
</td>
<td valign="top">

**谁来长期跟进这类故障？** Mote 是有持续职责的 Agent 团队。可以从内置 PMO 开始，也可以把已有 Topic 晋升为 Mote，保留原来的讨论、产出、知识、成员和工作面。晋升中断时，用同一操作 ID 明确续接。

用 `SOUL.md`、`BEHAVIOR.md` 和 `MEMORY.md` 维护人格、行为偏好和记忆索引。主 Agent 更换会话后，Mote 的职责和主对话仍然保留。每次心跳，主 Agent 检查目标、成员进度和未了事项，安排分工与回看，把需要确认的决定交给你。没有新进展时，Mote 保持安静。

</td>
</tr>
</table>

Mote 主 Agent 和成员可分页读取机器人在私聊和群里收到的消息，共用已读位置。群里可能只有 @ 消息能送达。负责对外应答的 Agent 无权读取这份收件记录。外部消息只能提供线索，合并、发布等操作仍需确认。每次心跳自动读新消息、跨群整理任务和主动通知仍在开发中。

[从已有工作创建 Mote](docs/design/behavior/companions-from-work.md) · [主动感知和外部沟通的边界](docs/design/behavior/motes-and-coordination.md#主动感知与外部沟通)

<img src="docs/assets/readme/focus-map.webp" alt="Focus Map：Agent 协作图，节点、区域与消息关系" width="100%">

<p align="center"><sub>Focus Map 显示 Agent 所在的空间、消息往来和创建关系。选择一个节点，回到它原来的工作面。</sub></p>

### 工具

| 想做什么 | 入口与边界 |
| --- | --- |
| 让 Agent 协作 | [发现成员、发送消息和追溯委派](docs/design/behavior/a2a-collaboration.md) · [查看请求与待发输入](docs/design/behavior/conversation-input.md) |
| 处理项目文件 | [浏览、编辑、比较改动和管理 worktree](docs/design/behavior/files-and-git.md) · [截图与标注](docs/design/behavior/capture-and-recording.md) |
| 操作网页和本机 | [浏览器自动化](docs/design/behavior/browser-workface.md)需要显式开启。[原生操作](packages/core/guides/modules/native.md)按授权范围执行。 |
| 复用工作成果 | [Capsule 持久页面](docs/design/behavior/local-page-hosting.md) · [Toolkit 工具](docs/design/behavior/settings-and-observation.md#toolkit-与官方-performance-工具) · [定时任务](packages/core/guides/modules/schedule.md) |
| 离开桌面后继续 | [手机连接](apps/mobile/README.md) · [外部对话渠道及各平台限制](packages/connectors/README.md) · [跨机应用授权同步](docs/design/behavior/remote-application-access.md) |

## Core 负责的事

### App 关闭后 Agent 继续运行

工作台重新打开时，先恢复标签页、分屏、焦点和草稿。能否继续执行，取决于原来的进程和会话。

| 已确认的情况 | 接下来会发生什么 |
| --- | --- |
| 原 Run 仍健康 | 接回同一个进程和 PTY，按字节游标继续读取输出。 |
| Run 已结束或丢失 | Provider 支持原生恢复、原会话身份已核实且策略允许时，才能用新 Run 续接同一 Session。最近活动时间影响自动尝试的时机。 |
| 连接超时或状态未知 | 保留原工作面和可用能力。等待核对，不能据此宣告进程结束或另建空会话。 |

[冷启动恢复策略](docs/design/behavior/session-recovery.md#冷启动按需恢复p0-末位) · [终端回放和缺口](docs/architecture/terminal-runtime.md) · [恢复机制](docs/architecture/agent-session-recovery.md)

### 一套 API 接入 Agent CLI

Provider 把各家 CLI 的原生协议接到 Core。想知道某台主机能否回答权限请求、读取原生历史、恢复或原生分叉会话，先查这台主机的声明。

```sh
amux agent provider ls --host '<host-id>'
```

看 `result.catalog` 中的 `executable`、`capabilities` 和 `resumeStrategy`。例如 `permission: "observe"` 只声明可观察请求，`"respond"` 才声明能回答。目录不探测安装和登录状态。也可以[在本地打印随包能力表](packages/core/README.md#内置-provider-与能力入口)。新增适配器见 [Provider 注册表](packages/core/src/providers/index.ts)、[插件接口](packages/core/src/agent-plugin.ts)和 [ACP 接入](docs/guides/provider-acp.md)。

### Agent 和工具可以在别的机器上

[连接远端 Core](packages/core/README.md#连接远端)可以管理那里的 Agent，连接本身不会部署服务。[分端执行](packages/core/guides/actions/remote-execution.md)则把 Agent 进程与项目工具放在不同机器上，使用前先核对 [CLI 和版本范围](packages/core/README.md#agent-与工具分端执行)。

## 架构

把一个 Agent 拖到另一个标签页，它仍在原来的目录里工作。**位置、资源和执行身份相互独立**。Space、Zone、Tab 和 Region 标出工作面的位置，Project 和 Workspace 关联项目资源，AgentSession 和 Run 标识会话与这次执行。

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/readme/architecture-dark.zh-CN.svg">
  <img src="docs/assets/readme/architecture-light.zh-CN.svg" alt="AgentMux 三层架构目标：client 汇入公共 Core 服务，Core 通过唯一适配器驱动 ctxmux，ctxmux 持有 Agent CLI 的 PTY 与进程" width="100%">
</picture>

<p align="center"><sub>图中是统一公共服务的目标架构。Desktop 目前也通过可信 IPC 调用同一套业务逻辑。</sub></p>

- **ctxmux** 管进程、PTY、有序字节和回放。Core 随包提供 `ctxmux`、`ctxmuxd` 和 SDK，产物身份见 [darwin-arm64](packages/core/vendor/ctxmux/darwin-arm64/manifest.json) 和 [linux-x64](packages/core/vendor/ctxmux/linux-x64/manifest.json)。
- **Core** 管 Provider、会话、输入、权限、恢复和持久空间关系，提供 `amux` 和无界面服务 `agentmux-runtime`。
- **客户端** 负责呈现和焦点。Desktop 还提供文件、Git、浏览器等宿主能力。

[系统职责地图](docs/architecture/system-ownership.md) · [空间与身份词典](docs/design/behavior/spaces-and-layout.md#统一概念与空间寻址)

## 设计规则

一次[输入故障](docs/casestudy/prompt-refused-after-readiness-consumed.md)里，进程仍在运行，PTY 也能接收字节，但首条消息用过的就绪许可在断线后一直没有更新，这个 Run 后续的 Prompt 提交都被拒绝。这个故障说明了为什么要把 Agent 的能力与观察它的工具分开。

- [健康能力与未知状态](RED-LINES.md)由原对象的协议和真实回执判定。观察失败要显示失败步骤、运行状态和恢复动作，不能据此撤销已有能力。
- [恢复](docs/design/behavior/session-recovery.md#durable-runtime-健康)要核对原 Session 和上下文。新进程启动成功只能证明进程启动了。
- [连续阅读](docs/design/behavior/terminal-reading.md#terminal-连续向上阅读历史)要在持续输出的终端里验证。无关会话增多时，输入和滚动仍应跟手。

## 仓库结构

| 在哪里改 | 相关模块 |
| --- | --- |
| 客户端与宿主 | [Desktop](apps/desktop/) · [Mobile](apps/mobile/README.md) · [独立 Host](apps/host/README.md) · [Relay](packages/relay/README.md) |
| Agent 与运行 | [Core](packages/core/README.md) · [Providers](packages/providers/) · [恢复队列](packages/resurge/README.md) · [身份](packages/identity/) · [诊断](packages/diagnostic-evidence/README.md) |
| 对话与展示 | [记录投影](packages/conversation/) · [共享 UI](packages/client-ui/README.md) · [分屏](packages/layout/README.md) · [终端语义](packages/terminal-semantics/README.md) |
| 目标与协作 | [Demand](packages/demand/README.md) · [调度](packages/cadence/README.md) · [内置日程](packages/official-schedules/README.md) · [连接器](packages/connectors/README.md) |
| 文件与系统 | [Git](packages/git/) · [编辑器扩展](packages/editor-extensions/README.md) · [macOS 原生层](packages/native-desktop/README.md) |
| 网页与自动化 | [Browser](packages/browser/README.md) · [Browser MCP](packages/browser-mcp/README.md) · [Capsule](packages/capsule/README.md) |

## 开发与测试

从[根脚本](package.json)选择命令。`pnpm typecheck` 检查类型，`pnpm test:fast` 运行日常测试，`pnpm check` 串起类型、测试与构建。依赖真实平台的验证范围见[测试策略](docs/testing/strategy.md)和 [CI 工作流](.github/workflows/)。

## 参与贡献

1. 读 [AGENTS.md](AGENTS.md)，找到改动所属模块和交付责任。改行为前核对[交互](docs/design/agentmux-desktop-interaction.md)与[呈现](docs/design/agentmux-surface-density.md)要求。
2. 新增功能或改变行为时，检查 [JSON-RPC 与 CLI 的接入](docs/guides/public-capability-contributions.md)。新增阻断条件前回答[四个问题](RED-LINES.md#写拦截前回答四个问题)。
3. 按[验收场景](docs/testing/product-behavior-validation.md)验证结果。更新[事实所在的文档](docs/guides/document-truth-and-maintenance.md)，[过程资料](docs/process-directories.md)留在本机。

## 文档

[文档导航](docs/README.md) · [CLI 使用指南](packages/core/guides/README.md) · [公共接口与源码](docs/specs/public-capabilities.md) · [事故案例](docs/README.md#历史与本机过程资料)

## 许可证与致谢

仓库根目录没有统一的开源许可证。请核对各模块的 `package.json` 和随附许可，包括 [Relay 的许可证](packages/relay/LICENSE)与[声明](packages/relay/NOTICE)。第三方组件的来源和本地改动见[第三方声明](THIRD_PARTY_NOTICES.md)及 [draw.io viewer 许可](packages/editor-extensions/vendor/drawio/v32.4.1/LICENSE)。

# ACP Provider 运行指南

先在选定的 Host 上确认 Executor 的通道和账号环境。使用 ACP 时，分别核对握手、输入写入和回合结果。使用 Pi 的读者可直接转到 [Pi 原生 RPC](#pi-原生-rpc)。

## 查看与创建

在 **Settings → Agent CLIs → Providers** 中选择 Host，查看该 Host 声明的 ACP 适配能力。目录读取不会启动 CLI，也不会检测账号。要检查具体启动配置，点 **Manage**，选择目标 Executor，在详情中选择或填写该 Host 的绝对工作目录，点 **Check ACP**。这会运行已保存的命令，执行握手，并在对方声明支持时请求会话列表。检查不发送提示词。握手成功后仍可能需要在该 Host 登录。Load 和 Resume 是服务声明，原会话的恢复结果仍须单独确认。

命令行可从 `amux settings executors discover --host HOST --refresh false` 获取 Runtime、Executor 和配置修订，再指定同一 Host 的工作目录。

```sh
amux agent provider probe --host HOST --runtime RUNTIME --executor EXECUTOR \
  --config-revision REVISION --workspace WORKSPACE_PATH
```

在 Launcher 选择 **Antigravity**，打开 **Options → Interaction**。默认的 **Terminal** 使用 AGY 的队列设置，也可选 **Terminal · Join turn** 或 **ACP**。选择 ACP 后默认打开对话，已保存的视图选择优先。Terminal-only Executor 提供两个 Terminal 选项。在普通 Terminal 中手动执行 `agy` 时，工作面仍是普通 Terminal。使用 CLI 时，将 `{"interaction":"acp"}` 或 `{"interaction":"terminal-immediate"}` 写入 `agent open --launch-options FILE|-` 的 JSON 输入，同时指定 Executor 和显示位置。 [Agent 输入行与视图切换](../design/behavior/conversation-input.md#agent-输入行与视图切换)

DeepSeek Harness 使用 `dsh --profile acp` 启动。Kiro CLI 和 Oh My Pi 默认以 Terminal 启动，也可在 **Interaction** 选择 ACP，对应 `kiro-cli acp` 和 `omp --mode acp`。各 Provider 使用原 Executor 的命令、配置和账号环境。[DeepSeek Harness CLI](https://github.com/deepseek-ai/deepseek-harness/tree/master/apps/cli) · [Kiro CLI](https://kiro.dev/docs/reference/cli-commands/) · [Oh My Pi CLI](https://github.com/can1357/oh-my-pi/blob/main/docs/cli-reference.md)

**Vercel fx** 默认使用 [`fx acp`](https://fx.sh/docs/using-fx/acp)。与同名 JSON 工具共存时，把 Executor 的命令设为编码 Agent 的绝对路径。参数填写 `acp` 后的选项，例如 `--model` 和模型名。命令路径可执行并不能证明 ACP 可用。探测与启动先核对 [`initialize` 中的 `agentInfo.name`](https://github.com/vercel-labs/fx/blob/f6eb3d1b8ed4a3518b84231c5fdd46b12c54925b/src/acp/types.zig#L362)，未确认 `fx` 前不读写原生会话。登录和权限设置由 fx 管理。

Grok 默认使用 Terminal。在 **Interaction** 选择 ACP 时，原 Executor 以 `grok agent stdio` 连接，权限请求在当前 Agent 的输入区域处理。已有 Terminal 和 ACP 会话分别沿原通道恢复。可通过前面的公开 probe 核对选定 Executor 的握手，登录仍由 Grok 管理。[Grok CLI](https://docs.x.ai/build/cli/headless-scripting#acp)

### 直接使用本机的 ACP 命令

在选定 Host 的 **Agent CLIs → Executors** 中使用对应的可执行文件。已有配置没有该项时，沿原 Host 注册一个 Executor，或使用 `settings executors register`。下表的启动参数由 Provider 添加，注册时只填额外参数。目录不检查安装或登录状态，先用上面的 probe 核对具体版本和账号环境。

| 名称 | Provider ID | 默认命令 | 自动添加的参数 |
| --- | --- | --- | --- |
| Qwen Code | `qwen-code` | `qwen` | `--acp` |
| Goose | `goose` | `goose` | `acp` |
| Cline | `cline` | `cline` | `--acp` |
| Auggie CLI | `auggie` | `auggie` | `--acp` |
| CodeBuddy Code | `codebuddy` | `codebuddy` | `--acp` |
| Devin | `devin` | `devin` | `acp` |
| Kilo | `kilo` | `kilo` | `acp` |
| Qoder CLI | `qoder` | `qodercli` | `--acp` |
| Autohand | `autohand` | `autohand` | `--acp` |
| Muse Code | `muse` | `muse` | `acp` |
| Mistral Vibe | `mistral-vibe` | `vibe-acp` | 无 |
| Amp (ACP) | `amp` | `amp-acp` | 无 |
| MiMo Code | `mimo-code` | `mimo` | `acp` |
| MiniMax Code | `minimax-code` | `code-acp` | `acp` |
| OpenCode 2 | `opencode2` | `opencode2` | `acp` |

MiMo Code 使用 [`mimo acp`](https://github.com/XiaomiMiMo/MiMo-Code/blob/044040f973cdcfbc0dc56ca89e68e1930e305ddc/packages/cli/src/cli/cmd/acp.ts#L13)。若需登录，在同一 Host 和相同环境下运行 [`mimo auth login`](https://github.com/XiaomiMiMo/MiMo-Code/blob/044040f973cdcfbc0dc56ca89e68e1930e305ddc/packages/cli/src/acp/agent.ts#L499)。已有独立配置时，在 Executor 中沿用原来的 `MIMOCODE_HOME` 或 `XDG_DATA_HOME`。MiniMax Code 使用另一个命令和独立的账号环境。

Amp 使用独立的 [amp-acp](https://github.com/tao12345666333/amp-acp) 桥接器，MiniMax 使用 @minimax-ai/code-acp 提供的命令，Mistral 使用专用的 vibe-acp。Muse 使用 [ACP 入口](https://meta-models.github.io/muse-code-sdk/1.4/guides/editors-acp/)，仅为该子进程设置 MUSE_EXPERIMENTAL_ACP=on。OpenCode 2 的命令名因安装方式而异，可以在对应 Executor 中指定 v2 的绝对路径，保留原 OpenCode 的设置。

[ACP 目录](https://github.com/agentclientprotocol/registry)列出发行方式。每个进程可以提供不同的能力，实时输出和权限按当前交互回执核对，冷恢复与独立历史读取见[恢复与历史读取](#恢复与历史读取)。

只有 Provider 本身支持 Terminal 时，才能为只接收终端输入的包装命令在 `settings executors register` 的 `config` 中声明 `"terminalOnly": true`。例如，Antigravity 的包装命令可用此设置。DeepSeek Harness、Vercel fx 和上表中的 Provider 都要求 ACP，注册这类包装命令会失败，请改用能完成 ACP 握手的命令。

该限制只影响通过这个 Executor 新建的 Agent。Host 仍会列出同一 Provider 下其他 Executor 各自的启动选项，已保存会话沿原启动配置恢复。

## 运行与恢复

沿原 Session 的输入、权限和 Activity 入口使用。按要确认的事实查看相应回执。

| 要确认什么 | 依据 | 仍待确认 |
| --- | --- | --- |
| 当前 Executor 能否握手 | `agent provider probe` 返回原命令的握手信息，另看认证状态。Antigravity 保留实际报告的版本号，已观测到报告版本 2 且使用 ACP v1 结构的早期服务 | 握手成功不能证明已登录、能恢复指定会话或能执行本轮 |
| 当前 Run 可以观察或回答什么 | 原连接接入后的 Activity 与原生权限能力。只按请求提供的选项和原生请求 ID 回答 | 磁盘历史和其他交互须各自验证 |
| 开场消息或后续输入是否送达 | 保留原输入记录，用原操作查询 ACP 写入回执。AGY Terminal 用括号粘贴传送多行正文，PTY 回执只记字节投递 | 写入不能证明已处理。未知时先查原操作 |
| 原 prompt 如何结束 | 查看[原生问答与回合结果](#原生问答与回合结果)中的原请求回包。已有输出仍保留 | 取消请求发出不等于原 prompt 已中断 |

### Antigravity 的两种 Terminal 模式

使用 Antigravity **Terminal** 时，Message Tool 的直接发送会提交到当前终端，由 AGY 的 **Queued Messages** 设置决定何时处理。已确认写入的消息可从 **Inputs** 的投递详情打开原终端，查看 AGY 队列和原生输入记录。AGY 若在队列旁提示 `Alt+M to send immediately`，可在原终端使用该快捷键。AGY 立即发送时，可能按原顺序一并交付它自己的待发消息。经常需要把新消息加入当前回合时，可在 AGY 的 `/config` 中将 **Queued Messages** 改为 **Send Immediately**。[Steer 与 Provider 输入能力](../design/behavior/agent-capabilities-and-messaging.md#steer-与-provider-输入能力)

**Terminal · Join turn** 为这一个托管 Terminal 会话选择 AGY 的 `send-immediately`。在支持该行为的 AGY 版本中，从 Message Tool 直接发送的新消息会在当前步骤之后加入本轮。仍在 Message Tool **Queue** 的消息继续等原发送条件。恢复及从历史重开会沿用原选择。该选项保留 Executor 行内设置的其他键。Executor 用设置文件时，选普通 **Terminal** 并在该文件里设置 `queuedMessages`。 [AGY 设置](https://antigravity.google/docs/cli-settings) · [AGY 更新日志](https://antigravity.google/docs/changelog?tab=cli)

### 原生问答与回合结果

Antigravity 的原生单选问题在原 Session 的问答入口作答。回合结束后，来自同一原生会话的后续输出和已知工具更新继续进入 Activity，并保留原回合的完成记录。

用原输入 key 调用 `amux agent input inspect --input FILE` 查询 ACP 回执。原 `session/prompt` 明确拒绝或返回 JSON-RPC 错误时，`nativeResult.state` 为 `failed`。原回包确认 `cancelled` 时才记为 `interrupted`。普通 `end_turn` 仍可能伴随上游执行失败，缺少可识别回包时保留未确认。

Grok 的原生提问在同一个入口处理。Oh My Pi 的选项及自填表单也在这里回答，可在提交前逐题修改，并区分拒绝和取消。使用 `amux agent interaction respond --input FILE` 时，保留原 Session、Run、请求与 operation ID。每一题使用原 `questionId` 加上原 `optionId` 或允许填写的 `text`。AgentMux 支持可核实的单选、布尔和文本形状。

在 Grok 的 ACP 会话中，使用 `amux agent input inspect --input FILE` 读取正在运行的原 prompt 的 `record.admission.native.requestId`。向同一个 Agent 追加输入时，用 `amux agent input submit --input FILE` 的 `native-conversation` 意图填写原 Provider、原会话 ID 和 `expectedTurnId`。该追加只送到原活动回合，Grok 返回排队时才记为已接纳，原回合仍由自己的 prompt 回包确认。

### 会话设置、图片与用量

输入框的 **Session settings** 显示原生会话提供的模型、推理力度或模式及其当前值。CLI 使用同一组配置。将下表中的大写占位符替换为原对象的标识或输入文件路径。

| 目的 | 命令 |
| --- | --- |
| 读取当前 Run 的选项和修订 | `amux agent configuration inspect --host HOST --session SESSION --run RUN` |
| 提交该 Run 的选择 | `amux agent configuration set --input FILE` |
| 回执未知时查询原操作 | `amux agent configuration inspect --host HOST --session SESSION --operation-id OPERATION` |

切换完成以原会话返回的整组配置为准。

图片随原输入提交，只有原 ACP 连接声明支持图片时才投递。当前连接报告上下文用量时，输入框与 Agent 详情显示原生已用量和总容量。恢复同一健康 Run 后能读取它最后的原生样本，新 Run 使用自己的观察。

### 恢复与历史读取

重开 Desktop 或 Core 时接回健康 Run。进程已结束时，按保存的 Session 和原生 ID 核对[原服务的恢复声明](https://agentclientprotocol.com/protocol/v1/session-setup)。优先用已声明的 `session/resume`，未声明 resume 而声明了 load 时用 `session/load`。原请求成功且回包未给出冲突身份后才能继续。两者均不支持、认证受阻或身份未确认时保留原会话与原因，不能另建空会话代替。独立磁盘历史还要另核来源。

Antigravity 的 ACP 历史按原回执中的原生 ID 和原启动 Profile 读取。`--gemini-dir`（或 `--gemini_dir`）可指定绝对路径，也可相对原进程 HOME；`--app-data-dir`（或 `--app_data_dir`）指定其下的应用数据子目录。`--cli_dir_name` 只影响设置与日志。无法确认目录时，历史来源保持待确认，原 ACP 会话仍可使用。原生提问、分支和压缩须各自验证；ACP 适配声明本身不表示可调用。

已绑定的 AGY transcript 决定对话里的新增顺序。精简记录借用完整字段时，续读切点保留当时的两个文件边界。完整字段后来到达时，打开的对话沿原增量入口接收同一记录的修订，保留原位置。冻结的历史和重放读取原切点。补充文件失效会单独报告，主日志继续读取。[原生对话读取](../design/behavior/conversation-mode.md)

Oh My Pi 的 ACP 运行与冷恢复沿原生句柄。磁盘历史仍待确认。原生会话响应不提供当前持久文件的定位符，扩展可以在维持同一个 ACP 句柄时替换或移动磁盘会话。

可用的原生能力取决于选定 Executor 运行的二进制与账号环境。协议定义见 [ACP v1 会话](https://agentclientprotocol.com/protocol/v1/session-setup)、[ACP v1 回合](https://agentclientprotocol.com/protocol/v1/prompt-turn)与 [ACP v1 会话选项](https://agentclientprotocol.com/protocol/v1/session-config-options)。

## Pi 原生 RPC

Pi 的 **Interaction** 提供 **Terminal** 和 **RPC**，默认选择 Terminal。使用 `agent open --launch-options` 时，传入包含 `{"interaction":"rpc"}` 的 JSON 文件。选定 Executor 的命令、参数、工作目录和环境用于运行 `pi --mode rpc`。原生进程健康时，Core 重接原 Run。冷恢复使用已确认落盘的原 `sessionFile`，等待该进程回读同一文件和会话 ID 后继续输入。

扩展的单选、确认、文本输入及编辑器请求在原 Session 的问答界面作答。CLI 沿 `agent inspect` 和 `agent interaction respond --input FILE` 操作同一原生请求，并可取消。`native-rpc-written` 记录向原 RPC 连接写入响应。输入通过 `agent input submit` 取得 Pi 的原生接纳回执，回合状态由后续原生事件报告。

使用 **Session settings** 或 `agent configuration inspect` 查看原模型、推理值及其可用选项。通过 `agent configuration set --input FILE` 提交明确选择，回执以原会话报告的变更后配置为准。相关命令和扩展交互见 [Pi RPC 命令](https://docs.pi.dev/latest/rpc-commands)与 [Pi RPC 扩展交互](https://docs.pi.dev/latest/rpc-extension-ui)。

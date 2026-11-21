# ACP Provider 运行指南

### 查看与创建

在 **Settings → Agent CLIs → Providers** 中选择 Host，查看该 Host 声明的 ACP 适配能力。目录读取不会启动 CLI，也不会检测账号。需要确认原执行环境时，先从 Executors 获取准确的 Host、Runtime、Executor 和配置修订，再执行原 Workspace 的探测。

```sh
amux agent provider probe --host HOST --runtime RUNTIME --executor EXECUTOR \
  --config-revision REVISION --workspace WORKSPACE_PATH
```

Antigravity 新建 Agent 的 **Interaction** 选项提供 **Terminal** 和 **ACP**，默认是 Terminal。使用 CLI 时，将 `{"interaction":"acp"}` 作为 `agent open --launch-options` 的 JSON 输入，使用原 Executor 和明确的显示位置。用 `amux agent open --help` 查看该位置可用的参数。

DeepSeek Harness 使用 `dsh --profile acp` 启动。Kiro CLI 和 Oh My Pi 默认以 Terminal 启动，也可在 **Interaction** 选择 ACP，对应 `kiro-cli acp` 和 `omp --mode acp`。各 Provider 使用原 Executor 的命令、配置和账号环境。[DeepSeek Harness CLI](https://github.com/deepseek-ai/deepseek-harness/tree/master/apps/cli) · [Kiro CLI](https://kiro.dev/docs/reference/cli-commands/) · [Oh My Pi CLI](https://github.com/can1357/oh-my-pi/blob/main/docs/cli-reference.md)

Grok 默认使用 Terminal。在 **Interaction** 选择 ACP 时，原 Executor 以 `grok agent stdio` 连接，权限请求在当前 Agent 的输入区域处理。已有 Terminal 和 ACP 会话分别沿原通道恢复。可通过前面的公开 probe 核对选定 Executor 的握手，登录仍由 Grok 管理。[Grok CLI](https://docs.x.ai/build/cli/headless-scripting#acp)

注册包装命令时，如果它只接收 Terminal，在 `settings executors register` 的 `config` 中声明 `"terminalOnly": true`。原 Host 的 Executor 发现会回读该限制，只给这个 Executor 保留 Terminal 和仍适用的启动选项。Provider 目录继续列出该 Provider 自身提供的通道。该声明只约束新建 Agent，已保存会话沿原启动配置恢复。

### 运行与恢复

选择 ACP 启动后，沿原 Session 的输入、权限和 Activity 入口使用。首次登录前 `agent provider probe` 可以确认原可执行文件的握手能力，并另外返回会话服务的认证状态。未确认的开场消息保留原输入记录，采用后可从原操作查询回执。

Antigravity 的探测回执保留 CLI 报告的协议版本号。已观测到早期原生服务使用 ACP v1 响应结构并报告版本 2，同一结构化通道可以接入。

原 ACP 连接接入后，当前 Run 的状态会显示可观察的 Activity 和原生权限回答能力。运行中的 Activity 和磁盘保有的历史分别读取。ACP 写入有独立回执，回合完成仍以原 prompt 回包为准。

Antigravity 的原生单选问题在原 Session 的问答入口作答。回合结束后，来自同一原生会话的后续输出和已知工具更新继续进入 Activity，并保留原回合的完成记录。

会话提供模型、推理力度或模式等选项时，输入框的 **Session settings** 显示原生当前值和可选项。切换完成以原会话返回的整组配置为准。CLI 可用 `amux agent configuration inspect --host HOST --session SESSION --run RUN` 读取原选项和修订，用 `amux agent configuration set --input FILE` 提交该原 Run 的选择。回执未知时，用 `inspect --operation-id OPERATION` 查询原操作。

图片随原输入提交，只有原 ACP 连接声明支持图片时才投递。当前连接报告上下文用量时，输入框与 Agent 详情显示原生已用量和总容量。恢复同一健康 Run 后能读取它最后的原生样本，新 Run 使用自己的观察。

重开 Desktop 或 Core 时接回健康 Run。原生进程已结束时，恢复沿保存的 Session 和原生 ID，等待 `session/resume` 或已声明的 `session/load` 确认再接入后续工作。取消的终局来自原 `session/prompt` 回包。原权限请求使用它自己提供的选项和对应的原生请求 ID。

Antigravity 标准配置下，按原 ACP 返回的原生 ID 找到对话文件，沿既有 Conversation 历史读取。自定义原生数据目录缺少已核实的绑定时，历史来源仍待确认。原生提问、分支和压缩须各自验证；ACP 适配声明本身不表示可调用。

可用的原生能力取决于选定 Executor 运行的二进制与账号环境。协议定义见 [ACP v1 会话](https://agentclientprotocol.com/protocol/v1/session-setup)、[ACP v1 回合](https://agentclientprotocol.com/protocol/v1/prompt-turn)与 [ACP v1 会话选项](https://agentclientprotocol.com/protocol/v1/session-config-options)。

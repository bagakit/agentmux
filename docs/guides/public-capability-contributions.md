# 新功能的公共能力贡献约定

用户或 Agent 获得新能力时，必须能在实际产品和获授权的公共入口发现目标、执行动作并核对结果。开工前把 JSON-RPC、CLI、发现与回执的影响写入同一 Feature。签名与命令见[公共能力源码入口](../specs/public-capabilities.md)。

权限遵循[Agent 日常权限](../design/behavior/shared-rules.md#agent-日常权限)。评审每个公开动作时，说明默认允许的主体与范围、用户在哪里关停和恢复，以及如何验证关闭后不能经另一入口重新打开。对自己参与的协作，优先提供可核验的只读回执。

## 开工前判断接口影响

在已评审计划中说明业务对象与事实来源、RPC 的复用或改动、Agent 实际可用的命令，以及验证权限和结果的方法。没有接口变化也要指出仍然成立的合同与理由。沿[系统职责](../architecture/system-ownership.md)和[空间绑定](../architecture/spatial-state.md)找原对象，无需另建清单或扩充 Tracker。

| 先看用户能做什么 | 接口决定 |
| --- | --- |
| 新动作或新的可观察结果 | 先试原方法和命令。无法完整表达时扩展它们，缺少入口才新增 typed RPC 和可发现的 CLI 用法。持续结果沿原 inspect、operation 或订阅查询。 |
| 参数、结果、错误、权限或恢复语义变化 | 同步修改原类型、严格解析、服务与受影响的 CLI 和客户端。保留错误详情、候选、部分结果与未知状态。 |
| 配置或 Provider 能力 | 沿[设置贡献约定](../settings-module-contributions.md)或通用 Agent API。新增通用语义时回到前两行，不按字段或厂商增设命令。 |
| 视觉、动画、性能或内部重构 | 公开行为不变时复用原入口。若改变导航、输入、查询、副作用或错误处理，仍按原对象更新。拖动、选区和逐键编辑等手势无需逐项映射。 |

例如调整 diff 的颜色可沿用现有入口。若改成分页，并让调用者能按游标续读，就要核对 Core 或 Provider 的来源、公共类型、codec、RPC、命令和实际读取者，不能只改 Renderer。

[命令按业务对象归域](../design/behavior/public-control.md#命令按业务对象归域)。一个命令可组合多个底层方法。Hosted SDK 承载、签名接收、读取取消和生产者报告由原消费者组合。学习批准、Host 维护审核、来源信任和人的页面输入仍由原可信主体确认。公开参数不能制造人类确认或扩大权限。

## 接到唯一业务服务和实际命令

1. **业务对象。** 行为由原 Core、Host 或 Client 实现。公共方法、参数、结果和流由 [public-rpc.ts](../../packages/core/src/public-rpc.ts) 引用领域类型，内部 Control DTO 不另作公开格式。Provider 只解释原生协议。
2. **服务。** [AgentMuxRpcService](../../packages/core/src/public-rpc-service.ts) 接入原业务与宿主端口。核对[业务 codec](../../packages/core/src/rpc-business-codec.ts)或[原生结果 codec](../../packages/core/src/rpc-native-codec.ts)。CLI、HTTP 和 SSH 共享服务与授权，保留原身份与结果，不复制状态、业务逻辑或 Runtime。
3. **发现。** 在 [AGENTMUX_CLI_COMMANDS](../../packages/core/src/agentmux-cli-commands.ts) 和领域 parser 更新参数与说明。`method` 给出对象和动作，`usage` 只写后续参数，必填项不用可选括号。[帮助](../../packages/core/src/agentmux-cli-help.ts)组合二者，手册按 [Core 指南](../../packages/core/guides/README.md#maintaining-system-guides)绑定到读取者。仅编译正文不能证明用户能读到。
4. **消费。** CLI 经[公共客户端](../../packages/core/src/public-rpc-client.ts)调用服务，不直接读写本机 Store。GUI 直连同一业务来源，无须绕行 CLI。检查受影响的 ls、inspect、聚合观察、名片及运行指引。结果中的身份能原样用于下一次精确操作，不凭名称、cwd、焦点或首个候选选目标。

## 同一任务交付和验收

在同一候选上从发现走到重开恢复，分别记录下列证据。源码、构建、安装和当前连接实例分开说明。

| 要证实的判断 | 如何验证 |
| --- | --- |
| 命令可发现、用法准确 | 比较完整注册表与生成帮助的差集。用实际版本的 `amux --help`、对象和动作帮助、skill 核对语法、权限、只读或副作用、恢复说明，更新受影响的示例。 |
| 目标和结果可传递 | 用明确输入核对成功、拒绝、不可用、部分成功和未知。持久分享按[地址范围](../design/behavior/public-control.md#对象地址分享与方向)验证不同 owner 同局部 ID、跨设备或已确认副本读取同一 owner、原范围不可达。共享传输只补受影响的路径，本机证据不证明真实远端。 |
| 业务确实生效 | 从公共客户端和实际 CLI 追到原业务事实与 GUI 消费，复用的命令也要覆盖新行为。仅供组合的基础方法给出实际消费者及无需独立命令的理由。按[变异与真实调用链](../testing/strategy.md#任务验收与假绿防护)破坏关键接线、解析或消费，验证对应断言失败。 |

**回执丢失时先查原操作。** 按[请求与业务操作身份](../design/behavior/public-control.md#对象优先-cli-与统一公共业务服务)区分 JSON-RPC `id`、业务 `operationId`、当前观察与原确认回执。查询不得重发。异步能力实际验证[持续读取的顺序、Gap、取消与完成](../design/behavior/public-control.md#传输业务回执与持续读取)。选择、呈现、输入、投递、任务接受和磁盘持久确认分别取证。

接线或实际消费者缺失时在原 Tracker 标 `blocked`。帮助输出、方法计数、解析测试或服务夹具都不能替代实际业务。保留适用的视觉、恢复、性能和健康能力要求。打包复用任务证据，纯说明修改按[文档维护](document-truth-and-maintenance.md)验收。

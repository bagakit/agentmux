# 跨设备执行架构

跨设备工作涉及三个位置。项目资源由其原 Host 持有，Agent 进程在所选执行 Host 运行，Desktop、CLI 或其他客户端通过已授权的路径访问这些对象。项目和 Agent 可同机，也可分端。客户端换设备、移动 Tab 或切换观察路径时，原项目、AgentSession 和工具绑定仍沿原身份寻址。模式选择与产品行为见 [Remote](../design/behavior/remote-management.md#远程-agent-的能力方向)。

## 身份、路由与授权

| 对象 | 权威身份与职责 |
| --- | --- |
| 项目及空间 | 项目侧 Core 持有原资源 Runtime、Workspace、目录和空间地址。显示位置由原空间身份和客户端的实际工作面决定。 |
| AgentSession | 执行侧 Core 持有原 Session、Executor 与 Provider 原生会话身份。Agent 与 helper 各自的 Run、进程、有序字节和输入回执由所在 Host 的 ctxmux 持有。 |
| 工具绑定 | 原 Core [协调器](../../packages/core/src/agent-execution-coordinator.ts)持有准确两端、授权、原创建操作和桥接游标，并继续或重接这一绑定。 |
| 原工具请求 | 项目侧 [操作日志](../../packages/core/src/agent-execution/journal.ts)以绑定、原生连接代次与请求 ID 关联操作。已见原生结果和持久状态由原资源侧确认。 |

Host 配置说明怎样找到某个 Runtime。执行路径与观察者到两端的访问路径各自有来源和回执。一条路径可达时，接收方仍核对实际 Runtime、原调用者与本次资源授权。路径变更只影响本次传输观察；已经接纳的创建和工具操作继续使用其原目标。详细授权边界见 [Remote 路径和来源核验](../design/behavior/remote-management.md#来源核验与业务信任)。

采用 Relay 的路径在每一跳记录该跳的传输类型和原目标，由出站 Core 持有保存的边。出站 Core 通过现有端到端加密 RPC 连接目标设备，接收 Core 再用既有 Host 路由权限检查原始 actor、当前委托方和业务范围。目标公钥与设备准入、业务授权分别核对。撤销授权或删除边只影响相关路径和读取，保留原对象与已接纳操作。配置命令见 [route](../../packages/core/guides/modules/route.md)。

## 原 Runtime 的访问与选路

[默认访问的行为合同](../design/behavior/mesh.md#原-runtime-的默认访问)适用于观察者到原 Core 的一段。Source 持有 Space 时，先访问 Source。Region 的执行端由原成员关系解析，执行端与 Source 即使有相同的局部 ID 也不能互换。

| 责任 | 输入和输出 | 边界 |
| --- | --- | --- |
| 原配置和授权持有者 | 提供已绑定 Host、配对设备、群入口或已批准的签名路线，保留原来源、主体和有效期 | 只提供本次访问可用的候选。客户端私有配置经适配器交给 Core，Core 不读取 Desktop 用户库 |
| Core 的访问选择 | 接受准确目标、调用者范围、取消信号和调用方提供的只读核验，交付核验成功的结果或连接及逐项失败事实 | 选择的寿命限于本次读取或读者，复用已有 RPC 客户端。没有进程级“最快机器”表，也不额外保存路径偏好 |
| 原业务读写方 | 定义目标、有效的读结果及恢复点。沿采用的连接提交一次业务写入，按原操作核对回执 | 不枚举协议，不自行重发。租约、订阅、消费游标和释放动作归原读者 |
| 连接与网络 | 建立、维护和释放各自的连接，报告故障。Mesh 在同一端点内部选网络路径 | 端点间的业务选择不改变拓扑、设备批准或业务委托 |

一次选择中的候选各自验证 Runtime，沿该次答复的 owner 实例核验原对象。候选身份与读者的接收方主体或实例不同时，原消费关系不能直接移植。允许重新读取时，由新读者取得原对象的初始状态，再把可核对的位置交还给原业务。需要原主体的请求只能保留该主体。接收端对 Hosted consumer 的作用域包含调用者，不能仅凭相同 consumer ID 释放或接管别人的读者。

共享的是有界选择、取消和失败归属。空间位置由原空间服务核验，工作面就绪沿 Hosted 的首份状态核验，终端顺序与缺口沿原 [ctxmux 读者](terminal-runtime.md) 核验。首份有效结果可以直接交给消费者。读者交接只释放本次借用，保留其他窗口的连接。没有消费者时不持续测距或刷新全网。

## 同群成员的原 Base

[彼方 Mote 同群](../design/behavior/motes-and-coordination.md#会话列表组织与彼方-mote)沿原 Group owner 的 Group store 保存公开消息、成员资格和待交付输入。Group 成员身份带原 Runtime 和 Space。用户选择已采纳的 HostRoute 后，原 Base 仍须为原 actor 和目的地授予群成员动作。已批准的邀请绑定原 actor、群、成员代次和路由，授权上下文留在其原 owner。

Group store 在同一个写序中检查成员资格和首次记录准确输入，保留其操作、原输入参考及原内容摘要。HostRoute 用原 Runtime 签名传递这项操作，原 Base 核对准确成员和输入后才接入本机 Core 的 Input Journal。原 Base 负责原 Thread、Run、Native Input 回执及自己的即时撤权，并将必要的回执信息返回群 owner。崩溃、断链和丢失确认沿原操作核对。成员后续变更时，历史回执沿原来保存的动作与路由读回。

彼方 Thread 读取原群、公开回复或退出，先由原 Base 核对调用者自己的 Group Thread 和 Run，再用原 Runtime 密钥签出本次操作。建群邀请中原人的授权仍用于正向投递，Thread 的反向操作沿其原设备的批准连接。群 owner 核对签名、原成员及代次。新回复还核对原 Base 已接纳的输入键与正文、协议摘要，回复结果按同一公开操作保存。原 Agent 凭据留在 Base，原群保留唯一公开历史。

私下讨论先由群 owner 确认原公屏消息、双方 Thread 和邀请代次，再保存操作引用、正文摘要和参与者。作者所在 Core 用 `agent.send` 向原收件 Thread 交付，跨 Runtime 沿原签名 Outbox 和收件端 Inbox。正文只保留在参与者的消息记录。群进展核对已确认的收件证据，跨 Base 观察只返回必要状态并受读取时限约束。连接不齐时保留原操作，公屏仍可读。成员变化后已确认的原回执仍可核对。

## 从启动到工具返回

```mermaid
flowchart LR
  client["Desktop / CLI"] --> core["原 Core 协调器"]
  core --> front["Agent 端 helper"]
  core --> exec["项目端 helper"]
  agent["远端 Agent CLI"] <--> front
  front <-->|"有序请求与回包"| bridge["原绑定桥接"]
  bridge <-->|"有序请求与回包"| exec
  exec --> project["原项目文件与命令"]
  exec --> journal["原操作与结果日志"]
```

协调器先冻结请求、准确两端和授权，再准备两个 helper，并在绑定原 Run 后启动 Agent。Provider 贡献原生工具协议及启动方式。共享的 [执行模块](../../packages/core/src/agent-execution/)取得原两端的 Run 和资源授权，经 [桥接](../../packages/core/src/agent-execution/bridge.ts)及原 helper 转发请求。文件与命令的副作用落在项目端。读取的文件内容和工具结果可进入 Agent 的上下文。

Source 的原 Region 与协调器的执行意图各自确认。位置尚无回执时，Source 只以原协调器持久记录的 Source 接纳来查询和继续。只读失败只影响本次诊断，原工具连接恢复按 binding 主键读取日志。完整约束见 [Remote 操作合同](../design/behavior/remote-management.md#开始与继续工作)。

资源侧在派发工具前保全原请求，记录结果后用同一原生请求 ID 回包。诊断用于观察和追查；诊断投影失败时，已持久的结果仍可沿原通道交付，并能使用原公开操作检查入口查询。桌面、CLI 和 SDK 消费同一业务服务，接入点见 [公共能力](../specs/public-capabilities.md)。

## 断连、积压与恢复

| 发生的事 | 结果与恢复边界 |
| --- | --- |
| 一方向等待输入回执 | 另一方向可以推进。两方向各保留有序字节游标和原输入操作，合并持久状态时使用同一绑定写者。 |
| Reader 退出或 Core 重启 | 重接原 helper，沿已确认游标读回。同一个未决字节写入使用原 operation ID、原字节范围及原 Runtime；重接期间保留原工具操作的效果状态。 |
| 项目侧 Native 实例更换 | 原项目协调器核对仍在运行的原 Agent、已结束的旧项目 Run 和原 frontend 的完整帧边界后，可自动创建后继 helper。启动前把实例与具体 Start 绑定。连续换代时，前一未知 Start 先沿准确原键结算，才可选择下一代。 |
| 后继 helper 接上原 frontend | 资源日志保存原客户端代次的握手证据。Provider 核对后继 native 连接的协商结果，合格时仍用原客户端连接执行新请求。原 frontend 用切点序号结束旧待答，报告可能已生效的原请求结果未确认。原请求日志仍可查询。 |
| 工具进程退出 | 先读完原输出中的完整回复。仍缺结果的原生请求返回结果未确认，已经由 helper 独立执行的操作继续结算。 |
| 存储或诊断不可确认 | 已知步骤和原操作用于查询。持久业务结果、已执行的资源副作用、传输回执和诊断可用性分别观察。 |
| 原 Agent Run 丢失 | 语义恢复沿原 Provider 原生身份。能否接回原对话由 [Session 恢复合同](../design/behavior/session-recovery.md#durable-runtime-健康)判定。 |

桥接保留原 Replay 与输入回执的关联，避免为每次请求复制历史或工作区。资源授权和正确的原 Run 是业务输入的边界。诊断处理、观察者退出和超时不会自动重放文件修改、命令或用户输入。双向同时有未决输入后，绑定日志记录所需的格式版本，旧 Core 会保留该日志并拒绝以旧格式读取。

执行桥在排队处冻结收到的字节。完整帧的解析、摘要和转发共享该字节跨度；跨片段的帧只在完整换行到达时拼接一次。转发保留原换行和正文，恢复沿原范围与摘要验证待确认输入。

原客户端未保留可用协商证据，或 Provider 协议不能承接时，可在原 Session 内显式重连工具。Agent 控制通道独立确认当前调用资格。隐私与权限按原入口保留，工具往返只确认工具连接。

工具桥的 reader 或回执传输确认中断后，原协调器按绑定安排重接。连接持续波动时逐步拉长间隔，原 attachment 已自行恢复时撤销待重接。重接和继续创建都复用已恢复的连接。原 helper pair 已持久时，继续创建沿原 Run 与游标接回。否则先完成两端准备，再核对已有 Start 或推进尚未确认的 Start。路由和 ctxmux 各自重新确认原身份，协议 Gap 或身份不符时保留诊断及原工作。客户端的绑定观察收到原连接诊断和恢复结果，用户输入沿原提交入口。

本机变异、双机原生执行和 Desktop 恢复的验收入口见[测试策略](../testing/strategy.md#gate)。

# 用 amux 操作桌面

先用 `amux --skill` 找模块，再用 `amux <模块> --skill` 读操作指南。`amux --help` 展示当前命令树，具体参数和回执看叶子命令的帮助，例如 `amux agent open --help`。源码、构建、安装副本与正在服务的实例可能不同。

已有操作丢了回执时，先查原操作。比如创建 Agent 或移动工作面后断线，用 `amux space inspect --operation-id ID` 核对原结果，保留同一 ID。当前 Tab、焦点和目录都不能证明原操作是否完成。是否继续创建见[原创建指南](../../packages/core/guides/actions/agent-open.md)。

要决定把任务交给谁、内容打开在哪里、是否改变焦点或输入，先读[委派与打开位置指南](../../packages/core/guides/shared/spatial.md#delegation-and-opening-playbook-advisory)。下表按任务链接到 [Core 系统指南](../../packages/core/guides/README.md)。

## 命令从哪里读

### 身份与工作面

| 要做的事 | Core 指南 |
| --- | --- |
| 确认当前身份、能力与未知项 | [whoami](../../packages/core/guides/modules/whoami.md) |
| Space、Zone、Tab、Region 与 Session 的含义和身份 | [spatial-terms](../../packages/core/guides/shared/spatial-terms.md)、[space](../../packages/core/guides/modules/space.md) |
| 发现、移动、聚焦、绑定、交换空间对象，分屏与新 Tab | [space](../../packages/core/guides/modules/space.md)、[spatial](../../packages/core/guides/shared/spatial.md) |
| 查找 Focus 分组、成员与 Agent 引用 | [focus](../../packages/core/guides/modules/focus.md) |
| 独立窗口、应用导航 | [app](../../packages/core/guides/modules/app.md) · [工作面截图与 WebM 录制](../../packages/core/guides/modules/app.md#capture-an-exact-workface) |
| 打开终端，读取、输入、中断与停止指定 Terminal Run | [terminal](../../packages/core/guides/modules/terminal.md) |

### Agent 与协作

| 要做的事 | Core 指南与命令范围 |
| --- | --- |
| 查询派生设置，按支持单来源的已保存用户动作新建或分叉 | [`settings derived-actions` 的查询与编辑范围](../settings-catalog.md#agents) · [`agent open --derive`](../../packages/core/guides/actions/agent-open.md) |
| 查找已有 Agent、读取原会话 | [`agent ls` 查各状态的会话](../../packages/core/guides/modules/agent.md) · [`focus agents` 查已加载的 Agent 目录](../../packages/core/guides/modules/focus.md) · [`agent context` 的来源路由](../specs/amux-protocol.md#资料引用) |
| 选择接手者、核对接手回执 | [已有 Agent 接手](../../packages/core/guides/modules/agent.md#derive-and-take-over) · [新建接手](../../packages/core/guides/actions/agent-open.md) |
| 打开 Agent、投递首条任务、提交 Mote 首问 | [agent-open](../../packages/core/guides/actions/agent-open.md)、[agent](../../packages/core/guides/modules/agent.md) |
| Agent 的检查、输入、输出、对话读取与生命周期 | [agent](../../packages/core/guides/modules/agent.md) |
| 同步问题、权限请求与原生会话 | [agent](../../packages/core/guides/modules/agent.md)、[agent-native](../../packages/core/guides/actions/agent-native.md) |
| 按已读版本改显示名 | [name](../../packages/core/guides/modules/name.md) |
| 消息、待发消息与准备退避 | [message](../../packages/core/guides/modules/message.md) |
| Mote 协作与 `mote playbook pmo` 协调流程 | [mote](../../packages/core/guides/modules/mote.md)、[mote-pmo](../../packages/core/guides/actions/mote-pmo.md) |
| 创建 Goal、打开讨论，了解哪些结果需要人确认 | [goal-create](../../packages/core/guides/actions/goal-create.md)、[goal](../../packages/core/guides/modules/goal.md) |
| 为会话查找 Skill，发现和操作 Toolkit 工具 | [skill](../../packages/core/guides/modules/skill.md)、[toolkit](../../packages/core/guides/modules/toolkit.md) |
| 日历提醒、倒计时与重复消息 | [schedule](../../packages/core/guides/modules/schedule.md) |

### 文件、页面与内容

| 要做的事 | Core 指南 |
| --- | --- |
| 读写和打开文件、切换正文模式、编辑 Note | [file](../../packages/core/guides/modules/file.md)、[note-editing](../../packages/core/guides/shared/note-editing.md)、[notebook](../../packages/core/guides/actions/notebook.md) |
| 固定提交、分支比较与原 worktree | [git](../../packages/core/guides/modules/git.md) |
| 查找知识与主题，操作笔记本 | [topic](../../packages/core/guides/modules/topic.md)、[notebook](../../packages/core/guides/modules/notebook.md) |
| 打开 Browser、操作页面和任务 | [browser](../../packages/core/guides/modules/browser.md)、[browser-task](../../packages/core/guides/actions/browser-task.md) |
| Browser Profile、代理、书签与原创建操作查询 | [browser](../../packages/core/guides/modules/browser.md) |
| 发布和管理 Capsule 页面 | [capsule](../../packages/core/guides/modules/capsule.md) |
| 滚动截图、录制 GIF、固定参考图与调用原生能力 | [capture](../../packages/core/guides/modules/capture.md)、[image](../../packages/core/guides/modules/image.md)、[native](../../packages/core/guides/modules/native.md) |

### 连接与运行环境

| 要做的事 | Core 指南 |
| --- | --- |
| Host 登记、配置、测试与原维护申请 | [settings](../../packages/core/guides/modules/settings.md) |
| 外部连接、原账号确认、收发与恢复 | [connection](../../packages/core/guides/modules/connection.md) |
| 查原 Host 的手机网页链接、网关 RPC 链接或设备记录 | [device](../../packages/core/guides/modules/device.md) 区分本地监听与显式网关，链接本身不授予访问权 |
| 查 Mesh 网络与已公布的接入地址 | [mesh](../../packages/core/guides/modules/mesh.md) |
| Node 发布范围、原资源读取与跨节点路由 | [node](../../packages/core/guides/modules/node.md)、[route](../../packages/core/guides/modules/route.md) |
| Endpoint、Host 路由与远程调用 | [system-endpoint](../../packages/core/guides/actions/system-endpoint.md) |
| 查看 Runtime、存储备份与恢复覆盖范围 | [runtime](../../packages/core/guides/modules/runtime.md)、[storage](../../packages/core/guides/modules/storage.md) |
| 读改设置，读取崩溃记录、指标与 doctor 诊断 | [settings](../../packages/core/guides/modules/settings.md)、[system](../../packages/core/guides/modules/system.md)、[diagnostic](../../packages/core/guides/shared/diagnostic.md) |

## 开发或评审命令

查看[公共控制合同](../design/behavior/public-control.md#对象优先-cli-与统一公共业务服务)，从[源码导航](../specs/public-capabilities.md#cli-与服务的当前来源)追到实际服务与消费者。新增功能或修改行为时，按[公共能力贡献约定](public-capability-contributions.md)判断接口影响并验证交付。

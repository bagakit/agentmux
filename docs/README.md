# AgentMux 文档导航

首次运行见 [中文 README](../README.zh-CN.md#快速开始) 或 [English README](../README.md#quick-start)。按要做的决定选择入口。查产品承诺看设计，查实际调用看架构，确认本机是否生效看[当前事实](#当前事实从哪里读取)。

| 我要做什么 | 从哪里开始 |
| --- | --- |
| 在终端里操作已有 Agent、文件或浏览器 | [按任务找命令](guides/agentmux-cli-object-control.md) · [随 Core 分发的英文手册](../packages/core/guides/README.md) |
| 把 Agent 接入自己的应用 | [选择 SDK 连接方式](../packages/core/README.md#选择连接方式) · [查 JSON-RPC 与 CLI 的源码入口](specs/public-capabilities.md) |
| 确认产品应该怎样工作 | [行为、权限与恢复](design/agentmux-desktop-interaction.md) · [界面、密度与控件](design/agentmux-surface-density.md) |
| 找到处理请求的模块或排查故障 | [架构与调用链](#架构与调用链) · [按症状找案例](#历史与本机过程资料) |
| 开始改动或验证交付 | [协作约定](../AGENTS.md) · [开发与接入](#开发与接入) · [验收与维护](#验收与维护) |

## 先理解项目

[多层注意力](design/multi-layer-attention.md)解释了为什么要把眼前的请求、项目现场、目标、长期协作与知识分开处理。落到具体操作时，先辨认它要改变的对象。

| 问题 | 从这里读 |
| --- | --- |
| Mote／Work／Know 产品分组、空间模型、Space 入口与实体 | [空间模型与概念](design/behavior/spaces-and-layout.md#空间模型) |
| 怎样让 Topic 或 Agent 的工作在 Mote 继续，怎样管理已归档的 Mote | [Topic 与 Agent 晋升](design/behavior/companions-from-work.md) · [Mote 归档与恢复](design/behavior/motes-and-coordination.md#mote-归档与恢复) · [用户故事板](design/presentation/motes-and-coordination.md#伙伴从哪里来用户故事板与教程-banner) |
| 工作移到别处，哪些身份仍然不变？ | [空间、资源和执行身份](design/behavior/spaces-and-layout.md#统一概念与空间寻址) · [从 Launcher 开始工作](design/behavior/workface-launcher.md) |
| 重开工作台，为什么能读到历史却还不能执行？ | [原 Session 与 Run](design/behavior/session-recovery.md#durable-runtime-健康) · [按需恢复](design/behavior/session-recovery.md#冷启动按需恢复p0-末位) · [持久化与保存确认](design/behavior/persistence.md) |
| 谁在等我，哪件事还需要确认？ | [Focus](design/behavior/focus-context.md) · [Goal 确认与验收](design/behavior/goals.md) · [协作图](design/behavior/collaboration-map.md) |
| 怎样把工作交给已有或新建的 Agent，接手后原会话会怎样？ | [Derive 派生动作](design/behavior/agent-capabilities-and-messaging.md#agent-派生动作) · [Take over 接手](design/behavior/session-recovery.md#接手原会话的工作) · [公共接口](specs/public-capabilities.md) |
| 一条消息从哪里来，是否已经送达？ | [对话与来源](design/behavior/conversation-mode.md) · [输入、草稿与邮箱](design/behavior/conversation-input.md) · [Agent 间协作](design/behavior/a2a-collaboration.md) |
| 怎样保存调研结果和可复用的工作？ | [Survey 与 Recall](design/behavior/knowledge-workflows.md) · [多人协作编辑 Note](design/behavior/knowledge-workflows.md#note-中-agent-与人的协同编辑) · [托管 Capsule 页面](design/behavior/local-page-hosting.md) |

## 架构与调用链

从[系统职责图](architecture/system-ownership.md)确认事实由谁持有，再沿对应的读取、写入或恢复路径找源码。[仓库结构](../README.zh-CN.md#仓库结构)列出了各个包及其入口。

| 要追踪的路径 | 当前机制 | 相关协议或独立模块 |
| --- | --- | --- |
| 位置、绑定与分屏 | [空间状态与导航](architecture/spatial-state.md) | [Layout](../packages/layout/README.md) |
| Agent 启动、接回与恢复 | [Session 恢复](architecture/agent-session-recovery.md) · [Hook 的作用与隔离](design/behavior/agent-hooks.md) | [Core 的 Runtime 边界](../packages/core/README.md#runtime-边界) |
| 终端输入、显示与回放 | [字节与 Attachment](architecture/terminal-runtime.md) · [键盘、复制和输入法](architecture/terminal-interaction-layers.md) · [颜色与外观](architecture/terminal-appearance.md) | [终端语义](../packages/terminal-semantics/README.md) |
| 读对话与发消息 | [对话总览](architecture/conversation.md) · [Desktop 阅读](architecture/conversation.md#desktop-阅读链) · [输入与邮箱](architecture/conversation.md#输入与-mailbox) | [记录、分页与覆盖](specs/conversation-protocol.md) · [共享 UI](../packages/client-ui/README.md) |
| 内置指令、信封与链接 | [AMUX 模板与编译](architecture/amux-protocols.md) | [信封和对象链接格式](specs/amux-protocol.md) |
| 外部聊天与交付 | [身份连接器与上下文总览](architecture/context/README.md) · [发布链路](architecture/conversation.md#connector-publication) · [连接器的消费与验证](architecture/conversation.md#连接器的消费与验证) | [Connection 协议](specs/connection-protocol.md) · [连接器包](../packages/connectors/README.md) |
| 目标与定时执行 | [Automation 宿主接入](architecture/system-ownership.md#automation) | [Demand](../packages/demand/README.md) · [Cadence](../packages/cadence/README.md) |
| 文件、Git 与笔记 | [文件操作和工作树](architecture/files-and-git.md) · [Git 阅读界面](../apps/desktop/src/renderer/src/features/git/README.md) · [Note 保存与对账](architecture/note-editing.md) | [Note 格式与存储](specs/note-markdown.md) · [卡片格式样本](design/recall-card-format-review.md) |
| 浏览器、窗口与系统能力 | [弹层与原生网页](architecture/ui-layering.md) · [原生 Desktop](architecture/native-desktop.md) | [展示 ABI](specs/browser-presentation-abi.md) · [媒体资源合同](specs/browser-presentation-resource-contract.md) |
| 跨设备路由与断连 | [跨设备执行](architecture/cross-device-execution.md) | [Mesh 组成员](specs/mesh-group-membership.md) · [手机 Relay](design/behavior/public-control.md#手机版-relay-连接) |
| 性能故障与证据 | [CPU、内存与卡顿](architecture/performance-diagnostics.md) | [诊断设计](design/diagnostic-evidence.md) · [诊断协议](specs/diagnostic-evidence-protocol.md) |
| 应用更新与回切 | [Desktop 更新机制](architecture/desktop-updates.md) | [macOS 打包与安装](guides/macos-packaging.md) |

## 按改动定位规则

### 开发与接入

| 任务 | 操作指南与约束 |
| --- | --- |
| 扩展已有功能或增加公共操作 | [公共能力贡献约定](guides/public-capability-contributions.md) · [新增拦截前的四个问题](../RED-LINES.md#写拦截前回答四个问题) |
| 选择委派对象或打开位置 | [空间寻址与委派](../packages/core/guides/shared/spatial.md#delegation-and-opening-playbook-advisory) |
| 接入 Agent CLI，排查 Provider 故障 | [结构化 Provider](guides/provider-acp.md) · [Codex 原生错误](guides/codex-provider-errors.md) |
| 接入外部聊天，核对机器人或频道权限 | [渠道与成员](design/behavior/conversation-channels.md#群入口与成员访问) · [连接身份和凭据](specs/connection-protocol.md#凭据) · [Slack 频道](guides/slack-channel.md) · [飞书与 Lark 第三方连接器](guides/feishu-connectors.md) |
| 查看或新增设置 | [设置目录与 CLI 范围](settings-catalog.md) · [模块贡献约定](settings-module-contributions.md) |
| 管理远程主机与网络 | [Mesh 接入](design/behavior/mesh.md) · [拓扑呈现](design/presentation/settings-and-observation.md#mesh-网络工作面) · [远程管理](design/behavior/remote-management.md) · [网络观察](guides/remote-network-observation.md) · [应用授权同步](guides/remote-application-access.md) |
| 让 Agent 和工具分端运行 | [操作步骤](../packages/core/guides/actions/remote-execution.md) · [执行工作台](design/behavior/remote-management.md#独立-remote-execution-工作台) · [适配范围](../packages/core/README.md#agent-与工具分端执行) |
| 调整桌面编辑与系统操作 | [文件与 Git](design/behavior/files-and-git.md) · [原生能力](design/behavior/native-desktop.md) · [截图与录制](design/behavior/capture-and-recording.md) · [选区](design/presentation/capture-and-recording.md#系统截图选区) · [标记](design/presentation/browser-workface.md#browser-任务工具与证据的紧凑呈现) |
| 调整共享界面和品牌素材 | [弹层与层级](design/presentation/shared-rules.md#弹层作用域与层级) · [语义图标](guides/semantic-icons.md) · [品牌架构](design/presentation/brand-identity.md) · [素材维护](guides/brand-assets.md) · [Mote 头像](specs/mote-avatar-series.md) |
| 改手机界面或排查端间差异 | [手机版行为](design/behavior/mobile-client.md) · [界面与动效](design/presentation/mobile-client.md) · [Mobile 对齐索引](design/agentmux-mobile-alignment.md) |
| 接入统一的诊断查询 | [模块接入指南](guides/diagnostic-evidence-integration.md) |

### 验收与维护

| 要作的判断 | 查哪一处 |
| --- | --- |
| 知识是否提高首交质量、减少重复纠正 | [Topic、Mote 与 Dreaming 的知识成长评测](testing/mote-knowledge-reuse.md) |
| 任务通过了吗 | [可区分正反结果的场景](testing/product-behavior-validation.md#枚举有区分力的场景) · [变异与实际调用](testing/strategy.md#任务验收与假绿防护) |
| 成本随什么增长 | [定向成本](testing/strategy.md#定向成本测试) · [模块门禁](testing/strategy.md#模块质量门禁) · [Runtime Benchmark](benchmarks/agentmux-daemon-cutover.md) |
| 重启后恢复了什么 | [真实 Codex 的覆盖范围](guides/real-codex-private-lifecycle-test.md#覆盖什么) · [输入工作面重启](guides/composer-workface-restart.md) · [原身份恢复](testing/strategy.md#真实重启与恢复) |
| 交付证据是否足够 | [原生层验证](testing/native-desktop.md) · [独立看图评审](guides/agent-visual-e2e-review.md) · [打包时复用哪些结果](guides/macos-packaging.md#必要核对与触发式补查) |

增删文档先定[事实归属](guides/document-truth-and-maintenance.md#每份文档只回答一类问题)，再查[是否值得新增](guides/document-truth-and-maintenance.md#技术文档的防膨胀规则)及[怎么验收](guides/document-truth-and-maintenance.md#完成一次文档修改)。历史故障按[事故指南](guides/incident-writing.md)记录。第三方代码来源见[项目声明](../THIRD_PARTY_NOTICES.md)。

## 当前事实从哪里读取

| 要核实的事实 | 可核对的来源 |
| --- | --- |
| 版本、平台与依赖 | 各包 `package.json`、[工作区清单](../pnpm-workspace.yaml)和[锁文件](../pnpm-lock.yaml) |
| 随包 ctxmux 的源码、协议、SDK 与二进制 | [macOS 清单](../packages/core/vendor/ctxmux/darwin-arm64/manifest.json) · [Linux 清单](../packages/core/vendor/ctxmux/linux-x64/manifest.json)。当前服务实例的身份另从运行中的 Runtime 查询。 |
| 用户能否使用某项能力 | 查源码和真实调用方确认接线。再分别核对[安装候选、实际加载的界面与服务](design/behavior/session-recovery.md#更新时的-runtime-与工作面保全)和目标主机授权。仅有随包清单不能说明当前服务已切换。 |
| 交付与验收 | `feature-tracker.sh` 读取本机任务和验收条件。提交看 Git，验证看绑定候选、场景、命令和范围的原始回执。 |

## 历史与本机过程资料

按症状查历史案例。每篇只解释当时的现场、证据与改进，今天遇到相似症状仍要核对当前实例。

| 症状 | 案例 |
| --- | --- |
| 会话或输入无法继续 | [磁盘有空间却无法恢复](casestudy/all-sessions-unrecoverable-with-disk-space.md) · [健康 Agent 拒收新消息](casestudy/prompt-refused-after-readiness-consumed.md) · [首条输入卡住](casestudy/new-agent-terminal-exits-before-first-input.md) · [恢复后只能移到草稿](casestudy/same-session-pending-message-forced-to-draft.md) |
| 阅读和状态异常 | [终端重开后卡住](casestudy/terminals-stuck-after-reopen.md) · [终端丢色](casestudy/terminal-colors-lost-after-resume.md) · [状态与名称漂移](casestudy/working-agents-idle-and-names-reset.md) · [长对话首屏过重](casestudy/conversation-tiered-reading.md) |
| 页面或服务不可用 | [浏览器黑屏](casestudy/browser-presentation-readiness-and-document-identity.md) · [RPC 正常突发被拒](casestudy/rpc-disconnects-during-normal-bursts.md) · [合法观测被拒](casestudy/performance-valid-observations-rejected.md) |
| 安装或更新后异常 | [无法启动](casestudy/packaged-app-could-not-start.md) · [Renderer 黑屏](casestudy/packaged-renderer-duplicate-react-black-screen.md) · [截图与复制失效](casestudy/screenshots-and-copy-fail-after-app-update.md) · [飞书消息没有回复](casestudy/feishu-silent-after-host-update.md) · [误开旧包](casestudy/stale-package-feature-disappearance.md) |
| 仓库维护改变行为 | [清理历史时改坏引用和候选代码](casestudy/history-hygiene-changes-semantics.md) |

调研、计划、评审和原始测量留在本机。目录、暂存内容保全与清理见[过程资料边界](process-directories.md)。

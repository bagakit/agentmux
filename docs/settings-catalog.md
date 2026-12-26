# 设置目录

本文回答「有哪些设置、在哪里修改、CLI 能做到什么、继续开发该找谁」。目录按产品当前的设置分组组织，组的顺序由 [`SETTINGS_GROUPS`](../apps/desktop/src/renderer/src/components/settings/settings-catalog.ts) 决定；具体行为归[设置行为合同](design/behavior/settings-and-observation.md#设置页的信息架构)，视觉归[设置呈现合同](design/presentation/settings-and-observation.md#settings-控制工作面)，默认值和合法范围由字段源码及公开查询持有。

Settings 的 Overview 是导航和已保存摘要，不另存配置。各组内的页面、侧栏、搜索、窄窗菜单与 Overview 都来自唯一 [Renderer 模块目录](../apps/desktop/src/renderer/src/components/settings/settings-modules.ts)；下面同时区分全局偏好、资源编辑、对象管理入口和只读信息。本文描述源码能力，不证明已安装版本包含它们。

## 查询与修改

CLI 先发现实际支持的键，再按精确键修改：

```sh
amux settings inspect
amux settings inspect notes
amux settings inspect continuity
amux settings set continuity.activeRecovery manual
amux settings inspect goals.defaultView
amux settings set goals.defaultView board
```

`settings inspect` 返回字段的当前有效值、默认值及适用的合法值，结果保持 `partial: true`：它是已声明的 scalar 与独立 owner 设置目录，不是整个 AppConfig 导出，也不包括全部资源或权限操作。下面的查询命令定位每个领域；可写键、默认值、枚举和范围以实际查询回执及原 Main 模块为准，本文不另维护字段清单。查询前缀由 [Main 组合目录](../apps/desktop/src/main/settings/setting-catalog.ts) 声明的精确键及父前缀派生，经 [Main dispatcher](../apps/desktop/src/main/settings-control.ts) 选择；页面名称不能自动当作 CLI target，例如 Space → Project 的密度键是 `projectRailDensity`，Prompts 使用资源命令。

AppConfig 偏好的 GUI 与 CLI 写入都经过唯一 [Main ConfigOwner](../apps/desktop/src/main/config-owner.ts)，字段类型在 [AppConfig](../apps/desktop/src/shared/contracts.ts)，持久化校验在 [ConfigStore](../apps/desktop/src/main/config-store.ts)。像 `notes.directory` 这样的独立 owner 条目仍由原领域事务保存，不能当作 ConfigOwner 的任意路径写入。目录读取失败时，宽范围查询保留其它条目并给出具名 issue，精确查询保留原失败；未知不代签目录变更成功。配置键及保存适配的源码入口见各表。资源命令的准确参数与结果查[公共能力来源导航](specs/public-capabilities.md)、实际 `--help` 和 [CLI 命令树](../packages/core/src/agentmux-cli-commands.ts)。

## Preferences

| 页面 | 可修改的内容或其他能力 | CLI 范围 | 字段与编辑入口 |
| --- | --- | --- | --- |
| General | 路径显示和复制使用绝对路径还是家目录缩写；查看本机数据、系统 SSH 与运行版本。崩溃日志按钮为诊断动作。Agent 可用性检查在后台继续，不作为工作面加载门禁。 | `amux settings inspect copyPathsAsAbsolute`；`amux system crash-log inspect`、`amux system crash-log reveal` 为诊断动作。 | [UI](../apps/desktop/src/renderer/src/components/settings/modules/general.tsx)、[Main](../apps/desktop/src/main/settings/modules/general.ts) |
| Appearance | 五款 App 品牌图标、App 主题身份与明暗、终端主题与字号、Source/Diff 编辑字号及继承选项；Notes 正文另设。 | `amux settings inspect appearance`。 | [UI](../apps/desktop/src/renderer/src/components/settings/modules/appearance.tsx)、[Main](../apps/desktop/src/main/settings/modules/appearance.ts) |
| Notifications | 通知模式和声音。 | `amux settings inspect notifications`。 | [UI](../apps/desktop/src/renderer/src/components/settings/modules/notifications.tsx)、[模式解析](../apps/desktop/src/shared/notification-presentation.ts)、[Main](../apps/desktop/src/main/settings/modules/notifications.ts) |
| Keyboard shortcuts | 查看快捷键、平台键位、命令和作用范围；当前只读。 | 没有自定义键位 setter。 | [UI](../apps/desktop/src/renderer/src/components/settings/modules/keyboard-shortcuts.tsx)、[快捷键注册表](../apps/desktop/src/renderer/src/lib/shortcut-registry.ts) |
| Diagnostics & recovery | 查看本机工作面恢复入口与 Agent 签名密钥。调整本机恢复点保留窗口，移除恢复点前先查看影响并确认。 | `amux storage retention inspect`、`amux storage retention preview --keep N` 和 `amux storage retention apply --keep N --confirm-plan SHA256`。 | [UI](../apps/desktop/src/renderer/src/components/settings/modules/diagnostics-recovery.tsx)、[恢复点保留合同](design/behavior/persistence.md#备份与正式还原) |

### Appearance 的主题资源与观察

以下是 Appearance 复用的公开资源与观察能力，不是独立导航分区。

| 页面 | 可修改内容与只读事实 | CLI 范围 | 保存与事实 owner |
| --- | --- | --- | --- |
| Themes（Appearance） | 内置只读目录与完整自定义主题；坏记录保留并具名诊断，内置编辑另存副本。 | `amux settings themes ls`、`amux settings themes inspect`、`amux settings themes create`、`amux settings themes update`、`amux settings themes delete`。选择沿 `amux settings set appearance.themeId <ID>`。create/update 接受同 ID 完整主题文件或原 value；inspect 的 document 可由 `amux settings themes inspect <ID> --output FILE` 原子新建文件（不覆盖现有文件）。update 的 expected 为完整原值或同 ID 原文档；delete 的 expected 可为坏记录的原始 JSON，活动主题删除原子回默认。 | [共享 schema](../packages/client-ui/src/theme/schema.ts)、[目录](../packages/client-ui/src/theme/catalog.ts)、[资源 owner](../apps/desktop/src/main/settings-themes-control.ts)、[配置写入边界](../apps/desktop/src/main/theme-config.ts) |
| Appearance observation | 已提交的 App 品牌图标、当前主题、明暗选择、显式终端配色与具名诊断的即时只读投影；手机使用本地系统明暗。 | `amux settings appearance watch` / `settings.appearance.watch` 沿现公开 stream 返回 initial 与有序 snapshot。取消只释放读者；断线保留最后已确认主题，重连重新取 initial。 | [通用 stream 合同](../packages/core/src/public-rpc-settings-observation.ts)、[原 Host owner 投影](../apps/host/src/theme-observation.ts)、[Mobile 消费](../apps/mobile/src/appearance/useHostAppearance.ts) |

## User Interface

### Messages

| 页面 | 可修改内容与管理动作 | CLI 范围 | 原 owner |
| --- | --- | --- | --- |
| User Input | 新挂载的 Message Tool 初始一行／两行，默认一行。Pasted text 中的 Collapse long pastes 默认开启，关闭后会话和新建输入框下次粘贴长文时直接展开，手动开合仍可用。快捷输入可分别配置 commands（默认 `/`）、skills（默认 `$`）、Agents／files（默认 `@`）前缀和 prompt keyword 候选。空前缀关闭该快捷输入但保留工具按钮；前缀互不相同且不互为前缀。发送、steer、换行、历史和候选键盘操作沿只读手册。 | `amux settings inspect messageToolInitialLayout`、`amux settings inspect messageToolCollapseLongPastes`（boolean，默认 `true`，用 `amux settings set messageToolCollapseLongPastes false` 关闭）、`amux settings inspect messageToolCompletion`；快捷输入的前缀与组合校验由原 Main 模块持有。按键沿原 `help.shortcuts`，无自定义键位 setter。 | [UI](../apps/desktop/src/renderer/src/components/settings/modules/message-tool.tsx)、[共享按键声明](../packages/client-ui/src/lib/composer-keyboard.ts)、[Main 原字段](../apps/desktop/src/main/settings/modules/general.ts) |
| Conversation | 四档阅读详情和发送记录偏好提供随草稿变化的示意，在本页统一明确保存。发送记录默认显示，确认后可保持、弱化或隐藏，默认弱化一行；未知发送偏好按默认读取并保留原 JSON。User Input、Appearance 沿原共享偏好分区，Keyboard shortcuts 与 amux Protocols 是只读参考。Show Activity／Show Terminal 仍作用于准确 Session。 | `amux settings inspect appearance.conversationDetailLevel`；`amux settings inspect appearance.conversationShowSendReceipts`（boolean，默认 `true`）；`amux settings inspect appearance.conversationConfirmedSendReceipt`（`keep` / `compact` / `hide`，默认 `compact`）；三者沿原 `settings set` 写入。逐会话显示切换仍沿 `amux agent view`，不新增 Conversation RPC／CLI。 | [UI](../apps/desktop/src/renderer/src/components/settings/modules/conversation.tsx)、[详情与发送记录](design/behavior/conversation-mode.md#对话详情分级)、[共享发送读取规则](../packages/client-ui/src/lib/conversation-send-receipts.ts)、[Main](../apps/desktop/src/main/settings/modules/appearance.ts)、[Host watch](../apps/host/src/theme-observation.ts) |
| Prompts | 名称、正文、关键字、Provider 绑定、状态可用范围与快捷回复图标；引用继续指向同一条保存的 Prompt。 | `amux settings prompts ls`、`amux settings prompts inspect`、`amux settings prompts create`、`amux settings prompts update`、`amux settings prompts delete`；inspect 可用精确 ID 或 `--keyword`。 | [UI](../apps/desktop/src/renderer/src/components/settings/modules/prompts.tsx)、[ComposerShortcut 字段](../apps/desktop/src/shared/contracts.ts)、[资源 owner](../apps/desktop/src/main/settings-resources-control.ts)、[Prompt 合同](design/behavior/settings-and-observation.md#设置页的信息架构) |

这三项配置各自独立。Prompt 仍是同一可复用资源库；Goals、快捷回复及状态动作保留原 ID 引用，分组不建立新库。全局 Keyboard shortcuts 也显示同源 Message Tool 按键；Notifications 保留在 Preferences。协议参考独立于设置，见下文[《Documentation》](#documentation)。

### Capsule

Page Hosting、Runtime & Isolation 和 Page Library 分别定位同一页的服务、运行默认值与页面库。打开这些入口不会启动服务。

| 页面 | 可修改的内容或其他能力 | CLI 范围 | 字段与编辑入口 |
| --- | --- | --- | --- |
| Capsule | 独立服务状态与明确启停、新建默认、受管根及页面目录；导入静态／构建／SPA 内容，打开同一 Browser、复制对象链接与修改准确页面。停服务保留内容和草稿；更改默认或新建根不迁移旧页或改其权限。 | 同一 Core 的 `amux capsule runtime inspect`、`amux capsule runtime start`、`amux capsule runtime stop`、`amux capsule config inspect`、`amux capsule config update` 及原页面／操作命令；不新增 AppConfig scalar。 | [设置模块](../apps/desktop/src/renderer/src/components/settings/modules/capsule.tsx)、[服务管理](../apps/desktop/src/renderer/src/components/settings/CapsuleRuntimeSettings.tsx)、[页面编辑](../apps/desktop/src/renderer/src/components/settings/CapsuleSettingsPane.tsx)、[领域合同](design/behavior/local-page-hosting.md#settings-与页面级配置) |

### Toolkit

在 [Toolkit](design/behavior/settings-and-observation.md#toolkit-与官方-performance-工具) 中直接选择 Performance、Mobile shortcut、Agent observation、[Automation](#automation) 或 Custom。底栏工具的 Configure 打开相应页面。

| 页面或 Custom 工具 | 可修改内容 | CLI 范围 | 字段与执行 owner |
| --- | --- | --- | --- |
| Performance | 状态栏显示开关、样式、各资源指标开关与网卡选择；资源结果为只读观测，官方脚本不可编辑。 | `amux settings inspect toolkit.performance`；`amux system metrics get`、`amux system metrics watch` 提供原观测事实，`toolkit` 提供工具读取与操作。 | [UI](../apps/desktop/src/renderer/src/components/settings/BuiltinPerformanceSettings.tsx)、[偏好字段](../apps/desktop/src/shared/toolkit-preferences.ts)、[Main scalar](../apps/desktop/src/main/settings/modules/toolkit.ts)、[执行 owner](../apps/desktop/src/main/toolkit-owner.ts) |
| Mobile shortcut | 状态栏显示开关、样式与连接设备数；隐藏工具保留设备接入。官方脚本只读，设备管理转到 [Mobile](#mobile)。 | `amux settings inspect toolkit.mobileConnection`；设备操作见 [Mobile](#mobile)。 | [UI](../apps/desktop/src/renderer/src/components/settings/BuiltinMobileConnectionSettings.tsx)、[偏好字段](../apps/desktop/src/shared/toolkit-preferences.ts)、[Main scalar](../apps/desktop/src/main/settings/modules/toolkit.ts) |
| Agent observation | 状态栏开关、观察范围与单会话指标。默认覆盖本机全部受支持来源。见[底栏指标](design/behavior/settings-and-observation.md#toolkit-底栏指标)。 | `amux settings inspect toolkit.agentObservation` 查看 `enabled`、`scope` 与 `sessionMetric`。用 `amux toolkit inspect builtin:agent-observation` 看整机，用 `amux agent history --source native --kind model-usage --host ID --session ID` 看单会话。 | [工具](../apps/desktop/src/renderer/src/components/toolkit/AgentObservationToolkit.tsx)、[Main scalar](../apps/desktop/src/main/settings/modules/toolkit.ts) |
| 自定义 inline 工具 | 名称、图标、显示开关、样式与脚本指标、固定执行目录、主脚本及参数、动作按钮名称/脚本/参数；工具结果不作为偏好保存。 | `amux toolkit ls`、`amux toolkit inspect`、`amux toolkit create`、`amux toolkit update`、`amux toolkit delete`、`amux toolkit script`、`amux toolkit run`、`amux toolkit stop`、`amux toolkit action`、`amux toolkit watch`；资源写入支持各自的 expected 合同，不能用 scalar 任意路径修改。 | [工具编辑器](../apps/desktop/src/renderer/src/components/settings/ToolkitToolEditor.tsx)、[公共 Toolkit 类型](../packages/core/src/toolkit.ts)、[自定义执行 owner](../apps/desktop/src/main/toolkit-custom-owner.ts) |
| 自定义本地扩展包 | 安装本地包目录，配置启用、显示样式、脚本指标、固定执行目录与参数；名称、图标、脚本和动作由可编辑的包文件提供。 | `amux toolkit install <ID> --path <DIRECTORY>`，以及原 Toolkit 查询、更新和执行命令；不是一次性复制脚本。 | [包编辑器](../apps/desktop/src/renderer/src/components/settings/ToolkitPackageEditor.tsx)、[包读取](../apps/desktop/src/main/toolkit-package.ts)、[本地扩展包合同](design/behavior/settings-and-observation.md#toolkit-本地扩展包) |

[底栏工具的设置模块](../apps/desktop/src/renderer/src/components/settings/modules/toolkit.tsx)分别注册三个内置工具与 Custom。Auth 用量工具属于可编辑的本地用户包，业务逻辑在包文件中（用法见[包说明](../apps/desktop/resources/toolkit/auth/README.md)）；AgentMux 提供通用加载、配置、执行与结果能力，不把特定账户业务实现为固定设置。官方工具与自定义工具的边界见[Toolkit 行为合同](design/behavior/settings-and-observation.md#toolkit-与官方-performance-工具)。

#### Automation

[分组与保存范围](design/behavior/settings-and-observation.md#automation-设置分组)由[同一个模块目录](../apps/desktop/src/renderer/src/components/settings/modules/automation.tsx)提供给设置导航和搜索。原 `automation` 直达 Schedules，原 `inapp-conversation` 直达 Messages 的 Conversation。每页只保存所编辑的字段。

| 页面 | 可修改内容与管理动作 | CLI 范围 | 原 owner |
| --- | --- | --- | --- |
| Schedules | 新安排的默认时区。空值随系统时区。具体安排在 Agent 的 Progress 或 Mote 的 Calendar 管理。新建 Mote 安排时可以选专属 Thread、与其他自动化共用 Thread 或每次新建。 | `amux settings inspect automation`、`amux schedule --skill` | [默认与校验](../apps/desktop/src/shared/automation-preferences.ts)、[Host 调度](../apps/host/src/automation-owner.ts) |
| Hooks | 按 Mote 和已授权会话分别设置[仅记入日历](design/behavior/motes-and-coordination.md#mote-安排日历)和自动执行。群消息、群中原生 @ 本人和收到私聊可单独启停，分别配置提示词、静默时间、最长等待和共享或专属 Thread。允许 Main 管理的权限独立，关闭会暂停由 Main 管理的规则。 | 本机用户使用 `amux automation hooks`、`amux automation hook`、`amux automation history`，参数见[命令手册](../packages/core/guides/modules/automation.md)。 | [事件规则与记录](../apps/host/src/automation-hooks.ts)、[设置页](../apps/desktop/src/renderer/src/components/settings/automation/AutomationHooksPane.tsx) |
| Continuous Progress | 持续推进新任务的默认周期和 Prompt。 | `amux settings inspect automation`，时长用毫秒。 | [Main](../apps/desktop/src/main/settings/modules/automation.ts)、[默认值编辑](../apps/desktop/src/renderer/src/components/settings/automation/TaskDefaults.tsx) |
| Continuation | 恢复后续行与 Provider 不支持中断识别时的 active 兜底。 | `amux settings inspect continuity.continuationEnabled`、`amux settings inspect continuity.activeInterruptionFallback` | [续行](../apps/desktop/src/renderer/src/components/settings/ContinuationSettingsPane.tsx)、[恢复政策](../packages/core/src/agent-session-recovery.ts) |
| Check-in | 新安排的 quiet follow-up 默认策略。Quiet hours 与 Follow-up limits 分组显示，沿用同一份草稿和安排时区。 | `amux settings inspect automation` | [默认与校验](../apps/desktop/src/shared/automation-preferences.ts)、[Core quiet policy](../packages/core/src/agent-schedule.ts) |

### Mobile

| 页面 | 可修改的内容或其他能力 | CLI 范围 | 字段与编辑入口 |
| --- | --- | --- | --- |
| Mobile Connection | 原手机／浏览器连接链接、设备身份、活动与撤销。接入权限不限于聊天；移动端通信与展示复用共同对话语义。 | `amux device ls`、`amux device link`、`amux device revoke`；已认证设备沿 `amux device hello` 命名自身。 | [原设备页](../apps/desktop/src/renderer/src/components/settings/DeviceManagementSettings.tsx)、[公共设备合同](../packages/core/src/public-rpc-device.ts)、[Desktop 接线](../apps/desktop/src/main/device-management-ipc.ts)、[原 Host Authority](design/behavior/public-control.md#手机版-relay-连接) |

## Agent

<a id="agents"></a>

Runtime 中的 Providers 展示能力与可用性，Executors 管理执行配置。Communication 下的 A2A 只配置系统提醒。H2A 与 Mailbox 在同页说明如何从 Agent 输入区查看投递与收件记录。

| 页面 | 可修改内容与只读事实 | CLI 范围 | 保存与事实 owner |
| --- | --- | --- | --- |
| Runtime | Executor 名称、基础命令、参数、环境变量、AgentMux guide、头像颜色和徽标。全局模板与 Host 注册均可设置[启动配置、轮转策略和自动回退](design/behavior/settings-and-observation.md#executor-launch-profiles)。单项移除在启动配置行的 `…` 菜单中，提交前可撤销。整项删除与 Host 注销分别确认。创建时选定的 Provider 与 Executor 身份不可修改。Provider 能力、命令可用性和 Host 分配摘要只读。 | `amux settings executors ls`、`amux settings executors inspect`、`amux settings executors create`、`amux settings executors update`、`amux settings executors delete` 管理全局模板。更新时整体替换提交的 `args`、`env` 或 `rotation`。`amux settings executors refresh` 在指定 Host 检查模板基础命令。`amux settings executors discover` 读取执行 Host 生效的注册项、模板或 Provider 默认项及可用的分配摘要。`amux settings executors register` 在该 Host 保存完整显式配置。 | [UI](../apps/desktop/src/renderer/src/components/settings/modules/agents.tsx)、[Core Executor 类型](../packages/core/src/types.ts)、[Desktop 头像字段](../apps/desktop/src/shared/contracts.ts)、[资源 owner](../apps/desktop/src/main/settings-resources-control.ts)、[可用性刷新](../apps/desktop/src/main/settings-executor-refresh-control.ts) |
| Access & Permissions | 分别开关本机 Agent 的 Human Context 定位、翻页和截图。独立管理浏览器截图、脚本、各 Profile、跨 Host 消息方向和创建来源。另可从已有来源选择，或验证账号后浏览会话。新授权默认暂停接收，可同时开启。按伙伴、账号和会话授权元数据、文本预览或完整内容，可限定本地历史范围。核对原消息与目的地，分别允许披露、批准单条代发或查询回执。撤销原关系和未用批准。 | [页面权限](specs/public-capabilities.md#页面授权与阅读操作) `amux settings inspect humanContext.agentPage`、`amux settings inspect browser`、`amux settings hosts message-trusted-sources`、`amux settings hosts trust-message-source`、`amux context subscribe`、`amux context revoke`、`amux context events`、`amux context read`、`amux context disclose`、`amux context approve`、`amux context inspect` | [设置](../apps/desktop/src/renderer/src/components/settings/context/ContextSettings.tsx)、[授权与回执](../apps/host/src/context/amux/index.ts) |
| Session recovery | 原会话恢复时机、等待、自动恢复时间窗、确证退出后 resume、同操作复查与失败重试。恢复后的续行独立归 Automation；两页仍使用原 continuity 政策，各自保存所编辑字段。 | `amux settings inspect continuity`，本页编辑恢复政策；恢复后的续行归 Automation。时长键使用毫秒，GUI 使用秒并支持毫秒精度。 | [UI](../apps/desktop/src/renderer/src/components/settings/modules/continuity.tsx)、[Core 政策与默认](../packages/core/src/agent-session-recovery/continuity-contract.ts)、[Main](../apps/desktop/src/main/settings/modules/continuity.ts)、[行为](design/behavior/settings-and-observation.md#会话连续性设置) |
| Communication → A2A | 后台收件 Agent 的新来信面向用户的系统提醒：跟随全局、静默、提示。提示在全局关闭时使用默认时长；声音始终沿全局 Notifications。不改 Agent 的入箱、空闲引用通知或主动取信，不以提醒代签已读。 | `amux settings inspect a2a`。真实来信事实沿同一 Core journal 与 `runtime.events` 观察，投递和通知回执不重复弹窗，初始与断线补读不回放旧信。 | [UI](../apps/desktop/src/renderer/src/components/settings/modules/a2a.tsx)、[默认与解析](../apps/desktop/src/shared/a2a-preferences.ts)、[Main](../apps/desktop/src/main/settings/modules/a2a.ts) |
| Derived actions | [支持矩阵](design/presentation/settings-and-observation.md#derived-actions-库与编辑工作面)列出官方动作、预设和用户动作，编辑时反映当前草稿。Focus presets 可查看原指令并另存为用户动作。官方 Take over、Fork、Pass on experience 定义只读，显隐不影响恢复入口。支持交接的动作可设置默认选项。用户动作保存名称、起点、适用来源数与指令。读取上下文的动作还可约束 Executor，设置新建时的默认值和直接启动偏好。缺席不回写，显式空列表保持为空。 | `amux settings derived-actions ls` 先列全部官方动作（含 `hidden` 标记、适用的交接选项和默认值），再按保存顺序列用户动作。`amux settings derived-actions inspect ID` 查其中一项。查询不含预设和未保存草稿。`amux settings derived-actions create`、`amux settings derived-actions update`、`amux settings derived-actions delete` 管理用户动作。官方 ID 仅允许用 `update` 修改 `hidden` 及该动作支持的 `handoffDefaults`。设置本身不执行交接。 | [UI](../apps/desktop/src/renderer/src/components/settings/modules/derived-actions.tsx)、[Core 目录与组合](../packages/core/src/agent-derived-actions.ts)、[查询](../apps/host/src/settings-resource-read.ts)、[写入](../apps/desktop/src/main/settings-derived-actions-control.ts)、[行为](design/behavior/agent-capabilities-and-messaging.md#agent-派生动作) |

## Organization

### Human

| 页面 | 可修改的内容与管理入口 | CLI 范围 | 原 owner |
| --- | --- | --- | --- |
| About Me | 本人称呼、头像、协作背景；是否分享给新 Agent。头像为界面资料，分享开关不代表访问隔离。 | `amux settings inspect profile`。 | [UI](../apps/desktop/src/renderer/src/components/settings/modules/profile.tsx)、[字段](../apps/host/src/context/human/profile.ts)、[Main](../apps/desktop/src/main/settings/modules/profile.ts) |
| Human Context → Sources | 就地选择、连接或更新个人账号。按名称或 ID 筛选已加载的会话，可继续加载或手填 ID。本人按账号和会话管理采集开关与保留方式。按页采集、补采日期范围、续页、恢复或停止补采。筛选本地历史并点读一条记录。无需 Mote。 | `amux context discover`、`amux context sources`、`amux context source`、`amux context collect`、`amux context history`、`amux context item`。[用法](../packages/core/guides/modules/context.md#manage-personal-sources-as-the-local-user) | [设置](../apps/desktop/src/renderer/src/components/settings/context/HumanSourcesPane.tsx)、[个人采集](../apps/host/src/context/human/index.ts) |
| Human Context → Sharing Overview | 按来源查看各 Mote 的授权、订阅接收、采集与留存、唤醒规则及最近执行。可暂停、恢复或撤销单项授权，定位原 Home 的订阅、规则和权限。 | `amux context sharing`、`amux context delivery`、`amux context revoke` | [总览](../apps/desktop/src/renderer/src/components/settings/context/ContextSharingPane.tsx) |

### Mote

| 页面 | 内容与作用范围 | CLI 范围 | 原 owner |
| --- | --- | --- | --- |
| Motes | 全局目录视图与头像尺寸。打开准确 Mote 管理其名称、头像、角色、Profile 与 SOUL。 | `amux settings inspect moteDirectoryView`、`amux settings inspect moteDirectoryAvatarSize` 查询全局目录偏好。具体 Mote 的内容沿原对象管理。 | [设置入口](../apps/desktop/src/renderer/src/components/settings/modules/mote.tsx)、[Main scalar](../apps/desktop/src/main/settings/modules/general.ts)、[Mote 身份与协作合同](design/behavior/motes-and-coordination.md) |
| Threads | 内部、Club、外部与 Handson 的创建方式和原关系。每种类型可以直接打开当前 Mote 的主对话设置、Club、外部交互或 Handson。 | 原 Mote 主角色、外部连接、Club 与工作 Thread 各自的公共入口管理对应配置和关系。 | [设置入口](../apps/desktop/src/renderer/src/components/settings/modules/mote-threads.tsx)、[Thread 类型与设置](design/behavior/motes-and-coordination.md#thread-类型与设置) |
| Promotion | 允许新的 Topic 晋升与 Agent Promotion。Topic 路径可打开原目录。路径及已受理请求的续办见[开关合同](design/behavior/companions-from-work.md#promotion-配置与允许开关)。 | `amux settings inspect promotion.enabled`、`amux settings set promotion.enabled`。对象操作与公开入口见[公共能力](specs/public-capabilities.md)。 | [设置入口](../apps/desktop/src/renderer/src/components/settings/modules/topic.tsx)、[Agent 新晋升准入](../apps/host/src/promotion-policy.ts)、[Topic 晋升](../apps/host/src/topic-promotion.ts) |

#### Agent Context

| 页面 | 可修改的内容与管理入口 | CLI 范围 | 原 owner |
| --- | --- | --- | --- |
| Subscriptions | 逐条开启或暂停接收。暂停后停止该授权的读取、订阅采集与触发，保留已投递工作和其他授权。查看指定 Mote 的授权范围和已阅位置。实时订阅支持按页同步和重开失败的时间窗。仅共享指定历史的订阅不向平台采集。 | `amux context ls`、`amux context delivery`、`amux context sync` | [订阅视图](../apps/desktop/src/renderer/src/components/settings/modules/context.tsx)、[Mote 心跳](../apps/host/src/context/mote/index.ts) |

### Connectors

[两种身份连接器](architecture/context/README.md)按身份再按平台选择。Conversation 位于 [Messages](#messages)，Mobile Connection 位于 User Interface → Mobile。

#### Agent Connectors

从所选 Host 的机器人实例列表打开准确应用，也可以从平台网格进入原接入流程。各平台共享一个身份目录，保留独立的搜索、详情与返回入口。

| 页面 | 可修改的内容与管理入口 | CLI 范围 | 原 owner |
| --- | --- | --- | --- |
| Lark | 整个服务的自动双向收发开关、每个机器人应用的配置与原请求查询；原 Region 与 Agent 更多菜单消费同一 service policy。 | `amux connection service get`、`amux connection service configure --input FILE\|-`、`amux connection service inspect --operation-id ID`；原应用与接入管理沿 `amux connection --help`、`amux connection enrollment --help`。 | [设置模块](../apps/desktop/src/renderer/src/components/settings/modules/lark.tsx)、[总开关](../apps/desktop/src/renderer/src/components/settings/ConnectorServiceControl.tsx)、[原 ConnectionHost](../packages/connectors/src/connection-host.ts)、[服务合同](../packages/core/src/connection-service-contract.ts) |
| Discord | 原安全凭据入口保存 Bot token 的 opaque 引用、准确 Application ID、当前连接检查、平台接入说明与本地 Channel metadata 管理；与其它平台共享原自动同步服务。 | 原 `amux connection ls`、`amux connection inspect`、`amux connection test`、`amux connection service --help` 与 `amux connection metadata --help`；不新增 Discord 业务命令。 | [平台模块](../apps/desktop/src/renderer/src/components/settings/modules/discord.tsx)、[原连接设置](../apps/desktop/src/renderer/src/components/settings/ExternalConnectionsSettings.tsx)、[Channel metadata](../packages/core/src/channel-metadata-contract.ts) |
| Telegram | 打开 Telegram 平台连接面板，使用原连接与凭据管理入口。 | `amux connection --help` 查询当前注册的操作。 | [平台模块](../apps/desktop/src/renderer/src/components/settings/modules/telegram.tsx) |
| Slack | 保存 Bot 和 App 令牌，核对工作区和应用。 | `amux connection --help` | [平台模块](../apps/desktop/src/renderer/src/components/settings/modules/slack.tsx)、[接入说明](guides/slack-channel.md) |

各平台页面及路由从[设置模块目录](../apps/desktop/src/renderer/src/components/settings/settings-modules.ts)读取。产品分组不合并 Session 显示偏好、设备与应用的身份、权限或持久化；公共 `agent.view`、`device.*`、`connection.*`、原操作与配置键保持各自合同。Lark 页的外部自动收发开关不关闭 App 内或手机对话，页内继续准确辨认 Feishu／Lark 平台。

#### Human Connectors

在个人账号列表核验与更新已保存账号，或从平台网格连接新账号。也可以在 Human 下的 Human Context → Sources 或 Agent 下的 Access & Permissions 中就地完成同样的操作。个人令牌只经本机桌面受信入口提交，见[用户身份连接器](architecture/context/connectors/human.md)。

| 页面 | 可修改的内容与管理入口 | CLI 范围 | 原 owner |
| --- | --- | --- | --- |
| Lark CLI | 选择并核验本机配置，按需读取群和单聊。登录与续期由 CLI 管理。 | `amux context connectors`、`amux context accounts`、`amux context account` | [账号编辑](../apps/desktop/src/renderer/src/components/settings/context/AccountEditor.tsx)、[CLI 用户连接器](../packages/connectors/src/human/feishu-cli.ts) |
| Lark OpenAPI | 主动核验本机飞书个人账号，查看适配器能力和[令牌配置](../packages/core/guides/modules/context.md#verify-a-user-account)，转到 Sources。 | `amux context connectors`、`amux context accounts`、`amux context account` | [个人账号](../apps/desktop/src/renderer/src/components/settings/context/HumanConnectors.tsx)、[飞书](../packages/connectors/src/human/feishu.ts) |
| Slack OpenAPI | 主动核验本机工作区与用户，查看只读能力和令牌配置，转到 Sources。 | `amux context connectors`、`amux context accounts`、`amux context account` | [个人账号](../apps/desktop/src/renderer/src/components/settings/context/HumanConnectors.tsx)、[Slack](../packages/connectors/src/human/slack.ts) |

## Attention Operations

| 页面 | 可修改的偏好与管理入口 | CLI 范围 | 字段与原 owner |
| --- | --- | --- | --- |
| Focus | 近期活动窗口、回复摘要、Agent 预览、近期输入、链接打开位置、新固定 Agent 的默认展示类型，个人项目固定顺序、备注、背景色与紧凑偏好，以及 Map 边界、逐级 LOD 与动态效果。当前时间尺、时区、筛选与布局留在 Focus 工作面。Map 的 Icon 形态消费 Executor 图标，大小随最近活动分档；存储表示与范围沿原字段和合同。 | `amux settings inspect focus`、`amux settings inspect focus.projects`；项目偏好沿完整 JSON 数组和原 ConfigOwner 保存，准确字段及恢复边界见[设置手册](../packages/core/guides/modules/settings.md#focus-personal-project-routes)。Map 的级数、各级字段和合法值由当前目录派生，保存语义沿 owning 合同。 | [UI](../apps/desktop/src/renderer/src/components/settings/modules/focus.tsx)、[项目偏好字段](../apps/desktop/src/shared/focus-project-preferences.ts)、[Map 字段](../apps/desktop/src/shared/focus-map-preferences.ts)、[Main 偏好](../apps/desktop/src/main/settings/modules/focus.ts)、[Main Map](../apps/desktop/src/main/settings/modules/focus-map.ts)、[Focus 合同](design/behavior/focus-context.md)、[Map 偏好合同](design/behavior/collaboration-map.md#地图呈现偏好) |
| Survey 浏览 | 首屏设置已保存网页的复用与分组，浏览、探索和来源仍由原工作面管理。 | `amux settings inspect browser.surveyBrowsing`。用 `amux settings set browser.surveyBrowsing.reuseOpenPages true\|false`、`browser.surveyBrowsing.pageGrouping none\|site\|time`、`browser.surveyBrowsing.groupGapMinutes N` 设置。 | [设置入口](../apps/desktop/src/renderer/src/components/settings/modules/survey.tsx)、[Browser 工作面](design/behavior/browser-workface.md) |
| Survey 域名笔记 | 本人或设备选择跨任务维护目标，参见[知识工作流](design/behavior/knowledge-workflows.md#个人-survey-topic-与域名笔记)。 | `amux settings inspect browser.surveySiteNotes`。通过 `amux settings set browser.surveySiteNotes personal` 启用个人 Survey，或指定已有普通 Topic ID。用 `off` 停止维护。 |
| Survey 缩略图 | 展开调整研究缩略图高度、每行上限并预览草稿。 | `amux settings inspect browser.surveyThumbnails`、`amux settings set browser.surveyThumbnails.height N`、`amux settings set browser.surveyThumbnails.maxColumns N`。 | [默认与范围](../apps/desktop/src/shared/survey-thumbnail-layout.ts)、[原配置合并](../apps/desktop/src/shared/config-edit.ts) |
| Survey 起始页 | 标题、副标题、图标、本地／URL 背景图、交互背景、历史显隐与首屏卡片数量。数量只影响首屏，可继续展开原记录。 | `amux settings inspect browser.startPage`。 | [字段](../apps/desktop/src/main/settings/modules/browser.ts) |
| Goals | 新打开工作面的默认列表/看板、已完成目标显隐；常用操作默认折叠；新需求首次让准确提需 Agent 担任 Supervisor（默认开启，保存不开始 Loop）。已打开工作面仍保留自己的临时视图选择。 | `amux settings inspect goals`、`amux settings inspect goalsCommonActions.collapsed`；Goal 内容与执行另走 `goal` 命令。 | [UI](../apps/desktop/src/renderer/src/components/settings/modules/goals.tsx)、[字段](../apps/host/src/goals-preferences.ts)、[Main](../apps/desktop/src/main/settings/modules/goals.ts)、[Goals 合同](design/behavior/goals.md) |
| Recall | 阅读字号、宽度和移动文件的恢复偏好一起保存。笔记库迁移是独立即时操作。Open Recall 回到原工作面，Daily、ThoughtCard 和 BiLink 可通过设置搜索直达页内指南。目录变更由 NotesStorageOwner 完成原存储事务；Notebook、页面、来源与历史是另一领域，继续由原目录管理。 | `amux settings inspect notes` 包含阅读偏好与独立 owner 的目录条目；`amux settings inspect notes.directory` 精确读取目录，`amux settings set notes.directory <PATH> --operation-id <ID>` 沿原目录变更操作。Notebook 内容另走 `amux notebook ls`、`amux notebook inspect`、`amux notebook apply`。 | [UI](../apps/desktop/src/renderer/src/components/settings/modules/notes.tsx)、[字段](../apps/desktop/src/shared/notes-preferences.ts)、[Main](../apps/desktop/src/main/settings/modules/notes.ts)、[目录 owner](../apps/desktop/src/main/notes-storage-owner.ts)、[阅读偏好合同](design/behavior/settings-and-observation.md#设置页的信息架构) |
| Markdown 文件预览 | Markdown 文件预览的阅读宽度、字体与字号；对所有 Markdown 文件预览生效，不写入文件，也不改变对话、Note 或源码编辑器的排版。入口是预览右上角与 Contents 同组的 Aa 浮层，没有单独的设置页。 | `amux settings inspect markdown`；缺席保留默认，不回填。 | [UI](../packages/client-ui/src/components/MarkdownReadingLayout.tsx)、[字段](../apps/desktop/src/shared/markdown-preferences.ts)、[Main](../apps/desktop/src/main/settings/modules/markdown.ts)、[阅读版式合同](design/behavior/files-and-git.md#markdown-文档的阅读版式) |

Goals → Workflows 设置计划模板、评审者和派发限制。Goals 的常用操作引用、顺序与显隐在原 Goals 面管理，正文复用 Prompts 库，不另建指令副本。它们由 `goalsCommonActions.items` 持有，当前没有 scalar 或独立 CLI 目录 setter；[原配置写入](../apps/desktop/src/renderer/src/lib/goals-common-actions-config.ts) 与[常用操作界面](../apps/desktop/src/renderer/src/components/GoalsCommonActions.tsx)是入口。

## Infra

### Space

| 页面 | 可修改的偏好与管理入口 | CLI 范围 | 字段与原 owner |
| --- | --- | --- | --- |
| Project | 项目栏密度和 Git History 提交行时间一起保存。Project guide 说明工作树与项目知识。Open Topic directory 进入原目录。目录未确认时，Open Space 返回原工作面。Find projects by Host 打开 Infra → Cluster → Node → Connections，选择 Host 后进入 [Projects](#在-connections-中管理一个-host) 管理已登记目录与工作树。View Mesh 查看网络路径与设备。Topic/Project 内容仍就地管理。 | `amux settings inspect projectRailDensity`、`amux settings inspect gitHistoryShowTime`；Topic 管理另走 `topic` 命令。 | [UI](../apps/desktop/src/renderer/src/components/settings/modules/space.tsx)、[Main](../apps/desktop/src/main/settings/modules/general.ts)、[空间合同](design/behavior/spaces-and-layout.md) |
| Topic | 新目录面板初次显示 Topics 或 Knowledge，默认 Topics；保存不切换已打开面板、分类或 Topic。分类、Wiki、知识和讨论继续在原对象中管理。 | `amux settings inspect topicDirectoryInitialView`、`amux settings set topicDirectoryInitialView`；Topic 内容另走 `topic` 命令。 | [UI](../apps/desktop/src/renderer/src/components/settings/modules/topic.tsx)、[Main scalar](../apps/desktop/src/main/settings/modules/topic.ts)、[真实目录消费者](../apps/desktop/src/renderer/src/components/TopicNavigationPanel.tsx) |

### Browser

| 页面 | 可修改的内容或其他能力 | CLI 范围 | 字段与编辑入口 |
| --- | --- | --- | --- |
| Pages & Resources | 网页自身的新页可按 Space／Focus／Survey 独立选择 Window、Tab 或 Region，默认 Region／Region／Tab；普通同页导航及消息／终端链接选择保持原样。浏览器权限入口和 Profile 的 Agents 分区均定位到 Agent → Access & Permissions。同页还能设置安全自动释放后台页面、查看并忘记应用链接选择。「Network check」配置 Profile 出口检查地址，使用不含账号密码的 HTTPS，空地址关闭检查。「Browser management」按需查看网页资源、外部连接和所选文件。 | `amux settings inspect browser.newPagePlacement` and `amux settings set browser.newPagePlacement.survey tab`; `amux settings inspect browser`；`amux settings browser-links ls`、`amux settings browser-links forget` 只查看或忘记应用链接选择，没有 allow/deny setter。 | [UI](../apps/desktop/src/renderer/src/components/settings/modules/browser.tsx)、[scalar](../apps/desktop/src/main/settings/modules/browser.ts)、[链接 owner](../apps/desktop/src/main/settings-browser-control.ts) |
| 系统默认浏览器 | 查看当前 HTTP(S) 处理应用，明确请求系统设置后由用户选择 AgentMux。 | `amux settings browser-default inspect`、`amux settings browser-default open-settings`。不提供自动切换默认应用的 setter。 | [系统事实与动作](../apps/desktop/src/main/browser-default.ts) |
| Browser Profiles | 就地编辑名称、身份色相和备注。网站数据与登录态按 Profile 隔离。Environment 可设 UA、Client Hints、语言、时区、定位、屏幕、CPU 线程与指定网页接口的指纹种子，见 [Profile 环境行为](design/behavior/browser-workface.md#profile-管理环境与指纹编辑)。 | `amux browser profile ls`、`amux browser profile inspect`、`amux browser profile update`（带已读 revision）。`amux browser open --profile ID` 使用指定 Profile。 | [UI](../apps/desktop/src/renderer/src/components/settings/BrowserProfilesSettingsPane.tsx)、[列表投影](../apps/desktop/src/renderer/src/lib/browser-profiles.ts) |
| Profile 创建与删除 | 新建、从本机浏览器导入、设为默认，查看已打开与已保存的使用者。只允许可信的人或设备删除确认未被使用的非默认 Profile。用量未知也拒绝删除。 | `amux browser profile create`、`amux browser profile set-default`、`amux browser profile delete`。 | [Main owner](../apps/desktop/src/main/browser-profile-manager.ts)、[删除用量](../apps/desktop/src/main/browser-profile-usage.ts) |
| Profile 代理登录 | 仅可信的人或设备可改登录。凭据写入和连接的 `reconnected` 回执分开，密码不回读。网络检查失败保持未知。 | `amux browser profile proxy-sign-in set` 从文件或 stdin 设置，`amux browser profile proxy-sign-in clear` 清除，`amux browser profile network check` 沿原 session 观察已配置的检测地址。参数、路由和错误码见 `amux browser profile --help`。 | [公共控制分派](../apps/desktop/src/main/browser-profile-control.ts) |
| Browser：资源目录 | 查看原 Browser 的冷描述、存活页面、释放或未知状态和保留原因；安全释放原页面或恢复原身份，不关闭 Region、不清除网站数据。部分观察不冒充完整资源结果。 | `amux browser targets`、`amux browser release`、`amux browser restore`，使用准确 Browser／navigation 身份及原操作回执。 | [目录 UI](../apps/desktop/src/renderer/src/components/browser/BrowserResources.tsx)、[资源 owner](../apps/desktop/src/main/browser-resource-directory.ts)、[公共能力](specs/public-capabilities.md) |
| Browser：连接与文件管理 | 连接外部浏览器扩展、停止共享准确页面；查看与丢弃保留的上传文件快照。这些是管理动作，不是偏好开关。 | `amux browser targets` 可发现已明确共享的目标；扩展配对及设置页的文件快照回收为 GUI 操作。 | [外部连接](../apps/desktop/src/renderer/src/components/settings/ExternalBrowserConnections.tsx)、[文件快照](../apps/desktop/src/renderer/src/components/settings/RetainedBrowserUploads.tsx)、[Browser 合同](design/behavior/browser-workface.md) |
| Agent Takeover Feedback | 鼠标、头像标题、讨论框显示；tween 与点击波纹；内发光颜色、叠加、动画、宽度、强度、柔化及动画时长。内嵌模拟即时消费未保存草稿，明确保存后持久化；外观不授予或撤销操作资格。 | `amux settings inspect browser.agentControl`；声明的效果字段不接受任意 CSS／脚本。 | [UI](../apps/desktop/src/renderer/src/components/settings/modules/browser-agent-control.tsx)、[默认与范围／共用效果](../apps/desktop/src/shared/browser-agent-control.ts)、[scalar](../apps/desktop/src/main/settings/modules/browser-agent-control.ts) |

Agent Takeover Feedback 的默认与合法值沿原共用字段源码和实际 inspect 回执，旧配置缺席不触发重置。讨论框开关控制自动显示，手动消息入口与原草稿保留；实时模拟不连接真实 Browser／Agent／Run。

Browser 工具栏的显隐在原 Browser 工作面的[工具栏偏好](../apps/desktop/src/renderer/src/components/BrowserToolbarPreferences.tsx)调整，不在 Settings Browser 页；使用 `amux settings inspect browser.toolbar` 查询当前可写项。名称和顺序归 [Browser 工具栏字段表](../apps/desktop/src/shared/browser-toolbar.ts)，Main 声明归上表的 Browser scalar。

### Cluster

网络域、节点发布和连接的行为见 [Mesh](design/behavior/mesh.md)，工作、运行观察与维护见 [Remote 管理](design/behavior/remote-management.md)。下表按当前界面列出入口。深链沿用模块 ID，标题和模块 ID 可以不同。注册了入口不代表当前设备已连接、获准或采用配置。

| Cluster 页面 | 从这里开始 | CLI 与源码 |
| --- | --- | --- |
| Quick（`remote-execution`） | 从[任务列表](../apps/desktop/src/renderer/src/components/settings/quick/ClusterQuickSettingsPane.tsx)接入网关、添加网络、共享或打开设备、开始或继续工作。搜索 Add a Mesh network 进入邀请表单。连接和浏览无需先登记项目。 | [模块](../apps/desktop/src/renderer/src/components/settings/modules/remote-execution.tsx)沿用原 ID。工作方式与级联路径见[使用指南](../packages/core/guides/actions/remote-execution.md)。 |
| Mesh（`hosts`） | 看本机参与的网络、拓扑、网关和路径。编辑网关转到 Node。 | `amux mesh networks` 枚举域，`amux mesh inspect` 查网络。见[页面](../apps/desktop/src/renderer/src/components/settings/modules/hosts.tsx)和 [Mesh 公共合同](design/behavior/mesh.md#公共能力与当前基线)。 |
| Devices（`devices`） | 选已保存设备，打开 Remote View，查看该 Host 可观察的 CPU、内存和存储。 | `amux app inspect` 查注册页，`amux app focus --settings-section devices` 打开[设备目录](../apps/desktop/src/renderer/src/components/settings/modules/devices.tsx)。 |
| Node（`network-node`） | 管理发布与共享、Gateway、Tailcat 接收和已保存连接。 | [模块与搜索目标](../apps/desktop/src/renderer/src/components/settings/modules/network-node.tsx)由[节点页](../apps/desktop/src/renderer/src/components/settings/ClusterNodeSettingsPane.tsx)分派。 |

#### Node 的保存范围

| 标签与字段 | 修改范围与回执 | 对应 CLI |
| --- | --- | --- |
| Sharing & access（`publishing`、`monitoring`） | 默认本机，也可明确选择已保存 Host 的原 Core。发布别名、共享资源、允许／排除路径与默认浏览位置按准确 Host、Runtime 和草稿提交。核对 [policyRevision 与 operation](../packages/core/src/node-publishing.ts)。[原 owner](../packages/core/src/node-publishing-owner.ts) 的私有监控独立于公开资源开关。 | `amux settings node inspect`、`amux settings node configure`、`amux settings node resources` 管理原 Node。`amux node inspect`、`amux node resources`、`amux node files list`、`amux node files read` 仅访问发布范围。 |
| Gateway（`mesh-configuration`） | 按准确域配置网关，持久保存与运行中采用分别确认。 | `amux settings mesh inspect`、`amux settings mesh configure`。 |
| Tailcat（`incoming`） | 只编辑本机 listener、server key 和 client allowlist。[Save incoming connections](../apps/desktop/src/renderer/src/components/settings/LocalIncomingConnections.tsx) 独立保存 [local Host.tailcat](../apps/desktop/src/renderer/src/components/settings/HostTailcatListenerFields.tsx) 并处理 AppConfig 冲突。远端表单不能代改。 | `amux settings hosts tailcat-key` 只准备缺失的本机密钥，要求传输层认证的用户本人，拒绝托管 Agent。见 [Tailcat](../packages/core/guides/modules/settings.md#tailcat-transport)。 |
| Connections（`mesh-devices`） | 先选已保存 Host，再从下表进入对象面板。Save hosts 提交 Host 集合，不同时提交本机接收设置或 Node 发布策略。 | [Host 工作台](../apps/desktop/src/renderer/src/components/settings/HostSettingsPane.tsx)使用[原 Host／Workspace 字段](../apps/desktop/src/shared/contracts.ts)。 |

#### 在 Connections 中管理一个 Host

拓扑和列表共用同一个 Host 选择与草稿。[对象页签](../apps/desktop/src/renderer/src/components/settings/HostConnectionLibrary.tsx)中的 Connection 指单个 Host 的连接配置。SSH 与 Mesh 也可在[空间工作面](design/behavior/spaces-and-layout.md)浏览设备目录，显示在同一处不会改变目录所属设备或工作区。

| 对象页签 | 动作、权限与核对方式 |
| --- | --- |
| Overview | 查看服务状态、许可范围内的 Node 资源、近期样本、共享目录和原 Session。展开 Network details 进行[只读网络观察](guides/remote-network-observation.md)。`amux settings hosts ls`、`amux settings hosts inspect`、`amux settings hosts home`、`amux settings hosts network` 见[读取入口](../apps/desktop/src/main/settings-hosts-control.ts)及[分源运行观察](../packages/core/src/host-runtime-observation.ts)。 |
| Projects | 管理该 Host 的已有目录。`amux settings workspaces register` 仅[登记目录](../apps/desktop/src/main/settings-workspace-add-control.ts)，不会自动运行 Git、聚焦或启动 Agent。 |
| Apps & access | 查看执行器。按原 Host 进入 Agent → Access & Permissions，查看来源与两个方向的消息权限。用 `amux settings hosts trusted-sources`、`amux settings hosts message-trusted-sources` 读取，`amux settings hosts trust-source`、`amux settings hosts trust-message-source` 分别批准。只有传输层认证的用户本人可批准。 |
| Connection | 编辑 SSH 名称、hostname／alias、用户、端口、密钥路径、服务命令和 socket 路径，或对端 Tailcat client。Runtime ID 只读，由可信连接取得。`amux settings hosts test` 检查连接，`amux settings hosts create`、`amux settings hosts configure`、`amux settings hosts delete` 走原配置 owner。`amux settings hosts update` 用完整 expected 与 candidate 修复已绑定 SSH 路由，核对同一 Runtime，保留原 Session／Run。回执未知先读原配置，不推定失败或自动重发。 |

**Apps & access 中的应用账户**与 Lark／Discord 机器人应用和 Channel 接入分开。固定应用 Connector 命令、源与目标 Host、Runtime、OS 账户、预期应用账户和 scopes。先看差异，只执行已审阅的原计划并验证目标。

- `amux settings applications ls`、`amux settings applications plan` 和 `amux settings applications operation` 遵守原认证边界。回复未知保留原 operation ID，先查原操作，不换 ID 重发。
- `amux settings applications configure`、`amux settings applications delete` 和 `amux settings applications apply` 要求原 transport-approved user，托管 Agent 不能自批。删除只停止管理配置，保留操作，不删凭据或撤销上游权限。
- 核对[原 Host 面板](../apps/desktop/src/renderer/src/components/settings/HostApplicationAccessPanel.tsx)、[Desktop owner](../apps/desktop/src/main/application-access-owner.ts)、[Core owner](../packages/core/src/application-access-owner.ts)、[参数与结果](../packages/core/src/application-access.ts)和[公共授权](../packages/core/src/public-rpc-service.ts)。

**Connection 中的远端 Core 维护**沿[原事务](../apps/desktop/src/main/settings-hosts-upgrade.ts)核对准确 SSH Host、候选、expected 与 operation ID。原用户和设备按各自权限操作。在原用户 operator transport 上已认证的本机 managed Agent 可按用户授权审核自己的原请求并执行维护，不能审核他人请求、借路由委托施效或取得密钥准备及来源信任权限。

- `amux settings hosts maintenance-request` 只保留请求。`amux settings hosts maintenance-inspect` 查原决定和结果，`amux settings hosts maintenance-review` 按原请求摘要批准或拒绝。批准会执行维护，未知时先查原操作。
- 首次安装用 `amux settings hosts install-check`、`amux settings hosts install`、`amux settings hosts install-inspect`。
- 升级用 `amux settings hosts upgrade-check`、`amux settings hosts upgrade`、`amux settings hosts upgrade-inspect`。核对 Native 替换会结束的原 Run。`amux settings hosts upgrade-reconnect` 只显式采用已核实的连接，不重做部署。

#### Quick 中的跨设备工作

- Start cross-device work 选择 Reach／Outpost／Orbit、准确工作目录与 Agent 设备，进入原 Launcher。使用 `amux agent open --execution-workspace B --tool-workspace A` 复用原空间与创建参数。指南见 `amux --help --full agent execution`。
- Continue existing work 查找当前客户端留存的非本地 Session，包括普通远端与双端绑定，回到原工作面并查看[工具连接与 Provider 提示](../apps/desktop/src/renderer/src/components/AgentToolExecutionNotice.tsx)。`amux agent execution binding` 读取[准确绑定](../packages/core/src/agent-execution-coordinator.ts)，`amux agent execution inspect` 仅查询原工具操作。这里不新增配置字段。

## Documentation

Documentation 不是设置分组。窗口工具栏的 Documentation 与 Conversation 的协议参考链接打开同一独立只读阅读面，提供本版本格式的用途、语法、原始 wire 示例、文档内搜索及共享消息卡预览。目录直接消费同一 Core 定义，展开后才挂载原 reader；不读取用户历史、执行协议提示或保存偏好。关闭后返回原工作面、设置草稿和触发点。

本地 `settings --skill` 继续提供同源目录，没有新增 RPC、配置键、CLI 根或保存动作，也不声明远端 Runtime 或旧安装支持。实现来源为[文档入口](../apps/desktop/src/renderer/src/components/documentation/DocumentationNavigation.tsx)、[协议阅读面](../apps/desktop/src/renderer/src/components/documentation/AmuxProtocolReference.tsx)、[Core 目录](../packages/core/src/agent-message-render.ts)和[格式合同](specs/amux-protocol.md#通用命名协议与阅读目录)。

## 维护与新增

新增或删除真实设置时，在同一改动更新本目录相应行；默认值、范围和保存规则留在已有 owner，不在表格再定义一份。新增源码模块、字段、Main scalar 与实际 GUI/CLI 消费的操作方式见[给功能追加设置](settings-module-contributions.md)。跨环境和权限相关能力遵循[公共能力贡献约定](guides/public-capability-contributions.md)，管理入口不自动创造配置字段或 CLI。

核对时分别读取 Renderer 的 `settingsModules`、Main 的 `scalarSettings` 与 `ownedSettings`、资源/连接 owner 与 CLI 命令树：页面出现不等于字段可写，公开资源命令存在不等于所有 GUI 管理动作都有 CLI，源码存在也不等于用户已经安装。

目录中的 `amux settings inspect` 前缀与资源命令由 [目录守卫](../apps/desktop/test/settings-catalog-doc.test.ts) 对真实 Main 组合与 CLI 注册表核对；该检查不证明当前安装版本或远端 owner 的可用性。

# AgentMux Surface 与密度合同

查一个工作面怎样呈现，请从下列专题进入。改具体控件，可直接对照[规格、源码与使用示例](#按控件开始贡献)。对象身份、动作资格与操作结果归[交互合同](agentmux-desktop-interaction.md)。

[文档导航](../README.md) · [全局视觉与尺度](presentation/shared-rules.md) · [品牌与图像](presentation/brand-identity.md) · [手机界面](presentation/mobile-client.md)

## 按主题阅读

[工作面与恢复](#工作面与恢复) · [协作与目标](#协作与目标) · [对话与消息](#对话与消息) · [工具与知识](#工具与知识) · [设备与连接](#设备与连接)

### 工作面与恢复

| 设计对象 | 呈现专题 |
| --- | --- |
| Mote、Work、Know 导航分组，Tab 与 Region 几何，Launcher 密度 | [空间与布局](presentation/spaces-and-layout.md) · [Launcher](presentation/spaces-and-layout.md#初始-launcher-的现代工作台密度) |
| 连接、启动、恢复、服务窗与版本边界 | [Session 与恢复](presentation/session-recovery.md) |
| 设置、状态栏、Activity、通知与工具 | [设置与观测](presentation/settings-and-observation.md) · [Toolkit](presentation/settings-and-observation.md#toolkit-的入口结果与配置) |

### 协作与目标

| 设计对象 | 呈现专题 |
| --- | --- |
| 执行台、焦点历史、泳道与底部音轨 | [Focus](presentation/focus-context.md) |
| 地图层级、关系绘制、连续 LOD 与交互动效 | [Focus Map](presentation/collaboration-map.md) |
| Mote 身份、快捷面、浮窗、日历与协调控件 | [Mote 与协调面](presentation/motes-and-coordination.md) · [日程订阅](presentation/motes-and-coordination.md#日程订阅的呈现) |
| 伙伴诞生的三幕故事板与设置教程 Banner | [伙伴从哪里来](presentation/motes-and-coordination.md#伙伴从哪里来用户故事板与教程-banner) |
| 目标正文、需求卡片、详情与 Board 密度 | [Goals](presentation/goals.md) |

### 对话与消息

| 设计对象 | 呈现专题 |
| --- | --- |
| 身份、消息正文、资源、过程与请求卡 | [对话模式](presentation/conversation-mode.md) |
| 输入工具、待发队列、邮箱与持续推进 | [Composer 与 Message Tools](presentation/conversation-input.md) · [审批卡动作层级](presentation/conversation-input.md#审批卡的动作层级) |
| Derive 菜单、目标选择与接手回执 | [共享菜单](presentation/agent-capabilities-and-messaging.md#共享-agent-菜单的动作层级) · [接手的中央 Agent 选择](presentation/session-recovery.md#接手的中央-agent-选择) |
| Agent 身份、能力、状态、注入上下文与 A2A 消息队列 | [Agent 身份与消息](presentation/agent-capabilities-and-messaging.md) |
| 外部渠道、机器人与接入状态 | [Connectors](presentation/settings-and-observation.md#connectors-与机器人接入工作面) · [群状态与查询反馈](presentation/conversation-mode.md#群状态与查询反馈) |

### 工具与知识

| 设计对象 | 呈现专题 |
| --- | --- |
| 终端字形、历史、恢复阅读与链接提示 | [Terminal 阅读](presentation/terminal-reading.md) |
| 浏览工具、证据、控制权与确认层次 | [Browser 工作面](presentation/browser-workface.md) |
| 持久页面的设置、身份、待答状态与工具结果 | [Capsule](presentation/local-page-hosting.md) |
| Explorer、编辑、分支、差异与留存提示 | [文件与 Git](presentation/files-and-git.md) |
| 截图来源、选区、贴图与共享图片编辑 | [截图与录制](presentation/capture-and-recording.md) · [共享标记](presentation/browser-workface.md#browser-任务工具与证据的紧凑呈现) · [对应行为](behavior/capture-and-recording.md) |
| 浏览研究的起点与 Zone 工作面 | [Survey](presentation/knowledge-workflows.md#survey-的-zone-工作面与液体玻璃) |
| 目录、书写、Note 图谱与来源层级 | [Recall](presentation/knowledge-workflows.md#recall-的目录阅读与来源) |
| 分类、主题树、讨论与知识内容层级 | [Topics 知识库](presentation/spaces-and-layout.md#topics-知识库的导航与内容层级) |

### 设备与连接

| 设计对象 | 呈现专题 |
| --- | --- |
| 在原工作面展示 `agent open` 与 `space mv` 的结果 | [公共控制与客户端](presentation/public-control.md) |
| 网络画布、节点、链路与远程工作详情 | [Mesh 网络工作面](presentation/settings-and-observation.md#mesh-网络工作面) · [Remote 管理拓扑](presentation/settings-and-observation.md#remote-管理拓扑) |
| 手机 Web 的尺度、控件、文案、状态、动效与采图验收 | [手机客户端](presentation/mobile-client.md) · [连接与更新](presentation/mobile-client.md#连接设备与网页更新) · [与桌面端的差异](agentmux-mobile-alignment.md) |

## 按控件开始贡献

先查工作面的行为和呈现要求，再从下表找到共享实现与实际调用方。组件的公共用法和演进计划见[组件库](../../packages/client-ui/README.md)。跨组件追踪可查[对话阅读链](../architecture/conversation.md)和[弹层与窗口适配](../architecture/ui-layering.md)。

| 要做什么 | 规格 | 实现入口 | 真实消费者示例 |
| --- | --- | --- | --- |
| 找到 Agent 已打开的工作面 | [通用位置模式](../../packages/client-ui/docs/patterns/agent-work-location.md)与[AgentMux 空间寻址](behavior/spaces-and-layout.md#统一概念与空间寻址) | [Desktop 位置与导航](../../apps/desktop/src/renderer/src/lib/desktop-focus-navigation.ts)、[Mobile 位置核对](../../apps/mobile/src/navigation/mobile-agent-locations.ts) | [Desktop 详情](../../apps/desktop/src/renderer/src/components/AgentLocationsButton.tsx)、[Mobile 选择面板](../../apps/mobile/src/navigation/MobileAgentLocations.tsx) |
| 文字或图标动作 | [控件逐态职责](presentation/shared-rules.md#控件逐态职责) | [Button](../../packages/client-ui/src/components/Button.tsx)、[IconButton](../../packages/client-ui/src/components/IconButton.tsx)、[按钮样式](../../packages/client-ui/src/styles/buttons.css) | [SettingsSaveBar](../../apps/desktop/src/renderer/src/components/settings/SettingsSaveBar.tsx) |
| 单字段或组合输入 | [输入与焦点规格](presentation/shared-rules.md#控件语言) | [TextInput](../../packages/client-ui/src/input/TextInput.tsx)、[InputGroup](../../packages/client-ui/src/input/InputGroup.tsx)、[输入样式](../../packages/client-ui/src/input/input.css) | [MoteRenameDialog](../../apps/desktop/src/renderer/src/components/MoteRenameDialog.tsx)、[MoteFirstCooperation](../../apps/desktop/src/renderer/src/components/MoteFirstCooperation.tsx) |
| 紧凑多行编辑 | [正文与底栏](presentation/shared-rules.md#控件语言) | [ComposerTextarea](../../packages/client-ui/src/input/ComposerTextarea.tsx)、[ComposerEditFooter](../../packages/client-ui/src/components/ComposerEditFooter.tsx)、[用法示例](../../packages/client-ui/README.md#compact-editors) | [待发消息编辑](../../apps/desktop/src/renderer/src/components/ComposerQueuedMessageEditor.tsx)、[对话批注](../../apps/desktop/src/renderer/src/components/ConversationAnnotationNote.tsx) |
| 富文本消息输入 | [Composer 密度](presentation/conversation-input.md#composer-状态与队列密度) | [AgentComposer](../../packages/client-ui/src/components/AgentComposer.tsx)、[ComposerHost](../../packages/client-ui/src/components/ComposerHost.tsx) | [Desktop](../../apps/desktop/src/renderer/src/components/AgentSessionComposer.tsx)、[Mobile](../../apps/mobile/src/conversation/mote-composer.tsx) |
| 标签、说明与原生设置项 | [控件语言](presentation/shared-rules.md#控件语言) · [Settings 呈现](presentation/settings-and-observation.md#settings-控制工作面) | [FormRow](../../packages/client-ui/src/components/FormRow.tsx)、[原生控件绘制](../../packages/client-ui/src/styles/native-controls.css) | [GeneralSettingsPane](../../apps/desktop/src/renderer/src/components/settings/GeneralSettingsPane.tsx)、[NotificationSettingsPane](../../apps/desktop/src/renderer/src/components/settings/NotificationSettingsPane.tsx) |
| 选择字段的一个或多个值 | [控件语言](presentation/shared-rules.md#控件语言) · [选择与键盘行为](behavior/shared-rules.md#共享控件的选择与键盘行为) | [SelectionField](../../packages/client-ui/src/components/SelectionField.tsx)、[桌面窗口适配](../../apps/desktop/src/renderer/src/components/SelectionField.tsx) | [AgentExecutorPicker](../../apps/desktop/src/renderer/src/components/AgentExecutorPicker.tsx)、[MotePicker](../../apps/desktop/src/renderer/src/components/MotePicker.tsx) |
| 展开命令菜单，明确激活后执行 | [键盘与可访问性](presentation/shared-rules.md#响应式与可访问性) | [HoverDropdownMenu](../../packages/client-ui/src/components/HoverDropdownMenu.tsx) 与[窗口适配](../../apps/desktop/src/renderer/src/components/HoverDropdownMenu.tsx)、[菜单样式](../../apps/desktop/src/renderer/src/styles/context-menu.css) | [AgentRegionHeader 下拉菜单](../../apps/desktop/src/renderer/src/components/AgentRegionHeader.tsx)。[Tab 上下文菜单](../../apps/desktop/src/renderer/src/components/WorkbenchTabContextMenu.tsx)单独使用 Radix ContextMenu |
| 模态或确认弹层 | [弹层作用域与层级](presentation/shared-rules.md#弹层作用域与层级) · [恢复确认的验收](../guides/agent-visual-e2e-review.md#各表面的场景要求) | [Modal](../../packages/client-ui/src/components/Modal.tsx)、[窗口 Portal](../../apps/desktop/src/renderer/src/components/WindowOverlayHost.tsx)、[ConfirmationDialog](../../apps/desktop/src/renderer/src/components/ConfirmationDialog.tsx) | [useWorkbenchTabsClose](../../apps/desktop/src/renderer/src/hooks/useWorkbenchTabsClose.tsx) |
| 流式更新时留在原阅读位置 | [共同阅读行为](behavior/conversation-mode.md#共同阅读组件与完整原生内容)、[成本测量](../testing/strategy.md#对话阅读的验证与性能测量) | [跟随状态](../../packages/client-ui/src/lib/activity-autoscroll.ts)、[阅读提交](../../packages/client-ui/src/lib/use-conversation-record-layout.ts) | [Desktop Activity](../../apps/desktop/src/renderer/src/components/ActivityView.tsx)、[手机对话](../../apps/mobile/src/conversation/MobileConversationSurface.tsx) |
| 显示原操作的结果与未知状态 | [输入与回执的调用链](../architecture/conversation.md#输入与-mailbox) | [输入回执投影](../../packages/core/src/input-receipt-projection.ts)、[交互请求卡](../../packages/client-ui/src/components/AgentInteractionCard.tsx) | [Desktop Mote 输入回执](../../apps/desktop/src/renderer/src/components/MoteInputReceipt.tsx)、[Mobile 输入控制](../../apps/mobile/src/conversation/use-mobile-prompt-controller.ts)、[Mobile 邮箱](../../apps/mobile/src/conversation/MobileMailbox.tsx) |
| 排版、主题或图标 | [排版角色](presentation/shared-rules.md#排版角色与来源) · [主题与样式](presentation/shared-rules.md#主题与样式-ssot-规范) | [主题目录与解析](../../packages/client-ui/src/theme/catalog.ts)、[语义 CSS 投影](../../packages/client-ui/src/theme/css-variables.ts)、[Desktop 尺度](../../apps/desktop/src/renderer/src/styles/tokens.css) | [AppearanceSettingsPane](../../apps/desktop/src/renderer/src/components/settings/AppearanceSettingsPane.tsx) · [手机尺度与 token](presentation/mobile-client.md#尺度与-token) |

追查字段值、校验、动作资格、保存与恢复时，沿[控件逐态职责](presentation/shared-rules.md#控件逐态职责)找到业务调用方。改动尺度时查[主题与样式](presentation/shared-rules.md#主题与样式-ssot-规范)，拆分 CSS 查[样式表的组织](presentation/shared-rules.md#样式表的组织)。源码示例只用于定位，验收须核对[真实行为](../testing/strategy.md#界面规则与真实行为)并[独立看图](../guides/agent-visual-e2e-review.md)。

## 更新与保全

修改呈现要求时，在对应专题[核对来源、合并约束并检查引用](../guides/document-truth-and-maintenance.md#完成一次文档修改)。

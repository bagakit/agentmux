# Messages 布局的真实 Renderer 切片

```sh
node apps/desktop/scripts/verify-agent-region-identity-menu.mjs --visual-only --mailbox-layout-owning
```

行为来源为[Message Tools 邮箱与完整阅读](../../../../../docs/design/behavior/conversation-input.md)，呈现来源为[Session 归属与 Message Tools 密度](../../../../../docs/design/presentation/conversation-input.md)。该切片沿原 `WorkspaceWorkbench → SessionPane → AgentSessionComposer → AgentComposer → SessionMailbox`，消费生产导航、共享记录 frame、A2A reader、Inputs 的紧凑 input journal、Notices 和 Collaboration，并经独立的 `AgentRegionHeader → AutomationEntry` 进入会话管理。

受控接缝只在 `entry.tsx` 的既有 preview API：`listMessages` 按准确 Host／participant／direction／sequence 返回 240 字符 metadata，27 封来信通过原 25 条窗口和 Read earlier 取得；`readMessage` 按原 MID 返回单条完整 durable envelope，记录每次准确 reference 和 MID。列表不逐行获取全文。reference notification 的 pending／submitted／unconfirmed 与普通 delivery 的 delivered／failed 分别提供原 typed 事实，不从文案判断资格。A2A 不使用旧 `mailbox()` 的 timeline 合成作为原信来源。

实际操作覆盖三个主入口、同一浮层的收发切换与协作路径、方向刷新、原 MID 详情与 Info、返回原记录及键盘焦点、全文 Copy、显式 Fill，以及 Inputs 的原 body／wire 边界。来信列表滚动后，在协作页模拟同一 Host 新信到达，返回待入场结束后核对原来可见的 MID 和位置。切换协作页核对原 Dispatch 与查询，确认邮箱未查询 Automation。关闭邮箱后从会话标题进入 Automation，核对列表和编辑器之间切换保留输入节点和未保存配置，关闭后停止刷新。会话、草稿、待发队列和 xterm 实例与几何经过保全检查。

Sent 校对已提交通知与其原结果时间，列表无回复查询，也不提供已提交通知的再次操作。打开同一原信才按准确 MID 请求直接回复，时间来自回复本身；选中回复后按其 MID 打开完整原文。详情仍可触发明确的再次通知，本探针不点击该写动作。

采图覆盖 320／380／640px 的深浅主题和 320px 矮窗口，包括 Sent 列表、原信及回复、展开后的回复正文。私有编译分别撤掉方向选中线、原详情恢复、来信阅读锚点和 Inputs 的紧凑消费，每个变异都须触发自己的断言。产品源文件保持原样。图片清单、原回执、编译输入和产物哈希写入本次证据目录；独立评审逐张打开相关图像。

这是源码 Chromium Renderer 与受控 API 证据，不能代签真实 Host、安装包、Native CLI、上游消息读取或持久 Run 恢复。这个 preview entry 每进程都会重新初始化并 seed Workbench，不能用同 userData 重开冒充原工作面恢复。真实双进程工作面恢复另复用 `verify-workbench-persistence-restart.mjs` 的私有产品 oracle，并绑定其当前编译身份；该 oracle 的执行与通过须查本轮回执。

## 一级轨道与选中底

`pnpm --filter @agentmux/desktop capture:visual --mailbox-radius-owning` 沿同一桌面入口，采集宽面浅色、窄面深色及小圆角 Fallout 主题。指针悬浮 Agent messages，点击并采实际 WAAPI 中间帧，再通过方向键进入 Notices。检查三项标签、真实可读面板、焦点、轨道 3px 内缩、选中底和键帧四角。在已打开的深色邮箱切换 Fallout 后核键盘动画终点，并用浏览器减少动态偏好核静态到达。两次私有编译分别撤掉同一 CSS 内角和还原错误动画终点，必须在相应断言处变红。

# Messages 入口与阅读浮层实景

验收 [Messages 工具入口与阅读浮层](../../../../../docs/design/presentation/conversation-input.md#message-tools-邮箱)。入口：`node apps/desktop/scripts/verify-mailbox-unread-badge.mjs --native`。

复用真实 WorkspaceWorkbench、SessionPane、AgentSessionComposer、SessionMailbox、Avatar、TerminalView、xterm 与生产 CSS。受控边界为100封 immutable journal 原信、原作用域分页与已读回执、Service Notices、Automation 只读采样和 synthetic ordered terminal bytes；它不是用户 App／Run 或真实 Agent 消费证据。先从真实按钮打开消息面，实际点击三次 Read earlier messages 取得四个合法25条页并产生原已读 receipts，再控制既有已读收据状态，使实际组件计算0／1／12／100未读。没有传入 unread prop、超页返回100条或从 timeline 冒充原信。

宽／窄、明／暗、短／长草稿，以及 Chromium coarse-pointer 下原 44px 命中区。通过真实三态按钮验证 Executor、模型与 Context 的顺序。一行态邮箱位于 Context 与主操作之间，展开后的邮箱拥有上排独立空间，和主按钮共用水平中心。模式切换保留原编辑器、草稿和邮箱节点。用实际键盘验证展开时 Tab 从编辑器先到邮箱，两种位置的 Enter 与 Escape 均走原浮层并恢复焦点。

检查实际语义信封的封面、独立未读提示、主题对比和状态与信封的间隙。Notices 在左上，Automation 状态在右下。100 显示为 99+，可访问名称保留准确读数。用真实悬停打开 Notices，检查浮层在邮箱之上、原按钮仍可命中，采集宽、窄和深浅主题完整图，包含产品打开动效在 55% 时间处的实际渲染帧与减少动态效果的终态。告示标题独占内容列，状态和时间在同一行，影响摘要随后。点击进入原告示详情，再返回、打开 Automation 并关闭浮层。

在一次私有 Renderer 构建中分别用原 CSS 规则把数字叠回信封、把 Notices 移出左上区域、把展开态邮箱移离上排位置、让告示图标盖住信封、把告示状态与时间移回标题行。每次均须产生对应的几何断言失败，并在还原规则后恢复通过。回执记录样式表、变异前后的声明、生产 CSS 与编译身份。

确认邮箱打开就观察原目标，空结果显示 Not set up。点进 Automation，保留原浮层、返回路径和已观察状态，采集管理面显露中间帧、深浅终态以及减少动态效果。只在受控 Host 列表失败时验真实 Unknown，重新查询后观察恢复。

同一实际 Composer 还检查禁用发送、可发送和中断当轮。用原状态与草稿切换三态，验证字形居中、点击格同尺寸和窄栏命中。点击中断只调用已绑定 Session／Run 的受控 interrupt 端口。将禁用态改回有底色方块，断言须失败；恢复后继续原邮箱流程。

原 Session／Run、Tab／layout、草稿、Composer和编辑器几何、头像、terminal rows/cursor/原末行与输入写入数量在各未读/提醒变化前后保持。私有 build/profile/所属进程在消费结束后清理，PNG、receipt与独立实际看图意见留同轮证据。

旧 `--mutations` 曾复制大段源码再跑整组历史 Mailbox tests，依赖已失效的宽泛 `$1` alias、旧 Inbox／Outbox 文案和 JSX anchors。它没有活跃包命令／长期文档／CI消费，本轮删除该失效入口；对应两份独立源码测试文件保留。它们的既有业务断言不由本轮native几何证明代签，旧功能漂移不伪装成本轮生产回归。

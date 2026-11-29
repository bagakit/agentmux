# Mote 初始化与 Profile 就地编辑

运行 `node apps/desktop/scripts/verify-mote-initialization-renderer.mjs`。可用 `MOTE_INITIALIZATION_VISUAL_EVIDENCE` 指定截图和几何证据的保存目录。

完整生产 App 和普通 Store 初始化复用原 shared-space-frame 场景。此场景以受控公共数据提供配置、Files、快捷偏好、目录、正常 Goals 与 Schedule 读取和空主对话。原 Mote 有一个持久 Launcher Tab，未有 Main Agent，预选 cck3。故障与恢复由各自的专项 Renderer 场景覆盖。

- 在宽窄、明暗主题下从真实入口打开单个 Mote 的设置和 Edit profile。先拍 Profile 的自然首屏，从当屏的 `Mote settings` 打开并通过 Escape 返回同一入口和滚动位置。合作摘要另拍实际行。
- 检查 Executor 原生开合的中段、结束、快速反向、Enter、Space 与 Tab。使用不预滚的真实输入验证宽窗触发器与弹窗顶边稳定。以减少动态的短窗验证触发标题和首个 Executor 通过原弹窗正文最短滚动一起入视，说明文字保留在随后的位置，随后在窄短窗触发间隔错误和无效保存，验证原正文只滚动到提示可见，重新打开失效草稿时保留入口焦点。检查文件入口、资料底栏换行及保存按钮命中。
- 暂时移除真实 Renderer 的内容高度过渡，复跑同一原生入口，验证中间高度消失。截图中唯一降速的是用于读出中间构图的采样，另记录正常速率的开合布局与样式计算成本。

Profile 输入取消后写入原 Launcher 持久草稿。第二个独立 Electron 进程复用同一私有 profile 和同一编译产物，核对原 Tab 与资料草稿并再次打开。场景以受控公共数据验证 Renderer 和持久工作面，用户的 Agent 和 Run 不参与。

约束来自 [Mote 行为](../../../../../docs/design/behavior/motes-and-coordination.md)、《Profile 与完整 Space》的 [呈现合同](../../../../../docs/design/presentation/motes-and-coordination.md#profile-与完整-space) 和 [独立看图流程](../../../../../docs/guides/agent-visual-e2e-review.md)。

## Profile 首页与对话选择器

运行 `MOTE_PROFILE_CONVERSATIONS=1 node apps/desktop/scripts/verify-mote-initialization-renderer.mjs`。此行程与上面的首次初始化验收使用同一真实 App 入口和私有构建。

- 从名称长、资料稀疏的既有 Mote 开始。打开 Profile，核对空偏好可编辑、仍可进入主对话，并采集无成员、不出现搜索的弹层。
- 第一进程从受控原文件和公共读取端口补齐简介、四项合作偏好、记忆、笔记、Goal、Schedule 与三个各自绑定到原 Tab、Group、Region 的对话。使用同一 Profile 正文自然首屏覆盖宽窄、明暗。实际打开设置、原记忆、原笔记和准确 Schedule，再回到 Profile。
- 从 Profile 原行进入 Research 的原回复，核对菜单中仅该原成员标为当前，再切回逻辑主对话。经过主对话、可见成员和 Threads 列表，检查当前标记、键盘焦点下长标题的实际遮挡、搜索命中与未匹配及 Esc 返回入口。另从主对话打开主 Agent 管理，从对话选择器打开独立讨论准备表单并写入短问题，核对各自入口与返回。
- 用 Discussion 的原工具开关打开文件区，展开并选中原子目录中的文件，在宽窄窗口展开 Explorer 菜单并拖动两个调整把手。保持工具开启、文件树展开和查找词，实拍宽窄 Discussion、Profile、Ideas、Calendar、宽窄 Threads 列表、窄窗分类菜单与成员 Reader。核对非 Discussion 页无可见的 Workspace Tools，Threads 正文占满工作区，原项目侧栏能开合。经过键盘切页和返回原成员行后，返回 Discussion 核对文件树状态。再选 Agents 进入 Threads，返回仍为原 Agents 选择。当前 Agent 来自原受控快照，历史目录按公开返回结构提供空来源和空警告，通信记录按原成员的 Host 和 Session 提供空事件页。
- 采集操作中的开启动画和实际减少动态终态。短窗核对弹层及关闭入口可命中。临时移除进场动画时，同一入口失去中间构图。
- 使用真实键盘输入分别写入主对话、Research 以及 Profile 原草稿，切换后核对原输入。由原保存 owner 确认持久化，第二进程先观察已恢复的 Tab、Group、Region、焦点、Session 引用和输入，再打开原主对话及 Profile 编辑器查看输入。确认恢复后，在原成员上提供一个同 Run 待处理请求，模拟目录读取失败，核对可见告警、现有成员与主输入。对话读取、Terminal 事实与磁盘端口使用同一套私有受控数据。

由 `receipt.json` 核对编译输入、独立 PID 与清理，由 `review.md` 打开实际可见内容和操作中的完整画面。

## Threads 自我分类与分栏阅读

- 从自我组逐一打开晋升、轮转和自行发起。读取主对话已交接的历史任期，验证无完整消息边界时的提示。对照原成员、创建关系与准确的 Mote 目标，检查来源筛选。
- 宽窗保留目录、列表与所选正文，中等宽度收起目录，窄窗展开同一分类菜单，直接阅读再返回。实拍参与 Club 的原成员会话、无项目会话时的 Hands-on 入口及极短窗口分类菜单的末端。逐一进入原外部群聊和私聊，检查选中时的原会话、左右位置及工作面选择。用实际可见区域、原节点和工作面选择验证连续选读、跨组引用、筛选与缩放。

运行 `MOTE_PROFILE_CONVERSATIONS=1 MOTE_PROFILE_THREADS=1 node apps/desktop/scripts/verify-mote-initialization-renderer.mjs`，也可用 `MOTE_INITIALIZATION_VISUAL_EVIDENCE` 指定证据目录。沿用上面的完整 App、独有 profile、普通保存和恢复入口。

- 进入原 Mote 的 Threads。样本包含本 Mote 的晋升回执、另一个 Mote 的晋升回执、组内和跨组创建关系。先确认当前 Mote 尚无晋升回执时的简明目录，再观察同一 Session 的原回执。核对原项目、分组、计数和唯一行。
- 在浅色和深色、宽窄窗口核对头像与标题间距和原项目文字对齐。通过原树的独立控件折叠父会话，搜索暂时隐藏的子会话，核对它以独立行呈现且可以打开，再清空搜索确认原折叠。搜索原项目，打开原 Reader 后返回同一行。覆盖宽窄窗口和深浅主题。
- 打开原会话工作区，核对原 Tab、Region、Session 与 Run 引用。第二个独立进程先核对原工作面和主对话未发送输入，再从 Threads 重开原 Reader。此路径使用受控的公共会话、原回执、Conversation 和磁盘端口。

设计来源为[行为合同](../../../../../docs/design/behavior/motes-and-coordination.md)和[呈现合同](../../../../../docs/design/presentation/motes-and-coordination.md)。

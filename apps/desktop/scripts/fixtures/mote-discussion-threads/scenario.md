# Mote 群内 Thread 产品验收

## Handson 工作 Thread

运行 `AMUX_DESKTOP_CAPTURE_ROOT="$PWD/.bagakit/mote-handson/desktop-ui" node apps/desktop/scripts/fixtures/mote-discussion-threads/capture.mjs --handson`。从原 Mote 的一级 Handson 标签进入已确认空态，选择准确的 Project 及 Executor，核对目录与宽面深色、窄面亮色的创建表单。注入明确未受理的回执，核对可改选项目且首条任务保留。改选后走过已确认启动、关联待确认的状态，打开原会话正文与原稿。由 Thread 到达 Project 的准确 Region，再分别从项目 Agent 顶部和 Activity 的 Source 返回原 Mote Thread，核对两条路径的原布局、Session／Run 与草稿。启动与关联使用受控 Handson 端口，界面与导航由隔离 Electron 中的 Desktop 实现。参见 [Handson 的行为](../../../../../docs/design/behavior/motes-and-coordination.md#handson-的项目关系与接续)与[呈现](../../../../../docs/design/presentation/motes-and-coordination.md#threads-设置与-handson)。

## 协作顶部导航与外部交互

运行 `node apps/desktop/scripts/fixtures/mote-discussion-threads/capture.mjs --top-navigation`。在真实浮窗与完整 Space 中打开「外部交互」，核对「外部群聊／连接器私聊」紧邻所属一级页签，正文不再出现独立类型工具行。分别采集群聊深色、连接器私聊、窄面亮色和 Space 宽面，核对分段选中、横向可达和原记录阅读；离开再返回外部交互保原类型。随后沿原主对话、成员、Club、工作 Thread 和 Space 返回，核对原身份、Session／Run、草稿与阅读位置。最后以不同进程重启同一隔离 Electron，核对原工作面和持久草稿。采图只证明受控真实 Desktop 调用链，不代替真实厂商连接或独立审美评审。

## 群聊长文与投递状态

运行 `node apps/desktop/scripts/fixtures/mote-discussion-threads/capture.mjs --native-groups`。在真实浮窗中先采集默认收起的公屏，确认成员页签不常驻、公告没有卡片底色或边框；再从右上角「Club 成员」展开原公屏与成员 Thread 导航，核对原选择、局部选中材质和无整宽分割线的顶部层级。随后核对多段长回复、按位成员计数的投递汇总、中性空草稿发送和中文名册；群身份、导航与操作 glyph 缩小后仍保原点击目标。名册同时覆盖已有最近确认正文、后续观察暂不可用的未知态及其悬停提示。展开同一原消息的投递，核对每位成员、无 Markdown 控制符的原回复摘要、定向讨论短状态和减少动态偏好。窄面亮色回到默认收起状态，继续核对正文滚动视口不穿入固定 chrome，原草稿、@ 点名、最新消息和发送回执保持。`AMUX_MOTE_GROUP_UI_MUTANT=drop-group-long-form` 必须撤掉真实组件的长文标记并使同一场景变红；`AMUX_MOTE_GROUP_UI_MUTANT=drop-group-member-disclosure` 必须强制成员导航常驻并在默认收起断言处变红。

公屏输入从默认一行切换到共享工具栏与长文编辑，再收回原布局。受众浮层和离尾时的「滚动到最新」都不改变正文视口大小。读取前一页时，核对原群游标及原可见消息相对阅读区的位置。`AMUX_MOTE_GROUP_UI_MUTANT=drop-group-reading-anchor` 移除公屏消息锚点后，应在原位阅读断言处失败。

从仓库根目录运行 `node apps/desktop/scripts/fixtures/mote-discussion-threads/capture.mjs --group-threads`。身份、公开消息与群内阅读关系见[协作行为](../../../../../docs/design/behavior/motes-and-coordination.md#内置群聊与-mote-群内视角)，行与树的呈现见[协作呈现](../../../../../docs/design/presentation/motes-and-coordination.md#内置群聊与成员视角)。

1. 从会话栏打开原群，核对已配置的本人头像与「我」。
2. 在公屏写入草稿，用方向键打开成员的原群内 Thread。分别核对宽面深色和窄面亮色的选中态与原记录。用原 A2A 发件记录确认共享 Reader 显示准确 Mote 名称和头像，另核对只有正文声明的输入。切回群聊时核对草稿。
3. 展开一条只公开发布过的消息旁的群内讨论进展，核对参与者和原收件状态。分别采集在途动画和减少动态时的画面，核对参与者、方向和状态保持可读。
4. 返回原 Mote，在窄面群聊页展开本群，打开树中的原群内 Thread。
5. 通过窗口握柄扩大浮窗，核对列表与同一原对话同时可见。

Electron 使用隔离的本地资料目录、实际 Desktop App 组件和受控的原会话读入。截图与回执用于评审界面和导航，CLI 投递、真实 Provider 恢复及跨设备验证各有单独证据。正式评审打开回执同目录的完整截图。

## 收件箱分组与重启

运行 `node apps/desktop/scripts/fixtures/mote-discussion-threads/capture.mjs --inbox-organization`。在原 Mote 浮窗用键盘打开本机 Mote 和群聊的行菜单，从共享子菜单创建分组和移动会话。宽面深色核对两条会话的分组标题、组内顺序、全局置顶和操作菜单，从标题改成长名。在窄面亮色改色，核对标题截断、数量和两个独立点击入口，再切到仅头像栏打开管理菜单。收起分组时采样折叠过渡，确认减少动效偏好和全局置顶，悬停底栏查看图标说明。退出隔离的 Electron 后用同一私有资料目录重启，核对分组名称、颜色、两级置顶、折叠、原布局和原草稿，再从 Mote 行菜单打开原 `SOUL.md` 编辑器。原文件内容由私有输入端提供，打开、工作区呈现和 Editor 均由真实桌面调用。操作与呈现见[会话列表组织](../../../../../docs/design/behavior/motes-and-coordination.md#会话列表组织与彼方-mote)和[快捷入口呈现](../../../../../docs/design/presentation/motes-and-coordination.md#mote-快捷入口与当前协调上下文)。

### 从派工记录选择原工作位置

用 `node apps/desktop/scripts/fixtures/mote-discussion-threads/capture.mjs --original-work-locations`。从实际 Mote 的「委派工作」展开原派工并点击「继续原工作」，采集同名页签的不同组和同一页签的不同分区。明暗、宽窄截图均包含完整私有 App。实际选择第二分区后核对原 Workspace／Group／Tab／Region、Run 及未发送草稿。Renderer 使用受控原派工和空间引用，经原 App 与 Store 导航，参见 [Mote 协作行为](../../../../../docs/design/behavior/motes-and-coordination.md#mote-快捷入口与当前协调上下文)。

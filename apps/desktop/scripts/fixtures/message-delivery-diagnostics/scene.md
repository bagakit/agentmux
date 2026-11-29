# Message Tool 可读诊断场景

行为和呈现按 [Message Tool 等待与失败说明](../../../../../docs/design/presentation/agent-capabilities-and-messaging.md#message-tool-的等待与失败说明) 和[原 Prompt 投递凭据](../../../../../docs/design/behavior/agent-capabilities-and-messaging.md#跨重启的-prompt-投递凭据)。

本入口实际挂载 `WorkspaceWorkbench → SessionPane → AgentSessionComposer → SessionMailbox → ComposerOutbox` 与产品 CSS。在每格约 640px 的正常双分屏、320px 的窄双分屏中，键盘打开 Mailbox 的 Outbox，选择原失败消息；查看简洁原因、状态和下一步，再打开技术详情，执行完整诊断复制失败、重试与成功，并保留原草稿与邻侧工作面。覆盖本次准备失败、原操作结果未知、旧通用失败、正在整理上下文的退避等待与尝试耗尽；另覆盖没有旧 error/log 的首次等待，确保只有一段进度且不造失败面板。

`--only=observer` 从 Inputs 打开 Core 已保存的原记录。正文在视觉和阅读顺序中先于工具，时间与工具共用一行，用 Enter 从原消息打开信息浮层，确认焦点进入该浮层、未记录作者仍可读，按 Escape 关闭后焦点回到原按钮。短状态“已保存 · 等待确认”只出现一次。Enter 原位打开原因和下一步，接回与停止各有文字按钮。Space 收起并保留焦点。完整资料复制保留原 key/ref、control、admission、错误及日志。窄栏同时验证减少动态，原 Store 边界提供回执。Native 接纳和 RPC 生命周期由各自原链路验收。`--lead-with-outbox-tools` 恢复旧阅读顺序，`--repeat-outbox-status` 重复短状态，两者分别在对应的实际 Renderer 断言上失败。

`--only=journal-wait` 从 Inputs 选择只有 journal、没有本地队列项的原记录。640 px 深色用键盘，320 px 浅色用受控触摸进入短状态。查验原因、三个原等待操作和技术资料的次序。明确点击停止，在回执返回前收起，收到同 ref 和代次的回执后再打开。保留原焦点、草稿、Session 和终端几何。原 journal 和停止回执由私有 API 提供，真实 Runtime/Core 资格沿挂载消费测试核对。

fixture 仅在 preview API、既有诊断 journal 与 queue store 边界提供已知事实，不制造第二个 owner，不调用真实提交/重试/取消，不操作用户 Session/Run；复制流过产品 clipboard helper 到私有 sink。采图证明真实 Renderer 消费与阅读、键盘/剪贴板结果，不能代签 Core 重试、真实 CLI、安装或整个产品。编译输入身份、截图、操作和诊断原文保存在本轮 capture 目录，独立 Agent 实际打开截图再判断审美通过。

```sh
node apps/desktop/scripts/capture-message-delivery-diagnostics.mjs
```


## 原待发消息的详情

`--only=pending-disclosure` 从原 Message Tool 上方的待发卡片操作同一条 Core 已保存等待记录。640px／320px 分别采集明暗的收起、展开和长资料，窄分屏同时减少动态。用 Enter、Space、鼠标和触摸开合，通过 Escape 从技术区返回同一状态按钮。打开和关闭前后核对两侧草稿、原操作、Session／Run 和终端矩形。复制完整资料经过原 Clipboard owner，并核对保存的技术原文尾部。触摸模式在自身布局内比对几何。

`--repeat-pending-state` 在同一已加载组件中重复状态图标，必须在真实界面的唯一状态断言上失败。收起态状态图标可读到悬停说明，Outbox 用邮箱图标和实际序号。编译清单保留源码指纹。产品预览读取合成回执。

`--only=pending-navigation` 在同一 Message Tool 输入区挂载三条待发。640px 深色保持真实鼠标位置，连续用方向键移动并核对焦点与主卡，点击带序号的邮箱图标打开原第二条。320px 浅色用触摸打开正确条目，同时验证 44px 命中和减少动态。两处均比对原队列、双方草稿、Session 与终端几何。

## 诊断摘要与完整资料（density）

`--only=queued-editor` 从同一 WorkspaceWorkbench 的悬浮待发卡片打开编辑，在 640px 和 320px 分屏中分别采集明暗主题，核对编辑框通栏、底栏命中和原终端几何。窄面采集展开正文的状态，核对原字段、原选区及动作，插入更长正文验证字段内滚动，再用键盘收起并撤销原生输入。真实复制、取消和保存经过现有 Renderer 与队列 owner。窄浅色另外复现保存冲突，检查原编辑稿、字段关联的完整诊断及 Save 同时可达，再从邮箱的同一条 Inputs 记录打开共享编辑器，验证 Escape 取消后原队列不变。

`--only=annotation-editor` 使用[原对话批注工作面](../conversation-annotation-note/entry.tsx)的 SessionPane、Core 阅读投影和产品样式，覆盖 640px／320px 明暗及窄面加草稿失败。选择原文第二处短语、打开批注并输入，核对共享底栏和发送主次。关闭重开后验证原稿，再调用真正的加入草稿入口。窄面检查实际输入的名称、说明与拒绝反馈，共享字段在拒绝后保留节点、焦点、选区及内容。Chromium 的组字开始和撤销在实际输入中执行，带组字标记的 Escape 单独检查。原文位于合成阅读页，私有适配器拒绝 Run 控制，不发送用户消息。

`--only=side-question` 沿[从对话选区发起侧问](../../../../../docs/design/behavior/agent-capabilities-and-messaging.md#从对话选区发起侧问)，使用同一真实 SessionPane、选区工具栏、Derived 确认页、右侧分屏和本机草稿。覆盖 1150px 深色和 640px 浅色减少动态效果的五个操作阶段。私有适配器提供原生会话、消息与创建回执，核对右分屏请求、首条原文与问题以及父草稿的实际追加。

在同一 Outbox 用 `--only=density` 查看带独立旧日志与完整 stack/cause 的原 Core native-environment 等待回执。640px 深色和 320px 浅色中，展开后复制摘要，再测试完整复制失败和成功，用键盘读到原文尾部。摘要保留输入引用、代次和原原因。完整 JSON 保留实际 error 来源引用、Core 回执和独立日志。复制前后 Session、队列和两侧草稿原值保持。验收限已收到的资料。

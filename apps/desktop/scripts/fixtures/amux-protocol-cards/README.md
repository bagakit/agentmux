# amux 协议的源码图审场景

从仓库根运行 `node apps/desktop/scripts/capture-amux-protocol-cards.mjs`。只采实际对话可加 `--conversation`。`AMUX_PROTOCOL_MUTATION` 必须为空，生成器及 Renderer 均核对原 source 与 compiler input 摘要一致。场景复用实际 ActivityView、MobileConversationSurface、Documentation 协议参考、共享消息、生产 CSS 和私有 Electron 捕获方式。

`--a2a-inspector` 聚焦 A2A 原消息 Info。核对默认只呈现正文，键盘打开后正文节点与选区保留，详情与完整原文从原按钮旁查看，332px 的浮窗保持在可视区内，开合时正文和消息行尺寸稳定。移动使用模拟触摸检查 44px 命中区和面板边界。采集明暗、展开中及减少动态终态供独立看图。

本场景只使用 Vite development server 的按需源码转换及临时开发缓存，不调用 `vite.build`、写发行 dist、打包或安装。数据生成测试沿当前源码 Core、内置 Claude reader 与私有 FileStore 取得非空原会话页，核对未改变原 native 文本及未调用 Run 控制；浏览器仅重放这批已绑定的原读取结果。声明不认证作者，示例中的 Browser 身份与时间均为样本。没有模型、用户 App／Run、物理手机或恢复能力的验收结论。

Desktop 和 Mobile 覆盖通用长参数、原请求与次级上下文、来信、事件、页面回答与 Browser 上下文。实际键盘开合时记录正常播放速度的尺寸序列、样式与布局采样，以及减少动态效果下的直接终态。中间帧用同一个 Chromium CSS 时间轴减速取样。另核原 wire Copy、无关重渲染后的原 DOM／Range、受控外层回复草稿和空控制调用。Documentation 场景核对搜索、首屏按需挂载和 Core 同源原文。实际 Renderer 回执记录宽度、主题和横向溢出。呈现合同行为见[对话模式的呈现](../../../../../docs/design/presentation/conversation-mode.md#amux-协议卡片)。

Mobile 对话场景加载原移动外壳与 chrome 样式。短标记检查实际空尾尺寸；Browser 先用触摸唤起同一消息的 Copy／Info，核两枚独立 44px 命中，再打开原声明，核页名及详情宽度。`--conversation --restore-mobile-action-footer` 加载回退样式并在原短标记断言失败，截图回执保留 CSS 的原始与变异指纹。

每轮证据保存在 `.tmp/amux-protocol-cards/visual-*`。`reading.json`、实际 Node／Renderer 输入、PostCSS 导入的 CSS 和所有截图都有摘要。`receipt.json` 标记 `captureOnly` 与 `aestheticReview: not-performed`。独立 Agent 实际打开完整图和中间帧后给出看图意见，候选源码或样式更新时复拍相应场景。

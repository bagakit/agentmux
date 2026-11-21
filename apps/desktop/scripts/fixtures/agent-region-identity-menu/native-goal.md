# Agent 信息卡的原生 Goal

沿[Agent 信息行为](../../../../../docs/design/behavior/agent-capabilities-and-messaging.md)和[信息面板的呈现](../../../../../docs/design/presentation/agent-capabilities-and-messaging.md)核对宽窄工作面中的原生 Goal。

```sh
node apps/desktop/scripts/verify-agent-region-identity-menu.mjs --visual-only --native-goal
```

在一个包含两个 Agent Region 的私有 Space 中，从原 Agent 的 Composer 头像打开状态卡。深色宽 Region 显示当前目标和预算。浅色窄 Region 分别显示带原时刻的未确认样本和已确认没有 Goal。检查多行正文、账号额度分组、刷新与关闭入口。

Electron 渲染实际产品组件和样式。私有 preview API 只提供原 Agent／Run 对应的受控快照。截图用于呈现评审，真实 App Server、CLI 和操作副作用由 Core 验收。

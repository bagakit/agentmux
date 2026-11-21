# Agent Promotion 的原工作面

呈现约束见[接手的中央 Agent 选择](../../../../../docs/design/presentation/session-recovery.md#接手的中央-agent-选择)，业务合同见[伙伴从哪里来](../../../../../docs/design/behavior/companions-from-work.md)。

```sh
node apps/desktop/scripts/fixtures/takeover-flow/capture.mjs --evidence=.tmp/takeover-flow/promotion-review
```

从原 Agent 的菜单进入 Promotion。按顺序看 `02-*` 的进入、默认、新建和短窗，`03-*` 至 `06-*` 的已有 Club 及 Agent 选择，`07-*` 至 `10-*` 的进度、未知和恢复，以及 `13-promotion-retained.png` 和 `14-*` 至 `15-*` 的旧准备和 Main 核对。普通 Takeover 的 `00-*` 用来核对共用入口。新进程的 `11-*` 保留原操作，检查无自动重放。

采集使用实际桌面 Renderer、原菜单、原选择器和 Core 持久空间 owner。会话及 Native 回执是受控 fixture。采集保留截图和 `receipt.json`，审美结论来自独立看图。真实 Host、Core RPC 与接手上下文由 `apps/desktop/test/takeover-flow.config.mts` 的用例覆盖。

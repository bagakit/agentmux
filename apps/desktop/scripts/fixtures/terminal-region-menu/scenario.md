# Agent 终端正文菜单

从仓库根目录执行 `node apps/desktop/scripts/verify-terminal-region-menu.mjs`。脚本输出本次 `receipt.json`，同级 `fixed/` 保存完整截图和该 Renderer 编译输入。行为与呈现分别沿[共享 Agent 菜单](../../../../../docs/design/behavior/agent-capabilities-and-messaging.md#共享-agent-菜单)及[动作层级](../../../../../docs/design/presentation/agent-capabilities-and-messaging.md#共享-agent-菜单的动作层级)。

`*-body.png` 和 `*-conversation.png` 通过真实 `WorkspaceWorkbench` 中的终端、视图切换和对话正文打开同一 Agent 的右键菜单，覆盖亮暗和两种 Region 宽度。`320-dark-mouse-reporting.png` 打开 Terminal info，`320-dark-short-start.png` 与 `320-dark-short-end.png` 展示短窗原菜单和键盘聚焦末项。鼠标、键盘和触摸均由受控 Electron 派发，Renderer 工作面、xterm 缓冲、选区与菜单是真实组件，数据和宿主回调由私有 preview 提供。脚本不启动实际 Agent CLI 或读写用户 Session；截图另由独立 Agent 评审。

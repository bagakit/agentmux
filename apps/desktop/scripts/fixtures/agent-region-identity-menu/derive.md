# 普通 Agent 的 Derive 预览

运行 `node apps/desktop/scripts/verify-agent-region-identity-menu.mjs --visual-only --agent-menu-owning`。实际 `WorkspaceWorkbench → SessionPane → AgentRegionHeader → AgentMenuContent`，从原 Region 的 More 打开菜单。使用 preview Session 和一条配置的多段自定义指令。

宽窗通过指针停留查看右侧原文，窄窗通过键盘聚焦查看上下布局，并进入一次性编辑。核对预览、编辑和返回焦点不会提交动作或影响原终端。对照 [共享 Agent 菜单的动作层级](../../../../../docs/design/presentation/agent-capabilities-and-messaging.md#共享-agent-菜单的动作层级) 看图。

命令只采集私有 Electron 渲染，完整指令和原终端状态保留在该 fixture。真实多来源交付及用户 Run 不在本场景范围。

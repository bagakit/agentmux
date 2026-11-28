# Mote 群请求拒绝详情

运行 `node apps/desktop/scripts/fixtures/mote-memory-profile/capture.mjs --private-chat --group-refusal-source`。

隔离的 Electron 窗口使用生产 Mote Profile、群活动、复制控件和桌面主题。场景打开「群请求与回复方式」，检查已拒绝摘要，展开第一条拒绝的账号和消息，切到窄窗并点击复制消息 ID，确认剪贴板请求携带完整的原 ID。成员访问动作沿生产 Profile 入口交给设置导航，探针核对收到的原应用和托管目标。

受控 API 提供两条原收件及其脱敏状态，桌面探针不写入系统剪贴板或当前用户配置。公共 RPC、真实编译 CLI 和授权边界由 [收件集成测试](../../../../../packages/connectors/test/mote-chat-diagnosis.integration.test.ts) 验证。行为和呈现分别见[授权诊断](../../../../../docs/design/behavior/conversation-channels.md#mote-群请求的授权诊断)及[连接器群详情](../../../../../docs/design/presentation/conversation-mode.md)。

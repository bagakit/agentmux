# Mote 群内 Thread 产品验收

从仓库根目录运行 `node apps/desktop/scripts/fixtures/mote-discussion-threads/capture.mjs --group-threads`。身份、公开消息与群内阅读关系见[协作行为](../../../../../docs/design/behavior/motes-and-coordination.md#内置群聊与-mote-群内视角)，行与树的呈现见[协作呈现](../../../../../docs/design/presentation/motes-and-coordination.md#内置群聊与成员视角)。

1. 从会话栏打开原群，核对已配置的本人头像与「我」。
2. 展开一条只公开发布过的消息旁的群内讨论进展，核对参与者和原收件状态。
3. 返回原 Mote，在窄面群聊页展开本群，打开树中的原群内 Thread。
4. 通过窗口握柄扩大浮窗，核对列表与同一原对话同时可见。

Electron 使用隔离的本地资料目录、实际 Desktop App 组件和受控的原会话读入。截图与回执用于评审界面和导航，CLI 投递、真实 Provider 恢复及跨设备验证各有单独证据。正式评审打开回执同目录的完整截图。

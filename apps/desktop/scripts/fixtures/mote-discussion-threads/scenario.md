# Mote 群内 Thread 产品验收

从仓库根目录运行 `node apps/desktop/scripts/fixtures/mote-discussion-threads/capture.mjs --group-threads`。身份、公开消息与群内阅读关系见[协作行为](../../../../../docs/design/behavior/motes-and-coordination.md#内置群聊与-mote-群内视角)，行与树的呈现见[协作呈现](../../../../../docs/design/presentation/motes-and-coordination.md#内置群聊与成员视角)。

1. 从会话栏打开原群，核对已配置的本人头像与「我」。
2. 在公屏写入草稿，用方向键打开成员的原群内 Thread。分别核对宽面深色和窄面亮色的选中态与原记录。用原 A2A 发件记录确认共享 Reader 显示准确 Mote 名称和头像，另核对只有正文声明的输入。切回群聊时核对草稿。
3. 展开一条只公开发布过的消息旁的群内讨论进展，核对参与者和原收件状态。分别采集在途动画和减少动态时的画面，核对参与者、方向和状态保持可读。
4. 返回原 Mote，在窄面群聊页展开本群，打开树中的原群内 Thread。
5. 通过窗口握柄扩大浮窗，核对列表与同一原对话同时可见。

Electron 使用隔离的本地资料目录、实际 Desktop App 组件和受控的原会话读入。截图与回执用于评审界面和导航，CLI 投递、真实 Provider 恢复及跨设备验证各有单独证据。正式评审打开回执同目录的完整截图。

## 收件箱分组与重启

运行 `node apps/desktop/scripts/fixtures/mote-discussion-threads/capture.mjs --inbox-organization`。在原 Mote 浮窗用键盘打开本机 Mote 和群聊的行菜单，建立自定义分组，移动两条现有会话并置顶群。宽面深色核对分组选择与会话顺序，窄面亮色收起分组后，置顶群继续可见。退出隔离的 Electron 进程，再用同一份私有用户资料目录启动，核对分组、置顶、折叠、原布局和原草稿。操作与呈现见[会话列表组织](../../../../../docs/design/behavior/motes-and-coordination.md#会话列表组织与彼方-mote)和[快捷入口呈现](../../../../../docs/design/presentation/motes-and-coordination.md#mote-快捷入口与当前协调上下文)。

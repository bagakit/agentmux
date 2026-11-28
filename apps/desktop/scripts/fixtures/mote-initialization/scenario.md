# Mote 初始化与 Profile 就地编辑

运行 `node apps/desktop/scripts/verify-mote-initialization-renderer.mjs`。可用 `MOTE_INITIALIZATION_VISUAL_EVIDENCE` 指定截图和几何证据的保存目录。

完整生产 App 和普通 Store 初始化复用原 shared-space-frame 场景。此场景以受控公共数据提供配置、Files、快捷偏好、目录、正常 Goals 与 Schedule 读取和空主对话。原 Mote 有一个持久 Launcher Tab，未有 Main Agent，预选 cck3。故障与恢复由各自的专项 Renderer 场景覆盖。

- 在宽窄、明暗主题下从真实入口打开单个 Mote 的设置和 Edit profile。先拍 Profile 的自然首屏，从当屏的 `Mote settings` 打开并通过 Escape 返回同一入口和滚动位置。合作摘要另拍实际行。
- 检查 Executor 原生开合的中段、结束、快速反向、Enter、Space 与 Tab。使用不预滚的真实输入验证宽窗触发器与弹窗顶边稳定。以减少动态的短窗验证触发标题和首个 Executor 通过原弹窗正文最短滚动一起入视，说明文字保留在随后的位置，随后在窄短窗触发间隔错误和无效保存，验证原正文只滚动到提示可见，重新打开失效草稿时保留入口焦点。检查文件入口、资料底栏换行及保存按钮命中。
- 暂时移除真实 Renderer 的内容高度过渡，复跑同一原生入口，验证中间高度消失。截图中唯一降速的是用于读出中间构图的采样，另记录正常速率的开合布局与样式计算成本。

Profile 输入取消后写入原 Launcher 持久草稿。第二个独立 Electron 进程复用同一私有 profile 和同一编译产物，核对原 Tab 与资料草稿并再次打开。场景以受控公共数据验证 Renderer 和持久工作面，用户的 Agent 和 Run 不参与。

约束来自 [Mote 行为](../../../../../docs/design/behavior/motes-and-coordination.md)、《Profile 与完整 Space》的 [呈现合同](../../../../../docs/design/presentation/motes-and-coordination.md#profile-与完整-space) 和 [独立看图流程](../../../../../docs/guides/agent-visual-e2e-review.md)。

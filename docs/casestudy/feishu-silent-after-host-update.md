# 飞书消息没有回复，桌面原会话仍可用

## 1. 定性与事故等级

P0。macOS arm64 桌面包 `113dbe79e28` 的 Host 启动优化破坏了此前可用的飞书接收能力。用户无法在原连接内修复模块加载故障，触及[健康能力底线](../../AGENTS.md#健康能力与未知状态)。

## 2. 用户可见症状

用户反馈飞书消息没有回复（转述）。现场 Host 启动前已有持久入站记录。检查时原应用配置为 `readiness=ready`，传输为 `unavailable`，原因为 `check-failed`。认证、接收和投递状态均为 `unknown`。最后一条记录早于该进程启动，无法据此确定中断起点。

## 3. 影响面

现场原 Agent Session 仍健康。连接器由 Host 持有，执行中的 Run 不依赖连接器再次加载。隔离复现确认同包四个内置连接器都无法加载，只有飞书有本次用户症状证据。其他平台有无实际业务影响、未入库事件数量、外部是否重投均未知。

## 4. 止血措施

用户可在桌面原会话继续工作，暂时绕开外部渠道。旧包内重试无法补回缺失的模块导出。保留原连接、凭据、绑定、待处理请求和运行中的会话，不重建身份或盲目重发。按[交付指南](../guides/macos-packaging.md)优先在线交接，沿原应用核验接收状态。必须停机时，先说明具体影响并另取确认。

## 5. 引入时间线

以下按 main 上核实过的变更顺序列出。

- `ece1a20ddc7`《perf(host): 为交付入口聚合 Core 模块，在原 ESM 地址按需加载》引入程序复制和启动器替换，先用于单文件便携 Host。测试覆盖 Core 导入和归档回退，未模拟分块从 Host 导入。
- `043f43b3086`《perf(desktop): 将装机 Host 启动文件纳入实际复制与更新身份》把上述替换用于桌面多文件产物，直接引入故障。更新检查核对了复制、摘要与原 Store 拒绝路径，未激活连接器。
- `113dbe79e28`《test(quality): 同步桌面推荐追问样式的质量清单》是现场包基线，源码树与包内记录一致。该提交未改加载逻辑。
- `d81ae937b7a`《test(desktop): 补齐 Host 更新身份探针的 Core 构建输入与发布消费者》在现场包之后校验了依赖解析和连接服务，仍未走打包后的延迟导入。

可用 `git log -L 96,100:apps/desktop/scripts/runtime-application-payload.mjs 113dbe79e28` 与 `git log -L 47,51:apps/host/scripts/host-startup.mjs 113dbe79e28` 复核两处引入点。

## 6. 根因分析

在现场基线，`apps/desktop/electron.vite.config.ts:25` 让 Rollup 把 Host 程序编成 `agentmux-host.js`，四个延迟分块从该地址导入类。打包把程序复制到 `host-program.mjs`，在原地址写入只启动程序的脚本。脚本没有导出原类。飞书首次激活便在 ESM 链接阶段报错，尚未调用 SDK。原生错误节选为 `does not provide an export named 'F'`，`packages/connectors/src/agent/feishu.ts:17–24` 将其归为 `CONNECTION_ADAPTER_UNAVAILABLE`。

当时可复核的验收和评审证据止于 Host 启动和 Core 身份检查，漏掉了[真实消费链](../testing/strategy.md#任务验收与假绿防护)中从延迟分块返回入口的依赖。配置就绪也无法证明接收器还在工作，传输诊断只能把故障收窄到检查失败。

## 7. 改进措施

`638f7b5ce19`《fix(desktop): 保留 Host 编译入口和延迟连接器的真实模块引用》让 Rollup 直接生成 `host-program.mjs` 和引用它的分块，另发出公开启动器 `agentmux-host.js`。桌面打包只替换启动器，便携单文件才保留复制步骤。同一改动修复四处回引，无需维护随编译变化的导出别名。新增一个启动入口生成步骤和对程序文件的检查。归档丢失依然可从原文件启动。其他桌面包和第三方连接器未经此轮验证。

`1fe196e957e`《fix(connectors): 区分接收模块加载失败与平台鉴权失败》和 `7ae4b36d346`《fix(mote): 分开报告对话配置与接收器健康状况》改进了诊断。接收器报告模块不可用时，保留认证未测试的事实。即使配置已就绪，原接收器结束或传输明确不可用时也给出 `receiver-unavailable`。这两项能让人更早发现问题，不能替代修复模块或证明消息已送达。

## 8. 验证

- Host 模块的 `host-startup` 检查已加入延迟分块读写同一导出的场景。从仓库根运行 `node --test apps/host/scripts/host-startup.node-test.mjs`，隔离目录内桌面、便携和归档失效三项通过。
- 在现场包 Electron 与原依赖下，用独立目录保留真实分块和程序导出，切除进程启动段，禁止外网、监听和子进程。旧包 Slack、飞书、Telegram、Discord 的分块分别缺少 `S`、`F`、`T`、`D`。重建候选的程序 SHA-256 前缀为 `d18749233bba`，四个原连接器均可加载。经注册表以缺少传输证明的事件调用，四个都按各自协议拒绝。飞书使用真实 SDK，仅替换网络 I/O，接收器从 `starting` 到 `ready`，关闭成功。
- 变异仅将四个回引改回启动器。四项导出错误全部复现。Slack 注册表返回 `SyntaxError`，其余三个返回 `CONNECTION_ADAPTER_UNAVAILABLE`，飞书 SDK 的模拟 I/O 调用从五次降到零。
- [更新产物验证](../../apps/desktop/scripts/verify-update-payload-identity.mjs)从 Rollup 输出选择反向引用 Host 的延迟模块。在复制后的 App 内以独立进程逐个加载，四项均通过链接并到达原 Store 检查。这一项只验证模块图。SDK 离线收发仍需独立测试。

- 修复后安装签名包 `694cf521c5a`《feat(desktop): 统一对话表格、代码和 Mermaid 的源码与图片复制》，Desktop 与 Host 均实载该候选。原 Native 实例和活跃 Run 保留，原连接修订不变。随后，同一飞书应用的认证、长连接和接收器都已就绪。在安装原件中再次验证了四种连接器的加载与传输证明检查。
- 一条新私聊持久入站，原主会话接受，原 Run 连续性已确认。对应回复的唯一分片取得平台确认。入站到回复入队用时约 95 秒，[回复入队](../../packages/connectors/src/publication-store.ts)到确认用时约 0.85 秒。平台确认不能证明收件人已读。

## 9. 遗留

历史中断期间未入库的消息是否补投仍未知，不能据此自动重发。现场连接有历史恢复异常，收件观察仍显示 `unknown/check-failed`。[接收器观察](../../packages/connectors/src/connection-receivers.ts)将接收、恢复扫描和旧派发异常合并，无法从这一项区分当前收件与历史失败。要验证某次收发，分别核对同一条新事件的持久入站、原会话准入和[回复回执](../specs/connection-protocol.md#宿主接入与可用性)。本次没有证据把入队前的全部时间归因于模型或某个队列。

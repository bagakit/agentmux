# Terminal 外观：palette、OSC 颜色回复与主题边界

本文说明终端外观的当前源码机制：完整 ANSI palette 由谁定义，Desktop 主题与 TUI 自身表面的边界，以及 OSC 10/11 颜色查询由谁、在什么时机回复。字节通路、附着与输入见 [Terminal 运行时](terminal-runtime.md)；本文不声明某个安装或运行实例已通过验证。

## 外观所有权

物理终端通路只传输字节、尺寸与生命周期，不承载主题（见 [Terminal 运行时《端到端链路》](terminal-runtime.md#1-端到端链路)）。外观相关的事实分别由以下位置持有：

| 关注点 | Owner | 源码入口 |
| --- | --- | --- |
| xterm theme（终端外观 `ITheme`） | Renderer，取自共享 palette | [terminal-theme.ts](../../apps/desktop/src/renderer/src/lib/terminal-theme.ts)、[terminal-palettes.ts](../../packages/client-ui/src/theme/terminal-palettes.ts) |
| App chrome（产品外框视觉） | Desktop 应用外框，与终端外观分开 | `terminal-theme.ts` 的边界说明 |
| OSC 10/11 回复所用的前景／背景色 | client-ui 的共享 palette，经 `setTerminalViewColors` 注入 Main | RuntimeController／IPC、`terminal-palettes.ts` |
| Agent 的 OSC 10/11 回复（无论 Renderer 是否附着） | `RuntimeController`（Main） | `publish` / `observeTerminalColorOutput` / `replyToAgentColorQuery` |
| 普通 terminal 的 OSC 10/11 回复（Renderer 在场） | Renderer 的 xterm parser handler | [terminal-capability-replies.ts](../../apps/desktop/src/renderer/src/lib/terminal-capability-replies.ts)、TerminalView |

`terminal-theme.ts` 的注释概括了这一分层："App chrome owns product surfaces, xterm owns terminal appearance, and the PTY/CtxMux path owns bytes only."

## 完整 ANSI palette

终端外观由一份完整的 `ITheme` 决定，唯一来源是 `packages/client-ui/src/theme/terminal-palettes.ts`。`TerminalPalette` 类型要求 23 个键：`background`、`foreground`、`cursor`、`cursorAccent`、`selectionBackground`、`selectionForeground`、16 个 ANSI 角色（`black`…`brightWhite`），以及 240 色的 `extendedAnsi`（索引 16–255）。`apps/desktop/test/terminal-theme.test.ts` 断言每个 catalog palette 恰好 23 个键、`extendedAnsi` 恰好 240 项，不允许残缺的 palette。

当前 Graphite 的默认值：

- `background: '#000000'`：Graphite 稳定的纯黑工作面。
- `foreground: '#ffffff'`。
- `cursorAccent: '#000000'`：与工作面一致。
- `black: '#1d1f21'`：ANSI 黑，与工作面是两个不同的角色。

## 主题边界

- Desktop 选定工作面并提供完整的 16 色角色。TUI 用 ANSI 背景自行区分 composer、消息块、指令与警告。Desktop 不解析内容来改写 palette，也不为单个 Provider 切换颜色。
- OSC 10/11 报告当前 palette 的真实前景和背景。Renderer 与 Main 共享该 palette，所以同一个 Run 在附着前后看到一致的宿主颜色。查询背景时返回工作面颜色，不能用 ANSI 黑代替。

## OSC 10/11 回复的编码

回复格式在 `apps/desktop/src/shared/terminal-osc-color-query.ts`：`cssColorToOscRgb` 把 `#rrggbb` 转成 16 位的 `rgb:RRRR/GGGG/BBBB`（每字节重复为 4 位十六进制），`terminalOscColorQueryReply` 按 slot 10／11 选前景或背景并加上 OSC 终止符。`terminal-osc-color-query.test.ts` 锁定这一格式，例如 `#000000 → rgb:0000/0000/0000`。

## OSC 回复的时机

Codex 可能在 Renderer 尚未附着时就发出 OSC 10/11 查询。如果在 Core 完成自己的终端握手（`client.ts` 的 `ensureTerminalHandshake`）之前抢先回复，回复会与握手争用同一个 ctxmux 输入 cursor。回复因此分两条路径，并且回放中的旧查询不回复。

### Agent：Main 缓冲，Session ready 后再回复

`RuntimeController.publish`（`runtime-controller.ts`）用 Core 已解码的实时文本识别完整或跨块的查询。只有重连快照中超出已发布游标的原始尾段需要流式解码。普通输出没有 OSC 起始、也无需保留或清理分片时，扫描直接返回。分片在 `terminalColorQueryRemainders` 中仅保留原 Host、Run、未完成文本和字节末端。实时帧与重连尾段都用原字节起点核对末端，只将连续字节送入同一次查询解析。行为见[当前网格与终端协议回复](../design/behavior/terminal-reading.md#当前网格与终端协议回复)。

- Main 尚未从 `agent-session` 取得该 Host、Run 对应的 Agent Session 身份时，先暂存回复。合并后超过 4 KiB 就不追加本批。这里的 ready 只表示 `readyAgentColorQueryRuns` 已有回复目标，不证明 Agent 可接受业务输入。
- Core 发布 `agent-session` 事件后，该 Run 标记为 ready，暂存的回复经 `replyToAgentColorQuery` 写回。写回调用 `RuntimeController.write(…, 'terminal-protocol')`，与按键、粘贴共用 Host 在途 owner，不另开连接准备（见 [Terminal 运行时《输入顺序与等待成本》](terminal-runtime.md#12-输入顺序与等待成本)）。
- Run 结束或被移除时清理这三张表。

回归测试 `apps/desktop/test/runtime-controller.test.ts` 的「answers split Codex color queries only after Core publishes the ready Agent Session」先发一个跨两个 chunk 的 `OSC 10;?;?` 查询，断言 `writeAgent` 未被调用；发布 `agent-session` 后，断言当前前景／背景色的 OSC 回复被写回。测试以同一共享 palette 的 Graphite 纯黑背景核对 Main 的回复，不另存一套颜色示例。

### 普通 terminal：Renderer 回复，回放不回复

[TerminalView](../../apps/desktop/src/renderer/src/components/TerminalView.tsx) 为两类视图安装 [`installTerminalOscHandlers`](../../apps/desktop/src/renderer/src/lib/terminal-capability-replies.ts)。

1. slot 10／11 的数据不构成受支持的查询时返回 `false`。合法查询由 handler 消费，避免 xterm 重答。
2. Agent 查询由 Main 负责。只有 `session.kind === 'terminal'` 时，Renderer 才经 `framing.effect` 安排回复。
3. 普通终端按整条指令的实时归属执行动作。历史与恢复片段仅参与显示，待修复的实时片段要等归属确认，不能因刷新结果含有同一字节就重答。写回还受 `canControlRun` 约束，详见[历史 Run 只读](terminal-runtime.md#51-历史-run-只读)。

## 防回归测试

| 故障／风险 | 防回归测试 | 断言要点 |
| --- | --- | --- |
| Graphite 工作面或 cursor accent 偏离稳定纯黑 | `apps/desktop/test/terminal-theme.test.ts` | Graphite `background === cursorAccent === '#000000'`；`black === '#1d1f21'` 且与工作面不同 |
| palette 残缺导致 TUI 无法分层 | `apps/desktop/test/terminal-theme.test.ts` | 每个 catalog palette 恰好 23 个键，`extendedAnsi` 恰好 240 项 |
| OSC 抢答争用输入 cursor，或 Session 未 ready 即回复 | `apps/desktop/test/runtime-controller.test.ts` | ready 前 `writeAgent` 未调用；ready 后写回共享 Graphite 前景／背景色 |
| 分片查询漏答、重复答或跨缺口误答 | `apps/desktop/test/runtime-controller.test.ts`、`apps/desktop/test/terminal-osc-color-query.test.ts` | 连续分片只回答一次。实时和重连缺口后的完整新查询仍能应答 |
| replay 中的旧查询被再次注入当前进程 | 核对 `terminal-capability-replies.ts` 的 `framing.write` 与 TerminalView 的恢复范围。用 `terminal-osc-color-query.test.ts` 单独核对查询解析 | 历史不回复。malformed 与改色指令不产生查询回复 |
| OSC 回复格式漂移 | `terminal-osc-color-query.test.ts` | 16 位 `rgb:RRRR/GGGG/BBBB` 形式 |

本表列出回归意图，测试存在不代表本轮候选已通过；整体 oracle 与证据范围见[测试策略](../testing/strategy.md)。

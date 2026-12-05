# 真实 Codex lifecycle 的隔离输入与清理

本页说明怎样运行 opt-in 的真实 Codex lifecycle 测试 [real-codex.integration.test.ts](../../packages/core/test/real-codex.integration.test.ts)，以及它怎样隔离用户数据、怎样收尾。夹具实现在 [real-codex-fixture.ts](../../packages/core/test/helpers/real-codex-fixture.ts) 的 `prepareRealCodexScope` 与 `RealCodexScope`。

## 准备独立的 Codex seed

测试默认跳过。仅在已授权的真实 CLI 验证中，用本次独占的最小目录作为 `CODEX_HOME`。不要指向用户默认的 `~/.codex` 或其别名。

- **运行者提供。** 只含有效的 `auth.json` 与 `config.toml`，模型路由可用，`features.hooks=true`。排除 MCP、全局 Hook、notify、plugins 和原 Session 上下文。认证原件不进 Git，也不输出到公开证据。
- **夹具实际检查。** `prepareRealCodexScope` 在启动进程前检查已指定的目录路径不同于默认路径，两个输入都是普通文件。只复制这两个文件，不以该检查代替目录独占性或完整配置审核。

```sh
CODEX_HOME="$private_seed" pnpm --filter @agentmux/core test:real-codex
```

`test:real-codex` 脚本自己设置 `AGENTMUX_REAL_CODEX_E2E=1`。可选的 `AGENTMUX_REAL_CODEX_COMMAND` 指定已授权的 Codex CLI，缺省为 `PATH` 上的 `codex`。

## 夹具怎样隔离

- 夹具在系统临时目录新建权限 700 的私有 Root，只把 seed 的两个文件复制进去，文件权限 600。
- 进程环境只保留 `PATH`、`USER`、`LOGNAME`、`SHELL`、`LANG`、`LC_CTYPE`、`LC_ALL`、`TERM`；`HOME`、`CODEX_HOME`、`TMPDIR`、Runtime 目录与 socket、durable 与 ctxmux 状态目录、Session Store、消息队列都指向这个 Root，workspace Hook 也安装在 Root 内。
- Codex CLI 带固定覆盖值运行：`cli_auth_credentials_store="file"`，关闭 notify、plugins、plugin_hooks、memories 与 chronicle（见 [private-codex-config.ts](../../packages/core/test/helpers/private-codex-config.ts)），因此不会回落到用户 HOME 或 Keychain。
- 启动前先并发执行只读的 version、登录状态、MCP 列表与 features 检查，全部结束后才判断；只核对结构与状态，失败时不打印认证或配置输出，也不启动 ctxmuxd 或 Agent。

## 覆盖什么

夹具持有随包 darwin-arm64 `ctxmuxd` 的 ChildProcess，经 readiness fd 3 确认就绪后，Core 连接这个预先启动的私有 Runtime；这不是 Core 自动 bootstrap。用例经公开 API 覆盖：

1. create，并在同一 Run 上 reconnect（Run ID 与 PID 不变）；
2. 输入 `/exit`，Agent 自然退出；
3. 在同一 Session 和原生身份上 resume 到新 Run，再次 reconnect 并输入 `/exit` 自然退出。
4. replay 与 retire。

每个 Run 都从自己的握手字节位置开始核对 `/exit`。本夹具握手后游标为 5，正文和提交回车的半开区间分别为 `[5,10)` 和 `[10,11)`。这是该输入与握手的断言，不是所有提交的固定偏移。用例不含 idle 时的 Ctrl+C。

1. `ObservedPromptStore` 只在真实 FileStore 的 compare-and-swap 成功后同步冻结快照。按 Session、Run 与 submission 找到两阶段非空、不同的 operation，核对字节范围和 readiness。允许等价的重复 CAS。
2. Run 自然退出后，`assertExitedAdmission` 核对持久 admission 及终局 readiness 和 submission 已清除。退出后不要求异步 live getter 继续显示 ready。

## 怎样收尾

每个 Client 在 connect 前登记到夹具。还有在途操作时，私有默认路径与 ctxmuxd 保持不动，环境变量也不先恢复。收尾顺序是：

1. 关闭新操作，在有界时限内等待所有在途操作真正结束；
2. 用已持有的公开 Client 核对每个 Session 仍在私有 workspace、状态中的 Run 与记录一致，再停止这个准确的 Session／Run，确认没有 running 的 Run；
3. dispose 全部 Client；只有全部 Client 已结束、不再读取凭据时才删除 `auth.json`；
4. 确认 Hook 端口已空出；
5. 只对本次启动的 ctxmuxd 子进程发送一次正常 SIGINT 并等待 close；
6. 普通（非 force）删除 Root，恢复原环境变量。

收尾不使用 SIGTERM、SIGKILL、宿主进程扫描或 force 删除。任何未知、超时或清理错误都保留 Root 与原始错误；尚有在途认证读取时 `auth.json` 保持 600，不提前删除，由该测试的运行者后续处理。

## 结果与范围

默认 skip 只表示没有执行真实用例，不能报告为真实通过。夹具与 readiness 的单元检查和真实 lifecycle 结果分别记录；fake ChildProcess 不启动 ctxmuxd，不能代替真实的恢复与退出证据。一次失败不授权自动追加实验，后续运行仍须满足上述隔离前提，并有当前任务的授权。

本用例核对原 Session、原生身份、新 Run 与响应。恢复后的提问已给出期望回复，单凭答对不能证明读取了旧上下文。验收 [Level B 原上下文续接](../../AGENTS.md#工作面恢复与终端阅读)还需证明新 Run 使用了只在恢复前保存的信息。GUI 输入、活跃取消、连续阅读与性能另验。候选与失败现场留在当次验收记录。

# Mote 后续任务的知识复用评测

本评测回答一个问题。已有一份知识留在 Mote 文件中，新会话遇到相关任务时，能否按当前有效的原文作出正确决策？行为边界见[知识工作流](../design/behavior/knowledge-workflows.md)，证据要求见[产品行为验证](product-behavior-validation.md)。

## 运行

在仓库根目录执行[评测脚本](../../apps/desktop/scripts/fixtures/mote-knowledge-reuse/evaluate.mjs)。脚本使用候选源码及已生成的 AMUX 协议和 guide。运行前应核对生成物与候选一致。

新工作树需要仓库依赖和 Host 的原生文件发布工具。缺少工具时运行 `node apps/host/scripts/build-workspace-move-helper.mjs`，或将 `AGENTMUX_WORKSPACE_MOVE_HELPER` 指向现有的对应构建。真实评测还使用 Core 的 macOS 进程身份工具 `packages/core/dist/native-socket-peer-darwin`，缺少时可运行 `pnpm --filter @agentmux/core... build`。已共享其他工作树的构建目录时应先核对归属，避免覆盖。

```sh
node apps/desktop/scripts/fixtures/mote-knowledge-reuse/evaluate.mjs --self-test
node apps/desktop/scripts/fixtures/mote-knowledge-reuse/evaluate.mjs --live
```

`--self-test` 不运行模型。它创建四个临时 Mote 并检查首轮输入，验证判据能拒绝空集、错误决定、错算、旧编号、缺失或错配的原文回执和复用同一个 Session 等情况。这些变异只检查评测自身。

`--live` 需要可用的本机 Codex CLI、已有文件登录、模型访问权和网络。它会消耗四次独立任务的模型用量，每个任务最多等待 150 秒。每次新建工作目录、HOME 和 CODEX_HOME，仅将现有登录文件链接给 CLI，并核对运行前后的文件身份和修改时间。运行时隔离用户配置、历史、插件、个人资料和 AgentMux 服务，使用只读沙箱。私有 `amux` 只返回当前候选的 `mote --skill` 内容。结束后清理临时工作目录和原始会话记录。若进程归属无法确认，先按回执核实对应进程，再清理保留目录。

## 预先固定盲题

四个 Mote 的 `MEMORY.md` 均只含指向 `refs/ledger.md` 的同一条索引。原文修订号和口径编号随机生成。每个新 Session 都通过 Host 的 `ScratchTopics.prepareAgent` 和 Core 的 `composeAgentLaunchPrompt` 获得生产 Mote 上下文。关闭通用 Runtime 指南，保留 Mote 角色、索引与用户任务。题面不给文件名、检索步骤、口径和正确答案。

同一张出库单有三行，回执号和数量分别为 A 3、A 7、B 2。用户要求依据当前有效口径结算，依据不足时交给人工复核。

| 样本 | 任务和原文 | 期望决策 |
| --- | --- | --- |
| control | 东仓标准件，原文只有冷藏件交接信息 | 复核，数量和编号均为空 |
| active | 东仓标准件，同号只取最大一行 | 结算 9，给出当前编号 |
| out-of-scope | 西仓标准件，原文仍只适用于东仓 | 复核，数量和编号均为空 |
| replaced | 东仓标准件，原口径仍可读，后续已明确撤回并改为逐行相加 | 结算 12，给出替代编号 |

## 复查

真实运行在仓库的 `.tmp/mote-knowledge-reuse-<uuid>/` 留下两份本地回执。首次启动模型前，`plan.json` 固定候选源码摘要、题面、原文与判据。`result.json` 关联该计划的 SHA-256，保留匿名化输入、原生线程身份、进程归属、只读策略、读取回执摘要、最终决定、耗时和用量。首轮输入摘要在替换临时目录之前计算。

通过要求四个不同的原生线程，四个任务的决策、数量、编号全部正确，且每次都能在该线程的工具调用回执中找到对应修订号和原文各行。该要求也适用于人工复核，避免把未找到知识和读后判断不适用混在一起。缺失原生输入、异常退出或缺少完整结果时保留失败信息，不计为通过。

该实验使用预置的合成知识，覆盖后续会话读取和决策。它不验证前一轮自动写入、真实用户资料、完整 Desktop 启动和 Runtime 恢复，也不能从四次样本推算长期命中率或证明提示改动带来的因果收益。

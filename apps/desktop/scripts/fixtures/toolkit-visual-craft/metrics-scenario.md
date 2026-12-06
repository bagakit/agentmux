# Toolkit 底栏指标采图

在私有 Electron 窗口挂载产品的 Toolkit 底栏、Performance 设置与浮窗。主机指标、设备在线状态、Agent 原生历史页和脚本回执由 fixture 控制。公共调用与真实采样由 `verify-toolkit-status-metrics.mjs` 分别验证。

从仓库根目录运行下面的命令。每次采集保留独立目录。

```sh
node --input-type=module <<'JS'
import { readFile, mkdir, mkdtemp } from 'node:fs/promises'
import { resolve } from 'node:path'
import { captureCraft } from './apps/desktop/scripts/fixtures/toolkit-visual-craft/capture.mjs'
const root = process.cwd()
const directory = resolve(root, '.bagakit/design/toolkit-status-metrics')
await mkdir(directory, { recursive: true })
const evidence = await mkdtemp(resolve(directory, 'run-'))
await captureCraft({ root, evidence, bind: file => readFile(resolve(root, file)), proofFiles: [], mode: 'status-metrics' })
console.log(evidence)
JS
```

依次观察原宽窗数值、同时选择整机与 App、Runs 内存后的宽窗数值、缩窄后的首批绘制、窄窗稳态、显式打开 Performance 与更多工具后的可读性，以及稳定后的明暗设置。采集核对原入口边界和打开浮窗时的焦点转移，PNG 仍需独立 Agent 查看。 [底栏指标呈现](../../../../../docs/design/presentation/settings-and-observation.md#toolkit-底栏指标) · [独立看图评审](../../../../../docs/guides/agent-visual-e2e-review.md)

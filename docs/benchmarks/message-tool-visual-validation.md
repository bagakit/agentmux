# Message Tool 视觉验证方法

## 目标

同一轮保留断连目标对照，并补充健康目标工作面。完整截图由未参与实现的 Agent 逐帧查看，采图回执不能替代审美结论。

## 运行

在目标 worktree 生成新鲜 demand dist。

```sh
node node_modules/typescript/bin/tsc -p packages/demand/tsconfig.build.json
```

使用隔离 Electron 运行 Composer 场景。

```sh
ELECTRON_OVERRIDE_DIST_PATH="$DIST" \
  node apps/desktop/scripts/verify-agent-region-identity-menu.mjs \
  --visual-only --composer-stream
```

其中 `DIST` 指向本机隔离 Electron dist。不要提交 dist 副本、Electron 缓存或截图副本。

## 场景

- 先运行原始场景，保留 `Agent session unavailable`、SSH 断连和恢复动作的完整截图
- 再在私有 fixture 中将第二个 Region 绑定到已确认健康的 Session，形成单健康目标的双 Region 工作面
- fixture 改动只用于本机采图，复拍后恢复原文
- 覆盖 `short`、`long`、`composition`、`references`、`image`、`model` 六帧

## 验收

- 回执包含 `passed=true`、`captureOnly=true`、`userRunTouched=false`
- `cleanup.rootRemoved=true` 且没有遗留 Electron 进程或私有编译目录
- 逐张查看完整 PNG，记录输入区、终端历史、中文组字、引用芯片、图片状态和模型控件
- 单独记录健康工作面与断连工作面的视觉结论，不能用健康截图覆盖断连对照
- 过程截图和回执只保留在本机证据目录

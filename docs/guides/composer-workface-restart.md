# Composer 重启验证

用[重启脚本](../../apps/desktop/scripts/verify-composer-workface-restart.mjs)验证普通退出后能否在原工作面继续编辑草稿。先选择候选，在仓库根目录运行下面的命令。

| 变量 | 取值 |
| --- | --- |
| `COMPOSER_PROOF_APP` | 按[打包指南](macos-packaging.md)生成的已签名 macOS 应用路径，或在独立干净工作树完成 Desktop 构建后使用 `--built` |
| `COMPOSER_PROOF_COMMIT` | 候选源码的完整 40 位 Git 提交哈希，使用 `--built` 时与当前 HEAD 一致 |
| `COMPOSER_PROOF_EVIDENCE` | 尚不存在的证据目录，脚本会创建该目录并写入 `receipt.json` |

```sh
node apps/desktop/scripts/verify-composer-workface-restart.mjs \
  "$COMPOSER_PROOF_APP" "$COMPOSER_PROOF_COMMIT" "$COMPOSER_PROOF_EVIDENCE"
```

## 怎样判断恢复成功

两种候选先分别核对来源。签名包检查原标识与私有副本的签名。`--built` 要求干净工作树，按打包清单准备私有目录，核对 Renderer 清单中的实际文件，记录 Main 和 Renderer 摘要，退出后再查构建身份。构建目录相同不能证明两次加载了同一候选。

在同一私有用户目录和 Runtime 上做两次独立启动。按以下证据判断是否恢复。

| 阶段 | 核对的事实 |
| --- | --- |
| 首次启动 | 通过公开 Agent 入口创建，记录原 Tab、Region、Session、Run 与 PTY PID。在消息编辑器和标题区的持续推进编辑器分别写入不同草稿，等 Main 确认保存。全程不启用安排。 |
| 正常退出后重开 | 两次 App PID 分开记录。在原 Tab 和 Region 看到同一编辑器与原稿，核对原 Session、原 Run 和同一个仍健康的 PTY 进程。重新打开持续推进表单，确认仍显示原稿。只读到存盘草稿或另建同名窗口都不够。 |
| 继续操作 | 核对消息动作区，用按钮和 Escape 各关闭一次原邮箱，再确认草稿仍在。 |

## 清理与范围

只清理本轮副本拥有的资源。按该副本写出的 launchd 注册核对可执行文件、Store 和 Runtime，注销私有 Host，再确认无残留进程并移除私有目录。检查 `receipt.json` 的 `phase`、`passed` 和 `cleanup`。界面恢复成功但清理未确认时不能报告通过。保留失败诊断与 `retainedRoot` 路径，不能扩大清理范围。

这个场景消费真正的 Main、preload、Renderer 和 Core，Agent 进程由私有命令行夹具提供。适用范围是 Composer 布局与入口的普通重启，真实厂商交互、异常退出和断电分别取证。宽窄布局、视觉和样式变异沿[验收策略](../testing/strategy.md#体验阅读品质与已交付优化)及[邮箱实景](../../apps/desktop/scripts/fixtures/mailbox-badge/scene.md)。

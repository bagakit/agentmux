# Composer 重启验证

这条验证可使用已签名的 AgentMux macOS 产品包，或当前干净 checkout 的 Desktop 构建。两种入口都接收完整源码提交和新的证据目录。签名包的构建与安装沿[打包指南](macos-packaging.md)。

```sh
node apps/desktop/scripts/verify-composer-workface-restart.mjs \
  "$COMPOSER_PROOF_APP" "$COMPOSER_PROOF_COMMIT" "$COMPOSER_PROOF_EVIDENCE"
```

签名包先核对来源标识，复制后核对签名。两个入口共用同一流程，在独立用户目录和 Runtime 上启动两次。第一次通过公开 Agent 入口创建原对象，通过实际编辑器写入草稿并等主进程保存。普通退出后，第二次启动必须显示原 Tab／Region 中的编辑器、原草稿及原 Session／Run，系统中仍是同一个 PTY 进程。验证用按钮和 Escape 各关闭一次原邮箱，再核对草稿。回执记录来源、两个 App PID、原对象、恢复结果和清理。

在独立干净 checkout 完成正常 Desktop 构建后，可以传入 `--built` 代替应用路径。验证沿正式打包的运行时文件清单准备私有目录，使用同一流程验证 Main、Renderer、原工作面与两个操作区。回执记录实际构建文件的摘要。

清理沿本轮副本写出的 launchd 注册运行。核对可执行文件、Store 和 Runtime 后注销私有 Host，再确认进程退出并移除私有目录。准备或清理失败保留诊断，无法确认的目录保留路径。

这个场景消费真正的 Main、preload、Renderer 和 Core，Agent 进程由私有命令行夹具提供。适用范围是 Composer 布局与入口的普通重启，真实厂商交互、异常退出和断电分别取证。宽窄布局、视觉和样式变异沿[验收策略](../testing/strategy.md#体验阅读品质与已交付优化)及[邮箱实景](../../apps/desktop/scripts/fixtures/mailbox-badge/scene.md)。

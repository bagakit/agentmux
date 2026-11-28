# Browser 工具栏显隐预览

场景走生产 App 的 Browser 工具栏，从 More 打开原 Browser tools 并展开 Browser bar。宽 Pane 勾选 Screenshot 后查看原工具栏，使用 Escape 和关闭 Browser tools 恢复。再把第二个原生网页放在相邻 Region，在窄分割与 `prefers-reduced-motion: reduce` 下检查 More、地址、Close split、相邻工具栏与显式保存。私有 IPC 异常模拟一次保存失败。错误与可命中的重试必须同时落在原面板的裁剪视口内，保留原按钮焦点和外层滚动位置，再从原按钮重试。原 CLI Settings 查询和第二个 Electron 进程核对偏好与原 Browser 身份。

```sh
node apps/desktop/scripts/verify-browser-profile-survey-workface.mjs --case toolbar-preview
node apps/desktop/scripts/verify-browser-toolbar-preview.mjs
```

截图分别来自生产 Renderer 和原 Browser 的 WebContents。两者各自为完整捕获，没有合成或安装用户应用。浏览页面由本地夹具提供，输入通过真实 Chromium CDP。界面约束见[交互](../../../../../docs/design/behavior/browser-workface.md#browser-工具栏显隐预览)和[呈现](../../../../../docs/design/presentation/browser-workface.md#browser-工具栏显隐预览的呈现)。

# 共享输入器的逐张图片准备反馈

场景复用原 Workbench、SessionPane 和 AgentSessionComposer，使用仓库中三张设计图片触发真实的多项粘贴。在原草稿编辑位置等待，先确认第二张的保存，采集中间帧后取消第三张并确认第一张。宽、窄、减少动态效果分别检查原工作面和完成后的缩略图。图片就绪后在首图前按 Shift+Enter，再用真实按键输入文字，核对新文字与两张图片都在新行，原正文保留在上一行。受控的是本机保存回执的先后、图片 reader 和 Session 上传回执。真实剪贴板 OS 权限及远端网络由各自 owner 验证。

有选区时立即粘贴并换行，真实键入的文字在保存前后均留在下一行。保存期间浏览输入历史，当前预览保持原样，返回原稿时图片可见，撤销恢复插入前的原稿。

目标见[输入框图片](../../../../../docs/design/presentation/conversation-input.md#输入框图片)与[粘贴和草稿](../../../../../docs/design/behavior/conversation-input.md#message-tool-粘贴保持光标与草稿)。

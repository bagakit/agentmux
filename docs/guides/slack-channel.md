# 在 Slack 频道里连接已有 Agent

在同一个工作区为一个 AgentMux Host 准备一个专用 Slack 应用。启用 [Socket Mode](https://docs.slack.dev/apis/events-api/using-socket-mode/)，创建带 `connections:write` 的应用令牌。给机器人加上 `app_mentions:read`、`users:read`、`channels:read`、`groups:read` 和 `chat:write`，在 Event Subscriptions 订阅机器人事件 [app_mention](https://docs.slack.dev/reference/events/app_mention/)。安装或重新安装应用，把机器人邀请到目标频道。不要在另一个接收器上同时使用这个应用，Slack 可以把事件分给任一条连接。

打开 Settings → Connectors → Agent Connectors → Slack。分别填写机器人令牌 `xoxb-…` 和应用令牌 `xapp-…`。保存后核对工作区和机器人，App ID 按顺序列出工作区、应用和机器人 ID。编辑时两项留空就会保留原凭据，替换时同时提供两项。登录凭据留在原 Host，配置只引用它们。若使用 CLI，可通过 `amux connection credential identify --adapter slack --secret-stdin` 核实机器人，再用 `amux connection credential store --operation-id ID --secret-stdin` 保存。两次都从标准输入读取同一个令牌对，机器人令牌在前，应用令牌在后，中间用一个空格分隔。不要把令牌写进命令行、配置或日志。用 `amux connection configure --input -` 提交机器人识别结果中的准确 application、凭据引用 credentialRef 和连接配置。机器人验证通过和 Socket Mode 已接通是两件事。

先核对原应用、已加入的频道和成员。将下列占位符替换成同一次读取的连接 ID、修订号、频道 ID 和绑定 ID。

```sh
amux connection ls
amux connection test --connection CONNECTION
amux connection room ls --connection CONNECTION --revision N
amux connection room get --connection CONNECTION --revision N --room CHANNEL
amux connection room members --connection CONNECTION --revision N --room CHANNEL
```

用现有 Agent 的群绑定入口或 `amux connection bind --input -` 选择准许共享的原 Session 和频道。绑定会发布连接提示，并开始向全频道共享此后可见的普通对话。用 `amux connection grant --input -` 对原应用下准确的 `user_id` 授予 `input`。仅有频道成员身份不授予输入或权限决定权。

在已绑定频道中明确 @ 机器人进行文本输入。助手输出按原绑定发布到频道。用原回执核查收件和发布，遇到未知结果先查原操作，避免重复发送。

```sh
amux connection ingress inspect --ingress INGRESS
amux connection delivery ls --connection CONNECTION --binding BINDING --binding-revision N
amux connection delivery inspect --operation-id OPERATION
```

本接入只处理工作区内的普通频道文本和明确提及，回复发布到频道。私信、跨工作区共享频道、上传文件、原生按钮和生成邀请链接均未开放。查看[渠道交付合同](../design/behavior/conversation-channels.md#共同来源与双向交付)。

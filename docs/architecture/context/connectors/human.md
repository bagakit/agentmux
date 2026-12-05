# 用户身份连接器

[总览](../README.md) · [Human Context](../human.md) · [Agent 身份连接器](agent.md)

[用户身份适配器](../../../../packages/connectors/src/human/index.ts)在给定用户账号下执行受限的平台操作。实现 [UserContextChannel](../../../../packages/core/src/context/human.ts) 是它为 Human Context 提供的一项接口。资料、订阅、已阅位置和代办批准由接口之外的原系统管理。

当前[飞书用户适配器](../../../../packages/connectors/src/human/feishu.ts)在一次操作内固定同一用户令牌，核对平台返回的用户 ID，再读指定会话或发送经批准的原文。身份改变、权限不足或凭据过期都不能借用应用身份继续。配置与权限边界见 [amux context](../../../../packages/core/guides/modules/context.md)。

以本人名义发送时，AMUX 在平台写入前占用原批准。账号、会话、发送者或回执正文与批准矛盾时，保留未知结果，只能核实原操作。对平台消息的解析可以复用[中立协议](../../../../packages/connectors/src/adapters/feishu/protocol.ts)，用户令牌只能在用户身份实现内使用。

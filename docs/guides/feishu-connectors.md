# 飞书和 Lark 第三方连接器

内置连接器用 App Secret 连接自建应用。企业有自己的身份系统时，可以在仓库外构建第三方连接器，由部署方注册到托管 Host。普通安装无需安装身份组件。

## 在原 Host 上检查

原用户或设备执行 `amux connection credential discover`。只有 `hostIdentities` 中出现 `adapterId` 为 `feishu` 的条目时，才能使用该条目声明的身份格式。格式可用不代表身份有效。

按照第三方连接器的说明准备身份描述。通过受保护的标准输入交给 `amux connection credential identify --adapter feishu --secret-stdin`，核对返回的应用和域。接入新连接时使用 `amux connection credential enroll --adapter feishu --operation-id OP --secret-stdin`。原操作结果未知时，用 `amux connection inspect --operation-id OP` 核对回执。详见[连接协议](../specs/connection-protocol.md#凭据)。

已有连接缺少原连接器时，内置飞书的 `connection test` 会报告 `credential-format-unsupported`。在原 Host 恢复支持相同格式的连接器和原身份，执行 `amux connection test --connection ID` 和 `amux connection inspect --connection ID` 分别核对认证和接收状态。保留连接 ID、凭据引用、绑定和原回执，无需重新接入。

## 由部署方注册

第三方连接器可使用 `@agentmux/connectors` 提供的工厂，复用飞书的 SDK、消息收发和权限检查。以下函数由自定义 Host 调用，返回值作为 `createConnectionServices` 的 `adapters` 参数。使用相同的适配器 ID 替换内置飞书，其他适配器保持原实例。

```ts
import {
  createFeishuConnectionAdapter,
  type ConnectionAdapter,
  type FeishuAssertionSource
} from '@agentmux/connectors'

export function withIdentity(adapters: readonly ConnectionAdapter[], source: FeishuAssertionSource) {
  return adapters.map(adapter => adapter.adapterId === 'feishu'
    ? createFeishuConnectionAdapter(source)
    : adapter)
}
```

- `source.format` 标识连接器接受的 JSON 身份描述格式。`type` 必须匹配该格式，`appId` 和 `domain` 必须匹配原应用。描述只保存身份选择信息，不能包含密钥、断言或访问令牌。
- 第三方实现 `retrieveToken(descriptor, audience, signal)`，校验自己的字段和授权，按指定受众返回短期断言字符串。它负责登录、续期和取消时释放资源。Host 在部署时提供受信任的实现，凭据输入不能指定可执行代码。
- SDK 分别对应用的 accounts 域换票、对 open 域发现 WebSocket 地址。重连时可能再次申请断言。连接器只能向原应用授权的受众签发，不能在失败后换用其他身份。

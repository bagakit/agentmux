# Host credential storage

The connector Host stores bot tokens, app secrets and identity descriptors for registered connectors. See [credential storage and format handover](../../docs/design/behavior/conversation-channels.md#凭据存储与格式交接) for the storage rules and the [Connection protocol](../../docs/specs/connection-protocol.md#凭据) for method semantics.

## Storage

[`ConnectionSecrets`](../../packages/connectors/src/connection-secrets.ts) in `@agentmux/connectors` stores each credential in the Host's connection SQLite database, together with its operation ID and an opaque `credentialRef`. A stored value is a format marker followed by the secret's UTF-8 bytes. It is plaintext protected by file permissions, not encryption: the connection directory is private to the current user (`0700`), and the database and its SQLite sidecar files are `0600`. File permissions do not encrypt copies or backups of the database, and they do not protect a value from another process running as the same user. There is no OS keychain, master-key file, key cache or separate JSON store.

A value in an older, unsupported format stays byte-for-byte as it was, with its operation and reference. Inspecting it returns only the reference; resolving it, or writing the same operation again, refuses that value without converting, overwriting or replacing it. Converting old values is a separate local maintenance step that a person runs explicitly (`apps/desktop/scripts/migrate-connection-credentials.mjs`); starting the Host never runs it.

## Enrolling an existing bot

With the user's explicit delegation, a managed Agent can enroll a bot through an adapter listed in `connection.credential.discover` under `adapters`. The Host verifies the token with the platform and saves the credential, new connection and caller identity in one transaction. An existing application cannot be claimed. Binding a conversation and granting member access are separate operations.

Supply the token verbatim on protected stdin to `amux connection credential enroll --adapter ID --operation-id OP --secret-stdin`. If the reply is lost, use `amux connection inspect --operation-id OP` on the same Host. The enrollment receipt belongs to the connection.

Only the original authenticated person or device can select a format from `hostIdentities`. For [external Feishu and Lark connectors](../../docs/guides/feishu-connectors.md), store only the identity selector. The connector supplies short-lived assertions on demand.

## Storing a credential separately

`createCredentialAdministration` from `@agentmux/host/credential-administration` lends this store to the Host's `ConnectionPort.credential`.

- `connection.credential.store` accepts `{ operationId, secret }` and returns only `{ credentialRef }`. Only an authenticated person or device can call it. Both `store` and `enroll` require the current Runtime fence and a Unix connection (including SSH forwarded to Unix) or the end-to-end encrypted Relay. Refusing an unsupported transport leaves Agent work and ordinary connection reads available.
- `connection.credential.inspect` accepts `{ operationId }` and returns `{ receipt: { credentialRef } | null }`.
- No method reads a secret back. The executing adapter resolves a reference through the same store. Ordinary connection configuration contains only the reference.

The CLI reads the secret from stdin only and keeps it in memory.

```sh
amux connection credential store --operation-id ORIGINAL_OPERATION --secret-stdin
amux connection credential inspect --operation-id ORIGINAL_OPERATION
```

Use the endpoint of the Host that owns the connection; the CLI reads that Host's current owner identity before sending the fenced operation. The secret is taken verbatim, including whitespace and Unicode, and never belongs in arguments, environment variables, input files, activity records, device audit or diagnostics.

## Receipts and recovery

For a separate `store` operation, the credential and its receipt commit in the same SQLite transaction. Repeating the operation with the same value returns the same reference. A different value conflicts. After an unknown acknowledgement, use `connection credential inspect` with the original operation ID before continuing. A `null` result describes the current state only. An in-flight write may still commit. The Host checks the caller's authority again after waiting for storage and before taking the writer. A storage or authority failure never recreates applications, Sessions, grants or bindings.

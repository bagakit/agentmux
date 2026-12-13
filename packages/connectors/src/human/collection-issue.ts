import { AgentMuxError } from '@agentmux/core'

/** A collection issue is durable. Never copy a transport message, command, token or payload into it. */
export function contextCollectionIssue(error: unknown): string | undefined {
  if (!(error instanceof AgentMuxError)) return
  switch (error.code) {
    case 'FEISHU_CLI_UNAVAILABLE':
      return 'Lark CLI is unavailable. Check its installation and PATH on this Host.'
    case 'FEISHU_CLI_LOGIN_REQUIRED':
      return 'Sign in to Lark CLI with the original account on this Host, then retry.'
    case 'FEISHU_CLI_ACCOUNT_MISMATCH':
    case 'FEISHU_CONTEXT_ACCOUNT_MISMATCH':
    case 'SLACK_CONTEXT_ACCOUNT_MISMATCH':
      return 'The connected account changed. Restore the original profile and account, then retry.'
    case 'FEISHU_CLI_READ_UNCONFIRMED':
      return 'Lark CLI did not confirm the read. Check the CLI and connection, then retry.'
    case 'FEISHU_CONTEXT_PERMISSION_DENIED':
    case 'SLACK_CONTEXT_PERMISSION_DENIED':
      return 'The platform denied access. Check the original user and app permissions, then retry.'
    case 'FEISHU_CONTEXT_CREDENTIAL_EXPIRED':
    case 'FEISHU_CONTEXT_CREDENTIAL_REJECTED':
    case 'SLACK_CONTEXT_CREDENTIAL_EXPIRED':
    case 'SLACK_CONTEXT_CREDENTIAL_REJECTED':
    case 'SLACK_CONTEXT_CREDENTIAL_REVOKED':
      return 'The platform rejected the credential. Renew the original user token, then retry.'
    case 'FEISHU_CONTEXT_CREDENTIAL_UNAVAILABLE':
    case 'SLACK_CONTEXT_CREDENTIAL_UNAVAILABLE':
    case 'HUMAN_ACCOUNT_TOKEN_UNAVAILABLE':
      return 'The original account credential is unavailable. Check its settings on this Host.'
    case 'CONTEXT_CONTINUATION_INVALID':
      return 'The platform rejected the continuation. Reopen the original window.'
    case 'FEISHU_CONTENT_INVALID':
    case 'FEISHU_EVENT_INVALID':
    case 'CONTROL_PROTOCOL_ERROR':
      return 'Message content or format could not be verified. This page was not saved.'
    case 'FEISHU_IDENTITY_INVALID':
      return 'A message reference or identity could not be verified. This page was not saved.'
    case 'FEISHU-CLI_CONTEXT_PAGE_INVALID':
    case 'FEISHU_CONTEXT_PAGE_INVALID':
    case 'SLACK_CONTEXT_PAGE_INVALID':
      return 'The platform page or cursor could not be verified. This page was not saved.'
  }
}

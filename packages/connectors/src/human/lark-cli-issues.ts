import { AgentMuxError } from '@agentmux/core'
import { retryAfter } from '../retry-after.js'

// The same safe diagnosis is returned to a direct caller and registered for
// saved collection receipts. Never retain a CLI path, hint, identity or scope.
export const cliIssues = {
  FEISHU_CLI_LOGIN_REQUIRED: 'Sign in to Lark CLI with the original account on this Host, then retry.',
  FEISHU_CLI_CREDENTIAL_MISSING: 'Lark CLI recognizes this user but found no usable sign-in on this Host. Check saved credentials or sign in again with the same account.',
  FEISHU_CLI_CREDENTIAL_UNAVAILABLE: 'Lark CLI could not read the saved credentials. Check access to the credential store on this Host, then retry.',
  FEISHU_CLI_CONFIG_UNAVAILABLE: 'Lark CLI could not use the original profile. Check the configuration directory, profile and app settings on this Host.',
  FEISHU_CLI_PERMISSION_DENIED: 'Lark denied this read. Check the original user’s permissions for this resource and the granted scopes.',
  FEISHU_CLI_APP_PERMISSION_DENIED: 'Lark denied access for this app. Check that the app is enabled and has the required permissions.',
  FEISHU_CLI_REFRESH_UNCONFIRMED: 'Lark CLI could not refresh the current sign-in. Check the connection and retry with the same account.',
  FEISHU_CLI_ACCESS_UNCONFIRMED: 'Lark CLI could not confirm access. Check the original profile and sign-in status on this Host.'
}

export function cliIssue(code: keyof typeof cliIssues) {
  return new AgentMuxError(cliIssues[code], code)
}

// Official whoami uses available as the usability signal. In particular,
// needs_refresh remains usable and the next user API call owns the refresh.
export function unavailableUser(status: unknown, known: boolean) {
  switch (status) {
    case 'missing': return cliIssue(known ? 'FEISHU_CLI_CREDENTIAL_MISSING' : 'FEISHU_CLI_LOGIN_REQUIRED')
    case 'error': return cliIssue('FEISHU_CLI_CREDENTIAL_UNAVAILABLE')
    case 'not_configured': return cliIssue('FEISHU_CLI_CONFIG_UNAVAILABLE')
    default: return cliIssue('FEISHU_CLI_ACCESS_UNCONFIRMED')
  }
}

// errs/ERROR_CONTRACT.md: all three access categories share exit 3. Only
// the structured stderr envelope can distinguish them. A missing profile
// can fail before the CLI has resolved an identity.
export function cliFailure(stderr: Buffer[], download: boolean) {
  if (!stderr.length) return
  try {
    const result = JSON.parse(new TextDecoder('utf8', { fatal: true }).decode(Buffer.concat(stderr)))
    if (result?.ok !== false || result.identity !== undefined && result.identity !== 'user') return
    const error = result.error
    if (error?.type === 'config') return cliIssue('FEISHU_CLI_CONFIG_UNAVAILABLE')
    if (result.identity !== 'user') return
    if (error?.type === 'authorization') {
      if (download) return new AgentMuxError('Lark denied this attachment download. Check the original user and app permissions.', 'FEISHU_CLI_ATTACHMENT_DENIED')
      return cliIssue(['app_scope_not_applied', 'app_unavailable', 'app_disabled'].includes(error.subtype)
        ? 'FEISHU_CLI_APP_PERMISSION_DENIED' : 'FEISHU_CLI_PERMISSION_DENIED')
    }
    if (error?.type === 'authentication') {
      switch (error.subtype) {
        case 'token_missing': return cliIssue('FEISHU_CLI_CREDENTIAL_MISSING')
        case 'refresh_server_error': return cliIssue('FEISHU_CLI_REFRESH_UNCONFIRMED')
        case 'token_invalid': case 'token_expired':
        case 'refresh_token_expired': case 'refresh_token_invalid': case 'refresh_token_revoked':
          return cliIssue('FEISHU_CLI_LOGIN_REQUIRED')
      }
    }
    if (error?.type === 'api' && error.subtype === 'rate_limit' && error.retryable === true &&
        Number.isSafeInteger(error.retry_after_seconds)) {
      const { retryAt } = retryAfter(String(error.retry_after_seconds))
      if (retryAt) return Object.assign(new AgentMuxError('Lark rate limited this read. Retry later.', 'FEISHU_CLI_READ_UNCONFIRMED'), { retryAt })
    }
  } catch { /* Mixed, malformed and truncated diagnostics cannot prove a cause. */ }
}

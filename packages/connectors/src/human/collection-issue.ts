import { AgentMuxError } from '@agentmux/core'

export const issue = {
  account: 'The connected account changed. Restore the original profile and account, then retry.',
  permission: 'The platform denied access. Check the original user and app permissions, then retry.',
  rejected: 'The platform rejected the credential. Renew the original user token, then retry.',
  unavailable: 'The original account credential is unavailable. Check its settings on this Host.',
  content: 'Message content or format could not be verified. This page was not saved.',
  page: 'The platform page or cursor could not be verified. This page was not saved.'
}

/** Only fixed, registered diagnostics may be saved. Never copy transport messages, commands or payloads. */
export function collectionIssueReader(adapters: readonly { issues?: Readonly<Record<string, string>> }[]) {
  const messages = new Map([
    ['HUMAN_ACCOUNT_TOKEN_UNAVAILABLE', issue.unavailable],
    ['CONTEXT_CONTINUATION_INVALID', 'The platform rejected the continuation. Reopen the original window.'],
    ['CONTROL_PROTOCOL_ERROR', issue.content]
  ])
  for (const adapter of adapters) {
    for (const [code, message] of Object.entries(adapter.issues ?? {})) messages.set(code, message)
  }
  return (error: unknown): string | undefined => error instanceof AgentMuxError ? messages.get(error.code) : undefined
}

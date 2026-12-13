import { AgentMuxError, type UserContextChannel } from '@agentmux/core'
import { accountIdFor, checkWritable, listAccounts, storeAccount, type HumanPlatform } from './account-store.js'
import { validToken } from './access.js'
import { createFeishuContextChannel, verifyFeishuToken } from './feishu.js'
import { createFeishuDocumentChannel } from './feishu-docx.js'
import { createFeishuCliContextChannel } from './feishu-cli.js'
import { createSlackAccess, createSlackContextChannel } from './slack.js'

export { createFeishuContextChannel, createFeishuCliContextChannel, createSlackContextChannel }
export { contextCollectionIssue } from './collection-issue.js'

/** User-channel authority is independent of bot enrollment and room bindings. */
export function createUserContextChannels(directory?: string): UserContextChannel[] {
  return [createFeishuContextChannel(directory), createFeishuCliContextChannel(), createSlackContextChannel(directory), createFeishuDocumentChannel(directory)]
}

function checkAdapter(id: string): asserts id is HumanPlatform {
  if (id !== 'feishu' && id !== 'slack')
    throw new AgentMuxError('Choose a supported personal connector.', 'INVALID_CONTROL_REQUEST')
}

/** Trusted local settings only. No credential is accepted by a channel, RPC or CLI. */
export function createHumanAccounts(directory: string) {
  const slack = createSlackAccess()
  const renewing = new Set<string>()
  return {
    async list(adapterId: string) {
      checkAdapter(adapterId)
      return listAccounts(directory, adapterId)
    },
    // Reviewing a source may constrain a new account without allowing replacement.
    async save(input: { adapterId: string; token: string; accountId?: string; expectedAccountId?: string }, signal?: AbortSignal) {
      const { adapterId, token, accountId: renewal, expectedAccountId } = input
      checkAdapter(adapterId)
      if ('accountId' in input && 'expectedAccountId' in input)
        throw new AgentMuxError('Choose either a new account for this source or an existing account to renew.', 'INVALID_CONTROL_REQUEST')
      const expected = renewal === undefined ? expectedAccountId : renewal
      // Feishu tokens are opaque. Reject recognizable Slack credentials before sending anything.
      if (!validToken(adapterId, token) || (adapterId === 'feishu' && /^(?:xox[a-z]|xapp|xwfp)[.-]/iu.test(token)) ||
        (expected !== undefined && !accountIdFor(adapterId, expected)))
        throw new AgentMuxError('Enter only the personal user token and choose the original account for renewal.', 'INVALID_CONTROL_REQUEST')
      checkWritable(directory, adapterId, signal)
      if (renewal !== undefined) {
        if (renewing.has(renewal)) throw new AgentMuxError('A renewal is in progress for this account.', 'CONFIG_CONFLICT')
        renewing.add(renewal)
      }
      try {
        const accountId = adapterId === 'feishu' ? await verifyFeishuToken(token, signal) : (await slack.verify(token, signal)).accountId
        checkWritable(directory, adapterId, signal)
        if (expected !== undefined && expected !== accountId)
          throw new AgentMuxError('This token belongs to a different account. Select the original account or add a new one.',
            adapterId.toUpperCase() + '_CONTEXT_ACCOUNT_MISMATCH')
        await storeAccount(directory, adapterId, accountId, token, renewal !== undefined, signal)
        return { adapterId, accountId }
      } finally {
        if (renewal !== undefined) renewing.delete(renewal)
      }
    }
  }
}

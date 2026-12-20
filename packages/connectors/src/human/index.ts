import { AgentMuxError, type UserContextChannel } from '@agentmux/core'
import { accountIdFor, checkWritable, listAccounts, storeAccount } from './account-store.js'
import { validToken, type TokenAccount } from './access.js'
import { collectionIssueReader } from './collection-issue.js'
import { feishu } from './feishu.js'
import { createFeishuDocumentChannel } from './feishu-docx.js'
import { feishuCli } from './feishu-cli.js'
import { slack } from './slack.js'

export { createFeishuContextChannel } from './feishu.js'
export { createFeishuCliContextChannel } from './feishu-cli.js'
export { createSlackContextChannel } from './slack.js'

type UserAdapter = {
  create(directory?: string): UserContextChannel
  credentials?: TokenAccount
  issues?: Readonly<Record<string, string>>
}
const adapters: readonly UserAdapter[] = [feishu, feishuCli, slack, { create: createFeishuDocumentChannel }]

export const contextCollectionIssue = collectionIssueReader(adapters)

/** User-channel authority is independent of bot enrollment and room bindings. */
export function createUserContextChannels(directory?: string): UserContextChannel[] {
  return adapters.map(adapter => adapter.create(directory))
}

/** Trusted local settings only. No credential is accepted by a channel, RPC or CLI. */
export function createHumanAccounts(directory: string) {
  const managed = adapters.flatMap(({ credentials: account }) => account
    ? [{ account, verify: account.createVerifier(), renewing: new Set<string>() }] : [])
  function resolve(id: string) {
    const matches = managed.filter(owner => owner.account.id === id)
    if (matches.length !== 1)
      throw new AgentMuxError('Choose a supported personal connector.', 'INVALID_CONTROL_REQUEST')
    return matches[0]!
  }
  return {
    async list(adapterId: string) {
      return listAccounts(directory, resolve(adapterId).account)
    },
    // Reviewing a source may constrain a new account without allowing replacement.
    async save(input: { adapterId: string; token: string; accountId?: string; expectedAccountId?: string }, signal?: AbortSignal) {
      const { adapterId, token, accountId: renewal, expectedAccountId } = input
      const { account, verify, renewing } = resolve(adapterId)
      if ('accountId' in input && 'expectedAccountId' in input)
        throw new AgentMuxError('Choose either a new account for this source or an existing account to renew.', 'INVALID_CONTROL_REQUEST')
      const expected = renewal === undefined ? expectedAccountId : renewal
      if (!validToken(account, token) || (expected !== undefined && !accountIdFor(account, expected)))
        throw new AgentMuxError('Enter only the personal user token and choose the original account for renewal.', 'INVALID_CONTROL_REQUEST')
      checkWritable(directory, account, signal)
      if (renewal !== undefined) {
        if (renewing.has(renewal)) throw new AgentMuxError('A renewal is in progress for this account.', 'CONFIG_CONFLICT')
        renewing.add(renewal)
      }
      try {
        const accountId = await verify(token, signal)
        checkWritable(directory, account, signal)
        if (expected !== undefined && expected !== accountId)
          throw new AgentMuxError('This token belongs to a different account. Select the original account or add a new one.',
            adapterId.toUpperCase() + '_CONTEXT_ACCOUNT_MISMATCH')
        await storeAccount(directory, account, accountId, token, renewal !== undefined, signal)
        return { adapterId, accountId }
      } finally {
        if (renewal !== undefined) renewing.delete(renewal)
      }
    }
  }
}

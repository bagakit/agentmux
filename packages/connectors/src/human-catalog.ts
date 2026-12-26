import type { ContextCapability, ContextSignal } from '@agentmux/core'
import { parseAccount } from './human/feishu-cli-account.js'

// Local defaults for the built-ins. Only the original Host can confirm available operations.
function channel<const T extends { id: string; capabilities: readonly ContextCapability[] }>(definition: T) {
  Object.freeze(definition.capabilities)
  return Object.freeze(definition)
}

const larkApi = channel({
  id: 'feishu',
  capabilities: ['account', 'discover', 'search-groups', 'search-direct', 'history', 'topic-history', 'message-reactions', 'range', 'all-history', 'edits', 'deletions', 'send', 'automation']
})

export const humanChannelDefinitions = Object.freeze({
  larkApi,
  larkCli: channel({
    id: 'feishu-cli',
    capabilities: ['account', 'discover', 'search-groups', 'search-direct', 'history', 'topic-history', 'message-reactions', 'range', 'all-history', 'edits', 'deletions', 'automation', 'scheduled-history']
  }),
  slack: channel({
    id: 'slack',
    capabilities: ['account', 'discover', 'history', 'message-reactions', 'range', 'all-history', 'edits', 'automation']
  }),
  larkDocument: channel({
    id: 'feishu-docx', accountAdapterId: larkApi.id,
    capabilities: ['account', 'document', 'automation']
  })
})

/** Label for local setup guidance only. All reads still require the complete account ID. */
export function humanProfileName(adapterId: string, accountId: string) {
  return adapterId === humanChannelDefinitions.larkCli.id ? parseAccount(accountId)?.profile : undefined
}

/** Personal display only. Feishu retained both thread_id and the root_id
 * fallback as threadId. A named message can itself advertise its own thread.
 * Unknown handles stay readable without changing the original lookup key. */
export function humanThreadKind(adapterId: string | undefined, threadId: string,
  root?: Pick<ContextSignal, 'id' | 'threadId'>): 'topic' | 'reply' | 'unknown' {
  if (adapterId !== larkApi.id && adapterId !== humanChannelDefinitions.larkCli.id) return 'topic'
  if (/^omt_[\w-]+$/u.test(threadId) || root?.id === threadId && root.threadId === threadId) return 'topic'
  if (/^om_[\w-]+$/u.test(threadId) && root?.id === threadId) return 'reply'
  return 'unknown'
}

import type { ContextCapability } from '@agentmux/core'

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

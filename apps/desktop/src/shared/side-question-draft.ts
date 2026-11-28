import type { AgentMuxAgentForkSource } from '@agentmux/core'

export type SideQuestionDraftOwner = {
  hostId: string
  agentSessionId: string
  workspaceId: string
  tabGroupId: string
  tabId: string
  regionId: string
}

export type SideQuestionDraft = {
  operationId: string
  source: AgentMuxAgentForkSource
  messageId: string
  quote: string
  question: string
  started: boolean
}

export type SavedSideQuestionDraft = { revision: string; draft: SideQuestionDraft }

export function sideQuestionDraftKey(owner: SideQuestionDraftOwner): string {
  const address = [owner?.hostId, owner?.agentSessionId, owner?.workspaceId, owner?.tabGroupId, owner?.tabId, owner?.regionId]
  if (address.some(part => typeof part !== 'string' || !part || part.includes('\0'))) {
    throw new Error('An exact original conversation and workface are required for this side question.')
  }
  return JSON.stringify(address)
}

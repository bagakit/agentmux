import type { ConversationItemRef } from '@agentmux/core/conversation'
import type { SelectedFocusAgent, QueryReceipt } from './focus-selection'

export type QueryAddress = { operationId: string; runId: string }
export type ReplyLocation = { record: ConversationItemRef; revision: string }
export type QueryRecipient = {
  agent: SelectedFocusAgent
  receipt: QueryReceipt
  input?: QueryAddress
  seen?: string
  reply?: ReplyLocation
}
export type QuerySummary = { recipient: QueryRecipient; sources: { index: number; location: ReplyLocation }[] }
export type FocusQueryRound = {
  id: string
  createdAt: number
  text: string
  recipients: QueryRecipient[]
  parent?: string
  summary?: QuerySummary
}

// Only the authored question and original references survive reload. The conversation owns every answer.
export const recentQueryLimit = 24
const object = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)
const id = (v: unknown): v is string => typeof v === 'string' && !!v && !v.includes('\0')
function location(value: unknown, sid: unknown) {
  if (!object(value) || !id(value.revision) || !object(value.record)) return false
  const { source, hostId, agentSessionId } = value.record
  return id(hostId) && agentSessionId === sid && object(source) && source.kind === 'native' &&
    id(source.recordId) && id(source.nativeSessionId) && id(source.providerId)
}
function recipient(value: unknown): value is QueryRecipient {
  if (!object(value) || !object(value.agent)) return false
  const { agent, input, receipt, reply, seen } = value
  return id(agent.hostId) && id(agent.contextId) && typeof agent.name === 'string' &&
    (agent.sid === undefined || id(agent.sid)) &&
    (agent.source === undefined || object(agent.source) && (agent.source.runtimeId === null || id(agent.source.runtimeId)) &&
      id(agent.sid) && agent.source.agentSessionId === agent.sid) &&
    (receipt === 'Queued' || receipt === 'Not queued' || receipt === 'Check conversation') &&
    (input === undefined || id(agent.sid) && object(input) && id(input.operationId) && id(input.runId)) &&
    (seen === undefined || id(seen)) && (reply === undefined || location(reply, agent.sid))
}

export function restoreFocusQueries(input: unknown): FocusQueryRound[] {
  if (!Array.isArray(input)) return []
  const known = new Set<string>()
  return input.filter((item): item is FocusQueryRound => {
    if (!object(item) || !id(item.id) || known.has(item.id) || !Number.isSafeInteger(item.createdAt) ||
        typeof item.text !== 'string' || !item.text.trim() || item.parent !== undefined && !id(item.parent) ||
        !Array.isArray(item.recipients) || !item.recipients.length || !item.recipients.every(recipient)) return false
    const recipients = item.recipients
    const summary = item.summary
    if (summary !== undefined && (!object(summary) || !recipient(summary.recipient) || !Array.isArray(summary.sources) ||
      !summary.sources.length || !summary.sources.every(s => object(s) && typeof s.index === 'number' && Number.isInteger(s.index) &&
        recipients[s.index] && location(s.location, recipients[s.index]!.agent.sid)))) return false
    known.add(item.id)
    return true
  }).slice(0, recentQueryLimit)
}

import { isSafeId } from './agent-identifiers.js'
import { rpcRecord } from './rpc-data.js'
import { AgentMuxError } from './errors.js'
import type { MoteScheduleThreadPolicy } from './mote/scheduled-work.js'

/** Within the original authorized Home. Session/Run belong only to an occurrence. */
export type AutomationConversationTarget =
  | { kind: 'mote' }
  | { kind: 'thread'; threadId: string }
  | { kind: 'agent'; agentId: string }

export type AutomationConversationChoice =
  | { thread: MoteScheduleThreadPolicy; destination?: never }
  | { destination: AutomationConversationTarget; thread?: never }

export function parseAutomationConversationTarget(value: unknown, code = 'INVALID_CONTROL_REQUEST'): AutomationConversationTarget {
  const entry = rpcRecord(value, ['kind','agentId','threadId'], code)
  if (entry.kind === 'mote' && Object.keys(entry).length === 1) return { kind: 'mote' }
  if (entry.kind === 'agent' && isSafeId(entry.agentId) && !('threadId' in entry))
    return { kind: 'agent', agentId: entry.agentId }
  if (entry.kind === 'thread' && isSafeId(entry.threadId) && !('agentId' in entry))
    return { kind: 'thread', threadId: entry.threadId }
  throw new AgentMuxError('Choose the original Mote, Thread or persistent Agent.', code)
}

export function sameAutomationConversation(a: AutomationConversationTarget | undefined, b: AutomationConversationTarget | undefined) {
  if (!a || !b) return a === b
  if (a.kind === 'agent') return b.kind === 'agent' && a.agentId === b.agentId
  if (a.kind === 'thread') return b.kind === 'thread' && a.threadId === b.threadId
  return b.kind === 'mote'
}

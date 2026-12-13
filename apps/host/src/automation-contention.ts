import type { AutomationTarget } from '@agentmux/cadence'
import { conversationKey, type InternalScheduleThread } from './automation-conversation.js'

export function agentContentionTarget(hostId: string, agentId: string): AutomationTarget {
  return ['agent', hostId, agentId]
}

// A Hook's saved conversation address stays stable for receipt lookup. Admission
// shares the Agent's queue with Progress when that Agent is the explicit recipient.
export function conversationContentionTarget(hostId: string, work: InternalScheduleThread, rule: string, at: number): AutomationTarget {
  if (work.kind === 'internal' && work.destination?.kind === 'agent')
    return agentContentionTarget(hostId, work.destination.agentId)
  return ['mote-schedule-thread', hostId, conversationKey(work, rule, at)]
}

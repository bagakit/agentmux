import { AgentMuxError } from '@agentmux/core'
import type { Demand } from '@agentmux/demand'
import type { GoalRuntimePort } from './goal-runtime.js'

export type GoalReportInbox = ReturnType<typeof createGoalReportInbox>

/** Observe only original reports with a Goal consumer. The journal owns all notification state. */
export function createGoalReportInbox(runtime: Pick<GoalRuntimePort, 'observeCoreEvents' | 'readMessageReminderCoverage' | 'submitFutureMessageReminder'>) {
  const hosts = new Map<string, { readers: Map<string, Set<() => void>>; stop(): void }>()

  function watch(hostId: string, messageId: string, refresh: () => void): () => void {
    let host = hosts.get(hostId)
    if (!host) {
      const readers = new Map<string, Set<() => void>>()
      const stop = runtime.observeCoreEvents(['agent-message-changed', 'agent-message-observation'], (_host, event) => {
        if (event.type === 'agent-message-changed' && event.recordKind === 'a2a-notification-result') {
          for (const read of readers.get(event.messageId) ?? []) read()
        } else if (event.type === 'agent-message-observation' && event.state === 'available') {
          for (const notices of readers.values()) for (const read of notices) read()
        }
      }, hostId)
      host = { readers, stop }; hosts.set(hostId, host)
    }
    const callbacks = host.readers.get(messageId) ?? new Set<() => void>()
    callbacks.add(refresh); host.readers.set(messageId, callbacks)
    return () => {
      if (!callbacks.delete(refresh)) return
      if (!callbacks.size) host.readers.delete(messageId)
      if (!host.readers.size) { host.stop(); hosts.delete(hostId) }
    }
  }

  function target(goal: Demand, attemptId: string, hostId: string,
    supervisor: { agentSessionId: string; run: { runId: string } }, operationId: string, recoveredReply?: string) {
    const attempt = goal.delegations?.find(item => item.operationId === attemptId)
    const messageId = attempt?.report?.replyMessageId ?? recoveredReply
    if (!attempt || !messageId || attempt.collection || attempt.ownerAgentSessionId !== supervisor.agentSessionId ||
        attempt.hostId !== hostId) return
    return { messageId, sourceMessageId: attempt.sourceMessageId, agentSessionId: supervisor.agentSessionId,
      runId: supervisor.run.runId, operationId }
  }

  async function covers(goal: Demand, attemptId: string, hostId: string, supervisor: Parameters<typeof target>[3],
    signal: AbortSignal, operationId: string, recoveredReply?: string): Promise<boolean> {
    const reference = target(goal, attemptId, hostId, supervisor, operationId, recoveredReply)
    if (!reference) return false
    signal.throwIfAborted()
    const decision = await runtime.readMessageReminderCoverage(hostId, reference)
    signal.throwIfAborted()
    if (decision === 'unconfirmed') throw new AgentMuxError('The original report notification could not be confirmed. Read the report directly from the original Inbox.', 'CONTROL_UNAVAILABLE')
    return decision === 'covered'
  }
  return { covers, watch, target, submit: runtime.submitFutureMessageReminder }
}

import { sessionSemanticResumeSourceRuns, type AgentMuxAgentSession, type AgentMuxMessageNotificationStatus,
  type AgentMuxRpcCallContext, type AgentMuxRpcParams, type AgentMuxRpcResult } from '@agentmux/core'
import type { Demand } from '@agentmux/demand'
import type { GoalRuntimePort } from './goal-runtime.js'

type CoreCall = <M extends 'message.read' | 'message.events'>(hostId: string, method: M, params: AgentMuxRpcParams<M>, context: AgentMuxRpcCallContext) => Promise<AgentMuxRpcResult<M>>
export type GoalReportInbox = ReturnType<typeof createGoalReportInbox>

function ownsReportNotice(notice: AgentMuxMessageNotificationStatus | undefined): boolean {
  return notice?.state === 'submitted' || notice?.state === 'unconfirmed' || notice?.state === 'automatic-settled' ||
    notice?.state === 'pending' && notice.notificationId !== undefined
}

/** Observe only original reports with a Goal consumer. The journal owns all notification state. */
export function createGoalReportInbox(runtime: Pick<GoalRuntimePort, 'observeCoreEvents'>, call: CoreCall, principal: NonNullable<AgentMuxRpcCallContext['principal']>) {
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

  async function covers(goal: Demand, attemptId: string, hostId: string,
    supervisor: Parameters<typeof sessionSemanticResumeSourceRuns>[0] & Pick<AgentMuxAgentSession, 'inputEpoch'>,
    signal: AbortSignal, recoveredReply?: string): Promise<boolean> {
    const attempt = goal.delegations?.find(item => item.operationId === attemptId)
    const messageId = attempt?.report?.replyMessageId ?? recoveredReply
    if (!attempt || !messageId || attempt.collection || attempt.ownerAgentSessionId !== supervisor.agentSessionId ||
        attempt.hostId !== hostId) return false
    const context = { principal, signal }
    const read = () => call(hostId, 'message.read', { hostId: 'local', messageId }, context)
    const { message } = await read()
    const envelope = message?.envelope
    if (!envelope || envelope.recipientSessionId !== supervisor.agentSessionId || envelope.replyTo !== attempt.sourceMessageId ||
        envelope.recipientInputEpoch !== supervisor.inputEpoch || !envelope.recipientRunId ||
        !sessionSemanticResumeSourceRuns(supervisor).includes(envelope.recipientRunId)) return false
    const notice = message.notification
    // A turn-end capability alone does not wake an Agent that has already stopped.
    if (ownsReportNotice(notice)) return true
    if (notice?.automatic !== 'idle-queue') return false
    // An idle queue can cover a fresh report. Once it has declined this Run's input,
    // the next idle opportunity belongs to Inbox again as soon as it prepares a notice.
    const route = { hostId: 'local', participantSessionId: supervisor.agentSessionId, messageId }
    let page = await call(hostId, 'message.events', { ...route, latest: true }, context)
    for (;;) {
      for (const event of page.events) {
        if (event.kind !== 'a2a-notification-result' || event.state !== 'not-applied' || !event.notificationId) continue
        const { message: original } = await call(hostId, 'message.read', {
          hostId: 'local', messageId, notificationId: event.notificationId,
        }, context)
        const priorNotice = original?.notification
        if (priorNotice?.state === 'not-applied' && priorNotice.mode === 'idle' && priorNotice.key?.expectedRun.runId === supervisor.run.runId) {
          // A replacement can claim this MID while we read the frozen history.
          return ownsReportNotice((await read()).message?.notification)
        }
      }
      if (page.nextBeforeSequence === null) return true
      page = await call(hostId, 'message.events', { ...route, beforeSequence: page.nextBeforeSequence,
        incarnation: page.incarnation, throughSequence: page.throughSequence }, context)
    }
  }
  return { covers, watch }
}

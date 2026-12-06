import { takeoverRecipientExited } from '@agentmux/core/agent-takeover'
import { dequal } from 'dequal'
import { useAppStore } from '../store'
import { api } from './api'
import type { AgentOperationFeedback, AgentOperationReferences } from './agent-operation'
import { settleAgentCreation, updateAgentOperation } from './agent-operation-feedback'

export function sourceActions(operation: AgentOperationFeedback) {
  if (operation.kind !== 'takeover' || operation.cancellation ||
      (operation.phase !== 'partial' && operation.phase !== 'unconfirmed')) return
  const { coreRequest: request, coreRuntimeId: expectedRuntimeId } = operation.takeoverSource
  if (!expectedRuntimeId || request?.operationId !== operation.operationId || request.content.kind !== 'takeover-agent') return
  const { source } = request.content, { report } = operation
  if (source.agentSessionId !== operation.subject.agentSessionId || source.hostId !== operation.subject.hostId ||
      !(source.closeOperationId && !report?.sourceStop || source.automationOperationId && !report?.automationTransfer)) return
  const agent = report?.agent
  if (report && (report.requestId !== request.operationId || report.outcome === 'retired') ||
      agent && (agent.createOperationId !== request.operationId || agent.retirement || takeoverRecipientExited(agent.takeoverRecipient) ||
        agent.createdRun && agent.runId && agent.createdRun.runId !== agent.runId)) return
  return { request, expectedRuntimeId }
}

type Check = { delay: number; timer?: ReturnType<typeof setTimeout> }

/** Only the workbench owns this subscription. A card, a detail reader or a manual check
 * cannot start a second loop. Core decides whether either original effect may advance. */
export function observeTakeoverActions() {
  const checks = new Map<string, Check>()
  const current = (key: string) => useAppStore.getState().agentOperations[key]
  function schedule(key: string, check: Check) {
    check.timer = setTimeout(async () => {
      const held = current(key), input = held && sourceActions(held)
      if (!held || !input || checks.get(key) !== check) return
      try {
        const { operationId, ...value } = await api.sessions.takeoverAdvance(input)
        if (checks.get(key) !== check || current(key) !== held) return
        const report = { requestId: operationId, ...value }
        if (!dequal(report, held.report) || held.phase === 'unconfirmed') settleAgentCreation(held, report)
      } catch (error) {
        if (checks.get(key) !== check || current(key) !== held) return
        const message = error instanceof Error ? error.message : String(error)
        if (held.message !== message) updateAgentOperation(held, { message })
      } finally {
        if (checks.get(key) === check) {
          check.delay = Math.min(30_000, check.delay * 2)
          schedule(key, check)
        }
      }
    }, check.delay)
  }
  function reconcile(operations: AgentOperationReferences) {
    for (const [key, check] of checks) {
      if (operations[key] && sourceActions(operations[key])) continue
      clearTimeout(check.timer)
      checks.delete(key)
    }
    for (const [key, item] of Object.entries(operations)) {
      if (checks.has(key) || !sourceActions(item)) continue
      const check = { delay: 500 }
      checks.set(key, check)
      schedule(key, check)
    }
  }
  const unsubscribe = useAppStore.subscribe((state, previous) => {
    if (state.loading !== previous.loading || state.agentOperations !== previous.agentOperations)
      reconcile(state.loading ? {} : state.agentOperations)
  })
  const state = useAppStore.getState()
  if (!state.loading) reconcile(state.agentOperations)
  return () => {
    unsubscribe()
    reconcile({})
  }
}

import { presentError } from '@agentmux/client-ui/error-presentation'
import { assertSourceWorkbenchCloseReceipt, sameSourceCloseTarget } from '../../../shared/source-workbench-close'
import { useAppStore } from '../store'
import { api } from './api'
import { agentOperationKey, beginAgentOperation, updateAgentOperation, type AgentOperationFeedback } from './agent-operation-feedback'

export type SourceCloseOperation = Extract<AgentOperationFeedback, { kind: 'source-close' }>
const flights = new Map<string, Promise<boolean>>()

export function outstandingSourceClose({ destination, prepared }: Pick<SourceCloseOperation['close'], 'destination' | 'prepared'>) {
  return Object.values(useAppStore.getState().agentOperations).find((operation): operation is SourceCloseOperation =>
    operation.kind === 'source-close' && operation.phase !== 'succeeded' && operation.phase !== 'failed' &&
    operation.close.destination.hostId === destination.hostId &&
    operation.close.destination.reference.runtimeId === destination.reference.runtimeId &&
    operation.close.destination.reference.spaceId === destination.reference.spaceId &&
    sameSourceCloseTarget(operation.close.prepared.target, prepared.target))
}

/** The Source owner keeps the plan and receipt. The confirmed client intent survives the dialog. */
function closeSourceWorkbenchInBackground(operation: SourceCloseOperation, mode: 'submit' | 'inspect' | 'continue'): Promise<boolean> {
  const key = agentOperationKey(operation)
  const flight = flights.get(key)
  if (flight) return flight
  const held = useAppStore.getState().agentOperations[key]
  if (mode === 'submit' && held || mode === 'continue' && (held?.kind !== 'source-close' || !held.canContinue)) return Promise.resolve(false)
  beginAgentOperation(operation)
  if (mode !== 'inspect') updateAgentOperation(operation, { phase: 'pending', canContinue: false, message: undefined })
  const { destination, prepared, apply, member, onlyMember } = operation.close
  const request = Promise.resolve().then(async () => {
    try {
      const result = mode === 'inspect'
        ? await api.spaceMounts.call('close', { ...destination, method: 'space.close.inspect', request: { operationId: operation.operationId } })
        : await api.spaceMounts.call('close', { ...destination, method: 'space.close.apply', request: apply })
      const receipt = result.operation
      if (!receipt) throw Error('The original Source has not confirmed this close.')
      assertSourceWorkbenchCloseReceipt(receipt, prepared, member, onlyMember)
      if (receipt.planDigest !== apply.expectedPlanDigest) throw Error('The receipt does not match the confirmed close plan.')
      const saved = receipt.diskDurability === 'confirmed'
      const applied = saved && receipt.outcome === 'applied'
      updateAgentOperation(operation, { phase: applied ? 'succeeded' : saved && receipt.outcome === 'partial' ? 'partial'
        : saved && receipt.outcome === 'not-applied' ? 'failed' : saved && receipt.phase === 'applying' ? 'pending' : 'unconfirmed',
        canContinue: mode === 'inspect' && saved && receipt.phase === 'prepared' && receipt.outcome === 'prepared',
        message: receipt.issue ?? (saved ? undefined : '原工作区尚未确认关闭结果已保存。') })
      return applied
    } catch (error) {
      updateAgentOperation(operation, { phase: 'unconfirmed', canContinue: false, message: presentError(error) })
      return false
    }
  }).finally(() => flights.delete(key))
  flights.set(key, request)
  return request
}

export function inspectSourceWorkbenchClose(operation: SourceCloseOperation) {
  return closeSourceWorkbenchInBackground(operation, 'inspect')
}

export function continueSourceWorkbenchClose(operation: SourceCloseOperation) {
  return closeSourceWorkbenchInBackground(operation, 'continue')
}

export async function submitSourceWorkbenchClose(close: SourceCloseOperation['close']): Promise<boolean> {
  const outstanding = outstandingSourceClose(close)
  if (outstanding) {
    void inspectSourceWorkbenchClose(outstanding)
    return false
  }
  return closeSourceWorkbenchInBackground({
    kind: 'source-close', operationId: close.apply.operationId, phase: 'pending', startedAt: Date.now(),
    subject: { hostId: close.destination.hostId, regionId: close.member.regionId }, close
  }, 'submit')
}

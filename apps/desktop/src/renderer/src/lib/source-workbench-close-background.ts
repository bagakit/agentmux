import { presentError } from '@agentmux/client-ui/error-presentation'
import { assertSourceWorkbenchCloseReceipt, sameSourceCloseTarget } from '../../../shared/source-workbench-close'
import { checkpointAgentOperations, useAppStore } from '../store'
import { api } from './api'
import { agentOperationKey, beginAgentOperation, updateAgentOperation, type AgentOperationFeedback } from './agent-operation-feedback'

export type SourceCloseOperation = Extract<AgentOperationFeedback, { kind: 'source-close' }>
type CloseWrite = { request: Promise<boolean>; finish(applied: boolean): void; applied?: boolean }
const writes = new Map<string, CloseWrite>()
const reads = new Map<string, Promise<boolean>>()

export function outstandingSourceClose({ destination, prepared, member, onlyMember }: Pick<SourceCloseOperation['close'], 'destination' | 'prepared' | 'member' | 'onlyMember'>) {
  return Object.values(useAppStore.getState().agentOperations).find((operation): operation is SourceCloseOperation =>
    operation.kind === 'source-close' && (operation.phase === 'pending' || operation.phase === 'unconfirmed') &&
    operation.close.destination.hostId === destination.hostId &&
    operation.close.destination.reference.runtimeId === destination.reference.runtimeId &&
    operation.close.destination.reference.spaceId === destination.reference.spaceId &&
    sameSourceCloseTarget(operation.close.prepared.target, prepared.target) &&
    operation.close.onlyMember === onlyMember && operation.close.member.tabId === member.tabId &&
    operation.close.member.regionId === member.regionId && operation.close.member.kind === member.kind &&
    operation.close.member.agentSessionId === member.agentSessionId && operation.close.member.scope === member.scope)
}

/** The Source owner keeps the plan and receipt. The confirmed client intent survives the dialog. */
function closeSourceWorkbenchInBackground(operation: SourceCloseOperation, mode: 'submit' | 'inspect' | 'continue'): Promise<boolean> {
  const key = agentOperationKey(operation)
  const reading = mode === 'inspect'
  const flight = reading ? reads.get(key) : writes.get(key)?.request
  if (flight) return flight
  const held = useAppStore.getState().agentOperations[key]
  if (mode === 'submit' && held || mode === 'continue' && (held?.kind !== 'source-close' || !held.canContinue)) return Promise.resolve(false)
  beginAgentOperation(operation)
  if (!reading) updateAgentOperation(operation, { phase: 'pending', canContinue: false, message: undefined })
  const current = () => useAppStore.getState().agentOperations[key]
  const started = current()
  const resultKnown = () => writes.get(key)?.applied ?? (current()?.phase === 'succeeded' ? true : undefined)
  const mayPublishIncompleteRead = () => !writes.has(key) && started === current() &&
    started?.phase !== 'failed' && started?.phase !== 'partial'
  const { destination, prepared, apply, member, onlyMember } = operation.close
  const request = Promise.resolve().then(async () => {
    if (!reading) {
      try { await checkpointAgentOperations() }
      catch (error) {
        const known = resultKnown()
        if (known !== undefined) return known
        updateAgentOperation(operation, { phase: 'unconfirmed', canContinue: false, message: `本机尚未确认保存这次操作，未发出关闭请求。核对原计划后可继续同次操作。 ${presentError(error)}` })
        return false
      }
    }
    try {
      const knownBeforeRead = resultKnown()
      if (!reading && knownBeforeRead !== undefined) return knownBeforeRead
      const result = mode === 'inspect'
        ? await api.spaceMounts.call('close', { ...destination, method: 'space.close.inspect', request: { operationId: operation.operationId } })
        : await api.spaceMounts.call('close', { ...destination, method: 'space.close.apply', request: apply })
      const receipt = result.operation
      if (!receipt) throw Error('The original Source has not confirmed this close.')
      assertSourceWorkbenchCloseReceipt(receipt, prepared, member, onlyMember)
      if (receipt.planDigest !== apply.expectedPlanDigest) throw Error('The receipt does not match the confirmed close plan.')
      const saved = receipt.diskDurability === 'confirmed'
      const applied = saved && receipt.outcome === 'applied'
      const terminal = saved && receipt.phase === 'settled' && ['applied', 'partial', 'not-applied'].includes(receipt.outcome)
      const known = resultKnown()
      if (known !== undefined) return known
      if (!terminal && reading && !mayPublishIncompleteRead()) return false
      const write = writes.get(key)
      if (terminal && write) {
        write.applied = applied
        write.finish(applied)
      }
      updateAgentOperation(operation, { phase: applied ? 'succeeded' : saved && receipt.outcome === 'partial' ? 'partial'
        : saved && receipt.outcome === 'not-applied' ? 'failed' : saved && receipt.phase === 'applying' ? 'pending' : 'unconfirmed',
        canContinue: reading && receipt.phase === 'prepared' && receipt.outcome === 'prepared',
        message: receipt.issue ?? (saved ? undefined : receipt.outcome === 'applied'
          ? '原工作区已记录关闭。当前进程尚未确认回执的磁盘保存。'
          : '原工作区尚未确认关闭结果已保存。') })
      return applied
    } catch (error) {
      const known = resultKnown()
      if (known !== undefined) return known
      if (!reading || mayPublishIncompleteRead()) {
        const replaced = error && typeof error === 'object' && 'code' in error && error.code === 'WORKBENCH_CLOSE_DOCUMENT_CHANGED'
        updateAgentOperation(operation, { phase: replaced ? 'failed' : 'unconfirmed', canContinue: false,
          message: replaced ? '原工作面已换代，旧计划无法继续。请从当前工作面重新确认。' : presentError(error) })
      }
      return false
    }
  }).finally(() => { if (reading) reads.delete(key); else writes.delete(key) })
  if (reading) {
    reads.set(key, request)
    return request
  }
  let finish!: CloseWrite['finish']
  const completion = new Promise<boolean>(resolve => { finish = resolve })
  writes.set(key, { request: completion, finish })
  void request.then(finish, () => finish(false))
  return completion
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
